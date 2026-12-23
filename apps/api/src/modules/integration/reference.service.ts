/**
 * GS 1.5.5: interoperability – reference data for other government systems, change notifications
 * (webhooks) and the interface catalogue.
 *
 *  - Reference data API (/api/v1/reference/…, partner key or OAuth token with scope reference.read):
 *    organisations, the budget classification segments, the chart of accounts, revenue codes, bank
 *    accounts and branches, active suppliers (no bank details) and exchange rates – so e-GP, ITAS,
 *    AMIS and the others use the same codes as SIFMIS. Each list carries a version (a hash of its
 *    content) and accepts If-None-Match, so a partner only downloads what changed.
 *  - Webhooks: a partner subscribes to events (reference.changed, payment.settled …); each delivery is
 *    signed (HMAC-SHA256 over timestamp and body, header x-zc-signature) and retried with back-off.
 *  - Interface catalogue: every interface of RFP Section 2.17 with its counterpart, direction,
 *    protocol, standard and honest status (live, tested against a sandbox, ready, awaiting the
 *    counterpart's system).
 */
import crypto from "node:crypto";
import { db, tx } from "../../db/index.js";
import { AuthUser, badRequest, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { decrypt, encrypt } from "../esign/esign.service.js";
import { rateTable } from "../currency/currency.service.js";

export const DATASETS: Record<string, string> = {
  organisations: "SELECT id, kind, parent_id, governorate, name_en, name_ar, name_fr FROM orgs ORDER BY id",
  "budget-classification": "SELECT segment, code, parent_code, name_en, name_ar, name_fr, active FROM bc_codes ORDER BY segment, code",
  accounts: "SELECT code, class, name_en, name_ar, name_fr, active, retired_from FROM gl_accounts ORDER BY code",
  "revenue-codes": "SELECT code, name_en, name_ar, name_fr, kind, active FROM revenue_codes ORDER BY code",
  "bank-accounts": "SELECT id, kind, name_en, name_ar, name_fr FROM bank_accounts ORDER BY id",
  "bank-branches": "SELECT * FROM bank_branches ORDER BY 1",
  // no bank details or tax identifiers: what other systems need to recognise a supplier
  suppliers: "SELECT ref, name, short_name, registration_no, status FROM suppliers WHERE status = 'ACTIVE' ORDER BY ref",
};

export async function dataset(name: string) {
  if (name === "exchange-rates") {
    const rates = await rateTable();
    const rows = Object.entries(rates).filter(([k]) => k !== "SYP").map(([currency, sypPerUnit]) => ({ currency, sypPerUnit }));
    return withVersion(name, rows);
  }
  const sql = DATASETS[name];
  if (!sql) throw notFound();
  return withVersion(name, (await db().query(sql)).rows);
}
function withVersion(name: string, rows: any[]) {
  const version = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 20);
  return { dataset: name, version, count: rows.length, generatedAt: new Date().toISOString(), rows };
}
export const datasetNames = () => [...Object.keys(DATASETS), "exchange-rates"];

/* ---------------- webhooks ---------------- */

export const EVENTS = ["reference.changed", "payment.settled", "payment.returned", "budget.released", "commitment.approved", "contract.registered"];
const ADMIN = ["ADMIN"];

