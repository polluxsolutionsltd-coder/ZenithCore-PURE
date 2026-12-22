/**
 * FP 5 – stage 6: expenditure plans (funds and cash, overseas in foreign currency), the cash-flow
 * forecasting model, revenue forecasts from the three sources, the cash management reports and the
 * year-end rollover.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
const q = async (sql: string, v: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, v)).rows;
const YEAR = new Date().getFullYear();
const twelve = (v: number) => Array(12).fill(v);
const sumM = (r: any) => Array.from({ length: 12 }, (_, i) => r[`m${i + 1}`]).reduce((a: number, b: number) => a + b, 0);

test("FP 5.1.1: monthly funds and cash requirements by classification; overseas ones in foreign currency; warnings", async () => {
  const min = await app.as("min.health"), su = await app.as("su.health"), hq = await app.as("treasury.hq");
  const funds = [600_000, 400_000, 400_000, 400_000, 400_000, 400_000, 400_000, 400_000, 400_000, 400_000, 400_000, 400_000];
  const cash = [700_000, ...twelve(300_000).slice(1)];
  const r = await min.post("/api/cash/expenditure-plans", { budgetLineId: "0203-01-2231", funds, cash });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.warnings.map((w: any) => w.code).sort(), ["cashplan.cash_before_commitment", "cashplan.funds_over_allotment"]);
  assert.equal((await (await app.as("su.education")).post("/api/cash/expenditure-plans", { budgetLineId: "0203-01-2231", funds, cash })).status, 403);
  assert.equal((await su.post("/api/cash/expenditure-plans", { budgetLineId: "0203-01-2231", funds: twelve(200_000), cash: twelve(150_000) })).body.warnings.length, 0);
  assert.equal((await su.post("/api/cash/expenditure-plans", { budgetLineId: "0203-01-2231", funds: twelve(1), cash: [1] })).body.error, "cashplan.twelve_months");
  // a line in dollars: planned in dollars, recorded in pounds at today's rate
  const usd = await min.post("/api/cash/expenditure-plans", { budgetLineId: "0203-01-2224", funds: twelve(1_000), cash: twelve(900) });
  assert.deepEqual([usd.body.currency, usd.body.rate], ["USD", 110]);
  const row = (await q("SELECT funds::float8 AS f, fc_funds::float8 AS ff, fx_rate::float8 AS r, rate_date FROM expenditure_plans WHERE budget_line_id = '0203-01-2224' AND month = 1"))[0];
  assert.deepEqual([row.f, row.ff, row.r], [110_000, 1_000, 110]);
  // a classification designated for overseas transactions (external interest) must be planned in its currency
  const ext = (await q("SELECT id FROM budget_lines WHERE year = $1 AND economic = '2411'", [YEAR]))[0].id;
  assert.equal((await hq.post("/api/cash/expenditure-plans", { budgetLineId: ext, funds: twelve(10_000), cash: twelve(10_000) })).body.error, "cashplan.currency_required");
  const eur = await hq.post("/api/cash/expenditure-plans", { budgetLineId: ext, funds: twelve(10_000), cash: twelve(10_000), currency: "EUR" });
  assert.equal(eur.body.rate, 120);
  const list = (await min.get("/api/cash/expenditure-plans")).body;
  const l = list.find((x: any) => x.id === "0203-01-2231");
  assert.deepEqual([l.planned, l.totals.funds, l.totals.cash], [true, 2_400_000, 1_800_000]);
  assert.ok(list.find((x: any) => x.id === "0203-01-2224").overseas);
  assert.ok(list.every((x: any) => x.ministry_id === "MIN-0203"), "a ministry sees its own lines");
});

test("FP 5.1.1: the forecasting model is trained on five years of history and shown beside the plan", async () => {
  const hq = await app.as("treasury.hq");
  const f = (await hq.get("/api/cash/forecast?ministry=MIN-0203")).body;
  assert.equal(f.method, "SEASONAL_TREND");
  assert.deepEqual(f.trainedOn.years, [YEAR - 5, YEAR - 4, YEAR - 3, YEAR - 2, YEAR - 1]);
  assert.ok(f.annual.trendPerYear > 0, "nominal growth learnt from the history");
  assert.equal(f.months.length, 12);
  assert.ok(f.months.every((m: any) => m.low <= m.forecast && m.forecast <= m.high));
  assert.ok(f.months[11].forecast > f.months[0].forecast, "the year-end peak learnt from the seasons");
  assert.equal(f.note, "advisory");
  assert.ok(f.months.some((m: any) => m.plan > 0), "the plan is shown beside it");
  const next = (await hq.get(`/api/cash/forecast?ministry=MIN-0203&year=${YEAR + 1}`)).body;
  assert.ok(next.annual.forecast > f.annual.forecast * 0.95, "next year follows the trend");
  // a ministry sees its own forecast only
  assert.equal((await (await app.as("min.health")).get("/api/cash/forecast?ministry=MIN-0410")).body.ministryId, "MIN-0203");
});

test("FP 5.1.3: revenue forecasts from a governorate treasury, the Revenue Department and the Central Treasury", async () => {
  const rto = await app.as("rto.damascus"), rev = await app.as("cashier.damascus"), hq = await app.as("treasury.hq");
  const g = await rto.post("/api/cash/revenue-forecasts", { year: YEAR + 1, revenueCode: "1501", months: twelve(2_000_000) });
  assert.deepEqual([g.status, g.body.source, g.body.governorate, g.body.bankAccount], [200, "GOVERNORATE", "DAM", "SY-CBS-TSA-0001"], JSON.stringify(g.body));
  assert.equal((await rto.post("/api/cash/revenue-forecasts", { year: YEAR + 1, revenueCode: "1501", governorate: "ALE", months: twelve(1) })).status, 403);
  const d = await rev.post("/api/cash/revenue-forecasts", { year: YEAR + 1, revenueCode: "1401", months: twelve(30_000_000), bankAccount: "SY-CBS-COL-0001" });
  assert.deepEqual([d.body.source, d.body.bankAccount], ["REVENUE_DEPT", "SY-CBS-COL-0001"]);
  assert.equal((await hq.post("/api/cash/revenue-forecasts", { year: YEAR + 1, revenueCode: "1321", months: twelve(10_000) })).body.error, "forecast.currency_required");
  const grant = await hq.post("/api/cash/revenue-forecasts", { year: YEAR + 1, revenueCode: "1321", months: twelve(10_000), currency: "USD", bankAccount: "SY-CBS-USD-0001" });
  assert.deepEqual([grant.body.source, grant.body.total, grant.body.rate], ["CENTRAL_TREASURY", 12 * 10_000 * 110, 110]);
  assert.equal((await hq.post("/api/cash/revenue-forecasts", { year: YEAR + 1, source: "GOVERNORATE", revenueCode: "1501", months: twelve(1) })).body.error, "forecast.governorate_required");
  const imp = await rev.post("/api/cash/revenue-forecasts/import-plans", { year: YEAR });
  assert.ok(imp.body.codes >= 2);
  const list = (await hq.get(`/api/cash/revenue-forecasts?year=${YEAR + 1}`)).body;
  assert.deepEqual(list.map((x: any) => x.source).sort(), ["CENTRAL_TREASURY", "GOVERNORATE", "REVENUE_DEPT"]);
  const fx = list.find((x: any) => x.revenue_code === "1321");
  assert.deepEqual([fx.fc_currency, fx.fc_total, fx.total], ["USD", 120_000, 13_200_000]);
  assert.equal((await (await app.as("su.health")).get("/api/cash/revenue-forecasts")).status, 403);
});

test("FP 5.4: the cash management reports, consistent and exportable", async () => {
  const hq = await app.as("treasury.hq");
  // a payment released in cash today, and a receipt in Damascus, for the progressive reports
  const s = (await q("SELECT name, iban FROM suppliers WHERE id = 4"))[0];
  const d = await (await app.as("su.health")).post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: s.name, supplierIban: s.iban, description: "Generator fuel", amount: 120_000, paymentMethod: "CASH" });
  await (await app.as("su.health")).post(`/api/documents/${d.body.id}/submit`);
  await (await app.as("min.health")).post(`/api/documents/${d.body.id}/actions/approve`);
  await (await app.as("rto.damascus")).post(`/api/documents/${d.body.id}/actions/approve`);
  const po = (await hq.post(`/api/documents/${d.body.id}/actions/authorise`)).body.paymentOrder;
  const adv = await (await app.as("rto.damascus")).post("/api/cash-advices", { paymentOrderId: po.id, branchCode: "CBS-DAM-01", releaseDate: new Date().toISOString().slice(0, 10), collectorName: "Khaled Al-Ali", collectorIdNo: "01020304050", purpose: "Generator fuel" });
  assert.equal((await hq.post(`/api/cash-advices/${adv.body.id}/send`)).status, 200);
  const rc = await (await app.as("cashier.damascus")).post("/api/receipts", { revenueCode: "1401", payerName: "Nour Trading", amount: 250_000, method: "CASH" });
  assert.equal(rc.status, 200, JSON.stringify(rc.body));
  const month = new Date().getMonth() + 1;
  const get = async (r: string, qs = "") => { const x = await hq.get(`/api/cash/reports/${r}?year=${YEAR}${qs}`); assert.equal(x.status, 200, `${r}: ${JSON.stringify(x.body)}`); return x.body; };

  const rf = await get("revenue_forecast");
  const codes = rf.rows.filter((r: any) => r.level === "code"), total = rf.rows.find((r: any) => r.level === "total");
  assert.ok(rf.rows.some((r: any) => r.level === "category" && r.name) && rf.rows.some((r: any) => r.level === "class"));
  assert.equal(Math.round(total.total), Math.round(codes.reduce((s: number, r: any) => s + r.total, 0)));
  assert.equal(Math.round(total.total), Math.round(sumM(total)));
  for (const k of ["funds_requirement", "cash_requirement"]) {
    const r = await get(k);
    const health = r.rows.find((x: any) => x.level === "ministry" && x.ministry === "MIN-0203");
    assert.equal(Math.round(health.total), Math.round(r.rows.filter((x: any) => x.level === "line" && x.ministry === "MIN-0203").reduce((s: number, x: any) => s + x.total, 0)));
  }
  const fp = await get("financial_position", `&month=${month}`);
  assert.equal(fp.meta.balance, Math.round((fp.meta.receipts - fp.meta.expenditure) * 100) / 100);
  assert.ok(fp.rows.some((r: any) => r.section === "EXPENDITURE" && r.category === "22" && r.name === "Use of goods and services"));
  const ca = await get("cash_availability", `&month=${month}`);
  for (const r of ca.rows) assert.equal(Math.round(r.available), Math.round(r.opening + r.receipts + r.loans - r.payments));
  assert.ok(ca.rows.find((r: any) => r.account === "SY-CBS-USD-0001").payments > 0, "the dollar line is paid from its designated account");
  const nextFeb = (await hq.get(`/api/cash/reports/cash_availability?year=${YEAR + 1}&month=2`)).body;
  assert.ok(nextFeb.rows.find((r: any) => r.account === "SY-CBS-USD-0001").loans > 0, "the loan drawdown due in February");
  const bm = await get("bank_month", "&month=11");
  const tsa = bm.rows.filter((r: any) => r.account === "SY-CBS-TSA-0001");
  assert.equal(tsa[tsa.length - 1].day, "CLOSING");
  assert.equal(Math.round(tsa[tsa.length - 1].balance), Math.round(tsa[0].balance + tsa[tsa.length - 1].deposits - tsa[tsa.length - 1].withdrawals));
  const by = await get("bank_year");
  for (const r of by.rows) assert.equal(Math.round(r.closing), Math.round(r.opening + r.deposits - r.withdrawals));
  const us = await get("unspent_summary");
  const ut = us.rows.find((r: any) => r.level === "total");
  assert.equal(Math.round(ut.allocated), Math.round(us.rows.filter((r: any) => r.level === "economic").reduce((s: number, r: any) => s + r.allocated, 0)));
  const ud = await get("unspent_detail");
  assert.ok(ud.rows.some((r: any) => r.level === "institution" && r.institution === "MIN-0203"));
  assert.equal(Math.round(ud.rows.find((r: any) => r.level === "total").balance), Math.round(ut.balance));
  const dw = await get("daily_withdrawals", `&month=${month}&regions=DAM`);
  const dam = dw.rows.filter((r: any) => r.region === "DAM");
  assert.ok(dam.length && dam[dam.length - 1].cumulative >= 120_000);
  const yr = await get("ytd_receipts", `&month=${month}`);
  const dr = yr.rows.find((r: any) => r.region === "DAM");
  assert.ok(dr.non_tax >= 250_000 && dr.withdrawals >= 120_000);
  assert.equal(yr.rows[yr.rows.length - 1].region, "TOTAL");
  const pdf = await fetch(`${app.base}/api/cash/reports/unspent_detail?year=${YEAR}&format=pdf`, { headers: { authorization: `Bearer ${(await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "treasury.hq", password: "pw" }) })).json()).token}` } });
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 8).toString(), "%PDF-1.4");
  assert.equal((await (await app.as("min.health")).get(`/api/cash/reports/unspent_detail?year=${YEAR}`)).body.rows.filter((r: any) => r.level === "institution").length, 1, "a ministry sees itself");
  assert.equal((await (await app.as("su.health")).get(`/api/cash/reports/bank_month?year=${YEAR}`)).status, 403);
});

test("FP 5.3.5: year-end rollover carries the bank balances and, if asked, plans and forecasts; five years kept", async () => {
  const hq = await app.as("treasury.hq");
  assert.equal((await (await app.as("min.health")).post("/api/cash/rollover", { year: YEAR })).status, 403);
  const before = (await q("SELECT COUNT(*)::int AS n FROM revenue_forecasts WHERE year = $1", [YEAR]))[0].n;
  const already = (await q("SELECT COUNT(*)::int AS n FROM revenue_forecasts WHERE year = $1", [YEAR + 1]))[0].n;
  const r = await hq.post("/api/cash/rollover", { year: YEAR, copyPlans: true, copyForecasts: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.balances.some((b: any) => b.account === "SY-CBS-TSA-0001" && b.balance > 0));
  assert.ok(r.body.forecasts > 0 && r.body.forecasts <= before);
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM revenue_forecasts WHERE year = $1", [YEAR + 1]))[0].n, already + r.body.forecasts);
  assert.ok(r.body.plans.copied + r.body.plans.noLine.length > 0, "each plan copied, or named when next year's budget has no such line yet");
  const again = await hq.post("/api/cash/rollover", { year: YEAR, copyForecasts: true });
  assert.equal(again.body.forecasts, 0, "nothing copied twice");
  const by = (await hq.get(`/api/cash/reports/bank_year?year=${YEAR + 1}`)).body;
  const tsa = by.rows.find((x: any) => x.account === "SY-CBS-TSA-0001");
  assert.deepEqual([tsa.opening_source, tsa.opening], ["ROLLOVER", r.body.balances.find((b: any) => b.account === "SY-CBS-TSA-0001").balance]);
  const h = (await hq.get("/api/cash/history")).body;
  assert.equal(h.retentionYears, 5);
  assert.ok(h.years.filter((y: any) => y.actualCash > 0).length >= 5);
  assert.ok(h.years.find((y: any) => y.year === YEAR).rolledOver);
});
