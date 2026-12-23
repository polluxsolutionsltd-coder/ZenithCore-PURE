import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppError, Ctx, readJson, send, newCorrelationId, forbidden, unauthorized, conflict, badRequest } from "./lib/http.js";
import { userFromToken } from "./modules/auth/auth.service.js";
import { AuthUser } from "./lib/http.js";

/** Connection-level failures (database down or restarting), as opposed to query errors. */
function dbUnavailable(e: any) {
  return ["ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "57P01", "57P03", "08006", "08001"].includes(e?.code)
    || /Connection terminated|connection is closed|Connection closed/i.test(String(e?.message ?? ""));
}

/** A token is honoured only while its user is active with the same role and organisation. */
async function stillValid(u: AuthUser) {
  const r = await db().query("SELECT active, role, org_id, (extract(epoch FROM sessions_valid_after) * 1000)::float8 AS after FROM users WHERE id = $1", [u.id]);
  const row = r.rows[0];
  if (row?.after && (u.iat ?? 0) < Math.floor(row.after)) return false; // signed out everywhere, or password or two-step sign-in changed since
  return !!row && row.active && row.role === u.role && row.org_id === u.orgId;
}
/** While a user must still set up two-step sign-in, only these calls are open to them. */
const ENROLL_OPEN = ["/api/me", "/api/me/security", "/api/me/mfa/setup", "/api/me/mfa/enable", "/api/me/password", "/api/notifications"];
import { buildRoutes } from "./routes.js";
import { recordRequest } from "./modules/ops/ops.service.js";
import { db } from "./db/index.js";
import { guard as guardAccess } from "./modules/users/groups.service.js";
import { versionHeaders } from "./modules/integration/gateway.service.js";
import { requestContext, type RequestContext } from "./lib/context.js";
import { clientIp, logAccess, touchSession, workstationOf } from "./modules/security/sessions.service.js";
/** What may be captured offline and sent later (RFP 2.18.1): drafts of payment requests, receipts and staff requests. Never payment release, commitments, payroll finalisation or master data. */
export const OFFLINE_ALLOWED = ["/api/documents", "/api/receipts", "/api/portal/requests", "/api/portal/leave"];

const WEB_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2", ".woff": "font/woff", ".webmanifest": "application/manifest+json" };

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  let file = path.join(WEB_DIST, decodeURIComponent(pathname));
  if (!file.startsWith(WEB_DIST)) { res.writeHead(400); return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_DIST, "index.html");
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end("Web app not built. Run: npm run build:web"); }
  // the page and the app script are always revalidated, so a browser never keeps an old version after an update
  const ext = path.extname(file);
  res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream", "x-content-type-options": "nosniff",
    "cache-control": [".html", ".js", ".css", ".json"].includes(ext) ? "no-cache" : "public, max-age=86400" });
  fs.createReadStream(file).pipe(res);
}

