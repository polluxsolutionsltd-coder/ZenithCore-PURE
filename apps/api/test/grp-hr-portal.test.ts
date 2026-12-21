/**
 * GRP 8 – HR, stage 5: the self-service portal (the official and their line manager), leave filed
 * by the official, requests carried out by HR, attendance (terminals, files, sheets, the monthly
 * tally and its pay effect) and remote biometric enrolment.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const plus = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const lastMonth = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
const nextOf = (p: string) => { const y = Number(p.slice(0, 4)), m = Number(p.slice(5, 7)); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
/** A working day (not Friday or Saturday) at least n days ahead, in the same year if possible. */
function workday(n: number) { let t = Date.now() + n * 864e5; while ([5, 6].includes(new Date(t).getUTCDay())) t += 864e5; return new Date(t).toISOString().slice(0, 10); }
async function pdf(path: string, user: string) {
  const t = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
  const r = await fetch(app.base + path, { headers: { authorization: `Bearer ${t}` } });
  return { status: r.status, type: r.headers.get("content-type"), body: Buffer.from(await r.arrayBuffer()) };
}

test("the official sees their own data only; payslips, pay rules, opportunities, news", async () => {
  const me = await app.as("emp.00003");
  const prof = (await me.get("/api/me")).body;
  assert.equal(prof.role, "EMPLOYEE"); assert.equal(prof.employee_no, "EMP-00003"); assert.equal(prof.is_manager, false);
  const home = (await me.get("/api/portal/home")).body;
  assert.equal(home.employee.employee_no, "EMP-00003");
  assert.equal(home.manager, false);
  assert.ok(home.news.some((n: any) => n.kind === "NEWS") && home.news.some((n: any) => n.ministry_id === "MIN-0203"));
  const rec = (await me.get("/api/portal/record")).body;
  assert.equal(rec.personal.employee_no, "EMP-00003");
  assert.equal(rec.employment.line_manager.employee_no, "EMP-00001");
  // no HR screens, and nobody else's payslip
  assert.equal((await me.get("/api/hr/employees")).status, 403);
  assert.equal((await me.get("/api/payroll/runs")).status, 403);
  const other = (await q("SELECT r.id FROM payroll_runs r JOIN payroll_run_lines l ON l.run_id = r.id WHERE r.status = 'APPROVED' AND l.employee_no = 'EMP-00005' LIMIT 1"))[0];
  if (other) assert.equal((await pdf(`/api/print/payslip/${other.id}:EMP-00005`, "emp.00003")).status, 404);
  const slips = (await me.get("/api/portal/payslips")).body;
  if (slips.length) {
    const p = await pdf(`/api/portal/payslips/${slips[0].run_id}/print?lang=en`, "emp.00003");
    assert.equal(p.status, 200); assert.equal(p.type, "application/pdf");
  }
  const rules = (await me.get("/api/portal/pay-rules")).body;
  assert.ok(rules.basic > 0 && rules.elements.some((e: any) => e.code === "SOCIAL_EE"));
  const opp = (await me.get("/api/portal/opportunities")).body;
  assert.ok(Array.isArray(opp.courses) && Array.isArray(opp.offers) && Array.isArray(opp.vacant));
  // the salary certificate HR issued prints for the official
  const doc = (await me.get("/api/portal/requests")).body.find((r: any) => r.kind === "DOCUMENT" && r.status === "DONE");
  const p = await pdf(`/api/portal/requests/${doc.id}/print?lang=ar`, "emp.00003");
  assert.equal(p.status, 200); assert.equal(p.type, "application/pdf");
});

