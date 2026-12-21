/**
 * GRP HR stage 1: the organisation (units), jobs and the job sheet, job mapping, skills,
 * positions with job, unit, funding and occupancy history, the full staff record with its
 * change history and managers, staff documents (view and print logged, printed copy stamped),
 * workforce dashboard and forecast, employee and position listings.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => app.stop());
const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const Y = new Date().getUTCFullYear();

test("units: the structure of the State is kept by MoF HR, levels go down, no cycles", async () => {
  const mof = await app.as("hr.mof"), hh = await app.as("hr.health");
  const units = (await hh.get("/api/hr/units")).body;
  assert.ok(units.find((u: any) => u.id === "U-0203-DH-ICU" && u.level === "SECTION"));
  assert.equal((await hh.post("/api/hr/units", { id: "U-X", level: "UNIT", nameEn: "X unit", nameAr: "وحدة", nameFr: "Unité X" })).status, 403);
  assert.equal((await mof.post("/api/hr/units", { id: "U-0203-BAD", parentId: "U-0203-DH-ICU", level: "DEPARTMENT", nameEn: "Bad", nameAr: "سيء", nameFr: "Mauvais" })).body.error, "hr.level_below_parent");
  assert.equal((await mof.post("/api/hr/units", { id: "U-0203-DH-ICU-A", parentId: "U-0203-DH-ICU", level: "UNIT", nameEn: "ICU unit A", nameAr: "وحدة العناية أ", nameFr: "Unité de soins A", governorate: "DAM" })).status, 200);
  assert.equal((await mof.post("/api/hr/units", { id: "U-0203-DH", parentId: "U-0203-DH-ICU-A", level: "DIRECTORATE", nameEn: "Loop", nameAr: "حلقة", nameFr: "Boucle" })).body.error, "hr.level_below_parent");
});

test("jobs: job sheet, required skills, bridges; skills repository and search by skill", async () => {
  const mof = await app.as("hr.mof"), hh = await app.as("hr.health");
  assert.equal((await mof.post("/api/hr/jobs", { code: "LAB-TECH", family: "HEALTH", titleEn: "Lab technician", titleAr: "فني مخبر", titleFr: "Technicien de laboratoire", category: "C", mission: "x", activities: "y" })).body.error, "hr.job_sheet_required");
  const ok = await mof.post("/api/hr/jobs", { code: "LAB-TECH", family: "HEALTH", titleEn: "Lab technician", titleAr: "فني مخبر", titleFr: "Technicien de laboratoire", category: "C",
    gradeMin: "3A", gradeMax: "4A", mission: "Run laboratory analyses for diagnosis.", activities: "Sampling; analyses; quality control; reporting.", skills: [{ skill: "CLIN-CARE", level: 2 }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await mof.post("/api/hr/job-bridges", { fromJob: "LAB-TECH", toJob: "HLT-OFF", condition: "Public health short course" })).status, 200);
  const j = (await hh.get("/api/hr/jobs/NURSE-ICU")).body;
  assert.ok(j.job.key_job && j.skills.find((s: any) => s.code === "ICU" && s.level === 3));
  assert.ok(j.bridges.find((b: any) => b.from_job === "HLT-OFF"));
  const found = (await hh.get("/api/hr/skills/search?skills=ICU,CLIN-CARE&level=2")).body;
  assert.ok(found.length > 0 && found.every((e: any) => e.ministry_id === "MIN-0203"));
});

test("positions: unfunded cannot be filled; occupancy history follows hires, transfers and exits", async () => {
  const hh = await app.as("hr.health"), mh = await app.as("min.health"), mof = await app.as("hr.mof");
  const r = await hh.post("/api/hr/actions", { kind: "HIRE", effectiveDate: `${Y}-12-01`, hire: { nationalId: "30000999991", fullNameAr: "ممرضة جديدة", fullNameEn: "New Nurse", positionId: "POS-0203-V04", monthlyGross: 1_000_000 } });
  assert.equal(r.body.error, "hr.position_unfunded");
  assert.equal((await mof.post("/api/hr/positions/POS-0203-V04", { funded: true })).status, 200);
  const h = await hh.post("/api/hr/actions", { kind: "HIRE", effectiveDate: `${Y}-12-01`, hire: { nationalId: "30000999991", fullNameAr: "ممرضة جديدة", fullNameEn: "New Nurse", positionId: "POS-0203-V04", monthlyGross: 1_000_000 } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  const ap = await mh.post(`/api/hr/actions/${h.body.id}/decision`, { decision: "approve" });
  const hist = (await hh.get("/api/hr/positions/POS-0203-V04/history")).body;
  assert.equal(hist[0].employee_no, ap.body.employeeNo);
  assert.equal(hist[0].start_date, `${Y}-12-01`);
  const list = (await hh.get("/api/hr/reports/positions?status=VACANT")).body;
  assert.ok(list.every((p: any) => p.status === "VACANT" && p.ministry_id === "MIN-0203"));
  assert.ok((await hh.get("/api/hr/reports/positions")).body.find((p: any) => p.position_no === "POS-0203-V04" && p.status === "OCCUPIED" && p.job_code === "NURSE-ICU"));
});

test("the staff record: changes with a reason and their history; managers; skills and experience", async () => {
  const hh = await app.as("hr.health"), he = await app.as("hr.mof");
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/record", { changes: { phone: "+963 944 000111" }, reason: "short" })).body.error, "hr.reason_required");
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/record", { changes: { email: "not-an-email" }, reason: "Employee asked to update contact" })).body.error, "hr.invalid_value");
  // data groups (RFP 3.10.2): the ministry (P4) amends G2 directly; G1 is central HR's (P2); G3 needs central approval (P1)
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/record", { changes: { lineManager: "EMP-00003" }, reason: "Reorganisation of the ward" })).body.error, "hr.group_not_yours");
  assert.equal((await he.post("/api/hr/employees/EMP-00005/record", { changes: { lineManager: "EMP-00005" }, reason: "Reorganisation of the ward" })).body.error, "hr.self_manager");
  const u = await hh.post("/api/hr/employees/EMP-00005/record", { changes: { phone: "+963 944 000111", maritalStatus: "MARRIED" }, reason: "Employee updated contact and family data" });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.deepEqual(u.body.groups, ["G2"]);
  assert.equal((await he.post("/api/hr/employees/EMP-00005/record", { changes: { operationalManager: "EMP-00003" }, reason: "Reorganisation of the ward" })).status, 200);
  assert.equal((await he.post("/api/hr/employees/EMP-00005/record", { changes: { phone: "+963 944 000999" }, reason: "Employee updated contact data" })).body.error, "hr.group_not_yours", "G2 is the employer's");
  const g3 = await hh.post("/api/hr/employees/EMP-00005/record", { changes: { birthDate: "1976-06-11" }, reason: "Civil registry extract shows another date" });
  assert.deepEqual([g3.status, g3.body.error], [409, "hr.change_needs_request"]);
  const rq = await hh.post("/api/hr/employees/EMP-00005/record-requests", { changes: { birthDate: "1976-06-11" }, reason: "Civil registry extract shows another date" });
  assert.equal(rq.status, 200, JSON.stringify(rq.body));
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/record-requests", { changes: { nationalId: "01234567891" }, reason: "Another sovereign correction to make" })).body.error, "hr.request_pending");
  assert.equal((await he.post(`/api/hr/record-requests/${rq.body.id}/decision`, { decision: "approve" })).body.error, "hr.central_approval_only");
  assert.equal((await (await app.as("hr.head")).post(`/api/hr/record-requests/${rq.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  assert.equal((await he.get("/api/hr/employees/EMP-00005/record")).body.employee.birth_date, "1976-06-11");
  assert.equal((await hh.post("/api/hr/employees/EMP-00002/record", { changes: { phone: "+963 944 000112" }, reason: "Employee updated contact data" })).status, 403, "another ministry's staff");
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/skills", { skill: "ICU", level: 3, source: "TRAINING" })).status, 200);
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/experiences", { kind: "MISSION", title: "Field hospital support", dateFrom: `${Y - 1}-02-01`, dateTo: `${Y - 1}-03-01`, skills: ["ICU"] })).status, 200);
  const r = (await he.get("/api/hr/employees/EMP-00005/record")).body;
  assert.ok(r.changes.find((c: any) => c.field === "phone" && c.new_value === "+963 944 000111" && c.reason.startsWith("Employee")));
  assert.equal(r.employee.operational_manager, "EMP-00003");
  assert.ok(r.employee.retires_on && r.employee.age > 0);
  assert.ok(r.skills.find((s: any) => s.skill === "ICU" && s.source === "TRAINING"));
  assert.equal(r.experiences[0].kind, "MISSION");
  assert.ok((await he.get("/api/hr/employees/EMP-00003/record")).body.team.find((t: any) => t.employee_no === "EMP-00005"));
});

test("documents: scanned pages only; each view and print logged; the printed copy names who printed it", async () => {
  const hh = await app.as("hr.health"), aud = await app.as("auditor.cofc");
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/documents", { kind: "DEGREE", title: "Nursing diploma", pages: [Buffer.from("hello").toString("base64")] })).body.error, "hr.pages_must_be_jpeg");
  const jpeg = (await q("SELECT jpeg_b64 FROM hr_document_pages LIMIT 1"))[0].jpeg_b64;
  const d = await hh.post("/api/hr/employees/EMP-00005/documents", { kind: "DEGREE", title: "Nursing diploma", pages: [jpeg, jpeg] });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal((await hh.post("/api/hr/employees/EMP-00005/documents", { kind: "BIRTH_CERTIFICATE", title: "Birth certificate", edmAddress: "edm://civil-registry/sy/123" })).status, 200);
  const v = (await aud.get(`/api/hr/documents/${d.body.id}`)).body;
  assert.equal(v.pages.length, 2);
  assert.equal(v.viewer.username, "auditor.cofc");
  const tok = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "auditor.cofc", password: "pw" }) })).json()).token;
  const pdf = await fetch(`${app.base}/api/hr/documents/${d.body.id}/print`, { headers: { authorization: `Bearer ${tok}` } });
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.ok(bytes.subarray(0, 5).toString() === "%PDF-" && bytes.length > 2000);
  const log = await q("SELECT action, username FROM hr_document_access WHERE document_id = $1 ORDER BY id", [d.body.id]);
  assert.deepEqual(log.map((l: any) => `${l.action}:${l.username}`), ["VIEW:auditor.cofc", "PRINT:auditor.cofc"]);
  assert.equal((await (await app.as("hr.mof")).get(`/api/hr/documents/${d.body.id}`)).status, 200);
});

test("workforce dashboard, forecast of jobs and skills, employee listing by criteria with chosen columns", async () => {
  const hh = await app.as("hr.health"), mof = await app.as("hr.mof");
  const w = (await mof.get("/api/hr/workforce")).body;
  assert.ok(w.total > 30 && w.byEmployment.find((x: any) => x.k === "CONTRACT") && w.byAge.length > 1 && w.positions.length >= 2);
  const f = (await mof.get("/api/hr/workforce/forecast?years=10")).body;
  const icu = f.jobs.find((j: any) => j.code === "NURSE-ICU");
  assert.ok(icu.positions >= 1 && icu.skills.find((s: any) => s.skill === "ICU"));
  const l = (await hh.get("/api/hr/reports/employees?columns=employee_no,full_name_en,age,education,monthly_gross&ageMin=30&salaryMin=1&education=BACHELOR")).body;
  assert.ok(l.length > 0 && l.every((r: any) => r.education === "BACHELOR" && r.age >= 30 && Object.keys(r).length === 5));
  assert.equal((await hh.get("/api/hr/reports/employees?columns=password")).body.error, "hr.invalid_columns");
});
