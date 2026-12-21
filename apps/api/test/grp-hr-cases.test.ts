/**
 * GRP 8 – HR, stage 3: separations and staff movements as HR cases with a deadline per step;
 * rights on separation paid with the last pay; cancellation and correction; lay-off,
 * availability and secondment stop pay; assignment moves the post; retirement statement and
 * notices; documents (certificates, orders, decrees, attestation); leavers archived.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { runCaseAlerts } from "../src/modules/hr/hr.cases.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const today = new Date().toISOString().slice(0, 10);
const plus = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
async function pdf(path: string, user: string) {
  const t = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
  const r = await fetch(app.base + path, { headers: { authorization: `Bearer ${t}` } });
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()) };
}
/** Prepared by the ministry's HR, reviewed by MoF HR, approved by the ministry. */
async function through(body: any, prep = "hr.health", approver = "min.health") {
  const c = await (await app.as(prep)).post("/api/hr/cases", body);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const reviewer = prep === "hr.mof" ? "hr.head" : "hr.mof";
  assert.equal((await (await app.as(reviewer)).post(`/api/hr/cases/${c.body.id}/step`, { step: "REVIEW", note: "Checked" })).body.status, "REVIEWED");
  const a = await (await app.as(approver)).post(`/api/hr/cases/${c.body.id}/step`, { step: "APPROVE" });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  return { ...c.body, effect: a.body.effect };
}

