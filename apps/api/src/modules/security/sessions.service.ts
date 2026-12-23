/**
 * Stage 9 (GS 1.5.10) – sessions, workstations and the access trail.
 *
 *  - Every sign-in opens a session (its id travels in the token). A session ends when the user signs out,
 *    after the inactivity time set at the global level (SECURITY.idleMinutes), or when an administrator ends it.
 *  - Each browser keeps a workstation identifier; requests carry it with the address. After
 *    SECURITY.workstationLockAfter failed sign-ins in a row from the same workstation (whatever the account),
 *    the workstation is disabled until a security administrator enables it again (a request without the
 *    identifier is counted by address, and locked by address only when SECURITY.lockByAddress is set, since
 *    many workstations can share one address). Accounts still lock after
 *    SECURITY.maxFailedLogins failures.
 *  - Remote users – signing in from outside the networks in SECURITY.internalNetworks – need their own access
 *    code (the authenticator's second step) when SECURITY.remoteSecondStep is set.
 *  - Every request is written to the access trail: date and time, workstation, address, user, the function
 *    (route), the mode (view, add, modify, delete, sign-in) and the outcome. Changes to data are captured with
 *    their before and after values by the database (data_changes). Neither trail can be changed or deleted.
 */
import crypto from "node:crypto";
import http from "node:http";
import { db, tx, Db } from "../../db/index.js";
import { AppError, AuthUser, badRequest, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { getRule, ruleChanged } from "../rules/rules.service.js";
import { moduleOf, operationOf } from "../users/groups.service.js";

export type Policy = { maxFailedLogins: number; workstationLockAfter: number; lockByAddress: boolean; idleMinutes: number; remoteSecondStep: boolean; internalNetworks: string[]; accessLogDays: number };
const DEFAULT: Policy = { maxFailedLogins: Number(process.env.LOGIN_MAX_FAILED ?? 5), workstationLockAfter: 3, lockByAddress: false, idleMinutes: 30, remoteSecondStep: false,
  internalNetworks: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "::1/128"], accessLogDays: 400 };
let cached: { at: number; p: Policy } | null = null;
export async function policy(c: Db = db()): Promise<Policy> {
  if (cached && Date.now() - cached.at < 30_000) return cached.p;
  const r = (await getRule("SECURITY", [], undefined, c)) ?? {};
  const p = { ...DEFAULT, ...Object.fromEntries(Object.entries(r).filter(([k]) => k in DEFAULT)) } as Policy;
  cached = { at: Date.now(), p };
  return p;
}
export const forgetPolicy = () => { cached = null; };
ruleChanged.push(k => { if (k === "SECURITY") forgetPolicy(); });

/* ---------------- where a request comes from ---------------- */

export function clientIp(req: http.IncomingMessage) {
  return ((process.env.TRUST_PROXY === "1" ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "") || req.socket.remoteAddress || "?").replace(/^::ffff:/, "");
}
export function workstationOf(req: http.IncomingMessage) {
  const w = String(req.headers["x-workstation-id"] ?? "").trim();
  return /^[A-Za-z0-9_-]{8,80}$/.test(w) ? `ws:${w}` : `ip:${clientIp(req)}`;
}

function ipv4ToInt(ip: string) { const p = ip.split(".").map(Number); return p.length === 4 && p.every(n => n >= 0 && n <= 255) ? ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3] : null; }
/** Whether an address is inside one of the networks (IPv4 CIDR; IPv6 by exact prefix match). */
export function inNetworks(ip: string, nets: string[]) {
  for (const n of nets) {
    const [base, bits] = n.split("/");
    if (base.includes(":") || ip.includes(":")) { if (ip === base || (bits && ip.startsWith(base.replace(/::$/, ":")))) return true; continue; }
    const a = ipv4ToInt(ip), b = ipv4ToInt(base), m = Number(bits ?? 32);
    if (a === null || b === null) continue;
    const mask = m === 0 ? 0 : (~0 << (32 - m)) >>> 0;
    if ((a & mask) === (b & mask)) return true;
  }
  return false;
}
export type ClientInfo = { ip: string; workstation: string; remote: boolean };
export async function clientInfo(req: http.IncomingMessage): Promise<ClientInfo> {
  const ip = clientIp(req), p = await policy();
  return { ip, workstation: workstationOf(req), remote: !inNetworks(ip, p.internalNetworks) };
}

/* ---------------- workstations ---------------- */

