/**
 * The HR self-service portal (FP 8.27.1–8.27.8, 8.25.8), web and mobile (one responsive application).
 *
 * Every public employee can have an account (role EMPLOYEE) tied to their staff record:
 *  - their own data, position, skills, training, appraisals (with their comment) and career path;
 *  - leave balance and requests (filed themselves, or by their manager or HR for them);
 *  - payslips of approved runs and what each line of the payslip means;
 *  - training offers, calls for applications, vacant posts and the next step of their path;
 *  - requests: exit authorisation, training, loan, advance on premium, administrative documents
 *    (work and salary certificates, service record) and changes to their personal data;
 *  - news, memos and events; their attendance; their biometric enrolment.
 * A line manager (an employee others report to) also sees the team, its schedule and absences,
 * endorses or refuses the team's leave and requests, holds the annual interviews, keeps the
 * attendance sheet where there is no terminal and publishes memos to the team.
 * HR then decides and carries out what was asked (enrolment, payroll element, record change,
 * document). The ministry still approves leave. Nothing reaches the record or the payroll
 * without HR, and every step is audited.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { hashPassword } from "../../lib/security.js";
import crypto from "node:crypto";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";
import { fileLeave, leaveBalance, leaveRule } from "./hr.service.js";
import { applyRecordChanges, checkChanges } from "./hr.org.js";
import { enrol } from "./hr.talent.js";
import { dayMap, monthDays, recordSheet, lastDay } from "./hr.attendance.js";
import { printHrDoc } from "./hr.docs.js";

const KINDS = ["EXIT_AUTH", "TRAINING", "LOAN", "ADVANCE", "DOCUMENT", "DATA_CHANGE"] as const;
const DOCUMENTS = ["WORK", "SALARY", "SERVICE_RECORD"] as const;
/** Personal data the official may ask to change; the rest of the record is HR's. */
const SELF_FIELDS = ["phone", "email", "address", "governorate", "maritalStatus", "children", "qualification", "education"];
/** Who looks at a request first: the line manager (if the official has one), then HR. */
const VIA_MANAGER: Record<string, boolean> = { EXIT_AUTH: true, TRAINING: true, LOAN: true, ADVANCE: true, DOCUMENT: false, DATA_CHANGE: true };
const text = (s: any, min = 2) => typeof s === "string" && s.trim().length >= min;
const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const isTime = (s: any) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const isPeriod = (s: any) => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const today = () => new Date().toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const scopeOf = (u: AuthUser) => ["HR_OFFICER", "MINISTRY_APPROVER"].includes(u.role) && u.orgId !== "MOF" ? u.orgId : null;
const nextPeriod = (p: string) => { const y = Number(p.slice(0, 4)), m = Number(p.slice(5, 7)); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };

export interface StaffCreditRule { advanceMaxMonths: number; advanceRecoveryMonths: number; loanMaxMonths: number; loanMaxShare: number; exitAuthMaxHours: number }
async function creditRule(c: Db): Promise<StaffCreditRule> {
  const r = await getRule("STAFF_CREDIT", [null], undefined, c);
  return { advanceMaxMonths: r?.advanceMaxMonths ?? 1, advanceRecoveryMonths: r?.advanceRecoveryMonths ?? 3, loanMaxMonths: r?.loanMaxMonths ?? 60, loanMaxShare: r?.loanMaxShare ?? 0.4, exitAuthMaxHours: r?.exitAuthMaxHours ?? 3 };
}

/** The staff record of the signed-in official. */
async function me(c: Db, u: AuthUser) {
  if (u.role !== "EMPLOYEE") throw forbidden();
  const e = (await c.query(`SELECT e.* FROM users u JOIN payroll_employees e ON e.employee_no = u.employee_no WHERE u.id = $1`, [u.id])).rows[0];
  if (!e) throw forbidden("portal.no_record");
  return e;
}
/** A member of the signed-in manager's team. */
async function teamMember(c: Db, mgr: any, no: string, lock = false) {
  const e = (await c.query(`SELECT * FROM payroll_employees WHERE employee_no = $1 AND line_manager = $2 AND active${lock ? " FOR UPDATE" : ""}`, [no, mgr.employee_no])).rows[0];
  if (!e) throw forbidden("portal.not_in_team");
  return e;
}
async function teamOf(c: Db, mgrNo: string) {
  return (await c.query(`SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.position_id, e.grade, e.status_code, e.ministry_id, p.title_en, p.title_ar, p.title_fr, p.job_code
                           FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id WHERE e.line_manager = $1 AND e.active ORDER BY e.employee_no`, [mgrNo])).rows;
}
async function userOf(c: Db, employeeNo: string | null) {
  if (!employeeNo) return null;
  return (await c.query("SELECT id FROM users WHERE employee_no = $1 AND active", [employeeNo])).rows[0]?.id ?? null;
}

/* ================= the official ================= */

export async function home(u: AuthUser) {
  const c = db(), e = await me(c, u);
  const [balance, requests, leave, news, pay, team] = await Promise.all([
    leaveBalance(c, e.employee_no),
    c.query("SELECT ref, kind, status, filed_at FROM hr_requests WHERE employee_no = $1 AND status IN ('WITH_MANAGER','WITH_HR','APPROVED') ORDER BY id DESC LIMIT 5", [e.employee_no]),
    c.query("SELECT ref, kind, from_date::text AS from_date, to_date::text AS to_date, status, manager_status FROM leave_requests WHERE employee_no = $1 AND status = 'SUBMITTED' ORDER BY id DESC", [e.employee_no]),
    newsFor(c, e, 5),
    c.query(`SELECT r.id AS run_id, r.period, l.net::float8 AS net FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.employee_no = $1 AND l.included AND r.status = 'APPROVED' ORDER BY r.period DESC, r.id DESC LIMIT 1`, [e.employee_no]),
    c.query("SELECT COUNT(*)::int AS n FROM payroll_employees WHERE line_manager = $1 AND active", [e.employee_no]),
  ]);
  const toEndorse = team.rows[0].n ? Number((await c.query(
    `SELECT (SELECT COUNT(*) FROM leave_requests l JOIN payroll_employees x ON x.employee_no = l.employee_no WHERE x.line_manager = $1 AND l.status = 'SUBMITTED' AND l.manager_status = 'PENDING')
          + (SELECT COUNT(*) FROM hr_requests WHERE manager_no = $1 AND status = 'WITH_MANAGER') AS n`, [e.employee_no])).rows[0].n) : 0;
  return {
    employee: { employee_no: e.employee_no, full_name_ar: e.full_name_ar, full_name_en: e.full_name_en, ministry_id: e.ministry_id, biometric_enrolled: e.biometric_enrolled },
    balance, openRequests: requests.rows, pendingLeave: leave.rows, news, lastPay: pay.rows[0] ?? null,
    manager: team.rows[0].n > 0, teamSize: team.rows[0].n, toEndorse,
  };
}

