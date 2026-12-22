/**
 * FP 4 – stage 5: the Item Master, invoices lodged through the supplier portal and registered against
 * their order (advance recovered, commitment increased when needed), authorisation reversal, payment
 * order cancellation, cheques and the Cheque Usage report, cash disbursement advices, payment freezes,
 * sub-warrant control of payments, contract funding types, cancellation and re-registration, vendor
 * enquiry and history, payment analysis, and the year end.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
const q = async (sql: string, v: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, v)).rows;
const token = async (user: string) => (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
const pdf = async (user: string, path: string) => {
  const r = await fetch(`${app.base}${path}`, { headers: { authorization: `Bearer ${await token(user)}` } });
  return { status: r.status, head: Buffer.from(await r.arrayBuffer()).subarray(0, 8).toString() };
};
const YEAR = new Date().getFullYear();

/** Submits a draft request and takes it to Treasury HQ (not authorised yet). */
async function toHq(id: number, amount: number) {
  const sub = await (await app.as("su.health")).post(`/api/documents/${id}/submit`);
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  await (await app.as("min.health")).post(`/api/documents/${id}/actions/approve`);
  if (amount >= 500_000) await (await app.as("fc.health")).post(`/api/documents/${id}/actions/grant_visa`);
  const r = await (await app.as("rto.damascus")).post(`/api/documents/${id}/actions/approve`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
const authorise = async (id: number) => (await app.as("treasury.hq")).post(`/api/documents/${id}/actions/authorise`);

test("FP 4.1.1: the Item Master on UNSPSC, prices kept with their history, costing and price variance", async () => {
  const mof = await app.as("budget.mof"), su = await app.as("su.health");
  assert.equal((await su.post("/api/items", { code: "42132205", nameEn: "x", nameAr: "س", nameFr: "x", unit: "box", indicativePrice: 1 })).status, 403);
  assert.equal((await mof.post("/api/items", { code: "42000000", nameEn: "Medical", nameAr: "طبي", nameFr: "Médical", unit: "each", indicativePrice: 1 })).body.error, "item.invalid_code", "a segment is not an item");
  const n = await mof.post("/api/items", { code: "42132205", nameEn: "Surgical gloves (box of 50)", nameAr: "قفازات جراحية (علبة 50)", nameFr: "Gants chirurgicaux (boîte de 50)", unit: "box", economic: "2221", indicativePrice: 55_000 });
  assert.deepEqual([n.status, n.body.created], [200, true]);
  assert.equal((await mof.post("/api/items", { code: "42132205", nameEn: "Surgical gloves (box of 50)", nameAr: "قفازات جراحية (علبة 50)", nameFr: "Gants chirurgicaux (boîte de 50)", unit: "box", economic: "2221", indicativePrice: 60_000 })).body.error, "item.reason_required");
  await mof.post("/api/items", { code: "42132205", nameEn: "Surgical gloves (box of 50)", nameAr: "قفازات جراحية (علبة 50)", nameFr: "Gants chirurgicaux (boîte de 50)", unit: "box", economic: "2221", indicativePrice: 60_000, reason: "Market survey December" });
  assert.deepEqual((await mof.get("/api/items/42132205/history")).body.map((h: any) => h.price), [60_000, 55_000]);
  const item = (await su.get("/api/items?search=gloves")).body.find((i: any) => i.code === "42132205");
  assert.deepEqual([item.segment, item.family, item.class], ["42000000", "42130000", "42132200"]);
  const cost = await (await app.as("min.health")).post("/api/items/costing", { items: [{ itemCode: "42132203", quantity: 100 }, { itemCode: "14111507", quantity: 40 }] });
  assert.equal(cost.body.total, 100 * 30_000 + 40 * 65_000);
  // a budget request line costed from the Item Master: its amount must be the items' total
  const next = YEAR + 1;
  await mof.post("/api/budget-calls", { year: next, title: `Budget call ${next}`, deadline: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10), ceilings: [{ ministryId: "MIN-0203", amount: 30_000_000 }] });
  const sub = (await (await app.as("min.health")).get("/api/budget-calls")).body[0].ministries[0].submission_id;
  const line = { spendingUnitId: "SU-0203-01", economic: "2221", functional: "0731", programme: "P07", nameEn: "Medicines and medical supplies", nameAr: "أدوية ومستلزمات طبية", nameFr: "Médicaments", justification: "Gloves for the three hospitals", costing: [{ itemCode: "42132203", quantity: 100 }] };
  const bad = await (await app.as("min.health")).post(`/api/budget-submissions/${sub}/lines`, { lines: [{ ...line, amount: 2_000_000 }] });
  assert.ok(bad.body.details.errors.some((e: any) => e.code === "budgetprep.costing_total"));
  assert.equal((await (await app.as("min.health")).post(`/api/budget-submissions/${sub}/lines`, { lines: [{ ...line, amount: 3_000_000 }] })).status, 200);
  assert.deepEqual((await (await app.as("min.health")).get(`/api/budget-submissions/${sub}`)).body.lines[0].costing.map((x: any) => [x.itemCode, x.amount]), [["42132203", 3_000_000]]);
  // purchases that name the item are compared with its indicative price
  assert.equal((await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 2, description: "Gloves for the emergency ward",
    items: [{ itemCode: "99999999", description: "x", quantity: 1, unitPrice: 1 }] })).body.error, "item.unknown");
  await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 2, description: "Gloves for the emergency ward",
    items: [{ itemCode: "42132203", description: "Examination gloves (box of 100)", quantity: 5, unitPrice: 33_000 }] });
  const v = (await su.get("/api/items/variance")).body.find((x: any) => x.code === "42132203");
  assert.deepEqual([v.average_price, v.variance, v.variance_pct], [33_000, 3_000, 10]);
});