test("a resignation goes through its workflow within deadlines; pay stops and the rights are paid with the last pay", async () => {
  const hr = await app.as("hr.health");
  assert.equal((await hr.post("/api/hr/cases", { kind: "RESIGNATION", employeeNo: "EMP-00009", effectiveDate: today, details: { reason: "short" } })).body.error, "hr.reason_required");
  const c = await hr.post("/api/hr/cases", { kind: "RESIGNATION", employeeNo: "EMP-00009", effectiveDate: today, details: { reason: "Letter of resignation dated today" } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.ok(c.body.due > today, "review has a deadline");
  assert.equal(c.body.rights.premium, 0, "no premium on resignation");
  assert.equal((await (await app.as("min.health")).post(`/api/hr/cases/${c.body.id}/step`, { step: "APPROVE" })).body.error, "hr.wrong_step");
  assert.equal((await hr.post(`/api/hr/cases/${c.body.id}/step`, { step: "REVIEW" })).status, 403, "only MoF HR reviews");
  // the order can be printed as a draft before approval; the certificate only after
  assert.equal((await pdf(`/api/hr/print/case?id=${c.body.id}&form=order&lang=ar`, "hr.health")).status, 200);
  assert.equal((await pdf(`/api/hr/print/case?id=${c.body.id}&form=certificate&lang=en`, "hr.health")).status, 409);
  await (await app.as("hr.mof")).post(`/api/hr/cases/${c.body.id}/step`, { step: "REVIEW" });
  const a = (await (await app.as("min.health")).post(`/api/hr/cases/${c.body.id}/step`, { step: "APPROVE" })).body;
  assert.equal(a.status, "APPROVED");
  const e = (await q("SELECT active, exit_date::text AS d, exit_kind FROM payroll_employees WHERE employee_no = 'EMP-00009'"))[0];
  assert.deepEqual([e.active, e.d, e.exit_kind], [false, today, "RESIGNATION"]);
  const k = (await (await app.as("hr.health")).get(`/api/hr/cases/${c.body.id}`)).body;
  assert.ok(k.signed);
  assert.deepEqual(k.steps.map((s: any) => s.step), ["SUBMIT", "REVIEW", "APPROVE"]);
  const cert = await pdf(`/api/hr/print/case?id=${c.body.id}&form=certificate&lang=fr`, "hr.health");
  assert.equal(cert.status, 200);
  assert.equal(cert.body.subarray(0, 5).toString(), "%PDF-");
  // leave not taken is paid as an approved variation of the month
  const v = await q("SELECT element, amount::float8 AS amount, status FROM payroll_variations WHERE ref LIKE $1", [`${c.body.ref}-%`]);
  assert.ok(v.some((x: any) => x.element === "LEAVE_INDEMNITY" && x.status === "APPROVED" && x.amount > 0), JSON.stringify(v));
});

test("a retirement pays a premium by years of service; cancellation reinstates and withdraws unpaid rights", async () => {
  const r = await through({ kind: "RETIREMENT", employeeNo: "EMP-00012", effectiveDate: plus(3), details: { reason: "Reaches the retirement age, notice served" } }, "hr.mof", "min.education");
  assert.ok(r.rights.premium > 0 && r.rights.premiumMonths <= 12, JSON.stringify(r.rights));
  assert.ok((await q("SELECT 1 FROM payroll_variations WHERE ref = $1 AND status = 'APPROVED'", [`${r.ref}-SEP_PREMIUM`])).length);
  const cancel = await through({ kind: "CANCEL_TERMINATION", employeeNo: "EMP-00012", effectiveDate: plus(3), linkedCaseId: r.id, details: { reason: "Retirement postponed by decision of the Prime Minister" } }, "hr.mof", "min.education");
  assert.ok(cancel.effect.withdrawn.length >= 1);
  assert.equal((await q("SELECT active FROM payroll_employees WHERE employee_no = 'EMP-00012'"))[0].active, true);
  assert.equal((await q("SELECT status FROM payroll_variations WHERE ref = $1", [`${r.ref}-SEP_PREMIUM`]))[0].status, "REJECTED");
});

test("lay-off, availability with an extension, and secondment stop pay; their ends restore it; assignment moves the post", async () => {
  const lay = await through({ kind: "LAYOFF", employeeNo: "EMP-00013", effectiveDate: today, details: { reason: "Service closed temporarily for repairs" } });
  assert.equal((await q("SELECT status_code FROM payroll_employees WHERE employee_no = 'EMP-00013'"))[0].status_code, "LAID_OFF");
  const period = today.slice(0, 7);
  const run = (await (await app.as("hr.mof")).post("/api/payroll/runs", { period, ministryId: "MIN-0203", scope: "EMPLOYEES", employees: ["EMP-00013"], runNo: 1 })).body;
  assert.equal((await (await app.as("hr.mof")).get(`/api/payroll/runs/${run.id}`)).body.lines[0].exclusion, "STATUS_NOT_PAID");
  await through({ kind: "LAYOFF_END", employeeNo: "EMP-00013", effectiveDate: plus(10), linkedCaseId: lay.id, details: { reason: "Service reopened after the repairs" } });
  assert.equal((await q("SELECT status_code FROM payroll_employees WHERE employee_no = 'EMP-00013'"))[0].status_code, "ACTIVE");

  const av = await through({ kind: "AVAILABILITY", employeeNo: "EMP-00015", effectiveDate: today, endDate: plus(180), details: { reason: "Personal leave of absence to care for a parent" } });
  assert.equal((await (await app.as("hr.health")).post("/api/hr/cases", { kind: "AVAILABILITY_EXTENSION", employeeNo: "EMP-00015", effectiveDate: today, endDate: plus(100), linkedCaseId: av.id, details: { reason: "Extension requested by the employee" } })).body.error, "hr.extension_must_extend");
  const ext = await through({ kind: "AVAILABILITY_EXTENSION", employeeNo: "EMP-00015", effectiveDate: plus(181), endDate: plus(360), linkedCaseId: av.id, details: { reason: "Extension requested by the employee" } });
  assert.equal(ext.effect.until, plus(360));
  await through({ kind: "AVAILABILITY_END", employeeNo: "EMP-00015", effectiveDate: plus(200), linkedCaseId: ext.id, details: { reason: "Early return requested by the employee" } });
  assert.equal((await q("SELECT status_code FROM payroll_employees WHERE employee_no = 'EMP-00015'"))[0].status_code, "ACTIVE");

  assert.equal((await (await app.as("hr.health")).post("/api/hr/cases", { kind: "SECONDMENT", employeeNo: "EMP-00017", effectiveDate: today, endDate: plus(365), details: { reason: "Secondment to the national drug agency" } })).body.error, "hr.host_body_required");
  const sec = await through({ kind: "SECONDMENT", employeeNo: "EMP-00017", effectiveDate: today, endDate: plus(365), details: { reason: "Secondment to the national drug agency", hostBody: "Syrian Pharmaceutical Agency (sample)" } });
  assert.equal((await q("SELECT status_code FROM payroll_employees WHERE employee_no = 'EMP-00017'"))[0].status_code, "SECONDED");
  for (const form of ["certificate", "order"]) assert.equal((await pdf(`/api/hr/print/case?id=${sec.id}&form=${form}&lang=ar`, "hr.health")).status, 200);
  await through({ kind: "SECONDMENT_END", employeeNo: "EMP-00017", effectiveDate: plus(30), linkedCaseId: sec.id, details: { reason: "Return at the end of the project" } });

  const vac = (await q("SELECT p.id FROM hr_positions p WHERE p.ministry_id = 'MIN-0203' AND p.active AND p.funded AND NOT EXISTS (SELECT 1 FROM payroll_employees e WHERE e.position_id = p.id AND e.active) ORDER BY p.id LIMIT 1"))[0];
  const as = await through({ kind: "ASSIGNMENT", employeeNo: "EMP-00019", effectiveDate: today, details: { reason: "Assigned to fill the vacant post", positionId: vac.id } });
  assert.equal((await q("SELECT position_id FROM payroll_employees WHERE employee_no = 'EMP-00019'"))[0].position_id, vac.id);
  assert.equal((await pdf(`/api/hr/print/case?id=${as.id}&form=decree&lang=fr`, "min.health")).status, 200);
});

test("a correction goes through the same workflow and keeps the old and new values; sovereign data goes to central administration", async () => {
  await through({ kind: "CORRECTION", employeeNo: "EMP-00021", effectiveDate: today, details: { reason: "University mistyped at recruitment", changes: { university: "Damascus University" } } });
  const ch = await q("SELECT old_value, new_value, reason FROM hr_record_changes WHERE employee_no = 'EMP-00021' AND field = 'university'");
  assert.equal(ch[0].new_value, "Damascus University");
  assert.match(ch[0].reason, /Correction HRC-/);
  // a birth date is sovereign (G3): not through a ministry's correction case
  const g3 = await (await app.as("hr.health")).post("/api/hr/cases", { kind: "CORRECTION", employeeNo: "EMP-00021", effectiveDate: today, details: { reason: "Birth date mistyped at recruitment", changes: { birthDate: "1975-03-04" } } });
  assert.equal(g3.body.error, "hr.g3_needs_central");
});

test("retirement statement and six-month notices; service attestation; overdue steps raised; leavers archived after the retention period", async () => {
  const hr = await app.as("hr.mof");
  const list = (await hr.get("/api/hr/retirements?months=12")).body;
  assert.ok(list.some((r: any) => r.employee_no === "EMP-00025"));
  assert.equal((await pdf("/api/hr/print/statement?lang=en", "hr.mof")).status, 200);
  assert.equal((await pdf("/api/hr/print/notice?employee=EMP-00012&lang=ar", "hr.health")).status, 403, "another ministry's employee");
  assert.equal((await pdf("/api/hr/print/notice?employee=EMP-00025&lang=ar", "hr.health")).status, 200);
  assert.equal((await pdf("/api/hr/print/attestation?employee=EMP-00003&lang=fr", "hr.health")).status, 200);
  // a case left past its deadline is raised once
  const c = (await (await app.as("hr.health")).post("/api/hr/cases", { kind: "LAYOFF", employeeNo: "EMP-00023", effectiveDate: today, details: { reason: "Pending case to test the deadline" } })).body;
  await q("UPDATE hr_cases SET due_date = CURRENT_DATE - 1 WHERE id = $1", [c.id]);
  const first = await runCaseAlerts(), again = await runCaseAlerts();
  assert.ok(first.raised >= 1);
  assert.equal(again.raised, 0);
  assert.ok((await (await app.as("hr.mof")).get("/api/hr/cases")).body.find((k: any) => k.id === c.id).overdue);
  // a leaver of four years ago is archived
  await q("UPDATE payroll_employees SET exit_date = CURRENT_DATE - 1500 WHERE employee_no = 'EMP-00009'");
  await runCaseAlerts();
  const arch = (await hr.get("/api/hr/leavers?archived=1")).body;
  assert.equal(arch.retentionYears, 3);
  assert.ok(arch.rows.some((r: any) => r.employee_no === "EMP-00009"));
});