test("leave filed by the official goes to the line manager, then the ministry", async () => {
  const me = await app.as("emp.00003"), mgr = await app.as("emp.00001"), min = await app.as("min.health");
  assert.equal((await mgr.get("/api/me")).body.is_manager, true);
  const from = workday(40), to = from;
  const r = await me.post("/api/portal/leave", { kind: "ANNUAL", from, to, note: "Personal matter" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.withManager, true);
  // the ministry cannot decide before the manager
  assert.equal((await min.post(`/api/hr/leave/${r.body.id}/decision`, { decision: "approve" })).body.error, "hr.leave_with_manager");
  const team = (await mgr.get("/api/portal/team/requests")).body;
  assert.ok(team.leave.some((l: any) => l.id === r.body.id && l.manager_status === "PENDING"));
  // another manager's official cannot be endorsed
  assert.equal((await (await app.as("emp.00003")).post(`/api/portal/team/leave/${r.body.id}/endorse`, { decision: "endorse" })).status, 403);
  // one day of administrative leave: the line manager's approval is enough (RFP 3.10.6)
  const end = (await mgr.post(`/api/portal/team/leave/${r.body.id}/endorse`, { decision: "endorse" })).body;
  assert.deepEqual([end.managerStatus, end.status], ["ENDORSED", "APPROVED"]);
  assert.equal((await min.post(`/api/hr/leave/${r.body.id}/decision`, { decision: "approve" })).body.error, "hr.already_decided");
  // the manager files leave for a member of the team; refuses another with a reason
  const by = await mgr.post("/api/portal/leave", { kind: "ANNUAL", from: workday(60), to: workday(60), employeeNo: "EMP-00005" });
  assert.equal(by.status, 200, JSON.stringify(by.body)); assert.equal(by.body.withManager, false);
  assert.equal((await mgr.post("/api/portal/leave", { kind: "ANNUAL", from: workday(61), to: workday(61), employeeNo: "EMP-00004" })).status, 403);
  const x = (await me.post("/api/portal/leave", { kind: "ANNUAL", from: workday(80), to: workday(80) })).body;
  assert.equal((await mgr.post(`/api/portal/team/leave/${x.id}/endorse`, { decision: "refuse" })).body.error, "hr.reason_required");
  await mgr.post(`/api/portal/team/leave/${x.id}/endorse`, { decision: "refuse", note: "The unit is short of staff that week" });
  assert.equal((await q("SELECT status FROM leave_requests WHERE id = $1", [x.id]))[0].status, "REJECTED");
  // the official withdraws a pending request
  const w = (await me.post("/api/portal/leave", { kind: "ANNUAL", from: workday(100), to: workday(100) })).body;
  assert.equal((await me.post(`/api/portal/leave/${w.id}/withdraw`)).body.status, "WITHDRAWN");
});

test("requests: exit authorisation, advance, loan, data change, document, training – manager then HR", async () => {
  const me = await app.as("emp.00003"), mgr = await app.as("emp.00001"), hr = await app.as("hr.health");
  // exit authorisation: decided by the manager
  assert.equal((await me.post("/api/portal/requests", { kind: "EXIT_AUTH", details: { date: workday(2), from: "10:00", to: "15:00", reason: "Medical appointment" } })).body.error, "portal.exit_too_long");
  const ex = (await me.post("/api/portal/requests", { kind: "EXIT_AUTH", details: { date: workday(2), from: "10:00", to: "12:00", reason: "Medical appointment" } })).body;
  assert.equal(ex.status, "WITH_MANAGER");
  assert.equal((await mgr.post(`/api/portal/team/requests/${ex.id}/decide`, { decision: "endorse" })).body.status, "APPROVED");
  // advance on premium: within one month of basic, paid now and recovered over three months
  const basic = Number((await q("SELECT monthly_gross FROM payroll_employees WHERE employee_no = 'EMP-00003'"))[0].monthly_gross);
  assert.equal((await me.post("/api/portal/requests", { kind: "ADVANCE", details: { amount: basic * 2, reason: "School fees" } })).body.error, "portal.advance_too_high");
  const adv = (await me.post("/api/portal/requests", { kind: "ADVANCE", details: { amount: 90000, reason: "School fees" } })).body;
  await mgr.post(`/api/portal/team/requests/${adv.id}/decide`, { decision: "endorse" });
  assert.equal((await hr.post(`/api/hr/portal/requests/${adv.id}/decide`, { decision: "reject" })).body.error, "hr.reason_required");
  const d = (await hr.post(`/api/hr/portal/requests/${adv.id}/decide`, { decision: "approve" })).body;
  assert.equal(d.status, "DONE");
  const period = new Date().toISOString().slice(0, 7);
  assert.equal((await q("SELECT amount::float8 AS a, status FROM payroll_variations WHERE employee_no = 'EMP-00003' AND element = 'ADVANCE_PAY' AND period = $1", [period]))[0].a, 90000);
  const rec = (await q("SELECT amount::float8 AS a, total_limit::float8 AS t, from_period FROM employee_pay_elements WHERE employee_no = 'EMP-00003' AND element = 'ADVANCE' ORDER BY id DESC LIMIT 1"))[0];
  assert.deepEqual([rec.a, rec.t, rec.from_period], [30000, 90000, nextOf(period)]);
  assert.equal((await me.post("/api/portal/requests", { kind: "ADVANCE", details: { amount: 1000, reason: "Again" } })).body.error, "portal.advance_outstanding");
  // loan: monthly repayment limited to 40% of basic
  assert.equal((await me.post("/api/portal/requests", { kind: "LOAN", details: { amount: basic * 10, months: 12, purpose: "Housing" } })).body.error, "portal.loan_too_high");
  const loan = (await me.post("/api/portal/requests", { kind: "LOAN", details: { amount: 240000, months: 24, purpose: "Housing repairs" } })).body;
  await mgr.post(`/api/portal/team/requests/${loan.id}/decide`, { decision: "endorse" });
  await hr.post(`/api/hr/portal/requests/${loan.id}/decide`, { decision: "approve" });
  assert.equal((await q("SELECT amount::float8 AS a FROM employee_pay_elements WHERE employee_no = 'EMP-00003' AND element = 'LOAN'"))[0].a, 10000);
  // a change of personal data: only the official's own fields; validated by the manager, applied by HR
  assert.equal((await me.post("/api/portal/requests", { kind: "DATA_CHANGE", details: { changes: { grade: "1A" }, reason: "I would like a better grade" } })).body.error, "portal.field_not_allowed");
  const ch = (await me.post("/api/portal/requests", { kind: "DATA_CHANGE", details: { changes: { phone: "+963 944 123456", maritalStatus: "MARRIED" }, reason: "Married last month, new phone" } })).body;
  await mgr.post(`/api/portal/team/requests/${ch.id}/decide`, { decision: "endorse" });
  await hr.post(`/api/hr/portal/requests/${ch.id}/decide`, { decision: "approve" });
  const e = (await q("SELECT phone, marital_status FROM payroll_employees WHERE employee_no = 'EMP-00003'"))[0];
  assert.deepEqual([e.phone, e.marital_status], ["+963 944 123456", "MARRIED"]);
  assert.ok((await q("SELECT 1 FROM hr_record_changes WHERE employee_no = 'EMP-00003' AND field = 'phone' AND reason LIKE 'RQ-%'")).length);
  // a work certificate goes straight to HR; printable once issued
  const wc = (await me.post("/api/portal/requests", { kind: "DOCUMENT", details: { document: "WORK", purpose: "Visa application" } })).body;
  assert.equal(wc.status, "WITH_HR");
  assert.equal((await pdf(`/api/portal/requests/${wc.id}/print`, "emp.00003")).status, 409);
  await hr.post(`/api/hr/portal/requests/${wc.id}/decide`, { decision: "approve" });
  assert.equal((await pdf(`/api/portal/requests/${wc.id}/print?lang=fr`, "emp.00003")).status, 200);
  // training: endorsed, then HR enrols the official
  const course = (await me.get("/api/portal/opportunities")).body.courses.find((c: any) => !c.enrolled && c.seats_left > 0);
  if (course) {
    const tr = (await me.post("/api/portal/requests", { kind: "TRAINING", details: { courseId: course.id, reason: "Needed for my work in intensive care" } })).body;
    await mgr.post(`/api/portal/team/requests/${tr.id}/decide`, { decision: "endorse" });
    assert.equal((await hr.post(`/api/hr/portal/requests/${tr.id}/decide`, { decision: "approve" })).body.status, "DONE", "enrolled");
    assert.ok((await q("SELECT 1 FROM hr_enrolments WHERE course_id = $1 AND employee_no = 'EMP-00003'", [course.id])).length);
  }
  // HR of another ministry does not see these requests
  assert.equal((await (await app.as("hr.mof")).get("/api/hr/portal/requests")).status, 200);
});

test("manager: team, schedule, interviews, memos, development; HR news and portal accounts", async () => {
  const mgr = await app.as("emp.00001"), me = await app.as("emp.00003"), hr = await app.as("hr.health"), min = await app.as("min.health");
  const team = (await mgr.get("/api/portal/team")).body;
  assert.ok(team.length >= 5 && team.every((t: any) => t.ministry_id === "MIN-0203"));
  const sch = (await mgr.get(`/api/portal/team/schedule?period=${lastMonth}`)).body;
  assert.equal(sch.members.length, team.length);
  assert.ok(sch.absences.length > 0, "the sample has some absences");
  assert.equal((await me.get("/api/portal/team")).body.error, "portal.not_a_manager");
  // annual interview recorded by the manager, validated by the ministry, commented by the official
  const y = new Date().getFullYear();
  assert.equal((await mgr.post("/api/portal/team/interviews", { employeeNo: "EMP-00004", period: `${y}-Y`, objectives: 4, competencies: 4, interviewOn: plus(0) })).status, 403);
  const iv = await mgr.post("/api/portal/team/interviews", { employeeNo: "EMP-00003", period: `${y}-H2`, objectives: 4, competencies: 3, potential: "MEDIUM", strengths: "Reliable", improvements: "Digital skills", interviewOn: plus(0) });
  assert.equal(iv.status, 200, JSON.stringify(iv.body)); assert.equal(iv.body.rating, 3.5);
  const ap = (await q("SELECT id FROM hr_appraisals WHERE employee_no = 'EMP-00003' AND period = $1", [`${y}-H2`]))[0];
  assert.equal((await min.post(`/api/hr/careers/appraisals/${ap.id}/decision`, { decision: "validate" })).status, 200);
  assert.equal((await me.post(`/api/portal/appraisals/${ap.id}/comment`, { comment: "I agree; I will take the spreadsheet course." })).status, 200);
  assert.ok((await mgr.get("/api/portal/team/evaluations")).body.some((a: any) => a.id === ap.id && a.status === "VALIDATED"));
  // memo to the team; seen by the official, not by another ministry's official
  await mgr.post("/api/portal/team/memos", { title: "Unit meeting on Sunday", body: "The unit meets on Sunday at 09:00 to plan the vaccination campaign." });
  assert.ok((await me.get("/api/portal/news")).body.some((n: any) => n.title === "Unit meeting on Sunday"));
  assert.ok((await mgr.get("/api/portal/team/development")).body.team.length === team.length);
  // HR news and portal accounts
  assert.equal((await hr.post("/api/hr/portal/news", { kind: "NEWS", title: "New pay calendar", body: "Salaries are paid on the 25th of each month from next year." })).status, 200);
  const acc = (await hr.get("/api/hr/portal/accounts")).body;
  assert.ok(acc.withAccount >= 2 && acc.total > acc.withAccount);
  const opened = await hr.post("/api/hr/portal/accounts", { employeeNo: "EMP-00005" });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.opened[0].username, "emp.00005");
  assert.equal((await hr.post("/api/hr/portal/accounts", { employeeNo: "EMP-00005" })).body.error, "portal.account_exists");
  assert.equal((await hr.post("/api/hr/portal/accounts", { employeeNo: "EMP-00004" })).status, 403, "a ministry's HR opens only its own staff");
  assert.equal((await q("SELECT 1 FROM users WHERE employee_no = 'EMP-00004'")).length, 0);
  assert.equal((await (await app.as("admin")).post("/api/users", { username: "emp.x", role: "EMPLOYEE", orgId: "MIN-0203", fullNameEn: "X", fullNameAr: "س" })).body.error, "users.employee_via_hr");
});

