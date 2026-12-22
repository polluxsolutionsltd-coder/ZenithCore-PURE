/**
 * FP 2 – stage 4: requisitions (purchase, travel, general expense), commitments awaiting funds and
 * their later commitment or deletion, purchase orders with their own numbers, advances and several
 * payments, deleting a commitment after confirmation (refused once a claim exists), and freezes.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
const q = async (sql: string, v: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, v)).rows;
const token = async (user: string) => (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;

let poId: number, purchaseCommitment: number;
test("FP 2.1.1/2.1.5/2.1.6: a purchase requisition commits funds and becomes a numbered purchase order; the vendor record follows; the advance goes to payables", async () => {
  const su = await app.as("su.health");
  const before = (await su.get("/api/budget-lines")).body.find((l: any) => l.id === "0203-01-2221").available;
  const r = await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 1, description: "Dressings for the emergency ward",
    items: [{ description: "Sterile dressings (box of 50)", quantity: 20, unitPrice: 12_500 }, { description: "Surgical tape", quantity: 50, unitPrice: 2_000 }], advancePercent: 10, deliverTo: "Al-Mouwasat Hospital stores", deliverBy: "2027-02-15" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "FUNDS_COMMITTED");
  assert.match(r.body.ref, /^RQ-\d{4}-\d{6}$/);
  assert.match(r.body.purchaseOrder.ref, /^LPO-\d{4}-\d{6}$/);
  poId = r.body.purchaseOrder.id; purchaseCommitment = r.body.commitment.id;
  const after = (await su.get("/api/budget-lines")).body.find((l: any) => l.id === "0203-01-2221").available;
  assert.equal(before - after, 350_000, "available funds reduced by the commitment");
  const sup = (await q("SELECT po_count, po_total::float8 AS t, last_po_ref FROM suppliers WHERE id = 1"))[0];
  assert.deepEqual([sup.po_count, sup.t, sup.last_po_ref], [1, 350_000, r.body.purchaseOrder.ref]);
  const list = (await su.get("/api/requisitions")).body.find((x: any) => x.id === r.body.id);
  assert.ok(list.advance_ref, "the 10% advance is a payment request on the commitment");
  const adv = (await q("SELECT amount::float8 AS a, status, commitment_id FROM documents WHERE ref = $1", [list.advance_ref]))[0];
  assert.deepEqual([adv.a, adv.status, adv.commitment_id], [35_000, "DRAFT", purchaseCommitment]);
  // a second payment against the same purchase order
  const part = await su.post("/api/documents", { commitmentId: purchaseCommitment, amount: 150_000, description: "First delivery – dressings" });
  assert.equal(part.status, 200, JSON.stringify(part.body));
  const pdf = await fetch(`${app.base}/api/print/lpo/${poId}?lang=ar`, { headers: { authorization: `Bearer ${await token("su.health")}` } });
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 8).toString(), "%PDF-1.4");
  // above the direct-purchase band a requisition must go through procurement
  const big = await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 1, description: "Large order", items: [{ description: "Infusion pumps", quantity: 1, unitPrice: 2_000_000 }] });
  assert.equal(big.body.error, "commitment.procurement_required");
});

test("FP 2.1.1: a travel requisition pays the traveller, registered as a payee from the payroll file", async () => {
  const su = await app.as("su.health");
  const r = await su.post("/api/requisitions", { kind: "TRAVEL", budgetLineId: "0203-01-2231", employeeNo: "EMP-00003", description: "Training on imaging maintenance in Aleppo",
    travel: { destination: "Aleppo", from: "2027-01-10", to: "2027-01-12", purpose: "Maintenance training", perDiem: 40_000, transport: 60_000 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const k = (await q("SELECT k.amount::float8 AS a, s.employee_no, s.iban FROM commitments k JOIN suppliers s ON s.id = k.supplier_id WHERE k.id = $1", [r.body.commitment.id]))[0];
  assert.deepEqual([k.a, k.employee_no, k.iban], [180_000, "EMP-00003", "SY050010000000700000000003"], "3 days × 40,000 + 60,000 transport");
  assert.equal((await su.post("/api/requisitions", { kind: "TRAVEL", budgetLineId: "0203-01-2231", employeeNo: "EMP-00005", description: "Visit to the Homs clinic",
    travel: { destination: "Homs", from: "2027-01-10", to: "2027-01-10", purpose: "Supervision", perDiem: 40_000 } })).body.error, "requisition.traveller_no_iban");
});

let waiting: number;
test("FP 2.1.4/2.2/2.3.1: a general expense requisition without funds waits; committed later on confirmation; another is deleted", async () => {
  const su = await app.as("su.health");
  const p = await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2224", supplierId: 1, description: "Vaccine cold boxes", items: [{ description: "Cold box", quantity: 10, unitPrice: 30_000 }] });
  assert.equal(p.body.error, "commitment.insufficient_funds", "a purchase without funds is refused");
  const g = await su.post("/api/requisitions", { kind: "GENERAL", budgetLineId: "0203-01-2224", supplierId: 3, description: "Cold-chain electricity, January", amount: 300_000 });
  assert.deepEqual([g.status, g.body.status], [200, "AWAITING_FUNDS"]);
  waiting = g.body.id;
  const g2 = await su.post("/api/requisitions", { kind: "GENERAL", budgetLineId: "0203-01-2224", supplierId: 3, description: "Cold-chain electricity, February", amount: 300_000 });
  let list = (await su.get("/api/requisitions?status=AWAITING_FUNDS")).body;
  assert.equal(list.find((x: any) => x.id === waiting).fundsNow, false);
  assert.equal((await su.post("/api/requisitions/commit", { ids: [waiting] })).body.results[0].error, "commitment.insufficient_funds");
  // funds arrive: a supplementary budget
  const sb = await (await app.as("budget.mof")).post("/api/budget-revisions", { kind: "SUPPLEMENTARY", legalRef: "Decree 3 (supplementary)", reason: "Cold chain running costs", lines: [{ lineId: "0203-01-2224", delta: 100_000 }] });
  await (await app.as("budget.head")).post(`/api/budget-revisions/${sb.body.id}/decision`, { decision: "approve" });
  list = (await su.get("/api/requisitions?status=AWAITING_FUNDS")).body;
  assert.equal(list.find((x: any) => x.id === waiting).fundsNow, true);
  const c = await su.post("/api/requisitions/commit", { ids: [waiting] });
  assert.equal(c.body.committed, 1);
  assert.equal((await q("SELECT status FROM requisitions WHERE id = $1", [waiting]))[0].status, "FUNDS_COMMITTED");
  assert.equal((await su.post(`/api/requisitions/${waiting}/delete`, { reason: "No longer needed at all" })).body.error, "requisition.not_awaiting");
  assert.equal((await su.post(`/api/requisitions/${g2.body.id}/delete`, { reason: "x" })).body.error, "release.reason_required");
  assert.equal((await su.post(`/api/requisitions/${g2.body.id}/delete`, { reason: "February paid from the generator budget" })).body.status, "DELETED");
});

test("FP 2.4: a commitment is deleted only after the user saw it, only with funds committed and no claim", async () => {
  const su = await app.as("su.health");
  const ok = (await q("SELECT commitment_id FROM requisitions WHERE id = $1", [waiting]))[0].commitment_id;
  const chk = (await su.get(`/api/commitments/${ok}/deletion`)).body;
  assert.deepEqual([chk.deletable, chk.status, chk.commitment.amount], [true, "FUNDS_COMMITTED", 300_000]);
  assert.equal((await su.post(`/api/commitments/${ok}/delete`, { reason: "Electricity paid by the hospital" })).body.error, "commitment.confirm_required");
  assert.equal((await su.post(`/api/commitments/${ok}/delete`, { confirm: true, reason: "Electricity paid by the hospital" })).body.status, "CANCELLED");
  assert.equal((await su.get(`/api/commitments/${ok}/deletion`)).body.reason, "commitment.not_funds_committed");
  assert.equal((await su.get("/api/commitments/999999/deletion")).body.error, "commitment.not_found");
  // a claim registered on the purchase order's commitment stops the deletion
  const draft = (await q("SELECT id FROM documents WHERE commitment_id = $1 AND status = 'DRAFT' ORDER BY id DESC LIMIT 1", [purchaseCommitment]))[0].id;
  assert.equal((await su.post(`/api/documents/${draft}/submit`, {})).status, 200);
  const refused = await su.post(`/api/commitments/${purchaseCommitment}/delete`, { confirm: true, reason: "Supplier cannot deliver" });
  assert.deepEqual([refused.status, refused.body.error], [409, "commitment.claim_registered"]);
});

test("FP 2.5.1: commitments frozen on a classification for one unit, then lifted", async () => {
  const min = await app.as("min.health"), su = await app.as("su.health");
  assert.equal((await min.post("/api/commitment-freezes", { reason: "Spending review of goods and services" })).body.error, "freeze.scope_required");
  const f = await min.post("/api/commitment-freezes", { economic: "22", spendingUnitId: "SU-0203-01", reason: "Spending review of goods and services" });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  const blocked = await su.post("/api/requisitions", { kind: "GENERAL", budgetLineId: "0203-01-2231", supplierId: 4, description: "Generator servicing", amount: 50_000 });
  assert.deepEqual([blocked.status, blocked.body.error], [409, "commitment.frozen"]);
  assert.equal((await su.post("/api/commitments", { budgetLineId: "0203-01-2231", supplierId: 4, description: "Generator servicing", amount: 50_000 })).body.error, "commitment.frozen");
  const iban = (await q("SELECT iban FROM suppliers WHERE id = 4"))[0].iban;
  assert.equal((await su.post("/api/documents", { budgetLineId: "0203-01-2231", supplierName: "Qasioun", supplierIban: iban, description: "Generator servicing", amount: 50_000 })).body.error, "commitment.frozen");
  // another classification is not frozen
  assert.equal((await su.post("/api/requisitions", { kind: "GENERAL", budgetLineId: "0203-01-3121", supplierId: 2, description: "Spare parts for the ventilator", amount: 50_000 })).status, 200);
  assert.equal((await (await app.as("min.education")).post(`/api/commitment-freezes/${f.body.id}/lift`, { reason: "Not ours to lift at all" })).status, 403);
  assert.equal((await min.post(`/api/commitment-freezes/${f.body.id}/lift`, { reason: "Spending review completed" })).body.lifted, true);
  assert.equal((await su.post("/api/requisitions", { kind: "GENERAL", budgetLineId: "0203-01-2231", supplierId: 4, description: "Generator servicing", amount: 50_000 })).status, 200);
});
