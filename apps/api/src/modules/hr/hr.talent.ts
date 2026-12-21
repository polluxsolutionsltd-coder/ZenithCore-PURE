/**
 * GRP 8 – HR, stage 4: recruitment and integration (FP 8.22), careers and appraisal (FP 8.23),
 * training (FP 8.25.1–5) and leave alerts (FP 8.25.7).
 *
 * Recruitment: the ministry's HR plans the year's recruitment (MoF HR approves the plan), asks
 * to fill vacant, funded posts with an analysis of the need, MoF HR approves the request; a job
 * offer linked to the job sheet is published (the call for applications), candidates are
 * screened, tested, interviewed and ranked, and the list of successful candidates is drawn up.
 * Hiring a selected candidate is an HR action (approved and signed by the ministry) that opens
 * the employee's file as tenured (integration) or non-tenured (commitment); the recruitment
 * documents are generated from it (hr.docs.ts). Integration of non-tenured staff as tenured,
 * at their request, is an HR case (hr.cases.ts).
 *
 * Careers: career paths of jobs, seniority in post and grade, appraisals (half-yearly or
 * yearly) validated by the ministry, the advancement list (dated ADVANCEMENT rule), the aptitude
 * list of high potentials, the mobility plan tied to training, and successors for key jobs.
 *
 * Training: needs from ministries, the annual plan of courses, registrations, attendance, tests,
 * completion (which records the skill) and evaluations.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";
import { adminEntitlement, kindsOf, overdueSteps } from "./hr.leave.js";
import { submitAction } from "./hr.service.js";

const READERS = ["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"];
const TYPES = ["TENURED", "NON_TENURED", "CONTRACT", "INTERN"];
const text = (s: any, min = 2) => typeof s === "string" && s.trim().length >= min;
const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const today = () => new Date().toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;
const scopeOf = (u: AuthUser) => ["HR_OFFICER", "MINISTRY_APPROVER"].includes(u.role) && u.orgId !== "MOF" ? u.orgId : null;
const mofHr = (u: AuthUser) => u.role === "HR_OFFICER" && u.orgId === "MOF";
const mustRead = (u: AuthUser) => { if (!READERS.includes(u.role)) throw forbidden(); };
const mustHr = (u: AuthUser) => { if (u.role !== "HR_OFFICER") throw forbidden(); };
const mustMinistry = (u: AuthUser, m: string) => { const s = scopeOf(u); if (s && s !== m) throw forbidden(); };
const yearsBetween = (a: string, b: string) => round2(Math.max(0, (Date.parse(b) - Date.parse(a)) / (365.25 * 864e5)));
const d10 = (v: any) => v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null;

/* ================= recruitment ================= */

export async function listPlans(u: AuthUser, year?: number) {
  mustRead(u);
  const m = scopeOf(u), y = Number.isInteger(year) ? year! : new Date().getUTCFullYear();
  return (await db().query(
    `SELECT p.*, p.monthly_cost::float8 AS monthly_cost, j.title_en, j.title_ar, j.title_fr,
            (SELECT COALESCE(SUM(cardinality(r.positions)), 0)::int FROM hr_recruitment_requests r
              WHERE r.ministry_id = p.ministry_id AND r.job_code = p.job_code AND r.employment_type = p.employment_type AND r.status <> 'REJECTED' AND extract(year FROM r.created_at) = p.year) AS requested
       FROM hr_recruitment_plans p JOIN hr_jobs j ON j.code = p.job_code WHERE p.year = $1 ${m ? "AND p.ministry_id = $2" : ""} ORDER BY p.ministry_id, p.job_code`, m ? [y, m] : [y])).rows;
}
export async function savePlan(u: AuthUser, x: any) {
  mustHr(u);
  if (!Number.isInteger(x?.year) || !Number.isInteger(x.posts) || x.posts < 1 || !TYPES.includes(x.employmentType) || !text(x.justification, 10)) throw badRequest("hr.invalid_plan");
  const ministry = scopeOf(u) ?? x.ministryId;
  return tx(async c => {
    const job = (await c.query("SELECT j.*, g.min_gross::float8 AS min FROM hr_jobs j LEFT JOIN hr_grades g ON g.code = j.grade_min WHERE j.code = $1", [x.jobCode])).rows[0];
    if (!job) throw badRequest("hr.unknown_job");
    if (!(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [ministry])).rows[0]) throw badRequest("hr.unknown_ministry");
    const ex = (await c.query("SELECT status FROM hr_recruitment_plans WHERE year = $1 AND ministry_id = $2 AND job_code = $3 AND employment_type = $4", [x.year, ministry, x.jobCode, x.employmentType])).rows[0];
    if (ex?.status === "APPROVED") throw conflict("hr.plan_approved");
    const cost = round2((job.min ?? 0) * x.posts);
    await c.query(`INSERT INTO hr_recruitment_plans (year, ministry_id, job_code, posts, employment_type, monthly_cost, justification, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                   ON CONFLICT (year, ministry_id, job_code, employment_type) DO UPDATE SET posts = EXCLUDED.posts, monthly_cost = EXCLUDED.monthly_cost, justification = EXCLUDED.justification`,
      [x.year, ministry, x.jobCode, x.posts, x.employmentType, cost, x.justification.trim(), u.username]);
    await audit(c, { actor: u.username, action: "hr.recruitment_plan", entity: "org", entityId: ministry, data: { year: x.year, job: x.jobCode, posts: x.posts, type: x.employmentType } });
    return { ok: true, monthlyCost: cost };
  });
}
export async function approvePlan(u: AuthUser, x: { year: number; ministryId: string }) {
  if (!mofHr(u)) throw forbidden();
  return tx(async c => {
    const r = await c.query("UPDATE hr_recruitment_plans SET status = 'APPROVED', approved_by = $3, approved_at = now() WHERE year = $1 AND ministry_id = $2 AND status = 'DRAFT' RETURNING id", [x.year, x.ministryId, u.username]);
    if (!r.rows.length) throw notFound();
    await audit(c, { actor: u.username, action: "hr.recruitment_plan_approve", entity: "org", entityId: x.ministryId, data: x });
    await notify(c, { role: "HR_OFFICER", orgId: x.ministryId, key: "hr.plan_approved", params: { year: x.year } });
    return { approved: r.rows.length };
  });
}