export function createServer() {
  const router = buildRoutes();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const correlationId = (req.headers["x-correlation-id"] as string) || newCorrelationId();
    res.setHeader("x-correlation-id", correlationId);
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("content-security-policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (process.env.HSTS === "1") res.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
    if (!url.pathname.startsWith("/api/")) return serveStatic(req, res, url.pathname);

    const started = Date.now();
    let routePath: string | undefined, who: any;
    try {
      const hit = router.match(req.method ?? "GET", url.pathname);
      if (!hit) return send(res, 404, { error: "not_found" });
      routePath = hit.route.path;
      const ctx: Ctx = { req, res, params: hit.params, query: url.searchParams, body: {}, correlationId };
      ctx.user = userFromToken(req.headers.authorization);
      // migration files (base64, up to 10 MB) get a larger body limit, for signed-in users only
      const bigBody = !!ctx.user && (url.pathname.startsWith("/api/migration/") || /^\/api\/hr\/employees\/[^/]+\/documents$/.test(url.pathname));
      if (req.method === "POST" || req.method === "PUT") ctx.body = await readJson(req, bigBody ? 15_000_000 : undefined);
      if (ctx.user && !(await stillValid(ctx.user))) ctx.user = undefined; // deactivated, or role/organisation changed since sign-in
      let ended: string | null = null;
      if (ctx.user?.sid && (ended = await touchSession(ctx.user.sid))) ctx.user = undefined; // signed out, idle too long, or ended by an administrator
      if (ctx.user) { // a deactivated account or a changed role ends existing sessions
        const live = (await db().query("SELECT u.active, u.role, u.org_id, p.rights FROM users u LEFT JOIN access_profiles p ON p.code = u.access_profile WHERE u.id = $1", [ctx.user.id])).rows[0];
        if (!live?.active || live.role !== ctx.user.role || live.org_id !== ctx.user.orgId) ctx.user = undefined;
        // read-only roles and CRUD access profiles (RFP 2.1.7)
        else ctx.user = guardAccess(ctx.user, req.method ?? "GET", url.pathname, live.rights ?? null);
      }
      if (url.pathname.startsWith("/api/v1/")) versionHeaders(res, req); // partner API versioning (RFP 2.17.7)
      who = ctx.user ?? (/^\/api\/auth\/login/.test(url.pathname) ? { username: String((ctx.body as any)?.username ?? "").slice(0, 60) || "?" } : undefined);
      if (hit.route.auth && !ctx.user) throw unauthorized(ended === "IDLE" ? "auth.session_idle" : ended ? "auth.session_ended" : "auth.required");
      if (ctx.user?.enroll && hit.route.auth && !ENROLL_OPEN.includes(url.pathname)) throw forbidden("auth.mfa_enrollment_required");
      if (hit.route.roles && !hit.route.roles.includes(ctx.user!.role)) throw forbidden();
      // an item queued offline and synced now (RFP 2.18): only the permitted kinds, flagged in the audit trail
      const capturedAt = req.headers["x-offline-captured-at"];
      let rc: RequestContext = {
        who: { actor: who?.username ?? "anonymous", ip: clientIp(req), workstation: workstationOf(req), function: `${req.method} ${hit.route.path}`, correlation: correlationId },
      };
      if (typeof capturedAt === "string" && req.method !== "GET") {
        if (!OFFLINE_ALLOWED.includes(url.pathname)) throw conflict("offline.not_permitted");
        const at = Date.parse(capturedAt);
        if (Number.isNaN(at) || at > Date.now() + 5 * 60_000) throw badRequest("offline.invalid_time");
        rc = { ...rc, offline: { capturedAt: new Date(at).toISOString(), clientRef: String(req.headers["x-client-ref"] ?? "").slice(0, 80) || undefined, deviceId: String(req.headers["x-device-id"] ?? "").slice(0, 80) || undefined } };
      }
      const out = await requestContext.run(rc, () => hit.route.handler(ctx));
      if (!res.headersSent) send(res, 200, out ?? { ok: true });
    } catch (e: any) {
      if (e instanceof AppError) send(res, e.status, { error: e.code, details: e.details });
      // a rule the database itself enforces (RAISE EXCEPTION 'zc:<code>')
      else if (e?.code === "P0001" && /^zc:[a-z_.]+$/.test(String(e.message))) send(res, 409, { error: String(e.message).slice(3) });
      else if (dbUnavailable(e)) {
        console.warn(`[${correlationId}] database unavailable: ${e.code ?? e.message}`);
        res.setHeader("retry-after", "5");
        send(res, 503, { error: "server.database_unavailable", correlationId });
      }
      else { console.error(`[${correlationId}]`, e); send(res, 500, { error: "server.error", correlationId }); }
    } finally {
      recordRequest(req.method ?? "GET", res.statusCode, Date.now() - started);
      // every request in the access trail: who, workstation, address, function, mode, outcome (GS 1.5.10)
      if (routePath) logAccess({ req, user: who, path: url.pathname, route: routePath, status: res.statusCode, ms: Date.now() - started, correlationId });
      if (process.env.LOG_REQUESTS === "1") console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms ${correlationId}`);
    }
  });
}
