/**
 * GRP 8 – HR, stage 3: separations and staff movements as HR cases (FP 8.19, 8.24, 8.22.20).
 *
 * A case is prepared by HR (the ministry's or MoF's), reviewed by MoF HR (not the preparer),
 * then approved and signed by the ministry. Each step has a deadline from the dated
 * HR_CASE_DEADLINES rule; overdue steps are raised. On approval the case takes effect:
 *  - separations (retirement, resignation, death, disability, end of contract, dismissal): pay
 *    stops at the date of leaving (the last month pro-rated), the post is freed, and the rights
 *    (separation premium, indemnity for paid leave not taken, from the dated SEPARATION rule)
 *    are paid with the last pay as approved variations;
 *  - cancellation of a termination: the employee is reinstated and unpaid rights withdrawn;
 *  - correction of an error in an approved act: the record (or the act's date) is corrected,
 *    each change kept with its reason;
 *  - movements: lay-off and its end, availability (leave of absence) with extensions and its
 *    end, secondment to a parastatal and reintegration, assignment to another post. Lay-off,
 *    availability and secondment change the employee's status to one that is not paid.
 * Certificates, orders and decrees are generated from the case (hr.docs.ts).
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { DATA_GROUP, applyRecordChanges, checkChanges } from "./hr.org.js";
import { leaveBalance } from "./hr.service.js";

export const SEPARATIONS = ["RETIREMENT", "RESIGNATION", "DEATH", "DISABILITY", "END_OF_CONTRACT", "DISMISSAL"] as const;
export const MOVEMENTS = ["LAYOFF", "LAYOFF_END", "AVAILABILITY", "AVAILABILITY_EXTENSION", "AVAILABILITY_END", "SECONDMENT", "SECONDMENT_END", "ASSIGNMENT"] as const;
export const KINDS = [...SEPARATIONS, "CANCEL_TERMINATION", "CORRECTION", ...MOVEMENTS, "INTEGRATION"] as const;
type Kind = typeof KINDS[number];

/** What each kind needs and does. */
const SPEC: Record<Kind, { end?: "required" | "optional"; link?: Kind[]; status?: string; needsActive?: boolean; needsStatus?: string }> = {
  RETIREMENT: { needsActive: true }, RESIGNATION: { needsActive: true }, DEATH: { needsActive: true }, DISABILITY: { needsActive: true },
  END_OF_CONTRACT: { needsActive: true }, DISMISSAL: { needsActive: true },
  CANCEL_TERMINATION: { link: [...SEPARATIONS] },
  CORRECTION: {},
  LAYOFF: { end: "optional", status: "LAID_OFF", needsActive: true, needsStatus: "ACTIVE" },
  LAYOFF_END: { link: ["LAYOFF"], status: "ACTIVE", needsStatus: "LAID_OFF" },
  AVAILABILITY: { end: "required", status: "AVAILABILITY", needsActive: true, needsStatus: "ACTIVE" },
  AVAILABILITY_EXTENSION: { end: "required", link: ["AVAILABILITY", "AVAILABILITY_EXTENSION"], needsStatus: "AVAILABILITY" },
  AVAILABILITY_END: { link: ["AVAILABILITY", "AVAILABILITY_EXTENSION"], status: "ACTIVE", needsStatus: "AVAILABILITY" },
  SECONDMENT: { end: "required", status: "SECONDED", needsActive: true, needsStatus: "ACTIVE" },
  SECONDMENT_END: { link: ["SECONDMENT"], status: "ACTIVE", needsStatus: "SECONDED" },
  ASSIGNMENT: { needsActive: true },
  INTEGRATION: { needsActive: true },   // non-tenured staff integrated as tenured, at their request (FP 8.22.14–16)
};

const READERS = ["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"];
const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const text = (s: any, min = 2) => typeof s === "string" && s.trim().length >= min;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;
const scopeOf = (u: AuthUser) => ["HR_OFFICER", "MINISTRY_APPROVER"].includes(u.role) && u.orgId !== "MOF" ? u.orgId : null;
const mofHr = (u: AuthUser) => u.role === "HR_OFFICER" && u.orgId === "MOF";

