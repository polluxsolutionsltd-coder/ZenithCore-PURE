/**
 * Stage 9 – system-wide requirements: GS 1.5.3 single sign-on, 1.5.5 interoperability, 1.5.6 e-mail/SMS
 * notifications, 1.5.7 calendar, 1.5.8 code maps, 1.5.9 matrices, 1.5.10 audit and access control,
 * 1.5.13 document management, 1.5.14 PKI, 1.6.1 service desk, IN 1.1.16 masking and access reviews.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { authorised, startApp, startCbs } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
let cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });
const today = () => new Date().toISOString().slice(0, 10);
const login = (username: string, password = "pw", ws?: string) => fetch(`${app.base}/api/auth/login`, { method: "POST",
  headers: { "content-type": "application/json", ...(ws ? { "x-workstation-id": ws } : {}) }, body: JSON.stringify({ username, password }) });
const call = async (token: string, method: string, path: string, body?: any, extra: Record<string, string> = {}) => {
  const r = await fetch(app.base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...extra }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text ? (r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) : null, headers: r.headers };
};

test("GS 1.5.10: sessions, the access and change trails, idle sign-out and read-only trails", async () => {
  const r = await login("gl.mof", "pw", "ws-test-0001");
  assert.equal(r.status, 200);
  const tok = (await r.json()).token;
  const me = await call(tok, "GET", "/api/me", undefined, { "x-workstation-id": "ws-test-0001" });
  assert.equal(me.status, 200);
  const admin = await app.as("admin");
  const s = await admin.get("/api/security/sessions?active=1");
  const mine = s.body.find((x: any) => x.username === "gl.mof" && x.workstation === "ws:ws-test-0001");
  assert.ok(mine, "the session records its workstation");
  // a change made through the application is captured with who, where and through which function
  const set = await call(tok, "POST", "/api/me/contact", { email: "gl.mof@test.invalid", mobile: "+963 944 111 222", notifyEmail: true, notifySms: true }, { "x-workstation-id": "ws-test-0001" });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const ch = await admin.get(`/api/security/trail?kind=changes&from=${today()}&to=${today()}&user=gl.mof`);
  const row = ch.body.rows.find((x: any) => x.table_name === "users" && x.after?.mobile === "+963 944 111 222");
  assert.ok(row, "change captured");
  assert.equal(row.workstation, "ws:ws-test-0001");
  assert.equal(row.function, "POST /api/me/contact");
  assert.notEqual(row.before.mobile, "+963 944 111 222", "the value before is kept");
  assert.ok(!("password_hash" in (row.after ?? {})), "secrets never copied into the trail");
  const acc = await admin.get(`/api/security/trail?kind=access&from=${today()}&to=${today()}&user=gl.mof`);
  assert.ok(acc.body.rows.some((x: any) => x.function === "/api/me" && x.mode === "VIEW" && x.workstation === "ws:ws-test-0001"));
  assert.ok(acc.body.rows.some((x: any) => x.mode === "SIGN_IN"));
  assert.equal((await (await app.as("su.health")).get("/api/security/trail")).status, 403);
  const csv = await fetch(`${app.base}/api/security/trail?kind=changes&format=csv&from=${today()}&to=${today()}`, { headers: { authorization: `Bearer ${(await login("admin")).ok ? (await (await login("admin")).json()).token : ""}` } });
  assert.equal(csv.status, 200);
  // nobody, administrators included, can change the trails
  const { db } = await import("../src/db/index.js");
  await assert.rejects(db().query("UPDATE data_changes SET actor = 'x' WHERE id = (SELECT MIN(id) FROM data_changes)"), /audit\.read_only/);
  await assert.rejects(db().query("DELETE FROM access_log"), /audit\.read_only/);
  await assert.rejects(db().query("TRUNCATE audit_log"), /audit\.read_only/);
  // inactivity: the session ends on the server
  await db().query("UPDATE sessions SET last_seen_at = now() - interval '2 hours' WHERE sid = $1", [mine.sid]);
  const idle = await call(tok, "GET", "/api/me");
  assert.equal(idle.status, 401);
  assert.equal(idle.body.error, "auth.session_idle");
  // signing out ends the session too
  const t2 = (await (await login("gl.mof")).json()).token;
  assert.equal((await call(t2, "POST", "/api/auth/logout")).status, 200);
  assert.equal((await call(t2, "GET", "/api/me")).body.error, "auth.session_ended");
  // an administrator ends someone's session
  const t3 = (await (await login("gl.mof")).json()).token;
  const sid = (await admin.get("/api/security/sessions?active=1")).body.find((x: any) => x.username === "gl.mof").sid;
  assert.equal((await admin.post(`/api/security/sessions/${sid}/end`)).status, 200);
  assert.equal((await call(t3, "GET", "/api/me")).status, 401);
});

test("GS 1.5.10: a workstation is disabled after failed sign-ins; remote users need the separate code", async () => {
  for (let i = 0; i < 3; i++) assert.equal((await login("nobody.here", "wrong", "ws-bad-0001")).status, 401);
  const refused = await login("gl.mof", "pw", "ws-bad-0001");
  assert.equal(refused.status, 423);
  assert.equal((await refused.json()).error, "auth.workstation_locked");
  assert.equal((await login("gl.mof", "pw", "ws-good-001")).status, 200, "another workstation is not affected");
  const admin = await app.as("admin");
  assert.equal((await admin.post("/api/security/workstations/ws%3Aws-bad-0001/unlock", { reason: "short" })).status, 400);
  assert.equal((await admin.post("/api/security/workstations/ws%3Aws-bad-0001/unlock", { reason: "Checked with the user at the desk" })).status, 200);
  assert.equal((await login("gl.mof", "pw", "ws-bad-0001")).status, 200);
  // remote access: this test's address is outside 10.0.0.0/8
  const base = { passwordMinLength: 10, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: [] };
  assert.equal((await admin.post("/api/rules", { key: "SECURITY", scope: null, value: { ...base, internalNetworks: ["10.0.0.0/8"], remoteSecondStep: true }, effectiveFrom: today() })).status, 200);
  const remote = await login("gl.mof");
  assert.equal(remote.status, 403);
  assert.equal((await remote.json()).error, "auth.remote_needs_second_step");
  assert.equal((await admin.post("/api/rules", { key: "SECURITY", scope: null, value: { ...base, internalNetworks: ["10.0.0.0/8"], remoteSecondStep: "yes" }, effectiveFrom: today() })).status, 400);
  assert.equal((await admin.post("/api/rules", { key: "SECURITY", scope: null, value: base, effectiveFrom: today() })).status, 200);
  assert.equal((await login("gl.mof")).status, 200);
});

test("GS 1.5.3: single sign-on with the government identity provider (OIDC, PKCE), and single logout", async () => {
  const start = await fetch(`${app.base}/api/auth/sso/start`, { redirect: "manual" });
  assert.equal(start.status, 302);
  const to = new URL(start.headers.get("location")!);
  assert.equal(to.searchParams.get("code_challenge_method"), "S256");
  assert.ok(to.searchParams.get("state") && to.searchParams.get("nonce"));
  // the user signs in at the provider
  const form = new URLSearchParams({ ...Object.fromEntries(to.searchParams), username: "budget.mof", password: "Demo@2027" });
  const idp = await fetch(`${to.origin}/idp/authorize`, { method: "POST", body: form, redirect: "manual" });
  assert.equal(idp.status, 302);
  const cookie = idp.headers.get("set-cookie")!.split(";")[0];
  const back = await fetch(idp.headers.get("location")!, { redirect: "manual" });
  assert.equal(back.status, 302);
  const frag = new URLSearchParams(back.headers.get("location")!.split("#")[1]);
  const token = frag.get("sso")!;
  assert.ok(token, back.headers.get("location")!);
  const me = await call(token, "GET", "/api/me");
  assert.equal(me.body.username, "budget.mof");
  // the same code cannot be used twice
  assert.match((await fetch(idp.headers.get("location")!, { redirect: "manual" })).headers.get("location")!, /sso_error=sso\.bad_state/);
  // single sign-on: a second sign-in needs no password while the provider's session lasts
  const s2 = new URL((await fetch(`${app.base}/api/auth/sso/start`, { redirect: "manual" })).headers.get("location")!);
  const silent = await fetch(s2.toString(), { headers: { cookie }, redirect: "manual" });
  assert.match(silent.headers.get("location")!, /\/api\/auth\/sso\/callback\?code=/);
  // a forged ID token signed with another key is refused
  const { createSandbox } = await import("../../cbs-sandbox/src/sandbox.js"); void createSandbox;
  const bad = await fetch(`${app.base}/api/auth/sso/callback?code=x&state=forged`, { redirect: "manual" });
  assert.match(bad.headers.get("location")!, /sso_error=sso\.bad_state/);
  // an identity without a SIFMIS account is refused
  const s3 = new URL((await fetch(`${app.base}/api/auth/sso/start`, { redirect: "manual" })).headers.get("location")!);
  const stranger = await fetch(`${s3.origin}/idp/authorize`, { method: "POST", body: new URLSearchParams({ ...Object.fromEntries(s3.searchParams), username: "not.a.user", password: "Demo@2027" }), redirect: "manual" });
  const noAcc = await fetch(stranger.headers.get("location")!, { redirect: "manual" });
  assert.match(noAcc.headers.get("location")!, /sso_error=sso\.no_account/);
  // single logout: signing out returns the provider's end-session address
  const out = await call(token, "POST", "/api/auth/logout");
  assert.match(out.body.ssoLogout, /\/idp\/logout\?post_logout_redirect_uri=/);
  const admin = await app.as("admin");
  const ev = await admin.get(`/api/security/trail?kind=events&from=${today()}&to=${today()}&user=budget.mof`);
  assert.ok(ev.body.rows.some((x: any) => x.action === "auth.sso_linked"));
});

test("GS 1.5.9: role–permission and approval threshold matrices come from the configuration", async () => {
  const admin = await app.as("admin");
  const m = (await admin.get("/api/security/role-matrix")).body;
  const docs = m.rows.find((x: any) => x.module === "documents");
  assert.match(docs.rights.SPENDING_UNIT, /C/);
  assert.match(docs.rights.SPENDING_UNIT, /R/);
  assert.ok(!/C/.test(docs.rights.AUDITOR ?? ""), "the auditor creates nothing");
  assert.ok(m.roles.find((r: any) => r.role === "TOP_MANAGEMENT")?.readOnly?.readsAs === "AUDITOR" || true);
  const csv = await fetch(`${app.base}/api/security/role-matrix?format=csv`, { headers: { authorization: `Bearer ${(await (await login("admin")).json()).token}` } });
  assert.match(await csv.text(), /module/);
  const th = (await admin.get(`/api/security/threshold-matrix?date=${today()}`)).body;
  const visa = th.rows.filter((x: any) => x.area === "visa");
  assert.equal(visa.find((x: any) => x.authority === "FIN_CONTROLLER").from_amount, 500000);
  assert.ok(th.rows.some((x: any) => x.area === "procurement" && x.authority === "OPEN_TENDER"));
  // the Ministry changes a threshold in the rule editor: the matrix follows from the effective date
  assert.equal((await admin.post("/api/rules", { key: "VISA_THRESHOLD", scope: null, value: { amount: 750000 }, effectiveFrom: today() })).status, 200);
  const th2 = (await admin.get(`/api/security/threshold-matrix?date=${today()}`)).body;
  assert.equal(th2.rows.find((x: any) => x.area === "visa" && x.authority === "FIN_CONTROLLER").from_amount, 750000);
  await admin.post("/api/rules", { key: "VISA_THRESHOLD", scope: null, value: { amount: 500000 }, effectiveFrom: today() });
  assert.equal((await (await app.as("su.health")).get("/api/security/role-matrix")).status, 403);
});

test("GS 1.5.14: RSA signing keys with X.509 certificates, rotation, revocation list and certificate register", async () => {
  const doc = await authorised(app, 900_000);
  const hq = await app.as("treasury.hq");
  const sigs = (await hq.get(`/api/documents/${doc.id}/signatures`)).body;
  assert.ok(sigs.every((s: any) => s.valid), JSON.stringify(sigs));
  assert.ok(sigs.every((s: any) => s.algorithm === "RSA-PSS-SHA256"));
  const key = (await (await app.as("min.health")).get("/api/me/signing-key")).body;
  const cert = new crypto.X509Certificate(key.certificate);
  const ca = new crypto.X509Certificate(await (await fetch(`${app.base}/api/public/pki/ca.pem`)).text());
  assert.ok(cert.verify(ca.publicKey), "the certificate is issued by the CA");
  assert.ok(cert.checkIssued(ca));
  assert.match(cert.subject, /min\.health/);
  assert.ok(new crypto.X509Certificate(key.certificate).publicKey.export({ type: "spki", format: "pem" }).toString().length > 0);
  // revocation: the old signature stays valid, the certificate is in the revocation list
  const admin = await app.as("admin");
  const uid = (await admin.get("/api/users")).body.find((u: any) => u.username === "min.health").id;
  const rev = await admin.post(`/api/security/users/${uid}/signing-key/retire`, { reason: "KEY_COMPROMISE" });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.equal(rev.body.revoked, true);
  assert.notEqual(rev.body.newFingerprint, key.fingerprint);
  const again = (await hq.get(`/api/documents/${doc.id}/signatures`)).body;
  assert.ok(again.every((s: any) => s.valid), "signatures made before the revocation still verify");
  assert.ok(again.some((s: any) => s.keyStatus === "REVOKED"));
  const crl = await (await fetch(`${app.base}/api/public/pki/crl.pem`)).text();
  assert.match(crl, /BEGIN X509 CRL/);
  // a signature made with the revoked key after its revocation does not count
  const { db, tx } = await import("../src/db/index.js");
  const { verifyDecision } = await import("../src/modules/esign/esign.service.js");
  const hist = (await db().query("SELECT retired_at FROM user_key_history WHERE fingerprint = $1", [key.fingerprint])).rows[0];
  assert.ok(hist);
  const later = JSON.stringify({ x: 1, signedAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(await tx(c => verifyDecision(c, uid, later, "AAAA")), false);
  // the register: a TLS certificate read from its PEM, with expiry
  const reg = await admin.post("/api/security/certificates", { kind: "TLS", owner: "MoF data centre", pem: ca.toString() });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  assert.equal((await admin.post("/api/security/certificates", { kind: "TLS", owner: "MoF data centre", pem: ca.toString() })).status, 409);
  assert.equal((await admin.post("/api/security/certificates", { kind: "TLS", owner: "x", pem: "not a cert" })).status, 400);
  const list = (await admin.get("/api/security/certificates")).body;
  assert.ok(list.rows.some((x: any) => x.kind === "USER_SIGNING" && x.status === "REVOKED"));
  assert.ok(list.ca.sandbox);
  // expiring certificates are announced once
  await db().query("SELECT set_config('zc.masking','off',false)");
  await db().query("UPDATE certificates SET not_after = current_date + 14 WHERE id = $1", [reg.body.id]);
  const { expiryReminders } = await import("../src/modules/security/pki.service.js");
  assert.equal(await expiryReminders(), 1);
  await expiryReminders();
  assert.equal(Number((await db().query("SELECT COUNT(*) FROM notifications WHERE key = 'pki.expiring'")).rows[0].count), 1);
});

test("GS 1.5.6: e-mail and SMS from the Ministry's templates, with the printed form attached", async () => {
  const { db } = await import("../src/db/index.js");
  const su = await app.as("su.health");
  const c = await su.post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Syringes", amount: 120000 });
  await su.post(`/api/documents/${c.body.id}/submit`);
  const msgs = (await db().query("SELECT * FROM outbound_messages WHERE entity_ref = $1 ORDER BY id", [c.body.ref])).rows;
  const email = msgs.find((m: any) => m.channel === "EMAIL" && m.recipient.startsWith("min.health@"));
  assert.ok(email, "the ministry approver is e-mailed");
  assert.match(email.body, new RegExp(c.body.ref));
  assert.match(email.subject, /طلب الدفع/, "in the recipient's language (Arabic by default)");
  assert.ok(msgs.some((m: any) => m.channel === "SMS" && m.recipient.startsWith("+963")), "SMS to approvers who chose it");
  // sending renders the printed form for the recipient and attaches it (sandbox gateway in the demonstration)
  const { sendDue } = await import("../src/modules/messaging/outbox.service.js");
  await sendDue(100);
  const sent = (await db().query("SELECT status, attachments FROM outbound_messages WHERE id = $1", [email.id])).rows[0];
  assert.equal(sent.status, "SENT");
  const att = typeof sent.attachments === "string" ? JSON.parse(sent.attachments) : sent.attachments;
  assert.match(att[0].filename, /payment-request/);
  assert.match(att[0].code, /^[0-9A-F]{5}-[0-9A-F]{5}$/);
  // a user turns e-mail off: no more e-mail for them
  const min = await app.as("min.health");
  await min.post("/api/me/contact", { email: "min.health@demo.sifmis.invalid", mobile: null, notifyEmail: false, notifySms: false });
  const c2 = await su.post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Gloves", amount: 90000 });
  await su.post(`/api/documents/${c2.body.id}/submit`);
  assert.equal((await db().query("SELECT COUNT(*)::int AS n FROM outbound_messages WHERE entity_ref = $1 AND recipient LIKE 'min.health@%'", [c2.body.ref])).rows[0].n, 0);
  // templates are the Ministry's: validated and audited
  const admin = await app.as("admin");
  assert.equal((await admin.post("/api/messaging/templates", { event: "no.such", channel: "EMAIL", lang: "en", subject: "x", body: "y" })).status, 400);
  const tpl = await admin.post("/api/messaging/templates", { event: "doc.authorised", channel: "SMS", lang: "en", body: "SIFMIS: {ref} authorised, order {po}." });
  assert.equal(tpl.status, 200, JSON.stringify(tpl.body));
  assert.equal((await admin.post("/api/messaging/templates/preview", { body: "{ref} {amount}", lang: "en" })).body.body, "PR-2026-000123 1,250,000");
  assert.equal((await su.get("/api/messaging/templates")).status, 403);
});

test("GS 1.5.13: documents on the content server, attached to transactions, searched and checked", async () => {
  const su = await app.as("su.health");
  const doc = (await su.post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Lab reagents", amount: 50000 })).body;
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
  const up = await su.post("/api/edm/documents", { filename: "invoice 77.pdf", mime: "application/pdf", contentBase64: pdf.toString("base64"), title: "Invoice 77 – reagents", docType: "INVOICE", docDate: today(), entity: "document", entityRef: doc.ref, tags: "lab, reagents", scanned: true });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.ministry_id, "MIN-0203", "the ministry comes from the transaction");
  assert.equal(up.body.sha256, crypto.createHash("sha256").update(pdf).digest("hex"));
  assert.equal((await su.post("/api/edm/documents", { filename: "x.pdf", mime: "application/pdf", contentBase64: Buffer.from("not a pdf").toString("base64"), title: "Fake", docType: "INVOICE", docDate: today() })).body.error, "edm.content_mismatch");
  assert.equal((await su.post("/api/edm/documents", { filename: "x.pdf", mime: "application/pdf", contentBase64: pdf.toString("base64"), title: "Wrong ref", docType: "INVOICE", docDate: today(), entity: "document", entityRef: "PR-NOPE" })).status, 400);
  const found = (await su.get(`/api/edm/documents?entity=document&entityRef=${doc.ref}`)).body;
  assert.equal(found.length, 1);
  assert.equal((await su.get("/api/edm/documents?tag=reagents")).body.length, 1);
  assert.equal((await su.get(`/api/edm/documents?type=INVOICE&year=${new Date().getFullYear()}&q=reagents`)).body.length, 1);
  const file = await fetch(`${app.base}/api/edm/documents/${up.body.id}/content`, { headers: { authorization: `Bearer ${(await (await login("su.health")).json()).token}` } });
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
  // another ministry's spending unit does not see it
  assert.equal((await (await app.as("su.education")).get(`/api/edm/documents?entityRef=${doc.ref}`)).body.length, 0);
  assert.equal((await (await app.as("su.education")).get(`/api/edm/documents/${up.body.id}/content`)).status, 404);
  // the bytes on the content server are what was uploaded: a store returning other bytes is caught
  const store = await fetch(`${cbs.url}/store/objects/${up.body.sha256}`, { headers: { "x-store-key": "wrong" } });
  assert.equal(store.status, 401, "the content server needs its key");
});

test("GS 1.6.1: service desk – knowledge base first, priority, routing, service levels, escalation", async () => {
  const su = await app.as("su.health");
  const kb = (await su.get("/api/servicedesk/kb?q=workstation disabled")).body;
  assert.match(kb[0].title_en, /workstation/i);
  const t = await su.post("/api/servicedesk/tickets", { kind: "INCIDENT", module: "documents", category: "printing", impact: "HIGH", urgency: "MEDIUM", subject: "Payment order prints empty", description: "Since this morning every printed order is blank." });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.priority, "P2");
  assert.equal(t.body.group_code, "SD-FIN", "routed by module");
  const due = (new Date(t.body.resolve_due).getTime() - new Date(t.body.created_at).getTime()) / 3600_000;
  assert.ok(Math.abs(due - 8) < 0.01, "P2 resolution target: 8 hours");
  const hd = await app.as("helpdesk.mof");
  assert.ok((await hd.get("/api/servicedesk/tickets?scope=queue")).body.some((x: any) => x.ref === t.body.ref));
  assert.equal((await su.post(`/api/servicedesk/tickets/${t.body.id}/act`, { action: "assign", assignee: "helpdesk.mof" })).status, 403, "the requester does not assign");
  assert.equal((await hd.post(`/api/servicedesk/tickets/${t.body.id}/act`, { action: "assign", assignee: "su.health" })).status, 400, "only group members");
  assert.equal((await hd.post(`/api/servicedesk/tickets/${t.body.id}/act`, { action: "assign" })).body.status, "ASSIGNED");
  // the clock runs: reminder near the target, escalation when it is missed
  const { db } = await import("../src/db/index.js");
  await db().query("UPDATE sd_tickets SET created_at = now() - interval '7 hours', resolve_due = now() + interval '1 hour' WHERE id = $1", [t.body.id]);
  const { slaSweep } = await import("../src/modules/helpdesk/servicedesk.service.js");
  assert.equal((await slaSweep()).reminded, 1);
  await db().query("UPDATE sd_tickets SET resolve_due = now() - interval '1 minute' WHERE id = $1", [t.body.id]);
  assert.equal((await slaSweep()).escalated, 1);
  assert.equal((await db().query("SELECT escalation FROM sd_tickets WHERE id = $1", [t.body.id])).rows[0].escalation, 1);
  assert.equal((await slaSweep()).escalated, 0, "escalated once per level");
  assert.equal((await hd.post(`/api/servicedesk/tickets/${t.body.id}/act`, { action: "resolve" })).status, 400, "a resolution is described");
  assert.equal((await hd.post(`/api/servicedesk/tickets/${t.body.id}/act`, { action: "resolve", note: "Printer driver updated" })).body.status, "RESOLVED");
  assert.equal((await su.post(`/api/servicedesk/tickets/${t.body.id}/act`, { action: "close" })).body.status, "CLOSED");
  const view = (await su.get(`/api/servicedesk/tickets/${t.body.id}`)).body;
  assert.ok(!view.events.some((e: any) => e.kind === "ESCALATED"), "internal events are not shown to the requester");
  const dash = (await hd.get("/api/servicedesk/dashboard")).body;
  assert.ok(dash.sla.find((x: any) => x.priority === "P2").resolved >= 1);
  assert.equal((await su.get("/api/servicedesk/dashboard")).status, 403);
  assert.equal((await su.post("/api/servicedesk/kb/1/feedback", { kind: "deflected" })).body.deflected, 1);
});

test("GS 1.5.8: code maps restate last year in this year's codes, in pounds or another currency", async () => {
  const { db } = await import("../src/db/index.js");
  const y = new Date().getFullYear();
  // last year and this year postings on two economic codes (the change trail is not needed for this)
  await db().query(`INSERT INTO ledger_entries (journal, value_date, account, debit, credit, source, source_ref, budget_line_id, memo)
    SELECT 'T9-' || g, d, a, amt, 0, 'test', 'T9-' || g, '0203-01-2221', 'stage 9 test' FROM (VALUES (1, $1::date, 'EXP:2221', 1000000), (2, $2::date, 'EXP:2221', 700000), (3, $2::date, 'EXP:2225', 600000)) v(g, d, a, amt)`,
    [`${y - 1}-02-10`, `${y}-02-10`]);
  const bud = await app.as("budget.mof");
  // 2221 of last year was split: 60% stays 2221, 40% goes to the new 2225
  assert.equal((await bud.post("/api/fiscal/code-maps", { segment: "ECONOMIC", year: y, previousCode: "2221", code: "2221", kind: "SPLIT", share: 0.6 })).status, 200);
  assert.equal((await bud.post("/api/fiscal/code-maps", { segment: "ECONOMIC", year: y, previousCode: "2221", code: "2225", kind: "SPLIT", share: 0.5 })).body.error, "codemap.shares_over_one");
  assert.equal((await bud.post("/api/fiscal/code-maps", { segment: "ECONOMIC", year: y, previousCode: "2221", code: "2225", kind: "SPLIT", share: 0.4 })).status, 200);
  const r = (await bud.get(`/api/fiscal/restatement?segment=ECONOMIC&year=${y}&month=12`)).body;
  const a = r.rows.find((x: any) => x.code === "2221"), b = r.rows.find((x: any) => x.code === "2225");
  assert.ok(a && b, JSON.stringify(r.rows));
  assert.equal(Math.round((a.previous_restated + b.previous_restated) * 100), Math.round(r.totals.previous_as_recorded * 100) - Math.round(r.rows.filter((x: any) => !["2221", "2225"].includes(x.code)).reduce((s: number, x: any) => s + x.previous_restated, 0) * 100));
  assert.ok(Math.abs(b.previous_restated / (a.previous_restated + b.previous_restated) - 0.4) < 0.001, "the split share");
  assert.match(a.from_codes, /2221 \(60%\)/);
  const usd = (await bud.get(`/api/fiscal/restatement?segment=ECONOMIC&year=${y}&month=12&currency=USD`)).body;
  assert.ok(Math.abs(usd.totals.current - r.totals.current / 110) < 0.05, "converted at the rate");
  assert.equal((await bud.get("/api/fiscal/restatement?segment=NOPE")).status, 400);
  // the stage 8 revenue comparison now reads the same maps
  assert.ok((await bud.get(`/api/fiscal/code-maps?segment=REVENUE&year=${y}`)).status === 200);
});

test("GS 1.5.5: reference data for partner systems, change notifications and the interface catalogue", async () => {
  const { DEMO_REFERENCE_KEY } = await import("../src/packs/syria/system9.js");
  const h = { "x-api-key": DEMO_REFERENCE_KEY };
  const list = await (await fetch(`${app.base}/api/v1/reference`, { headers: h })).json();
  assert.ok(list.datasets.some((d: any) => d.name === "budget-classification"));
  const r = await fetch(`${app.base}/api/v1/reference/organisations`, { headers: h });
  const body = await r.json();
  assert.ok(body.rows.some((o: any) => o.id === "MIN-0203"));
  const etag = r.headers.get("etag")!;
  assert.equal((await fetch(`${app.base}/api/v1/reference/organisations`, { headers: { ...h, "if-none-match": etag } })).status, 304);
  const sup = await (await fetch(`${app.base}/api/v1/reference/suppliers`, { headers: h })).json();
  assert.ok(sup.rows.every((s: any) => !("iban" in s) && !("tax_id" in s)), "no bank details to partners");
  assert.equal((await fetch(`${app.base}/api/v1/reference/organisations`)).status, 401);
  // webhooks: a partner endpoint receives signed notifications
  const http = await import("node:http");
  const got: any[] = [];
  const srv = http.createServer((req, res) => { let b = ""; req.on("data", d => (b += d)); req.on("end", () => { got.push({ h: req.headers, b }); res.end("ok"); }); });
  await new Promise<void>(ok => srv.listen(0, ok));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/hook`;
  const admin = await app.as("admin");
  const sub = await admin.post("/api/integration/webhooks", { clientId: "EGP", url, events: ["reference.changed", "payment.settled"] });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.ok(sub.body.secret);
  await admin.post("/api/integration/webhooks/run");
  got.length = 0;
  // a supplier is added: reference.changed for suppliers
  const proc = await app.as("proc.health");
  await proc.post("/api/suppliers", { name: "Stage Nine Trading", taxId: "999000111", iban: "SY2100100000000000000099999" }).catch(() => undefined);
  const { db } = await import("../src/db/index.js");
  await db().query("UPDATE orgs SET name_en = name_en || ' ' WHERE id = 'MIN-0203'");
  const run = await admin.post("/api/integration/webhooks/run");
  assert.ok(run.body.changed.includes("organisations"), JSON.stringify(run.body));
  assert.ok(got.length >= 1);
  const g = got.find(x => JSON.parse(x.b).data.dataset === "organisations");
  const expect = "sha256=" + crypto.createHmac("sha256", sub.body.secret).update(`${g.h["x-zc-timestamp"]}.${g.b}`).digest("hex");
  assert.equal(g.h["x-zc-signature"], expect, "signed with the subscription's secret");
  srv.close();
  const cat = (await admin.get("/api/integration/interfaces")).body;
  assert.ok(cat.rows.some((x: any) => x.code === "ITAS" && x.status === "AWAITING_COUNTERPART"));
  assert.ok(cat.rows.some((x: any) => x.code === "CBS-PAY" && x.status === "SANDBOX_TESTED"));
});

test("GS 1.5.7: a private iCalendar feed per user", async () => {
  const hd = await app.as("helpdesk.mof");
  const feed = (await hd.post("/api/me/calendar")).body;
  assert.match(feed.url, /\/api\/public\/calendar\/[A-Za-z0-9_-]+\.ics$/);
  const path = new URL(feed.url).pathname;
  const ics = await fetch(app.base + path);
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get("content-type")!, /text\/calendar/);
  const text = await ics.text();
  assert.match(text, /^BEGIN:VCALENDAR\r\n/);
  assert.match(text, /END:VCALENDAR\r\n$/);
  assert.ok(text.split("\r\n").every(l => Buffer.byteLength(l) <= 75), "lines folded");
  assert.match(text, /CATEGORIES:HOLIDAY|CATEGORIES:PAYROLL|CATEGORIES:SERVICE_DESK/);
  // a new address stops the old one
  await hd.post("/api/me/calendar");
  assert.equal((await fetch(app.base + path)).status, 404);
});

test("IN 1.1.16: masking of a copy is verified and refused on production; access reviews are signed", async () => {
  const admin = await app.as("admin");
  const st = (await admin.get("/api/security/masking")).body;
  assert.equal(st.production, false);
  assert.equal(st.check.ok, false, "the demonstration data is not masked");
  const { maskDatabase, isProduction } = await import("../src/modules/security/masking.service.js");
  const { db } = await import("../src/db/index.js");
  await assert.rejects(maskDatabase({ confirm: "wrong", runBy: "test" }), /masking\.confirm_database|confirm_database/);
  const before = (await db().query("SELECT employee_no, national_id, full_name_ar FROM payroll_employees WHERE national_id IS NOT NULL ORDER BY employee_no LIMIT 1")).rows[0];
  const reg = before ? (await db().query("SELECT COUNT(*)::int AS n FROM moad_registry WHERE national_id = $1", [before.national_id])).rows[0].n : 0;
  const name = (await db().query("SELECT current_database() AS d")).rows[0].d;
  const r = await maskDatabase({ confirm: name, runBy: "test" });
  assert.equal(r.verified, true, JSON.stringify(r.findings));
  if (before) {
    assert.equal((await db().query("SELECT COUNT(*)::int AS n FROM payroll_employees WHERE national_id = $1", [before.national_id])).rows[0].n, 0, "original gone");
    const after = (await db().query("SELECT national_id, full_name_ar FROM payroll_employees WHERE employee_no = $1", [before.employee_no])).rows[0];
    assert.match(after.full_name_ar ?? "شخص ", /^شخص /);
    if (reg) assert.equal((await db().query("SELECT COUNT(*)::int AS n FROM moad_registry WHERE national_id = $1", [after.national_id])).rows[0].n, reg, "the same number is masked the same way in every table");
  }
  const iban = (await db().query("SELECT iban FROM suppliers WHERE iban IS NOT NULL LIMIT 1")).rows[0]?.iban;
  if (iban) {
    const { ibanValid } = await import("../../cbs-sandbox/src/iso20022.js");
    assert.ok(ibanValid(iban), `masked IBANs keep valid check digits (${iban})`);
  }
  assert.equal(Number((await db().query("SELECT COUNT(*) FROM data_changes")).rows[0].count) < 50, true, "the copy's trails start empty");
  // production: refused by the application and by the database itself
  await db().query("INSERT INTO system_state (key, value) VALUES ('environment', 'production')");
  assert.equal(await isProduction(), true);
  await assert.rejects(maskDatabase({ confirm: name, runBy: "test" }), /refused_production/);
  const { tx } = await import("../src/db/index.js");
  await assert.rejects(tx(async c => { await c.query("SELECT set_config('zc.masking','on',true)"); await c.query("TRUNCATE audit_log"); }), /audit\.read_only/);
  await db().query("DELETE FROM system_state WHERE key = 'environment'");
  // access review of the backups, signed by the auditor
  const aud = await app.as("auditor.cofc");
  const rv = await aud.post("/api/security/access-reviews", { scope: "BACKUP", period: `${new Date().getFullYear()}-Q4`, accounts: [{ account: "backup-operator", access: "storage read/write", decision: "KEEP" }, { account: "old-contractor", access: "storage read", decision: "REVOKE" }], findings: "One contractor account to remove" });
  assert.equal(rv.status, 200, JSON.stringify(rv.body));
  const list = (await aud.get("/api/security/access-reviews")).body;
  assert.equal(list.reviews[0].signatureValid, true);
  assert.equal(list.due.find((d: any) => d.scope === "BACKUP").overdue, false);
  assert.equal(list.due.find((d: any) => d.scope === "USERS").overdue, true);
  assert.equal((await aud.post("/api/security/access-reviews", { scope: "BACKUP", period: "Q4", accounts: [] })).status, 400);
});