/** The need behind a request: what the plan allows, the vacancies, the cost, the workforce in the job. */
async function analyse(c: Db, ministry: string, job: string, type: string, positions: string[]) {
  const year = new Date().getUTCFullYear();
  const plan = (await c.query("SELECT posts, status FROM hr_recruitment_plans WHERE year = $1 AND ministry_id = $2 AND job_code = $3 AND employment_type = $4", [year, ministry, job, type])).rows[0];
  const requested = Number((await c.query(`SELECT COALESCE(SUM(cardinality(positions)), 0)::int AS n FROM hr_recruitment_requests WHERE ministry_id = $1 AND job_code = $2 AND employment_type = $3
                                            AND status <> 'REJECTED' AND extract(year FROM created_at) = $4`, [ministry, job, type, year])).rows[0].n);
  const cost = Number((await c.query("SELECT COALESCE(SUM(g.min_gross), 0)::float8 AS c FROM hr_positions p JOIN hr_grades g ON g.code = p.grade WHERE p.id = ANY($1::text[])", [positions])).rows[0].c);
  const staff = Number((await c.query("SELECT COUNT(*)::int AS n FROM payroll_employees e JOIN hr_positions p ON p.id = e.position_id WHERE e.active AND p.job_code = $1 AND e.ministry_id = $2", [job, ministry])).rows[0].n);
  const age = Number((await getRule("RETIREMENT", [], today(), c))?.age ?? 60);
  const retiring = Number((await c.query(`SELECT COUNT(*)::int AS n FROM payroll_employees e JOIN hr_positions p ON p.id = e.position_id WHERE e.active AND p.job_code = $1 AND e.ministry_id = $2
                                          AND e.birth_date IS NOT NULL AND e.birth_date + make_interval(years => $3::int) <= CURRENT_DATE + 365`, [job, ministry, age])).rows[0].n);
  return { year, planned: plan?.posts ?? 0, planApproved: plan?.status === "APPROVED", alreadyRequested: requested, withinPlan: !!plan && plan.status === "APPROVED" && requested + positions.length <= plan.posts,
           posts: positions.length, monthlyCost: round2(cost), annualCost: round2(cost * 12), staffInJob: staff, retiringIn12Months: retiring };
}