/** The official's own record: personal data, position, grade, skills, training, appraisals, path. */
export async function record(u: AuthUser) {
  const c = db(), e = await me(c, u);
  const no = e.employee_no;
  const [pos, mgr, skills, training, appraisals, paths, changes, docs, experiences] = await Promise.all([
    c.query(`SELECT p.id, p.title_en, p.title_ar, p.title_fr, p.job_code, p.grade, un.name_en AS unit_en, un.name_ar AS unit_ar, un.name_fr AS unit_fr, o.name_en, o.name_ar, o.name_fr
               FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id LEFT JOIN hr_units un ON un.id = p.hr_unit JOIN orgs o ON o.id = e.ministry_id WHERE e.employee_no = $1`, [no]),
    c.query("SELECT employee_no, full_name_ar, full_name_en FROM payroll_employees WHERE employee_no = $1", [e.line_manager]),
    c.query("SELECT s.skill, s.level, s.source, s.assessed_on::text AS assessed_on, k.name_en, k.name_ar, k.name_fr FROM hr_employee_skills s JOIN hr_skills k ON k.code = s.skill WHERE s.employee_no = $1 ORDER BY s.skill", [no]),
    c.query(`SELECT n.id, n.status, n.days_attended, n.test_score::float8 AS test_score, n.completed_on::text AS completed_on, n.evaluation, c.code, c.title_en, c.title_ar, c.title_fr,
                    c.starts_on::text AS starts_on, c.ends_on::text AS ends_on FROM hr_enrolments n JOIN hr_courses c ON c.id = n.course_id WHERE n.employee_no = $1 ORDER BY c.starts_on DESC`, [no]),
    c.query(`SELECT id, period, objectives::float8 AS objectives, competencies::float8 AS competencies, rating::float8 AS rating, potential, strengths, improvements, appraiser, employee_comment, status,
                    interview_on::text AS interview_on FROM hr_appraisals WHERE employee_no = $1 ORDER BY period DESC`, [no]),
    c.query(`SELECT ep.path, ep.step, ep.since::text AS since, ep.agreed_by_employee, p.name_en, p.name_ar, p.name_fr FROM hr_employee_paths ep JOIN hr_career_paths p ON p.code = ep.path WHERE ep.employee_no = $1`, [no]),
    c.query("SELECT field, old_value, new_value, reason, changed_by, changed_at FROM hr_record_changes WHERE employee_no = $1 ORDER BY changed_at DESC LIMIT 20", [no]).catch(() => ({ rows: [] })),
    c.query("SELECT id, ref, kind, title, pages, uploaded_at FROM hr_documents WHERE employee_no = $1 ORDER BY uploaded_at DESC", [no]).catch(() => ({ rows: [] })),
    c.query("SELECT * FROM hr_experiences WHERE employee_no = $1 ORDER BY id DESC", [no]).catch(() => ({ rows: [] })),
  ]);
  const d = (v: any) => v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null;
  return {
    personal: {
      employee_no: no, national_id: e.national_id, full_name_ar: e.full_name_ar, full_name_en: e.full_name_en, birth_date: d(e.birth_date), birth_place: e.birth_place, gender: e.gender,
      nationality: e.nationality, marital_status: e.marital_status, children: e.children, education: e.education, qualification: e.qualification, address: e.address, governorate: e.governorate,
      phone: e.phone, email: e.email,
    },
    employment: {
      ministry_id: e.ministry_id, hire_date: d(e.hire_date), employment_type: e.employment_type, contract_end: d(e.contract_end), status_code: e.status_code, grade: e.grade,
      monthly_gross: Number(e.monthly_gross ?? 0), pay_method: e.pay_method, account_no: e.account_no ? `…${String(e.account_no).slice(-4)}` : null, position: pos.rows[0] ?? null, line_manager: mgr.rows[0] ?? null,
    },
    skills: skills.rows, training: training.rows, appraisals: appraisals.rows, paths: paths.rows, changes: changes.rows, documents: docs.rows, experiences: experiences.rows,
    selfFields: SELF_FIELDS,
  };
}

export async function commentAppraisal(u: AuthUser, id: number, x: { comment: string }) {
  if (!text(x?.comment, 5)) throw badRequest("portal.comment_required");
  return tx(async c => {
    const e = await me(c, u);
    const a = (await c.query("SELECT * FROM hr_appraisals WHERE id = $1 AND employee_no = $2 FOR UPDATE", [id, e.employee_no])).rows[0];
    if (!a) throw notFound();
    await c.query("UPDATE hr_appraisals SET employee_comment = $2 WHERE id = $1", [id, x.comment.trim()]);
    await audit(c, { actor: u.username, action: "portal.appraisal_comment", entity: "employee", entityId: e.employee_no, data: { period: a.period } });
    return { ok: true };
  });
}
export async function agreePath(u: AuthUser, path: string) {
  return tx(async c => {
    const e = await me(c, u);
    const r = await c.query("UPDATE hr_employee_paths SET agreed_by_employee = TRUE WHERE employee_no = $1 AND path = $2 RETURNING path", [e.employee_no, path]);
    if (!r.rows.length) throw notFound();
    await audit(c, { actor: u.username, action: "portal.path_agreed", entity: "employee", entityId: e.employee_no, data: { path } });
    return { ok: true };
  });
}

/* ---------------- leave ---------------- */