export async function listSubscriptions(u: AuthUser) {
  if (![...ADMIN, "AUDITOR"].includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT s.id, s.client_id, c.name AS client, s.events, s.url, s.active, s.created_by, s.created_at,
            (SELECT COUNT(*)::int FROM webhook_deliveries d WHERE d.subscription_id = s.id AND d.status = 'SENT') AS sent,
            (SELECT COUNT(*)::int FROM webhook_deliveries d WHERE d.subscription_id = s.id AND d.status = 'FAILED') AS failed,
            (SELECT COUNT(*)::int FROM webhook_deliveries d WHERE d.subscription_id = s.id AND d.status = 'QUEUED') AS queued
       FROM webhook_subscriptions s JOIN api_clients c ON c.id = s.client_id ORDER BY s.id`)).rows;
}
/** Creates a subscription; the signing secret is shown once. */
export async function subscribe(u: AuthUser, b: { clientId?: string; url?: string; events?: string[] }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  const client = (await db().query("SELECT id FROM api_clients WHERE id = $1 AND active", [b?.clientId])).rows[0];
  if (!client) throw badRequest("integration.unknown_client");
  const url = String(b?.url ?? "");
  if (!/^https?:\/\/[^\s]+$/.test(url) || (process.env.NODE_ENV === "production" && !url.startsWith("https://"))) throw badRequest("integration.bad_url");
  const events = (b?.events ?? []).filter(e => EVENTS.includes(e));
  if (!events.length) throw badRequest("integration.no_events");
  const secret = crypto.randomBytes(24).toString("base64url");
  return tx(async c => {
    const r = (await c.query("INSERT INTO webhook_subscriptions (client_id, events, url, secret_enc, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, client_id, events, url, active",
      [client.id, events, url, encrypt(secret), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "integration.webhook_subscribed", entity: "webhook_subscription", entityId: r.id, data: { client: client.id, events, url } });
    return { ...r, secret };
  });
}
export async function unsubscribe(u: AuthUser, id: number) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  return tx(async c => {
    const r = (await c.query("UPDATE webhook_subscriptions SET active = false WHERE id = $1 RETURNING id", [id])).rows[0];
    if (!r) throw notFound();
    await audit(c, { actor: u.username, action: "integration.webhook_stopped", entity: "webhook_subscription", entityId: id });
    return { id, active: false };
  });
}

/** Queues an event for every active subscription to it (call inside the transaction that caused it). */
export async function publish(c: { query: (s: string, v?: any[]) => Promise<any> }, event: string, data: any) {
  await c.query(
    `INSERT INTO webhook_deliveries (subscription_id, event, payload, status)
     SELECT id, $1, $2, 'QUEUED' FROM webhook_subscriptions WHERE active AND $1 = ANY(events)`,
    [event, JSON.stringify({ event, id: crypto.randomUUID(), at: new Date().toISOString(), data })]);
}

export function signature(secret: string, ts: string, body: string) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
}
export async function deliverDue(limit = 50) {
  const due = (await db().query(
    `SELECT d.id, d.event, d.payload, d.attempts, s.url, s.secret_enc FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id
      WHERE d.status = 'QUEUED' AND d.next_attempt_at <= now() AND s.active ORDER BY d.id LIMIT $1`, [limit])).rows;
  let sent = 0;
  for (const d of due) {
    const body = typeof d.payload === "string" ? d.payload : JSON.stringify(d.payload);
    const ts = String(Math.floor(Date.now() / 1000));
    let ok = false, err = "";
    try {
      const r = await fetch(d.url, { method: "POST", headers: { "content-type": "application/json", "x-zc-event": d.event, "x-zc-timestamp": ts, "x-zc-signature": signature(decrypt(d.secret_enc), ts, body), "x-zc-delivery": String(d.id) },
        body, signal: AbortSignal.timeout(10_000) });
      ok = r.ok; if (!ok) err = `HTTP ${r.status}`;
    } catch (e: any) { err = String(e?.message ?? e).slice(0, 200); }
    const attempts = d.attempts + 1;
    if (ok) { await db().query("UPDATE webhook_deliveries SET status = 'SENT', attempts = $2, sent_at = now(), last_error = NULL WHERE id = $1", [d.id, attempts]); sent++; }
    else await db().query(`UPDATE webhook_deliveries SET attempts = $2, last_error = $3, status = $4, next_attempt_at = now() + ($5 || ' minutes')::interval WHERE id = $1`,
      [d.id, attempts, err, attempts >= 8 ? "FAILED" : "QUEUED", String(Math.min(2 ** (attempts - 1), 240))]);
  }
  return { sent, looked: due.length };
}
let timer: NodeJS.Timeout | null = null;
export function startWebhooks(everyMs = 30_000) {
  if (timer) return;
  timer = setInterval(() => { announceReferenceChanges().then(() => deliverDue()).catch(e => console.error("webhooks:", e?.message ?? e)); }, everyMs);
  timer.unref?.();
}

const TABLE_DATASET: Record<string, string> = { orgs: "organisations", bc_codes: "budget-classification", gl_accounts: "accounts", revenue_codes: "revenue-codes",
  bank_accounts: "bank-accounts", bank_branches: "bank-branches", suppliers: "suppliers", rules: "exchange-rates" };
/**
 * Reference data changed: read from the change trail (whatever screen or load made the change) and
 * announced once per dataset to the subscribers, with the URL to read it again.
 */
export async function announceReferenceChanges() {
  return tx(async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('reference:announce'))");
    const last = Number((await c.query("SELECT value FROM system_state WHERE key = 'reference.last_change'")).rows[0]?.value ?? 0);
    const r = (await c.query(
      `SELECT table_name, MAX(id) AS max_id, COUNT(*)::int AS n FROM data_changes WHERE id > $1 AND table_name = ANY($2)
          AND (table_name <> 'rules' OR (COALESCE(after, before)->>'key') = 'FX_RATE') GROUP BY 1`, [last, Object.keys(TABLE_DATASET)])).rows;
    const top = Number((await c.query("SELECT COALESCE(MAX(id), 0) AS m FROM data_changes")).rows[0].m);
    for (const x of r) await publish(c, "reference.changed", { dataset: TABLE_DATASET[x.table_name], changes: x.n, url: `/api/v1/reference/${TABLE_DATASET[x.table_name]}` });
    await c.query("INSERT INTO system_state (key, value) VALUES ('reference.last_change', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()", [String(top)]);
    return r.map((x: any) => TABLE_DATASET[x.table_name]);
  });
}

/* ---------------- the interface catalogue ---------------- */

export async function interfaces(u?: AuthUser) {
  const rows = (await db().query("SELECT * FROM interfaces ORDER BY status, code")).rows;
  const counts = rows.reduce((m: any, r: any) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
  return { rows, counts };
}
