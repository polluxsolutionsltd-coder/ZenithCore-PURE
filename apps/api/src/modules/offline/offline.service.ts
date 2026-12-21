/**
 * RFP 2.18: the central side of offline work – each device's queue (sync dashboard) and the
 * exception queue where an offline item the server refused, or a user discarded, is kept with
 * both versions for an authorised review. Nothing captured offline disappears unseen.
 */
import { db, tx } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

/** A device left with queued items is overdue when it has not synced for 15 minutes (2.18.2). */
export const SYNC_INTERVAL_MINUTES = 15;
const REVIEWERS = ["ADMIN", "HELPDESK"];
const READERS = ["ADMIN", "HELPDESK", "AUDITOR"];
const devOk = (d: any) => typeof d === "string" && d.length >= 4 && d.length <= 80;
const count = (n: any) => Number.isInteger(n) && n >= 0 && n < 100_000;

export async function reportSync(u: AuthUser, x: { deviceId?: string; pending?: number; sent?: number; failed?: number; oldestQueuedAt?: string | null }, userAgent?: string) {
  if (!devOk(x?.deviceId) || !count(x.pending) || !count(x.sent ?? 0) || !count(x.failed ?? 0)) throw badRequest("offline.invalid_report");
  const oldest = x.oldestQueuedAt && !Number.isNaN(Date.parse(x.oldestQueuedAt)) ? new Date(x.oldestQueuedAt).toISOString() : null;
  await db().query(
    `INSERT INTO offline_devices (user_id, device_id, pending, oldest_queued_at, sent_total, failed_total, last_sync_at, user_agent) VALUES ($1,$2,$3,$4,$5,$6,now(),$7)
     ON CONFLICT (user_id, device_id) DO UPDATE SET pending = $3, oldest_queued_at = $4, sent_total = offline_devices.sent_total + $5,
       failed_total = offline_devices.failed_total + $6, last_sync_at = now(), user_agent = $7`,
    [u.id, x.deviceId, x.pending, oldest, x.sent ?? 0, x.failed ?? 0, (userAgent ?? "").slice(0, 200)]);
  return { ok: true, syncEveryMinutes: SYNC_INTERVAL_MINUTES };
}

/** What the server holds for the same client reference, so the reviewer sees both versions. */
async function serverVersion(u: AuthUser, path: string, clientRef: string) {
  if (path === "/api/documents") return (await db().query("SELECT id, ref, status, amount::float8 AS amount, currency, created_at FROM documents WHERE created_by = $1 AND client_ref = $2", [u.id, clientRef])).rows[0] ?? null;
  if (path === "/api/receipts") return (await db().query("SELECT id, ref, status, amount::float8 AS amount, created_at FROM receipts WHERE issued_by = $1 AND client_ref = $2", [u.id, clientRef])).rows[0] ?? null;
  return null;
}

export async function reportException(u: AuthUser, x: { deviceId?: string; clientRef?: string; path?: string; body?: any; error?: string; capturedAt?: string; reason?: string }) {
  if (!devOk(x?.deviceId) || typeof x.clientRef !== "string" || !/^[A-Za-z0-9-]{8,80}$/.test(x.clientRef) || typeof x.path !== "string" || !x.path.startsWith("/api/")
    || x.body === undefined || Number.isNaN(Date.parse(x.capturedAt ?? "")) || !["REFUSED", "DISCARDED"].includes(x.reason ?? "")) throw badRequest("offline.invalid_report");
  if (JSON.stringify(x.body).length > 200_000) throw badRequest("offline.invalid_report");
  return tx(async c => {
    const r = (await c.query(
      `INSERT INTO offline_exceptions (user_id, device_id, client_ref, path, body, server_version, error, reason, captured_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (user_id, client_ref, reason) DO NOTHING RETURNING id`,
      [u.id, x.deviceId, x.clientRef, x.path, JSON.stringify(x.body), JSON.stringify(await serverVersion(u, x.path!, x.clientRef!)), String(x.error ?? "").slice(0, 120), x.reason, new Date(x.capturedAt!).toISOString()])).rows[0];
    if (r) await audit(c, { actor: u.username, action: `offline.${x.reason === "DISCARDED" ? "discarded" : "refused"}`, entity: "offline_exception", entityId: r.id,
      data: { clientRef: x.clientRef, path: x.path, error: x.error, offline: { capturedAt: x.capturedAt, deviceId: x.deviceId, clientRef: x.clientRef } } });
    return { id: r?.id ?? null, recorded: !!r };
  });
}

/** The sync dashboard: devices, their queues and how late they are; the open exceptions. */
export async function status(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const devices = (await db().query(
    `SELECT d.*, u.username, u.role, u.org_id, (d.pending > 0 AND d.last_sync_at < now() - make_interval(mins => $1)) AS overdue
       FROM offline_devices d JOIN users u ON u.id = d.user_id ORDER BY d.pending DESC, d.last_sync_at DESC LIMIT 500`, [SYNC_INTERVAL_MINUTES])).rows;
  const exceptions = (await db().query(
    `SELECT e.id, e.device_id, e.client_ref, e.path, e.body, e.server_version, e.error, e.reason, e.captured_at, e.reported_at, e.status, e.decided_by, e.decided_at, e.note, u.username
       FROM offline_exceptions e JOIN users u ON u.id = e.user_id ORDER BY (e.status = 'OPEN') DESC, e.id DESC LIMIT 500`)).rows;
  return {
    syncEveryMinutes: SYNC_INTERVAL_MINUTES,
    totals: { devices: devices.length, pending: devices.reduce((s, d) => s + d.pending, 0), overdue: devices.filter(d => d.overdue).length, openExceptions: exceptions.filter(e => e.status === "OPEN").length },
    devices, exceptions: exceptions.map(e => ({ ...e, actions: REVIEWERS.includes(u.role) && e.status === "OPEN" ? ["resolve", "drop"] : [] })),
  };
}

/** An authorised reviewer closes an exception: resolved (re-entered or reconciled) or dropped, always with a note. */
export async function decideException(u: AuthUser, id: number, x: { decision?: string; note?: string }) {
  if (!REVIEWERS.includes(u.role)) throw forbidden();
  if (!["resolve", "drop"].includes(x?.decision ?? "")) throw badRequest("offline.invalid_decision");
  const note = (x.note ?? "").trim();
  if (note.length < 10) throw badRequest("offline.note_required");
  return tx(async c => {
    const e = (await c.query("SELECT * FROM offline_exceptions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!e) throw notFound();
    if (e.status !== "OPEN") throw conflict("offline.already_decided");
    const status = x.decision === "resolve" ? "RESOLVED" : "DROPPED";
    await c.query("UPDATE offline_exceptions SET status = $2, decided_by = $3, decided_at = now(), note = $4 WHERE id = $1", [id, status, u.username, note]);
    await audit(c, { actor: u.username, action: `offline.exception_${x.decision}`, entity: "offline_exception", entityId: id, data: { clientRef: e.client_ref, note } });
    return { id, status };
  });
}
