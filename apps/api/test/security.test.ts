/**
 * Security hardening: two-step sign-in with an authenticator app (TOTP, RFC 6238), recovery
 * codes, enrolment required by role, password policy and history, sign-out everywhere, the
 * access review, and probes that must never reach a server error.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { codeAt, counterAt, verifyCode, base32Decode, base32Encode, encryptSecret, decryptSecret } from "../src/lib/totp.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const today = () => new Date().toISOString().slice(0, 10);
async function raw(method: string, path: string, body?: any, token?: string) {
  const r = await fetch(app.base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: r.status, body: json, headers: r.headers };
}
const login = (username: string, password = "pw") => raw("POST", "/api/auth/login", { username, password });

test("TOTP matches the RFC 6238 test vectors; secrets are encrypted at rest", () => {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(codeAt(secret, Math.floor(59 / 30)), "287082");
  assert.equal(codeAt(secret, Math.floor(1111111109 / 30)), "081804");
  assert.equal(base32Decode(secret).toString(), "12345678901234567890");
  assert.equal(verifyCode(secret, codeAt(secret, counterAt() + 1)), counterAt() + 1, "one step of clock drift is accepted");
  assert.equal(verifyCode(secret, codeAt(secret, counterAt() + 3)), null);
  const enc = encryptSecret(secret);
  assert.ok(!enc.includes(secret));
  assert.equal(decryptSecret(enc), secret);
});

test("every signed-in route refuses a call without a valid token", async () => {
  for (const p of ["/api/me", "/api/me/security", "/api/documents", "/api/security/access-review", "/api/migration/batches", "/api/audit"]) {
    assert.equal((await raw("GET", p)).status, 401, p);
    assert.equal((await raw("GET", p, undefined, "not.a.token")).status, 401, p);
  }
  const forged = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url") + "." + Buffer.from(JSON.stringify({ sub: 1, role: "ADMIN" })).toString("base64url") + ".";
  assert.equal((await raw("GET", "/api/me", undefined, forged)).status, 401);
});

test("two-step sign-in: set up, sign in with a code, replay refused, recovery code works once", async () => {
  let token = (await login("auditor.cofc")).body.token;
  const setup = await raw("POST", "/api/me/mfa/setup", {}, token);
  assert.equal(setup.status, 200);
  assert.match(setup.body.uri, /^otpauth:\/\/totp\/.*secret=[A-Z2-7]+/);
  const secret = setup.body.secret;
  assert.equal((await raw("POST", "/api/me/mfa/enable", { code: "000000" }, token)).body.error, "auth.invalid_code");
  const en = await raw("POST", "/api/me/mfa/enable", { code: codeAt(secret, counterAt()) }, token);
  assert.equal(en.status, 200);
  assert.equal(en.body.recoveryCodes.length, 10);
  assert.equal((await raw("GET", "/api/me", undefined, token)).status, 401, "other sessions end when two-step sign-in is turned on");
  token = en.body.token;
  assert.equal((await raw("GET", "/api/me/security", undefined, token)).body.mfaEnabled, true);

  const first = await login("auditor.cofc");
  assert.deepEqual([first.body.mfaRequired, first.body.token], [true, undefined], "the password alone gives no session");
  assert.equal((await raw("GET", "/api/me", undefined, first.body.mfaToken)).status, 401, "the second-step token is not a session");
  const code = codeAt(secret, counterAt() + 1);
  const ok = await raw("POST", "/api/auth/login/second-step", { mfaToken: first.body.mfaToken, code });
  assert.equal(ok.status, 200);
  assert.equal((await raw("GET", "/api/me", undefined, ok.body.token)).status, 200);
  const again = await login("auditor.cofc");
  assert.equal((await raw("POST", "/api/auth/login/second-step", { mfaToken: again.body.mfaToken, code })).body.error, "auth.invalid_code", "a used code cannot be replayed");

  const rc = en.body.recoveryCodes[0];
  const viaRc = await raw("POST", "/api/auth/login/second-step", { mfaToken: again.body.mfaToken, code: rc.toLowerCase() });
  assert.deepEqual([viaRc.status, viaRc.body.recoveryCodeUsed], [200, true]);
  assert.equal((await raw("GET", "/api/me/security", undefined, viaRc.body.token)).body.recoveryCodesLeft, 9);
  const third = await login("auditor.cofc");
  assert.equal((await raw("POST", "/api/auth/login/second-step", { mfaToken: third.body.mfaToken, code: rc })).status, 401, "a recovery code works once");

  const audit = (await (await app.as("admin")).get("/api/audit?entity=user")).body;
  const actions = (audit.rows ?? audit).map((r: any) => r.action);
  for (const a of ["auth.mfa_enabled", "auth.recovery_code_used", "auth.second_step_failed"]) assert.ok(actions.includes(a), a);

  // an administrator resets it, with a reason; the user then signs in with the password alone
  const admin = await app.as("admin");
  const id = (await raw("GET", "/api/me", undefined, viaRc.body.token)).body.id;
  assert.equal((await admin.post(`/api/users/${id}/mfa-reset`, { reason: "short" })).body.error, "auth.reason_required");
  assert.equal((await (await app.as("treasury.hq")).post(`/api/users/${id}/mfa-reset`, { reason: "Lost phone, identity checked in person" })).status, 403);
  assert.equal((await admin.post(`/api/users/${id}/mfa-reset`, { reason: "Lost phone, identity checked in person" })).status, 200);
  assert.ok((await login("auditor.cofc")).body.token);
});

test("a role that requires two-step sign-in can do nothing else until it is set up", async () => {
  const admin = await app.as("admin");
  const set = await admin.post("/api/rules", { key: "SECURITY", scope: null, value: { passwordMinLength: 10, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: ["FIN_CONTROLLER"] }, effectiveFrom: today(), note: "Test: controllers must use two-step sign-in" });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal((await admin.post("/api/rules", { key: "SECURITY", scope: null, value: { passwordMinLength: 4, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: [] }, effectiveFrom: today() })).status, 400, "the minimum length has a floor");

  const l = await login("fc.health");
  assert.equal(l.body.mustEnrollMfa, true);
  const t = l.body.token;
  assert.equal((await raw("GET", "/api/documents", undefined, t)).body.error, "auth.mfa_enrollment_required");
  assert.equal((await raw("GET", "/api/me", undefined, t)).status, 200);
  const s = await raw("POST", "/api/me/mfa/setup", {}, t);
  const en = await raw("POST", "/api/me/mfa/enable", { code: codeAt(s.body.secret, counterAt()) }, t);
  assert.equal((await raw("GET", "/api/documents", undefined, en.body.token)).status, 200, "the fresh token is a full session");
  assert.equal((await raw("POST", "/api/me/mfa/disable", { password: "pw", code: codeAt(s.body.secret, counterAt()) }, en.body.token)).body.error, "auth.mfa_required_for_role");

  const review = (await admin.get("/api/security/access-review")).body;
  assert.ok(review.rows.find((r: any) => r.username === "fc.health").mfa_status === "enabled");
  assert.ok(review.rows.filter((r: any) => r.role === "FIN_CONTROLLER" && r.username !== "fc.health" && r.active).every((r: any) => r.flags.includes("mfa_missing")));
  assert.equal(review.summary.mfaMissing, review.rows.filter((r: any) => r.active && r.flags.includes("mfa_missing")).length);
  assert.equal((await (await app.as("su.health")).get("/api/security/access-review")).status, 403);
  const csv = await fetch(`${app.base}/api/security/access-review?format=csv`, { headers: { authorization: `Bearer ${(await login("admin")).body.token}` } });
  assert.match(await csv.text(), /username/);

  await admin.post("/api/rules", { key: "SECURITY", scope: null, value: { passwordMinLength: 10, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: [] }, effectiveFrom: today(), note: "Test: back to the demo policy" });
});

test("passwords: minimum length, letters and digits, not the user name, not one of the last five", async () => {
  const t = (await login("min.health")).body.token;
  const change = async (current: string, next: string, tok: string) => raw("POST", "/api/me/password", { current, next }, tok);
  assert.deepEqual((await change("pw", "abc123", t)).body.details, { min: 10 });
  assert.equal((await change("pw", "min.health2026x", t)).body.error, "auth.password_has_username");
  assert.equal((await change("wrong", "Damascus-2026-a", t)).body.error, "auth.wrong_password");
  let r = await change("pw", "Damascus-2026-a", t);
  assert.equal(r.status, 200);
  assert.equal((await raw("GET", "/api/me", undefined, t)).status, 401, "the old session ends with the password change");
  let tok = r.body.token;
  assert.equal((await raw("GET", "/api/me", undefined, tok)).status, 200);
  r = await change("Damascus-2026-a", "Aleppo-2026-b1", tok); tok = r.body.token;
  assert.equal((await change("Aleppo-2026-b1", "pw", tok)).body.error, "auth.password_too_short");
  const reused = await change("Aleppo-2026-b1", "Damascus-2026-a", tok);
  assert.deepEqual([reused.body.error, reused.body.details], ["auth.password_reused", { n: 5 }]);
});

test("sign out everywhere ends every session; signing in again works at once", async () => {
  const a = (await login("su.health")).body.token, b = (await login("su.health")).body.token;
  assert.equal((await raw("POST", "/api/me/sign-out-everywhere", {}, a)).status, 200);
  assert.equal((await raw("GET", "/api/me", undefined, a)).status, 401);
  assert.equal((await raw("GET", "/api/me", undefined, b)).status, 401);
  const c = (await login("su.health")).body.token;
  assert.equal((await raw("GET", "/api/me", undefined, c)).status, 200);
});

test("hostile input gets a clean refusal, never a server error; security headers are set", async () => {
  const admin = (await login("admin")).body.token;
  const probes = ["' OR '1'='1", "1; DROP TABLE users;--", "<script>alert(1)</script>", "../../etc/passwd", "%00", "😀".repeat(500)];
  for (const p of probes) {
    for (const [m, path, body] of [
      ["POST", "/api/auth/login", { username: p, password: p }],
      ["POST", "/api/auth/login/second-step", { mfaToken: p, code: p }],
      ["GET", `/api/documents/${encodeURIComponent(p)}`, undefined],
      ["GET", `/api/audit?entity=${encodeURIComponent(p)}&q=${encodeURIComponent(p)}`, undefined],
      ["GET", `/api/reports/position?scope=${encodeURIComponent(p)}`, undefined],
      ["POST", `/api/users/${encodeURIComponent(p)}/mfa-reset`, { reason: p }],
    ] as const) {
      const r = await raw(m, path, body, path.startsWith("/api/auth") ? undefined : admin);
      assert.ok(r.status < 500, `${m} ${path} -> ${r.status}`);
    }
  }
  assert.equal((await raw("POST", "/api/auth/login", "{not json" as any)).status < 500, true);
  const h = (await raw("GET", "/api/health")).headers;
  assert.match(h.get("content-security-policy") ?? "", /default-src 'self'/);
  assert.equal(h.get("x-content-type-options"), "nosniff");
  assert.ok(h.get("x-frame-options") || /frame-ancestors/.test(h.get("content-security-policy") ?? ""));
});
