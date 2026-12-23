/**
 * Single sign-on with the government identity provider (GS 1.5.3): OpenID Connect, authorization code
 * with PKCE, state and nonce. The ID token is checked here – RS256 signature against the provider's
 * published keys, issuer, audience, expiry and nonce – before a session is opened.
 *
 * Settings:
 *   SSO_ISSUER         the provider's issuer, as browsers reach it (in the demonstration: the sandbox
 *                      beside the CBS sandbox, …/idp)
 *   SSO_BACKCHANNEL    optional: the same provider as this server reaches it, when that address differs
 *   SSO_CLIENT_ID      default "zenithcore";  SSO_CLIENT_SECRET when the provider requires one
 *   SSO_LABEL          the button's text, e.g. "Government sign-in"
 *
 * A provider account is matched to a SIFMIS account by its subject (kept after the first sign-in) or,
 * the first time, by user name. Roles and organisations stay in SIFMIS; the provider proves identity.
 */
import crypto from "node:crypto";
import http from "node:http";
import { db, tx } from "../../db/index.js";
import { AppError, badRequest } from "../../lib/http.js";
import { cbsUrl } from "../payments/cbs.client.js";
import { audit } from "../audit/audit.service.js";
import { securityRule, startSession } from "./security.service.js";
import { clientInfo } from "./sessions.service.js";

export function ssoConfig() {
  const demo = process.env.DEMO_MODE === "1";
  const issuer = (process.env.SSO_ISSUER ?? (demo ? (process.env.CBS_PUBLIC_URL ?? cbsUrl()) + "/idp" : "")).replace(/\/$/, "");
  if (!issuer) return null;
  const back = (process.env.SSO_BACKCHANNEL ?? (demo && !process.env.SSO_ISSUER ? cbsUrl() + "/idp" : issuer)).replace(/\/$/, "");
  return { issuer, back, clientId: process.env.SSO_CLIENT_ID ?? "zenithcore", secret: process.env.SSO_CLIENT_SECRET, label: process.env.SSO_LABEL ?? "Government sign-in", sandbox: demo && !process.env.SSO_ISSUER };
}

/** Server-to-server address of a provider endpoint (the published one may be the browser's address). */
const backOf = (cfg: NonNullable<ReturnType<typeof ssoConfig>>, u: string) => u.startsWith(cfg.issuer) ? cfg.back + u.slice(cfg.issuer.length) : u;