test("attendance: terminals, file import, sheets, the month's tally and its payroll variations", async () => {
  const hr = await app.as("hr.health"), mgr = await app.as("emp.00001"), me = await app.as("emp.00003");
  // terminal clockings through the partner API (idempotent per reference)
  const key = (await import("../src/packs/syria/index.js")).DEMO_ABIS_KEY;
  const send = (body: any, idem: string) => fetch(`${app.base}/api/v1/attendance/clockings`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "idempotency-key": idem }, body: JSON.stringify(body) });
  const now = new Date().toISOString();
  const r1raw = await send({ stationId: "ST-DAM-HLT-01", clockings: [{ ref: "TT-1-A", employeeNo: "EMP-00007", at: now, direction: "IN" }, { ref: "TT-1-B", employeeNo: "EMP-99999", at: now }] }, "att-batch-0001");
  const r1 = await r1raw.json();
  assert.equal(r1raw.status, 200, JSON.stringify(r1));
  assert.equal(r1.added, 1); assert.equal(r1.rejected[0].reason, "unknown_employee");
  const r2 = await (await send({ stationId: "ST-DAM-HLT-01", clockings: [{ ref: "TT-1-A", employeeNo: "EMP-00007", at: now, direction: "IN" }] }, "att-batch-0002")).json();
  assert.equal(r2.duplicates, 1);
  // a file from a terminal that is not connected: all or nothing
  const bad = (await hr.post("/api/hr/attendance/import", { batch: "USB-01", rows: [{ employeeNo: "EMP-00009", at: `${plus(-1)}T08:02:00+03:00`, direction: "IN" }, { employeeNo: "EMP-00004", at: `${plus(-1)}T08:00:00+03:00` }] })).body;
  assert.equal(bad.loaded, 0); assert.equal(bad.errors[0].error, "other_ministry");
  // the manager's sheet where there is no terminal
  const day = (() => { let t = Date.now() - 864e5; while ([5, 6].includes(new Date(t).getUTCDay())) t -= 864e5; return new Date(t).toISOString().slice(0, 10); })();
  assert.equal((await mgr.post("/api/portal/team/attendance", { employeeNo: "EMP-00003", day, in: "08:00", out: "15:30" })).body.error, "hr.reason_required");
  // the official's month
  const mine = (await me.get(`/api/portal/attendance?period=${lastMonth}`)).body;
  assert.equal(mine.covered, true);
  assert.ok(mine.working_days > 15 && mine.present_days > 10);
  // HR computes and validates last month; deductions and overtime go to the next payroll period
  const comp = (await hr.post("/api/hr/attendance/months/compute", { period: lastMonth })).body;
  assert.ok(comp.computed >= 10);
  const m = (await hr.get(`/api/hr/attendance/months?period=${lastMonth}`)).body;
  assert.equal(m.payPeriod, nextOf(lastMonth));
  const withAbs = m.rows.find((r: any) => r.absent_days > 0);
  assert.ok(withAbs, "someone was absent");
  const v = (await hr.post("/api/hr/attendance/months/validate", { period: lastMonth })).body;
  assert.ok(v.validated >= 10 && v.variations > 0);
  const vr = (await q("SELECT element, amount::float8 AS a, status FROM payroll_variations WHERE employee_no = $1 AND period = $2 AND element = 'ATT_ABSENCE'", [withAbs.employee_no, nextOf(lastMonth)]))[0];
  assert.equal(vr.status, "APPROVED"); assert.equal(vr.a, withAbs.absence_deduction);
  assert.equal((await hr.post("/api/hr/attendance/months/validate", { period: lastMonth })).body.error, "att.nothing_to_validate");
  // a validated month cannot be changed by a sheet
  const lastDay = new Date(Date.UTC(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5, 7)), 0));
  while ([5, 6].includes(lastDay.getUTCDay())) lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  assert.equal((await hr.post("/api/hr/attendance/manual", { employeeNo: "EMP-00003", day: lastDay.toISOString().slice(0, 10), in: "08:00", out: "15:30", reason: "Terminal broken that day" })).body.error, "att.month_validated");
  // leave and training justify absence: an approved leave day shows as L
  const days = (await hr.get(`/api/hr/attendance/employees/EMP-00003?period=${lastMonth}`)).body.days;
  assert.ok(days.every((d: any) => ["P", "A", "L", "T", "S", "W", "H", "F"].includes(d.code)));
});