export async function createRequest(u: AuthUser, x: any) {
  mustHr(u);
  if (!Array.isArray(x?.positions) || !x.positions.length || !TYPES.includes(x.employmentType) || !text(x.justification, 20)) throw badRequest("hr.invalid_request");
  return tx(async c => {
    const pos = (await c.query(
      `SELECT p.id, p.ministry_id, p.job_code, p.funded, EXISTS (SELECT 1 FROM payroll_employees e WHERE e.position_id = p.id AND e.active) AS filled
         FROM hr_positions p WHERE p.id = ANY($1::text[]) AND p.active`, [x.positions])).rows;
    if (pos.length !== new Set(x.positions).size) throw badRequest("hr.unknown_position");
    const ministry = pos[0].ministry_id;
    mustMinistry(u, ministry);
    if (pos.some((p: any) => p.ministry_id !== ministry || p.job_code !== x.jobCode)) throw badRequest("hr.positions_same_job");
    if (pos.some((p: any) => p.filled)) throw conflict("hr.position_filled", { position: pos.find((p: any) => p.filled).id });
    if (pos.some((p: any) => p.funded === false)) throw conflict("hr.position_unfunded");
    if ((await c.query("SELECT 1 FROM hr_recruitment_requests WHERE positions && $1::text[] AND status <> 'REJECTED' AND id NOT IN (SELECT request_id FROM hr_job_offers WHERE status = 'COMPLETED')", [x.positions])).rows[0])
      throw conflict("hr.position_requested");
    const analysis = await analyse(c, ministry, x.jobCode, x.employmentType, x.positions);
    const n = (await c.query("SELECT nextval('hr_recruitment_seq') AS n")).rows[0].n;
    const ref = `REC-${analysis.year}-${String(n).padStart(4, "0")}`;
    const r = (await c.query(`INSERT INTO hr_recruitment_requests (ref, ministry_id, job_code, positions, employment_type, justification, analysis, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [ref, ministry, x.jobCode, x.positions, x.employmentType, x.justification.trim(), JSON.stringify(analysis), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "hr.recruitment_request", entity: "hr_recruitment_request", entityId: r.id, data: { ref, analysis } });
    await notify(c, { role: "HR_OFFICER", orgId: "MOF", key: "hr.recruitment_request", params: { ref } });
    return { id: r.id, ref, analysis };
  });
}
export async function listRequests(u: AuthUser) {
  mustRead(u);
  const m = scopeOf(u);
  return (await db().query(
    `SELECT r.*, j.title_en, j.title_ar, j.title_fr, (SELECT o.ref FROM hr_job_offers o WHERE o.request_id = r.id ORDER BY o.id DESC LIMIT 1) AS offer_ref
       FROM hr_recruitment_requests r JOIN hr_jobs j ON j.code = r.job_code ${m ? "WHERE r.ministry_id = $1" : ""} ORDER BY r.id DESC LIMIT 200`, m ? [m] : [])).rows;
}
export async function decideRequest(u: AuthUser, id: number, x: { decision: string; note?: string }) {
  if (!mofHr(u)) throw forbidden();
  if (!["approve", "reject"].includes(x?.decision)) throw badRequest("request.invalid_decision");
  return tx(async c => {
    const r = (await c.query("SELECT * FROM hr_recruitment_requests WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (r.status !== "SUBMITTED") throw conflict("hr.already_decided");
    if (r.created_by === u.username) throw forbidden("document.segregation_of_duties");
    if (x.decision === "reject" && !text(x.note, 10)) throw badRequest("hr.reason_required");
    if (x.decision === "approve" && !r.analysis.withinPlan && !text(x.note, 10)) throw badRequest("hr.outside_plan_note_required");
    const status = x.decision === "approve" ? "APPROVED" : "REJECTED";
    await c.query("UPDATE hr_recruitment_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1", [id, status, u.username, x.note ?? null]);
    await audit(c, { actor: u.username, action: `hr.recruitment_request_${x.decision}`, entity: "hr_recruitment_request", entityId: id, data: { ref: r.ref, note: x.note } });
    await notify(c, { role: "HR_OFFICER", orgId: r.ministry_id, key: status === "APPROVED" ? "hr.recruitment_approved" : "hr.recruitment_rejected", params: { ref: r.ref } });
    return { status };
  });
}

export async function createOffer(u: AuthUser, x: any) {
  mustHr(u);
  if (!text(x?.title, 5) || !text(x.description, 20) || !text(x.requirements, 10)) throw badRequest("hr.invalid_offer");
  const w = x.weights ?? { test: 0.6, interview: 0.4 };
  if (typeof w.test !== "number" || typeof w.interview !== "number" || Math.abs(w.test + w.interview - 1) > 1e-6) throw badRequest("hr.invalid_weights");
  return tx(async c => {
    const r = (await c.query("SELECT * FROM hr_recruitment_requests WHERE id = $1", [x.requestId])).rows[0];
    if (!r) throw notFound();
    mustMinistry(u, r.ministry_id);
    if (r.status !== "APPROVED") throw conflict("hr.request_not_approved");
    if ((await c.query("SELECT 1 FROM hr_job_offers WHERE request_id = $1 AND status <> 'COMPLETED'", [r.id])).rows[0]) throw conflict("hr.offer_exists");
    const ref = `JOB-${r.ref.slice(4)}`;
    const o = (await c.query(`INSERT INTO hr_job_offers (ref, request_id, job_code, title, description, requirements, posts, weights, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [ref, r.id, r.job_code, x.title.trim(), x.description.trim(), x.requirements.trim(), r.positions.length, JSON.stringify(w), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "hr.offer_create", entity: "hr_job_offer", entityId: o.id, data: { ref, request: r.ref } });
    return { id: o.id, ref };
  });
}
export async function listOffers(u: AuthUser) {
  mustRead(u);
  const m = scopeOf(u);
  const offers = (await db().query(
    `SELECT o.*, o.opens_on::text AS opens_on, o.closes_on::text AS closes_on, r.ref AS request_ref, r.ministry_id, r.employment_type, r.positions,
            j.title_en AS job_en, j.title_ar AS job_ar, j.title_fr AS job_fr, j.mission, j.activities, j.qualifications, j.category, j.grade_min, j.grade_max,
            (SELECT COUNT(*)::int FROM hr_candidates k WHERE k.offer_id = o.id) AS candidates
       FROM hr_job_offers o JOIN hr_recruitment_requests r ON r.id = o.request_id JOIN hr_jobs j ON j.code = o.job_code
      ${m ? "WHERE r.ministry_id = $1" : ""} ORDER BY o.id DESC LIMIT 200`, m ? [m] : [])).rows;
  return offers;
}
/** Publishes the call for applications, closes it, or completes the offer once the posts are filled. */
export async function offerStatus(u: AuthUser, id: number, x: { status: string; opensOn?: string; closesOn?: string }) {
  mustHr(u);
  return tx(async c => {
    const o = (await c.query("SELECT o.*, r.ministry_id FROM hr_job_offers o JOIN hr_recruitment_requests r ON r.id = o.request_id WHERE o.id = $1 FOR UPDATE", [id])).rows[0];
    if (!o) throw notFound();
    mustMinistry(u, o.ministry_id);
    const from: Record<string, string> = { PUBLISHED: "DRAFT", CLOSED: "PUBLISHED", COMPLETED: "CLOSED" };
    if (!from[x?.status] || o.status !== from[x.status]) throw conflict("hr.wrong_step", { status: o.status });
    if (x.status === "PUBLISHED" && (!isDate(x.opensOn) || !isDate(x.closesOn) || x.closesOn! <= x.opensOn!)) throw badRequest("hr.invalid_date");
    if (x.status === "CLOSED") await rank(c, id);
    await c.query("UPDATE hr_job_offers SET status = $2, opens_on = COALESCE($3, opens_on), closes_on = COALESCE($4, closes_on) WHERE id = $1", [id, x.status, x.opensOn ?? null, x.closesOn ?? null]);
    await audit(c, { actor: u.username, action: `hr.offer_${x.status.toLowerCase()}`, entity: "hr_job_offer", entityId: id, data: { ref: o.ref, opensOn: x.opensOn, closesOn: x.closesOn } });
    return { status: x.status };
  });
}
/** Totals the scores, ranks the eligible candidates and selects as many as there are posts, with a reserve list. */
async function rank(c: Db, offerId: number) {
  const o = (await c.query("SELECT * FROM hr_job_offers WHERE id = $1", [offerId])).rows[0];
  const ks = (await c.query("SELECT id, eligible, test_score::float8 AS t, interview_score::float8 AS i, status FROM hr_candidates WHERE offer_id = $1 AND status <> 'WITHDRAWN'", [offerId])).rows;
  const scored = ks.filter((k: any) => k.eligible && k.t !== null && k.i !== null).map((k: any) => ({ ...k, total: round2(k.t * o.weights.test + k.i * o.weights.interview) }))
    .sort((a: any, b: any) => b.total - a.total || a.id - b.id);
  for (const [i, k] of scored.entries())
    await c.query("UPDATE hr_candidates SET total_score = $2, rank = $3, status = $4 WHERE id = $1", [k.id, k.total, i + 1, i < o.posts ? "SELECTED" : i < o.posts + 3 ? "RESERVE" : "NOT_SELECTED"]);
  for (const k of ks.filter((k: any) => !scored.some((s: any) => s.id === k.id)))
    await c.query("UPDATE hr_candidates SET status = CASE WHEN eligible = FALSE THEN 'NOT_ELIGIBLE' ELSE 'NOT_SELECTED' END, rank = NULL WHERE id = $1", [k.id]);
}

export async function addCandidate(u: AuthUser, offerId: number, x: any) {
  mustHr(u);
  if (!/^\d{11}$/.test(x?.nationalId ?? "")) throw badRequest("hr.invalid_national_id");
  if (!text(x.fullNameAr) || !text(x.fullNameEn)) throw badRequest("hr.names_required");
  return tx(async c => {
    const o = (await c.query("SELECT o.*, r.ministry_id FROM hr_job_offers o JOIN hr_recruitment_requests r ON r.id = o.request_id WHERE o.id = $1", [offerId])).rows[0];
    if (!o) throw notFound();
    mustMinistry(u, o.ministry_id);
    if (o.status !== "PUBLISHED") throw conflict("hr.offer_not_open");
    if ((await c.query("SELECT 1 FROM payroll_employees WHERE national_id = $1 AND active", [x.nationalId])).rows[0]) throw conflict("hr.already_employed");
    const k = (await c.query(`INSERT INTO hr_candidates (offer_id, national_id, full_name_ar, full_name_en, birth_date, gender, education, qualification, phone, email)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (offer_id, national_id) DO NOTHING RETURNING id`,
      [offerId, x.nationalId, x.fullNameAr.trim(), x.fullNameEn.trim(), isDate(x.birthDate) ? x.birthDate : null, x.gender ?? null, x.education ?? null, x.qualification ?? null, x.phone ?? null, x.email ?? null])).rows[0];
    if (!k) throw conflict("hr.already_applied");
    await audit(c, { actor: u.username, action: "hr.candidate_add", entity: "hr_job_offer", entityId: offerId, data: { candidate: k.id, nationalId: x.nationalId } });
    return { id: k.id };
  });
}
/** Screening (eligible or not, with a note) and scores (test, interview) for a candidate. */
export async function scoreCandidate(u: AuthUser, id: number, x: any) {
  mustHr(u);
  const sc = (v: any) => v === undefined || v === null || (typeof v === "number" && v >= 0 && v <= 100);
  if (!sc(x?.testScore) || !sc(x?.interviewScore) || (x.eligible !== undefined && typeof x.eligible !== "boolean")) throw badRequest("hr.invalid_score");
  if (x.eligible === false && !text(x.note, 5)) throw badRequest("hr.reason_required");
  return tx(async c => {
    const k = (await c.query("SELECT k.*, o.status AS offer_status, r.ministry_id FROM hr_candidates k JOIN hr_job_offers o ON o.id = k.offer_id JOIN hr_recruitment_requests r ON r.id = o.request_id WHERE k.id = $1 FOR UPDATE", [id])).rows[0];
    if (!k) throw notFound();
    mustMinistry(u, k.ministry_id);
    if (k.offer_status !== "PUBLISHED") throw conflict("hr.offer_not_open");
    await c.query(`UPDATE hr_candidates SET eligible = COALESCE($2, eligible), screening_note = COALESCE($3, screening_note), test_score = COALESCE($4, test_score), interview_score = COALESCE($5, interview_score),
                     status = CASE WHEN COALESCE($2, eligible) = FALSE THEN 'NOT_ELIGIBLE' WHEN COALESCE($2, eligible) THEN 'SHORTLISTED' ELSE status END WHERE id = $1`,
      [id, x.eligible ?? null, x.note ?? null, x.testScore ?? null, x.interviewScore ?? null]);
    await audit(c, { actor: u.username, action: "hr.candidate_score", entity: "hr_candidate", entityId: id, data: x });
    return { ok: true };
  });
}
export async function candidates(u: AuthUser, offerId: number) {
  mustRead(u);
  const o = (listOffers(u)).then(list => list.find((x: any) => x.id === offerId));
  if (!(await o)) throw notFound();
  return (await db().query(`SELECT *, test_score::float8 AS test_score, interview_score::float8 AS interview_score, total_score::float8 AS total_score, birth_date::text AS birth_date
                              FROM hr_candidates WHERE offer_id = $1 ORDER BY rank NULLS LAST, id`, [offerId])).rows;
}
/** Hires a selected candidate into one of the request's posts: an HR action the ministry approves and signs, which opens the file. */
export async function hireCandidate(u: AuthUser, id: number, x: { positionId: string; effectiveDate: string; monthlyGross: number; contractEnd?: string }) {
  mustHr(u);
  const k = (await db().query(`SELECT k.*, r.positions, r.employment_type, r.ministry_id, o.ref AS offer_ref FROM hr_candidates k JOIN hr_job_offers o ON o.id = k.offer_id
                                JOIN hr_recruitment_requests r ON r.id = o.request_id WHERE k.id = $1`, [id])).rows[0];
  if (!k) throw notFound();
  mustMinistry(u, k.ministry_id);
  if (!["SELECTED", "RESERVE"].includes(k.status)) throw conflict("hr.candidate_not_selected");
  if (!k.positions.includes(x?.positionId)) throw badRequest("hr.position_not_in_request");
  if (["CONTRACT", "INTERN"].includes(k.employment_type) && !isDate(x.contractEnd)) throw badRequest("hr.contract_end_required");
  const a = await submitAction(u, { kind: "HIRE", effectiveDate: x.effectiveDate, hire: { nationalId: k.national_id, fullNameAr: k.full_name_ar, fullNameEn: k.full_name_en, positionId: x.positionId, monthlyGross: x.monthlyGross,
    employmentType: k.employment_type, contractEnd: x.contractEnd ?? null, candidateId: k.id, birthDate: d10(k.birth_date), gender: k.gender, education: k.education, qualification: k.qualification, phone: k.phone, email: k.email, offerRef: k.offer_ref } as any });
  await db().query("UPDATE hr_candidates SET hr_action_ref = $2 WHERE id = $1", [id, a.ref]);
  return a;
}

/* ================= careers ================= */

export async function listPaths(u: AuthUser) {
  mustRead(u);
  const paths = (await db().query("SELECT * FROM hr_career_paths ORDER BY code")).rows;
  const steps = (await db().query("SELECT s.*, s.min_years::float8 AS min_years, s.min_rating::float8 AS min_rating, j.title_en, j.title_ar, j.title_fr FROM hr_career_steps s JOIN hr_jobs j ON j.code = s.job_code ORDER BY path, seq")).rows;
  const members = (await db().query("SELECT path, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE agreed_by_employee)::int AS agreed FROM hr_employee_paths GROUP BY path")).rows;
  return paths.map((p: any) => ({ ...p, steps: steps.filter((s: any) => s.path === p.code), members: members.find((m: any) => m.path === p.code)?.n ?? 0, agreed: members.find((m: any) => m.path === p.code)?.agreed ?? 0 }));
}
export async function savePath(u: AuthUser, x: any) {
  if (!mofHr(u)) throw forbidden();
  if (!/^[A-Z][A-Z0-9_-]{1,29}$/.test(x?.code ?? "") || !text(x.nameEn) || !text(x.nameAr) || !text(x.nameFr) || !Array.isArray(x.steps) || x.steps.length < 2) throw badRequest("hr.invalid_path");
  return tx(async c => {
    for (const s of x.steps) if (!(await c.query("SELECT 1 FROM hr_jobs WHERE code = $1", [s.jobCode])).rows[0]) throw badRequest("hr.unknown_job");
    await c.query(`INSERT INTO hr_career_paths (code, name_en, name_ar, name_fr, description, created_by) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (code) DO UPDATE SET name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr, description = EXCLUDED.description`,
      [x.code, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.description ?? null, u.username]);
    await c.query("DELETE FROM hr_career_steps WHERE path = $1", [x.code]);
    for (const [i, s] of x.steps.entries()) await c.query("INSERT INTO hr_career_steps (path, seq, job_code, min_years, min_rating, training) VALUES ($1,$2,$3,$4,$5,$6)",
      [x.code, i + 1, s.jobCode, Number(s.minYears ?? 0), s.minRating ?? null, s.training ?? null]);
    await audit(c, { actor: u.username, action: "hr.career_path", entity: "hr_career_path", entityId: x.code, data: { steps: x.steps.map((s: any) => s.jobCode) } });
    return { code: x.code };
  });
}
export async function assignPath(u: AuthUser, x: { employeeNo: string; path: string; step?: number; agreed?: boolean }) {
  mustHr(u);
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1 AND active", [x?.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    mustMinistry(u, e.ministry_id);
    const steps = (await c.query("SELECT seq FROM hr_career_steps WHERE path = $1", [x.path])).rows;
    if (!steps.length) throw badRequest("hr.unknown_path");
    const step = x.step ?? 1;
    if (!steps.some((s: any) => s.seq === step)) throw badRequest("hr.invalid_step");
    await c.query(`INSERT INTO hr_employee_paths (employee_no, path, step, since, agreed_by_employee) VALUES ($1,$2,$3,CURRENT_DATE,$4)
                   ON CONFLICT (employee_no, path) DO UPDATE SET step = EXCLUDED.step, agreed_by_employee = EXCLUDED.agreed_by_employee`, [x.employeeNo, x.path, step, !!x.agreed]);
    await audit(c, { actor: u.username, action: "hr.career_assign", entity: "employee", entityId: x.employeeNo, data: x });
    return { ok: true };
  });
}

