/**
 * Integration gateway: partner authentication, rate limiting, idempotency and
 * the message log behind the monitoring console. Every message in or out of
 * ZenithCore is recorded with its correlation ID.
 */
import http from "node:http";
import { Db, db } from "../../db/index.js";
import { AppError, badRequest, conflict, notFound, unauthorized } from "../../lib/http.js";
import { canonical, sha256, signToken, verifyToken } from "../../lib/security.js";
import crypto from "node:crypto";

export interface ApiClient { id: string; name: string; scopes: string[]; rate_per_minute: number }

/* ---------------- versioning (RFP 2.17.7) ---------------- */
/** Semantic version of the partner API; the two most recent minor versions are served together. */
export const API_VERSION = { current: "1.5.0", supported: ["1.4", "1.5"], deprecationMonths: 12 };
export function versionHeaders(res: http.ServerResponse, req: http.IncomingMessage) {
  res.setHeader("api-version", API_VERSION.current);
  const asked = String(req.headers["accept-version"] ?? "").trim();
  if (asked && !API_VERSION.supported.some(v => asked === v || asked.startsWith(v + ".") || asked === "1")) throw new AppError(406, "integration.version_unsupported", undefined, API_VERSION);
}

/* ---------------- client authentication (RFP 2.17.3) ---------------- */
const ROTATION_DAYS = () => Number(process.env.API_KEY_ROTATION_DAYS ?? 90);
const OVERLAP_DAYS = () => Number(process.env.API_KEY_OVERLAP_DAYS ?? 7);
const TOKEN_TTL = 900;   // 15 minutes

/**
 * Mutual TLS. TLS ends at the reverse proxy, which verifies the partner's client certificate
 * against the partners' CA and forwards the result (see docs/integration-security.md). With
 * MTLS_REQUIRED=1 a request without a verified certificate is refused, and a client with a
 * registered fingerprint must present that certificate.
 */
function checkMtls(req: http.IncomingMessage, fingerprint: string | null) {
  if (process.env.MTLS_REQUIRED !== "1") return;
  if (process.env.TRUST_PROXY !== "1") throw new AppError(500, "integration.mtls_misconfigured");
  if (String(req.headers["x-client-cert-verified"] ?? "") !== "SUCCESS") throw unauthorized("integration.client_certificate_required");
  const presented = String(req.headers["x-client-cert-fingerprint"] ?? "").replace(/:/g, "").toLowerCase();
  if (fingerprint && presented !== fingerprint.replace(/:/g, "").toLowerCase()) throw unauthorized("integration.client_certificate_mismatch");
}

/** The client whose current key – or previous key, during the overlap after a rotation – this is. */
async function clientBySecret(secret: string) {
  const h = sha256(secret);
  return (await db().query(
    `SELECT id, name, scopes, rate_per_minute, key_version, cert_fingerprint FROM api_clients
      WHERE active AND (key_hash = $1 OR (previous_key_hash = $1 AND previous_valid_until > now()))`, [h])).rows[0] as (ApiClient & { key_version: number; cert_fingerprint: string | null }) | undefined;
}

/**
 * Authenticates a partner system: an OAuth 2.0 access token (client credentials grant), or its
 * API key in x-api-key. Only SHA-256 hashes of keys are stored.
 */
export async function clientFromKey(req: http.IncomingMessage, scope: string): Promise<ApiClient> {
  const auth = String(req.headers.authorization ?? "");
  let client: (ApiClient & { cert_fingerprint: string | null }) | undefined;
  if (auth.startsWith("Bearer ")) {
    const p = verifyToken(auth.slice(7));
    if (!p || p.typ !== "client" || typeof p.cid !== "string") throw unauthorized("integration.token_invalid");
    const row = (await db().query("SELECT id, name, scopes, rate_per_minute, key_version, cert_fingerprint FROM api_clients WHERE id = $1 AND active", [p.cid])).rows[0];
    // a token dies with the key it was issued under (rotation or revocation)
    if (!row || row.key_version !== p.kv) throw unauthorized("integration.token_invalid");
    if (!String(p.scope ?? "").split(" ").includes(scope)) throw new AppError(403, "integration.scope_missing");
    client = row;
  } else {
    const key = req.headers["x-api-key"];
    if (typeof key !== "string" || key.length < 16) throw unauthorized("integration.api_key_required");
    client = await clientBySecret(key);
    if (!client) throw unauthorized("integration.api_key_invalid");
  }
  checkMtls(req, client!.cert_fingerprint);
  if (!client!.scopes.includes(scope)) throw new AppError(403, "integration.scope_missing");
  rateLimit(client!);
  return client!;
}

/**
 * OAuth 2.0 token endpoint, client credentials grant (RFC 6749 §4.4). The client authenticates
 * with HTTP Basic (client_id:client_secret) or form fields; the token is short-lived and limited
 * to the scopes asked for, within those granted.
 */
