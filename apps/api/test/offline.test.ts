/**
 * RFP 2.18: what may be sent after offline capture, the offline flag in the audit trail, the
 * device queues on the sync dashboard, and the exception queue (nothing discarded unseen).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
const q = async (sql: string, v: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, v)).rows;

async function call(user: string, method: string, path: string, body: any, headers: Record<string, string>) {
  const t = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
  const r = await fetch(app.base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${t}`, ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}

test("an offline draft is accepted once, flagged in the audit trail with its original time; payments and commitments are never accepted offline", async () => {
  const line = (await q("SELECT id FROM budget_lines WHERE spending_unit_id = 'SU-0203-01' ORDER BY id LIMIT 1"))[0].id;
  const capturedAt = new Date(Date.now() - 3 * 3600_000).toISOString();
  const body = { budgetLineId: line, supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Captured at a clinic without a connection", amount: 1000, clientRef: "zc-offline-test-0001" };
  const h = { "x-offline-captured-at": capturedAt, "x-client-ref": body.clientRef, "x-device-id": "zc-device-test" };
  const a = await call("su.health", "POST", "/api/documents", body, h);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const again = await call("su.health", "POST", "/api/documents", body, h);
  assert.equal(again.body.id, a.body.id, "a resend never creates a duplicate");
  const log = await q("SELECT data FROM audit_log WHERE entity = 'document' AND entity_id = $1 ORDER BY id LIMIT 1", [String(a.body.id)]);
  assert.equal(log[0].data.offline.capturedAt, capturedAt);
  assert.equal(log[0].data.offline.deviceId, "zc-device-test");

  for (const path of ["/api/payment-orders/1/send", "/api/commitments", "/api/users", "/api/suppliers"])
    assert.equal((await call("admin", "POST", path, {}, h)).body.error, "offline.not_permitted", path);
  assert.equal((await call("su.health", "POST", "/api/documents", body, { ...h, "x-offline-captured-at": new Date(Date.now() + 3600_000).toISOString() })).body.error, "offline.invalid_time");
});

test("devices report their queue; a refused or discarded item is kept with both versions until reviewed", async () => {
  const su = await app.as("su.health");
  assert.equal((await su.post("/api/me/offline-sync", { deviceId: "zc-device-test", pending: 2, sent: 1, failed: 1, oldestQueuedAt: new Date(Date.now() - 3600_000).toISOString() })).body.syncEveryMinutes, 15);
  assert.equal((await su.post("/api/me/offline-sync", { deviceId: "x", pending: -1 })).body.error, "offline.invalid_report");
  const ex = await su.post("/api/me/offline-exceptions", { deviceId: "zc-device-test", clientRef: "zc-offline-test-0001", path: "/api/documents", body: { amount: 1000 }, error: "budget.insufficient", capturedAt: new Date().toISOString(), reason: "REFUSED" });
  assert.equal(ex.body.recorded, true);
  assert.equal((await su.post("/api/me/offline-exceptions", { deviceId: "zc-device-test", clientRef: "zc-offline-test-0001", path: "/api/documents", body: { amount: 1000 }, error: "budget.insufficient", capturedAt: new Date().toISOString(), reason: "REFUSED" })).body.recorded, false, "reported once");
  await q("UPDATE offline_devices SET last_sync_at = now() - interval '20 minutes' WHERE device_id = 'zc-device-test'");

  assert.equal((await su.get("/api/offline/status")).status, 403);
  const st = (await (await app.as("helpdesk.mof")).get("/api/offline/status")).body;
  assert.equal(st.totals.overdue, 1);
  const e = st.exceptions.find((x: any) => x.id === ex.body.id);
  assert.equal(e.server_version.id > 0, true, "the server's version is shown beside the offline one");
  assert.deepEqual(e.actions, ["resolve", "drop"]);
  const aud = (await (await app.as("auditor.cofc")).get("/api/offline/status")).body.exceptions.find((x: any) => x.id === ex.body.id);
  assert.deepEqual(aud.actions, [], "auditors read, reviewers decide");

  const hd = await app.as("helpdesk.mof");
  assert.equal((await hd.post(`/api/offline/exceptions/${ex.body.id}/decision`, { decision: "resolve", note: "short" })).body.error, "offline.note_required");
  assert.equal((await hd.post(`/api/offline/exceptions/${ex.body.id}/decision`, { decision: "resolve", note: "Already created as the same request" })).body.status, "RESOLVED");
  assert.equal((await hd.post(`/api/offline/exceptions/${ex.body.id}/decision`, { decision: "drop", note: "Already created as the same request" })).body.error, "offline.already_decided");
});