/** Seniority in the service, the grade and the post, with the last appraisal, for every member of staff (FP 8.23.2). */
export async function seniority(u: AuthUser) {
  mustRead(u);
  return seniorityRows(db(), scopeOf(u));
}
async function seniorityRows(c: Db, ministry: string | null) {
  const t = today();
  const rows = (await c.query(
    `SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.ministry_id, e.grade, e.hire_date::text AS hire_date, e.position_since::text AS position_since, e.position_id, p.job_code, p.category,
            p.title_en, p.title_ar, p.title_fr,
            (SELECT max(a.effective_date)::text FROM hr_actions a WHERE a.employee_no = e.employee_no AND a.kind = 'PROMOTION' AND a.status = 'APPROVED') AS grade_since,
            (SELECT a.rating::float8 FROM hr_appraisals a WHERE a.employee_no = e.employee_no AND a.status = 'VALIDATED' ORDER BY a.period DESC LIMIT 1) AS last_rating,
            (SELECT a.potential FROM hr_appraisals a WHERE a.employee_no = e.employee_no AND a.status = 'VALIDATED' ORDER BY a.period DESC LIMIT 1) AS potential,
            (SELECT a.period FROM hr_appraisals a WHERE a.employee_no = e.employee_no AND a.status = 'VALIDATED' ORDER BY a.period DESC LIMIT 1) AS last_period,
            (SELECT avg(s.level)::float8 FROM hr_employee_skills s WHERE s.employee_no = e.employee_no) AS skill_level
       FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id
      WHERE e.active ${ministry ? "AND e.ministry_id = $1" : ""} ORDER BY e.employee_no`, ministry ? [ministry] : [])).rows;
  return rows.map((r: any) => ({ ...r, yearsService: r.hire_date ? yearsBetween(r.hire_date, t) : null, yearsInGrade: yearsBetween(r.grade_since ?? r.hire_date ?? t, t),
    yearsInPost: yearsBetween(r.position_since ?? r.hire_date ?? t, t), skill_level: r.skill_level === null ? null : round2(r.skill_level) }));
}
/** Staff eligible for advancement under the dated ADVANCEMENT rule (FP 8.23.3). */
export async function advancement(u: AuthUser) {
  mustRead(u);
  const rule = (await getRule("ADVANCEMENT", [], today(), db())) ?? { minYearsInGrade: 2, minRating: 3 };
  const rows = (await seniorityRows(db(), scopeOf(u))).filter(r => r.yearsInGrade >= rule.minYearsInGrade && (r.last_rating ?? 0) >= rule.minRating);
  return { rule, rows };
}
/** The aptitude list: high potentials by the last appraisal and the skills assessed (FP 8.23.4). */
export async function aptitude(u: AuthUser) {
  mustRead(u);
  const rows = (await seniorityRows(db(), scopeOf(u))).filter(r => (r.last_rating ?? 0) >= 4 || r.potential === "HIGH")
    .map(r => ({ ...r, score: round2((r.last_rating ?? 0) * 0.7 + (r.skill_level ?? 0) * 0.3 * 5 / 4) })).sort((a, b) => b.score - a.score);
  return rows;
}