async function deadlines(c: Db) {
  const r = await getRule("HR_CASE_DEADLINES", [], today(), c);
  return { review: Number(r?.reviewDays ?? 5), approve: Number(r?.approveDays ?? 5) };
}

/* ---------------- rights on separation (FP 8.19.3) ---------------- */

export interface Rights { yearsOfService: number; monthlyBasic: number; premiumMonths: number; premium: number; leaveDays: number; leaveIndemnity: number; total: number; basis: string }
export async function computeRights(c: Db, e: any, kind: string, effectiveDate: string): Promise<Rights> {
  const rule = (await getRule("SEPARATION", [], effectiveDate, c)) ?? {};
  const perYear = Number(rule.premiumMonthsPerYear?.[kind] ?? 0);
  const maxMonths = Number(rule.maxPremiumMonths ?? 12);
  const hire = e.hire_date instanceof Date ? e.hire_date.toISOString().slice(0, 10) : e.hire_date ? String(e.hire_date).slice(0, 10) : effectiveDate;
  const years = Math.max(0, (Date.parse(effectiveDate) - Date.parse(hire)) / (365.25 * 864e5));
  const basic = Number(e.monthly_gross);
  const premiumMonths = round2(Math.min(maxMonths, years * perYear));
  const premium = round2(basic * premiumMonths);
  const annual = (await leaveBalance(c, e.employee_no, Number(effectiveDate.slice(0, 4)))).find((b: any) => b.kind === "ANNUAL");
  const leaveDays = rule.leaveIndemnity === false ? 0 : Math.max(0, annual?.remaining ?? 0);
  const leaveIndemnity = round2(basic / 30 * leaveDays);
  return { yearsOfService: round2(years), monthlyBasic: basic, premiumMonths, premium, leaveDays, leaveIndemnity, total: round2(premium + leaveIndemnity),
           basis: `SEPARATION rule: ${perYear} month(s) per year of service for ${kind}, at most ${maxMonths}; leave indemnity basic/30 × days not taken` };
}

/* ---------------- cases ---------------- */

export interface CaseInput { kind: string; employeeNo: string; effectiveDate: string; endDate?: string; linkedCaseId?: number; details?: Record<string, any> }

