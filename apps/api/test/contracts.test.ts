/**
 * Contract management (GRP 5).
 *  - a contract is registered on an awarded, visaed commitment, with a milestone schedule
 *    that adds up to it; the commitment can then only be drawn on through the contract;
 *  - payments need a valid performance guarantee, the advance needs an advance guarantee,
 *    a milestone needs a signed acceptance; milestone payments keep retention back and
 *    recover the advance, the last one recovering what is left;
 *  - variations are limited cumulatively, approved and signed by the ministry, and move the
 *    commitment and the schedule together;
 *  - retention is released after the defects period or against a warranty guarantee;
 *    closure rates the supplier and closes the commitment;
 *  - alerts for guarantees about to lapse and overdue milestones, sent once a day;
 *    termination is signed, calls the performance guarantee and releases the commitment;
 *    awards are published on the public portal.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
let cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/** A procurement on an Education line through award and visa; returns the commitment. */
async function awarded(lineId: string, title: string, amounts: number[]) {
  const su = await app.as("su.education"), po = await app.as("proc.education");
  const p = (await su.post("/api/procurements", { budgetLineId: lineId, title, estimate: amounts[0] + 500_000 })).body;
  assert.ok(p.id, JSON.stringify(p));
  assert.equal((await po.post(`/api/procurements/${p.id}/open`, { closingDate: day(0) })).status, 200);
  const sups = (await po.get("/api/suppliers")).body.filter((s: any) => s.status === "ACTIVE");
  for (const [i, a] of amounts.entries()) assert.equal((await po.post(`/api/procurements/${p.id}/bids`, { supplierId: sups[i].id, amount: a, compliant: true })).status, 200);
  const bids = (await po.get(`/api/procurements/${p.id}`)).body.bids;
  const low = bids.reduce((a: any, b: any) => (b.amount < a.amount ? b : a));
  assert.equal((await po.post(`/api/procurements/${p.id}/propose`, { bidId: low.id })).status, 200);
  const award = (await (await app.as("min.education")).post(`/api/procurements/${p.id}/award`, { decision: "approve" })).body;
  const pref = (await po.get(`/api/procurements/${p.id}`)).body.ref;
  const k = (await po.get("/api/commitments")).body.find((x: any) => x.procurement_ref === pref);
  assert.ok(k, JSON.stringify(award));
  if (k.status === "PENDING_VISA") assert.equal((await (await app.as("fc.education")).post(`/api/commitments/${k.id}/visa`, { decision: "grant" })).status, 200);
  return { ...k, supplierId: low.supplier_id };
}

/** Takes a payment request raised from a contract through approval and payment. */
async function pay(docId: number) {
  const su = await app.as("su.education");
  assert.equal((await su.post(`/api/documents/${docId}/submit`)).status, 200);
  assert.equal((await (await app.as("min.education")).post(`/api/documents/${docId}/actions/approve`)).status, 200);
  const rto = await (await app.as("rto.aleppo")).post(`/api/documents/${docId}/actions/approve`);
  assert.equal(rto.status, 200, JSON.stringify(rto.body));
  const hq = await app.as("treasury.hq");
  assert.equal((await hq.post(`/api/documents/${docId}/actions/authorise`)).body.status, "AUTHORISED");
  const d = (await hq.get(`/api/documents/${docId}`)).body;
  assert.equal(d.commitment ? true : false, true, "drawn on the commitment, no second visa");
  await hq.post(`/api/payment-orders/${d.paymentOrder.id}/send`);
}

let works: any, contractId: number;