export async function saveAppraisal(u: AuthUser, x: any) {
  mustHr(u);
  const ok = (n: any) => typeof n === "number" && n >= 1 && n <= 5;
  if (!/^\d{4}-(H1|H2|Y)$/.test(x?.period ?? "") || !ok(x.objectives) || !ok(x.competencies) || (x.potential && !["HIGH", "MEDIUM", "LOW"].includes(x.potential)) || !text(x.appraiser, 3)) throw badRequest("hr.invalid_appraisal");
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1 AND active", [x.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    mustMinistry(u, e.ministry_id);
    const ex = (await c.query("SELECT status FROM hr_appraisals WHERE employee_no = $1 AND period = $2", [x.employeeNo, x.period])).rows[0];
    if (ex?.status === "VALIDATED") throw conflict("hr.appraisal_validated");
    const rating = round2((x.objectives + x.competencies) / 2);
    await c.query(`INSERT INTO hr_appraisals (employee_no, period, objectives, competencies, rating, strengths, improvements, potential, appraiser, employee_comment)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                   ON CONFLICT (employee_no, period) DO UPDATE SET objectives = EXCLUDED.objectives, competencies = EXCLUDED.competencies, rating = EXCLUDED.rating, strengths = EXCLUDED.strengths,
                     improvements = EXCLUDED.improvements, potential = EXCLUDED.potential, appraiser = EXCLUDED.appraiser, employee_comment = EXCLUDED.employee_comment, status = 'SUBMITTED'`,
      [x.employeeNo, x.period, x.objectives, x.competencies, rating, x.strengths ?? null, x.improvements ?? null, x.potential ?? null, x.appraiser.trim(), x.employeeComment ?? null]);
    await audit(c, { actor: u.username, action: "hr.appraisal_submit", entity: "employee", entityId: x.employeeNo, data: { period: x.period, rating } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: e.ministry_id, key: "hr.appraisal_submitted", params: { employee: x.employeeNo, period: x.period } });
    return { rating };
  });
}
export async function listAppraisals(u: AuthUser, q: { period?: string; employeeNo?: string } = {}) {
  mustRead(u);
  const m = scopeOf(u), vals: any[] = [], where: string[] = [];
  const add = (sql: string, v: any) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  if (m) add("e.ministry_id = ?", m);
  if (q.period) add("a.period = ?", q.period);
  if (q.employeeNo) add("a.employee_no = ?", q.employeeNo);
  return (await db().query(`SELECT a.*, a.objectives::float8 AS objectives, a.competencies::float8 AS competencies, a.rating::float8 AS rating, e.full_name_ar, e.full_name_en, e.ministry_id
                              FROM hr_appraisals a JOIN payroll_employees e ON e.employee_no = a.employee_no ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY a.period DESC, a.employee_no LIMIT 500`, vals)).rows;
}
export async function validateAppraisal(u: AuthUser, id: number, x: { decision: string; note?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!["validate", "return"].includes(x?.decision)) throw badRequest("request.invalid_decision");
  return tx(async c => {
    const a = (await c.query("SELECT a.*, e.ministry_id FROM hr_appraisals a JOIN payroll_employees e ON e.employee_no = a.employee_no WHERE a.id = $1 FOR UPDATE", [id])).rows[0];
    if (!a) throw notFound();
    if (a.ministry_id !== u.orgId) throw forbidden();
    if (a.status !== "SUBMITTED") throw conflict("hr.already_decided");
    if (x.decision === "return" && !text(x.note, 10)) throw badRequest("hr.reason_required");
    await c.query("UPDATE hr_appraisals SET status = $2, validated_by = $3, validated_at = now() WHERE id = $1", [id, x.decision === "validate" ? "VALIDATED" : "RETURNED", u.username]);
    await audit(c, { actor: u.username, action: `hr.appraisal_${x.decision}`, entity: "employee", entityId: a.employee_no, data: { period: a.period, note: x.note } });
    return { status: x.decision === "validate" ? "VALIDATED" : "RETURNED" };
  });
}