export async function myLeave(u: AuthUser) {
  const c = db(), e = await me(c, u);
  const rule = await leaveRule(c);
  return {
    balance: await leaveBalance(c, e.employee_no), kinds: Object.keys(rule?.entitlements ?? {}), weekend: rule?.weekend ?? [],
    requests: (await c.query(`SELECT id, ref, kind, from_date::text AS from_date, to_date::text AS to_date, days, note, status, filed_via, manager_status, manager_note, decision_reason, created_at
                                FROM leave_requests WHERE employee_no = $1 ORDER BY from_date DESC LIMIT 50`, [e.employee_no])).rows,
  };
}
/** Leave filed by the official, or by their manager for a member of the team. */
export async function requestLeave(u: AuthUser, x: { kind: string; from: string; to: string; note?: string; employeeNo?: string }) {
  return tx(async c => {
    const self = await me(c, u);
    if (x?.employeeNo && x.employeeNo !== self.employee_no) return fileLeave(c, u, await teamMember(c, self, x.employeeNo), x, "MANAGER");
    if (!self.active) throw forbidden();
    return fileLeave(c, u, self, x, "SELF");
  });
}
export async function withdrawLeave(u: AuthUser, id: number) {
  return tx(async c => {
    const e = await me(c, u);
    const l = (await c.query("SELECT * FROM leave_requests WHERE id = $1 AND employee_no = $2 FOR UPDATE", [id, e.employee_no])).rows[0];
    if (!l) throw notFound();
    if (l.status !== "SUBMITTED") throw conflict("hr.already_decided");
    await c.query("UPDATE leave_requests SET status = 'WITHDRAWN' WHERE id = $1", [id]);
    await audit(c, { actor: u.username, action: "portal.leave_withdrawn", entity: "leave_request", entityId: id, data: { ref: l.ref } });
    return { status: "WITHDRAWN" };
  });
}

/* ---------------- pay ---------------- */

export async function payslips(u: AuthUser) {
  const c = db(), e = await me(c, u);
  return (await c.query(
    `SELECT r.id AS run_id, r.period, r.approved_at, l.gross::float8 AS gross, l.tax::float8 AS tax, l.deductions::float8 AS deductions, l.net::float8 AS net, l.included, l.exclusion
       FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.employee_no = $1 AND r.status = 'APPROVED' ORDER BY r.period DESC, r.id DESC LIMIT 36`, [e.employee_no])).rows;
}
/** The official's own payslip of an approved run (printing checks it again). */
export async function ownPayslip(u: AuthUser, runId: number) {
  const c = db(), e = await me(c, u);
  const r = (await c.query(`SELECT r.id FROM payroll_runs r JOIN payroll_run_lines l ON l.run_id = r.id WHERE r.id = $1 AND l.employee_no = $2 AND r.status = 'APPROVED'`, [runId, e.employee_no])).rows[0];
  if (!r) throw notFound();
  return `${runId}:${e.employee_no}`;
}
/** What each line of the payslip is and the rule that sets it (FP 8.27.6). */
export async function payRules(u: AuthUser) {
  const c = db(), e = await me(c, u);
  const period = today().slice(0, 7);
  const els = (await c.query(
    `SELECT pe.code, pe.kind, pe.name_en, pe.name_ar, pe.name_fr, pe.method, pe.taxable, pe.pensionable, pe.applies_to_all,
            (SELECT row_to_json(x) FROM (SELECT amount::float8 AS amount, rate::float8 AS rate, effective_from::text AS effective_from FROM pay_element_rates WHERE element = pe.code AND effective_from <= now() ORDER BY effective_from DESC LIMIT 1) x) AS rate,
            (SELECT row_to_json(y) FROM (SELECT amount::float8 AS amount, rate::float8 AS rate, from_period, to_period, total_limit::float8 AS total_limit, reference FROM employee_pay_elements
               WHERE employee_no = $1 AND element = pe.code AND ended_by IS NULL AND from_period <= $2 AND (to_period IS NULL OR to_period >= $2) ORDER BY id DESC LIMIT 1) y) AS mine
       FROM pay_elements pe WHERE pe.active ORDER BY pe.kind DESC, pe.code`, [e.employee_no, period])).rows
    .filter((x: any) => x.applies_to_all || x.mine);
  const tax = await getRule("INCOME_TAX", [null], undefined, c);
  return { basic: Number(e.monthly_gross ?? 0), grade: e.grade, elements: els, tax };
}

/* ---------------- opportunities ---------------- */

/** Training offers, calls for applications, vacant posts and the next step of the career path. */
export async function opportunities(u: AuthUser) {
  const c = db(), e = await me(c, u);
  const [courses, offers, vacant, path] = await Promise.all([
    c.query(`SELECT c.id, c.code, c.title_en, c.title_ar, c.title_fr, c.provider, c.starts_on::text AS starts_on, c.ends_on::text AS ends_on, c.days, c.seats, c.location, c.skill,
                    c.seats - (SELECT COUNT(*) FROM hr_enrolments n WHERE n.course_id = c.id AND n.status <> 'WITHDRAWN')::int AS seats_left,
                    EXISTS (SELECT 1 FROM hr_enrolments n WHERE n.course_id = c.id AND n.employee_no = $1) AS enrolled
               FROM hr_courses c JOIN hr_training_plans p ON p.year = c.year AND p.status = 'APPROVED' WHERE c.starts_on > $2 ORDER BY c.starts_on`, [e.employee_no, today()]),
    c.query(`SELECT o.ref, o.title, o.description, o.requirements, o.posts, o.opens_on::text AS opens_on, o.closes_on::text AS closes_on, o.job_code, j.title_en, j.title_ar, j.title_fr, r.ministry_id
               FROM hr_job_offers o JOIN hr_jobs j ON j.code = o.job_code JOIN hr_recruitment_requests r ON r.id = o.request_id
              WHERE o.status = 'PUBLISHED' AND (o.closes_on IS NULL OR o.closes_on >= $1) ORDER BY o.closes_on`, [today()]),
    c.query(`SELECT p.id, p.title_en, p.title_ar, p.title_fr, p.grade, p.job_code FROM hr_positions p
              WHERE p.ministry_id = $1 AND p.active AND p.funded AND NOT EXISTS (SELECT 1 FROM payroll_employees x WHERE x.position_id = p.id AND x.active) ORDER BY p.id`, [e.ministry_id]).catch(() => ({ rows: [] })),
    nextStep(c, e.employee_no),
  ]);
  return { courses: courses.rows, offers: offers.rows, vacant: vacant.rows, path };
}
/** The next step of each path the official is on, and which conditions are met. */
async function nextStep(c: Db, no: string) {
  const rows = (await c.query(
    `SELECT ep.path, ep.step, ep.since::text AS since, p.name_en, p.name_ar, p.name_fr, s.seq, s.job_code, s.min_years::float8 AS min_years, s.min_rating::float8 AS min_rating, s.training,
            j.title_en, j.title_ar, j.title_fr,
            (SELECT a.rating::float8 FROM hr_appraisals a WHERE a.employee_no = ep.employee_no AND a.status = 'VALIDATED' ORDER BY a.period DESC LIMIT 1) AS last_rating,
            (SELECT bool_or(n.status = 'COMPLETED') FROM hr_enrolments n JOIN hr_courses c ON c.id = n.course_id WHERE n.employee_no = ep.employee_no AND c.code = s.training) AS trained
       FROM hr_employee_paths ep JOIN hr_career_paths p ON p.code = ep.path
       LEFT JOIN hr_career_steps s ON s.path = ep.path AND s.seq = ep.step + 1 LEFT JOIN hr_jobs j ON j.code = s.job_code
      WHERE ep.employee_no = $1`, [no])).rows;
  return rows.map((r: any) => {
    const years = round2((Date.now() - Date.parse(r.since)) / (365.25 * 864e5));
    return { ...r, years, conditions: r.seq ? { years: years >= r.min_years, rating: r.min_rating == null || (r.last_rating ?? 0) >= r.min_rating, training: !r.training || !!r.trained } : null };
  });
}