test("a contract is registered on an awarded commitment; the schedule must add up; the commitment is then drawn only through it", async () => {
  works = await awarded("0410-05-3112", "Rehabilitation of Al-Hamdaniya secondary school", [12_000_000, 12_600_000, 13_100_000]);
  const po = await app.as("proc.education");
  assert.ok((await po.get("/api/contracts/registrable")).body.some((k: any) => k.id === works.id));
  const base = { commitmentId: works.id, kind: "WORKS", signedOn: day(-2), startDate: day(-1), endDate: day(180), advancePct: 10, retentionPct: 5, performancePct: 10, defectsDays: 365 };
  const ms = [{ description: "Structural repairs and roofing", dueDate: day(60), amount: 4_000_000 }, { description: "Classrooms, plumbing and electrics", dueDate: day(120), amount: 5_000_000 }, { description: "Finishing, yard and handover", dueDate: day(170), amount: 3_000_000 }];
  assert.equal((await (await app.as("su.education")).post("/api/contracts", { ...base, milestones: ms })).status, 403);
  assert.equal((await po.post("/api/contracts", { ...base, milestones: ms.slice(0, 2) })).body.error, "contract.milestones_total");
  assert.equal((await po.post("/api/contracts", { ...base, advancePct: 25, milestones: ms })).body.error, "contract.pct_out_of_range");
  assert.equal((await po.post("/api/contracts", { ...base, milestones: [{ ...ms[0], dueDate: day(400) }, ms[1], ms[2]] })).body.error, "contract.milestone_date");
  const r = await po.post("/api/contracts", { ...base, milestones: ms });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.ref, /^CT-\d{4}-\d{6}$/);
  contractId = r.body.id;
  assert.equal((await po.post("/api/contracts", { ...base, milestones: ms })).body.error, "contract.already_registered");
  assert.ok(!(await po.get("/api/contracts/registrable")).body.some((k: any) => k.id === works.id));
  const su = await app.as("su.education");
  const direct = await su.post("/api/documents", { commitmentId: works.id, amount: 1_000_000, description: "Direct draw" });
  assert.equal(direct.body.error, "document.use_contract");
  assert.equal((await su.post(`/api/commitments/${works.id}/close`, { reason: "Trying to close it directly" })).body.error, "commitment.under_contract");
  const k = (await su.get("/api/commitments")).body.find((x: any) => x.id === works.id);
  assert.equal(k.contract_ref, r.body.ref);
  assert.ok(!k.actions.includes("draw") && !k.actions.includes("close"));
  const ct = (await su.get(`/api/contracts/${contractId}`)).body;
  assert.equal(ct.current_amount, 12_000_000);
  assert.equal(ct.advance_amount, 1_200_000);
  assert.deepEqual(ct.actions, ["accept", "pay"]);
});

