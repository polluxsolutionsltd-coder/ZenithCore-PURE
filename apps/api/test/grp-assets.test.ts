/**
 * GRP 4 – Fixed assets and stores: assets from settled capital payments and the legacy
 * register, monthly straight-line depreciation (signed run) into memorandum ledger
 * accounts, disposal approved by the ministry (signed), and stores with weighted
 * average cost, issues to units, count adjustments and reorder alerts.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs, finaliseStoreDoc } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
let cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

const month = (back: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };
const balance = async (account: string) => (await (await app.as("gl.mof")).get("/api/ledger/accounts")).body.find((a: any) => a.code === account)?.balance ?? 0;
const assets = async (as = "stores.health") => (await (await app.as(as)).get("/api/assets")).body;

test("the legacy register is brought in with its accumulated depreciation, in memorandum accounts", async () => {
  const a = await assets();
  assert.deepEqual(a.map((x: any) => `${x.class}:${x.cost}:${x.nbv}`), ["MED_EQUIP:9600000:6300000", "MED_EQUIP:4800000:3750000", "VEHICLES:7200000:5880000", "BUILDINGS:60000000:51000000"]);
  assert.equal(await balance("FA:MED_EQUIP"), 14_400_000);
  assert.equal(await balance("ACD:MED_EQUIP"), -4_350_000);
  assert.equal((await (await app.as("gl.mof")).get("/api/ledger/trial-balance")).body.balanced, true);
  assert.equal((await (await app.as("su.health")).get("/api/assets")).status, 403);
  const st = await app.as("stores.health");
  assert.equal((await st.post("/api/assets/legacy", { class: "MED_EQUIP", description: "Ultrasound scanner", location: "Ibn Al-Nafis Hospital", cost: 3_000_000, acquiredOn: "2024-01-10", accumulated: 500_000, accumulatedTo: month(0) })).body.error, "asset.invalid_accumulated_to");
  const ok = await st.post("/api/assets/legacy", { class: "MED_EQUIP", description: "Ultrasound scanner", location: "Ibn Al-Nafis Hospital", cost: 3_000_000, acquiredOn: "2024-01-10", accumulated: 500_000, accumulatedTo: month(3) });
  assert.match(ok.body.tag, /^FA-\d{4}-\d{6}$/);
});

test("a settled capital payment is offered for capitalisation, up to what was paid", async () => {
  const su = await app.as("su.health");
  const d = await su.post("/api/documents", { budgetLineId: "0203-01-3121", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Two patient monitors and a defibrillator", amount: 4_800_000 });
  await su.post(`/api/documents/${d.body.id}/submit`);
  await (await app.as("min.health")).post(`/api/documents/${d.body.id}/actions/approve`);
  await (await app.as("fc.health")).post(`/api/documents/${d.body.id}/actions/grant_visa`);
  await (await app.as("rto.damascus")).post(`/api/documents/${d.body.id}/actions/approve`);
  const a = await (await app.as("treasury.hq")).post(`/api/documents/${d.body.id}/actions/authorise`);
  assert.equal((await (await app.as("treasury.hq")).post(`/api/payment-orders/${a.body.paymentOrder.id}/send`)).body.status, "SETTLED");

  const st = await app.as("stores.health");
  const cand = (await st.get("/api/assets/candidates")).body;
  assert.deepEqual(cand.map((x: any) => [x.document_id, x.class, x.remaining]), [[d.body.id, "MED_EQUIP", 4_800_000]]);
  const small = await st.post("/api/assets/capitalise", { documentId: d.body.id, items: [{ description: "Cables", location: "Store", cost: 100_000 }] });
  assert.deepEqual([small.body.error, small.body.details.errors[0].code], ["asset.invalid_items", "asset.below_threshold"]);
  assert.equal((await st.post("/api/assets/capitalise", { documentId: d.body.id, items: [{ description: "Monitors", location: "ICU", cost: 5_000_000 }] })).body.error, "asset.over_paid");
  const ok = await st.post("/api/assets/capitalise", { documentId: d.body.id, items: [
    { description: "Patient monitor ×2", location: "Al-Mouwasat Hospital, ICU", custodian: "Head nurse, ICU", cost: 3_000_000 },
    { description: "Defibrillator", location: "Al-Mouwasat Hospital, emergency", cost: 1_800_000 }] });
  assert.deepEqual([ok.body.assets.length, ok.body.remaining], [2, 0]);
  assert.equal((await st.get("/api/assets/candidates")).body.length, 0);
  const reg = (await assets()).filter((x: any) => x.document_ref);
  assert.deepEqual(reg.map((x: any) => [x.source, x.depreciated_to]), [["PAYMENT", month(0)], ["PAYMENT", month(0)]]);
  assert.equal(await balance("FA:MED_EQUIP"), 14_400_000 + 3_000_000 + 4_800_000);
});

test("the accountant runs depreciation for an ended month (signed); assets behind catch up", async () => {
  const gl = await app.as("gl.mof");
  assert.equal((await gl.post(`/api/depreciation/${month(0)}/run`)).body.error, "ledger.period_not_ended");
  assert.equal((await (await app.as("stores.health")).post(`/api/depreciation/${month(1)}/run`)).status, 403);
  const before = await balance("ACD:MED_EQUIP");
  const r = await gl.post(`/api/depreciation/${month(1)}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // one month each for the seeded register (100,000 + 50,000 + 120,000 + 125,000) and
  // two months for the ultrasound (3,000,000 / 96 = 31,250 a month); this month's purchases wait
  assert.deepEqual([r.body.assets, r.body.total], [5, 395_000 + 62_500]);
  assert.equal(await balance("ACD:MED_EQUIP"), before - 150_000 - 62_500);
  const runs = (await gl.get("/api/depreciation")).body;
  assert.deepEqual([runs.runs[0].period, runs.runs[0].signatureValid, runs.next], [month(1), true, null]);
  assert.equal((await gl.post(`/api/depreciation/${month(1)}/run`)).body.error, "asset.already_run");
  assert.equal((await gl.get("/api/ledger/trial-balance")).body.balanced, true);
});

test("disposal is requested by stores and approved by the ministry (signed)", async () => {
  const st = await app.as("stores.health");
  const amb = (await assets()).find((x: any) => x.class === "VEHICLES");
  assert.equal((await st.post(`/api/assets/${amb.id}/dispose`, { reason: "short" })).body.error, "asset.reason_required");
  assert.equal((await st.post(`/api/assets/${amb.id}/dispose`, { reason: "Written off after a road accident", proceeds: 400_000 })).body.status, "DISPOSAL_REQUESTED");
  const min = await app.as("min.health");
  assert.deepEqual((await assets("min.health")).find((x: any) => x.id === amb.id).actions, ["approve", "reject"]);
  const r = await min.post(`/api/assets/${amb.id}/disposal-decision`, { decision: "approve" });
  assert.deepEqual([r.body.status, r.body.nbv], ["DISPOSED", 7_200_000 - 1_320_000 - 120_000]);
  assert.deepEqual([await balance("FA:VEHICLES"), await balance("ACD:VEHICLES")], [0, 0]);
  const a = (await assets()).find((x: any) => x.id === amb.id);
  assert.deepEqual([a.status, a.nbv, a.signed], ["DISPOSED", 0, true]);
});

test("stores: weighted average cost, issues to the ministry's units, counts and reorder alerts (through the stage 11 workflow)", async () => {
  const st = await app.as("stores.health");
  const items = (await st.get("/api/stock/items")).body;
  const ins = items.find((i: any) => i.code === "MED-INS-10"), syr = items.find((i: any) => i.code === "MED-SYR-5");
  assert.deepEqual([ins.qty, ins.avg, ins.value], [600, 42_000, 25_200_000]);
  assert.equal((await st.post("/api/stock/issues", { itemId: ins.id, qty: 100, issuedTo: "SU-0410-05" })).body.error, "stock.unit_not_in_ministry");
  assert.equal((await st.post("/api/stock/issues", { itemId: ins.id, qty: 601, issuedTo: "SU-0203-01" })).body.error, "stock.insufficient");
  const i1 = await st.post("/api/stock/issues", { itemId: ins.id, qty: 100, issuedTo: "SU-0203-01", note: "Endocrinology ward" });
  assert.match(i1.body.ref, /^SIV-/);
  assert.equal(i1.body.status, "SUBMITTED");
  await finaliseStoreDoc(app, i1.body.id, "ISSUE");
  const bal = async () => (await st.get("/api/stock/items")).body.find((i: any) => i.id === ins.id);
  assert.deepEqual([(await bal()).qty, (await bal()).value], [500, 21_000_000]);
  // receipts are against an approved purchase order (FP 10.1.2)
  assert.equal((await st.post("/api/stock/receipts", { itemId: ins.id, qty: 200, unitCost: 45_000, note: "Delivery note 8812" })).body.error, "stock.po_required");
  const su = await app.as("su.health");
  const rq = await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 1, description: "Insulin top-up order", items: [{ description: "Insulin 10 ml vial", quantity: 20, unitPrice: 45_000 }] });
  assert.equal(rq.status, 200, JSON.stringify(rq.body));
  const k = (await su.get("/api/commitments")).body.find((x: any) => x.description?.startsWith(rq.body.ref));
  if (k?.status === "PENDING_VISA") await (await app.as("fc.health")).post(`/api/commitments/${k.id}/visa`, { decision: "grant" });
  const r = await st.post("/api/stock/receipts", { itemId: ins.id, qty: 20, unitCost: 45_000, purchaseOrderId: rq.body.purchaseOrder.id, poLine: 1, deliveryNote: "Delivery note 8812" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await finaliseStoreDoc(app, r.body.id, "RECEIPT");
  assert.deepEqual([(await bal()).qty, Math.round((await bal()).avg * 100) / 100], [520, 42_115.38]);
  const adj = await st.post("/api/stock/adjustments", { itemId: ins.id, countedQty: 510, note: "Quarterly count: 10 vials expired" });
  await finaliseStoreDoc(app, adj.body.id, "ADJUSTMENT");
  assert.deepEqual([(await bal()).qty, (await bal()).value], [510, 21_478_846.15]);

  const i2 = await st.post("/api/stock/issues", { itemId: syr.id, qty: 3_100, issuedTo: "SU-0203-01" });
  await finaliseStoreDoc(app, i2.body.id, "ISSUE");
  const n = (await st.get("/api/notifications")).body;
  assert.ok(n.some((x: any) => x.key === "stock.reorder" && x.params.qty === 1900), "below the reorder level of 2,000");
  const moves = (await st.get(`/api/stock/items/${ins.id}/moves`)).body.moves;
  assert.deepEqual(moves.map((m: any) => m.kind), ["RECEIPT", "ISSUE", "RECEIPT", "ADJUST"]);
  assert.equal((await (await app.as("stores.health")).post("/api/stock/items", { code: "MED-INS-10", name: "Duplicate", unit: "vial" })).body.error, "stock.duplicate_code");
  assert.equal((await (await app.as("min.health")).post("/api/stock/receipts", { itemId: ins.id, qty: 1, unitCost: 1 })).status, 403);
});