/* ---------------- requests ---------------- */

async function checkRequest(c: Db, e: any, kind: string, d: any) {
  const rule = await creditRule(c);
  switch (kind) {
    case "EXIT_AUTH": {
      if (!isDate(d?.date) || d.date < today() || !isTime(d.from) || !isTime(d.to) || d.to <= d.from) throw badRequest("portal.invalid_exit");
      if ((mins(d.to) - mins(d.from)) / 60 > rule.exitAuthMaxHours) throw badRequest("portal.exit_too_long", { max: rule.exitAuthMaxHours });
      if (!text(d.reason, 5)) throw badRequest("hr.reason_required");
      return { date: d.date, from: d.from, to: d.to, reason: d.reason.trim() };
    }
    case "TRAINING": {
      const co = (await c.query("SELECT c.id, c.code, c.starts_on::text AS starts_on FROM hr_courses c JOIN hr_training_plans p ON p.year = c.year AND p.status = 'APPROVED' WHERE c.id = $1", [d?.courseId])).rows[0];
      if (!co || co.starts_on <= today()) throw badRequest("portal.course_not_open");
      if ((await c.query("SELECT 1 FROM hr_enrolments WHERE course_id = $1 AND employee_no = $2", [co.id, e.employee_no])).rows[0]) throw conflict("hr.already_enrolled");
      if (!text(d.reason, 10)) throw badRequest("hr.reason_required");
      return { courseId: co.id, course: co.code, reason: d.reason.trim() };
    }
    case "LOAN": {
      const amount = Number(d?.amount), months = Number(d?.months);
      if (!(amount > 0) || !Number.isInteger(months) || months < 1 || months > rule.loanMaxMonths || !text(d.purpose, 5)) throw badRequest("portal.invalid_loan", { maxMonths: rule.loanMaxMonths });
      const monthly = round2(amount / months), max = round2(Number(e.monthly_gross) * rule.loanMaxShare);
      if (monthly > max) throw badRequest("portal.loan_too_high", { monthly, max });
      return { amount, months, monthly, purpose: d.purpose.trim(), lender: text(d.lender) ? d.lender.trim() : null };
    }
    case "ADVANCE": {
      const amount = Number(d?.amount), max = round2(Number(e.monthly_gross) * rule.advanceMaxMonths);
      if (!(amount > 0) || !text(d.reason, 5)) throw badRequest("portal.invalid_advance");
      if (amount > max) throw badRequest("portal.advance_too_high", { max });
      if ((await c.query("SELECT 1 FROM employee_pay_elements WHERE employee_no = $1 AND element = 'ADVANCE' AND ended_by IS NULL AND (to_period IS NULL OR to_period >= $2)", [e.employee_no, today().slice(0, 7)])).rows[0])
        throw conflict("portal.advance_outstanding");
      return { amount, reason: d.reason.trim(), recoveryMonths: rule.advanceRecoveryMonths };
    }
    case "DOCUMENT": {
      if (!(DOCUMENTS as readonly string[]).includes(d?.document)) throw badRequest("portal.invalid_document");
      return { document: d.document, purpose: text(d.purpose) ? d.purpose.trim() : null };
    }
    case "DATA_CHANGE": {
      const ch = d?.changes ?? {};
      if (!Object.keys(ch).length || Object.keys(ch).some(k => !SELF_FIELDS.includes(k))) throw badRequest("portal.field_not_allowed");
      checkChanges(ch, d.reason);
      return { changes: ch, reason: d.reason.trim() };
    }
  }
  throw badRequest("portal.invalid_kind");
}

