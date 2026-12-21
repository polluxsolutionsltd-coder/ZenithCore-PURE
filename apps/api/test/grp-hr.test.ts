/**
 * GRP 2 – HR management: establishment (grades, positions), HR actions that change
 * the employee record and payroll only once the ministry approves (signed), and
 * leave counted in working days, with whole-month unpaid leave taken off payroll.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { workingDays } from "../src/modules/hr/hr.service.js";
import { daysPaid } from "../src/modules/payroll/payroll.service.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const Y = new Date().getFullYear(), PERIOD = new Date().toISOString().slice(0, 7);
const today = new Date().toISOString().slice(0, 10);
const run = async (ministryId: string) => {
  const r = (await (await app.as("hr.mof")).post("/api/payroll/runs", { period: PERIOD, ministryId })).body;
  return (await (await app.as("hr.mof")).get(`/api/payroll/runs/${r.id}`)).body.lines;
};

test("the establishment lists positions, filled and vacant; only MoF HR creates positions", async () => {
  const all = (await (await app.as("hr.mof")).get("/api/hr/positions")).body;
  const mine = (await (await app.as("hr.health")).get("/api/hr/positions")).body;
  assert.ok(all.some((p: any) => p.ministry_id === "MIN-0410") && mine.every((p: any) => p.ministry_id === "MIN-0203"));
  assert.deepEqual(mine.filter((p: any) => p.vacant).map((p: any) => p.id), ["POS-0203-V01", "POS-0203-V02", "POS-0203-V03"]);
  assert.equal((await (await app.as("hr.health")).post("/api/hr/positions", { ministryId: "MIN-0203", titleEn: "x", titleAr: "س", titleFr: "x", grade: "2A" })).body.error, "hr.establishment_is_mof");
  const p = await (await app.as("hr.mof")).post("/api/hr/positions", { ministryId: "MIN-0203", unitId: "SU-0203-01", titleEn: "Radiographer", titleAr: "فني أشعة", titleFr: "Manipulateur radio", grade: "3A" });
  assert.match(p.body.id, /^POS-0203-N\d{3}$/);
});

test("a hire fills a vacancy only once the ministry approves; the new employee waits for MoAD before being paid", async () => {
  const hr = await app.as("hr.health"), min = await app.as("min.health");
  const hire = (o: any = {}) => ({ kind: "HIRE", effectiveDate: today, hire: { nationalId: "01020304050", fullNameAr: "رنا الحسن", fullNameEn: "Rana Al-Hassan", positionId: "POS-0203-V01", monthlyGross: 1_000_000, ...o } });
  const r1 = await hr.post("/api/hr/actions", hire({ monthlyGross: 1_500_000 }));
  assert.deepEqual([r1.body.error, r1.body.details.max], ["hr.salary_out_of_range", 1_300_000]);
  assert.equal((await hr.post("/api/hr/actions", hire({ nationalId: "123" }))).body.error, "hr.invalid_national_id");
  assert.equal((await hr.post("/api/hr/actions", hire({ positionId: "POS-0410-V01" }))).status, 403, "not this ministry's position");
  const ok = await hr.post("/api/hr/actions", hire());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await hr.post("/api/hr/actions", hire({ nationalId: "01020304051" }))).body.error, "hr.position_pending");
  assert.equal((await (await app.as("min.education")).post(`/api/hr/actions/${ok.body.id}/decision`, { decision: "approve" })).status, 403);
  const d = await min.post(`/api/hr/actions/${ok.body.id}/decision`, { decision: "approve" });
  assert.match(d.body.employeeNo, /^EMP-\d{5}$/);
  const act = (await min.get("/api/hr/actions")).body.find((a: any) => a.id === ok.body.id);
  assert.deepEqual([act.status, act.signed, act.signatureValid], ["APPROVED", true, true]);
  const pos = (await hr.get("/api/hr/positions")).body.find((p: any) => p.id === "POS-0203-V01");
  assert.equal(pos.employee_no, d.body.employeeNo);
  const line = (await run("MIN-0203")).find((l: any) => l.employee_no === d.body.employeeNo);
  // hired today: paid from today to the end of the month (pro-rated)
  const dp = daysPaid(PERIOD, { hire_date: today });
  assert.deepEqual([line.basic, line.days_paid, line.included, line.exclusion], [Math.round(1_000_000 * dp.days / dp.dim * 100) / 100, dp.days, false, "NOT_IN_REGISTRY"]);
});

test("promotion, transfer (between ministries: central administration) and exit change the record and payroll", async () => {
  const hr = await app.as("hr.mof");
  const p = await hr.post("/api/hr/actions", { kind: "PROMOTION", effectiveDate: today, employeeNo: "EMP-00001", grade: "4A", monthlyGross: 1_100_000 });
  assert.equal((await hr.post("/api/hr/actions", { kind: "EXIT", effectiveDate: today, employeeNo: "EMP-00001", reason: "Resigned to study abroad" })).body.error, "hr.action_pending");
  await (await app.as("min.health")).post(`/api/hr/actions/${p.body.id}/decision`, { decision: "approve" });
  assert.equal((await run("MIN-0203")).find((l: any) => l.employee_no === "EMP-00001").basic, 1_100_000);

  // a transfer between ministries (G4) is prepared by central HR and approved by central administration
  assert.equal((await (await app.as("hr.health")).post("/api/hr/actions", { kind: "TRANSFER", effectiveDate: today, employeeNo: "EMP-00001", positionId: "POS-0410-V01" })).body.error, "hr.transfer_central");
  const t = await hr.post("/api/hr/actions", { kind: "TRANSFER", effectiveDate: today, employeeNo: "EMP-00001", positionId: "POS-0410-V01" });
  assert.equal((await (await app.as("min.education")).post(`/api/hr/actions/${t.body.id}/decision`, { decision: "approve" })).status, 403, "not a ministry's decision");
  assert.equal((await (await app.as("hr.head")).post(`/api/hr/actions/${t.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const e = (await hr.get("/api/hr/employees/EMP-00001")).body;
  assert.deepEqual([e.ministry_id, e.position_id, e.grade, e.actions.length], ["MIN-0410", "POS-0410-V01", "3A", 2]);

  const x = await hr.post("/api/hr/actions", { kind: "EXIT", effectiveDate: today, employeeNo: "EMP-00003", reason: "Retirement at the statutory age" });
  await (await app.as("min.health")).post(`/api/hr/actions/${x.body.id}/decision`, { decision: "approve" });
  assert.equal((await hr.get("/api/hr/employees")).body.some((x: any) => x.employee_no === "EMP-00003"), false);
  // the leaver is paid this month up to the day of leaving, then no more
  const last = (await run("MIN-0203")).find((l: any) => l.employee_no === "EMP-00003");
  assert.equal(last.days_paid, daysPaid(PERIOD, { exit_date: today }).days);
  assert.ok((await hr.get("/api/hr/positions")).body.find((q: any) => q.id === "POS-0203-003").vacant, "the position is free again");
});

test("leave is counted in working days against the entitlement; whole-month unpaid leave takes the employee off payroll", async () => {
  assert.equal(workingDays("2026-03-01", "2026-03-07", [5, 6]), 5, "Friday and Saturday are not counted");
  const hr = await app.as("hr.health"), min = await app.as("min.health");
  const ann = await hr.post("/api/hr/leave", { employeeNo: "EMP-00005", kind: "ANNUAL", from: `${Y}-03-01`, to: `${Y}-03-12` });
  assert.equal(ann.body.days, workingDays(`${Y}-03-01`, `${Y}-03-12`, [5, 6]));
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00005", kind: "ANNUAL", from: `${Y}-03-10`, to: `${Y}-03-11` })).body.error, "hr.leave_overlaps");
  const big = await hr.post("/api/hr/leave", { employeeNo: "EMP-00005", kind: "ANNUAL", from: `${Y}-05-01`, to: `${Y}-07-31` });
  assert.equal(big.body.error, "hr.leave_exceeds_balance");
  // more than 7 days: line manager, assistant minister, then minister (RFP 3.10.6)
  assert.deepEqual(ann.body.chain, ["LINE_MANAGER", "ASSISTANT_MINISTER", "MINISTER"]);
  assert.equal((await (await app.as("emp.00001")).post(`/api/portal/team/leave/${ann.body.id}/endorse`, { decision: "endorse" })).status, 200);
  assert.equal((await min.post(`/api/hr/leave/${ann.body.id}/decision`, { decision: "approve" })).status, 403, "not the minister's step yet");
  assert.equal((await (await app.as("asst.health")).post(`/api/hr/leave/${ann.body.id}/decision`, { decision: "approve" })).body.next, "MINISTER");
  assert.equal((await min.post(`/api/hr/leave/${ann.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const bal = (await hr.get("/api/hr/employees/EMP-00005")).body.leave.find((b: any) => b.kind === "ANNUAL");
  assert.deepEqual([bal.used, bal.remaining], [ann.body.days, bal.entitled - ann.body.days]);

  const first = `${PERIOD}-01`, last = new Date(Date.UTC(Y, new Date().getMonth() + 1, 0)).toISOString().slice(0, 10);
  const up = await hr.post("/api/hr/leave", { employeeNo: "EMP-00007", kind: "UNPAID", from: first, to: last, note: "Family care" });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  await (await app.as("emp.00001")).post(`/api/portal/team/leave/${up.body.id}/endorse`, { decision: "endorse" });
  assert.equal((await min.post(`/api/hr/leave/${up.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const line = (await run("MIN-0203")).find((l: any) => l.employee_no === "EMP-00007");
  assert.deepEqual([line.included, line.exclusion], [false, "ON_UNPAID_LEAVE"]);
});
