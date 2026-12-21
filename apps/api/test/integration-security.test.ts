/**
 * RFP 2.17: OAuth 2.0 client credentials (form or Basic), short-lived scoped tokens, key rotation
 * with an overlap and token revocation, mutual TLS through the reverse proxy, semantic versioning
 * of the partner API, and the Budget Transparency Portal feed.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { DEMO_TRANSPARENCY_KEY } from "../src/packs/syria/index.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); delete process.env.MTLS_REQUIRED; });

const form = (o: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(`${app.base}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(o).toString() });
const feed = (headers: Record<string, string>) => fetch(`${app.base}/api/v1/transparency/budget-execution`, { headers });

test("client credentials give a short-lived token limited to the scopes asked for", async () => {
  assert.equal((await (await form({ grant_type: "password", client_id: "TRANSPARENCY", client_secret: DEMO_TRANSPARENCY_KEY })).json()).error, "unsupported_grant_type");
  assert.equal((await form({ grant_type: "client_credentials", client_id: "TRANSPARENCY", client_secret: "wrong-secret-0000000" })).status, 401);
  assert.equal((await (await form({ grant_type: "client_credentials", client_id: "TRANSPARENCY", client_secret: DEMO_TRANSPARENCY_KEY, scope: "moad.personnel.write" })).json()).error, "invalid_scope");
  const basic = "Basic " + Buffer.from(`TRANSPARENCY:${DEMO_TRANSPARENCY_KEY}`).toString("base64");
  const r = await form({ grant_type: "client_credentials" }, { authorization: basic });
  assert.equal(r.headers.get("cache-control"), "no-store");
  const tok = await r.json();
  assert.deepEqual([tok.token_type, tok.expires_in, tok.scope], ["Bearer", 900, "transparency.read"]);

  const f = await feed({ authorization: `Bearer ${tok.access_token}` });
  assert.equal(f.status, 200);
  assert.match(f.headers.get("api-version") ?? "", /^1\.\d+\.\d+$/);
  const body = await f.json();
  assert.ok(body.lines.length > 0 && body.lines.every((l: any) => /^[A-Z]{3}$/.test(l.currency)), "amounts carry ISO 4217 codes");
  assert.ok(!Number.isNaN(Date.parse(body.asOf)));
  assert.equal((await feed({ "x-api-key": DEMO_TRANSPARENCY_KEY })).status, 200, "the API key still works");
  // a client token is not a user session, and a user token is not a client token
  assert.equal((await fetch(`${app.base}/api/me`, { headers: { authorization: `Bearer ${tok.access_token}` } })).status, 401);
  const admin = await app.as("admin");
  assert.equal((await admin.get("/api/me")).status, 200);
});

test("versioning: the two latest minor versions are served; others are refused with the policy", async () => {
  const meta = await (await fetch(`${app.base}/api/v1/meta`)).json();
  assert.equal(meta.supported.length, 2); assert.equal(meta.deprecationMonths, 12);
  assert.equal((await feed({ "x-api-key": DEMO_TRANSPARENCY_KEY, "accept-version": meta.supported[0] })).status, 200);
  const old = await feed({ "x-api-key": DEMO_TRANSPARENCY_KEY, "accept-version": "1.0" });
  assert.equal(old.status, 406);
  assert.deepEqual((await old.json()).details.supported, meta.supported);
});

test("key rotation: new key at once, old key during the overlap, old tokens stop; rotation due is reported", async () => {
  const admin = await app.as("admin");
  const before = (await admin.get("/api/integration/clients")).body.find((c: any) => c.id === "TRANSPARENCY");
  assert.equal(before.rotationDays, 90); assert.equal(before.rotation_due, false);
  const tok = (await (await form({ grant_type: "client_credentials", client_id: "TRANSPARENCY", client_secret: DEMO_TRANSPARENCY_KEY })).json()).access_token;
  assert.equal((await (await app.as("treasury.hq")).post("/api/integration/clients/TRANSPARENCY/rotate", {})).status, 403);
  const rot = (await admin.post("/api/integration/clients/TRANSPARENCY/rotate", {})).body;
  assert.equal(rot.keyVersion, before.key_version + 1);
  assert.equal((await feed({ authorization: `Bearer ${tok}` })).status, 401, "tokens under the old key stop");
  assert.equal((await feed({ "x-api-key": DEMO_TRANSPARENCY_KEY })).status, 200, "old key during the overlap");
  assert.equal((await feed({ "x-api-key": rot.key })).status, 200, "new key");
  const { db } = await import("../src/db/index.js");
  await db().query("UPDATE api_clients SET previous_valid_until = now() - interval '1 second', key_rotated_at = now() - interval '91 days' WHERE id = 'TRANSPARENCY'");
  assert.equal((await feed({ "x-api-key": DEMO_TRANSPARENCY_KEY })).status, 401, "old key after the overlap");
  assert.equal((await admin.get("/api/integration/clients")).body.find((c: any) => c.id === "TRANSPARENCY").rotation_due, true);
  const audit = (await db().query("SELECT 1 FROM audit_log WHERE action = 'integration.key_rotated' AND entity_id = 'TRANSPARENCY'")).rows;
  assert.equal(audit.length, 1);
});

test("mutual TLS: with MTLS_REQUIRED the proxy's verified certificate must be present and match", async () => {
  const admin = await app.as("admin");
  const fp = "ab".repeat(32);
  assert.equal((await admin.post("/api/integration/clients/MOAD/certificate", { fingerprint: "nope" })).body.error, "integration.fingerprint_invalid");
  assert.equal((await admin.post("/api/integration/clients/MOAD/certificate", { fingerprint: fp })).body.certificateRegistered, true);
  const { DEMO_MOAD_KEY } = await import("../src/packs/syria/index.js");
  const tokenFor = (h: Record<string, string>) => form({ grant_type: "client_credentials", client_id: "MOAD", client_secret: DEMO_MOAD_KEY }, h);
  process.env.MTLS_REQUIRED = "1"; process.env.TRUST_PROXY = "1";
  try {
    assert.equal((await (await tokenFor({})).json()).error, "integration.client_certificate_required");
    assert.equal((await (await tokenFor({ "x-client-cert-verified": "SUCCESS", "x-client-cert-fingerprint": "cd".repeat(32) })).json()).error, "integration.client_certificate_mismatch");
    assert.equal((await tokenFor({ "x-client-cert-verified": "SUCCESS", "x-client-cert-fingerprint": fp.match(/../g)!.join(":").toUpperCase() })).status, 200);
  } finally { delete process.env.MTLS_REQUIRED; delete process.env.TRUST_PROXY; }
});
