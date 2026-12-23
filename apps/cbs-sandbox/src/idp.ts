/**
 * Government identity provider – SANDBOX (GS 1.5.3).
 *
 * A small OpenID Connect provider standing in for the government's single sign-on service in the
 * demonstration and in tests: discovery, authorization code with PKCE (S256), RS256-signed ID tokens, a
 * JWKS, userinfo and end-session (single logout). It runs beside the CBS payment sandbox, under /idp.
 * In production ZenithCore is configured with the government provider's issuer instead (SSO_ISSUER).
 *
 * Sandbox accounts: every demonstration user name, with the sandbox password (IDP_SANDBOX_PASSWORD,
 * "Demo@2027" by default). The provider keeps its own session (a cookie), so a second application – or a
 * second sign-in – needs no password until the user signs out everywhere.
 */
import crypto from "node:crypto";
import http from "node:http";

type Code = { client: string; redirect: string; challenge: string; nonce?: string; sub: string; issuer: string; at: number };
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = crypto.createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("base64url").slice(0, 16);
const codes = new Map<string, Code>();
const sessions = new Map<string, { sub: string; at: number }>();
const accessTokens = new Map<string, { sub: string; at: number }>();
const PASSWORD = () => process.env.IDP_SANDBOX_PASSWORD ?? "Demo@2027";
const CLIENTS: Record<string, string | null> = { zenithcore: process.env.IDP_CLIENT_SECRET ?? null };

const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url");
function sign(claims: any) {
  const head = b64({ alg: "RS256", typ: "JWT", kid });
  const body = b64(claims);
  return `${head}.${body}.${crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
}
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
function issuerOf(req: http.IncomingMessage) {
  if (process.env.IDP_ISSUER) return process.env.IDP_ISSUER.replace(/\/$/, "");
  const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0];
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8090").split(",")[0];
  return `${proto}://${host}/idp`;
}
function cookie(req: http.IncomingMessage, name: string) {
  return String(req.headers.cookie ?? "").split(";").map(s => s.trim().split("=")).find(([k]) => k === name)?.[1];
}
function form(body: string) { return Object.fromEntries(new URLSearchParams(body)); }