export async function issueToken(req: http.IncomingMessage, body: Record<string, any>) {
  if (body.grant_type !== "client_credentials") throw new AppError(400, "unsupported_grant_type");
  let id = body.client_id, secret = body.client_secret;
  const auth = String(req.headers.authorization ?? "");
  if (auth.startsWith("Basic ")) {
    const raw = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const i = raw.indexOf(":");
    id = decodeURIComponent(raw.slice(0, i)); secret = decodeURIComponent(raw.slice(i + 1));
  }
  if (typeof id !== "string" || typeof secret !== "string" || secret.length < 16) throw unauthorized("invalid_client");
  const c = await clientBySecret(secret);
  if (!c || c.id !== id) throw unauthorized("invalid_client");
  checkMtls(req, c.cert_fingerprint);
  const asked = String(body.scope ?? "").split(/\s+/).filter(Boolean);
  const scope = asked.length ? asked : c.scopes;
  if (asked.some(s => !c.scopes.includes(s))) throw new AppError(400, "invalid_scope");
  rateLimit(c);
  return { access_token: signToken({ typ: "client", cid: c.id, kv: c.key_version, scope: scope.join(" ") }, TOKEN_TTL), token_type: "Bearer", expires_in: TOKEN_TTL, scope: scope.join(" ") };
}

/**
 * Rotates a client's key: the new key is shown once; the old one keeps working for the overlap
 * period so the partner can switch without downtime; tokens issued under the old key stop at once.
 */
export async function rotateKey(c: Db, clientId: string) {
  const key = `zc-${clientId.toLowerCase()}-${crypto.randomBytes(24).toString("base64url")}`;
  const r = await c.query(
    `UPDATE api_clients SET previous_key_hash = key_hash, previous_valid_until = now() + make_interval(days => $3),
            key_hash = $2, key_version = key_version + 1, key_rotated_at = now() WHERE id = $1 RETURNING key_version, previous_valid_until`,
    [clientId, sha256(key), OVERLAP_DAYS()]);
  if (!r.rows.length) throw notFound();
  return { clientId, key, keyVersion: r.rows[0].key_version, previousKeyValidUntil: r.rows[0].previous_valid_until };
}
/** The clients, how old their keys are and whether rotation is due (policy: every API_KEY_ROTATION_DAYS days). */
export async function listClients() {
  const days = ROTATION_DAYS();
  return (await db().query(
    `SELECT id, name, scopes, rate_per_minute, active, key_version, key_rotated_at, previous_valid_until, cert_fingerprint IS NOT NULL AS certificate_registered,
            (now() - key_rotated_at) > make_interval(days => $1) AS rotation_due, (key_rotated_at + make_interval(days => $1)) AS rotate_by
       FROM api_clients ORDER BY id`, [days])).rows.map(r => ({ ...r, rotationDays: days }));
}
export async function setCertificate(c: Db, clientId: string, fingerprint: string | null) {
  const fp = fingerprint ? fingerprint.replace(/:/g, "").toLowerCase() : null;
  if (fp !== null && !/^[0-9a-f]{64}$/.test(fp)) throw badRequest("integration.fingerprint_invalid");
  const r = await c.query("UPDATE api_clients SET cert_fingerprint = $2 WHERE id = $1 RETURNING id", [clientId, fp]);
  if (!r.rows.length) throw notFound();
  return { clientId, certificateRegistered: fp !== null };
}

/** Fixed-window limiter per client (per process; a shared store would be used behind a load balancer). */
const windows = new Map<string, { start: number; count: number }>();
function rateLimit(client: ApiClient) {
  const now = Date.now();
  const w = windows.get(client.id);
  if (!w || now - w.start >= 60_000) { windows.set(client.id, { start: now, count: 1 }); return; }
  if (++w.count > client.rate_per_minute) throw new AppError(429, "integration.rate_limited", undefined, { retryAfterSeconds: Math.ceil((w.start + 60_000 - now) / 1000) });
}
export const resetRateLimits = () => windows.clear();

/**
 * Runs an inbound partner request exactly once per Idempotency-Key.
 * Same key + same body → the stored response is replayed.
 * Same key + different body → 409, nothing is processed.
 */
