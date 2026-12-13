/**
 * GRP 3 – Procurement: supplier register; the method follows the estimate
 * (PROCUREMENT_METHOD rule); bids are recorded up to the closing date; choosing a bid
 * other than the lowest compliant one needs a justification; the ministry's award
 * (signed) raises the commitment, which the Financial Controller visas.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const LINE = "0203-01-3121"; // medical equipment, 7,200,000 released of 18,000,000
const today = () => new Date().toISOString().slice(0, 10);
const avail = async () => (await (await app.as("su.health")).get("/api/budget-lines")).body.find((l: any) => l.id === LINE).available;
const sup = async (name: string) => (await (await app.as("proc.health")).get("/api/suppliers")).body.find((s: any) => s.name === name);
const proc = async (id: number, as = "proc.health") => (await (await app.as(as)).get(`/api/procurements/${id}`)).body;

test("procurement officers keep the supplier register: unique tax number and IBAN", async () => {
  const po = await app.as("proc.health");
  const s = await sup("Barada Medical Equipment");
  assert.equal((await po.post("/api/suppliers", { name: "Copy Co", taxId: "TX-0100877", iban: "SY21 0010 0000 0012 3456 7890 99" })).body.error, "document.invalid_iban");
  const dup = await po.post("/api/suppliers", { name: "Copy Co", taxId: "TX-0100877", iban: s.iban });
  assert.deepEqual([dup.status, dup.body.error, dup.body.details.ref], [409, "supplier.duplicate_tax_id", s.ref]);
  assert.equal((await (await app.as("su.health")).post("/api/suppliers", { name: "Self Registered", taxId: "TX-9", iban: s.iban })).status, 403);
  const all = (await po.get("/api/suppliers")).body;
  assert.equal(all.length, 4);
});

let pid: number;
test("the method follows the estimate; funds are checked at the request", async () => {
  const su = await app.as("su.health");
  assert.equal((await su.post("/api/procurements", { budgetLineId: LINE, title: "CT scanner", estimate: 8_000_000 })).body.error, "procurement.insufficient_funds");
  const r = await su.post("/api/procurements", { budgetLineId: LINE, title: "Patient monitors for the ICU", estimate: 6_500_000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.method, r.body.minBids], ["RFQ", 3]);
  assert.match(r.body.ref, /^PP-\d{4}-\d{4}$/);
  pid = r.body.id;
  assert.equal(await avail(), 7_200_000, "a request does not reserve yet");
  const ed = await (await app.as("su.education")).post("/api/procurements", { budgetLineId: "0410-05-3112", title: "Rehabilitation of 4 schools", estimate: 20_000_000 });
  assert.equal(ed.body.method, "OPEN_TENDER");
  const early = await (await app.as("proc.education")).post(`/api/procurements/${ed.body.id}/open`, { closingDate: today() });
  assert.deepEqual([early.body.error, early.body.details.days], ["procurement.closing_too_soon", 21]);
  assert.equal((await (await app.as("proc.education")).post(`/api/procurements/${pid}/open`, { closingDate: today() })).status, 403, "another ministry's officer");
});

test("bids are recorded from active suppliers; too few bids cannot be awarded", async () => {
  const po = await app.as("proc.health");
  assert.equal((await po.post(`/api/procurements/${pid}/open`, { closingDate: today() })).body.status, "OPEN");
  const a = await sup(app.supplier.name), b = await sup("Barada Medical Equipment"), c = await sup("Orontes Healthcare Trading");
  assert.equal((await po.post(`/api/procurements/${pid}/bids`, { supplierId: a.id, amount: 6_100_000, compliant: true })).status, 200);
  assert.equal((await po.post(`/api/procurements/${pid}/bids`, { supplierId: b.id, amount: 5_900_000, compliant: false })).body.error, "procurement.note_required");
  assert.equal((await po.post(`/api/procurements/${pid}/bids`, { supplierId: b.id, amount: 5_900_000, compliant: false, note: "Offered monitors lack the required ECG module" })).status, 200);
  assert.equal((await po.post(`/api/procurements/${pid}/bids`, { supplierId: a.id, amount: 6_000_000, compliant: true })).body.error, "procurement.duplicate_bid");
  const few = await po.post(`/api/procurements/${pid}/propose`, { bidId: 1 });
  assert.deepEqual([few.body.error, few.body.details], ["procurement.too_few_bids", { min: 3, received: 2 }]);
  assert.equal((await po.post(`/api/procurements/${pid}/bids`, { supplierId: c.id, amount: 6_300_000, compliant: true })).status, 200);
  const p = await proc(pid);
  assert.deepEqual(p.bids.map((x: any) => `${x.amount}:${x.compliant}:${x.lowest}`), ["5900000:false:false", "6100000:true:true", "6300000:true:false"]);
});

test("a bid other than the lowest compliant one needs a justification; the ministry may send it back", async () => {
  const po = await app.as("proc.health");
  const p = await proc(pid);
  const [nonCompliant, lowest, other] = p.bids;
  assert.equal((await po.post(`/api/procurements/${pid}/propose`, { bidId: nonCompliant.id })).body.error, "procurement.bid_not_compliant");
  const j = await po.post(`/api/procurements/${pid}/propose`, { bidId: other.id });
  assert.deepEqual([j.body.error, j.body.details.lowest], ["procurement.justification_required", lowest.amount]);
  assert.equal((await po.post(`/api/procurements/${pid}/propose`, { bidId: other.id, justification: "Three-year warranty and local service centre" })).body.status, "AWARD_PROPOSED");
  const min = await app.as("min.health");
  assert.deepEqual((await proc(pid, "min.health")).actions, ["approve", "reject"]);
  assert.equal((await min.post(`/api/procurements/${pid}/award`, { decision: "reject", reason: "Warranty is not an evaluation criterion" })).body.status, "OPEN");
  assert.equal((await po.post(`/api/procurements/${pid}/propose`, { bidId: lowest.id })).body.status, "AWARD_PROPOSED");
});

test("the award (signed) raises the commitment; a refused visa reopens the procurement", async () => {
  const min = await app.as("min.health");
  const aw = await min.post(`/api/procurements/${pid}/award`, { decision: "approve" });
  assert.equal(aw.status, 200, JSON.stringify(aw.body));
  assert.deepEqual([aw.body.status, aw.body.commitment.status, aw.body.commitment.amount], ["AWARDED", "PENDING_VISA", 6_100_000]);
  assert.equal(await avail(), 1_100_000, "the award reserves the line");
  const p = await proc(pid, "auditor.cofc");
  assert.deepEqual([p.status, p.signed, p.signatureValid, p.commitments.length], ["AWARDED", true, true, 1]);
  const fc = await app.as("fc.health");
  assert.equal((await fc.post(`/api/commitments/${aw.body.commitment.id}/visa`, { decision: "refuse", reason: "Technical specification not attached" })).body.status, "REFUSED");
  assert.equal(await avail(), 7_200_000, "the refusal frees the funds");
  assert.equal((await proc(pid)).status, "OPEN");

  const lowest = (await proc(pid)).bids.find((x: any) => x.lowest);
  await (await app.as("proc.health")).post(`/api/procurements/${pid}/propose`, { bidId: lowest.id });
  const again = await min.post(`/api/procurements/${pid}/award`, { decision: "approve" });
  assert.equal((await fc.post(`/api/commitments/${again.body.commitment.id}/visa`, { decision: "grant" })).body.status, "ACTIVE");
  const k = (await (await app.as("su.health")).get(`/api/commitments/${again.body.commitment.id}`)).body;
  assert.deepEqual([k.status, k.supplier_name, k.procurement_ref, k.remaining, k.actions], ["ACTIVE", app.supplier.name, p.ref, 6_100_000, ["close", "draw"]]);
});

test("a suspended supplier cannot bid or be paid against new requests until reinstated", async () => {
  const po = await app.as("proc.health");
  const a = await sup(app.supplier.name);
  assert.equal((await po.post(`/api/suppliers/${a.id}/status`, { status: "SUSPENDED", reason: "Tax clearance expired" })).body.status, "SUSPENDED");
  const su = await app.as("su.health");
  const k = (await su.get("/api/commitments?status=open")).body[0];
  assert.deepEqual(k.actions, ["close"]);
  assert.equal((await su.post("/api/documents", { commitmentId: k.id, description: "Delivery of monitors", amount: 6_100_000 })).body.error, "commitment.supplier_suspended");
  const r = await su.post("/api/procurements", { budgetLineId: "0203-01-2221", title: "Insulin for three months", estimate: 900_000 });
  assert.equal(r.body.method, "DIRECT");
  await po.post(`/api/procurements/${r.body.id}/open`, { closingDate: today() });
  assert.equal((await po.post(`/api/procurements/${r.body.id}/bids`, { supplierId: a.id, amount: 880_000, compliant: true })).body.error, "commitment.supplier_suspended");
  await po.post(`/api/suppliers/${a.id}/status`, { status: "ACTIVE", reason: "Tax clearance renewed" });
  assert.equal((await su.post("/api/documents", { commitmentId: k.id, description: "Delivery of monitors", amount: 6_100_000 })).status, 200);
});
