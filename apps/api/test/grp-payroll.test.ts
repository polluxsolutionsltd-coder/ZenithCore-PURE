/**
 * GRP 6 – payroll engine: pay elements with dated rates, employee elements and
 * variations (four eyes), funds checked line by line, approval posting to the ledger
 * and transfers to banks, wallet, paymasters and payees through the Central Bank.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs } from "./helpers.js";
import { computePay, ElementDef } from "../src/modules/payroll/payroll.engine.js";

let app: Awaited<ReturnType<typeof startApp>>, cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

const Y = new Date().getFullYear();
const P = (m: number) => `${Y}-${String(m).padStart(2, "0")}`;
const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const def = (o: Partial<ElementDef> & { code: string; kind: any; method: any }): ElementDef =>
  ({ appliesToAll: true, taxable: true, pensionable: false, preTax: false, economic: null, amount: null, rate: null, cap: null, ...o });

test("engine: earnings, pensionable pay, pre-tax deductions, caps, a recovery limit and variations", () => {
  const defs = new Map([
    ["COLA", def({ code: "COLA", kind: "EARNING", method: "FIXED", amount: 100_000, taxable: false })],
    ["RISK", def({ code: "RISK", kind: "EARNING", method: "PCT_BASIC", rate: 0.2, appliesToAll: false, pensionable: true, cap: 150_000 })],
    ["SOC", def({ code: "SOC", kind: "DEDUCTION", method: "PCT_PENSIONABLE", rate: 0.07, preTax: true })],
    ["ADV", def({ code: "ADV", kind: "DEDUCTION", method: "PER_EMPLOYEE", appliesToAll: false })],
    ["SOC_ER", def({ code: "SOC_ER", kind: "EMPLOYER", method: "PCT_PENSIONABLE", rate: 0.14 })],
    ["BONUS", def({ code: "BONUS", kind: "EARNING", method: "PER_EMPLOYEE", appliesToAll: false })],
  ]);
  const tax = { exemption: 300_000, brackets: [{ upTo: 500_000, rate: 0.05 }, { upTo: null, rate: 0.1 }] };
  const p = computePay(1_000_000, defs, [{ element: "RISK", amount: null, rate: null, totalLimit: null, recovered: 0 }, { element: "ADV", amount: 60_000, rate: null, totalLimit: 150_000, recovered: 120_000 }],
    [{ id: 7, element: "BONUS", amount: 25_000 }], tax);
  const item = (e: string) => p.items.find(i => i.element === e)?.amount;
  assert.equal(item("RISK"), 150_000, "20% of basic capped at 150,000");
  assert.equal(p.gross, 1_000_000 + 100_000 + 150_000 + 25_000);
  assert.equal(item("SOC"), 80_500, "7% of basic + pensionable earnings (1,150,000)");
  assert.equal(item("ADV"), 30_000, "only what is left of the 150,000 advance");
  assert.equal(p.taxable, 1_000_000 + 150_000 + 25_000 - 80_500, "cost of living is not taxable; social insurance is taken off first");
  assert.equal(p.tax, Math.round((500_000 * 0.05 + (p.taxable - 300_000 - 500_000) * 0.1) * 100) / 100, "bands apply above the exemption");
  assert.equal(p.net, Math.round((p.gross - p.tax - p.deductions) * 100) / 100);
  assert.equal(item("SOC_ER"), 161_000);
  assert.equal(p.items.find(i => i.element === "BONUS")!.variationId, 7);
});

test("a run pays every element, charges salaries and employer contributions to their lines, and leaves out staff of a line without funds", async () => {
  const hr = await app.as("hr.mof");
  const run = (await hr.post("/api/payroll/runs", { period: P(1), ministryId: "MIN-0410" })).body;
  assert.ok(run.employees > 0, JSON.stringify(run));
  const d = (await hr.get(`/api/payroll/runs/${run.id}`)).body;
  const codes = d.elements.map((e: any) => e.element);
  for (const c of ["BASIC", "COLA", "SOCIAL_EE", "SOCIAL_ER", "TAX"]) assert.ok(codes.includes(c), c);
  const cost = (await hr.get(`/api/payroll/runs/${run.id}/reports/cost`)).body;
  assert.ok(cost.every((r: any) => r.economic === (r.element === "SOCIAL_ER" ? "2121" : "2111")));
  const one = d.lines.find((l: any) => l.included);
  const slip = (await hr.get(`/api/payroll/runs/${run.id}/employees/${one.employee_no}`)).body;
  const earned = slip.items.filter((i: any) => i.kind === "EARNING").reduce((s: number, i: any) => s + i.amount, 0);
  assert.equal(Math.round(earned * 100) / 100, one.gross);

  // the employer-contribution line of Education cannot pay this month: its staff are left out, the line is in the rejection report
  await q("UPDATE budget_lines SET allotment = 10000 WHERE id = '0410-05-2121'");
  const short = (await hr.post("/api/payroll/runs", { period: P(1), ministryId: "MIN-0410" })).body;
  assert.equal(short.employees, 0);
  const rej = (await hr.get(`/api/payroll/runs/${short.id}/reports/rejection`)).body;
  assert.deepEqual(rej.map((r: any) => r.budget_line_id), ["0410-05-2121"]);
  assert.ok(rej[0].shortfall > 0 && rej[0].employees === run.employees);
  const ex = (await hr.get(`/api/payroll/runs/${short.id}/reports/exceptions`)).body;
  assert.ok(ex.filter((e: any) => e.exclusion === "INSUFFICIENT_FUNDS").length === run.employees);
  const csv = await fetch(`${app.base}/api/payroll/runs/${short.id}/reports/rejection?format=csv`, { headers: { authorization: `Bearer ${(await login("hr.mof"))}` } });
  assert.match(await csv.text(), /^budget_line_id,required,available,shortfall,employees/);
  await q("UPDATE budget_lines SET allotment = 45000000 WHERE id = '0410-05-2121'");
});

async function login(user: string) {
  const r = await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) });
  return (await r.json()).token;
}

test("a variation is paid once its ministry approves it, never by the person who entered it", async () => {
  const hr = await app.as("hr.health"), min = await app.as("min.health");
  const bad = await hr.post("/api/payroll/variations", { employeeNo: "EMP-00003", period: P(2), element: "FAMILY", amount: 40_000, reason: "x" });
  assert.equal(bad.body.error, "payroll.reason_required");
  assert.equal((await hr.post("/api/payroll/variations", { employeeNo: "EMP-00004", period: P(2), element: "FAMILY", amount: 40_000, reason: "Not an employee of this ministry" })).status, 403);
  const v = await hr.post("/api/payroll/variations", { employeeNo: "EMP-00003", period: P(2), element: "FAMILY", amount: 40_000, reason: "Arrears: birth of a third child in January" });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal((await (await app.as("min.education")).post(`/api/payroll/variations/${v.body.id}/decision`, { decision: "approve" })).status, 403);
  const before = (await (await app.as("hr.mof")).post("/api/payroll/runs", { period: P(2), ministryId: "MIN-0203" })).body;
  const fam = async (runId: number) => (await (await app.as("hr.mof")).get(`/api/payroll/runs/${runId}/employees/EMP-00003`)).body.items.find((i: any) => i.element === "FAMILY")?.amount ?? 0;
  const base = await fam(before.id);
  assert.equal((await min.post(`/api/payroll/variations/${v.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const after = (await (await app.as("hr.mof")).post("/api/payroll/runs", { period: P(2), ministryId: "MIN-0203" })).body;
  assert.equal(await fam(after.id), base + 40_000);
});

test("a new rate applies from its month; a month already paid cannot be re-rated", async () => {
  const hr = await app.as("hr.mof");
  const paid = (await q("SELECT max(period) AS p FROM payroll_runs WHERE status = 'APPROVED'"))[0].p as string; // the sample data's approved month
  assert.equal((await hr.post("/api/payroll/elements/COLA/rates", { effectiveFrom: `${paid}-01`, amount: 90_000 })).body.error, "payroll.rate_for_paid_period");
  const next = (p: string) => { const d = new Date(`${p}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
  const from = next(paid), before = next(next(paid)) > from ? from : from; // the first unpaid month
  const cola = async (period: string) => {
    const r = (await hr.post("/api/payroll/runs", { period, ministryId: "MIN-0203" })).body;
    return (await hr.get(`/api/payroll/runs/${r.id}`)).body.elements.find((e: any) => e.element === "COLA");
  };
  const earlier = await cola(P(5));
  assert.equal((await (await app.as("hr.health")).post("/api/payroll/elements/COLA/rates", { effectiveFrom: `${from}-01`, amount: 90_000 })).status, 403, "only MoF HR");
  assert.equal((await hr.post("/api/payroll/elements/COLA/rates", { effectiveFrom: `${from}-15`, amount: 90_000 })).body.error, "payroll.rate_from_first_of_month");
  assert.equal((await hr.post("/api/payroll/elements/COLA/rates", { effectiveFrom: `${from}-01`, amount: 90_000, note: "Decree (sample)" })).status, 200);
  const after = await cola(before), earlier2 = await cola(P(5));
  assert.equal(after.amount / after.employees, 90_000);
  assert.equal(earlier2.amount, earlier.amount, "earlier months keep the old rate");
  const els = (await hr.get("/api/payroll/elements")).body.find((e: any) => e.code === "COLA");
  assert.equal(els.history.length, 2);
});

test("approval posts a balanced journal, reserves the lines, moves tax to revenue and prepares the transfers; Treasury sends them", async () => {
  const hr = await app.as("hr.mof"), hq = await app.as("treasury.hq");
  const avail = async (id: string) => (await q("SELECT b.allotment - line_reserved(b.id) AS a FROM budget_lines b WHERE id = $1", [id]))[0].a;
  const sal0 = Number(await avail("0203-01-2111")), er0 = Number(await avail("0203-01-2121"));
  const run = (await hr.post("/api/payroll/runs", { period: P(3), ministryId: "MIN-0203" })).body;
  const ap = await hq.post(`/api/payroll/runs/${run.id}/approve`);
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const j = await q("SELECT account, SUM(debit)::float8 AS d, SUM(credit)::float8 AS c FROM ledger_entries WHERE journal = $1 GROUP BY account", [ap.body.journal]);
  const tot = j.reduce((s, r) => [s[0] + r.d, s[1] + r.c], [0, 0]);
  assert.equal(Math.round(tot[0] * 100), Math.round(tot[1] * 100), "balanced");
  const acc = (a: string) => j.find(r => r.account === a) ?? { d: 0, c: 0 };
  assert.equal(Math.round((acc("EXP:2111").d + acc("EXP:2121").d) * 100), Math.round((run.totalGross + run.totalEmployer) * 100));
  assert.equal(acc("PAY:NET_SALARIES").c, run.total);
  assert.equal(acc("REV:1201").c, run.totalTax, "income tax withheld goes to revenue");
  assert.equal(Math.round(sal0 - Number(await avail("0203-01-2111"))), Math.round(run.totalGross));
  assert.equal(Math.round(er0 - Number(await avail("0203-01-2121"))), Math.round(run.totalEmployer));

  const ts = ap.body.transfers;
  const net = ts.filter((t: any) => ["NET_PAY", "CASH"].includes(t.kind)).reduce((s: number, t: any) => s + t.amount, 0);
  assert.equal(Math.round(net * 100), Math.round(run.total * 100), "net pay = bank + wallet + cash");
  assert.deepEqual([...new Set(ts.map((t: any) => t.kind))].sort(), ["CASH", "DEDUCTION", "EMPLOYER", "NET_PAY"]);
  const cbos = ts.find((t: any) => t.channel === "CBOS");
  const file = (await hr.get(`/api/payroll/transfers/${cbos.id}/detail`)).body;
  assert.equal(Math.round(file.reduce((s: number, r: any) => s + r.amount, 0) * 100), Math.round(cbos.amount * 100), "the bank's credit list adds up to the transfer");

  assert.equal((await hr.post(`/api/payroll/transfers/${cbos.id}/send`)).status, 403);
  const sent = (await hq.post(`/api/payroll/transfers/${cbos.id}/send`)).body;
  assert.equal(sent.status, "SETTLED");
  assert.equal((await hq.post(`/api/payroll/transfers/${cbos.id}/send`)).body.error, "payment.not_sendable", "never paid twice");
  const cash = ts.find((t: any) => t.kind === "CASH");
  assert.equal((await hq.post(`/api/payroll/transfers/${cash.id}/send`)).body.error, "payroll.cash_not_sent");
  assert.equal((await hq.post(`/api/payroll/transfers/${cash.id}/cash-paid`, { note: "Signed pay sheets returned by both paymasters" })).status, 200);
  const owed = await q("SELECT SUM(credit - debit)::float8 AS n FROM ledger_entries WHERE account = 'PAY:NET_SALARIES' AND (source_ref = $1 OR source_ref = ANY($2))", [String(run.id), [cbos.ref, cash.ref]]);
  assert.equal(Math.round(owed[0].n * 100), Math.round((run.total - cbos.amount - cash.amount) * 100));
});

test("a salary advance is recovered month by month and stops at its total; a closed month takes no run", async () => {
  const hr = await app.as("hr.mof"), hq = await app.as("treasury.hq");
  const got: number[] = [];
  for (const m of [7, 8, 9, 10]) {
    const r = (await hr.post("/api/payroll/runs", { period: P(m), ministryId: "MIN-0203" })).body;
    got.push((await hr.get(`/api/payroll/runs/${r.id}/employees/EMP-00001`)).body.items.find((i: any) => i.element === "ADVANCE")?.amount ?? 0);
    assert.equal((await hq.post(`/api/payroll/runs/${r.id}/approve`)).status, 200);
  }
  const total = (await q(`SELECT SUM(i.amount)::float8 AS n FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id AND r.status = 'APPROVED'
    JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included WHERE i.employee_no = 'EMP-00001' AND i.element = 'ADVANCE'`))[0].n;
  assert.equal(total, 150_000, "recovered in full, never more");
  assert.equal(got[got.length - 1], 0, "nothing once recovered");
  assert.ok(got.every(g => g === 0 || g === 50_000));
  assert.equal((await hr.post(`/api/payroll/calendar/${P(11)}`, { cutoffDate: `${P(11)}-20`, payDate: `${P(11)}-25`, status: "CLOSED" })).status, 200);
  assert.equal((await hr.post("/api/payroll/runs", { period: P(11), ministryId: "MIN-0203" })).body.error, "payroll.period_closed");
  const hist = (await hr.get(`/api/payroll/employees/EMP-00001/history?from=${P(7)}&to=${P(10)}`)).body;
  assert.equal(hist.length, 4);
  const stmt = (await hr.get(`/api/payroll/employees/EMP-00001/earnings/${Y}`)).body;
  assert.ok(stmt.months >= 4 && stmt.items.some((i: any) => i.element === "ADVANCE" && i.amount === 150_000));
});

test("pay details are checked: a bank needs a valid IBAN, a wallet a wallet number, cash a pay office", async () => {
  const hr = await app.as("hr.health");
  assert.equal((await hr.post("/api/payroll/employees/EMP-00003/pay-details", { payMethod: "BANK", payChannel: "CBOS", accountNo: "SY00123" })).body.error, "document.invalid_iban");
  assert.equal((await hr.post("/api/payroll/employees/EMP-00003/pay-details", { payMethod: "WALLET", payChannel: "CBOS", accountNo: "0944123456" })).body.error, "payroll.invalid_channel");
  assert.equal((await hr.post("/api/payroll/employees/EMP-00003/pay-details", { payMethod: "WALLET", payChannel: "SHAMCASH", accountNo: "0944123456" })).status, 200);
  assert.equal((await hr.post("/api/payroll/employees/EMP-00004/pay-details", { payMethod: "CASH" })).status, 403, "Education's employee");
  assert.equal((await hr.post("/api/payroll/employees/EMP-00003/pay-details", { payMethod: "CASH", disbursementCentre: "" })).body.error, "payroll.centre_required");
});