function page(title: string, inner: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#eef2f5;margin:0;display:grid;place-items:center;min-height:100vh;color:#1b2a35}
main{background:#fff;padding:28px 32px;border-radius:10px;box-shadow:0 2px 10px #0002;max-width:360px;width:100%}
.banner{background:#7a4a00;color:#fff;padding:6px 10px;border-radius:6px;font-size:13px;margin-bottom:14px}
label{display:block;margin:10px 0 4px;font-weight:600}input{width:100%;padding:8px;box-sizing:border-box;border:1px solid #6b7a86;border-radius:6px}
button{margin-top:16px;width:100%;padding:10px;background:#0b5394;color:#fff;border:0;border-radius:6px;font-size:15px;cursor:pointer}.err{color:#a40000}</style></head>
<body><main><div class="banner" role="note">SANDBOX – government identity provider for testing and demonstration only</div>${inner}</main></body></html>`;
}

/** Handles /idp/… requests; returns false for any other path. */
export async function handleIdp(req: http.IncomingMessage, res: http.ServerResponse, url: URL, body: string): Promise<boolean> {
  if (!url.pathname.startsWith("/idp")) return false;
  const p = url.pathname.slice(4) || "/";
  const iss = issuerOf(req);
  const json = (s: number, o: any, h: Record<string, string> = {}) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store", ...h }); res.end(JSON.stringify(o)); };
  const html = (s: number, t: string, h: Record<string, string> = {}) => { res.writeHead(s, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...h }); res.end(t); };
  const now = () => Math.floor(Date.now() / 1000);

  if (p === "/.well-known/openid-configuration") return json(200, {
    issuer: iss, authorization_endpoint: `${iss}/authorize`, token_endpoint: `${iss}/token`, jwks_uri: `${iss}/jwks`, userinfo_endpoint: `${iss}/userinfo`,
    end_session_endpoint: `${iss}/logout`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
    code_challenge_methods_supported: ["S256"], scopes_supported: ["openid", "profile", "email"], token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
    claims_supported: ["sub", "preferred_username", "name", "email", "amr", "nonce"] }), true;
  if (p === "/jwks") return json(200, { keys: [{ ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" }] }), true;

  if (p === "/authorize") {
    const q = req.method === "POST" ? form(body) : Object.fromEntries(url.searchParams);
    const redirect = q.redirect_uri ?? "";
    if (!(q.client_id in CLIENTS) || !/^https?:\/\/[^\s]+\/api\/auth\/sso\/callback$/.test(redirect)) return html(400, page("Error", `<p class="err">Unknown application or return address.</p>`)), true;
    if (q.response_type !== "code" || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge ?? "")) return html(400, page("Error", `<p class="err">The request must use the authorization code with PKCE (S256).</p>`)), true;
    const issue = (sub: string, extra: Record<string, string> = {}) => {
      const code = crypto.randomBytes(24).toString("base64url");
      codes.set(code, { client: q.client_id, redirect, challenge: q.code_challenge, nonce: q.nonce, sub, issuer: iss, at: Date.now() });
      const to = new URL(redirect); to.searchParams.set("code", code); if (q.state) to.searchParams.set("state", q.state);
      res.writeHead(302, { location: to.toString(), "cache-control": "no-store", ...extra }); res.end();
    };
    // already signed in at the provider: no password again (single sign-on)
    const sess = sessions.get(cookie(req, "idp_sid") ?? "");
    if (req.method === "GET" && sess && q.prompt !== "login") return issue(sess.sub), true;
    let err = "";
    if (req.method === "POST") {
      const user = String(q.username ?? "").trim().toLowerCase();
      if (/^[a-z0-9._-]{2,60}$/.test(user) && q.password === PASSWORD()) {
        const sid = crypto.randomBytes(18).toString("base64url");
        sessions.set(sid, { sub: user, at: Date.now() });
        return issue(user, { "set-cookie": `idp_sid=${sid}; Path=/idp; HttpOnly; SameSite=Lax` }), true;
      }
      err = `<p class="err" role="alert">The user name or password is not correct.</p>`;
    }
    const hidden = ["client_id", "redirect_uri", "response_type", "scope", "state", "nonce", "code_challenge", "code_challenge_method"]
      .map(k => `<input type="hidden" name="${k}" value="${esc(String(q[k] ?? ""))}">`).join("");
    return html(err ? 401 : 200, page("Government sign-in (sandbox)", `<h1 style="font-size:20px;margin:0 0 6px">Government sign-in</h1>
<p style="margin:0 0 8px;font-size:14px">Signing in to <b>ZenithCore SIFMIS</b>.</p>${err}
<form method="post" action="${iss}/authorize">${hidden}<label for="u">User name</label><input id="u" name="username" autocomplete="username" required>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required><button type="submit">Sign in</button></form>`)), true;
  }

  if (p === "/token" && req.method === "POST") {
    const f = form(body);
    const c = codes.get(f.code ?? "");
    codes.delete(f.code ?? "");
    const fail = (e: string) => json(400, { error: e });
    if (f.grant_type !== "authorization_code" || !c || Date.now() - c.at > 120_000) return fail("invalid_grant"), true;
    if (c.client !== f.client_id || c.redirect !== f.redirect_uri) return fail("invalid_grant"), true;
    const secret = CLIENTS[c.client];
    if (secret && f.client_secret !== secret) return json(401, { error: "invalid_client" }), true;
    if (crypto.createHash("sha256").update(f.code_verifier ?? "").digest("base64url") !== c.challenge) return fail("invalid_grant"), true;
    const at = crypto.randomBytes(24).toString("base64url");
    accessTokens.set(at, { sub: c.sub, at: Date.now() });
    const t = now();
    const id_token = sign({ iss: c.issuer, sub: c.sub, aud: c.client, iat: t, exp: t + 300, nonce: c.nonce, preferred_username: c.sub, name: c.sub, amr: ["pwd"], auth_time: t });
    return json(200, { access_token: at, token_type: "Bearer", expires_in: 300, id_token }), true;
  }

  if (p === "/userinfo") {
    const a = accessTokens.get(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (!a || Date.now() - a.at > 300_000) return json(401, { error: "invalid_token" }), true;
    return json(200, { sub: a.sub, preferred_username: a.sub, name: a.sub }), true;
  }

  if (p === "/logout") {
    const sid = cookie(req, "idp_sid");
    if (sid) sessions.delete(sid);
    const back = url.searchParams.get("post_logout_redirect_uri");
    const ok = back && /^https?:\/\/[^\s]+$/.test(back);
    res.writeHead(ok ? 302 : 200, { ...(ok ? { location: back! } : { "content-type": "text/html; charset=utf-8" }), "set-cookie": "idp_sid=; Path=/idp; Max-Age=0; HttpOnly; SameSite=Lax", "cache-control": "no-store" });
    res.end(ok ? undefined : page("Signed out", `<p>You are signed out of the government sign-in.</p>`));
    return true;
  }
  return json(404, { error: "not_found" }), true;
}