export async function checkWorkstation(info: ClientInfo) {
  const w = (await db().query("SELECT locked_at FROM workstations WHERE id = $1", [info.workstation])).rows[0];
  if (w?.locked_at) {
    await tx(c => audit(c, { actor: "?", action: "auth.workstation_refused", entity: "workstation", entityId: info.workstation, data: { ip: info.ip } }));
    throw new AppError(423, "auth.workstation_locked");
  }
}
/** A failed sign-in from a workstation; disables it at the limit. */
export async function workstationFailed(c: Db, info: ClientInfo, username: string) {
  const p = await policy(c);
  const r = (await c.query(
    `INSERT INTO workstations (id, last_ip, failed_in_row) VALUES ($1,$2,1)
     ON CONFLICT (id) DO UPDATE SET failed_in_row = workstations.failed_in_row + 1, last_ip = $2, last_seen_at = now() RETURNING failed_in_row`, [info.workstation, info.ip])).rows[0];
  // a workstation is the browser that identifies itself; an address alone may be many workstations behind one router
  if (r.failed_in_row >= p.workstationLockAfter && (info.workstation.startsWith("ws:") || p.lockByAddress)) {
    await c.query("UPDATE workstations SET locked_at = now(), locked_reason = $2 WHERE id = $1 AND locked_at IS NULL", [info.workstation, `${r.failed_in_row} failed sign-ins in a row (last: ${username})`]);
    await audit(c, { actor: username || "?", action: "auth.workstation_locked", entity: "workstation", entityId: info.workstation, data: { ip: info.ip, failures: r.failed_in_row } });
  }
}
export async function workstationOk(c: Db, info: ClientInfo) {
  await c.query(`INSERT INTO workstations (id, last_ip) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET failed_in_row = 0, last_ip = $2, last_seen_at = now()`, [info.workstation, info.ip]);
}