let discovery: { at: number; d: any } | null = null;
async function discover(cfg: NonNullable<ReturnType<typeof ssoConfig>>) {
  if (discovery && Date.now() - discovery.at < 300_000) return discovery.d;
  // through an internal address, say which public address is meant (a provider behind a proxy reads these)
  const pub = new URL(cfg.issuer);
  const headers = cfg.back !== cfg.issuer ? { "x-forwarded-host": pub.host, "x-forwarded-proto": pub.protocol.replace(":", "") } : undefined;
  const r = await fetch(`${cfg.back}/.well-known/openid-configuration`, { headers, signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new AppError(502, "sso.provider_unreachable");
  const d = await r.json();
  if (d.issuer !== cfg.issuer) throw new AppError(502, "sso.issuer_mismatch");
  discovery = { at: Date.now(), d };
  return d;
}
let jwks: { at: number; keys: any[] } | null = null;
async function keys(cfg: NonNullable<ReturnType<typeof ssoConfig>>, refresh = false) {
  if (!refresh && jwks && Date.now() - jwks.at < 3600_000) return jwks.keys;
  const d = await discover(cfg);
  const r = await fetch(backOf(cfg, d.jwks_uri), { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new AppError(502, "sso.provider_unreachable");
  jwks = { at: Date.now(), keys: (await r.json()).keys ?? [] };
  return jwks.keys;
}

function publicOrigin(req: http.IncomingMessage) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, "");
  const trust = process.env.TRUST_PROXY === "1";
  const proto = (trust && String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]) || "http";
  const host = (trust && String(req.headers["x-forwarded-host"] ?? "").split(",")[0]) || String(req.headers.host ?? "localhost:8080");
  if (!/^[A-Za-z0-9.:[\]-]+$/.test(host)) throw badRequest("sso.bad_host");
  return `${proto}://${host}`;
}

/** Starts a sign-in: returns the provider address to send the browser to. */
export async function ssoStart(req: http.IncomingMessage) {
  const cfg = ssoConfig();
  if (!cfg) throw new AppError(404, "sso.not_configured");
  const d = await discover(cfg);
  const state = crypto.randomBytes(18).toString("base64url"), nonce = crypto.randomBytes(18).toString("base64url");
  const verifier = crypto.randomBytes(48).toString("base64url");
  const info = await clientInfo(req);
  await db().query("DELETE FROM sso_states WHERE created_at < now() - interval '15 minutes'");
  await db().query("INSERT INTO sso_states (state, verifier, nonce, workstation) VALUES ($1,$2,$3,$4)", [state, verifier, nonce, info.workstation]);
  const to = new URL(d.authorization_endpoint);
  to.search = new URLSearchParams({ response_type: "code", client_id: cfg.clientId, redirect_uri: `${publicOrigin(req)}/api/auth/sso/callback`, scope: "openid profile",
    state, nonce, code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" }).toString();
  return to.toString();
}

function verifyIdToken(token: string, keyset: any[]) {
  const [h, b, s] = token.split(".");
  if (!h || !b || !s) throw new AppError(401, "sso.bad_token");
  const head = JSON.parse(Buffer.from(h, "base64url").toString());
  if (head.alg !== "RS256") throw new AppError(401, "sso.bad_token");
  const jwk = keyset.find(k => k.kid === head.kid && k.kty === "RSA");
  if (!jwk) return null; // unknown key: refresh and try again
  const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
  if (!crypto.verify("RSA-SHA256", Buffer.from(`${h}.${b}`), key, Buffer.from(s, "base64url"))) throw new AppError(401, "sso.bad_signature");
  return JSON.parse(Buffer.from(b, "base64url").toString());
}

/** The provider sends the browser back here with a code: exchange it, check the ID token, open a session. */
export async function ssoCallback(req: http.IncomingMessage, q: URLSearchParams) {
  const cfg = ssoConfig();
  if (!cfg) throw new AppError(404, "sso.not_configured");
  if (q.get("error")) throw new AppError(401, "sso.refused");
  const st = (await db().query("DELETE FROM sso_states WHERE state = $1 AND created_at > now() - interval '10 minutes' RETURNING verifier, nonce, workstation", [q.get("state") ?? ""])).rows[0];
  if (!st) throw new AppError(401, "sso.bad_state");
  const d = await discover(cfg);
  const form = new URLSearchParams({ grant_type: "authorization_code", code: q.get("code") ?? "", redirect_uri: `${publicOrigin(req)}/api/auth/sso/callback`, client_id: cfg.clientId, code_verifier: st.verifier });
  if (cfg.secret) form.set("client_secret", cfg.secret);
  const r = await fetch(backOf(cfg, d.token_endpoint), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new AppError(401, "sso.code_refused");
  const tok = await r.json();
  let claims = verifyIdToken(tok.id_token ?? "", await keys(cfg));
  if (!claims) claims = verifyIdToken(tok.id_token, await keys(cfg, true));
  if (!claims) throw new AppError(401, "sso.bad_token");
  const now = Date.now() / 1000;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== cfg.issuer || !aud.includes(cfg.clientId) || !(claims.exp > now - 30) || claims.nonce !== st.nonce) throw new AppError(401, "sso.bad_token");

  const info = await clientInfo(req);
  const sub = String(claims.sub);
  let u = (await db().query("SELECT * FROM users WHERE sso_subject = $1", [sub])).rows[0];
  if (!u) {
    const name = String(claims.preferred_username ?? "").toLowerCase();
    u = (await db().query("SELECT * FROM users WHERE lower(username) = $1 AND sso_subject IS NULL", [name])).rows[0];
    if (u) await tx(async c => {
      await c.query("UPDATE users SET sso_subject = $2 WHERE id = $1", [u.id, sub]);
      await audit(c, { actor: u.username, action: "auth.sso_linked", entity: "user", entityId: u.id, data: { issuer: cfg.issuer, subject: sub } });
    });
  }
  if (!u || !u.active) {
    await tx(c => audit(c, { actor: String(claims.preferred_username ?? sub), action: "auth.sso_no_account", entity: "user", entityId: sub, data: { issuer: cfg.issuer, ip: info.ip } }));
    throw new AppError(403, "sso.no_account");
  }
  return startSession(u, await securityRule(), info, "SSO");
}

/** Where to send the browser to sign out at the provider as well (single logout). */
export async function ssoLogoutUrl(req: http.IncomingMessage) {
  const cfg = ssoConfig();
  if (!cfg) return null;
  try {
    const d = await discover(cfg);
    if (!d.end_session_endpoint) return null;
    const to = new URL(d.end_session_endpoint);
    to.searchParams.set("post_logout_redirect_uri", publicOrigin(req) + "/");
    to.searchParams.set("client_id", cfg.clientId);
    return to.toString();
  } catch { return null; }
}