export async function mobility(u: AuthUser, year?: number) {
  mustRead(u);
  const y = Number.isInteger(year) ? year! : new Date().getUTCFullYear(), m = scopeOf(u);
  const plans = (await db().query(`SELECT * FROM hr_mobility_plans WHERE year = $1 ${m ? "AND ministry_id = $2" : ""} ORDER BY ministry_id`, m ? [y, m] : [y])).rows;
  const items = (await db().query(
    `SELECT i.*, e.full_name_ar, e.full_name_en, c.code AS course_code, c.title_en AS course_en, c.title_ar AS course_ar, c.title_fr AS course_fr
       FROM hr_mobility_items i LEFT JOIN payroll_employees e ON e.employee_no = i.employee_no LEFT JOIN hr_courses c ON c.id = i.course_id
      WHERE i.plan_id = ANY($1::int[]) ORDER BY i.id`, [plans.map((p: any) => p.id)])).rows;
  return plans.map((p: any) => ({ ...p, items: items.filter((i: any) => i.plan_id === p.id) }));
}
export async function addMobility(u: AuthUser, x: any) {
  mustHr(u);
  if (!["VACANCY", "NEW_POSITION", "SUCCESSION", "PROMOTION"].includes(x?.kind) || !Number.isInteger(x.year)) throw badRequest("hr.invalid_mobility");
  if (x.kind !== "NEW_POSITION" && !x.positionId) throw badRequest("hr.position_required");
  if (x.kind === "NEW_POSITION" && !x.jobCode) throw badRequest("hr.unknown_job");
  const ministry = scopeOf(u) ?? x.ministryId;
  return tx(async c => {
    if (x.positionId) {
      const p = (await c.query("SELECT ministry_id FROM hr_positions WHERE id = $1 AND active", [x.positionId])).rows[0];
      if (!p || p.ministry_id !== ministry) throw badRequest("hr.unknown_position");
    }
    if (x.employeeNo && !(await c.query("SELECT 1 FROM payroll_employees WHERE employee_no = $1 AND active AND ministry_id = $2", [x.employeeNo, ministry])).rows[0]) throw badRequest("hr.unknown_employee");
    if (x.courseId && !(await c.query("SELECT 1 FROM hr_courses WHERE id = $1", [x.courseId])).rows[0]) throw badRequest("hr.unknown_course");
    await c.query("INSERT INTO hr_mobility_plans (year, ministry_id, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [x.year, ministry, u.username]);
    const plan = (await c.query("SELECT * FROM hr_mobility_plans WHERE year = $1 AND ministry_id = $2", [x.year, ministry])).rows[0];
    if (plan.status === "APPROVED") throw conflict("hr.plan_approved");
    const it = (await c.query(`INSERT INTO hr_mobility_items (plan_id, kind, position_id, job_code, employee_no, planned_for, course_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [plan.id, x.kind, x.positionId ?? null, x.jobCode ?? null, x.employeeNo ?? null, x.plannedFor ?? null, x.courseId ?? null, x.note ?? null])).rows[0];
    await audit(c, { actor: u.username, action: "hr.mobility_item", entity: "hr_mobility_plan", entityId: plan.id, data: x });
    return { id: it.id, planId: plan.id };
  });
}
export async function approveMobility(u: AuthUser, id: number) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  return tx(async c => {
    const p = (await c.query("SELECT * FROM hr_mobility_plans WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!p) throw notFound();
    if (p.ministry_id !== u.orgId) throw forbidden();
    if (p.status !== "DRAFT") throw conflict("hr.plan_approved");
    await c.query("UPDATE hr_mobility_plans SET status = 'APPROVED', approved_by = $2 WHERE id = $1", [id, u.username]);
    await audit(c, { actor: u.username, action: "hr.mobility_approve", entity: "hr_mobility_plan", entityId: id, data: { year: p.year } });
    return { status: "APPROVED" };
  });
}

/** Key and strategic jobs: each post, its holder, when they retire, and the successors named (FP 8.23.6). */
export async function succession(u: AuthUser) {
  mustRead(u);
  const m = scopeOf(u);
  const age = Number((await getRule("RETIREMENT", [], today(), db()))?.age ?? 60);
  const posts = (await db().query(
    `SELECT p.id, p.ministry_id, p.job_code, p.title_en, p.title_ar, p.title_fr, e.employee_no, e.full_name_ar, e.full_name_en,
            (e.birth_date + make_interval(years => $1::int))::date::text AS retires_on
       FROM hr_positions p JOIN hr_jobs j ON j.code = p.job_code AND j.key_job LEFT JOIN payroll_employees e ON e.position_id = p.id AND e.active
      WHERE p.active ${m ? "AND p.ministry_id = $2" : ""} ORDER BY p.ministry_id, p.id`, m ? [age, m] : [age])).rows;
  const succ = (await db().query(`SELECT s.*, e.full_name_ar, e.full_name_en FROM hr_successors s JOIN payroll_employees e ON e.employee_no = s.employee_no WHERE s.position_id = ANY($1::text[])`,
    [posts.map((p: any) => p.id)])).rows;
  return posts.map((p: any) => ({ ...p, successors: succ.filter((s: any) => s.position_id === p.id), covered: succ.some((s: any) => s.position_id === p.id && s.readiness === "READY_NOW") }));
}
export async function addSuccessor(u: AuthUser, x: { positionId: string; employeeNo: string; readiness: string; note?: string }) {
  mustHr(u);
  if (!["READY_NOW", "ONE_TWO_YEARS", "THREE_YEARS_PLUS"].includes(x?.readiness)) throw badRequest("hr.invalid_readiness");
  return tx(async c => {
    const p = (await c.query("SELECT p.ministry_id FROM hr_positions p JOIN hr_jobs j ON j.code = p.job_code AND j.key_job WHERE p.id = $1 AND p.active", [x.positionId])).rows[0];
    if (!p) throw badRequest("hr.not_key_position");
    mustMinistry(u, p.ministry_id);
    const e = (await c.query("SELECT position_id FROM payroll_employees WHERE employee_no = $1 AND active", [x.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    if (e.position_id === x.positionId) throw badRequest("hr.successor_is_holder");
    await c.query(`INSERT INTO hr_successors (position_id, employee_no, readiness, note, added_by) VALUES ($1,$2,$3,$4,$5)
                   ON CONFLICT (position_id, employee_no) DO UPDATE SET readiness = EXCLUDED.readiness, note = EXCLUDED.note`, [x.positionId, x.employeeNo, x.readiness, x.note ?? null, u.username]);
    await audit(c, { actor: u.username, action: "hr.successor", entity: "hr_position", entityId: x.positionId, data: x });
    return { ok: true };
  });
}

/* ================= training ================= */

export async function listNeeds(u: AuthUser, year?: number) {
  mustRead(u);
  const y = Number.isInteger(year) ? year! : new Date().getUTCFullYear(), m = scopeOf(u);
  return (await db().query(`SELECT n.*, s.name_en AS skill_en, s.name_ar AS skill_ar, s.name_fr AS skill_fr, c.code AS course_code FROM hr_training_needs n
                              LEFT JOIN hr_skills s ON s.code = n.skill LEFT JOIN hr_courses c ON c.id = n.course_id
                             WHERE n.year = $1 ${m ? "AND n.ministry_id = $2" : ""} ORDER BY CASE n.priority WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, n.id`, m ? [y, m] : [y])).rows;
}
export async function submitNeed(u: AuthUser, x: any) {
  mustHr(u);
  if (!Number.isInteger(x?.year) || !text(x.topic, 5) || !Number.isInteger(x.staff) || x.staff < 1 || !["HIGH", "MEDIUM", "LOW"].includes(x.priority) || !text(x.justification, 10)) throw badRequest("hr.invalid_need");
  const ministry = scopeOf(u) ?? x.ministryId;
  return tx(async c => {
    if (x.skill && !(await c.query("SELECT 1 FROM hr_skills WHERE code = $1", [x.skill])).rows[0]) throw badRequest("hr.unknown_skill");
    const r = (await c.query(`INSERT INTO hr_training_needs (year, ministry_id, skill, topic, staff, priority, justification, submitted_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [x.year, ministry, x.skill ?? null, x.topic.trim(), x.staff, x.priority, x.justification.trim(), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "hr.training_need", entity: "org", entityId: ministry, data: x });
    await notify(c, { role: "HR_OFFICER", orgId: "MOF", key: "hr.training_need", params: { ministry, topic: x.topic } });
    return { id: r.id };
  });
}
export async function trainingPlan(u: AuthUser, year?: number) {
  mustRead(u);
  const y = Number.isInteger(year) ? year! : new Date().getUTCFullYear();
  const plan = (await db().query("SELECT *, budget::float8 AS budget FROM hr_training_plans WHERE year = $1", [y])).rows[0] ?? null;
  const courses = (await db().query(
    `SELECT c.*, c.starts_on::text AS starts_on, c.ends_on::text AS ends_on, c.cost_per_seat::float8 AS cost_per_seat, c.pass_mark::float8 AS pass_mark,
            (SELECT COUNT(*)::int FROM hr_enrolments e WHERE e.course_id = c.id AND e.status <> 'WITHDRAWN') AS registered,
            (SELECT COUNT(*)::int FROM hr_enrolments e WHERE e.course_id = c.id AND e.status = 'COMPLETED') AS completed,
            (SELECT round(avg(e.evaluation), 2)::float8 FROM hr_enrolments e WHERE e.course_id = c.id AND e.evaluation IS NOT NULL) AS evaluation,
            (SELECT COUNT(*)::int FROM hr_enrolments e WHERE e.course_id = c.id AND e.evaluation IS NOT NULL) AS evaluations
       FROM hr_courses c WHERE c.year = $1 ORDER BY c.starts_on, c.code`, [y])).rows;
  const cost = round2(courses.reduce((s: number, c: any) => s + c.cost_per_seat * c.seats, 0));
  return { year: y, plan, courses, plannedCost: cost };
}
export async function saveCourse(u: AuthUser, x: any) {
  if (!mofHr(u)) throw forbidden();
  if (!/^[A-Z0-9-]{3,20}$/.test(x?.code ?? "") || !Number.isInteger(x.year) || !text(x.titleEn) || !text(x.titleAr) || !text(x.titleFr) || !text(x.provider) || !isDate(x.startsOn) || !isDate(x.endsOn)
    || x.endsOn < x.startsOn || !Number.isInteger(x.days) || x.days < 1 || !Number.isInteger(x.seats) || x.seats < 1) throw badRequest("hr.invalid_course");
  return tx(async c => {
    await c.query("INSERT INTO hr_training_plans (year) VALUES ($1) ON CONFLICT DO NOTHING", [x.year]);
    if ((await c.query("SELECT status FROM hr_training_plans WHERE year = $1", [x.year])).rows[0].status === "APPROVED") throw conflict("hr.plan_approved");
    if (x.skill && !(await c.query("SELECT 1 FROM hr_skills WHERE code = $1", [x.skill])).rows[0]) throw badRequest("hr.unknown_skill");
    const r = (await c.query(`INSERT INTO hr_courses (code, year, title_en, title_ar, title_fr, skill, skill_level, provider, starts_on, ends_on, days, seats, cost_per_seat, pass_mark, location, created_by)
                              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
                              ON CONFLICT (code) DO UPDATE SET title_en = EXCLUDED.title_en, title_ar = EXCLUDED.title_ar, title_fr = EXCLUDED.title_fr, skill = EXCLUDED.skill, skill_level = EXCLUDED.skill_level,
                                provider = EXCLUDED.provider, starts_on = EXCLUDED.starts_on, ends_on = EXCLUDED.ends_on, days = EXCLUDED.days, seats = EXCLUDED.seats, cost_per_seat = EXCLUDED.cost_per_seat,
                                pass_mark = EXCLUDED.pass_mark, location = EXCLUDED.location RETURNING id`,
      [x.code, x.year, x.titleEn.trim(), x.titleAr.trim(), x.titleFr.trim(), x.skill ?? null, x.skillLevel ?? null, x.provider.trim(), x.startsOn, x.endsOn, x.days, x.seats, x.costPerSeat ?? 0, x.passMark ?? 50, x.location ?? null, u.username])).rows[0];
    if (Array.isArray(x.needs) && x.needs.length) await c.query("UPDATE hr_training_needs SET status = 'PLANNED', course_id = $2 WHERE id = ANY($1::int[]) AND year = $3", [x.needs, r.id, x.year]);
    await audit(c, { actor: u.username, action: "hr.course_save", entity: "hr_course", entityId: r.id, data: { code: x.code, needs: x.needs } });
    return { id: r.id };
  });
}
export async function approveTrainingPlan(u: AuthUser, year: number, x: { budget?: number }) {
  if (!mofHr(u)) throw forbidden();
  return tx(async c => {
    const r = await c.query("UPDATE hr_training_plans SET status = 'APPROVED', budget = $2, approved_by = $3, approved_at = now() WHERE year = $1 AND status = 'DRAFT' RETURNING year", [year, x?.budget ?? null, u.username]);
    if (!r.rows.length) throw conflict("hr.plan_approved");
    if (!(await c.query("SELECT 1 FROM hr_courses WHERE year = $1", [year])).rows[0]) throw badRequest("hr.plan_empty");
    await audit(c, { actor: u.username, action: "hr.training_plan_approve", entity: "hr_training_plan", entityId: year, data: x });
    return { status: "APPROVED" };
  });
}
export async function enrol(u: AuthUser, courseId: number, x: { employeeNo: string }) {
  mustHr(u);
  return tx(async c => {
    const co = (await c.query("SELECT c.*, p.status AS plan_status FROM hr_courses c JOIN hr_training_plans p ON p.year = c.year WHERE c.id = $1 FOR UPDATE", [courseId])).rows[0];
    if (!co) throw notFound();
    if (co.plan_status !== "APPROVED") throw conflict("hr.plan_not_approved");
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1 AND active", [x?.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    mustMinistry(u, e.ministry_id);
    const taken = Number((await c.query("SELECT COUNT(*)::int AS n FROM hr_enrolments WHERE course_id = $1 AND status <> 'WITHDRAWN'", [courseId])).rows[0].n);
    if (taken >= co.seats) throw conflict("hr.course_full");
    const r = await c.query("INSERT INTO hr_enrolments (course_id, employee_no, registered_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [courseId, x.employeeNo, u.username]);
    if (!r.rows.length) throw conflict("hr.already_registered");
    await audit(c, { actor: u.username, action: "hr.enrol", entity: "hr_course", entityId: courseId, data: x });
    return { id: r.rows[0].id };
  });
}
/** Attendance and test: completed if the pass mark is reached with 80% of the days attended; the course's skill is then recorded. */
export async function recordResult(u: AuthUser, enrolmentId: number, x: { daysAttended: number; testScore?: number; evaluation?: number; feedback?: string }) {
  mustHr(u);
  if (!Number.isInteger(x?.daysAttended) || x.daysAttended < 0 || (x.testScore !== undefined && !(x.testScore >= 0 && x.testScore <= 100)) || (x.evaluation !== undefined && !(Number.isInteger(x.evaluation) && x.evaluation >= 1 && x.evaluation <= 5)))
    throw badRequest("hr.invalid_result");
  return tx(async c => {
    const en = (await c.query(`SELECT e.*, c.days, c.pass_mark::float8 AS pass_mark, c.skill, c.skill_level, c.ends_on::text AS ends_on, p.ministry_id FROM hr_enrolments e JOIN hr_courses c ON c.id = e.course_id
                               JOIN payroll_employees p ON p.employee_no = e.employee_no WHERE e.id = $1 FOR UPDATE`, [enrolmentId])).rows[0];
    if (!en) throw notFound();
    mustMinistry(u, en.ministry_id);
    if (x.daysAttended > en.days) throw badRequest("hr.invalid_result");
    const attended = x.daysAttended / en.days >= 0.8;
    const status = x.daysAttended === 0 ? "ABSENT" : attended && (x.testScore ?? 0) >= en.pass_mark ? "COMPLETED" : "FAILED";
    await c.query(`UPDATE hr_enrolments SET status = $2, days_attended = $3, test_score = $4, completed_on = $5, evaluation = COALESCE($6, evaluation), feedback = COALESCE($7, feedback) WHERE id = $1`,
      [enrolmentId, status, x.daysAttended, x.testScore ?? null, status === "COMPLETED" ? en.ends_on : null, x.evaluation ?? null, x.feedback ?? null]);
    if (status === "COMPLETED" && en.skill && en.skill_level)
      await c.query(`INSERT INTO hr_employee_skills (employee_no, skill, level, source, assessed_on, recorded_by) VALUES ($1,$2,$3,'TRAINING',$4,$5)
                     ON CONFLICT (employee_no, skill) DO UPDATE SET level = GREATEST(hr_employee_skills.level, EXCLUDED.level), source = 'TRAINING', assessed_on = EXCLUDED.assessed_on, recorded_by = EXCLUDED.recorded_by`,
        [en.employee_no, en.skill, en.skill_level, en.ends_on, u.username]);
    await audit(c, { actor: u.username, action: "hr.training_result", entity: "hr_enrolment", entityId: enrolmentId, data: { ...x, status } });
    return { status };
  });
}
export async function enrolments(u: AuthUser, q: { courseId?: number; employeeNo?: string; year?: number }) {
  mustRead(u);
  const m = scopeOf(u), vals: any[] = [], where: string[] = [];
  const add = (sql: string, v: any) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  if (m) add("p.ministry_id = ?", m);
  if (q.courseId) add("e.course_id = ?", q.courseId);
  if (q.employeeNo) add("e.employee_no = ?", q.employeeNo);
  if (q.year) add("c.year = ?", q.year);
  return (await db().query(`SELECT e.*, e.test_score::float8 AS test_score, e.completed_on::text AS completed_on, c.code, c.title_en, c.title_ar, c.title_fr, c.starts_on::text AS starts_on, c.days,
                                   p.full_name_ar, p.full_name_en, p.ministry_id
                              FROM hr_enrolments e JOIN hr_courses c ON c.id = e.course_id JOIN payroll_employees p ON p.employee_no = e.employee_no
                             ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.starts_on, e.employee_no LIMIT 1000`, vals)).rows;
}

/* ================= leave alerts (FP 8.25.7) ================= */

/** Staff due back from leave within two days, and from November annual leave still largely untaken: each raised once. */
export async function runLeaveAlerts(c: Db = db()) {
  let raised = 0;
  for (const r of (await c.query(
    `SELECT l.employee_no, l.kind, l.to_date::text AS to_date, e.ministry_id, e.full_name_ar FROM leave_requests l JOIN payroll_employees e ON e.employee_no = l.employee_no
      WHERE l.status = 'APPROVED' AND l.to_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 2 AND e.active`)).rows) {
    const fresh = (await c.query("INSERT INTO hr_alerts (kind, employee_no, due_date, ministry_id) VALUES ('LEAVE_RETURN',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [r.employee_no, r.to_date, r.ministry_id])).rows.length;
    if (fresh) { await notify(c, { role: "HR_OFFICER", orgId: r.ministry_id, key: "hr.leave_return", params: { employee: r.employee_no, name: r.full_name_ar, date: r.to_date } }); raised++; }
  }
  // leave steps past their time limit (FP 8.25.9): one alert per request and step
  for (const r of await overdueSteps(c)) {
    const fresh = (await c.query("INSERT INTO hr_alerts (kind, employee_no, due_date, ministry_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id",
      [`LEAVE_STEP:${r.ref}:${r.step}`, r.employee_no, r.due, r.ministry_id])).rows.length;
    if (fresh) { await notify(c, { role: "HR_OFFICER", orgId: r.ministry_id, key: "hr.leave_step_overdue", params: { ref: r.ref, step: r.step } }); raised++; }
  }
  if (new Date().getUTCMonth() >= 10) {
    // from November: one alert per ministry for the staff with much annual leave still to take
    const year = new Date().getUTCFullYear();
    for (const r of (await leaveRows(c, null)).reduce((m: Map<string, number>, r: any) => r.unusedAlert ? m.set(r.ministry_id, (m.get(r.ministry_id) ?? 0) + 1) : m, new Map<string, number>())) {
      const [ministry, n] = r;
      if ((await c.query("SELECT 1 FROM hr_alerts WHERE kind = $1 AND due_date = $2", [`LEAVE_UNUSED:${ministry}`, `${year}-12-31`])).rows[0]) continue;
      await c.query("INSERT INTO hr_alerts (kind, employee_no, due_date, ministry_id) VALUES ($1,NULL,$2,$3)", [`LEAVE_UNUSED:${ministry}`, `${year}-12-31`, ministry]);
      await notify(c, { role: "HR_OFFICER", orgId: ministry, key: "hr.leave_unused", params: { n } });
      raised++;
    }
  }
  return { raised };
}

/** Individual leave monitoring: each employee's balances, whether on leave now and when back, and the flags raised. */
export async function leaveMonitor(u: AuthUser) {
  mustRead(u);
  return leaveRows(db(), scopeOf(u));
}
async function leaveRows(c: Db, ministry: string | null) {
  const year = new Date().getUTCFullYear();
  const rule = (await getRule("LEAVE", [], today(), c)) as any;
  const kinds = rule ? kindsOf(rule) : {}, alertDays = Number(rule?.unusedAlertDays ?? 10);
  const permissionDays = typeof kinds.PERMISSION?.days === "number" ? kinds.PERMISSION.days : null;
  const hoursPerDay = rule?.hourly?.hoursPerDay ?? 7;
  const hourly = (await c.query(`SELECT employee_no, SUM(hours)::float8 AS h FROM leave_requests WHERE status = 'APPROVED' AND kind = 'HOURLY' AND extract(year FROM from_date) = $1 GROUP BY 1`, [year])).rows;
  const used = (await c.query(`SELECT employee_no, kind, SUM(days)::int AS days FROM leave_requests WHERE status = 'APPROVED' AND extract(year FROM from_date) = $1 GROUP BY 1, 2`, [year])).rows;
  const now = (await c.query(`SELECT employee_no, kind, to_date::text AS back FROM leave_requests WHERE status = 'APPROVED' AND CURRENT_DATE BETWEEN from_date AND to_date`)).rows;
  const pending = (await c.query(`SELECT employee_no, COUNT(*)::int AS n FROM leave_requests WHERE status = 'SUBMITTED' GROUP BY 1`)).rows;
  const emps = (await c.query(`SELECT employee_no, full_name_ar, full_name_en, ministry_id, hire_date, birth_date FROM payroll_employees WHERE active ${ministry ? "AND ministry_id = $1" : ""} ORDER BY employee_no`, ministry ? [ministry] : [])).rows;
  const late = new Date().getUTCMonth() >= 10;
  return emps.map((e: any) => {
    const u2 = (k: string) => used.find((x: any) => x.employee_no === e.employee_no && x.kind === k)?.days ?? 0;
    const on = now.find((x: any) => x.employee_no === e.employee_no);
    const h = hourly.find((x: any) => x.employee_no === e.employee_no)?.h ?? 0;
    const annualLeft = Math.round((adminEntitlement(rule, e, year) - u2("ANNUAL") - h / hoursPerDay) * 100) / 100;
    const permissionLeft = permissionDays !== null ? permissionDays - u2("PERMISSION") : null;
    const { hire_date, birth_date, ...pub } = e;
    return { ...pub, annualLeft, sickUsed: u2("SICK"), permissionLeft, onLeave: on?.kind ?? null, backOn: on?.back ?? null, pending: pending.find((x: any) => x.employee_no === e.employee_no)?.n ?? 0,
             unusedAlert: late && annualLeft >= alertDays, exhausted: annualLeft <= 0 };
  });
}