export async function idempotentInbound<T>(p: {
  client: ApiClient; msgType: string; key: string | undefined; body: any; correlationId: string; res: http.ServerResponse;
  run: () => Promise<{ status: number; body: T; businessRef?: string }>;
}): Promise<{ status: number; body: any; replay: boolean }> {
  if (!p.key || p.key.length < 8 || p.key.length > 128) throw badRequest("integration.idempotency_key_required");
  const hash = sha256(canonical(p.body));
  const started = Date.now();
  const ins = await db().query(
    `INSERT INTO integration_messages (direction, partner, msg_type, correlation_id, idempotency_key, request_hash, status, attempts, request)
     VALUES ('IN', $1, $2, $3, $4, $5, 'PROCESSING', 1, $6)
     ON CONFLICT (partner, msg_type, idempotency_key) WHERE direction = 'IN' AND idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [p.client.id, p.msgType, p.correlationId, p.key, hash, JSON.stringify(p.body)]);
  if (!ins.rows.length) {
    const prev = (await db().query(
      "SELECT id, request_hash, status, http_status, response, correlation_id FROM integration_messages WHERE direction = 'IN' AND partner = $1 AND msg_type = $2 AND idempotency_key = $3",
      [p.client.id, p.msgType, p.key])).rows[0];
    if (prev.request_hash !== hash) throw conflict("integration.idempotency_conflict", { originalCorrelationId: prev.correlation_id });
    if (prev.status === "PROCESSING") throw conflict("integration.in_progress");
    p.res.setHeader("idempotent-replay", "true");
    p.res.setHeader("x-original-correlation-id", prev.correlation_id);
    await db().query("UPDATE integration_messages SET attempts = attempts + 1, updated_at = now() WHERE id = $1", [prev.id]);
    return { status: prev.http_status, body: JSON.parse(prev.response), replay: true };
  }
  const id = ins.rows[0].id;
  try {
    const out = await p.run();
    await db().query("UPDATE integration_messages SET status = $2, http_status = $3, response = $4, business_ref = $5, duration_ms = $6, updated_at = now() WHERE id = $1",
      [id, out.status === 200 ? "PROCESSED" : out.status < 300 ? "PARTIAL" : "REJECTED", out.status, JSON.stringify(out.body), out.businessRef ?? null, Date.now() - started]);
    return { status: out.status, body: out.body, replay: false };
  } catch (e: any) {
    const status = e instanceof AppError ? e.status : 500;
    await db().query("UPDATE integration_messages SET status = 'FAILED', http_status = $2, response = $3, last_error = $4, duration_ms = $5, updated_at = now() WHERE id = $1",
      [id, status, JSON.stringify({ error: e instanceof AppError ? e.code : "server.error", details: e?.details }), String(e?.message ?? e), Date.now() - started]);
    throw e;
  }
}

/** Records an outbound exchange (one row per business message, updated on every attempt). */
export async function startOutbound(c: Db, p: { partner: string; msgType: string; correlationId: string; businessRef: string; request: string }) {
  return (await c.query(
    `INSERT INTO integration_messages (direction, partner, msg_type, correlation_id, status, request, business_ref) VALUES ('OUT', $1, $2, $3, 'SENDING', $4, $5) RETURNING id`,
    [p.partner, p.msgType, p.correlationId, p.request, p.businessRef])).rows[0].id as number;
}

export async function updateOutbound(id: number, f: { status: string; httpStatus?: number | null; response?: string | null; error?: string | null; attempts?: number; durationMs?: number; nextAttemptAt?: Date | null }) {
  await db().query(
    `UPDATE integration_messages SET status = $2, http_status = COALESCE($3, http_status), response = COALESCE($4, response), last_error = $5,
            attempts = COALESCE($6, attempts), duration_ms = COALESCE($7, duration_ms), next_attempt_at = $8, updated_at = now() WHERE id = $1`,
    [id, f.status, f.httpStatus ?? null, f.response ?? null, f.error ?? null, f.attempts ?? null, f.durationMs ?? null, f.nextAttemptAt ?? null]);
}

export async function listMessages(q: { status?: string; partner?: string; direction?: string; correlationId?: string; limit?: number }) {
  const where: string[] = [], vals: any[] = [];
  const add = (sql: string, v: any) => { vals.push(v); where.push(sql.replace("?", "$" + vals.length)); };
  if (q.status) add("status = ?", q.status);
  if (q.partner) add("partner = ?", q.partner);
  if (q.direction) add("direction = ?", q.direction);
  if (q.correlationId) add("correlation_id = ?", q.correlationId);
  vals.push(Math.min(q.limit ?? 100, 500));
  return (await db().query(
    `SELECT id, direction, partner, msg_type, correlation_id, idempotency_key, status, http_status, attempts, last_error, business_ref, duration_ms, created_at, updated_at
       FROM integration_messages ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT $${vals.length}`, vals)).rows;
}

export async function getMessage(id: number) {
  const r = (await db().query("SELECT * FROM integration_messages WHERE id = $1", [id])).rows[0];
  if (!r) throw notFound();
  return r;
}

export async function summary() {
  const rows = (await db().query(
    `SELECT partner, direction, status, COUNT(*)::int AS n, COALESCE(AVG(duration_ms), 0)::int AS avg_ms
       FROM integration_messages WHERE created_at > now() - interval '7 days' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`)).rows;
  const deadLetters = (await db().query("SELECT COUNT(*)::int AS n FROM integration_messages WHERE status = 'DEAD_LETTER'")).rows[0].n;
  return { rows, deadLetters };
}
