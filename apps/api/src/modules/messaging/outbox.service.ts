/**
 * Outbound email and SMS. Messages are queued in the database inside the transaction that
 * creates them, then sent by a worker through the government gateways:
 *   EMAIL_GATEWAY_URL / SMS_GATEWAY_URL – HTTP endpoints that accept
 *     POST { to, subject?, body, reference, attachments?: [{ filename, contentType, content (base64) }] }
 *     with "authorization: Bearer $MESSAGING_TOKEN"
 *     and answer 2xx with an optional { id }.
 * A failed send is retried with exponential back-off (1, 2, 4 … minutes, up to 8 attempts),
 * then marked FAILED for an administrator to look at. With no gateway configured:
 *   - in the demonstration (DEMO_MODE=1) a sandbox marks the message sent, labelled "sandbox";
 *   - otherwise the message stays queued with the reason, so nothing is reported as sent
 *     that was not.
 */
import { db, Db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden, notFound, conflict } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { renderAttachments } from "./templates.service.js";

const MAX_ATTEMPTS = 8;
export const isEmail = (s: any) => typeof s === "string" && /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(s.trim());
export const isPhone = (s: any) => typeof s === "string" && /^\+?[0-9 -]{7,20}$/.test(s.trim());

export async function queueMessage(c: Db, m: { channel: "EMAIL" | "SMS"; to: string; subject?: string; body: string; entity?: string; entityRef?: string; actor: string }) {
  if (m.channel === "EMAIL" && !isEmail(m.to)) throw badRequest("message.invalid_email");
  if (m.channel === "SMS" && !isPhone(m.to)) throw badRequest("message.invalid_phone");
  const body = m.channel === "SMS" ? m.body.slice(0, 480) : m.body;
  const r = (await c.query(`INSERT INTO outbound_messages (channel, recipient, subject, body, entity, entity_ref, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [m.channel, m.to.trim(), m.subject ?? null, body, m.entity ?? null, m.entityRef ?? null, m.actor])).rows[0];
  return { id: r.id };
}

function gateway(channel: string) {
  return channel === "EMAIL" ? process.env.EMAIL_GATEWAY_URL : process.env.SMS_GATEWAY_URL;
}

async function sendOne(m: any): Promise<{ ok: boolean; provider: string; ref?: string; error?: string }> {
  const url = gateway(m.channel);
  if (!url && process.env.DEMO_MODE !== "1") return { ok: false, provider: "none", error: "no gateway configured" };
  // the printed form, rendered for the recipient now (GS 1.5.6)
  const { files, notes } = m.channel === "EMAIL" ? await renderAttachments(m) : { files: [], notes: [] };
  if (notes.length) await db().query("UPDATE outbound_messages SET attachments = $2 WHERE id = $1", [m.id, JSON.stringify(notes)]);
  if (!url) return { ok: true, provider: "sandbox", ref: `SBX-${m.id}` };
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${process.env.MESSAGING_TOKEN ?? ""}` },
      body: JSON.stringify({ to: m.recipient, subject: m.subject ?? undefined, body: m.body, reference: `MSG-${m.id}`, attachments: files.length ? files : undefined }), signal: AbortSignal.timeout(30_000) });
    if (!r.ok) return { ok: false, provider: "gateway", error: `HTTP ${r.status}` };
    const j: any = await r.json().catch(() => ({}));
    return { ok: true, provider: "gateway", ref: j?.id ? String(j.id) : undefined };
  } catch (e: any) { return { ok: false, provider: "gateway", error: String(e?.message ?? e).slice(0, 200) }; }
}

/** Sends what is due; returns how many were sent and failed. */
export async function sendDue(limit = 50) {
  const due = (await db().query(`SELECT * FROM outbound_messages WHERE status = 'QUEUED' AND next_attempt_at <= now() ORDER BY id LIMIT $1`, [limit])).rows;
  let sent = 0, failed = 0;
  for (const m of due) {
    const out = await sendOne(m);
    if (out.ok) {
      await db().query("UPDATE outbound_messages SET status = 'SENT', sent_at = now(), attempts = attempts + 1, provider = $2, provider_ref = $3, last_error = NULL WHERE id = $1 AND status = 'QUEUED'", [m.id, out.provider, out.ref ?? null]);
      sent++;
    } else {
      const attempts = m.attempts + 1;
      // no gateway at all is a configuration matter: keep it queued and look again in an hour
      const final = out.provider !== "none" && attempts >= MAX_ATTEMPTS;
      const wait = out.provider === "none" ? 60 : Math.min(2 ** (attempts - 1), 240);
      await db().query(`UPDATE outbound_messages SET attempts = $2, last_error = $3, provider = $4, status = $5, next_attempt_at = now() + ($6 || ' minutes')::interval WHERE id = $1`,
        [m.id, attempts, out.error, out.provider, final ? "FAILED" : "QUEUED", String(wait)]);
      if (final) failed++;
    }
  }
  return { sent, failed, looked: due.length };
}

let timer: NodeJS.Timeout | null = null;
export function startOutbox(everyMs = 60_000) {
  if (timer) return;
  timer = setInterval(() => { sendDue().catch(e => console.error("outbox:", e?.message ?? e)); }, everyMs);
  timer.unref?.();
}

const READERS = ["ADMIN", "REVENUE_OFFICER", "TREASURY_HQ", "AUDITOR", "HELPDESK"];
export async function listMessages(u: AuthUser, q: { status?: string; entityRef?: string }) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT id, channel, recipient, subject, body, entity, entity_ref, status, attempts, last_error, provider, provider_ref, created_by, created_at, sent_at, attachments, template_id
       FROM outbound_messages WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR entity_ref = $2) ORDER BY id DESC LIMIT 300`,
    [q.status ?? null, q.entityRef ?? null])).rows;
}
/** An administrator sends a failed message again now. */
export async function retryMessage(u: AuthUser, id: number) {
  if (u.role !== "ADMIN") throw forbidden();
  const m = (await db().query("SELECT status FROM outbound_messages WHERE id = $1", [id])).rows[0];
  if (!m) throw notFound();
  if (m.status === "SENT") throw conflict("message.already_sent");
  await db().query("UPDATE outbound_messages SET status = 'QUEUED', attempts = 0, next_attempt_at = now() WHERE id = $1", [id]);
  await audit(db(), { actor: u.username, action: "message.retry", entity: "outbound_message", entityId: id });
  await sendDue(10);
  return (await db().query("SELECT status, provider, last_error FROM outbound_messages WHERE id = $1", [id])).rows[0];
}