const ADMINS = ["ADMIN"];
export async function listWorkstations(u: AuthUser) {
  if (![...ADMINS, "AUDITOR"].includes(u.role)) throw forbidden();
  return (await db().query("SELECT * FROM workstations ORDER BY locked_at DESC NULLS LAST, last_seen_at DESC LIMIT 300")).rows;
}
export async function unlockWorkstation(u: AuthUser, id: string, reason: string) {
  if (!ADMINS.includes(u.role)) throw forbidden();
  if ((reason ?? "").trim().length < 10) throw badRequest("auth.reason_required");
  return tx(async c => {
    const w = (await c.query("SELECT locked_at FROM workstations WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!w) throw notFound();
    await c.query("UPDATE workstations SET locked_at = NULL, locked_reason = NULL, failed_in_row = 0, unlocked_by = $2, unlocked_at = now() WHERE id = $1", [id, u.username]);
    await audit(c, { actor: u.username, action: "auth.workstation_unlocked", entity: "workstation", entityId: id, data: { reason: reason.trim() } });
    return { id, locked: false };
  });
}

/* ---------------- sessions ---------------- */

export async function openSession(c: Db, userId: number, info: ClientInfo | undefined, method: "PASSWORD" | "SSO" = "PASSWORD") {
  const sid = crypto.randomBytes(18).toString("base64url");
  await c.query("INSERT INTO sessions (sid, user_id, workstation, ip, remote, method) VALUES ($1,$2,$3,$4,$5,$6)",
    [sid, userId, info?.workstation ?? null, info?.ip ?? null, info?.remote ?? false, method]);
  if (info) await workstationOk(c, info);
  return sid;
}

/**
 * Whether a session is still open; it ends after the inactivity time. Activity is recorded at most once a
 * minute. Returns the reason it ended, or null.
 */
export async function touchSession(sid: string): Promise<string | null> {
  const s = (await db().query("SELECT ended_at, end_reason, extract(epoch FROM now() - last_seen_at)::float8 AS idle FROM sessions WHERE sid = $1", [sid])).rows[0];
  if (!s) return "unknown";
  if (s.ended_at) return s.end_reason ?? "ended";
  const p = await policy();
  if (p.idleMinutes > 0 && s.idle > p.idleMinutes * 60) {
    await db().query("UPDATE sessions SET ended_at = now(), end_reason = 'IDLE' WHERE sid = $1 AND ended_at IS NULL", [sid]);
    return "IDLE";
  }
  if (s.idle > 60) await db().query("UPDATE sessions SET last_seen_at = now() WHERE sid = $1", [sid]);
  return null;
}

export async function signOut(u: AuthUser) {
  if (!u.sid) return { ok: true };
  await tx(async c => {
    await c.query("UPDATE sessions SET ended_at = now(), end_reason = 'SIGNED_OUT' WHERE sid = $1 AND ended_at IS NULL", [u.sid]);
    await audit(c, { actor: u.username, action: "auth.signed_out", entity: "session", entityId: u.sid! });
  });
  return { ok: true };
}

export async function listSessions(u: AuthUser, q: { active?: string }) {
  if (![...ADMINS, "AUDITOR"].includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT s.sid, u.username, u.role, s.workstation, s.ip, s.remote, s.method, s.started_at, s.last_seen_at, s.ended_at, s.end_reason
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE ($1::boolean IS NOT TRUE OR s.ended_at IS NULL) ORDER BY s.started_at DESC LIMIT 300`, [q.active === "1"])).rows;
}
export async function endSession(u: AuthUser, sid: string) {
  if (!ADMINS.includes(u.role)) throw forbidden();
  await tx(async c => {
    const r = await c.query("UPDATE sessions SET ended_at = now(), end_reason = 'ENDED_BY_ADMIN' WHERE sid = $1 AND ended_at IS NULL RETURNING user_id", [sid]);
    if (!r.rows[0]) throw notFound();
    await audit(c, { actor: u.username, action: "auth.session_ended_by_admin", entity: "session", entityId: sid });
  });
  return { sid, ended: true };
}

/* ---------------- the access trail ---------------- */

const MODE: Record<string, string> = { R: "VIEW", C: "ADD", U: "MODIFY", D: "DELETE" };
let buffer: any[] = [];
let flushing: Promise<void> | null = null;
const SKIP = /^\/api\/(health|metrics|ready)$/;

/** Records a request in the access trail (written in small batches, off the request's path). */
export function logAccess(e: { req: http.IncomingMessage; user?: AuthUser; path: string; route?: string; status: number; ms: number; correlationId: string }) {
  if (SKIP.test(e.path)) return;
  const method = e.req.method ?? "GET";
  const signIn = /^\/api\/auth\/(login|login\/second-step|sso\/callback)$/.test(e.path);
  buffer.push([e.user?.id ?? null, e.user?.username ?? null, e.user?.role ?? null, workstationOf(e.req), clientIp(e.req), method, e.path.slice(0, 300),
    e.route ?? e.path, moduleOf(e.path), signIn ? "SIGN_IN" : MODE[operationOf(method, e.path)], e.status, e.ms, e.correlationId]);
  if (buffer.length >= 200) void flushAccess();
}
export async function flushAccess() {
  if (flushing) return flushing;
  if (!buffer.length) return;
  const rows = buffer.splice(0, 500);
  flushing = (async () => {
    try {
      const vals: any[] = [], ph: string[] = [];
      rows.forEach((r, i) => { ph.push(`(${r.map((_: any, j: number) => `$${i * 13 + j + 1}`).join(",")})`); vals.push(...r); });
      await db().query(`INSERT INTO access_log (user_id, username, role, workstation, ip, method, path, function, module, mode, status, ms, correlation_id) VALUES ${ph.join(",")}`, vals);
    } catch (e: any) { console.error("access log:", e?.message ?? e); }
    finally { flushing = null; }
  })();
  return flushing;
}
let timer: NodeJS.Timeout | null = null;
export function startAccessLog() {
  if (timer) return;
  timer = setInterval(() => { void flushAccess(); }, 2000);
  timer.unref?.();
}

/** Deletes access trail entries older than the retention period (the only deletion the trail allows). */
export async function purgeAccessLog() {
  const p = await policy();
  return tx(async c => {
    await c.query("SELECT set_config('zc.retention', 'on', true)");
    const r = await c.query("DELETE FROM access_log WHERE ts < now() - ($1 || ' days')::interval", [String(p.accessLogDays)]);
    return { deleted: (r as any).rowCount ?? 0 };
  });
}

/* ---------------- viewing the trails by date ---------------- */

const TRAIL_ROLES = ["ADMIN", "AUDITOR"];
export async function trail(u: AuthUser, q: { kind?: string; from?: string; to?: string; user?: string; mode?: string; table?: string; workstation?: string }) {
  if (!TRAIL_ROLES.includes(u.role)) throw forbidden();
  const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const to = isDate(q.to) ? q.to! : new Date().toISOString().slice(0, 10), from = isDate(q.from) ? q.from! : to;
  if (from > to) throw badRequest("audit.invalid_period");
  const kind = ["access", "changes", "events"].includes(q.kind ?? "") ? q.kind! : "access";
  const c = db();
  if (kind === "access") return { kind, from, to, rows: (await c.query(
    `SELECT id, ts, username, role, workstation, ip, function, module, mode, status, ms FROM access_log
      WHERE ts >= $1::date AND ts < $2::date + 1 AND ($3::text IS NULL OR username = $3) AND ($4::text IS NULL OR mode = $4) AND ($5::text IS NULL OR workstation = $5)
      ORDER BY id DESC LIMIT 2000`, [from, to, q.user || null, q.mode || null, q.workstation || null])).rows };
  if (kind === "changes") return { kind, from, to, rows: (await c.query(
    `SELECT id, ts, actor, ip, workstation, function, table_name, row_key, op, before, after FROM data_changes
      WHERE ts >= $1::date AND ts < $2::date + 1 AND ($3::text IS NULL OR actor = $3) AND ($4::text IS NULL OR op = $4) AND ($5::text IS NULL OR table_name = $5)
      ORDER BY id DESC LIMIT 2000`, [from, to, q.user || null, q.mode || null, q.table || null])).rows };
  return { kind, from, to, rows: (await c.query(
    `SELECT id, ts, actor, action, entity, entity_id, data FROM audit_log WHERE ts >= $1::date AND ts < $2::date + 1 AND ($3::text IS NULL OR actor = $3) ORDER BY id DESC LIMIT 2000`,
    [from, to, q.user || null])).rows };
}
