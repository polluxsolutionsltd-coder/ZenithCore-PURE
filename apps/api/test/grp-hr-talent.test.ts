/**
 * GRP 8 – HR, stage 4: recruitment from the plan to the new employee's file, integration as
 * tenured, careers (paths, seniority, appraisals, advancement and aptitude lists, mobility,
 * succession), training (needs, plan, registration, results, evaluations) and leave monitoring.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { runLeaveAlerts } from "../src/modules/hr/hr.talent.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const Y = new Date().getFullYear();
const today = new Date().toISOString().slice(0, 10);
const plus = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
async function pdf(path: string, user: string) {
  const t = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
  const r = await fetch(app.base + path, { headers: { authorization: `Bearer ${t}` } });
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()) };
}

test("recruitment: plan, request with its analysis, offer, call, candidates ranked, successful list, hire, documents", async () => {
  const hr = await app.as("hr.health"), mof = await app.as("hr.mof"), min = await app.as("min.health");
  const plans = (await hr.get("/api/hr/recruitment/plans")).body;
  assert.ok(plans.some((p: any) => p.job_code === "NURSE-ICU" && p.status === "APPROVED" && p.posts === 2));
  const vac = (await q(`SELECT p.id FROM hr_positions p WHERE p.ministry_id = 'MIN-0203' AND p.job_code = 'NURSE-ICU' AND p.active AND p.funded
                         AND NOT EXISTS (SELECT 1 FROM payroll_employees e WHERE e.position_id = p.id AND e.active) ORDER BY p.id LIMIT 1`))[0];
  assert.ok(vac, "a vacant funded ICU post");
  const req = await hr.post("/api/hr/recruitment/requests", { jobCode: "NURSE-ICU", positions: [vac.id], employmentType: "TENURED", justification: "New intensive care beds open next quarter and need staff" });
  assert.equal(req.status, 200, JSON.stringify(req.body));
  assert.equal(req.body.analysis.withinPlan, true);
  assert.ok(req.body.analysis.monthlyCost > 0);
  assert.equal((await hr.post("/api/hr/recruitment/requests", { jobCode: "NURSE-ICU", positions: [vac.id], employmentType: "TENURED", justification: "The same post a second time for no reason" })).body.error, "hr.position_requested");
  assert.equal((await mof.post(`/api/hr/recruitment/requests/${req.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const offer = (await hr.post("/api/hr/recruitment/offers", { requestId: req.body.id, title: "Intensive care nurse – Damascus Hospital", description: "Care for critically ill patients in the new intensive care unit.", requirements: "Nursing diploma; one year of hospital practice" })).body;
  assert.ok(offer.ref);
  assert.equal((await hr.post(`/api/hr/recruitment/offers/${offer.id}/candidates`, { nationalId: "01234567890", fullNameAr: "مرشح", fullNameEn: "Candidate" })).body.error, "hr.offer_not_open");
  assert.equal((await hr.post(`/api/hr/recruitment/offers/${offer.id}/status`, { status: "PUBLISHED", opensOn: today, closesOn: plus(30) })).body.status, "PUBLISHED");
  const cands = [["09000000001", "سارة", "Sara", 80, 70], ["09000000002", "رامي", "Rami", 90, 85], ["09000000003", "هدى", "Huda", 60, 95], ["09000000004", "زياد", "Ziad", 99, 99]];
  const ids: number[] = [];
  for (const [nid, ar, en] of cands) ids.push((await hr.post(`/api/hr/recruitment/offers/${offer.id}/candidates`, { nationalId: nid, fullNameAr: ar, fullNameEn: en, education: "BACHELOR", birthDate: "1998-02-03" })).body.id);
  for (const [i, [, , , t, iv]] of cands.entries()) await hr.post(`/api/hr/recruitment/candidates/${ids[i]}/score`, i === 3 ? { eligible: false, note: "No nursing diploma" } : { eligible: true, testScore: t, interviewScore: iv });
  assert.equal((await hr.post(`/api/hr/recruitment/offers/${offer.id}/status`, { status: "CLOSED" })).body.status, "CLOSED");
  const ranked = (await hr.get(`/api/hr/recruitment/offers/${offer.id}/candidates`)).body;
  assert.deepEqual(ranked.filter((k: any) => k.rank).map((k: any) => [k.full_name_en, k.status]), [["Rami", "SELECTED"], ["Sara", "RESERVE"], ["Huda", "RESERVE"]]);
  assert.equal(ranked.find((k: any) => k.full_name_en === "Ziad").status, "NOT_ELIGIBLE");
  assert.equal((await pdf(`/api/hr/print/successful?offer=${offer.id}&lang=ar`, "hr.health")).status, 200);
  // hire the first: an HR action, approved and signed by the ministry, opens the file
  const rami = ranked.find((k: any) => k.full_name_en === "Rami");
  assert.equal((await hr.post(`/api/hr/recruitment/candidates/${ranked.find((k: any) => k.full_name_en === "Ziad").id}/hire`, { positionId: vac.id, effectiveDate: plus(5), monthlyGross: 1_000_000 })).body.error, "hr.candidate_not_selected");
  const act = await hr.post(`/api/hr/recruitment/candidates/${rami.id}/hire`, { positionId: vac.id, effectiveDate: plus(5), monthlyGross: 1_000_000 });
  assert.equal(act.status, 200, JSON.stringify(act.body));
  const actionId = act.body.id;
  assert.equal((await pdf(`/api/hr/print/hire?id=${actionId}&form=order&lang=ar`, "hr.health")).status, 200, "draft integration order before signing");
  assert.equal((await pdf(`/api/hr/print/hire?id=${actionId}&form=certificate&lang=en`, "hr.health")).status, 409);
  assert.equal((await min.post(`/api/hr/actions/${actionId}/decision`, { decision: "approve" })).status, 200);
  const e = (await q("SELECT e.employee_no, e.employment_type, e.education FROM payroll_employees e WHERE e.national_id = '09000000002'"))[0];
  assert.deepEqual([e.employment_type, e.education], ["TENURED", "BACHELOR"]);
  assert.equal((await q("SELECT status, employee_no FROM hr_candidates WHERE id = $1", [rami.id]))[0].status, "HIRED");
  for (const form of ["certificate", "decree", "attestation"]) assert.equal((await pdf(`/api/hr/print/hire?id=${actionId}&form=${form}&lang=fr`, "hr.health")).status, 200, form);
});

test("integration of non-tenured staff as tenured at their request, through the case workflow", async () => {
  const e = (await q("SELECT employee_no FROM payroll_employees WHERE active AND ministry_id = 'MIN-0203' AND employment_type = 'NON_TENURED' ORDER BY employee_no LIMIT 1"))[0];
  assert.ok(e, "a non-tenured member of staff in the sample");
  const hr = await app.as("hr.health");
  assert.equal((await hr.post("/api/hr/cases", { kind: "INTEGRATION", employeeNo: e.employee_no, effectiveDate: today, details: { reason: "Request for integration after three years" } })).body.error, "hr.request_date_required");
  const c = (await hr.post("/api/hr/cases", { kind: "INTEGRATION", employeeNo: e.employee_no, effectiveDate: today, details: { reason: "Request for integration after three years", requestedOn: today } })).body;
  await (await app.as("hr.mof")).post(`/api/hr/cases/${c.id}/step`, { step: "REVIEW" });
  assert.equal((await (await app.as("min.health")).post(`/api/hr/cases/${c.id}/step`, { step: "APPROVE" })).body.status, "APPROVED");
  assert.equal((await q("SELECT employment_type FROM payroll_employees WHERE employee_no = $1", [e.employee_no]))[0].employment_type, "TENURED");
  assert.equal((await pdf(`/api/hr/print/case?id=${c.id}&form=certificate&lang=ar`, "hr.health")).status, 200);
});

test("careers: path, seniority, appraisal validated by the ministry, advancement and aptitude lists, mobility tied to training, succession", async () => {
  const hr = await app.as("hr.health"), min = await app.as("min.health"), mof = await app.as("hr.mof");
  const paths = (await hr.get("/api/hr/careers/paths")).body;
  assert.ok(paths.find((p: any) => p.code === "HEALTH-CARE").steps.length === 2);
  assert.equal((await hr.post("/api/hr/careers/assign", { employeeNo: "EMP-00003", path: "HEALTH-CARE", step: 1, agreed: true })).status, 200);
  const sen = (await hr.get("/api/hr/careers/seniority")).body;
  const s3 = sen.find((r: any) => r.employee_no === "EMP-00003");
  assert.ok(s3.yearsService > 0 && s3.last_rating !== null);
  const ap = await hr.post("/api/hr/careers/appraisals", { employeeNo: "EMP-00003", period: `${Y}-H1`, objectives: 5, competencies: 4, potential: "HIGH", appraiser: "EMP-00001", strengths: "Calm under pressure" });
  assert.equal(ap.body.rating, 4.5);
  const id = (await hr.get(`/api/hr/careers/appraisals?employeeNo=EMP-00003&period=${Y}-H1`)).body[0].id;
  assert.equal((await min.post(`/api/hr/careers/appraisals/${id}/decision`, { decision: "validate" })).body.status, "VALIDATED");
  const adv = (await hr.get("/api/hr/careers/advancement")).body;
  assert.deepEqual(adv.rule, { minYearsInGrade: 2, minRating: 3 });
  assert.ok(adv.rows.every((r: any) => r.yearsInGrade >= 2 && r.last_rating >= 3));
  assert.ok((await hr.get("/api/hr/careers/aptitude")).body.some((r: any) => r.employee_no === "EMP-00003"));
  // mobility plan item prepared by a course, approved by the ministry
  const course = (await q("SELECT id FROM hr_courses WHERE code = 'ICU-101'"))[0];
  const vac = (await q(`SELECT p.id FROM hr_positions p WHERE p.ministry_id = 'MIN-0203' AND p.active AND NOT EXISTS (SELECT 1 FROM payroll_employees e WHERE e.position_id = p.id AND e.active) ORDER BY p.id LIMIT 1`))[0];
  const mi = (await hr.post("/api/hr/careers/mobility", { year: Y, kind: "VACANCY", positionId: vac.id, employeeNo: "EMP-00003", courseId: course.id, plannedFor: `${Y}-06` })).body;
  assert.equal((await min.post(`/api/hr/careers/mobility/${mi.planId}/approve`)).body.status, "APPROVED");
  assert.ok((await hr.get("/api/hr/careers/mobility")).body[0].items.some((i: any) => i.course_code === "ICU-101"));
  // succession for key posts
  const succ = (await mof.get("/api/hr/careers/succession")).body;
  assert.ok(succ.length && succ.some((p: any) => p.successors.length));
  const post = succ.find((p: any) => !p.covered);
  assert.equal((await hr.post("/api/hr/careers/succession", { positionId: post.id, employeeNo: "EMP-00003", readiness: "READY_NOW" })).status, 200);
  assert.ok((await mof.get("/api/hr/careers/succession")).body.find((p: any) => p.id === post.id).covered);
  assert.equal((await hr.post("/api/hr/careers/succession", { positionId: "POS-0203-001", employeeNo: "EMP-00003", readiness: "READY_NOW" })).body.error, "hr.not_key_position");
});

test("training: needs, plan, registration within the seats, attendance and test, skill recorded, evaluation; employee plan", async () => {
  const hr = await app.as("hr.health"), mof = await app.as("hr.mof");
  assert.equal((await hr.post("/api/hr/training/needs", { year: Y + 1, topic: "Infection prevention", staff: 8, priority: "HIGH", justification: "Rise in hospital infections last year", skill: "CLIN-CARE" })).status, 200);
  const needs = (await mof.get(`/api/hr/training/needs?year=${Y + 1}`)).body;
  const c = (await mof.post("/api/hr/training/courses", { code: "IPC-301", year: Y + 1, titleEn: "Infection prevention", titleAr: "الوقاية من العدوى", titleFr: "Prévention des infections", provider: "Ministry of Health",
    startsOn: `${Y + 1}-02-01`, endsOn: `${Y + 1}-02-05`, days: 5, seats: 1, costPerSeat: 100000, passMark: 60, skill: "CLIN-CARE", skillLevel: 4, needs: [needs[0].id] })).body;
  assert.equal((await hr.post(`/api/hr/training/courses/${c.id}/enrol`, { employeeNo: "EMP-00005" })).body.error, "hr.plan_not_approved");
  assert.equal((await mof.post(`/api/hr/training/plan/${Y + 1}/approve`, { budget: 500000 })).body.status, "APPROVED");
  const en = (await hr.post(`/api/hr/training/courses/${c.id}/enrol`, { employeeNo: "EMP-00005" })).body;
  assert.equal((await hr.post(`/api/hr/training/courses/${c.id}/enrol`, { employeeNo: "EMP-00007" })).body.error, "hr.course_full");
  assert.equal((await hr.post(`/api/hr/training/enrolments/${en.id}/result`, { daysAttended: 5, testScore: 75, evaluation: 4, feedback: "Practical and useful" })).body.status, "COMPLETED");
  assert.equal((await q("SELECT level, source FROM hr_employee_skills WHERE employee_no = 'EMP-00005' AND skill = 'CLIN-CARE'"))[0].level, 4);
  const plan = (await hr.get(`/api/hr/training/plan?year=${Y + 1}`)).body;
  assert.equal(plan.courses[0].evaluation, 4);
  assert.equal((await hr.get(`/api/hr/training/enrolments?employeeNo=EMP-00005&year=${Y + 1}`)).body.length, 1, "the employee's plan for the year");
  assert.equal((await mof.get(`/api/hr/training/needs?year=${Y + 1}`)).body[0].status, "PLANNED");
});

test("leave: individual monitoring with permissions, and alerts raised once", async () => {
  const hr = await app.as("hr.health");
  const mon = (await hr.get("/api/hr/leave/monitor")).body;
  const r = mon.find((x: any) => x.employee_no === "EMP-00003");
  assert.equal(r.permissionLeft, 5);
  assert.ok(typeof r.annualLeft === "number");
  await q("INSERT INTO leave_requests (ref, employee_no, kind, from_date, to_date, days, status, created_by) VALUES ('LV-T-1','EMP-00011','ANNUAL',CURRENT_DATE - 3, CURRENT_DATE + 1, 3, 'APPROVED', (SELECT id FROM users WHERE username = 'hr.health'))");
  const first = await runLeaveAlerts(), again = await runLeaveAlerts();
  assert.ok(first.raised >= 1);
  assert.equal(again.raised, 0);
  assert.ok((await hr.get("/api/hr/leave/monitor")).body.find((x: any) => x.employee_no === "EMP-00011").onLeave === "ANNUAL");
});