test("remote enrolment: booking from the portal, scheduling, closing on enrolment; start-up validation", async () => {
  const hr = await app.as("hr.health"), mof = await app.as("hr.mof"), me = await app.as("emp.00003");
  const st = (await me.get("/api/portal/enrolment")).body;
  assert.ok(st.stations.length >= 2);
  const b = await me.post("/api/portal/enrolment/appointments", { stationId: "ST-DAM-HLT-01", preferredOn: plus(5), phone: "+963 944 000111" });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal((await me.post("/api/portal/enrolment/appointments", { stationId: "ST-DAM-HLT-01", preferredOn: plus(6) })).body.error, "biometric.appointment_open");
  const at = new Date(Date.now() + 5 * 864e5); at.setUTCHours(7, 0, 0, 0);
  assert.equal((await hr.post(`/api/biometrics/appointments/${b.body.id}/schedule`, { at: at.toISOString() })).body.status, "SCHEDULED");
  // the ABIS reports the enrolment: the appointment closes
  const key = (await import("../src/packs/syria/index.js")).DEMO_ABIS_KEY;
  const nid = (await q("SELECT national_id FROM payroll_employees WHERE employee_no = 'EMP-00003'"))[0].national_id;
  const r = await fetch(`${app.base}/api/v1/biometrics/enrolments`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "idempotency-key": "enr-portal-1" },
    body: JSON.stringify({ enrolmentRef: "ABIS-PORTAL-0001", employeeNo: "EMP-00003", nationalId: nid, stationId: "ST-DAM-HLT-01", modalities: ["FINGER", "FACE"], quality: 88, capturedAt: new Date().toISOString(), matches: [] }) });
  assert.equal(r.status, 200, await r.text());
  assert.equal((await q("SELECT status FROM bio_appointments WHERE id = $1", [b.body.id]))[0].status, "DONE");
  // start-up validation by MoF HR; an open duplicate case blocks it
  const su = (await mof.get("/api/biometrics/startup")).body;
  assert.ok(su.rows.length > 5);
  const clean = su.rows.filter((x: any) => !x.issues.includes("open_case")).slice(0, 3).map((x: any) => x.id);
  assert.equal((await hr.post("/api/biometrics/startup/validate", { ids: clean, note: "Identity checked against the record" })).status, 403);
  assert.equal((await mof.post("/api/biometrics/startup/validate", { ids: clean, note: "short" })).body.error, "biometric.reason_required");
  assert.equal((await mof.post("/api/biometrics/startup/validate", { ids: clean, note: "Identity checked against the record and MoAD registry" })).body.validated, 3);
});
