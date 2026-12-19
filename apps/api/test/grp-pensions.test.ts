/**
 * GRP 8 – pensions: three-level case approval tied to the HR exit, the monthly pension run
 * (funds, proof of life, recoveries, lump sums, transfers), provisional pensions, deaths,
 * survivors, overpayments, forecast and reports.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs } from "./helpers.js";
import { computePension } from "../src/modules/pensions/pensions.service.js";

let app: Awaited<ReturnType<typeof startApp>>, cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const Y = new Date().getFullYear();
const P = (m: number) => `${Y}-${String(m).padStart(2, "0")}`;
const today = new Date().toISOString().slice(0, 10);
const RULE = { accrualRate: 0.025, maxReplacement: 0.75, minServiceYears: 15, referenceMonths: 12, gratuityMonthsPerYear: 0.5, gratuityMaxMonths: 15,
  disabilityMinRate: 0.4, survivorShare: 0.5, provisionalShare: 0.8, proofOfLifeMonths: 12, economic: "2731", minPension: 300_000 };
const pnOf = async (emp: string) => (await q("SELECT pension_no FROM pensioners WHERE employee_no = $1 AND kind <> 'SURVIVOR'", [emp]))[0].pension_no;

test("calculation: accrual capped at the highest rate, disability floor, minimum pension, gratuity", () => {
  const a = computePension("RETIREMENT", 40, 1_000_000, RULE);
  assert.deepEqual([a.rate, a.monthly, a.lumpSum], [0.75, 750_000, 15_000_000], "30 years would reach 75%; the gratuity stops at 15 months");
  const d = computePension("DISABILITY", 8, 900_000, RULE);
  assert.equal(d.monthly, 360_000, "at least 40% for disability");
  assert.equal(computePension("RETIREMENT", 15, 500_000, RULE).monthly, 300_000, "raised to the minimum pension");
  assert.equal(computePension("SURVIVOR", 0, 0, RULE, 800_000).monthly, 400_000);
});

test("a case needs three people – HR prepares, the pension officer verifies, Treasury authorises – and an approved exit", async () => {
  const hrH = await app.as("hr.health"), off = await app.as("pension.mof"), hq = await app.as("treasury.hq");
  const base = { kind: "RETIREMENT", employeeNo: "EMP-00009", effectiveDate: `${P(1)}-01`, payMethod: "BANK", payChannel: "CBOS", accountNo: "SY0000" };
  assert.equal((await hrH.post("/api/pensions/cases", base)).body.error, "document.invalid_iban");
  const iban = (await q("SELECT account_no FROM payroll_employees WHERE employee_no = 'EMP-00009'"))[0].account_no
    ?? (await q("SELECT account_no FROM payroll_employees WHERE pay_method = 'BANK' LIMIT 1"))[0].account_no;
  assert.equal((await hrH.post("/api/pensions/cases", { ...base, accountNo: iban })).body.error, "pension.too_little_service");
  const c = await hrH.post("/api/pensions/cases", { ...base, accountNo: iban, priorServiceYears: 25 });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.ok(c.body.serviceYears > 25 && c.body.monthly > 0 && c.body.steps.length >= 3);
  assert.equal((await (await app.as("hr.mof")).post(`/api/pensions/cases/${c.body.id}/verify`, { decision: "verify" })).status, 403);
  assert.equal((await hq.post(`/api/pensions/cases/${c.body.id}/approve`, { decision: "approve" })).body.error, "pension.wrong_status", "verification comes first");
  assert.equal((await off.post(`/api/pensions/cases/${c.body.id}/verify`, { decision: "verify" })).body.status, "VERIFIED");
  assert.equal((await hq.post(`/api/pensions/cases/${c.body.id}/approve`, { decision: "approve" })).body.error, "pension.exit_not_approved");
  const x = await hrH.post("/api/hr/actions", { kind: "EXIT", exitKind: "RETIREMENT", effectiveDate: today, employeeNo: "EMP-00009", reason: "Retirement at the statutory age" });
  await (await app.as("min.health")).post(`/api/hr/actions/${x.body.id}/decision`, { decision: "approve" });
  assert.equal((await q("SELECT exit_kind FROM payroll_employees WHERE employee_no = 'EMP-00009'"))[0].exit_kind, "RETIREMENT");
  const ok = await hq.post(`/api/pensions/cases/${c.body.id}/approve`, { decision: "approve" });
  assert.equal(ok.body.status, "APPROVED", JSON.stringify(ok.body));
  assert.match(ok.body.pensionNo, /^PEN-\d{6}$/);
  const d = (await off.get(`/api/pensions/pensioners/${ok.body.pensionNo}`)).body;
  assert.deepEqual(d.lumpSums.map((l: any) => l.kind), ["GRATUITY"]);
  assert.ok((await q("SELECT 1 FROM audit_log WHERE action = 'pension.case_approve' AND data->>'pensionNo' = $1", [ok.body.pensionNo])).length);
  // the seeded case: EMP-00037 is still on the payroll
  const k37 = (await off.get("/api/pensions/cases")).body.find((k: any) => k.employee_no === "EMP-00037");
  assert.equal((await off.post(`/api/pensions/cases/${k37.id}/verify`, { decision: "verify" })).status, 200);
  assert.equal((await hq.post(`/api/pensions/cases/${k37.id}/approve`, { decision: "approve" })).body.error, "pension.exit_not_approved");
});

test("the monthly run: proof of life, recovery, lump sums, a balanced journal, transfers sent to the Central Bank", async () => {
  const off = await app.as("pension.mof"), hq = await app.as("treasury.hq");
  const run = (await off.post("/api/pensions/runs", { period: P(2) })).body;
  assert.ok(run.pensioners >= 5, JSON.stringify(run));
  const d = (await off.get(`/api/pensions/runs/${run.id}`)).body;
  const by = (no: string) => d.lines.find((l: any) => l.pension_no === no);
  assert.equal(by(await pnOf("EMP-90004")).exclusion, "PROOF_OF_LIFE_DUE");
  assert.equal(by(await pnOf("EMP-90002")).recovery, 40_000);
  assert.ok(by(await pnOf("EMP-00009")).lump_sums > 0, "the gratuity is paid with the first month");
  assert.equal((await off.post(`/api/pensions/runs/${run.id}/approve`)).status, 403);
  const ap = await hq.post(`/api/pensions/runs/${run.id}/approve`);
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const j = await q("SELECT account, SUM(debit)::float8 AS d, SUM(credit)::float8 AS c FROM ledger_entries WHERE journal = $1 GROUP BY account", [ap.body.journal]);
  const acc = (a: string) => j.find(r => r.account === a) ?? { d: 0, c: 0 };
  assert.equal(Math.round(acc("EXP:2731").d * 100), Math.round((run.totalPension + run.totalLumpSums) * 100));
  assert.equal(acc("PAY:NET_PENSIONS").c, run.totalNet);
  assert.equal(acc("REC:PENSION_OVERPAYMENTS").c, run.totalRecovered);
  const rec = await q("SELECT SUM(amount)::float8 AS n FROM pension_recoveries WHERE run_id = $1", [run.id]);
  assert.equal(rec[0].n, run.totalRecovered);
  const ts = ap.body.transfers;
  assert.equal(Math.round(ts.reduce((s: number, t: any) => s + t.amount, 0) * 100), Math.round(run.totalNet * 100));
  const cbos = ts.find((t: any) => t.channel === "CBOS");
  const file = (await off.get(`/api/pensions/transfers/${cbos.id}/detail`)).body;
  assert.equal(Math.round(file.reduce((s: number, r: any) => s + r.amount, 0) * 100), Math.round(cbos.amount * 100));
  assert.equal((await hq.post(`/api/pensions/transfers/${cbos.id}/send`)).body.status, "SETTLED");
  assert.equal((await off.post("/api/pensions/runs", { period: P(2) })).body.error, "payroll.already_approved");
  // a life certificate brings EMP-90004 back
  assert.equal((await off.post(`/api/pensions/pensioners/${await pnOf("EMP-90004")}/life-certificate`, { date: today, reference: "Mukhtar certificate 2219" })).status, 200);
  const r3 = (await off.post("/api/pensions/runs", { period: P(3) })).body;
  const again = (await off.get(`/api/pensions/runs/${r3.id}`)).body.lines;
  const p4 = await pnOf("EMP-90004");
  assert.equal(again.find((l: any) => l.pension_no === p4).included, true, "proof of life renewed");
});

test("a provisional pension is finalised: full amount from the next month, arrears for the months paid", async () => {
  const off = await app.as("pension.mof"), hq = await app.as("treasury.hq");
  const pn = await pnOf("EMP-90006");
  const before = (await off.get(`/api/pensions/pensioners/${pn}`)).body;
  assert.equal(before.provisional, true);
  const k = (await q("SELECT monthly_amount::float8 AS m FROM pension_cases c JOIN pensioners p ON p.case_id = c.id WHERE p.pension_no = $1", [pn]))[0].m;
  assert.equal(before.amount, Math.round(k * 0.8 * 100) / 100);
  const r = (await off.post("/api/pensions/runs", { period: P(3) })).body;
  await hq.post(`/api/pensions/runs/${r.id}/approve`);
  const paidMonths = (await q("SELECT COUNT(*)::int AS n FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id AND r.status = 'APPROVED' JOIN pensioners p ON p.id = l.pensioner_id WHERE p.pension_no = $1 AND l.included", [pn]))[0].n;
  assert.equal((await off.post(`/api/pensions/pensioners/${pn}/finalise`, { reason: "short" })).body.error, "pension.reason_required");
  const f = (await off.post(`/api/pensions/pensioners/${pn}/finalise`, { reason: "Service record from the Ministry of Education received" })).body;
  assert.equal(f.from, P(4));
  assert.equal(f.arrears, Math.round(paidMonths * (k - before.amount) * 100) / 100);
  const after = (await off.get(`/api/pensions/pensioners/${pn}`)).body;
  assert.equal(after.provisional, false);
  assert.deepEqual(after.lumpSums.map((l: any) => l.kind).sort(), ["ARREARS", "GRATUITY"]);
  const r4 = (await off.post("/api/pensions/runs", { period: P(4) })).body;
  const line = (await off.get(`/api/pensions/runs/${r4.id}`)).body.lines.find((l: any) => l.pension_no === pn);
  assert.equal(line.pension, k);
  assert.ok(line.lump_sums >= f.arrears);
});

test("a death stops the pension, turns later payments into an overpayment; survivor, refund and write-off", async () => {
  const off = await app.as("pension.mof"), hq = await app.as("treasury.hq");
  const pn = await pnOf("EMP-90001");
  // the death in February is reported after the February and March runs were paid
  const d = (await off.post(`/api/pensions/pensioners/${pn}/death`, { deathDate: `${P(2)}-10`, certificate: "DC-2219-44" })).body;
  assert.ok(d.overpaid > 0 && d.overpayment, JSON.stringify(d));
  const r = (await off.post("/api/pensions/runs", { period: P(5) })).body;
  assert.equal((await off.get(`/api/pensions/runs/${r.id}`)).body.lines.some((l: any) => l.pension_no === pn), false, "no longer paid");
  const s = await (await app.as("hr.mof")).post("/api/pensions/cases", { kind: "SURVIVOR", deceasedPensionNo: pn, beneficiaryName: "فاطمة السباعي", beneficiaryNationalId: "01020304050",
    relationship: "Widow", effectiveDate: `${P(3)}-01`, payMethod: "CASH", disbursementCentre: "Damascus Health Directorate – pay office" });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const deceasedAmount = (await off.get(`/api/pensions/pensioners/${pn}`)).body.amount;
  assert.equal(s.body.monthly, Math.round(deceasedAmount * 0.5 * 100) / 100);
  assert.equal((await off.post(`/api/pensions/overpayments/${d.overpayment}/refund`, { amount: d.overpaid + 1, reference: "Estate refund" })).body.error, "pension.more_than_owed");
  assert.equal((await off.post(`/api/pensions/overpayments/${d.overpayment}/refund`, { amount: 100_000, reference: "Estate refund receipt 77" })).status, 200);
  assert.equal((await off.post(`/api/pensions/overpayments/${d.overpayment}/write-off`, { reason: "Estate has no further assets after probate" })).status, 403);
  assert.equal((await hq.post(`/api/pensions/overpayments/${d.overpayment}/write-off`, { reason: "Estate has no further assets after probate" })).status, 200);
  const owed = await q("SELECT SUM(debit - credit)::float8 AS n FROM ledger_entries WHERE account = 'REC:PENSION_OVERPAYMENTS' AND source_ref = $1", [d.overpayment]);
  assert.equal(Math.round(owed[0].n * 100), 0, "nothing left owed in the books");
});

test("forecast and reports for budget planning and audit", async () => {
  const off = await app.as("pension.mof");
  const f = (await off.get("/api/pensions/forecast?years=5")).body;
  assert.equal(f.years.length, 5);
  assert.ok(f.years.every((y: any) => y.total >= y.existing) && /No mortality/.test(f.method));
  assert.ok(f.years.some((y: any) => y.newRetirees > 0));
  const rep = (await off.get(`/api/pensions/report?from=${P(1)}&to=${P(12)}`)).body;
  assert.ok(rep.byMonth.length >= 2 && rep.byKind.length >= 1 && rep.byChannel.length >= 1);
  assert.equal((await (await app.as("su.health")).get("/api/pensions/pensioners")).status, 403);
});