export async function createCase(u: AuthUser, x: CaseInput) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  const kind = x?.kind as Kind;
  if (!(KINDS as readonly string[]).includes(kind)) throw badRequest("hr.invalid_case_kind");
  const spec = SPEC[kind];
  if (!isDate(x.effectiveDate)) throw badRequest("hr.invalid_date");
  if (spec.end === "required" && !isDate(x.endDate)) throw badRequest("hr.end_date_required");
  if (x.endDate && (!isDate(x.endDate) || x.endDate < x.effectiveDate)) throw badRequest("hr.invalid_date");
  const d = { ...(x.details ?? {}) };
  if (!text(d.reason, 10)) throw badRequest("hr.reason_required");
  if (["SECONDMENT"].includes(kind) && !text(d.hostBody, 3)) throw badRequest("hr.host_body_required");
  if (kind === "ASSIGNMENT" && !d.positionId) throw badRequest("hr.position_required");
  if (kind === "INTEGRATION" && !isDate(d.requestedOn)) throw badRequest("hr.request_date_required");
  if (kind === "CORRECTION" && !d.changes && !d.effectiveDate) throw badRequest("hr.no_change");
  if (kind === "CORRECTION" && d.changes) {
    checkChanges(d.changes, d.reason);
    // sovereign (G3) data is changed only on central administration's approval (RFP 3.10.2)
    if (Object.keys(d.changes).some(k => DATA_GROUP[k] === "G3")) throw badRequest("hr.g3_needs_central");
  }
  if (kind === "CORRECTION" && d.effectiveDate && (!isDate(d.effectiveDate) || !x.linkedCaseId)) throw badRequest("hr.invalid_date");
  return tx(async c => {
    const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = $1", [x.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    const m = scopeOf(u);
    if (m && e.ministry_id !== m) throw forbidden();
    if (spec.needsActive && !e.active) throw conflict("hr.employee_not_active");
    if (spec.needsStatus && (e.status_code ?? "ACTIVE") !== spec.needsStatus) throw conflict("hr.wrong_status", { status: e.status_code ?? "ACTIVE" });
    if (kind === "INTEGRATION" && !["NON_TENURED", "CONTRACT"].includes(e.employment_type)) throw conflict("hr.already_tenured");
    let linked: any = null;
    if (spec.link || x.linkedCaseId) {
      linked = (await c.query("SELECT *, effective_date::text AS ed, end_date::text AS end FROM hr_cases WHERE id = $1", [x.linkedCaseId])).rows[0];
      if (!linked || linked.employee_no !== e.employee_no || linked.status !== "APPROVED") throw badRequest("hr.invalid_linked_case");
      if (spec.link && !spec.link.includes(linked.kind)) throw badRequest("hr.invalid_linked_case");
      if (kind === "AVAILABILITY_EXTENSION" && !(x.endDate! > (linked.end ?? linked.ed))) throw badRequest("hr.extension_must_extend");
      if (kind === "CANCEL_TERMINATION" && e.active) throw conflict("hr.employee_active");
    }
    if (["ASSIGNMENT", "AVAILABILITY_END", "SECONDMENT_END"].includes(kind) && d.positionId) {
      const pos = (await c.query("SELECT * FROM hr_positions WHERE id = $1 AND active", [d.positionId])).rows[0];
      if (!pos) throw badRequest("hr.unknown_position");
      if (pos.ministry_id !== e.ministry_id) throw badRequest("hr.position_other_ministry");
      if (pos.funded === false) throw conflict("hr.position_unfunded");
      if ((await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active AND employee_no <> $2", [d.positionId, e.employee_no])).rows[0]) throw conflict("hr.position_filled", { position: d.positionId });
    }
    if ((await c.query("SELECT 1 FROM hr_cases WHERE employee_no = $1 AND status IN ('SUBMITTED','REVIEWED') AND kind = $2", [e.employee_no, kind])).rows[0]) throw conflict("hr.case_pending");
    const rights = (SEPARATIONS as readonly string[]).includes(kind) ? await computeRights(c, e, kind, x.effectiveDate) : null;
    const n = (await c.query("SELECT nextval('hr_case_seq') AS n")).rows[0].n;
    const ref = `HRC-${x.effectiveDate.slice(0, 4)}-${String(n).padStart(5, "0")}`;
    const dl = await deadlines(c);
    const due = addDays(today(), dl.review);
    const r = (await c.query(
      `INSERT INTO hr_cases (ref, kind, employee_no, ministry_id, effective_date, end_date, details, rights, linked_case_id, due_date, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [ref, kind, e.employee_no, e.ministry_id, x.effectiveDate, x.endDate ?? null, JSON.stringify(d), rights ? JSON.stringify(rights) : null, linked?.id ?? null, due, u.username])).rows[0];
    await c.query("INSERT INTO hr_case_steps (case_id, step, actor, note, due_date) VALUES ($1,'SUBMIT',$2,$3,$4)", [r.id, u.username, d.reason, due]);
    await audit(c, { actor: u.username, action: "hr.case_submit", entity: "hr_case", entityId: r.id, data: { ref, kind, employeeNo: e.employee_no, effectiveDate: x.effectiveDate, rights } });
    await notify(c, { role: "HR_OFFICER", orgId: "MOF", key: "hr.case_review", params: { ref, kind, due } });
    return { id: r.id, ref, due, rights };
  });
}

export async function listCases(u: AuthUser, q: { status?: string; employeeNo?: string } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = scopeOf(u);
  const vals: any[] = [], where: string[] = [];
  const add = (sql: string, v: any) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  if (m) add("k.ministry_id = ?", m);
  if (q.status) add("k.status = ?", q.status);
  if (q.employeeNo) add("k.employee_no = ?", q.employeeNo);
  const rows = (await db().query(
    `SELECT k.id, k.ref, k.kind, k.employee_no, k.ministry_id, k.effective_date::text AS effective_date, k.end_date::text AS end_date, k.details, k.rights, k.linked_case_id,
            l.ref AS linked_ref, k.status, k.due_date::text AS due_date, k.created_by, k.created_at, k.decided_by, k.decided_at, k.signature IS NOT NULL AS signed,
            e.full_name_ar, e.full_name_en
       FROM hr_cases k JOIN payroll_employees e ON e.employee_no = k.employee_no LEFT JOIN hr_cases l ON l.id = k.linked_case_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY k.id DESC LIMIT 300`, vals)).rows;
  const steps = (await db().query("SELECT case_id, step, actor, note, due_date::text AS due_date, done_late, at FROM hr_case_steps WHERE case_id = ANY($1::int[]) ORDER BY at, id", [rows.map((r: any) => r.id)])).rows;
  const t = today();
  return rows.map((r: any) => ({ ...r, steps: steps.filter((s: any) => s.case_id === r.id), overdue: ["SUBMITTED", "REVIEWED"].includes(r.status) && !!r.due_date && r.due_date < t }));
}

export async function getCase(u: AuthUser, id: number) {
  const r = (await listCases(u)).find((k: any) => k.id === id);
  if (!r) throw notFound();
  return r;
}

/**
 * Moves a case on: REVIEW (MoF HR, not the preparer), APPROVE (the ministry, signed; the case
 * takes effect), REJECT (by the reviewer or the approver, with a reason), RETURN (back to the
 * preparer for changes), WITHDRAW (by the preparer).
 */
export async function stepCase(u: AuthUser, id: number, x: { step: string; note?: string }) {
  const step = x?.step;
  if (!["REVIEW", "APPROVE", "REJECT", "WITHDRAW"].includes(step)) throw badRequest("hr.invalid_step");
  return tx(async c => {
    const k = (await c.query("SELECT *, effective_date::text AS ed, end_date::text AS end FROM hr_cases WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!k) throw notFound();
    const dl = await deadlines(c);
    let status: string, due: string | null = null;
    if (step === "REVIEW") {
      if (!mofHr(u)) throw forbidden();
      if (k.status !== "SUBMITTED") throw conflict("hr.wrong_step", { status: k.status });
      if (k.created_by === u.username) throw forbidden("document.segregation_of_duties");
      status = "REVIEWED"; due = addDays(today(), dl.approve);
    } else if (step === "APPROVE") {
      if (u.role !== "MINISTRY_APPROVER" || u.orgId !== k.ministry_id) throw forbidden();
      if (k.status !== "REVIEWED") throw conflict("hr.wrong_step", { status: k.status });
      status = "APPROVED";
    } else if (step === "REJECT") {
      const reviewer = mofHr(u) && k.status === "SUBMITTED", approver = u.role === "MINISTRY_APPROVER" && u.orgId === k.ministry_id && k.status === "REVIEWED";
      if (!reviewer && !approver) throw forbidden();
      if (!text(x.note, 10)) throw badRequest("hr.reason_required");
      status = "REJECTED";
    } else {
      if (k.created_by !== u.username) throw forbidden();
      if (!["SUBMITTED", "REVIEWED"].includes(k.status)) throw conflict("hr.wrong_step", { status: k.status });
      status = "WITHDRAWN";
    }
    let effect: any = null, sig: any = null;
    if (status === "APPROVED") {
      effect = await applyCase(c, u, k);
      sig = await signDecision(c, u.id, { type: "hr_case", caseId: id, ref: k.ref, kind: k.kind, employeeNo: k.employee_no, effectiveDate: k.ed, endDate: k.end, details: JSON.stringify(k.details), rights: JSON.stringify(k.rights) });
    }
    const late = !!k.due_date && today() > (k.due_date instanceof Date ? k.due_date.toISOString().slice(0, 10) : String(k.due_date));
    await c.query(`UPDATE hr_cases SET status = $2, due_date = $3, signature = COALESCE($4, signature), signed_payload = COALESCE($5, signed_payload),
                     decided_by = CASE WHEN $2 IN ('APPROVED','REJECTED') THEN $6 ELSE decided_by END, decided_at = CASE WHEN $2 IN ('APPROVED','REJECTED') THEN now() ELSE decided_at END WHERE id = $1`,
      [id, status, due, sig?.signature ?? null, sig?.payload ?? null, u.username]);
    await c.query("INSERT INTO hr_case_steps (case_id, step, actor, note, due_date, done_late) VALUES ($1,$2,$3,$4,$5,$6)", [id, step, u.username, x.note?.trim() ?? null, due, late]);
    await audit(c, { actor: u.username, action: `hr.case_${step.toLowerCase()}`, entity: "hr_case", entityId: id, data: { ref: k.ref, kind: k.kind, employeeNo: k.employee_no, note: x.note, effect, signature: sig?.fingerprint } });
    if (status === "REVIEWED") await notify(c, { role: "MINISTRY_APPROVER", orgId: k.ministry_id, key: "hr.case_approve", params: { ref: k.ref, kind: k.kind, due } });
    if (["APPROVED", "REJECTED"].includes(status)) await notify(c, { role: "HR_OFFICER", orgId: k.ministry_id, key: status === "APPROVED" ? "hr.case_approved" : "hr.case_rejected", params: { ref: k.ref, kind: k.kind } });
    return { status, due, effect };
  });
}

/** What an approved case does. */
async function applyCase(c: Db, u: AuthUser, k: any) {
  const no = k.employee_no, ed = k.ed;
  const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = $1 FOR UPDATE", [no])).rows[0];
  const spec = SPEC[k.kind as Kind];
  if (spec.needsActive && !e.active) throw conflict("hr.employee_not_active");
  if (spec.needsStatus && (e.status_code ?? "ACTIVE") !== spec.needsStatus) throw conflict("hr.wrong_status", { status: e.status_code ?? "ACTIVE" });
  const keep = (field: string, oldV: any, newV: any) => c.query("INSERT INTO hr_record_changes (employee_no, field, old_value, new_value, reason, changed_by) VALUES ($1,$2,$3,$4,$5,$6)",
    [no, field, oldV == null ? null : String(oldV), newV == null ? null : String(newV), `${k.ref} (${k.kind})`, u.username]);
  const movePosition = async (positionId: string) => {
    if ((await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active AND employee_no <> $2", [positionId, no])).rows[0]) throw conflict("hr.position_filled", { position: positionId });
    const pos = (await c.query("SELECT grade, unit_id FROM hr_positions WHERE id = $1", [positionId])).rows[0];
    await c.query("UPDATE hr_position_occupancy SET end_date = $2 WHERE employee_no = $1 AND end_date IS NULL", [no, ed]);
    await c.query("INSERT INTO hr_position_occupancy (position_id, employee_no, start_date, action_ref) VALUES ($1,$2,$3,$4)", [positionId, no, ed, k.ref]);
    await c.query("UPDATE payroll_employees SET position_id = $2, spending_unit_id = COALESCE($3, spending_unit_id), position_since = $4 WHERE employee_no = $1", [no, positionId, pos.unit_id, ed]);
    await keep("positionId", e.position_id, positionId);
  };
  if ((SEPARATIONS as readonly string[]).includes(k.kind)) {
    await c.query("UPDATE payroll_employees SET active = FALSE, exit_date = $2, exit_reason = $3, exit_kind = $4 WHERE employee_no = $1", [no, ed, k.details.reason, k.kind]);
    await c.query("UPDATE hr_position_occupancy SET end_date = $2 WHERE employee_no = $1 AND end_date IS NULL", [no, ed]);
    await keep("active", true, false);
    // the rights are paid with the last pay, as variations approved by this decision
    const period = ed.slice(0, 7), vars: string[] = [];
    for (const [el, amount] of [["SEP_PREMIUM", k.rights?.premium ?? 0], ["LEAVE_INDEMNITY", k.rights?.leaveIndemnity ?? 0]] as [string, number][]) {
      if (!(amount > 0) || !(await c.query("SELECT 1 FROM pay_elements WHERE code = $1 AND active", [el])).rows[0]) continue;
      const vref = `${k.ref}-${el}`;
      await c.query(`INSERT INTO payroll_variations (ref, period, employee_no, element, amount, reason, created_by, status, decided_by, decided_at, decision_reason)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,'APPROVED',$8,now(),$9)`, [vref, period, no, el, amount, `Rights on separation ${k.ref}`, k.created_by, u.username, k.ref]);
      vars.push(vref);
    }
    return { left: ed, rightsPaidIn: period, variations: vars };
  }
  if (k.kind === "CANCEL_TERMINATION") {
    const sep = (await c.query("SELECT ref, kind FROM hr_cases WHERE id = $1", [k.linked_case_id])).rows[0];
    let position = e.position_id;
    if (position && (await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active", [position])).rows[0]) position = null;
    await c.query("UPDATE payroll_employees SET active = TRUE, exit_date = NULL, exit_reason = NULL, exit_kind = NULL, position_id = $2, archived_at = NULL WHERE employee_no = $1", [no, position]);
    if (position) await c.query("INSERT INTO hr_position_occupancy (position_id, employee_no, start_date, action_ref) VALUES ($1,$2,$3,$4)", [position, no, ed, k.ref]);
    // rights not yet paid are withdrawn
    const withdrawn = (await c.query(
      `UPDATE payroll_variations v SET status = 'REJECTED', decision_reason = $1 WHERE v.ref LIKE $2 AND v.status = 'APPROVED'
          AND NOT EXISTS (SELECT 1 FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id AND r.status = 'APPROVED' WHERE i.variation_id = v.id) RETURNING v.ref`,
      [`Termination cancelled by ${k.ref}`, `${sep.ref}-%`])).rows.map((r: any) => r.ref);
    await keep("active", false, true);
    return { reinstated: ed, position, withdrawn };
  }
  if (k.kind === "CORRECTION") {
    const out: any = {};
    if (k.details.changes) out.record = await applyRecordChanges(c, u.username, no, k.details.changes, `Correction ${k.ref}: ${k.details.reason}`);
    if (k.details.effectiveDate && k.linked_case_id) {
      const l = (await c.query("SELECT kind, effective_date::text AS ed FROM hr_cases WHERE id = $1", [k.linked_case_id])).rows[0];
      await c.query("UPDATE hr_cases SET effective_date = $2 WHERE id = $1", [k.linked_case_id, k.details.effectiveDate]);
      if ((SEPARATIONS as readonly string[]).includes(l.kind)) await c.query("UPDATE payroll_employees SET exit_date = $2 WHERE employee_no = $1", [no, k.details.effectiveDate]);
      await keep("effectiveDate", l.ed, k.details.effectiveDate);
      out.effectiveDate = { from: l.ed, to: k.details.effectiveDate };
    }
    return out;
  }
  if (k.kind === "ASSIGNMENT") { await movePosition(k.details.positionId); return { position: k.details.positionId }; }
  if (k.kind === "INTEGRATION") {
    if (!["NON_TENURED", "CONTRACT"].includes(e.employment_type)) throw conflict("hr.already_tenured");
    await c.query("UPDATE payroll_employees SET employment_type = 'TENURED', contract_end = NULL WHERE employee_no = $1", [no]);
    await keep("employmentType", e.employment_type, "TENURED");
    return { employmentType: "TENURED", from: ed };
  }
  if (k.kind === "AVAILABILITY_EXTENSION") return { until: k.end };
  // status movements: lay-off, availability, secondment and their ends
  if (spec.status) {
    await c.query("UPDATE payroll_employees SET status_code = $2, status_since = $3 WHERE employee_no = $1", [no, spec.status, ed]);
    await keep("statusCode", e.status_code ?? "ACTIVE", spec.status);
    if (k.details.positionId) await movePosition(k.details.positionId);
    return { status: spec.status, from: ed, until: k.end ?? null };
  }
  return null;
}

/* ---------------- retirements, overdue steps, archiving ---------------- */

/** Staff reaching the retirement age within the coming months (FP 8.19.1, 8.19.2). */
export async function retirements(u: AuthUser, q: { months?: number; ministry?: string; unit?: string } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  return retirementRows(db(), { ...q, ministry: scopeOf(u) ?? q.ministry });
}
export async function retirementRows(c: Db, q: { months?: number; ministry?: string | null; unit?: string }) {
  const months = Math.min(24, Math.max(1, Number(q.months ?? 12)));
  const age = Number((await getRule("RETIREMENT", [], today(), c))?.age ?? 60);
  const until = new Date(); until.setUTCMonth(until.getUTCMonth() + months);
  const vals: any[] = [age, until.toISOString().slice(0, 10)];
  let where = "";
  if (q.ministry) { vals.push(q.ministry); where += ` AND e.ministry_id = $${vals.length}`; }
  if (q.unit) { vals.push(q.unit); where += ` AND (p.hr_unit = $${vals.length} OR e.spending_unit_id = $${vals.length})`; }
  return (await c.query(
    `SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.ministry_id, e.birth_date::text AS birth_date, e.grade, e.hire_date::text AS hire_date, p.title_en, p.title_ar, p.title_fr, p.hr_unit,
            (e.birth_date + make_interval(years => $1::int))::date::text AS retires_on,
            ((e.birth_date + make_interval(years => $1::int))::date - CURRENT_DATE) AS days_left,
            EXISTS (SELECT 1 FROM hr_cases k WHERE k.employee_no = e.employee_no AND k.kind = 'RETIREMENT' AND k.status NOT IN ('REJECTED','WITHDRAWN')) AS case_opened
       FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id
      WHERE e.active AND e.birth_date IS NOT NULL AND (e.birth_date + make_interval(years => $1::int))::date <= $2::date ${where}
      ORDER BY retires_on, e.employee_no`, vals)).rows.map((r: any) => ({ ...r, days_left: Number(r.days_left), noticeDue: Number(r.days_left) <= 183 }));
}

/** Overdue case steps and six-month retirement notices, each raised once; leavers archived after the retention period. */
export async function runCaseAlerts(c: Db = db()) {
  let raised = 0;
  for (const k of (await c.query("SELECT id, ref, kind, employee_no, ministry_id, status, due_date::text AS due FROM hr_cases WHERE status IN ('SUBMITTED','REVIEWED') AND due_date < CURRENT_DATE")).rows) {
    const fresh = (await c.query("INSERT INTO hr_alerts (kind, employee_no, due_date, ministry_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id", [`CASE_OVERDUE_${k.id}_${k.status}`, k.employee_no, k.due, k.ministry_id])).rows.length;
    if (!fresh) continue;
    await notify(c, k.status === "SUBMITTED" ? { role: "HR_OFFICER", orgId: "MOF", key: "hr.case_overdue", params: { ref: k.ref, due: k.due } }
      : { role: "MINISTRY_APPROVER", orgId: k.ministry_id, key: "hr.case_overdue", params: { ref: k.ref, due: k.due } });
    raised++;
  }
  for (const r of await retirementRows(c, { months: 6 })) {
    if (r.case_opened) continue;
    const fresh = (await c.query("INSERT INTO hr_alerts (kind, employee_no, due_date, ministry_id) VALUES ('RETIREMENT_NOTICE',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [r.employee_no, r.retires_on, r.ministry_id])).rows.length;
    if (!fresh) continue;
    await notify(c, { role: "HR_OFFICER", orgId: r.ministry_id, key: "hr.retirement_notice", params: { employee: r.employee_no, name: r.full_name_ar, date: r.retires_on } });
    raised++;
  }
  const years = Number((await getRule("RETENTION", [], today(), c))?.leaverYears ?? 3);
  const archived = (await c.query(`UPDATE payroll_employees SET archived_at = now() WHERE NOT active AND archived_at IS NULL AND exit_date < CURRENT_DATE - make_interval(years => $1::int) RETURNING employee_no`, [years])).rows.length;
  return { raised, archived };
}

/** Leavers: on line during the retention period, archived after it (FP 8.19.16). */
export async function leavers(u: AuthUser, q: { archived?: boolean } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = scopeOf(u);
  const years = Number((await getRule("RETENTION", [], today(), db()))?.leaverYears ?? 3);
  const rows = (await db().query(
    `SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.ministry_id, e.exit_date::text AS exit_date, e.exit_kind, e.exit_reason, e.archived_at,
            (e.exit_date + make_interval(years => $1::int))::date::text AS online_until
       FROM payroll_employees e WHERE NOT e.active AND e.exit_date IS NOT NULL AND (e.archived_at IS ${q.archived ? "NOT" : ""} NULL) ${m ? "AND e.ministry_id = $2" : ""}
      ORDER BY e.exit_date DESC, e.employee_no LIMIT 1000`, m ? [years, m] : [years])).rows;
  return { retentionYears: years, rows };
}