test("guarantees, the advance, acceptance and the split of a milestone payment", async () => {
  const su = await app.as("su.education"), po = await app.as("proc.education");
  const noGuarantee = await su.post(`/api/contracts/${contractId}/payments`, { kind: "ADVANCE" });
  assert.equal(noGuarantee.body.error, "contract.checks_failed");
  assert.match(noGuarantee.body.details.failed, /ct\.check_performance_guarantee/);
  assert.match(noGuarantee.body.details.failed, /ct\.check_advance_guarantee/);
  assert.equal((await po.post(`/api/contracts/${contractId}/guarantees`, { kind: "PERFORMANCE", issuer: "Commercial Bank of Syria", number: "PG-2027-114", amount: 1_000_000, expiry: day(500) })).status, 200);
  assert.equal((await su.post(`/api/contracts/${contractId}/payments`, { kind: "ADVANCE" })).body.details.failed.includes("ct.check_performance_guarantee"), true, "1.0 M does not cover 10% of 12 M");
  assert.equal((await po.post(`/api/contracts/${contractId}/guarantees`, { kind: "PERFORMANCE", issuer: "Commercial Bank of Syria", number: "PG-2027-115", amount: 1_400_000, expiry: day(500) })).status, 200);
  assert.equal((await po.post(`/api/contracts/${contractId}/guarantees`, { kind: "ADVANCE", issuer: "Commercial Bank of Syria", number: "AG-2027-031", amount: 1_200_000, expiry: day(200) })).status, 200);
  assert.equal((await po.post(`/api/contracts/${contractId}/guarantees`, { kind: "ADVANCE", issuer: "Bank", number: "X1", amount: 10, expiry: day(-1) })).body.error, "contract.guarantee_expiry");
  const adv = await su.post(`/api/contracts/${contractId}/payments`, { kind: "ADVANCE" });
  assert.equal(adv.status, 200, JSON.stringify(adv.body));
  assert.equal(adv.body.net, 1_200_000);
  await pay(adv.body.documentId);
  assert.equal((await su.post(`/api/contracts/${contractId}/payments`, { kind: "ADVANCE" })).body.details.failed, "ct.check_advance_terms");

  const ct = (await su.get(`/api/contracts/${contractId}`)).body;
  const [m1] = ct.milestones;
  assert.match((await su.post(`/api/contracts/${contractId}/payments`, { kind: "MILESTONE", milestoneId: m1.id })).body.details.failed, /ct\.check_accepted/);
  assert.equal((await po.post(`/api/contracts/${contractId}/milestones/${m1.id}/accept`, { note: "Inspected" })).status, 403);
  assert.equal((await su.post(`/api/contracts/${contractId}/milestones/${m1.id}/accept`, { note: "" })).body.error, "contract.acceptance_note_required");
  assert.equal((await su.post(`/api/contracts/${contractId}/milestones/${m1.id}/accept`, { note: "Site inspection 12 March: roof and structure complete" })).status, 200);
  const p1 = await su.post(`/api/contracts/${contractId}/payments`, { kind: "MILESTONE", milestoneId: m1.id });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  assert.deepEqual([p1.body.gross, p1.body.retention, p1.body.advanceRecovery, p1.body.net], [4_000_000, 200_000, 400_000, 3_400_000]);
  assert.match((await su.post(`/api/contracts/${contractId}/payments`, { kind: "MILESTONE", milestoneId: m1.id })).body.details.failed, /ct\.check_not_invoiced/);
  await pay(p1.body.documentId);
  const after = (await su.get(`/api/contracts/${contractId}`)).body;
  assert.equal(after.milestones[0].signatureValid, true);
  assert.equal(after.milestones[0].payment.paid, true);
  assert.equal(after.advance_outstanding, 800_000);
  assert.equal(after.retention_held, 200_000);
  const ag = after.guarantees.find((g: any) => g.kind === "ADVANCE");
  assert.equal((await po.post(`/api/contracts/${contractId}/guarantees/${ag.id}/release`)).body.error, "contract.guarantee_still_needed");
});

