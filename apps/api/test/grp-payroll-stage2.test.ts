/**
 * GRP 8 – payroll, stage 2: reference data, the consistency check that stops a run, several
 * runs in a month (by spending unit or chosen employees), pro-rated pay for contract ends and
 * leavers with the alert raised in advance, variations for a group, the changes since the last
 * run, period reports, variance, wage-bill analysis, compensation models, simulations,
 * salary increase sessions, manpower ceilings and printed reports.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { daysPaid } from "../src/modules/payroll/payroll.service.js";
import { runHrAlerts } from "../src/modules/payroll/payroll.more.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const Y = new Date().getFullYear();
const P = (m: number) => `${Y}-${String(m).padStart(2, "0")}`;
const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
async function pdf(path: string, user: string) {
  const t = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
  const r = await fetch(app.base + path, { headers: { authorization: `Bearer ${t}` } });
  return { status: r.status, type: r.headers.get("content-type"), code: r.headers.get("x-zc-verify-code"), body: Buffer.from(await r.arrayBuffer()) };
}

test("reference data in one place; disbursement centres and leave codes are maintained by MoF HR", async () => {
  const hr = await app.as("hr.mof");
  const ref = (await hr.get("/api/payroll/reference")).body;
  for (const k of ["positionControls", "jobs", "statusCodes", "elements", "payMethods", "institutions", "centres", "treasuryOffices", "leaveTypes", "calendar", "payScales"]) assert.ok(ref[k]?.length, k);
  assert.deepEqual(ref.payMethods.map((m: any) => m.code), ["01", "02", "03"]);
  assert.ok(ref.centres.find((c: any) => c.code === "DC-DAM-HLT").treasury_office === "RTO-DAM");
  assert.equal((await (await app.as("hr.health")).post("/api/payroll/centres", { code: "DC-X", nameEn: "x" })).status, 403);
  assert.equal((await hr.post("/api/payroll/centres", { code: "DC-HOM-HLT", nameEn: "Homs pay office", nameAr: "مكتب صرف حمص", nameFr: "Bureau de paie de Homs", address: "Homs, sample address", treasuryOffice: "RTO-DAM", governorate: "HMS" })).status, 200);
  assert.equal((await hr.post("/api/payroll/centres", { code: "DC-DAM-HLT", nameEn: "x1", nameAr: "س١", nameFr: "x1", address: "Damascus", active: false })).body.error, "payroll.centre_in_use");
  assert.equal((await hr.post("/api/payroll/leave-types", { code: "STUDY", nameEn: "Study leave", nameAr: "إجازة دراسية", nameFr: "Congé d’études", paid: false })).status, 200);
  assert.equal((await hr.post("/api/payroll/employees/EMP-00003/pay-details", { payMethod: "CASH", disbursementCentre: "Somewhere" })).body.error, "payroll.centre_required");
});

test("the consistency check reports, and stops the run when essential data is missing; printed as a hard copy", async () => {
  const hr = await app.as("hr.mof");
  const ok = (await hr.get(`/api/payroll/consistency?ministryId=MIN-0203&period=${P(2)}`)).body;
  assert.equal(ok.ok, true, JSON.stringify(ok.findings.filter((f: any) => f.severity === "BLOCKING")));
  assert.ok(ok.employees > 10);
  // an employee paid above the range of the grade is reported
  await q("UPDATE payroll_employees SET monthly_gross = 9000000 WHERE employee_no = 'EMP-00005'");
  const w = (await hr.get(`/api/payroll/consistency?ministryId=MIN-0203&period=${P(2)}`)).body;
  assert.ok(w.findings.some((f: any) => f.check === "PAY_OUT_OF_SCALE" && f.employee_no === "EMP-00005"));
  await q("UPDATE payroll_employees SET monthly_gross = 1000000 WHERE employee_no = 'EMP-00005'");
  // a deduction whose payee account is invalid is essential data: the run is refused
  await q("UPDATE pay_elements SET payee_iban = 'SY00BAD' WHERE code = 'UNION'");
  const bad = (await hr.get(`/api/payroll/consistency?ministryId=MIN-0203&period=${P(2)}`)).body;
  assert.equal(bad.ok, false);
  assert.ok(bad.findings.some((f: any) => f.check === "PAYEE_INVALID" && f.severity === "BLOCKING"));
  const refused = await hr.post("/api/payroll/runs", { period: P(2), ministryId: "MIN-0203" });
  assert.equal(refused.body.error, "payroll.consistency_failed");
  const printed = await pdf(`/api/payroll/print/consistency?ministryId=MIN-0203&period=${P(2)}&lang=en`, "hr.mof");
  assert.equal(printed.status, 200);
  assert.equal(printed.type, "application/pdf");
  assert.match(printed.code!, /^[0-9A-F]{5}-[0-9A-F]{5}$/);
  await q("UPDATE pay_elements SET payee_iban = (SELECT payee_iban FROM pay_elements WHERE code = 'SOCIAL_EE') WHERE code = 'UNION'");
  assert.equal((await hr.get(`/api/payroll/consistency?ministryId=MIN-0203&period=${P(2)}`)).body.ok, true);
});

test("several runs in a month when the calendar allows: by spending unit or chosen employees; a later run pays only those not yet paid", async () => {
  const hr = await app.as("hr.mof"), hq = await app.as("treasury.hq");
  const period = P(3);
  const scoped = await hr.post("/api/payroll/runs", { period, ministryId: "MIN-0203", scope: "EMPLOYEES", employees: ["EMP-00001", "EMP-00003"] });
  assert.equal(scoped.status, 200, JSON.stringify(scoped.body));
  assert.equal(scoped.body.runNo, 1);
  const lines1 = (await hr.get(`/api/payroll/runs/${scoped.body.id}`)).body.lines;
  assert.deepEqual(lines1.map((l: any) => l.employee_no).sort(), ["EMP-00001", "EMP-00003"]);
  assert.equal((await hq.post(`/api/payroll/runs/${scoped.body.id}/approve`)).status, 200);
  assert.equal((await hr.post("/api/payroll/runs", { period, ministryId: "MIN-0203", runNo: 2 })).body.error, "payroll.run_not_in_calendar");
  assert.equal((await hr.post(`/api/payroll/calendar/${period}/runs`, { runsAllowed: 2, reason: "short" })).body.error, "payroll.reason_required");
  assert.equal((await hr.post(`/api/payroll/calendar/${period}/runs`, { runsAllowed: 2, reason: "Second run for the rest of the ministry" })).status, 200);
  assert.equal((await hr.post("/api/payroll/runs", { period, ministryId: "MIN-0203", scope: "UNITS", units: ["SU-0410-05"], runNo: 2 })).body.error, "payroll.unit_not_in_ministry");
  const second = await hr.post("/api/payroll/runs", { period, ministryId: "MIN-0203", runNo: 2, scope: "UNITS", units: ["SU-0203-01"] });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const lines2 = (await hr.get(`/api/payroll/runs/${second.body.id}`)).body.lines;
  assert.ok(lines2.length > 5 && !lines2.some((l: any) => ["EMP-00001", "EMP-00003"].includes(l.employee_no)), "those paid in run 1 are not paid again");
  const a2 = await hq.post(`/api/payroll/runs/${second.body.id}/approve`);
  assert.equal(a2.body.journal, `PRL-${period}-MIN-0203-R2`);
  assert.equal((await hr.post("/api/payroll/runs", { period, ministryId: "MIN-0203" })).body.error, "payroll.already_approved");
});

test("contract ends are raised before the next run and paid pro rata; leavers are paid to their last day", async () => {
  const hr = await app.as("hr.health");
  const t = new Date(); t.setUTCDate(t.getUTCDate() + 10);
  const end = t.toISOString().slice(0, 10);
  await q("UPDATE payroll_employees SET employment_type = 'CONTRACT', contract_end = $1 WHERE employee_no = 'EMP-00007'", [end]);
  const alerts = (await hr.get("/api/payroll/alerts/contract-end")).body;
  const a = alerts.find((x: any) => x.employee_no === "EMP-00007");
  assert.ok(a, "raised in advance");
  assert.equal(a.daysPaidInLastMonth, Number(end.slice(8, 10)));
  const first = await runHrAlerts(), again = await runHrAlerts();
  assert.ok(first.sent >= 1);
  assert.equal(again.sent, 0, "once per employee and date");
  assert.ok((await q("SELECT 1 FROM notifications WHERE key = 'payroll.contract_end' AND params->>'employee' = 'EMP-00007'")).length >= 1);
  // the run of the month the contract ends pays the days up to the end
  const period = end.slice(0, 7);
  await q("INSERT INTO payroll_calendar (period, cutoff_date, pay_date, updated_by) VALUES ($1, $2, $3, 'test') ON CONFLICT DO NOTHING", [period, `${period}-20`, `${period}-25`]);
  const run = (await (await app.as("hr.mof")).post("/api/payroll/runs", { period, ministryId: "MIN-0203", scope: "EMPLOYEES", employees: ["EMP-00007"], runNo: 1 })).body;
  const line = (await (await app.as("hr.mof")).get(`/api/payroll/runs/${run.id}`)).body.lines[0];
  const dp = daysPaid(period, { contract_end: end });
  assert.equal(line.days_paid, dp.days);
  assert.equal(line.days_in_period, dp.dim);
  // a contract that ended before the month is not paid
  await q("UPDATE payroll_employees SET contract_end = $1 WHERE employee_no = 'EMP-00007'", [`${Y - 1}-12-31`]);
  const r2 = (await (await app.as("hr.mof")).post("/api/payroll/runs", { period, ministryId: "MIN-0203", scope: "EMPLOYEES", employees: ["EMP-00007"], runNo: 1 })).body;
  assert.equal((await (await app.as("hr.mof")).get(`/api/payroll/runs/${r2.id}`)).body.lines[0].exclusion, "CONTRACT_ENDED");
});

test("a variation for a group of employees is approved together by the ministry and paid in the run", async () => {
  const hr = await app.as("hr.health"), min = await app.as("min.health");
  const period = P(4);
  const b = await hr.post("/api/payroll/variation-batches", { period, ministryId: "MIN-0203", element: "COLA", method: "AMOUNT", value: 12_500, criteria: { units: ["SU-0203-01"] }, reason: "Winter heating support, decision 7" });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.ok(b.body.employees > 5);
  assert.equal(b.body.total, b.body.employees * 12_500);
  assert.equal((await hr.post("/api/payroll/variation-batches", { period, ministryId: "MIN-0410", element: "COLA", method: "AMOUNT", value: 1, criteria: {}, reason: "Not my ministry at all" })).status, 403);
  assert.equal((await min.post(`/api/payroll/variation-batches/${b.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM payroll_variations WHERE batch_id = $1 AND status = 'APPROVED'", [b.body.id]))[0].n, b.body.employees);
  const run = (await (await app.as("hr.mof")).post("/api/payroll/runs", { period, ministryId: "MIN-0203" })).body;
  const slip = (await (await app.as("hr.mof")).get(`/api/payroll/runs/${run.id}/employees/EMP-00003`)).body;
  assert.equal(slip.items.find((i: any) => i.element === "COLA").amount, 75_000 + 12_500);
});

test("the Treasury reviews every change since the last run, on screen and printed", async () => {
  const hr = await app.as("hr.mof"), hq = await app.as("treasury.hq");
  await hr.post("/api/payroll/elements/UNION/rates", { effectiveFrom: `${Y + 1}-01-01`, amount: 2_000, note: "New union dues" });
  await (await app.as("hr.health")).post("/api/payroll/employees/EMP-00011/pay-details", { payMethod: "CASH", disbursementCentre: "DC-DAM-HLT", chargeableServices: true });
  const ch = (await hq.get("/api/payroll/changes?ministryId=MIN-0203")).body;
  assert.ok(ch.lastRun, "measured from the last approved run");
  assert.ok(ch.changes.some((c: any) => c.action === "pay_element.rate" && c.level === "REFERENCE" && c.actor === "hr.mof"));
  assert.ok(ch.changes.some((c: any) => c.action === "employee.pay_details" && c.employee_no === "EMP-00011"));
  assert.ok(!(await (await app.as("hr.mof")).get("/api/payroll/changes?ministryId=MIN-0410")).body.changes.some((c: any) => c.employee_no === "EMP-00011"));
  assert.equal((await pdf("/api/payroll/print/changes?ministryId=MIN-0203&lang=ar", "treasury.hq")).status, 200);
});

test("reports by pay period, disbursement centres, cost codes and the month-on-month variance", async () => {
  const hr = await app.as("hr.mof");
  const pay = (await hr.get(`/api/payroll/reports/pay-by-period?from=${P(1)}&to=${P(12)}&ministries=MIN-0203`)).body;
  assert.ok(pay.some((r: any) => r.element === "BASIC" && r.period === P(3)) && pay.every((r: any) => r.ministry_id === "MIN-0203"));
  const ded = (await hr.get(`/api/payroll/reports/deductions-by-period?from=${P(1)}&to=${P(12)}`)).body;
  assert.ok(ded.some((r: any) => r.element === "SOCIAL_EE") && ded.some((r: any) => r.element === "TAX"));
  const centres = (await hr.get("/api/payroll/reports/centres")).body;
  assert.ok(centres.find((c: any) => c.code === "DC-DAM-HLT").employees >= 1);
  const codes = (await hr.get(`/api/payroll/reports/cost-codes?year=${Y}`)).body;
  assert.ok(codes.some((c: any) => c.economic === "2111" && c.ministry_id === "MIN-0203"));
  const run = (await q("SELECT id FROM payroll_runs WHERE period = $1 AND ministry_id = 'MIN-0203' AND run_no = 2", [P(3)]))[0];
  const v = (await hr.get(`/api/payroll/runs/${run.id}/variance`)).body;
  assert.ok(Array.isArray(v.lines) && v.period === P(3));
});

test("wage-bill analysis, compensation models and simulations saved and compared", async () => {
  const hr = await app.as("hr.mof"), bd = await app.as("budget.mof");
  const wb = (await bd.get(`/api/payroll/analysis/wage-bill?from=${P(1)}&to=${P(12)}&groupBy=category`)).body;
  assert.ok(wb.rows.length && wb.total > 0);
  assert.equal(Math.round(wb.rows.reduce((s: number, r: any) => s + r.share, 0)), 100);
  assert.equal((await bd.get(`/api/payroll/analysis/wage-bill?from=${P(1)}&to=${P(12)}&groupBy=shoe_size`)).body.error, "payroll.invalid_group");
  // a model: two elements assigned together
  assert.equal((await hr.post("/api/payroll/models", { code: "ICU-NURSE", nameEn: "ICU nurse", nameAr: "ممرض عناية", nameFr: "Infirmier USI", elements: [{ element: "REMOTE", rate: 0.05 }, { element: "UNION" }] })).status, 200);
  const ap = (await hr.post("/api/payroll/models/ICU-NURSE/apply", { fromPeriod: P(6), criteria: { employees: ["EMP-00002", "EMP-00004"] } })).body;
  assert.ok(ap.assigned >= 2, JSON.stringify(ap));
  assert.ok((await q("SELECT 1 FROM employee_pay_elements WHERE model = 'ICU-NURSE' AND employee_no = 'EMP-00002'")).length);
  // simulations
  const base = (await bd.post("/api/payroll/simulations", { basePeriod: P(6), assumptions: {} })).body;
  assert.equal(base.delta.annualCost, 0);
  const s1 = (await bd.post("/api/payroll/simulations", { name: "Ten per cent for all", basePeriod: P(6), assumptions: { globalPct: 0.10 }, save: true })).body;
  assert.ok(s1.saved && s1.delta.pct > 5 && s1.delta.pct < 12, JSON.stringify(s1.delta));
  const s2 = (await bd.post("/api/payroll/simulations", { name: "More staff in category C", basePeriod: P(6), assumptions: { headcount: [{ category: "C", count: 10 }], elements: [{ action: "REMOVE", element: "COLA" }] }, save: true })).body;
  assert.equal(s2.delta.employees, 10);
  const cmp = (await bd.get(`/api/payroll/simulations/compare?ids=${s1.id},${s2.id}`)).body;
  assert.equal(cmp.simulations.length, 2);
  assert.ok(cmp.byCategory.some((r: any) => r.category === "C" && r[s1.ref] > 0 && r[s2.ref] > 0));
  assert.equal((await bd.post("/api/payroll/simulations", { basePeriod: P(6), assumptions: { globalPct: 99 } })).body.error, "payroll.invalid_assumptions");
});

test("a salary increase session goes through its workflow with deadlines, then raises salaries and scales", async () => {
  const hr = await app.as("hr.mof"), bd = await app.as("budget.mof"), hq = await app.as("treasury.hq");
  const cur = new Date().toISOString().slice(0, 7);
  // an employee paid within the range of the grade
  const before = (await q(`SELECT e.employee_no AS no, e.monthly_gross::float8 AS g, e.grade FROM payroll_employees e JOIN hr_grades g ON g.code = e.grade
                            WHERE e.active AND e.monthly_gross <= g.max_gross ORDER BY e.employee_no LIMIT 1`))[0];
  const gmax = (await q("SELECT max_gross::float8 AS m FROM hr_grades WHERE code = $1", [before.grade]))[0].m;
  const s = (await hr.post("/api/payroll/increases", { title: "Cost-of-living increase", effectivePeriod: cur, rule: { pct: 0.05, raiseScales: true } })).body;
  assert.ok(s.employees > 20 && s.monthlyCost > 0, JSON.stringify(s));
  assert.equal((await bd.post(`/api/payroll/increases/${s.id}/step`, { step: "COST", note: "Before submission" })).body.error, "payroll.wrong_step");
  const sub = (await hr.post(`/api/payroll/increases/${s.id}/step`, { step: "SUBMIT" })).body;
  assert.ok(sub.due, "the next step has a deadline");
  assert.equal((await bd.post(`/api/payroll/increases/${s.id}/step`, { step: "COST" })).body.error, "payroll.costing_note_required");
  assert.equal((await bd.post(`/api/payroll/increases/${s.id}/step`, { step: "COST", note: "Affordable within chapter 21 for the year" })).body.status, "COSTED");
  assert.equal((await hr.post(`/api/payroll/increases/${s.id}/step`, { step: "APPROVE" })).status, 403);
  assert.equal((await hq.post(`/api/payroll/increases/${s.id}/step`, { step: "APPROVE", note: "Approved" })).body.status, "APPROVED");
  const applied = (await hr.post(`/api/payroll/increases/${s.id}/step`, { step: "APPLY" })).body;
  assert.equal(applied.status, "APPLIED", JSON.stringify(applied));
  const after = (await q("SELECT monthly_gross::float8 AS g FROM payroll_employees WHERE employee_no = $1", [before.no]))[0].g;
  assert.equal(after, Math.round(before.g * 1.05 * 100) / 100);
  assert.equal((await q("SELECT max_gross::float8 AS m FROM hr_grades WHERE code = $1", [before.grade]))[0].m, Math.round(gmax * 1.05 * 100) / 100);
  assert.ok((await q("SELECT 1 FROM hr_record_changes WHERE employee_no = $1 AND field = 'monthlyGross' AND reason LIKE $2", [before.no, `%${s.ref}%`])).length);
  const list = (await hr.get("/api/payroll/increases")).body.find((x: any) => x.id === s.id);
  assert.deepEqual(list.steps.map((x: any) => x.step), ["SUBMIT", "COST", "APPROVE", "APPLY"]);
  assert.ok(list.steps.find((x: any) => x.step === "APPROVE").signature, "approval is signed");
});

test("positions: manpower ceiling, reclassification and abolition", async () => {
  const hr = await app.as("hr.mof");
  const c = (await hr.get("/api/hr/ceilings")).body.find((x: any) => x.ministry_id === "MIN-0203");
  assert.ok(c.ceiling >= c.positions);
  assert.equal((await hr.post("/api/hr/ceilings", { ministryId: "MIN-0203", year: Y, ceiling: c.positions, reference: "Budget law" })).status, 200);
  const r = await hr.post("/api/hr/positions", { ministryId: "MIN-0203", titleEn: "Clerk", titleAr: "كاتب", titleFr: "Commis", grade: "2A" });
  assert.equal(r.body.error, "hr.ceiling_reached");
  assert.equal((await hr.post("/api/hr/positions/POS-0203-V02", { grade: "4A", titleEn: "Senior nurse" })).status, 200);
  assert.equal((await q("SELECT grade, title_en FROM hr_positions WHERE id = 'POS-0203-V02'"))[0].grade, "4A");
  assert.equal((await hr.post("/api/hr/positions/POS-0203-001/abolish", { reason: "Service merged with another unit" })).body.error, "hr.position_filled");
  assert.equal((await hr.post("/api/hr/positions/POS-0203-V02/abolish", { reason: "Service merged with another unit" })).status, 200);
  assert.ok(!(await hr.get("/api/hr/positions")).body.some((p: any) => p.id === "POS-0203-V02"));
  assert.equal((await hr.post("/api/hr/positions", { ministryId: "MIN-0203", titleEn: "Clerk", titleAr: "كاتب", titleFr: "Commis", grade: "2A" })).status, 200, "room again under the ceiling");
});

test("printed payroll reports: register with sub-totals, rejection, earnings statement and the cash pay sheet", async () => {
  const run = (await q("SELECT id FROM payroll_runs WHERE period = $1 AND ministry_id = 'MIN-0203' AND run_no = 2", [P(3)]))[0];
  for (const [path, user] of [
    [`/api/payroll/print/register?run=${run.id}&lang=ar`, "hr.mof"], [`/api/payroll/print/register?run=${run.id}&lang=fr`, "treasury.hq"],
    [`/api/payroll/print/rejection?run=${run.id}&lang=en`, "hr.mof"], [`/api/payroll/print/earnings?employee=EMP-00003&year=${Y}&lang=ar`, "hr.mof"],
  ]) {
    const r = await pdf(path, user);
    assert.equal(r.status, 200, `${path}: ${r.body.toString().slice(0, 200)}`);
    assert.equal(r.body.subarray(0, 5).toString(), "%PDF-");
  }
  const cash = (await (await app.as("treasury.hq")).get(`/api/payroll/runs/${run.id}`)).body.transfers.find((t: any) => t.kind === "CASH");
  assert.ok(cash);
  const sheet = (await (await app.as("treasury.hq")).get(`/api/payroll/transfers/${cash.id}/detail`)).body;
  assert.ok(sheet.every((r: any) => r.centre_name), "centre names on the sheet");
  assert.equal((await pdf(`/api/payroll/print/paysheet?transfer=${cash.id}&lang=ar`, "treasury.hq")).status, 200);
  assert.ok((await q("SELECT 1 FROM print_log WHERE form = 'payroll-register' AND object_id = $1", [String(run.id)])).length === 2, "each print logged, the second a copy");
});
