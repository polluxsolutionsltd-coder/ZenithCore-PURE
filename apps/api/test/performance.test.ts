/**
 * Changes made for national volumes (scripts/load): the running totals per budget line
 * stay equal to a full recount through every kind of change; inboxes find work however
 * many newer requests there are; lists stay bounded.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs, authorised } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
let cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

async function mismatches() {
  const { db } = await import("../src/db/index.js");
  return (await db().query(
    `SELECT b.id, t.in_approval, t.authorised, t.paid, r.in_approval AS r_in, r.authorised AS r_auth, r.paid AS r_paid
       FROM budget_lines b LEFT JOIN budget_line_totals t ON t.budget_line_id = b.id
       CROSS JOIN LATERAL (SELECT
         COALESCE((SELECT SUM(amount) FROM documents d WHERE d.budget_line_id = b.id AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ')), 0) AS in_approval,
         COALESCE((SELECT SUM(amount) FROM documents d WHERE d.budget_line_id = b.id AND d.status = 'AUTHORISED'), 0) AS authorised,
         COALESCE((SELECT SUM(p.amount) FROM payment_orders p JOIN documents d ON d.id = p.document_id WHERE d.budget_line_id = b.id AND p.status = 'SETTLED'), 0) AS paid) r
      WHERE COALESCE(t.in_approval, 0) <> r.in_approval OR COALESCE(t.authorised, 0) <> r.authorised OR COALESCE(t.paid, 0) <> r.paid`)).rows;
}

test("running totals per line equal a full recount after submissions, rejection, amendment, authorisation and payment", async () => {
  assert.deepEqual(await mismatches(), [], "after the seed");
  const su = await app.as("su.health");
  // submitted, amended in approval (new amount), then rejected
  const c = await su.post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Totals check", amount: 120_000 });
  assert.equal((await su.post(`/api/documents/${c.body.id}/submit`, { version: 1 })).body.status, "SUBMITTED");
  assert.deepEqual(await mismatches(), []);
  const doc = (await su.get(`/api/documents/${c.body.id}`)).body;
  assert.equal((await su.post(`/api/documents/${c.body.id}/amend`, { amount: 90_000, version: doc.version, reason: "Corrected amount after the quote" })).status, 200);
  assert.deepEqual(await mismatches(), [], "after the amendment");
  assert.equal((await (await app.as("min.health")).post(`/api/documents/${c.body.id}/actions/reject`, { reason: "Wrong supplier for this purchase" })).body.status, "REJECTED");
  assert.deepEqual(await mismatches(), [], "after the rejection");
  // authorised, ordered and settled by the Central Bank sandbox
  const a = await authorised(app, 300_000);
  assert.equal(a.status, "AUTHORISED");
  const hq = await app.as("treasury.hq");
  assert.equal((await hq.post(`/api/payment-orders/${a.paymentOrder.id}/send`)).body.status, "SETTLED");
  assert.deepEqual(await mismatches(), [], "after payment");
  const line = (await hq.get("/api/reports/budget-execution")).body.find((l: any) => l.line === "0203-01-2221");
  assert.ok(line.authorised >= 300_000 && line.paid >= 300_000, JSON.stringify(line));
});

test("an approver's inbox finds waiting work under many newer requests from other units", async () => {
  const su = await app.as("su.health");
  const c = await su.post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Waits in the inbox", amount: 10_000 });
  await su.post(`/api/documents/${c.body.id}/submit`, { version: 1 });
  // 250 newer requests elsewhere (another ministry), all more recent than the waiting one
  const { db } = await import("../src/db/index.js");
  await db().query(`INSERT INTO documents (ref, spending_unit_id, ministry_id, rto_id, budget_line_id, supplier_name, supplier_iban, description, amount, status, created_by, updated_at)
    SELECT 'NEWER-' || g, b.spending_unit_id, b.ministry_id, 'RTO-ALE', b.id, 'Newer supplier', 'SY000000', 'Newer', 1, 'DRAFT', u.id, now() + interval '1 hour'
      FROM generate_series(1, 250) g,
           (SELECT * FROM budget_lines WHERE spending_unit_id = 'SU-0410-05' LIMIT 1) b,
           (SELECT id FROM users WHERE username = 'su.education') u`);
  assert.ok((await (await app.as("treasury.hq")).get("/api/documents")).body.every((d: any) => d.ref.startsWith("NEWER-")), "the newest 200 are all elsewhere");
  const inbox = (await (await app.as("min.health")).get("/api/documents?scope=inbox")).body;
  assert.ok(inbox.some((d: any) => d.id === c.body.id), "the ministry approver still sees it");
  const mine = (await su.get("/api/documents?scope=mine")).body;
  assert.ok(mine.some((d: any) => d.id === c.body.id) && mine.every((d: any) => !d.ref.startsWith("NEWER-")));
});

test("lists that could hold a national payroll are bounded; counts come from a summary", async () => {
  const hr = await app.as("hr.mof");
  const list = (await hr.get("/api/payroll/employees?limit=2")).body;
  assert.equal(list.length, 2);
  assert.equal(list[0].biometric_enrolled, false, "those still to enrol come first");
  const sum = (await hr.get("/api/payroll/employees/summary")).body;
  assert.ok(sum.total >= sum.enrolled && sum.total > 2);
  const run = (await hr.post("/api/payroll/runs", { period: "2026-01", ministryId: "MIN-0203" })).body;
  const detail = (await hr.get(`/api/payroll/runs/${run.id}`)).body;
  assert.equal(detail.linesTotal, run.employees + run.excluded);
  assert.equal(detail.linesShown, detail.lines.length);
  const pos = (await (await app.as("treasury.hq")).get("/api/releases/ministries")).body;
  assert.ok(pos.length >= 2);
  assert.ok((await (await app.as("treasury.hq")).get(`/api/releases/position?ministry=${pos[0].id}`)).body.every((l: any) => l.ministry_id === pos[0].id));
});
