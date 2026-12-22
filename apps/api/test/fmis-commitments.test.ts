/**
 * FMIS 3 – Commitment control: a commitment reserves its full amount on the line when it
 * is raised, needs the Financial Controller's visa at or above the threshold (signed),
 * and payment requests drawn on it consume it without reserving the line again and skip
 * the visa step. Closing releases what was not drawn.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const LINE = "0203-01-2231"; // maintenance of medical equipment, 2,500,000, not under release control
const line = async () => (await (await app.as("su.health")).get("/api/budget-lines")).body.find((l: any) => l.id === LINE);
const supplier = async (name: string) => (await (await app.as("su.health")).get("/api/suppliers")).body.find((s: any) => s.name === name);
const commitment = async (id: number, as = "su.health") => (await (await app.as(as)).get(`/api/commitments/${id}`)).body;

let kid: number, start: number;
test("a direct commitment reserves the line at once; larger purchases need procurement", async () => {
  start = (await line()).available;
  const su = await app.as("su.health");
  const s = await supplier(app.supplier.name);
  const big = await su.post("/api/commitments", { budgetLineId: LINE, supplierId: s.id, description: "Annual maintenance contract", amount: 2_000_000 });
  assert.deepEqual([big.status, big.body.error, big.body.details.method], [400, "commitment.procurement_required", "RFQ"]);
  const r = await su.post("/api/commitments", { budgetLineId: LINE, supplierId: s.id, description: "Repair of two ventilators", amount: 800_000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.ref, /^CM-\d{4}-\d{6}$/);
  assert.deepEqual([r.body.status, r.body.visaRequired], ["PENDING_VISA", true], "800,000 is above the 500,000 visa threshold");
  kid = r.body.id;
  assert.equal((await line()).available, start - 800_000, "reserved before the visa");
  assert.equal((await su.post("/api/commitments", { budgetLineId: "0410-05-2211", supplierId: s.id, description: "Not my line", amount: 1000 })).body.error, "commitment.line_not_allowed");
  assert.equal((await (await app.as("min.health")).post("/api/commitments", { budgetLineId: LINE, supplierId: s.id, description: "x", amount: 1 })).status, 403);
});

test("the Financial Controller of the ministry grants the visa (signed)", async () => {
  assert.equal((await (await app.as("fc.education")).post(`/api/commitments/${kid}/visa`, { decision: "grant" })).status, 403);
  assert.deepEqual((await commitment(kid, "fc.health")).actions, ["grant", "refuse"]);
  const g = await (await app.as("fc.health")).post(`/api/commitments/${kid}/visa`, { decision: "grant" });
  assert.equal(g.body.status, "ACTIVE");
  const k = await commitment(kid);
  assert.deepEqual([k.status, k.signed, k.signatureValid, k.remaining, k.actions], ["ACTIVE", true, true, 800_000, ["close", "draw"]]);
  assert.equal((await (await app.as("fc.health")).post(`/api/commitments/${kid}/visa`, { decision: "grant" })).body.error, "commitment.not_pending");
});

let did: number;
test("a payment request drawn on the commitment consumes it, not the line, and skips the visa step", async () => {
  const su = await app.as("su.health");
  const over = await su.post("/api/documents", { commitmentId: kid, description: "Ventilator repair – final", amount: 900_000 });
  assert.deepEqual([over.body.error, over.body.details.remaining], ["document.over_commitment", 800_000]);
  const d = await su.post("/api/documents", { commitmentId: kid, description: "Ventilator repair – first instalment", amount: 300_000, supplierName: "ignored", supplierIban: "ignored" });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  did = d.body.id;
  const s = await su.post(`/api/documents/${did}/submit`);
  assert.deepEqual([s.body.status, s.body.visaRequired], ["SUBMITTED", false]);
  assert.equal((await line()).available, start - 800_000, "the line is not reserved twice");
  const doc = (await su.get(`/api/documents/${did}`)).body;
  assert.deepEqual([doc.supplier_name, doc.supplier_iban, doc.commitment.ref], [app.supplier.name, app.supplier.iban, (await commitment(kid)).ref]);

  assert.equal((await (await app.as("min.health")).post(`/api/documents/${did}/actions/approve`, {})).body.status, "AWAITING_RTO", "no visa step: the visa is on the commitment");
  const rto = await app.as("rto.damascus");
  const checks = (await rto.get(`/api/documents/${did}`)).body.checks;
  assert.deepEqual(checks.map((c: any) => `${c.key}:${c.ok}`), ["check.budget_commitment:true", "check.commitment_visa:true", "check.sub_warrant:true", "check.cash_limit:true"]);
  assert.equal(checks[0].params.available, 800_000);
  assert.equal((await rto.post(`/api/documents/${did}/actions/approve`, {})).body.status, "AWAITING_HQ");
  assert.equal((await (await app.as("treasury.hq")).post(`/api/documents/${did}/actions/authorise`, {})).body.status, "AUTHORISED");
  const k = await commitment(kid);
  assert.deepEqual([k.drawn, k.remaining, k.documents.length], [300_000, 500_000, 1]);
});

test("closing releases what was not drawn; a commitment never drawn on is cancelled", async () => {
  const su = await app.as("su.health");
  const pending = await su.post("/api/documents", { commitmentId: kid, description: "Second instalment", amount: 100_000 });
  await su.post(`/api/documents/${pending.body.id}/submit`);
  assert.equal((await su.post(`/api/commitments/${kid}/close`, { reason: "Work completed, balance not needed" })).body.error, "commitment.requests_in_approval");
  await (await app.as("min.health")).post(`/api/documents/${pending.body.id}/actions/reject`, { reason: "Instalment not yet due under the contract" });
  assert.equal((await su.post(`/api/commitments/${kid}/close`, { reason: "short" })).body.error, "commitment.reason_required");
  const c = await su.post(`/api/commitments/${kid}/close`, { reason: "Work completed, balance not needed" });
  assert.deepEqual(c.body, { status: "CLOSED", drawn: 300_000, released: 500_000 });
  assert.equal((await line()).available, start - 300_000, "only the authorised request still counts");
  assert.equal((await su.post("/api/documents", { commitmentId: kid, description: "Too late", amount: 1000 })).body.error, "document.commitment_not_active");

  const s = await supplier("Barada Medical Equipment");
  const small = await su.post("/api/commitments", { budgetLineId: LINE, supplierId: s.id, description: "Spare filters", amount: 400_000 });
  assert.deepEqual([small.body.status, small.body.visaRequired], ["ACTIVE", false], "below the visa threshold");
  assert.equal((await line()).available, start - 700_000);
  assert.equal((await (await app.as("min.health")).post(`/api/commitments/${small.body.id}/close`, { reason: "Order withdrawn by the directorate" })).body.status, "CANCELLED");
  assert.equal((await line()).available, start - 300_000);
});

test("commitments show in budget execution and as a CSV encumbrance report", async () => {
  const su = await app.as("su.health");
  const s = await supplier(app.supplier.name);
  const k = await su.post("/api/commitments", { budgetLineId: LINE, supplierId: s.id, description: "Calibration of monitors", amount: 600_000 });
  await (await app.as("fc.health")).post(`/api/commitments/${k.body.id}/visa`, { decision: "grant" });
  const rows = (await (await app.as("min.health")).get("/api/reports/budget-execution")).body;
  const r = rows.find((x: any) => x.line === LINE);
  assert.equal(r.committed, 600_000);
  assert.equal(r.available, (await line()).available, "report and line agree");
  const open = (await (await app.as("auditor.cofc")).get("/api/commitments?status=open")).body;
  // last year's sample contract stays open until it is re-registered (stage 5 seed)
  assert.deepEqual(open.filter((x: any) => !x.ref.startsWith(`CM-${new Date().getFullYear() - 1}-`)).map((x: any) => x.ref), [k.body.ref]);
  assert.equal((await (await app.as("su.education")).get("/api/commitments")).body.length, 0, "scoped to the unit");
  const res = await fetch(`${app.base}/api/commitments?format=csv`, { headers: { authorization: `Bearer ${(await login("treasury.hq"))}` } });
  const csv = await res.text();
  assert.match(csv.split("\r\n")[0], /^﻿?ref,budget_line_id,spending_unit_id,supplier_ref/);
  assert.equal(csv.trim().split("\r\n").filter(l => !l.includes(`CM-${new Date().getFullYear() - 1}-`)).length, 4, "header and three commitments (and last year's sample ones)");
});

async function login(user: string) {
  const r = await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) });
  return (await r.json()).token;
}
