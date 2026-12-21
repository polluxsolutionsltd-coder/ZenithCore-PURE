/**
 * GRP 2 – HR management, on top of the payroll staff list.
 *
 *  - Establishment: grades (salary ranges) and authorised positions per ministry.
 *    Ministry of Finance HR creates positions; a position is vacant or filled.
 *  - HR actions: hire into a vacant position, promotion (grade and salary within the
 *    grade's range), transfer to another vacant position, exit. HR prepares; the
 *    ministry approves (signed); only then does the employee record, and so the
 *    payroll, change. A new hire is paid once MoAD registers them (existing check).
 *  - Leave: requested by HR on the employee's behalf, approved by the ministry,
 *    counted in working days by the LEAVE rule; unpaid leave covering a whole month
 *    takes the employee off that month's payroll.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { bookRecruit } from "../biometrics/appointments.js";
import { partyOf } from "./hr.org.js";

const READERS = ["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const today = () => new Date().toISOString().slice(0, 10);
/** MoF HR sees every ministry; a ministry's HR and approver see their own. */
const ministryScope = (u: AuthUser) => (u.role === "HR_OFFICER" && u.orgId === "MOF") || ["ADMIN", "AUDITOR"].includes(u.role) ? null : u.orgId;

export type { LeaveRule } from "./hr.leave.js";
export { leaveRule, workingDays, leaveBalance, fileLeave, listLeave, onUnpaidLeave } from "./hr.leave.js";
import { leaveRule, workingDays, leaveBalance, fileLeave, decideStep } from "./hr.leave.js";

/* ---------------- Establishment ---------------- */

export async function grades(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT code, name_en, name_ar, name_fr, min_gross::float8 AS min_gross, max_gross::float8 AS max_gross FROM hr_grades ORDER BY code")).rows;
}

export async function positions(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ministryScope(u);
  return (await db().query(
    `SELECT p.id, p.ministry_id, p.unit_id, p.title_en, p.title_ar, p.title_fr, p.grade, p.active, p.funded, p.job_code, p.hr_unit, p.category,
            e.employee_no, e.full_name_ar, e.full_name_en, o.name_en AS ministry_en, o.name_ar AS ministry_ar, o.name_fr AS ministry_fr
       FROM hr_positions p JOIN orgs o ON o.id = p.ministry_id
       LEFT JOIN payroll_employees e ON e.position_id = p.id AND e.active
      WHERE p.active ${m ? "AND p.ministry_id = $1" : ""} ORDER BY p.ministry_id, (e.employee_no IS NULL) DESC, p.id`, m ? [m] : [])).rows
    .map((r: any) => { const funded = r.funded !== false && r.funded !== "f"; return { ...r, funded, vacant: !r.employee_no && funded, unfunded: !r.employee_no && !funded }; });
}

export async function createPosition(u: AuthUser, input: { ministryId: string; unitId?: string; titleEn: string; titleAr: string; titleFr: string; grade: string; jobCode?: string; hrUnit?: string; category?: string; funded?: boolean; governorate?: string }) {
  if (!(u.role === "HR_OFFICER" && u.orgId === "MOF")) throw forbidden("hr.establishment_is_mof");
  if (!input.titleEn?.trim() || !input.titleAr?.trim() || !input.titleFr?.trim()) throw badRequest("hr.titles_required");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [input.ministryId])).rows[0]) throw badRequest("hr.unknown_ministry");
    if (!(await c.query("SELECT 1 FROM hr_grades WHERE code = $1", [input.grade])).rows[0]) throw badRequest("hr.unknown_grade");
    if (input.unitId && !(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND parent_id = $2", [input.unitId, input.ministryId])).rows[0]) throw badRequest("hr.unit_not_in_ministry");
    // the approved manpower ceiling of the year, when one is set
    const ceil = (await c.query("SELECT ceiling FROM hr_manpower_ceilings WHERE ministry_id = $1 AND year = $2", [input.ministryId, new Date().getUTCFullYear()])).rows[0];
    const held = (await c.query("SELECT count(*)::int AS n FROM hr_positions WHERE ministry_id = $1 AND active", [input.ministryId])).rows[0].n;
    if (ceil && held >= Number(ceil.ceiling)) throw conflict("hr.ceiling_reached", { ceiling: Number(ceil.ceiling), held });
    const n = (await c.query("SELECT count(*)::int AS n FROM hr_positions WHERE ministry_id = $1", [input.ministryId])).rows[0].n;
    let id = "";
    for (let k = n + 1; ; k++) { id = `POS-${input.ministryId.replace(/^MIN-/, "")}-N${String(k).padStart(3, "0")}`; if (!(await c.query("SELECT 1 FROM hr_positions WHERE id = $1", [id])).rows[0]) break; }
    if (input.jobCode && !(await c.query("SELECT 1 FROM hr_jobs WHERE code = $1", [input.jobCode])).rows[0]) throw badRequest("hr.unknown_job", { job: input.jobCode });
    if (input.hrUnit && !(await c.query("SELECT 1 FROM hr_units WHERE id = $1", [input.hrUnit])).rows[0]) throw badRequest("hr.unknown_unit");
    if (input.category && !["A", "B", "C", "D", "E"].includes(input.category)) throw badRequest("hr.invalid_category");
    await c.query("INSERT INTO hr_positions (id, ministry_id, unit_id, title_en, title_ar, title_fr, grade, created_by, job_code, hr_unit, category, funded, governorate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      [id, input.ministryId, input.unitId || null, input.titleEn.trim(), input.titleAr.trim(), input.titleFr.trim(), input.grade, u.username, input.jobCode ?? null, input.hrUnit ?? null,
       input.category ?? null, input.funded === false ? false : true, input.governorate ?? null]);
    await audit(c, { actor: u.username, action: "hr.position_create", entity: "hr_position", entityId: id, data: { ministry: input.ministryId, grade: input.grade } });
    return { id };
  });
}