let lpo: string, k: number, inv1: any, inv2: any;
test("FP 4.2.1: the supplier lodges on the portal; the unit registers against the LPO; the advance is recovered; an increase is approved first", async () => {
  const su = await app.as("su.health"), portal = await app.as("sup.alsham");
  const r = await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 1, description: "Gloves and water for the clinics", advancePercent: 20,
    items: [{ description: "Examination gloves", quantity: 10, unitPrice: 30_000 }, { description: "Bottled water", quantity: 50, unitPrice: 3_000 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.commitment.status, "ACTIVE", "below the visa threshold");
  lpo = r.body.purchaseOrder.ref; k = r.body.commitment.id;
  const adv = (await q("SELECT advance_document_id AS d FROM purchase_orders WHERE ref = $1", [lpo]))[0].d;
  await toHq(adv, 90_000);
  assert.equal((await authorise(adv)).body.status, "AUTHORISED");
  // the portal shows the supplier's own orders only
  const orders = (await portal.get("/api/portal/orders")).body;
  assert.ok(orders.orders.some((o: any) => o.ref === lpo));
  assert.ok(orders.orders.every((o: any) => o.unit_en), "with the ordering unit");
  assert.equal((await portal.post("/api/portal/claims", { orderRef: lpo, invoiceNo: "ASM-5001", invoiceDate: `${YEAR}-01-02`, dueDate: `${YEAR}-02-01`, lines: [{ description: "Examination gloves", quantity: 12, unitPrice: 30_000 }] })).body.error,
    "invoice.quantity_exceeds_order");
  assert.equal((await portal.post("/api/portal/claims", { orderRef: lpo, invoiceNo: "ASM-5001", invoiceDate: `${YEAR}-01-02`, dueDate: `${YEAR}-02-01`, lines: [{ description: "Syringes", quantity: 1, unitPrice: 1 }] })).body.error,
    "invoice.item_not_ordered");
  const lodged = await portal.post("/api/portal/claims", { orderRef: lpo, invoiceNo: "ASM-5001", invoiceDate: `${YEAR}-01-02`, dueDate: `${YEAR}-02-01`, lines: [{ description: "Examination gloves", quantity: 6, unitPrice: 30_000 }] });
  assert.deepEqual([lodged.status, lodged.body.status], [200, "LODGED"], JSON.stringify(lodged.body));
  assert.equal((await (await app.as("su.education")).post("/api/invoices", { claimId: lodged.body.id })).status, 404, "another unit cannot register it");
  inv1 = await su.post("/api/invoices", { claimId: lodged.body.id });
  assert.equal(inv1.status, 200, JSON.stringify(inv1.body));
  assert.deepEqual([inv1.body.status, inv1.body.amount, inv1.body.advanceOffset, inv1.body.net], ["REGISTERED", 180_000, 36_000, 144_000], "20% advance recovered in proportion");
  assert.ok((await q("SELECT claim_registered_at FROM commitments WHERE id = $1", [k]))[0].claim_registered_at, "commitment: claim registered");
  const d1 = (await q("SELECT status, amount::float8 AS a, invoice_id FROM documents WHERE id = $1", [inv1.body.document.id]))[0];
  assert.deepEqual([d1.status, d1.a, d1.invoice_id], ["DRAFT", 144_000, inv1.body.id]);
  // the second invoice is dearer than ordered: the commitment is increased first, under the sub-warrant, by someone else
  const second = { orderRef: lpo, invoiceNo: "ASM-5002", invoiceDate: `${YEAR}-01-05`, dueDate: `${YEAR}-02-05`, paymentMethod: "CHEQUE",
    lines: [{ description: "Examination gloves", quantity: 4, unitPrice: 30_000 }, { description: "Bottled water", quantity: 50, unitPrice: 3_800 }] };
  const over = await su.post("/api/invoices", second);
  assert.deepEqual([over.body.error, over.body.details.excess], ["invoice.exceeds_commitment", 40_000]);
  const inc = await su.post("/api/commitment-increases", { commitmentId: k, amount: 40_000, invoiceNo: "ASM-5002", reason: "Water price rose since the order" });
  assert.equal(inc.status, 200, JSON.stringify(inc.body));
  assert.equal((await (await app.as("min.health")).post(`/api/commitment-increases/${inc.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  assert.equal((await q("SELECT amount::float8 AS a FROM commitments WHERE id = $1", [k]))[0].a, 490_000);
  inv2 = await su.post("/api/invoices", second);
  assert.equal(inv2.status, 200, JSON.stringify(inv2.body));
  assert.deepEqual([inv2.body.amount, inv2.body.advanceOffset, inv2.body.net], [310_000, 54_000, 256_000], "the last invoice recovers what is left of the advance");
  assert.equal((await su.post("/api/invoices", second)).body.error, "invoice.duplicate");
  // the supplier sees its invoices and nothing else
  const mine = (await portal.get("/api/invoices")).body;
  assert.ok(mine.length >= 2 && mine.every((i: any) => i.supplier_ref === "SUP-000001"));
  assert.equal((await portal.get("/api/documents")).status, 403);
});

let po1: any;
test("FP 4.2.3 / 4.5.19: an authorisation is reversed before payment; a payment order is cancelled and the claim paid again under a new number", async () => {
  const hq = await app.as("treasury.hq");
  const doc = inv1.body.document.id;
  await toHq(doc, 144_000);
  const a = await authorise(doc);
  assert.equal(a.body.status, "AUTHORISED");
  po1 = a.body.paymentOrder;
  assert.equal((await hq.post(`/api/documents/${doc}/reverse-authorisation`, { reason: "short" })).body.error, "payment.reason_required");
  const rev = await hq.post(`/api/documents/${doc}/reverse-authorisation`, { reason: "Supplier asked to correct the invoice date" });
  assert.deepEqual([rev.status, rev.body.status], [200, "AWAITING_HQ"], JSON.stringify(rev.body));
  assert.deepEqual((await q("SELECT status, cancel_code FROM payment_orders WHERE id = $1", [po1.id]))[0], { status: "CANCELLED", cancel_code: "AUTH_REVERSED" });
  const again = await authorise(doc);
  assert.equal(again.body.status, "AUTHORISED", JSON.stringify(again.body));
  assert.notEqual(again.body.paymentOrder.ref, po1.ref);
  // the bank reports the vendor's account frozen: the order is cancelled and the claim goes back
  assert.equal((await hq.post(`/api/payment-orders/${again.body.paymentOrder.id}/cancel`, { code: "OOPS", reason: "Account frozen by the bank" })).body.error, "payment.invalid_cancel_code");
  const c = await hq.post(`/api/payment-orders/${again.body.paymentOrder.id}/cancel`, { code: "ACCOUNT_FROZEN", reason: "Bank reports the vendor account frozen" });
  assert.deepEqual([c.body.status, c.body.documentStatus], ["CANCELLED", "AWAITING_HQ"]);
  assert.equal((await pdf("su.health", `/api/print/po-cancellation/${again.body.paymentOrder.id}?lang=ar`)).status, 403, "the unit is told by notification; the advice is printed by the Treasury");
  assert.equal((await pdf("treasury.hq", `/api/print/po-cancellation/${again.body.paymentOrder.id}?lang=en`)).head, "%PDF-1.4");
  assert.ok((await q("SELECT 1 FROM notifications WHERE key = 'po.cancelled'")).length >= 2, "unit and ministry advised");
  const third = await authorise(doc);
  assert.equal(third.body.status, "AUTHORISED");
  const refs = new Set([po1.ref, again.body.paymentOrder.ref, third.body.paymentOrder.ref]);
  assert.equal(refs.size, 3, "a cancelled number is never reused");
});

test("FP 4.5.9/4.5.10: cheques printed in sequence, usage report, manual cheques, clearing; once printed the authorisation is locked", async () => {
  const hq = await app.as("treasury.hq");
  const doc = inv2.body.document.id;
  await toHq(doc, 256_000);
  const a = await authorise(doc);
  assert.equal(a.body.paymentOrder.method, "CHEQUE");
  const waiting = (await hq.get("/api/payables/awaiting?method=CHEQUE")).body;
  assert.ok(waiting.some((w: any) => w.id === a.body.paymentOrder.id));
  assert.equal((await hq.post(`/api/payment-orders/${a.body.paymentOrder.id}/send`)).body.error, "payment.not_eft");
  const printed = await hq.post("/api/cheques/print", { paymentOrderIds: [a.body.paymentOrder.id], bankAccount: "SY-CBS-TSA-0001", printer: "TRE-HQ cheque printer 1" });
  assert.equal(printed.status, 200, JSON.stringify(printed.body));
  assert.equal(printed.body.cheques[0].chequeNo, 700001);
  assert.equal((await q("SELECT status FROM payment_orders WHERE id = $1", [a.body.paymentOrder.id]))[0].status, "SETTLED");
  assert.equal((await hq.post(`/api/documents/${doc}/reverse-authorisation`, { reason: "Too late: the cheque is printed" })).body.error, "document.in_payables");
  assert.equal((await pdf("treasury.hq", `/api/print/cheques/${printed.body.batchId}?lang=ar`)).head, "%PDF-1.4");
  assert.equal((await pdf("treasury.hq", `/api/print/cheque-usage/${printed.body.batchId}?lang=en`)).head, "%PDF-1.4");
  // cancelled before it cleared: the cheque is void and the posting reversed
  const c = await hq.post(`/api/payment-orders/${a.body.paymentOrder.id}/cancel`, { code: "MISTAKE", reason: "Cheque drawn on the wrong account" });
  assert.equal(c.body.voidedCheque, 700001);
  assert.equal(c.body.reversed, true);
  assert.equal((await q("SELECT status FROM cheques WHERE cheque_no = 700001"))[0].status, "VOID");
  const re = await authorise(doc);
  const manualBad = await hq.post(`/api/payment-orders/${re.body.paymentOrder.id}/manual-cheque`, { chequeNo: 700005 });
  assert.equal(manualBad.body.error, "cheque.number_in_printed_range");
  assert.equal((await hq.post(`/api/payment-orders/${re.body.paymentOrder.id}/manual-cheque`, { chequeNo: 650001 })).status, 200);
  const dup = await authorised2(296_000);
  assert.equal((await hq.post(`/api/payment-orders/${dup}/manual-cheque`, { chequeNo: 650001 })).body.error, "cheque.number_used");
  const cl = await (await app.as("gl.mof")).post("/api/cheques/clear", { bankAccount: "SY-CBS-TSA-0001", chequeNos: [650001, 123], clearedOn: new Date().toISOString().slice(0, 10) });
  assert.deepEqual([cl.body.cleared, cl.body.notFound], [[650001], [123]]);
  assert.equal((await hq.post(`/api/payment-orders/${re.body.paymentOrder.id}/cancel`, { code: "MISTAKE", reason: "Too late, the cheque cleared" })).body.error, "payment.cheque_cleared");
  assert.ok((await hq.get("/api/cheques?status=VOID")).body.some((x: any) => x.cheque_no === 700001));
});

/** A new cheque claim (direct request, not on an invoice) taken to authorisation; returns the payment order id. */
async function authorised2(amount: number, method = "CHEQUE", supplier = 4) {
  const s = (await q("SELECT name, iban FROM suppliers WHERE id = $1", [supplier]))[0];
  const d = await (await app.as("su.health")).post("/api/documents", { budgetLineId: "0203-01-2231", supplierName: s.name, supplierIban: s.iban, description: "Servicing of the sterilisers", amount, paymentMethod: method });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  await toHq(d.body.id, amount);
  const a = await authorise(d.body.id);
  assert.equal(a.body.status, "AUTHORISED", JSON.stringify(a.body));
  return a.body.paymentOrder.id as number;
}

test("FP 4.5.15: cash released to a named employee at a bank branch, electronically or by courier", async () => {
  const rto = await app.as("rto.damascus"), hq = await app.as("treasury.hq");
  const po = await authorised2(220_000, "CASH");
  const base = { paymentOrderId: po, releaseDate: new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10), collectorName: "Khaled Al-Ali", collectorIdNo: "01020304050", employeeNo: "EMP-00003", purpose: "Travel allowances, vaccination campaign" };
  const a = await rto.post("/api/cash-advices", { ...base, branchCode: "CBOS-DEZ-03" });
  assert.deepEqual([a.status, a.body.channel], [200, "COURIER"], JSON.stringify(a.body));
  assert.equal((await rto.post("/api/cash-advices", { ...base, branchCode: "CBS-DAM-01" })).body.error, "cash.advice_exists");
  const s = await hq.post(`/api/cash-advices/${a.body.id}/send`);
  assert.deepEqual([s.body.status, s.body.channel], ["PRINTED", "COURIER"]);
  assert.equal((await q("SELECT status FROM payment_orders WHERE id = $1", [po]))[0].status, "SETTLED");
  assert.equal((await pdf("treasury.hq", `/api/print/cash-advice/${a.body.id}?lang=ar`)).head, "%PDF-1.4");
  const po2 = await authorised2(150_000, "CASH");
  const b = await hq.post("/api/cash-advices", { ...base, paymentOrderId: po2, branchCode: "CBS-DAM-01" });
  assert.equal((await hq.post(`/api/cash-advices/${b.body.id}/send`)).body.error, "document.segregation_of_duties", "prepared and sent by different people");
});

test("FP 4.5.16: payments frozen with the password again; only a super user unfreezes", async () => {
  const hq = await app.as("treasury.hq");
  assert.equal((await hq.post("/api/payment-freezes", { supplierId: 4, reason: "Investigation by the inspectorate" })).body.error, "payment.password_required");
  assert.equal((await hq.post("/api/payment-freezes", { reason: "Nothing to freeze on" , password: "pw" })).body.error, "pfreeze.criteria_required");
  const f = await hq.post("/api/payment-freezes", { supplierId: 4, reason: "Investigation by the inspectorate", password: "pw" });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  const s = (await q("SELECT name, iban FROM suppliers WHERE id = 4"))[0];
  const d = await (await app.as("su.health")).post("/api/documents", { budgetLineId: "0203-01-2231", supplierName: s.name, supplierIban: s.iban, description: "Generator servicing", amount: 90_000 });
  await toHq(d.body.id, 90_000);
  assert.equal((await authorise(d.body.id)).body.error, "payment.frozen");
  assert.equal((await hq.post(`/api/payment-freezes/${f.body.id}/lift`, { reason: "Investigation closed with no finding", password: "pw" })).status, 403);
  assert.equal((await (await app.as("super.support")).post(`/api/payment-freezes/${f.body.id}/lift`, { reason: "Investigation closed with no finding", password: "wrong" })).body.error, "payment.password_required");
  assert.equal((await (await app.as("super.support")).post(`/api/payment-freezes/${f.body.id}/lift`, { reason: "Investigation closed with no finding", password: "pw" })).status, 200);
  assert.equal((await authorise(d.body.id)).body.status, "AUTHORISED");
  // by amount: claims at or above the limit
  const g = await hq.post("/api/payment-freezes", { minAmount: 5_000_000, reason: "Large payments reviewed this week", password: "pw" });
  assert.equal(g.status, 200);
  await (await app.as("super.support")).post(`/api/payment-freezes/${g.body.id}/lift`, { reason: "Review of large payments done", password: "pw" });
});

test("FP 4.4.1: a payment order only within the sub-warrant; balances by line and agency", async () => {
  const su = await app.as("su.health");
  await q("UPDATE budget_lines SET released = 100000, warranted = 100000 WHERE id = '0203-01-2221'");
  try {
    // a commitment for a yearly contract reserves against the year's allocation, beyond what is released
    const k2 = await su.post("/api/commitments", { budgetLineId: "0203-01-2221", supplierId: 3, description: "Yearly cleaning contract", amount: 400_000, fundingBasis: "ALLOTMENT" });
    assert.equal(k2.status, 200, JSON.stringify(k2.body));
    assert.equal((await su.post("/api/commitments", { budgetLineId: "0203-01-2221", supplierId: 3, description: "Released basis", amount: 400_000 })).body.error, "commitment.insufficient_funds");
    const d = await su.post("/api/documents", { commitmentId: k2.body.id, amount: 150_000, description: "Cleaning – January" });
    await su.post(`/api/documents/${d.body.id}/submit`);
    await (await app.as("min.health")).post(`/api/documents/${d.body.id}/actions/approve`);
    const r = await (await app.as("rto.damascus")).post(`/api/documents/${d.body.id}/actions/approve`);
    assert.equal(r.body.error, "document.checks_failed");
    const sw = r.body.details.checks.find((x: any) => x.key === "check.sub_warrant");
    assert.equal(sw.ok, false);
    assert.equal(sw.params.limit, 100_000);
    await q("UPDATE budget_lines SET released = 6000000, warranted = 6000000 WHERE id = '0203-01-2221'");
    assert.equal((await (await app.as("rto.damascus")).post(`/api/documents/${d.body.id}/actions/approve`)).status, 200);
    const bal = (await (await app.as("treasury.hq")).get("/api/payables/sub-warrants")).body;
    assert.ok(bal.some((b: any) => b.line === "0203-01-3121" && b.limit === 7_200_000));
    const tier3 = (await q("SELECT COUNT(*)::int AS n FROM sub_warrants WHERE tier = 3 AND status = 'APPROVED'"))[0].n;
    if (tier3) assert.ok(bal.some((b: any) => b.agency), "agencies' sub-sub-warrants listed");
  } finally {
    await q("UPDATE budget_lines SET released = NULL, warranted = NULL WHERE id = '0203-01-2221'");
  }
});

test("FP 4.3.7/4.3.10/4.3.11: contract funding types; cancellation returns the unpaid reservation; re-registration in the new year", async () => {
  const su = await app.as("su.health"), proc = await app.as("proc.health"), min = await app.as("min.health");
  const end = `${YEAR}-12-20`, next = `${YEAR + 1}-06-30`;
  const k1 = (await su.post("/api/commitments", { budgetLineId: "0203-01-2231", supplierId: 2, description: "Servicing of the imaging equipment", amount: 450_000 })).body;
  const base = { commitmentId: k1.id, kind: "SERVICES", signedOn: `${YEAR}-01-02`, startDate: `${YEAR}-01-03`, endDate: end, milestones: [{ description: "Quarterly servicing", dueDate: `${YEAR}-06-30`, amount: 450_000 }] };
  assert.equal((await proc.post("/api/contracts", { ...base, fundingType: "CURRENT", endDate: next, milestones: [{ description: "Quarterly servicing", dueDate: next, amount: 450_000 }] })).body.error, "contract.needs_long_term");
  const ct = await proc.post("/api/contracts", { ...base, fundingType: "CURRENT" });
  assert.equal(ct.status, 200, JSON.stringify(ct.body));
  // long term: this year's commitment plus later years; milestones cover the total value
  const k2 = (await su.post("/api/commitments", { budgetLineId: "0203-01-2231", supplierId: 3, description: "Maintenance of the sterilisation unit", amount: 300_000 })).body;
  const lt = { commitmentId: k2.id, kind: "SERVICES", signedOn: `${YEAR}-01-02`, startDate: `${YEAR}-01-03`, endDate: next, fundingType: "LONG_TERM",
    milestones: [{ description: "Year 1", dueDate: `${YEAR}-12-01`, amount: 300_000 }, { description: "Year 2", dueDate: next, amount: 500_000 }] };
  assert.equal((await proc.post("/api/contracts", { ...lt, laterYears: [{ year: YEAR, amount: 500_000 }] })).body.error, "contract.invalid_later_years");
  assert.equal((await proc.post("/api/contracts", { ...lt })).body.error, "contract.milestones_total", "without later years the commitment must cover the whole value");
  const ltc = await proc.post("/api/contracts", { ...lt, laterYears: [{ year: YEAR + 1, amount: 500_000 }] });
  assert.equal(ltc.status, 200, JSON.stringify(ltc.body));
  const view = (await proc.get(`/api/contracts/${ltc.body.id}`)).body;
  assert.deepEqual([view.funding_type, view.total_value, view.years.map((y: any) => y.amount)], ["LONG_TERM", 800_000, [300_000, 500_000]]);
  // cancellation: by the ministry, signed; unpaid reservation returned
  assert.ok((await min.get(`/api/contracts/${ct.body.id}`)).body.actions.includes("cancel"));
  const c = await min.post(`/api/contracts/${ct.body.id}/cancel`, { reason: "Equipment replaced under the donor project" });
  assert.deepEqual([c.body.status, c.body.paid, c.body.returnedTo, c.body.released], ["CANCELLED", 0, "SUB_WARRANT", 450_000]);
  assert.equal((await q("SELECT status FROM commitments WHERE id = $1", [k1.id]))[0].status, "CANCELLED");
  // last year's contract, not complete: re-registered on this year's budget
  const old = (await q("SELECT id FROM contracts WHERE ref = $1", [`CT-${YEAR - 1}-900001`]))[0].id;
  assert.ok((await proc.get(`/api/contracts/${old}`)).body.actions.includes("reregister"));
  assert.equal((await proc.post(`/api/contracts/${old}/reregister`, { totalValue: 2_000_000, currentYearAmount: 1_000_000, budgetLineId: "0203-01-2231" })).body.error, "contract.total_mismatch");
  assert.equal((await proc.post(`/api/contracts/${old}/reregister`, { totalValue: 3_000_000, currentYearAmount: 2_500_000, budgetLineId: "0203-01-2231" })).body.error, "contract.over_outstanding");
  const rr = await proc.post(`/api/contracts/${old}/reregister`, { totalValue: 3_000_000, currentYearAmount: 1_000_000, budgetLineId: "0203-01-2231" });
  assert.equal(rr.status, 200, JSON.stringify(rr.body));
  assert.deepEqual([rr.body.outstanding, rr.body.thisYear, rr.body.nextYears], [2_000_000, 1_000_000, 1_000_000]);
  const n = (await proc.get(`/api/contracts/${rr.body.id}`)).body;
  assert.deepEqual([n.funding_type, n.total_value, n.paid_before, n.carried_from.ref, n.milestones.length], ["LONG_TERM", 3_000_000, 1_000_000, `CT-${YEAR - 1}-900001`, 1]);
  assert.equal((await q("SELECT status FROM contracts WHERE id = $1", [old]))[0].status, "CARRIED_FORWARD");
  assert.equal((await q("SELECT status FROM commitments WHERE ref = $1", [`CM-${YEAR - 1}-900001`]))[0].status, "CLOSED");
});

test("FP 4.3.6/4.5.12: vendor enquiry with predictive text and wild cards; vendor history; payment analysis", async () => {
  const hq = await app.as("treasury.hq");
  const find = async (qs: string) => { const r = await hq.get(`/api/suppliers/enquiry?q=${encodeURIComponent(qs)}`); assert.equal(r.status, 200, `${qs}: ${JSON.stringify(r.body)}`); return r.body; };
  assert.equal((await find("AL-SH"))[0].id, 1, "short name, predictive");
  assert.ok((await find("ASM-50")).some((s: any) => s.id === 1 && s.matches.some((m: any) => m.field === "invoice_no")));
  assert.ok((await find("*Damascus*")).length >= 3, "address wild card");
  assert.ok((await find("CR-HMS*")).some((s: any) => s.id === 3));
  assert.ok((await find(lpo)).some((s: any) => s.id === 1));
  assert.ok((await find("+963 944")).some((s: any) => s.id === 1), "mobile");
  assert.ok((await find("REGISTERED")).some((s: any) => s.id === 1), "invoice status");
  assert.equal((await hq.get(`/api/suppliers/enquiry?q=ASM&field=iban`)).body.length, 0, "limited to one field");
  const h = (await hq.get("/api/suppliers/1/history")).body;
  assert.ok(h.years.find((y: any) => y.year === YEAR).invoices >= 2);
  assert.equal((await (await app.as("sup.alsham")).get("/api/suppliers/2/history")).status, 403);
  const byMethod = (await hq.get("/api/payables/analysis?by=method")).body;
  assert.ok(byMethod.rows, JSON.stringify(byMethod));
  assert.ok(["CHEQUE", "CASH"].every(m => byMethod.rows.some((r: any) => r.key === m)));
  assert.ok((await hq.get("/api/payables/analysis?by=type")).body.rows.some((r: any) => r.key === "BUDGETARY"));
  const csv = await fetch(`${app.base}/api/payables/analysis?by=region&format=csv`, { headers: { authorization: `Bearer ${await token("treasury.hq")}` } });
  assert.match(await csv.text(), /^key,/);
});

test("FP 4.6.1/4.6.2: year-end reports; completed orders marked; last year's invoices moved off line with a summary; balances carried forward", async () => {
  const hq = await app.as("treasury.hq");
  for (const r of ["by_unit", "by_agency", "by_classification", "by_vendor", "by_contract", "vendor_history", "unit_reconciliation", "bank_reconciliation"]) {
    const x = await hq.get(`/api/year-end/reports/${r}?year=${YEAR}`);
    assert.equal(x.status, 200, r);
  }
  const rec = (await hq.get(`/api/year-end/reports/unit_reconciliation?year=${YEAR}`)).body.rows.find((x: any) => x.unit === "SU-0203-01");
  assert.ok(rec.cancelled >= 3 && rec.lodged > 0 && rec.processed > 0);
  const bank = (await hq.get(`/api/year-end/reports/bank_reconciliation?year=${YEAR}`)).body.rows.find((x: any) => x.account === "SY-CBS-TSA-0001");
  assert.ok(bank && typeof bank.variance === "number");
  assert.equal((await pdf("treasury.hq", `/api/year-end/reports/by_vendor?year=${YEAR}&format=pdf`)).head, "%PDF-1.4", "hard copy");
  assert.equal((await hq.post("/api/year-end/purge", { year: YEAR - 1 })).body.error, "yearend.mark_first");
  const m = await hq.post("/api/year-end/mark", { year: YEAR - 1 });
  assert.equal(m.body.marked, 2);
  const p = await hq.post("/api/year-end/purge", { year: YEAR - 1 });
  assert.deepEqual([p.body.archived, p.body.refs], [1, [`INV-${YEAR - 1}-900001`]]);
  assert.equal((await hq.post("/api/year-end/purge", { year: YEAR })).body.error, "yearend.purge_too_recent");
  assert.equal((await hq.get(`/api/year-end/purge-report?year=${YEAR - 1}`)).body[0].invoice_no, "OHT-2291");
  const v = (await hq.get("/api/suppliers/3/history")).body.years.find((y: any) => y.year === YEAR - 1);
  assert.deepEqual([v.invoices, v.invoiced], [1, 850_000], "vendor history kept from the summary");
  const cf = await hq.post("/api/year-end/carry-forward", { year: YEAR });
  assert.equal(cf.status, 200);
  assert.ok(cf.body.accounts > 0);
  assert.ok((await hq.get(`/api/year-end/opening-balances?year=${YEAR + 1}`)).body.some((b: any) => b.account === "BANK:SY-CBS-TSA-0001"));
  const st = (await hq.get(`/api/year-end/status?year=${YEAR - 1}`)).body;
  assert.deepEqual([st.invoicesArchived, st.runs.map((r: any) => r.kind).sort()], [1, ["MARK", "PURGE"]]);
  assert.equal((await (await app.as("su.health")).post("/api/year-end/mark", { year: YEAR })).status, 403);
});