test("variations: cumulative limit, signed approval, commitment and schedule move together", async () => {
  const po = await app.as("proc.education"), min = await app.as("min.education");
  const over = await po.post(`/api/contracts/${contractId}/variations`, { amountChange: 2_000_000, newMilestoneDescription: "Extra block", newMilestoneDue: day(150), reason: "Additional classroom block requested" });
  assert.equal(over.body.error, "contract.variation_over_limit");
  assert.equal(over.body.details.limit, 1_800_000);
  const v1 = await po.post(`/api/contracts/${contractId}/variations`, { amountChange: 1_500_000, newMilestoneDescription: "Additional sanitation block", newMilestoneDue: day(190), newEndDate: day(210), reason: "Sanitation block added after the health inspection" });
  assert.equal(v1.status, 200, JSON.stringify(v1.body));
  assert.equal((await po.post(`/api/contracts/${contractId}/variations`, { newEndDate: day(220), reason: "Another change at the same time" })).body.error, "contract.variation_pending");
  const ct0 = (await min.get(`/api/contracts/${contractId}`)).body;
  assert.equal((await min.post(`/api/contracts/${contractId}/variations/${ct0.variations[0].id}/decision`, { decision: "reject", reason: "" })).body.error, "contract.reason_required");
  const ok = await min.post(`/api/contracts/${contractId}/variations/${ct0.variations[0].id}/decision`, { decision: "approve", reason: "Health inspection report 4/2027" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.newAmount, 13_500_000);
  const ct = (await min.get(`/api/contracts/${contractId}`)).body;
  assert.equal(ct.current_amount, 13_500_000);
  assert.equal(ct.end_date, day(210));
  assert.equal(ct.milestones.length, 4);
  assert.equal(ct.variations[0].signatureValid, true);
  assert.equal(ct.commitment_amount, 13_500_000);
  assert.equal(ct.variation_used_pct, 12.5);
  // a reduction on a pending milestone
  const m3 = ct.milestones[2];
  const v2 = await po.post(`/api/contracts/${contractId}/variations`, { amountChange: -500_000, milestoneId: m3.id, reason: "Yard paving removed from the scope" });
  assert.equal(v2.status, 200, JSON.stringify(v2.body));
  const v2id = (await min.get(`/api/contracts/${contractId}`)).body.variations[1].id;
  assert.equal((await min.post(`/api/contracts/${contractId}/variations/${v2id}/decision`, { decision: "approve" })).status, 200);
  const ct2 = (await min.get(`/api/contracts/${contractId}`)).body;
  assert.equal(ct2.current_amount, 13_000_000);
  assert.equal(ct2.milestones[2].amount, 2_500_000);
  assert.equal(ct2.commitment_amount, 13_000_000);
  const audit = (await (await app.as("auditor.cofc")).get(`/api/audit?entity=contract&entityId=${contractId}`)).body;
  assert.ok((audit.rows ?? audit).some((a: any) => a.action === "contract.variation_approve"));
});

test("completion, retention against a warranty, closure with the supplier's rating", async () => {
  const su = await app.as("su.education"), po = await app.as("proc.education");
  let ct = (await su.get(`/api/contracts/${contractId}`)).body;
  for (const m of ct.milestones.slice(1)) {
    assert.equal((await su.post(`/api/contracts/${contractId}/milestones/${m.id}/accept`, { note: `Inspected and accepted: ${m.description}` })).status, 200);
    const p = await su.post(`/api/contracts/${contractId}/payments`, { kind: "MILESTONE", milestoneId: m.id });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    await pay(p.body.documentId);
  }
  ct = (await su.get(`/api/contracts/${contractId}`)).body;
  assert.equal(ct.status, "COMPLETED");
  assert.equal(ct.advance_recovered, 1_200_000, "the last milestone recovers what is left of the advance");
  assert.equal(ct.retention_held, 650_000);
  assert.equal((await po.post(`/api/contracts/${contractId}/close`, { quality: 4, time: 3, compliance: 5 })).body.error, "contract.retention_held");
  assert.match((await su.post(`/api/contracts/${contractId}/payments`, { kind: "RETENTION" })).body.details.failed, /ct\.check_defects/);
  assert.equal((await po.post(`/api/contracts/${contractId}/guarantees`, { kind: "WARRANTY", issuer: "Commercial Bank of Syria", number: "WG-2027-007", amount: 650_000, expiry: day(400) })).status, 200);
  const ret = await su.post(`/api/contracts/${contractId}/payments`, { kind: "RETENTION" });
  assert.equal(ret.status, 200, JSON.stringify(ret.body));
  assert.equal(ret.body.net, 650_000);
  await pay(ret.body.documentId);
  assert.equal((await po.post(`/api/contracts/${contractId}/close`, { quality: 6, time: 3, compliance: 5 })).body.error, "contract.invalid_rating");
  const close = await po.post(`/api/contracts/${contractId}/close`, { quality: 4, time: 3, compliance: 5, note: "Good work, two weeks late on the sanitation block" });
  assert.equal(close.status, 200, JSON.stringify(close.body));
  assert.equal(close.body.commitmentStatus, "CLOSED");
  assert.equal(close.body.released, 0);
  ct = (await su.get(`/api/contracts/${contractId}`)).body;
  assert.equal(ct.status, "CLOSED");
  assert.equal(ct.paid, 13_000_000);
  assert.ok(ct.guarantees.every((g: any) => g.status === "RELEASED"));
  const sup = (await po.get("/api/suppliers")).body.find((s: any) => s.id === works.supplierId);
  assert.equal(sup.rating, 4);
});

test("alerts once a day, signed termination with the guarantee called, public award list", async () => {
  const k = await awarded("0410-05-2211", "School furniture for Aleppo district 5", [2_000_000, 2_100_000, 2_200_000]);
  const po = await app.as("proc.education"), min = await app.as("min.education");
  const r = await po.post("/api/contracts", { commitmentId: k.id, kind: "GOODS", signedOn: day(-40), startDate: day(-30), endDate: day(60), performancePct: 5,
    milestones: [{ description: "Delivery of desks", dueDate: day(-5), amount: 1_200_000 }, { description: "Delivery of chairs", dueDate: day(40), amount: 800_000 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await po.post(`/api/contracts/${r.body.id}/guarantees`, { kind: "PERFORMANCE", issuer: "Bank of Aleppo", number: "PG-55", amount: 100_000, expiry: day(10) })).status, 200);
  const alerts = (await po.get("/api/contracts/alerts")).body.filter((a: any) => a.contract_id === r.body.id).map((a: any) => a.kind).sort();
  assert.deepEqual(alerts, ["GUARANTEE_EXPIRING", "MILESTONE_OVERDUE"]);
  const { runContractAlerts } = await import("../src/modules/contracts/contracts.service.js");
  assert.ok((await runContractAlerts()).sent >= 2);
  assert.equal((await runContractAlerts()).sent, 0, "not repeated the same day");
  const notes = (await po.get("/api/notifications")).body;
  assert.ok(notes.some((n: any) => n.key === "contract.alert_guarantee_expiring" && n.params.ref === r.body.ref));
  assert.ok((await (await app.as("su.education")).get("/api/notifications")).body.some((n: any) => n.key === "contract.alert_milestone_overdue"));

  const before = (await (await app.as("su.education")).get("/api/budget-lines")).body;
  assert.equal((await po.post(`/api/contracts/${r.body.id}/terminate`, { reason: "Supplier failed to deliver" })).status, 403);
  assert.equal((await min.post(`/api/contracts/${r.body.id}/terminate`, { reason: "short" })).body.error, "contract.reason_required");
  const t = await min.post(`/api/contracts/${r.body.id}/terminate`, { reason: "Desks not delivered 5 days after the due date despite notice", callPerformance: true });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.commitmentStatus, "CANCELLED");
  assert.equal(t.body.released, 2_000_000);
  assert.deepEqual(t.body.cancelledMilestones, [1, 2]);
  const ct = (await min.get(`/api/contracts/${r.body.id}`)).body;
  assert.equal(ct.status, "TERMINATED");
  assert.equal(ct.terminationSignatureValid, true);
  assert.equal(ct.guarantees[0].status, "CALLED");
  assert.deepEqual(ct.alerts, []);
  const after = (await (await app.as("su.education")).get("/api/budget-lines")).body;
  const avail = (rows: any) => (rows.rows ?? rows).find((l: any) => l.id === "0410-05-2211").available;
  assert.equal(avail(after) - avail(before), 2_000_000, "the commitment's amount returns to the line");

  const pub = await (await fetch(`${app.base}/api/public/contracts`)).json();
  assert.ok(pub.some((c: any) => c.ref === r.body.ref && c.status === "TERMINATED" && c.bids === 3));
  assert.ok(pub.some((c: any) => c.current_amount === 13_000_000 && c.original_amount === 12_000_000));
  assert.ok(!JSON.stringify(pub).includes("iban"), "no bank details on the public list");
});