export async function fileRequest(u: AuthUser, x: { kind: string; details: any }) {
  if (!(KINDS as readonly string[]).includes(x?.kind)) throw badRequest("portal.invalid_kind");
  return tx(async c => {
    const e = await me(c, u);
    if (!e.active) throw forbidden();
    const details = await checkRequest(c, e, x.kind, x.details);
    const withManager = VIA_MANAGER[x.kind] && !!e.line_manager;
    const ref = `RQ-${today().slice(0, 4)}-${String((await c.query("SELECT nextval('hr_request_seq') AS n")).rows[0].n).padStart(5, "0")}`;
    const r = (await c.query(`INSERT INTO hr_requests (ref, employee_no, kind, details, status, filed_by, manager_no) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [ref, e.employee_no, x.kind, details, withManager ? "WITH_MANAGER" : "WITH_HR", u.username, withManager ? e.line_manager : null])).rows[0];
    await audit(c, { actor: u.username, action: "portal.request_filed", entity: "hr_request", entityId: r.id, data: { ref, kind: x.kind } });
    if (withManager) { const m = await userOf(c, e.line_manager); if (m) await notify(c, { userId: m, key: "portal.request_to_endorse", params: { ref, employee: e.employee_no } }); }
    else await notify(c, { role: "HR_OFFICER", orgId: e.ministry_id, key: "portal.request_to_hr", params: { ref } });
    return { id: r.id, ref, status: withManager ? "WITH_MANAGER" : "WITH_HR" };
  });
}
const REQ_COLS = `r.id, r.ref, r.employee_no, r.kind, r.details, r.status, r.filed_by, r.filed_at, r.manager_no, r.manager_by, r.manager_at, r.manager_note, r.decided_by, r.decided_at, r.decision_note, r.result`;
export async function myRequests(u: AuthUser) {
  const c = db(), e = await me(c, u);
  return (await c.query(`SELECT ${REQ_COLS} FROM hr_requests r WHERE r.employee_no = $1 ORDER BY r.id DESC LIMIT 100`, [e.employee_no])).rows;
}
export async function withdrawRequest(u: AuthUser, id: number) {
  return tx(async c => {
    const e = await me(c, u);
    const r = (await c.query("SELECT * FROM hr_requests WHERE id = $1 AND employee_no = $2 FOR UPDATE", [id, e.employee_no])).rows[0];
    if (!r) throw notFound();
    if (!["WITH_MANAGER", "WITH_HR"].includes(r.status)) throw conflict("hr.already_decided");
    await c.query("UPDATE hr_requests SET status = 'WITHDRAWN' WHERE id = $1", [id]);
    await audit(c, { actor: u.username, action: "portal.request_withdrawn", entity: "hr_request", entityId: id, data: { ref: r.ref } });
    return { status: "WITHDRAWN" };
  });
}
/** An administrative document HR has issued, printed by the official. */
export async function printRequestDoc(u: AuthUser, id: number, lang: string, base: string) {
  const c = db(), e = await me(c, u);
  const r = (await c.query("SELECT * FROM hr_requests WHERE id = $1 AND employee_no = $2", [id, e.employee_no])).rows[0];
  if (!r || r.kind !== "DOCUMENT") throw notFound();
  if (r.status !== "DONE") throw conflict("portal.document_not_issued");
  const doc = r.details.document === "WORK" ? "work" : r.details.document === "SALARY" ? "salary" : "attestation";
  return printHrDoc(u, doc, new URLSearchParams({ employee: e.employee_no }), lang, base, true);
}

export async function newsFor(c: Db, e: any, limit = 30) {
  return (await c.query(
    `SELECT n.id, n.kind, n.title, n.body, n.ministry_id, n.team_of, n.event_on::text AS event_on, n.expires_on::text AS expires_on, n.published_by, n.published_at
       FROM hr_news n WHERE (n.expires_on IS NULL OR n.expires_on >= $3)
        AND ((n.team_of IS NULL AND (n.ministry_id IS NULL OR n.ministry_id = $1)) OR n.team_of = $2 OR n.team_of = $4)
      ORDER BY n.published_at DESC LIMIT ${Number(limit)}`, [e.ministry_id, e.line_manager, today(), e.employee_no])).rows;
}
export async function news(u: AuthUser) { const c = db(); return newsFor(c, await me(c, u)); }

export async function myAttendance(u: AuthUser, period?: string) {
  const c = db(), e = await me(c, u);
  return monthDays(c, e.employee_no, isPeriod(period) ? period! : today().slice(0, 7));
}

/* ================= the line manager ================= */

async function manager(c: Db, u: AuthUser) {
  const m = await me(c, u);
  if (!(await c.query("SELECT 1 FROM payroll_employees WHERE line_manager = $1 AND active LIMIT 1", [m.employee_no])).rows[0]) throw forbidden("portal.not_a_manager");
  return m;
}

/** The team today: who is in, on leave, in training or absent, and what waits for the manager. */
export async function team(u: AuthUser) {
  const c = db(), m = await manager(c, u);
  const t = today(), rows = await teamOf(c, m.employee_no);
  const out: any[] = [];
  for (const r of rows) {
    const [d] = await dayMap(c, r.employee_no, t, t);
    const last = (await c.query("SELECT rating::float8 AS rating, period FROM hr_appraisals WHERE employee_no = $1 AND status = 'VALIDATED' ORDER BY period DESC LIMIT 1", [r.employee_no])).rows[0];
    out.push({ ...r, today: d?.code ?? null, in: d?.in ?? null, leave: d?.leave ?? null, course: d?.course ?? null, lastRating: last?.rating ?? null, lastPeriod: last?.period ?? null });
  }
  return out;
}
/** The team's month, day by day (work schedule, leave, training and absences). */
export async function teamSchedule(u: AuthUser, period?: string) {
  const c = db(), m = await manager(c, u);
  const p = isPeriod(period) ? period! : today().slice(0, 7);
  const from = `${p}-01`, to = lastDay(p);
  const rows = await teamOf(c, m.employee_no);
  const members: any[] = [];
  for (const r of rows) members.push({ employee_no: r.employee_no, full_name_ar: r.full_name_ar, full_name_en: r.full_name_en, days: await dayMap(c, r.employee_no, from, to) });
  const absences = members.flatMap((x: any) => x.days.filter((d: any) => d.code === "A").map((d: any) => ({ employee_no: x.employee_no, full_name_ar: x.full_name_ar, full_name_en: x.full_name_en, day: d.day })));
  const late = members.flatMap((x: any) => x.days.filter((d: any) => d.late + d.early - d.excused > 0).map((d: any) => ({ employee_no: x.employee_no, full_name_ar: x.full_name_ar, full_name_en: x.full_name_en, day: d.day, minutes: d.late + d.early - d.excused, in: d.in, out: d.out })));
  return { period: p, members, absences, late };
}
export async function teamRequests(u: AuthUser) {
  const c = db(), m = await manager(c, u);
  const leave = (await c.query(
    `SELECT l.id, l.ref, l.employee_no, l.kind, l.from_date::text AS from_date, l.to_date::text AS to_date, l.days, l.note, l.status, l.manager_status, e.full_name_ar, e.full_name_en
       FROM leave_requests l JOIN payroll_employees e ON e.employee_no = l.employee_no WHERE e.line_manager = $1 ORDER BY (l.manager_status = 'PENDING' AND l.status = 'SUBMITTED') DESC, l.id DESC LIMIT 50`, [m.employee_no])).rows;
  const requests = (await c.query(
    `SELECT ${REQ_COLS}, e.full_name_ar, e.full_name_en FROM hr_requests r JOIN payroll_employees e ON e.employee_no = r.employee_no WHERE r.manager_no = $1 ORDER BY (r.status = 'WITH_MANAGER') DESC, r.id DESC LIMIT 50`, [m.employee_no])).rows;
  return { leave, requests };
}
export async function endorseLeave(u: AuthUser, id: number, x: { decision: string; note?: string }) {
  if (!["endorse", "refuse"].includes(x?.decision)) throw badRequest("request.invalid_decision");
  if (x.decision === "refuse" && !text(x.note, 10)) throw badRequest("hr.reason_required");
  return tx(async c => {
    const m = await manager(c, u);
    const l = (await c.query("SELECT l.*, e.ministry_id, e.line_manager FROM leave_requests l JOIN payroll_employees e ON e.employee_no = l.employee_no WHERE l.id = $1 FOR UPDATE OF l", [id])).rows[0];
    if (!l || l.line_manager !== m.employee_no) throw notFound();
    if (l.status !== "SUBMITTED" || l.manager_status !== "PENDING") throw conflict("hr.already_decided");
    const endorse = x.decision === "endorse";
    await c.query(`UPDATE leave_requests SET manager_status = $2, manager_by = $3, manager_at = now(), manager_note = $4${endorse ? "" : ", status = 'REJECTED', decision_reason = $4"} WHERE id = $1`,
      [id, endorse ? "ENDORSED" : "REFUSED", u.username, x.note?.trim() || null]);
    await audit(c, { actor: u.username, action: `portal.leave_${x.decision}`, entity: "leave_request", entityId: id, data: { ref: l.ref, note: x.note?.trim() || undefined } });
    if (endorse) await notify(c, { role: "MINISTRY_APPROVER", orgId: l.ministry_id, key: "hr.leave_awaiting", params: { ref: l.ref } });
    else await notify(c, { userId: l.created_by, key: "hr.leave_rejected", params: { ref: l.ref } });
    return { managerStatus: endorse ? "ENDORSED" : "REFUSED" };
  });
}
/** The manager's step: an exit authorisation is decided here; the rest goes on to HR. */
export async function managerDecide(u: AuthUser, id: number, x: { decision: string; note?: string }) {
  if (!["endorse", "refuse"].includes(x?.decision)) throw badRequest("request.invalid_decision");
  if (x.decision === "refuse" && !text(x.note, 10)) throw badRequest("hr.reason_required");
  return tx(async c => {
    const m = await manager(c, u);
    const r = (await c.query("SELECT r.*, e.ministry_id FROM hr_requests r JOIN payroll_employees e ON e.employee_no = r.employee_no WHERE r.id = $1 FOR UPDATE OF r", [id])).rows[0];
    if (!r || r.manager_no !== m.employee_no) throw notFound();
    if (r.status !== "WITH_MANAGER") throw conflict("hr.already_decided");
    const status = x.decision === "refuse" ? "REJECTED" : r.kind === "EXIT_AUTH" ? "APPROVED" : "WITH_HR";
    await c.query("UPDATE hr_requests SET status = $2, manager_by = $3, manager_at = now(), manager_note = $4 WHERE id = $1", [id, status, u.username, x.note?.trim() || null]);
    await audit(c, { actor: u.username, action: `portal.request_${x.decision}`, entity: "hr_request", entityId: id, data: { ref: r.ref, kind: r.kind, status } });
    const owner = await userOf(c, r.employee_no);
    if (status === "WITH_HR") await notify(c, { role: "HR_OFFICER", orgId: r.ministry_id, key: "portal.request_to_hr", params: { ref: r.ref } });
    else if (owner) await notify(c, { userId: owner, key: status === "APPROVED" ? "portal.request_approved" : "portal.request_rejected", params: { ref: r.ref } });
    return { status };
  });
}
/** The annual (or half-yearly) interview, recorded by the manager; the ministry validates it. */
export async function interview(u: AuthUser, x: any) {
  const ok = (n: any) => typeof n === "number" && n >= 1 && n <= 5;
  if (!/^\d{4}-(H1|H2|Y)$/.test(x?.period ?? "") || !ok(x.objectives) || !ok(x.competencies) || (x.potential && !["HIGH", "MEDIUM", "LOW"].includes(x.potential))
    || !isDate(x.interviewOn) || x.interviewOn > today()) throw badRequest("hr.invalid_appraisal");
  return tx(async c => {
    const m = await manager(c, u);
    const e = await teamMember(c, m, x.employeeNo);
    const ex = (await c.query("SELECT status FROM hr_appraisals WHERE employee_no = $1 AND period = $2", [e.employee_no, x.period])).rows[0];
    if (ex?.status === "VALIDATED") throw conflict("hr.appraisal_validated");
    const rating = round2((x.objectives + x.competencies) / 2);
    const appraiser = `${m.full_name_en || m.full_name_ar} (${m.employee_no})`;
    await c.query(`INSERT INTO hr_appraisals (employee_no, period, objectives, competencies, rating, strengths, improvements, potential, appraiser, interview_on)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                   ON CONFLICT (employee_no, period) DO UPDATE SET objectives = EXCLUDED.objectives, competencies = EXCLUDED.competencies, rating = EXCLUDED.rating, strengths = EXCLUDED.strengths,
                     improvements = EXCLUDED.improvements, potential = EXCLUDED.potential, appraiser = EXCLUDED.appraiser, interview_on = EXCLUDED.interview_on, status = 'SUBMITTED'`,
      [e.employee_no, x.period, x.objectives, x.competencies, rating, x.strengths?.trim() || null, x.improvements?.trim() || null, x.potential ?? null, appraiser, x.interviewOn]);
    await audit(c, { actor: u.username, action: "portal.interview", entity: "employee", entityId: e.employee_no, data: { period: x.period, rating } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: e.ministry_id, key: "hr.appraisal_submitted", params: { employee: e.employee_no, period: x.period } });
    const owner = await userOf(c, e.employee_no);
    if (owner) await notify(c, { userId: owner, key: "portal.appraisal_recorded", params: { period: x.period } });
    return { rating };
  });
}
export async function teamEvaluations(u: AuthUser) {
  const c = db(), m = await manager(c, u);
  return (await c.query(
    `SELECT a.id, a.employee_no, a.period, a.objectives::float8 AS objectives, a.competencies::float8 AS competencies, a.rating::float8 AS rating, a.potential, a.status, a.employee_comment,
            a.interview_on::text AS interview_on, e.full_name_ar, e.full_name_en
       FROM hr_appraisals a JOIN payroll_employees e ON e.employee_no = a.employee_no WHERE e.line_manager = $1 AND e.active ORDER BY a.period DESC, a.employee_no`, [m.employee_no])).rows;
}
/** Development possibilities of the team: next step on the path and the conditions met. */
export async function teamDevelopment(u: AuthUser) {
  const c = db(), m = await manager(c, u);
  const out: any[] = [];
  for (const r of await teamOf(c, m.employee_no)) out.push({ employee_no: r.employee_no, full_name_ar: r.full_name_ar, full_name_en: r.full_name_en, job_code: r.job_code, paths: await nextStep(c, r.employee_no) });
  const vacant = (await c.query(`SELECT p.id, p.title_en, p.title_ar, p.title_fr, p.grade, p.job_code FROM hr_positions p
                                  WHERE p.ministry_id = $1 AND p.active AND p.funded AND NOT EXISTS (SELECT 1 FROM payroll_employees x WHERE x.position_id = p.id AND x.active) ORDER BY p.id`, [m.ministry_id]).catch(() => ({ rows: [] }))).rows;
  return { team: out, vacant };
}
export async function publishMemo(u: AuthUser, x: { kind?: string; title: string; body: string; eventOn?: string; expiresOn?: string }) {
  const kind = x?.kind ?? "MEMO";
  if (!["MEMO", "EVENT"].includes(kind) || !text(x.title, 3) || !text(x.body, 10) || (x.eventOn && !isDate(x.eventOn)) || (x.expiresOn && !isDate(x.expiresOn))) throw badRequest("portal.invalid_news");
  return tx(async c => {
    const m = await manager(c, u);
    const r = (await c.query(`INSERT INTO hr_news (kind, title, body, team_of, event_on, expires_on, published_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [kind, x.title.trim(), x.body.trim(), m.employee_no, x.eventOn ?? null, x.expiresOn ?? null, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "portal.memo", entity: "hr_news", entityId: r.id, data: { title: x.title.trim() } });
    return { id: r.id };
  });
}
/** The attendance sheet of a team member where the office has no terminal. */
export async function teamSheet(u: AuthUser, x: { employeeNo: string; day: string; in: string; out?: string; reason: string }) {
  return tx(async c => {
    const m = await manager(c, u);
    const e = await teamMember(c, m, x?.employeeNo);
    return recordSheet(c, u.username, e, x);
  });
}

/* ================= HR ================= */

const mustHr = (u: AuthUser) => { if (u.role !== "HR_OFFICER") throw forbidden(); };
const mustRead = (u: AuthUser) => { if (!["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"].includes(u.role)) throw forbidden(); };

export async function hrRequests(u: AuthUser, status?: string) {
  mustRead(u);
  const m = scopeOf(u);
  return (await db().query(
    `SELECT ${REQ_COLS}, e.full_name_ar, e.full_name_en, e.ministry_id FROM hr_requests r JOIN payroll_employees e ON e.employee_no = r.employee_no
      WHERE ($1::text IS NULL OR e.ministry_id = $1) AND ($2::text IS NULL OR r.status = $2) ORDER BY (r.status = 'WITH_HR') DESC, r.id DESC LIMIT 200`, [m, status ?? null])).rows;
}
/**
 * HR decides and carries out a request: enrols on the course, sets up the loan repayment or the
 * advance and its recovery in payroll, applies the change to the record, or issues the document.
 */
export async function hrDecide(u: AuthUser, id: number, x: { decision: string; note?: string }) {
  mustHr(u);
  if (!["approve", "reject"].includes(x?.decision)) throw badRequest("request.invalid_decision");
  if (x.decision === "reject" && !text(x.note, 10)) throw badRequest("hr.reason_required");
  const r0 = (await db().query("SELECT r.*, e.ministry_id FROM hr_requests r JOIN payroll_employees e ON e.employee_no = r.employee_no WHERE r.id = $1", [id])).rows[0];
  if (!r0) throw notFound();
  const m = scopeOf(u);
  if (m && r0.ministry_id !== m) throw forbidden();
  if (r0.status !== "WITH_HR") throw conflict("hr.already_decided");
  // a course enrolment runs in its own transaction (seats are locked there)
  let enrolled: any = null;
  if (x.decision === "approve" && r0.kind === "TRAINING") enrolled = await enrol(u, r0.details.courseId, { employeeNo: r0.employee_no });
  return tx(async c => {
    const r = (await c.query("SELECT * FROM hr_requests WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (r.status !== "WITH_HR") throw conflict("hr.already_decided");
    let result: any = null;
    if (x.decision === "approve") {
      const period = today().slice(0, 7), next = nextPeriod(period);
      switch (r.kind) {
        case "TRAINING": result = { enrolment: enrolled?.id ?? true }; break;
        case "LOAN":
          await c.query(`INSERT INTO employee_pay_elements (employee_no, element, amount, total_limit, from_period, reference, created_by) VALUES ($1,'LOAN',$2,$3,$4,$5,$6)`,
            [r.employee_no, r.details.monthly, r.details.amount, next, `${r.ref} – ${r.details.purpose}`, u.username]);
          result = { repayment: r.details.monthly, from: next, total: r.details.amount };
          break;
        case "ADVANCE": {
          const vref = `${r.ref}-ADVANCE`, per = round2(r.details.amount / r.details.recoveryMonths);
          await c.query(`INSERT INTO payroll_variations (ref, period, employee_no, element, amount, reason, created_by, status, decided_by, decided_at, decision_reason)
                         VALUES ($1,$2,$3,'ADVANCE_PAY',$4,$5,$6,'APPROVED',$6,now(),$7)`, [vref, period, r.employee_no, r.details.amount, `Advance on premium ${r.ref}`, u.username, r.ref]);
          await c.query(`INSERT INTO employee_pay_elements (employee_no, element, amount, total_limit, from_period, reference, created_by) VALUES ($1,'ADVANCE',$2,$3,$4,$5,$6)`,
            [r.employee_no, per, r.details.amount, next, `${r.ref} – recovery of the advance`, u.username]);
          result = { paidIn: period, variation: vref, recovery: per, from: next };
          break;
        }
        case "DATA_CHANGE": result = await applyRecordChanges(c, u.username, r.employee_no, r.details.changes, `${r.ref}: ${r.details.reason}`); break;
        case "DOCUMENT": result = { issued: today() }; break;
        case "EXIT_AUTH": result = { approved: true }; break;
      }
    }
    const status = x.decision === "reject" ? "REJECTED" : "DONE";
    await c.query("UPDATE hr_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, result = $5 WHERE id = $1", [id, status, u.username, x.note?.trim() || null, result]);
    await audit(c, { actor: u.username, action: `portal.request_${x.decision}d`, entity: "hr_request", entityId: id, data: { ref: r.ref, kind: r.kind, result } });
    const owner = await userOf(c, r.employee_no);
    if (owner) await notify(c, { userId: owner, key: status === "DONE" ? "portal.request_done" : "portal.request_rejected", params: { ref: r.ref } });
    return { status, result };
  });
}

export async function hrNews(u: AuthUser) {
  mustRead(u);
  const m = scopeOf(u);
  return (await db().query(`SELECT id, kind, title, body, ministry_id, team_of, event_on::text AS event_on, expires_on::text AS expires_on, published_by, published_at FROM hr_news
                             WHERE team_of IS NULL AND ($1::text IS NULL OR ministry_id = $1 OR ministry_id IS NULL) ORDER BY published_at DESC LIMIT 100`, [m])).rows;
}
/** HR broadcasts news, memos and events: MoF HR to everyone or a ministry, a ministry's HR to its staff. */
export async function publishNews(u: AuthUser, x: { kind: string; title: string; body: string; ministryId?: string; eventOn?: string; expiresOn?: string }) {
  mustHr(u);
  if (!["NEWS", "MEMO", "EVENT"].includes(x?.kind) || !text(x.title, 3) || !text(x.body, 10) || (x.eventOn && !isDate(x.eventOn)) || (x.expiresOn && !isDate(x.expiresOn))) throw badRequest("portal.invalid_news");
  const ministry = scopeOf(u) ?? (x.ministryId || null);
  return tx(async c => {
    if (ministry && !(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [ministry])).rows[0]) throw badRequest("hr.unknown_ministry");
    const r = (await c.query(`INSERT INTO hr_news (kind, title, body, ministry_id, event_on, expires_on, published_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [x.kind, x.title.trim(), x.body.trim(), ministry, x.eventOn ?? null, x.expiresOn ?? null, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "portal.news", entity: "hr_news", entityId: r.id, data: { kind: x.kind, ministry, title: x.title.trim() } });
    return { id: r.id };
  });
}
export async function withdrawNews(u: AuthUser, id: number) {
  mustHr(u);
  return tx(async c => {
    const n = (await c.query("SELECT * FROM hr_news WHERE id = $1 AND team_of IS NULL", [id])).rows[0];
    if (!n) throw notFound();
    const m = scopeOf(u);
    if (m && n.ministry_id !== m) throw forbidden();
    await c.query("UPDATE hr_news SET expires_on = $2 WHERE id = $1", [id, new Date(Date.now() - 864e5).toISOString().slice(0, 10)]);
    await audit(c, { actor: u.username, action: "portal.news_withdrawn", entity: "hr_news", entityId: id });
    return { ok: true };
  });
}

/** Portal accounts: who has one, and opening them (one official, or every official of a ministry). */
export async function accounts(u: AuthUser, ministryId?: string) {
  mustRead(u);
  const m = scopeOf(u) ?? ministryId ?? null;
  const rows = (await db().query(
    `SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.ministry_id, u.username, u.active, u.must_change_password, u.created_at
       FROM payroll_employees e LEFT JOIN users u ON u.employee_no = e.employee_no WHERE e.active AND ($1::text IS NULL OR e.ministry_id = $1) ORDER BY e.employee_no`, [m])).rows;
  return { total: rows.length, withAccount: rows.filter((r: any) => r.username).length, rows };
}
const tempPassword = () => "Zc" + crypto.randomBytes(6).toString("base64url") + "7";
/**
 * Opens portal accounts. Each gets a one-time password the official must change at first sign-in;
 * it is shown once, to be handed over in a sealed letter.
 */
export async function openAccounts(u: AuthUser, x: { employeeNo?: string; ministryId?: string }) {
  mustHr(u);
  return tx(async c => {
    const m = scopeOf(u);
    const ministry = m ?? x?.ministryId ?? null;
    if (!x?.employeeNo && !ministry) throw badRequest("portal.scope_required");
    if (x.employeeNo) {
      const one = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1 AND active", [x.employeeNo])).rows[0];
      if (!one) throw badRequest("hr.unknown_employee");
      if (m && one.ministry_id !== m) throw forbidden();
    }
    const staff = (await c.query(`SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.ministry_id FROM payroll_employees e
                                   WHERE e.active AND NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_no = e.employee_no)
                                     AND ($1::text IS NULL OR e.employee_no = $1) AND ($2::text IS NULL OR e.ministry_id = $2) ORDER BY e.employee_no LIMIT 2000`, [x.employeeNo ?? null, ministry])).rows;
    if (x.employeeNo && !staff.length) throw conflict("portal.account_exists");
    const opened: any[] = [];
    for (const e of staff) {
      const username = `emp.${e.employee_no.replace(/[^0-9]/g, "")}`;
      if ((await c.query("SELECT 1 FROM users WHERE username = $1", [username])).rows[0]) continue;
      const pw = tempPassword();
      await c.query(`INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash, must_change_password, employee_no) VALUES ($1,'EMPLOYEE',$2,$3,$4,$5,TRUE,$6)`,
        [username, e.ministry_id, e.full_name_en || e.full_name_ar, e.full_name_ar, hashPassword(pw), e.employee_no]);
      opened.push({ employee_no: e.employee_no, full_name_ar: e.full_name_ar, full_name_en: e.full_name_en, username, temporaryPassword: pw });
    }
    await audit(c, { actor: u.username, action: "portal.accounts_opened", entity: "org", entityId: ministry ?? x.employeeNo!, data: { opened: opened.map(o => o.username) } });
    return { opened };
  });
}