/* ---------------- Employees ---------------- */

export async function employees(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ministryScope(u);
  return (await db().query(
    `SELECT e.employee_no, e.national_id, e.full_name_ar, e.full_name_en, e.ministry_id, e.position_id, e.grade, e.hire_date::text AS hire_date,
            e.monthly_gross::float8 AS monthly_gross, e.active, e.exit_date::text AS exit_date, p.title_en, p.title_ar, p.title_fr,
            (SELECT status FROM moad_registry r WHERE r.national_id = e.national_id) AS moad_status
       FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id
      WHERE e.active ${m ? "AND e.ministry_id = $1" : ""} ORDER BY e.employee_no`, m ? [m] : [])).rows;
}

export async function employee(u: AuthUser, no: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  const e = (await db().query(
    `SELECT e.*, e.monthly_gross::float8 AS monthly_gross, e.monthly_net::float8 AS monthly_net, e.hire_date::text AS hire_date, e.exit_date::text AS exit_date,
            p.title_en, p.title_ar, p.title_fr, (SELECT status FROM moad_registry r WHERE r.national_id = e.national_id) AS moad_status
       FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id WHERE e.employee_no = $1`, [no])).rows[0];
  if (!e) throw notFound();
  const m = ministryScope(u);
  if (m && e.ministry_id !== m) throw forbidden();
  const actions = (await db().query("SELECT ref, kind, payload, effective_date::text AS effective_date, status, decided_at FROM hr_actions WHERE employee_no = $1 ORDER BY id DESC", [no])).rows;
  return { ...e, actions, leave: await leaveBalance(db(), no) };
}

/* ---------------- HR actions ---------------- */

type HireInput = { nationalId: string; fullNameAr: string; fullNameEn: string; positionId: string; monthlyGross: number };
type ActionInput =
  | { kind: "HIRE"; effectiveDate: string; hire: HireInput }
  | { kind: "PROMOTION"; effectiveDate: string; employeeNo: string; grade: string; monthlyGross: number }
  | { kind: "TRANSFER"; effectiveDate: string; employeeNo: string; positionId: string }
  | { kind: "EXIT"; effectiveDate: string; employeeNo: string; reason: string; exitKind?: string };
const EXIT_KINDS = ["RETIREMENT", "RESIGNATION", "DEATH", "DISABILITY", "END_OF_CONTRACT", "DISMISSAL", "OTHER"];

