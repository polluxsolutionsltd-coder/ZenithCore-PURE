/**
 * GS 1.5.6: notifications by email and SMS, from templates the Ministry maintains.
 *
 * Every workflow notification (a request waiting for approval, a payment settled, a release to approve…)
 * appears in the user's inbox. When the Ministry has set up a template for that event and channel, it is
 * also sent by email and/or SMS to each recipient who has an address and has not turned that channel off,
 * in the recipient's language. An email template may attach the printed form of the record (for example
 * the payment request), rendered for the recipient – with its copy number and verification code – when
 * the message is sent.
 *
 * Templates: one per event, channel and language; placeholders in braces – {ref}, {amount}, {name},
 * {link} and any parameter of the event. Changes are audited and take effect immediately.
 */
import { db, Db, tx } from "../../db/index.js";
import { AuthUser, badRequest, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { isEmail, isPhone } from "./outbox.service.js";

const LANGS = ["ar", "en", "fr"] as const;
const ADMIN = ["ADMIN"];
let dict: Record<string, Record<string, string>> | null = null;
async function messages() {
  if (!dict) dict = (await import("../../../../web/src/i18n/messages.js")).MESSAGES as any;
  return dict!;
}
const publicUrl = () => (process.env.PUBLIC_URL ?? "http://localhost:8080").replace(/\/$/, "");

/** Fills {placeholders}; numbers get digit grouping, unknown placeholders stay as written. */
export function fill(text: string, params: Record<string, any>, lang: string) {
  return text.replace(/\{([a-zA-Z_]+)\}/g, (m, k) => {
    const v = params[k];
    if (v === undefined || v === null) return m;
    return typeof v === "number" ? v.toLocaleString(lang === "ar" ? "ar-SY" : lang === "fr" ? "fr-FR" : "en-US") : String(v);
  });
}

/** Called by notify(): queues the email and SMS that the event's templates call for. */
export async function deliver(c: Db, n: { userId?: number; role?: string; orgId?: string; key: string; params?: any; documentId?: number }) {
  const tpl = (await c.query("SELECT * FROM message_templates WHERE event = $1 AND active", [n.key])).rows;
  if (!tpl.length) return 0;
  const users = (await c.query(
    `SELECT id, username, lang, email, mobile, notify_email, notify_sms, full_name_en, full_name_ar FROM users
      WHERE active AND (($1::int IS NOT NULL AND id = $1) OR ($1::int IS NULL AND role = $2 AND ($3::text IS NULL OR org_id = $3)))`,
    [n.userId ?? null, n.role ?? null, n.orgId ?? null])).rows;
  let queued = 0;
  for (const u of users) {
    for (const channel of ["EMAIL", "SMS"] as const) {
      const to = channel === "EMAIL" ? (u.notify_email && isEmail(u.email) ? u.email : null) : (u.notify_sms && isPhone(u.mobile) ? u.mobile : null);
      if (!to) continue;
      const lang = LANGS.includes(u.lang) ? u.lang : "ar";
      const t = tpl.find((x: any) => x.channel === channel && x.lang === lang) ?? tpl.find((x: any) => x.channel === channel && x.lang === "ar") ?? tpl.find((x: any) => x.channel === channel);
      if (!t) continue;
      const params = { ...(n.params ?? {}), name: lang === "ar" ? (u.full_name_ar || u.username) : (u.full_name_en || u.username),
        link: n.documentId ? `${publicUrl()}/#/documents/${n.documentId}` : publicUrl() };
      const body = fill(t.body, params, t.lang);
      const attachments = channel === "EMAIL" && t.attach_form && (n.documentId ?? n.params?.id) ? [{ form: t.attach_form, id: String(n.documentId ?? n.params.id), lang: t.lang }] : [];
      await c.query(
        `INSERT INTO outbound_messages (channel, recipient, subject, body, entity, entity_ref, created_by, attachments, template_id, user_id) VALUES ($1,$2,$3,$4,$5,$6,'system',$7,$8,$9)`,
        [channel, to, channel === "EMAIL" ? fill(t.subject ?? "", params, t.lang) || null : null, channel === "SMS" ? body.slice(0, 480) : body,
          "notification", n.params?.ref ?? (n.documentId ? String(n.documentId) : n.key), JSON.stringify(attachments), t.id, u.id]);
      queued++;
    }
  }
  return queued;
}

/* ---------------- administration ---------------- */

export async function listTemplates(u: AuthUser) {
  if (![...ADMIN, "AUDITOR"].includes(u.role)) throw forbidden();
  const rows = (await db().query("SELECT * FROM message_templates ORDER BY event, channel, lang")).rows;
  // the events that exist, with the inbox wording to start a template from
  const m = await messages();
  const events = Object.keys(m.en).filter(k => k.startsWith("notif.")).map(k => k.slice(6)).sort()
    .map(e => ({ event: e, en: m.en[`notif.${e}`], ar: m.ar[`notif.${e}`], fr: m.fr[`notif.${e}`] }));
  return { templates: rows, events, forms: (await import("../print/print.service.js")).FORMS };
}

export async function saveTemplate(u: AuthUser, b: { event?: string; channel?: string; lang?: string; subject?: string; body?: string; attachForm?: string | null; active?: boolean }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  const m = await messages();
  const event = String(b?.event ?? "");
  if (!m.en[`notif.${event}`]) throw badRequest("message.unknown_event");
  if (!["EMAIL", "SMS"].includes(b?.channel ?? "")) throw badRequest("message.bad_channel");
  if (!LANGS.includes(b?.lang as any)) throw badRequest("message.bad_lang");
  const body = String(b?.body ?? "").trim();
  if (!body || body.length > (b.channel === "SMS" ? 480 : 8000)) throw badRequest("message.bad_body");
  const subject = b.channel === "EMAIL" ? String(b?.subject ?? "").trim() : null;
  if (b.channel === "EMAIL" && !subject) throw badRequest("message.subject_required");
  const { FORMS } = await import("../print/print.service.js");
  const form = b.channel === "EMAIL" && b.attachForm ? String(b.attachForm) : null;
  if (form && !(FORMS as readonly string[]).includes(form)) throw badRequest("message.bad_form");
  return tx(async c => {
    const r = (await c.query(
      `INSERT INTO message_templates (event, channel, lang, subject, body, attach_form, active, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (event, channel, lang) DO UPDATE SET subject = $4, body = $5, attach_form = $6, active = $7, updated_by = $8, updated_at = now() RETURNING *`,
      [event, b.channel, b.lang, subject, body, form, b.active !== false, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "message.template_saved", entity: "message_template", entityId: r.id, data: { event, channel: b.channel, lang: b.lang, active: r.active, attachForm: form } });
    return r;
  });
}

export async function previewTemplate(u: AuthUser, b: { body?: string; subject?: string; lang?: string }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  const sample = { ref: "PR-2026-000123", amount: 1250000, name: "Rania Haddad", link: `${publicUrl()}/#/documents/123`, po: "PO-2026-000045", reason: "…" };
  return { subject: fill(String(b?.subject ?? ""), sample, b?.lang ?? "en"), body: fill(String(b?.body ?? ""), sample, b?.lang ?? "en") };
}

/* ---------------- each user's own addresses and choices ---------------- */

export async function myContact(u: AuthUser) {
  return (await db().query("SELECT email, mobile, notify_email, notify_sms FROM users WHERE id = $1", [u.id])).rows[0];
}
export async function saveMyContact(u: AuthUser, b: { email?: string | null; mobile?: string | null; notifyEmail?: boolean; notifySms?: boolean }) {
  const email = b?.email ? String(b.email).trim() : null, mobile = b?.mobile ? String(b.mobile).trim() : null;
  if (email && !isEmail(email)) throw badRequest("message.invalid_email");
  if (mobile && !isPhone(mobile)) throw badRequest("message.invalid_phone");
  return tx(async c => {
    const r = (await c.query("UPDATE users SET email = $2, mobile = $3, notify_email = $4, notify_sms = $5 WHERE id = $1 RETURNING email, mobile, notify_email, notify_sms",
      [u.id, email, mobile, b?.notifyEmail !== false, b?.notifySms === true])).rows[0];
    if (!r) throw notFound();
    await audit(c, { actor: u.username, action: "user.contact_updated", entity: "user", entityId: u.id, data: { email: !!email, mobile: !!mobile, notifyEmail: r.notify_email, notifySms: r.notify_sms } });
    return r;
  });
}

/** Renders a message's attachments for its recipient, at sending time. */
export async function renderAttachments(m: any) {
  const list: any[] = (Array.isArray(m.attachments) ? m.attachments : typeof m.attachments === "string" ? JSON.parse(m.attachments || "[]") : [])
    .map((a: any) => ({ form: a.form, id: a.id, lang: a.lang })); // each attempt renders afresh
  if (!list.length || !m.user_id) return { files: [] as any[], notes: [] as any[] };
  const u = (await db().query("SELECT id, username, role, org_id FROM users WHERE id = $1", [m.user_id])).rows[0];
  const { printForm } = await import("../print/print.service.js");
  const files: any[] = [], notes: any[] = [];
  for (const a of list) {
    try {
      const out = await printForm({ id: u.id, username: u.username, role: u.role, orgId: u.org_id } as AuthUser, a.form, a.id, a.lang ?? "ar", publicUrl());
      files.push({ filename: out.filename, contentType: "application/pdf", content: Buffer.from(out.pdf).toString("base64") });
      notes.push({ ...a, filename: out.filename, bytes: out.pdf.length, code: out.code, copy: out.copyNo, sha256: (await import("node:crypto")).createHash("sha256").update(out.pdf).digest("hex") });
    } catch (e: any) { notes.push({ ...a, error: String(e?.code ?? e?.message ?? e).slice(0, 80) }); }
  }
  return { files, notes };
}
