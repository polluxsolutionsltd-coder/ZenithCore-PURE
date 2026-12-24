/**
 * Stage 10 – fixed assets (FP 9): the full record, templates and memorandum assets, depreciation methods,
 * asset transactions with approval (disposal of part, retirement and reinstatement, transfers, merges,
 * revaluation, reclassification, depreciation adjustment) and their reversal, and the asset reports.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const month = (back: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };
const balance = async (account: string) => (await (await app.as("gl.mof")).get("/api/ledger/accounts")).body.find((a: any) => a.code === account)?.balance ?? 0;
const balanced = async () => (await (await app.as("gl.mof")).get("/api/ledger/trial-balance")).body.balanced;
const asset = async (id: number, as = "stores.health") => (await (await app.as(as)).get(`/api/assets/${id}`)).body;
const reason = "Recorded after the annual physical verification";

async function txn(id: number, body: any, as = "stores.health") {
  const r = await (await app.as(as)).post(`/api/assets/${id}/transactions`, { reason, ...body });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
async function approve(t: any) {
  const r = await (await app.as("min.health")).post(`/api/assets/transactions/${t.id}/decision`, { decision: "approve" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

let beds: any, amb: any;

test("the record: templates, quantity, model, serial number, insurance; memorandum assets stay out of the books", async () => {
  const st = await app.as("stores.health");
  const tpl = (await st.get("/api/assets/templates")).body;
  assert.ok(tpl.some((x: any) => x.code === "AMBULANCE" && x.method === "RB"));
  const fa0 = await balance("FA:MED_EQUIP");
  const r = await st.post("/api/assets/legacy", { template: "HOSP-BED", location: "Al-Mouwasat Hospital, ward 3", cost: 10_000_000, acquiredOn: "2024-01-15",
    accumulated: 1_000_000, accumulatedTo: month(2), quantity: 10, model: "Electric bed (SAMPLE)", serialNo: "BED-LOT-17", insurer: "Syrian Insurance Company", insuredValue: 9_000_000,
    insuredFrom: "2026-01-01", insuredTo: "2026-12-31" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  beds = await asset(r.body.id);
  assert.equal(beds.qty, 10);
  assert.equal(beds.life_years, 10, "the template's life");
  assert.equal(beds.description, "Hospital bed, electric");
  assert.equal(beds.serial_no, "BED-LOT-17");
  assert.equal(beds.insured_value, 9_000_000);
  assert.equal(beds.template_code, "HOSP-BED");
  assert.equal(await balance("FA:MED_EQUIP"), fa0 + 10_000_000);
  // details changed later (the change trail keeps the values before)
  const up = await st.post(`/api/assets/${beds.id}/details`, { custodian: "Head nurse, ward 3", condition: "FAIR", poRef: "PO-2024-000117", poLine: 2, invoiceRef: "INV-88", invoiceLine: 1, supplierName: "Al-Sham Medical Supplies" });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  beds = await asset(beds.id);
  assert.deepEqual([beds.condition, beds.po_ref, beds.po_line, beds.invoice_line, beds.supplier_name], ["FAIR", "PO-2024-000117", 2, 1, "Al-Sham Medical Supplies"]);
  assert.equal((await st.post(`/api/assets/${beds.id}/details`, { condition: "BROKEN" })).status, 400);
  // a memorandum asset: in the register, not in the ledger or the statements
  const fb = await balance("FA:BUILDINGS");
  const m = await st.post("/api/assets/legacy", { template: "HERITAGE", description: "Ottoman-era clock, Directorate hall", location: "Health Directorate, Damascus", cost: 2_000_000, acquiredOn: "2020-06-01" });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const mm = await asset(m.body.id);
  assert.equal(mm.memorandum, true);
  assert.equal(await balance("FA:BUILDINGS"), fb, "no entry for a memorandum asset");
  // an ambulance from the template: reducing balance at 30 %
  const a = await st.post("/api/assets/legacy", { template: "AMBULANCE", location: "Damascus ambulance station", cost: 12_000_000, acquiredOn: "2025-03-01", accumulated: 0, accumulatedTo: month(2) });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  amb = await asset(a.body.id);
  assert.equal(amb.method, "RB");
  assert.equal(Number(amb.rb_rate), 30);
  assert.equal(await balanced(), true);
});

test("depreciation: reducing balance on the net value; memorandum assets are not depreciated", async () => {
  const gl = await app.as("gl.mof");
  const r = await gl.post(`/api/depreciation/${month(1)}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const a = await asset(amb.id);
  assert.equal(a.accumulated, 300_000, "12,000,000 × 30 % ÷ 12");
  const b = await asset(beds.id);
  assert.equal(b.accumulated, 1_000_000 + 83_333.33, "straight line 10,000,000 / 120");
  assert.ok(!(await asset((await (await app.as("stores.health")).get("/api/assets")).body.find((x: any) => x.memorandum).id)).depreciation.length);
  assert.equal(await balanced(), true);
});

test("disposal of part of an asset, approved and signed, and its reversal", async () => {
  const fa0 = await balance("FA:MED_EQUIP");
  const before = await asset(beds.id);
  assert.equal((await (await app.as("stores.health")).post(`/api/assets/${beds.id}/transactions`, { kind: "PARTIAL_DISPOSAL", reason, quantity: 10 })).body.error, "asset.invalid_quantity");
  const t = await txn(beds.id, { kind: "PARTIAL_DISPOSAL", quantity: 4, proceeds: 300_000, expenses: 20_000, disposedTo: "Damascus Charity Hospital" });
  // one request at a time; nothing changes before the decision
  assert.equal((await (await app.as("stores.health")).post(`/api/assets/${beds.id}/transactions`, { kind: "RETIRE", reason })).body.error, "asset.request_open");
  assert.equal((await asset(beds.id)).gross, before.gross);
  assert.equal((await (await app.as("min.education")).post(`/api/assets/transactions/${t.id}/decision`, { decision: "approve" })).status, 404, "another ministry does not decide");
  const d = await approve(t);
  assert.equal(d.gross, 4_000_000);
  const after = await asset(beds.id);
  assert.equal(after.qty, 6);
  assert.equal(after.gross, 6_000_000);
  assert.equal(after.accumulated, Math.round(before.accumulated * 0.6 * 100) / 100);
  assert.equal(await balance("FA:MED_EQUIP"), fa0 - 4_000_000);
  assert.equal(await balanced(), true);
  const hist = after.transactions.find((x: any) => x.ref === t.ref);
  assert.ok(hist.signed);
  // reversal
  const rv = await txn(beds.id, { kind: "REVERSAL", transactionId: t.id });
  await approve(rv);
  const back = await asset(beds.id);
  assert.equal(back.qty, 10);
  assert.equal(back.gross, before.gross);
  assert.equal(back.accumulated, before.accumulated);
  assert.equal(await balance("FA:MED_EQUIP"), fa0);
  assert.equal((await (await app.as("stores.health")).post(`/api/assets/${beds.id}/transactions`, { kind: "REVERSAL", reason, transactionId: t.id })).body.error, "asset.not_reversible");
});

test("retirement and reinstatement, whole or part; retired assets are not depreciated", async () => {
  const t = await txn(beds.id, { kind: "RETIRE", quantity: 3 });
  const r = await approve(t);
  const part = (await asset(beds.id)).parts.find((p: any) => p.tag === r.part);
  assert.equal(part.status, "RETIRED");
  const p = await asset(part.id);
  assert.equal(p.qty, 3);
  assert.equal((await asset(beds.id)).qty, 7);
  assert.equal(Math.round((p.gross + (await asset(beds.id)).gross) * 100) / 100, 10_000_000);
  const back = await txn(part.id, { kind: "REINSTATE" });
  await approve(back);
  assert.equal((await asset(part.id)).status, "ACTIVE");
  assert.equal(await balanced(), true);
});

test("transfers to another ministry, whole and part, and their reversal", async () => {
  // a part of the beds goes to the Ministry of Education
  const t = await txn(beds.id, { kind: "TRANSFER", toMinistry: "MIN-0410", quantity: 2 });
  const r = await approve(t);
  const moved = (await (await app.as("stores.health")).get(`/api/assets/${beds.id}`)).body.parts.find((p: any) => p.tag === r.transferred);
  const m = await asset(moved.id, "admin");
  assert.equal(m.ministry_id, "MIN-0410");
  assert.equal(m.transferred_from, "MIN-0203");
  assert.ok(m.transfer_date);
  assert.equal((await asset(beds.id)).qty, 5);
  // reversal by the ministry that made it: the part goes back into the beds
  const rv = await txn(beds.id, { kind: "REVERSAL", transactionId: t.id });
  await approve(rv);
  assert.equal((await asset(beds.id)).qty, 7);
  assert.equal((await asset(moved.id, "admin")).status, "MERGED");
  // a whole transfer and its reversal
  const amb2 = await txn(amb.id, { kind: "TRANSFER", toMinistry: "MIN-0410" });
  await approve(amb2);
  assert.equal((await asset(amb.id, "admin")).ministry_id, "MIN-0410");
  assert.equal((await (await app.as("stores.health")).get(`/api/assets/${amb.id}`)).status, 200, "the sending ministry still sees it through the transfer");
  const back = await txn(amb.id, { kind: "REVERSAL", transactionId: amb2.id });
  await approve(back);
  const a = await asset(amb.id);
  assert.equal(a.ministry_id, "MIN-0203");
  assert.equal(a.transferred_from, null);
  assert.equal(await balanced(), true);
});

test("merging two assets, revaluation, reclassification and depreciation adjustment", async () => {
  const st = await app.as("stores.health");
  const extra = (await st.post("/api/assets/legacy", { template: "HOSP-BED", location: "Al-Mouwasat Hospital, ward 3", cost: 2_000_000, acquiredOn: "2024-01-15", accumulated: 200_000, accumulatedTo: month(1), quantity: 2 })).body;
  const b0 = await asset(beds.id);
  const m = await txn(beds.id, { kind: "MERGE", otherAssetId: extra.id });
  await approve(m);
  const b1 = await asset(beds.id);
  assert.equal(b1.qty, b0.qty + 2);
  assert.equal(b1.gross, Math.round((b0.gross + 2_000_000) * 100) / 100);
  assert.equal((await asset(extra.id)).status, "MERGED");
  // revaluation (the accountant asks; the ministry approves): accumulated depreciation eliminated
  assert.equal((await (await app.as("gl.mof")).post(`/api/assets/${beds.id}/transactions`, { kind: "TRANSFER", reason, toMinistry: "MIN-0410" })).status, 403);
  const rv = await txn(beds.id, { kind: "REVALUE", value: 7_500_000, valuationDate: new Date().toISOString().slice(0, 10), valuer: "Ministry valuation committee" }, "gl.mof");
  const r = await approve(rv);
  assert.equal(r.surplus, Math.round((7_500_000 - b1.nbv) * 100) / 100);
  const b2 = await asset(beds.id);
  assert.deepEqual([b2.gross, b2.accumulated, b2.nbv], [7_500_000, 0, 7_500_000]);
  assert.ok(b2.last_valuation_date);
  assert.equal(b2.monthly, Math.round(7_500_000 / b2.remaining_months * 100) / 100, "the rest of the life from the new value");
  const rep = (await st.get(`/api/assets/reports/revaluation`)).body;
  assert.equal(rep.rows[0].new_value, 7_500_000);
  assert.equal(rep.rows[0].valuer, "Ministry valuation committee");
  // depreciation adjustment
  const adj = await txn(beds.id, { kind: "ADJUST_DEP", amount: 50_000 }, "gl.mof");
  await approve(adj);
  assert.equal((await asset(beds.id)).accumulated, 50_000);
  assert.equal((await (await app.as("gl.mof")).post(`/api/assets/${beds.id}/transactions`, { kind: "ADJUST_DEP", reason, amount: -60_000 })).body.error, "asset.invalid_adjustment");
  // reclassification moves the values between the class accounts
  const fi = await balance("FA:IT_EQUIP");
  const rc = await txn(beds.id, { kind: "RECLASSIFY", class: "IT_EQUIP" }, "gl.mof");
  await approve(rc);
  assert.equal(await balance("FA:IT_EQUIP"), fi + 7_500_000);
  assert.equal((await asset(beds.id)).class, "IT_EQUIP");
  assert.equal(await balanced(), true);
});

test("whole disposal with expenses and to whom, and its reversal", async () => {
  const st = await app.as("stores.health");
  const x = (await st.get("/api/assets")).body.find((a: any) => a.description === "Anaesthesia workstation");
  assert.equal((await st.post(`/api/assets/${x.id}/dispose`, { reason: "Beyond economic repair after inspection", proceeds: 150_000, expenses: 25_000, disposedTo: "Public auction" })).body.status, "DISPOSAL_REQUESTED");
  await (await app.as("min.health")).post(`/api/assets/${x.id}/disposal-decision`, { decision: "approve" });
  const d = await asset(x.id);
  assert.deepEqual([d.status, d.disposal_expenses, d.disposed_to], ["DISPOSED", 25_000, "Public auction"]);
  const t = d.transactions.find((h: any) => h.kind === "DISPOSAL");
  const rv = await txn(x.id, { kind: "REVERSAL", transactionId: t.id });
  await approve(rv);
  const back = await asset(x.id);
  assert.equal(back.status, "ACTIVE");
  assert.equal(back.nbv, d.gross - d.accumulated);
  assert.equal(await balanced(), true);
});

test("asset reports: listings by every dimension, the map by governorate, movements and insurance", async () => {
  const st = await app.as("stores.health");
  for (const r of ["codes", "register", "by_org", "by_custodian", "by_class", "by_location", "by_age", "by_vendor", "by_value", "by_condition", "revaluation", "movements", "insurance"]) {
    const x = await st.get(`/api/assets/reports/${r}`);
    assert.equal(x.status, 200, `${r}: ${JSON.stringify(x.body)}`);
  }
  const loc = (await st.get("/api/assets/reports/by_location")).body;
  assert.ok(loc.map.some((g: any) => g.key === "DAM" && g.count > 0));
  const mv = (await st.get("/api/assets/reports/movements")).body;
  for (const k of ["ACQUISITION", "PARTIAL_DISPOSAL", "TRANSFER", "REVERSAL", "MERGE", "REVALUE", "RETIRE"]) assert.ok(mv.rows.some((r: any) => r.movement === k), k);
  const ins = (await st.get("/api/assets/reports/insurance")).body;
  assert.ok(ins.groups.find((g: any) => g.key === "INSURED").count >= 2);
  const reg = (await st.get("/api/assets/reports/register")).body;
  assert.ok(reg.columns.includes("serial_no") && reg.columns.includes("insurer") && reg.columns.includes("po_line"));
  const csv = await fetch(`${app.base}/api/assets/reports/by_condition?format=csv`, { headers: { authorization: `Bearer ${(await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "stores.health", password: "pw" }) })).json()).token}` } });
  assert.match(await csv.text(), /^group,tag/);
  assert.equal((await (await app.as("su.health")).get("/api/assets/reports/by_org")).status, 403);
  assert.equal((await st.get("/api/assets/reports/nope")).status, 400);
  // the statements' asset note leaves memorandum assets out
  const { assetSummary } = await import("../src/modules/assets/assets.service.js");
  const sum = await assetSummary();
  const fa = await balance("FA:BUILDINGS");
  assert.equal(sum.find((r: any) => r.class === "BUILDINGS").cost, fa);
});