async function vacantPosition(c: Db, id: string) {
  const p = (await c.query("SELECT * FROM hr_positions WHERE id = $1 AND active", [id])).rows[0];
  if (!p) throw badRequest("hr.unknown_position");
  if (p.funded === false) throw conflict("hr.position_unfunded", { position: id });
  if ((await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active", [id])).rows[0]) throw conflict("hr.position_filled", { position: id });
  const pending = (await c.query("SELECT ref FROM hr_actions WHERE status = 'SUBMITTED' AND (payload->>'positionId' = $1 OR payload->'hire'->>'positionId' = $1)", [id])).rows[0];
  if (pending) throw conflict("hr.position_pending", { ref: pending.ref });
  return p;
}
async function inRange(c: Db, grade: string, gross: number) {
  const g = (await c.query("SELECT min_gross::float8 AS min, max_gross::float8 AS max FROM hr_grades WHERE code = $1", [grade])).rows[0];
  if (!g) throw badRequest("hr.unknown_grade");
  if (!(gross >= g.min && gross <= g.max) || Math.round(gross * 100) !== gross * 100) throw badRequest("hr.salary_out_of_range", { min: g.min, max: g.max });
}
async function activeEmployee(c: Db, no: string, scope: string | null) {
  const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = $1 AND active", [no])).rows[0];
  if (!e) throw badRequest("hr.unknown_employee");
  if (scope && e.ministry_id !== scope) throw forbidden();
  if ((await c.query("SELECT ref FROM hr_actions WHERE employee_no = $1 AND status = 'SUBMITTED'", [no])).rows[0]) throw conflict("hr.action_pending");
  return e;
}

export async function submitAction(u: AuthUser, input: ActionInput) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  if (!isDate(input.effectiveDate)) throw badRequest("hr.invalid_date");
  const scope = ministryScope(u);
  return tx(async c => {
    let ministry: string, employeeNo: string | null = null, payload: any;
    if (input.kind === "HIRE") {
      const h = input.hire ?? ({} as HireInput);
      if (!/^\d{11}$/.test(h.nationalId ?? "")) throw badRequest("hr.invalid_national_id");
      if (!h.fullNameAr?.trim() || !h.fullNameEn?.trim()) throw badRequest("hr.names_required");
      if ((await c.query("SELECT 1 FROM payroll_employees WHERE national_id = $1 AND active", [h.nationalId])).rows[0]) throw conflict("hr.already_employed");
      const p = await vacantPosition(c, h.positionId);
      if (scope && p.ministry_id !== scope) throw forbidden();
      await inRange(c, p.grade, Number(h.monthlyGross));
      ministry = p.ministry_id;
      payload = { hire: { ...h, fullNameAr: h.fullNameAr.trim(), fullNameEn: h.fullNameEn.trim(), monthlyGross: money(h.monthlyGross), grade: p.grade } };
    } else if (input.kind === "PROMOTION") {
      const e = await activeEmployee(c, input.employeeNo, scope);
      await inRange(c, input.grade, Number(input.monthlyGross));
      if (input.grade === e.grade && Number(input.monthlyGross) === Number(e.monthly_gross)) throw badRequest("hr.no_change");
      ministry = e.ministry_id; employeeNo = e.employee_no;
      payload = { from: { grade: e.grade, monthlyGross: Number(e.monthly_gross) }, grade: input.grade, monthlyGross: money(input.monthlyGross) };
    } else if (input.kind === "TRANSFER") {
      const e = await activeEmployee(c, input.employeeNo, scope);
      const p = await vacantPosition(c, input.positionId);
      // G4 (RFP 3.10.2): a transfer between ministries is a central decision – prepared by central HR (P2)
      if (p.ministry_id !== e.ministry_id && (await partyOf(c, u, e.ministry_id)) !== "P2") throw forbidden("hr.transfer_central");
      ministry = p.ministry_id; employeeNo = e.employee_no;   // within a ministry it approves; between ministries central administration (P1)
      payload = { from: { positionId: e.position_id, ministryId: e.ministry_id }, positionId: p.id, ministryId: p.ministry_id };
    } else if (input.kind === "EXIT") {
      const e = await activeEmployee(c, input.employeeNo, scope);
      if ((input.reason ?? "").trim().length < 10) throw badRequest("hr.reason_required");
      const exitKind = input.exitKind ?? "OTHER";
      if (!EXIT_KINDS.includes(exitKind)) throw badRequest("hr.invalid_exit_kind");
      ministry = e.ministry_id; employeeNo = e.employee_no;
      payload = { reason: input.reason.trim(), positionId: e.position_id, exitKind };
    } else throw badRequest("hr.invalid_kind");
    const seq = (await c.query("SELECT nextval('hr_action_seq') AS n")).rows[0].n;
    const ref = `HR-${new Date().getFullYear()}-${String(seq).padStart(5, "0")}`;
    const a = (await c.query("INSERT INTO hr_actions (ref, kind, employee_no, ministry_id, payload, effective_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [ref, input.kind, employeeNo, ministry, JSON.stringify(payload), input.effectiveDate, u.id])).rows[0];
    await audit(c, { actor: u.username, action: `hr.${input.kind.toLowerCase()}_submit`, entity: "hr_action", entityId: a.id, data: { ref, employeeNo, ministry, ...payload } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: ministry, key: "hr.awaiting", params: { ref } });
    return { id: a.id, ref, status: "SUBMITTED" };
  });
}

export async function decideAction(u: AuthUser, id: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (!["approve", "reject"].includes(input.decision)) throw badRequest("hr.invalid_decision");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const a = (await c.query("SELECT *, effective_date::text AS ed FROM hr_actions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!a) throw notFound();
    // G4: a transfer between ministries gets its definitive approval from central administration (P1)
    const crossMinistry = a.kind === "TRANSFER" && a.payload?.from?.ministryId && a.payload.from.ministryId !== a.payload.ministryId;
    if (crossMinistry) {
      if ((await partyOf(c, u, a.payload.from.ministryId)) !== "P1") throw forbidden("hr.central_approval_only");
      if (a.created_by === u.id) throw forbidden("hr.not_own_request");
    } else {
      if (u.role !== "MINISTRY_APPROVER") throw forbidden();
      if (a.ministry_id !== u.orgId) throw forbidden();
    }
    if (a.status !== "SUBMITTED") throw conflict("hr.already_decided");
    if (input.decision === "reject") {
      if (reason.length < 10) throw badRequest("hr.reason_required");
      await c.query("UPDATE hr_actions SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.id, reason]);
      await audit(c, { actor: u.username, action: "hr.action_reject", entity: "hr_action", entityId: id, data: { ref: a.ref, reason } });
      await notify(c, { userId: a.created_by, key: "hr.rejected", params: { ref: a.ref } });
      return { status: "REJECTED" };
    }
    const p = a.payload;
    let employeeNo = a.employee_no;
    if (a.kind === "HIRE") {
      const h = p.hire;
      const pos = (await c.query("SELECT * FROM hr_positions WHERE id = $1 FOR UPDATE", [h.positionId])).rows[0];
      if ((await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active", [h.positionId])).rows[0]) throw conflict("hr.position_filled", { position: h.positionId });
      const n = (await c.query("SELECT COALESCE(max(substring(employee_no from 5)::int), 0) + 1 AS n FROM payroll_employees WHERE employee_no ~ '^EMP-[0-9]+$'")).rows[0].n;
      employeeNo = `EMP-${String(n).padStart(5, "0")}`;
      await c.query(`INSERT INTO payroll_employees (employee_no, national_id, full_name_ar, full_name_en, ministry_id, position_id, grade, hire_date, monthly_gross, monthly_net, spending_unit_id)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10)`, [employeeNo, h.nationalId, h.fullNameAr, h.fullNameEn, pos.ministry_id, pos.id, pos.grade, a.ed, h.monthlyGross, pos.unit_id]);
      await c.query("UPDATE hr_actions SET employee_no = $2 WHERE id = $1", [id, employeeNo]);
      await c.query("UPDATE payroll_employees SET position_since = $2 WHERE employee_no = $1", [employeeNo, a.ed]);
      // from a recruitment: the type of employment and what the candidate declared
      if (h.employmentType) await c.query(`UPDATE payroll_employees SET employment_type = $2, contract_end = $3, birth_date = COALESCE($4, birth_date), gender = $5, education = $6, qualification = $7,
                                             phone = $8, email = $9 WHERE employee_no = $1`, [employeeNo, h.employmentType, h.contractEnd ?? null, h.birthDate ?? null, h.gender ?? null, h.education ?? null,
                                             h.qualification ?? null, h.phone ?? null, h.email ?? null]);
      if (h.candidateId) await c.query("UPDATE hr_candidates SET status = 'HIRED', employee_no = $2 WHERE id = $1", [h.candidateId, employeeNo]);
      await c.query("INSERT INTO hr_position_occupancy (position_id, employee_no, start_date, action_ref) VALUES ($1,$2,$3,$4)", [pos.id, employeeNo, a.ed, a.ref]);
      // the recruit's biometrics are collected at the MoAD before the first pay (FP 8.2.1)
      await bookRecruit(c, u.username, employeeNo!);
    } else if (a.kind === "PROMOTION") {
      await c.query("UPDATE payroll_employees SET grade = $2, monthly_gross = $3 WHERE employee_no = $1", [employeeNo, p.grade, p.monthlyGross]);
    } else if (a.kind === "TRANSFER") {
      if ((await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active", [p.positionId])).rows[0]) throw conflict("hr.position_filled", { position: p.positionId });
      const pos = (await c.query("SELECT grade, unit_id FROM hr_positions WHERE id = $1", [p.positionId])).rows[0];
      await c.query("UPDATE payroll_employees SET position_id = $2, ministry_id = $3, grade = $4, spending_unit_id = $5, position_since = $6 WHERE employee_no = $1", [employeeNo, p.positionId, p.ministryId, pos.grade, pos.unit_id, a.ed]);
      await c.query("UPDATE hr_position_occupancy SET end_date = $3 WHERE employee_no = $1 AND position_id = $2 AND end_date IS NULL", [employeeNo, p.from.positionId, a.ed]);
      await c.query("INSERT INTO hr_position_occupancy (position_id, employee_no, start_date, action_ref) VALUES ($1,$2,$3,$4)", [p.positionId, employeeNo, a.ed, a.ref]);
    } else if (a.kind === "EXIT") {
      await c.query("UPDATE payroll_employees SET active = FALSE, exit_date = $2, exit_reason = $3, exit_kind = $4 WHERE employee_no = $1", [employeeNo, a.ed, p.reason, p.exitKind ?? "OTHER"]);
      await c.query("UPDATE hr_position_occupancy SET end_date = $2 WHERE employee_no = $1 AND end_date IS NULL", [employeeNo, a.ed]);
    }
    const sig = await signDecision(c, u.id, { type: "hr_action", actionId: id, ref: a.ref, kind: a.kind, employeeNo, effectiveDate: a.ed, payload: JSON.stringify(p) });
    await c.query("UPDATE hr_actions SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1", [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: `hr.${a.kind.toLowerCase()}_approve`, entity: "hr_action", entityId: id, data: { ref: a.ref, employeeNo, signature: sig.fingerprint } });
    await notify(c, { userId: a.created_by, key: "hr.approved", params: { ref: a.ref } });
    return { status: "APPROVED", employeeNo };
  });
}

export async function listActions(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ministryScope(u);
  const rows = (await db().query(
    `SELECT a.id, a.ref, a.kind, a.employee_no, a.ministry_id, a.payload, a.effective_date::text AS effective_date, a.status, a.created_at, a.decided_at, a.decision_reason,
            a.decided_by, a.signature, a.signed_payload, cu.username AS created_by_name, du.username AS decided_by_name, e.full_name_ar, e.full_name_en
       FROM hr_actions a JOIN users cu ON cu.id = a.created_by LEFT JOIN users du ON du.id = a.decided_by LEFT JOIN payroll_employees e ON e.employee_no = a.employee_no
      ${m ? "WHERE a.ministry_id = $1 OR (a.payload->'from'->>'ministryId') = $1" : ""} ORDER BY a.id DESC`, m ? [m] : [])).rows;
  const out: any[] = [];
  const p1 = (await partyOf(db(), u, null)) === "P1";
  for (const r of rows) {
    let signatureValid: boolean | null = null;
    if (r.signature) {
      const sp = JSON.parse(r.signed_payload);
      signatureValid = (await verifyDecision(db(), r.decided_by, r.signed_payload, r.signature)) && sp.payload === JSON.stringify(r.payload) && sp.kind === r.kind;
    }
    const { signature, signed_payload, decided_by, ...rest } = r;
    const cross = r.kind === "TRANSFER" && r.payload?.from?.ministryId && r.payload.from.ministryId !== r.payload.ministryId;
    const may = r.status !== "SUBMITTED" ? false : cross ? p1 && r.created_by_name !== u.username : u.role === "MINISTRY_APPROVER" && u.orgId === r.ministry_id;
    out.push({ ...rest, signed: !!signature, signatureValid, centralTransfer: !!cross, actions: may ? ["approve", "reject"] : [] });
  }
  return out;
}

/* ---------------- Leave ---------------- */

export async function requestLeave(u: AuthUser, input: any) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  return tx(async c => {
    const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = $1 AND active", [input.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    const scope = ministryScope(u);
    if (scope && e.ministry_id !== scope) throw forbidden();
    return fileLeave(c, u, e, input, "HR");
  });
}

/** The ministry's decision on a step of a leave request (or HR recording a line manager's paper decision). */
export async function decideLeave(u: AuthUser, id: number, input: { decision: string; reason?: string }) {
  if (!["MINISTRY_APPROVER", "HR_OFFICER"].includes(u.role)) throw forbidden();
  return decideStep(u, id, input);
}
