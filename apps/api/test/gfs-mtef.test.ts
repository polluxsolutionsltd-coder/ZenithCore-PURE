/**
 * GFS 2014 / COFOG reporting and the three-year budget (MTEF).
 *  - the bridge maps national codes to GFS and COFOG, effective-dated and audited; codes
 *    that cannot be classified are refused in budget submissions;
 *  - the cash statement, economic, functional and matrix reports add up from the ledger;
 *  - a three-year call: fiscal framework (approved, signed; ceilings must fit), ministry
 *    proposals for three years within three ceilings, approval per year, enactment of the
 *    first year with the outer years kept as forward estimates, and the next year's round
 *    starting from them, with the change against the earlier estimate reported.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs, authorised } from "./helpers.js";
import { gfsAncestors, validTarget, cofogFromNational, COFOG_CODES, GFS_ECON } from "../src/modules/gfs/gfs-codes.js";

let app: Awaited<ReturnType<typeof startApp>>;
let cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

const Y = new Date().getFullYear();
const deadline = () => new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
const line = (o: Partial<any> = {}) => ({ spendingUnitId: "SU-0203-01", economic: "2221", functional: "0731", programme: "P07", nameEn: "Medicines", nameAr: "أدوية", nameFr: "Médicaments", amount: 7_000_000, amountY2: 7_500_000, amountY3: 8_000_000, justification: "Population growth and new clinics", ...o });

test("the GFS 2014 and COFOG reference is complete and consistent", () => {
  assert.deepEqual(gfsAncestors("2111"), ["2", "21", "211", "2111"]);
  assert.deepEqual(gfsAncestors("3112"), ["31", "311", "3112"]);
  assert.equal(validTarget("EXPENSE", "22"), true);
  assert.equal(validTarget("EXPENSE", "1151"), false, "an expense code cannot map to revenue");
  assert.equal(validTarget("REVENUE", "1151"), true);
  assert.equal(validTarget("FUNCTION", "07"), false, "functions map to a COFOG group, not a division");
  assert.equal(cofogFromNational("0731"), "07.3");
  assert.equal(cofogFromNational("1012"), "10.1");
  assert.equal(cofogFromNational("1131"), null);
  assert.equal(COFOG_CODES.filter(c => !c.code.includes(".")).length, 10);
  assert.equal(COFOG_CODES.find(c => c.code === "07.3")!.gfs, "7073");
  for (const c of [...GFS_ECON, ...COFOG_CODES]) assert.ok(c.ar && c.en && c.fr && /[؀-ۿ]/.test(c.ar), c.code);
});

test("the bridge lists every national code in use; changes are effective-dated, checked and audited", async () => {
  const mof = await app.as("budget.mof");
  const b = (await mof.get("/api/gfs/bridge")).body;
  assert.equal(b.unmapped, 0);
  const meds = b.rows.find((r: any) => r.scheme === "EXPENSE" && r.code === "2221");
  assert.equal(meds.gfs, "22");
  assert.ok(b.rows.find((r: any) => r.scheme === "FUNCTION" && r.code === "0731").automatic, "COFOG read from the national functional code");
  assert.equal((await mof.post("/api/gfs/map", { scheme: "EXPENSE", nationalCode: "2299", gfsCode: "1422", effectiveFrom: `${Y}-01-01`, note: "Wrong kind" })).body.error, "gfs.invalid_target");
  assert.equal((await (await app.as("min.health")).post("/api/gfs/map", { scheme: "EXPENSE", nationalCode: "2299", gfsCode: "22", effectiveFrom: `${Y}-01-01`, note: "Not allowed" })).status, 403);
  assert.equal((await mof.post("/api/gfs/map", { scheme: "EXPENSE", nationalCode: "2299", gfsCode: "22", effectiveFrom: `${Y + 1}-01-01`, note: "New code for printing services" })).status, 200);
  const audit = (await (await app.as("auditor.cofc")).get("/api/audit?entity=gfs_map")).body;
  assert.ok((audit.rows ?? audit).some((a: any) => a.action === "gfs.map"));
});

test("GFS reports add up from the ledger: cash statement, economic, functional, matrix", async () => {
  const doc = await authorised(app, 1_250_000);  // medicines, 0203-01-2221: GFS 22, COFOG 07.3
  await (await app.as("treasury.hq")).post(`/api/payment-orders/${doc.paymentOrder.id}/send`);
  await (await app.as("cashier.damascus")).post("/api/receipts", { revenueCode: "1401", payerName: "Barada Trading Co.", amount: 300_000, method: "CASH" });
  const gl = await app.as("gl.mof");
  const s = (await gl.get(`/api/gfs/statement?year=${Y}`)).body;
  const row = (code: string) => s.rows.find((r: any) => r.code === code);
  assert.equal(row("22").actual, 1_250_000);
  assert.equal(row("2").actual, row("21").actual + row("22").actual + row("24").actual + row("25").actual + row("26").actual + row("27").actual + row("28").actual);
  assert.ok(row("14").actual > 0, "administrative fees under other revenue");
  assert.equal(row("CIO").actual, row("1").actual - row("2").actual);
  assert.equal(row("CSD").actual, row("CIO").actual - row("31").actual);
  assert.equal(row("2").budget + row("31").budget, (await gl.get(`/api/gfs/functional?year=${Y}`)).body.total.budget, "outlays by function equal expense plus investment");
  const fn = (await gl.get(`/api/gfs/functional?year=${Y}`)).body;
  assert.equal(fn.rows.find((r: any) => r.code === "07.3").actual, 1_250_000);
  assert.equal(fn.rows.find((r: any) => r.code === "07").gfs, "707");
  const m = (await gl.get(`/api/gfs/matrix?year=${Y}`)).body;
  assert.equal(m.rows.find((r: any) => r.code === "07").values[m.columns.findIndex((c: any) => c.code === "22")], 1_250_000);
  const ec = (await gl.get(`/api/gfs/economic?year=${Y}`)).body;
  assert.equal(ec.rows.find((r: any) => r.code === "1422").actual, row("14").actual);
  const csv = await fetch(`${app.base}/api/gfs/statement?year=${Y}&format=csv`, { headers: { authorization: `Bearer ${(await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "gl.mof", password: "pw" }) })).json()).token}` } });
  assert.match(await csv.text(), /^code,gfs,en,ar,fr,budget,actual,rate/);
  assert.equal((await (await app.as("su.health")).get("/api/gfs/statement")).status, 403);
});

let callId = 0, sub = 0;
test("three-year call: framework approved and signed; ceilings must fit; proposals cover three years", async () => {
  const mof = await app.as("budget.mof"), min = await app.as("min.health");
  assert.equal((await mof.post("/api/budget-calls", { year: Y + 1, title: "x", deadline: deadline(), ceilings: [{ ministryId: "MIN-0203", amount: 30_000_000 }], outerCeilings: [] })).status, 200, "an empty outer list is a one-year call");
  // that one-year call is not needed: use the year after for the three-year round
  const c = await mof.post("/api/budget-calls", {
    year: Y + 2, title: `Budget ${Y + 2}–${Y + 4}`, deadline: deadline(),
    ceilings: [{ ministryId: "MIN-0203", amount: 30_000_000 }, { ministryId: "MIN-0410", amount: 32_000_000 }],
    outerCeilings: [{ ministryId: "MIN-0203", y2: 32_000_000, y3: 34_000_000 }, { ministryId: "MIN-0410", y2: 33_000_000, y3: 34_000_000 }],
  });
  assert.equal(c.body.mtef, true);
  callId = c.body.id;
  const years = (exp: number) => [0, 1, 2].map(i => ({ year: Y + 2 + i, revenue: 55_000_000 + i * 2_000_000, expenditure: exp + i * 4_000_000, gdp: 900_000_000 + i * 50_000_000, inflation: 12, exchangeRate: 11_000 }));
  assert.equal((await mof.post(`/api/budget-calls/${callId}/framework`, { years: years(60_000_000).slice(0, 2) })).body.error, "mtef.three_years_required");
  await mof.post(`/api/budget-calls/${callId}/framework`, { years: years(60_000_000), note: "Spending above the ceilings on purpose" });
  assert.equal((await mof.post(`/api/budget-calls/${callId}/framework/approve`, { approvalRef: "CoM 12/2026" })).body.error, "mtef.ceilings_exceed_framework", "ministry ceilings (62 M) above the 60 M framework");
  const f = (await mof.post(`/api/budget-calls/${callId}/framework`, { years: years(64_000_000) })).body;
  assert.deepEqual(f.years.map((y: any) => y.balance), [-9_000_000, -11_000_000, -13_000_000]);
  sub = (await min.get("/api/budget-calls")).body.find((x: any) => x.id === callId).ministries[0].submission_id;
  await min.post(`/api/budget-submissions/${sub}/lines`, { lines: [line(), line({ economic: "3121", nameEn: "Medical equipment", amount: 20_000_000, amountY2: 22_000_000, amountY3: 24_000_000 })] });
  assert.equal((await min.post(`/api/budget-submissions/${sub}/submit`)).body.error, "budgetprep.framework_not_approved");
  const ok = (await mof.post(`/api/budget-calls/${callId}/framework/approve`, { approvalRef: "Council of Ministers decision 12/2026" })).body;
  assert.equal(ok.status, "APPROVED");
  assert.equal(ok.signatureValid, true);
  assert.equal((await mof.post(`/api/budget-calls/${callId}/framework`, { years: years(64_000_000) })).body.error, "mtef.framework_approved");
  // outer years are required, and checked against their own ceilings
  const missing = await min.post(`/api/budget-submissions/${sub}/lines`, { lines: [line({ amountY2: undefined })] });
  assert.ok(missing.body.details.errors.some((e: any) => e.field === "amountY2"));
  const unmapped = await min.post(`/api/budget-submissions/${sub}/lines`, { lines: [line({ economic: "2998" }), line({ economic: "2111", functional: "1131" })] });
  assert.deepEqual(unmapped.body.details.errors.map((e: any) => e.code).sort(), ["budgetprep.unmapped_economic", "budgetprep.unmapped_functional"]);
  await min.post(`/api/budget-submissions/${sub}/lines`, { lines: [line(), line({ economic: "3121", nameEn: "Medical equipment", amount: 20_000_000, amountY2: 26_000_000, amountY3: 24_000_000 })] });
  const over = (await min.post(`/api/budget-submissions/${sub}/submit`)).body;
  assert.deepEqual([over.error, over.details.year, over.details.over], ["budgetprep.over_ceiling_year", Y + 3, 1_500_000]);
  await min.post(`/api/budget-submissions/${sub}/lines`, { lines: [line(), line({ economic: "3121", nameEn: "Medical equipment", amount: 20_000_000, amountY2: 22_000_000, amountY3: 24_000_000 })] });
  assert.equal((await min.post(`/api/budget-submissions/${sub}/submit`)).body.status, "SUBMITTED");
  const detail = (await min.get(`/api/budget-submissions/${sub}`)).body;
  assert.deepEqual([detail.proposed, detail.proposed_y2, detail.proposed_y3, detail.headroom_y3], [27_000_000, 29_500_000, 32_000_000, 2_000_000]);
});

test("approval per year; enactment keeps the outer years as forward estimates; the next round starts from them", async () => {
  const mof = await app.as("budget.mof"), min = await app.as("min.health");
  const s = (await mof.get(`/api/budget-submissions/${sub}`)).body;
  const equip = s.lines.find((l: any) => l.economic === "3121");
  assert.equal((await mof.post(`/api/budget-submissions/${sub}/decision`, { decision: "approve", approvedY3: { [equip.id]: 20_000_000 } })).body.error, "budgetprep.reason_required", "an outer-year cut needs a reason too");
  const ok = await mof.post(`/api/budget-submissions/${sub}/decision`, { decision: "approve", approvedY3: { [equip.id]: 20_000_000 }, reason: "Equipment phased over the period" });
  assert.equal(ok.body.status, "APPROVED");
  // Education submits and is approved as proposed
  const edu = await app.as("min.education");
  const eduSub = (await edu.get("/api/budget-calls")).body.find((x: any) => x.id === callId).ministries[0].submission_id;
  await edu.post(`/api/budget-submissions/${eduSub}/lines`, { lines: [line({ spendingUnitId: "SU-0410-05", economic: "2211", functional: "0912", programme: "P12", amount: 10_000_000, amountY2: 10_500_000, amountY3: 11_000_000 })] });
  await edu.post(`/api/budget-submissions/${eduSub}/submit`);
  await mof.post(`/api/budget-submissions/${eduSub}/decision`, { decision: "approve" });
  const en = (await mof.post(`/api/budget-calls/${callId}/enact`, { enactmentRef: `Law ${Y + 2}/1` })).body;
  assert.equal(en.status, "ENACTED");
  assert.equal(en.forwardEstimates, 6, "3 lines × 2 outer years");
  const report = (await mof.get(`/api/budget-calls/${callId}/mtef`)).body;
  const health = report.ministries.find((m: any) => m.ministry_id === "MIN-0203");
  assert.deepEqual([health.approved, health.approved_y2, health.approved_y3], [27_000_000, 29_500_000, 28_000_000]);
  assert.deepEqual(report.economic.find((e: any) => e.code === "311").values, [20_000_000, 22_000_000, 20_000_000]);
  assert.deepEqual(report.functional.find((e: any) => e.code === "07").values, [27_000_000, 29_500_000, 28_000_000]);
  // the following year's round starts from the forward estimates
  const next = (await mof.post("/api/budget-calls", { year: Y + 3, title: `Budget ${Y + 3}–${Y + 5}`, deadline: deadline(),
    ceilings: [{ ministryId: "MIN-0203", amount: 31_000_000 }], outerCeilings: [{ ministryId: "MIN-0203", y2: 33_000_000, y3: 35_000_000 }] })).body;
  const nsub = (await min.get("/api/budget-calls")).body.find((x: any) => x.id === next.id).ministries[0].submission_id;
  assert.equal((await min.get(`/api/budget-submissions/${nsub}`)).body.baselineLines, 2, "Health's two lines");
  const pre = (await min.post(`/api/budget-submissions/${nsub}/prefill`)).body;
  assert.deepEqual([pre.lines, pre.sourceYear], [2, Y + 2]);
  const draft = (await min.get(`/api/budget-submissions/${nsub}`)).body;
  const meds = draft.lines.find((l: any) => l.economic === "2221");
  assert.deepEqual([meds.amount, meds.amount_y2, meds.baseline], [7_500_000, 8_000_000, 7_500_000], "year 1 = last round's year-2 estimate; year 2 = its year-3 estimate");
  assert.equal((await min.post(`/api/budget-submissions/${nsub}/prefill`)).body.error, "mtef.draft_not_empty");
  // a change against the earlier estimate is reported per ministry
  await min.post(`/api/budget-submissions/${nsub}/lines`, { lines: draft.lines.map((l: any) => ({ spendingUnitId: l.spending_unit_id, economic: l.economic, functional: l.functional, programme: l.programme, nameEn: l.name_en, nameAr: l.name_ar, nameFr: l.name_fr, amount: l.economic === "3121" ? 23_000_000 : l.amount, amountY2: l.amount_y2, amountY3: l.amount_y3, justification: l.justification })) });
  const r2 = (await mof.get(`/api/budget-calls/${next.id}/mtef`)).body.ministries.find((m: any) => m.ministry_id === "MIN-0203");
  assert.deepEqual([r2.previous_estimate, r2.proposed, r2.change_vs_estimate], [29_500_000, 30_500_000, 1_000_000]);
});
