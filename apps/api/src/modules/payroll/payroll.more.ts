/**
 * GRP 8 – payroll, stage 2:
 *  - reference data in one place (FP 8.4.1): position controls, job classes, status codes,
 *    pay elements and beneficiaries, payment methods, institutions, disbursement centres,
 *    treasury offices, leave codes, the payroll calendar and pay scales;
 *  - the data consistency check before a run (FP 8.17.1);
 *  - the changes made since the last run, for the Treasury to review (FP 8.11.1);
 *  - contract ends raised before the next pay run (FP 8.19.15);
 *  - variations for a group of employees, approved together (FP 8.9.1);
 *  - pay and allowances, and deductions, by pay period; disbursement centres; cost codes;
 *    month-on-month variance (FP 8.21.9, 8.21.10, 8.21.14, 8.21.15, 8.21.17);
 *  - wage-bill analysis, compensation models, simulations saved and compared, salary increase
 *    sessions with a workflow (FP 8.20.11–8.20.16).
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { consistencyCheck } from "./payroll.checks.js";
import { computePay, round2, TaxRule } from "./payroll.engine.js";
import { elementsOn, payrollRule } from "./payroll.service.js";
import { paidInPeriod } from "./payroll.setup.js";
import { runCaseAlerts } from "../hr/hr.cases.js";
import { runLeaveAlerts } from "../hr/hr.talent.js";

const VIEWERS = ["HR_OFFICER", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"];
const ANALYSTS = [...VIEWERS, "BUDGET_DIRECTOR"];
const isPeriod = (p: any) => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const isMoney = (n: any) => typeof n === "number" && Number.isFinite(n) && n >= 0 && Math.round(n * 100) === n * 100;
const text = (s: any, min = 2) => typeof s === "string" && s.trim().length >= min;
const mofHr = (u: AuthUser) => u.role === "ADMIN" || (u.role === "HR_OFFICER" && u.orgId === "MOF");
const scopeOf = (u: AuthUser) => ["HR_OFFICER", "MINISTRY_APPROVER"].includes(u.role) && u.orgId !== "MOF" ? u.orgId : null;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const must = (u: AuthUser, roles: string[]) => { if (!roles.includes(u.role)) throw forbidden(); };
const inMinistry = (u: AuthUser, ministryId: string) => { const m = scopeOf(u); if (m && m !== ministryId) throw forbidden(); };

/* ---------------- reference data (FP 8.4.1) ---------------- */

export const PAY_METHOD_CODES = [{ code: "01", method: "BANK" }, { code: "02", method: "WALLET" }, { code: "03", method: "CASH" }];

export async function reference(u: AuthUser) {
  must(u, ANALYSTS);
  const c = db(), q = async (sql: string, v: any[] = []) => (await c.query(sql, v)).rows;
  const year = new Date().getUTCFullYear();
  return {
    positionControls: await q(`SELECT o.id AS ministry_id, o.name_en, o.name_ar, o.name_fr, mc.ceiling,
                                      (SELECT COUNT(*)::int FROM hr_positions p WHERE p.ministry_id = o.id AND p.active) AS positions
                                 FROM orgs o LEFT JOIN hr_manpower_ceilings mc ON mc.ministry_id = o.id AND mc.year = $1 WHERE o.kind = 'MINISTRY' ORDER BY o.id`, [year]),
    jobs: await q("SELECT code, family, category, title_en, title_ar, title_fr, grade_min, grade_max FROM hr_jobs WHERE active ORDER BY family, code"),
    statusCodes: await q("SELECT * FROM hr_status_codes ORDER BY code"),
    elements: await q(`SELECT code, kind, name_en, name_ar, name_fr, method, taxable, pre_tax, pensionable, payee_name, payee_iban, active FROM pay_elements
                        ORDER BY CASE kind WHEN 'EARNING' THEN 1 WHEN 'DEDUCTION' THEN 2 ELSE 3 END, code`),
    payMethods: PAY_METHOD_CODES,
    channels: await q("SELECT code, kind, name_en, name_ar, name_fr, settlement_iban, active FROM payroll_channels ORDER BY kind, code"),
    institutions: await q(`SELECT o.id, o.kind, o.parent_id, o.governorate, o.name_en, o.name_ar, o.name_fr, hu.address, hu.location
                             FROM orgs o LEFT JOIN hr_units hu ON hu.org_id = o.id WHERE o.kind IN ('MINISTRY','SPENDING_UNIT') ORDER BY o.id`),
    centres: await q("SELECT * FROM payroll_disbursement_centres ORDER BY code"),
    treasuryOffices: await q("SELECT id, governorate, name_en, name_ar, name_fr FROM orgs WHERE kind IN ('REGIONAL_TREASURY','TREASURY_HQ') ORDER BY id"),
    leaveTypes: await q("SELECT * FROM hr_leave_types ORDER BY code"),
    calendar: await q(`SELECT period, cutoff_date::text AS cutoff_date, pay_date::text AS pay_date, status, runs_allowed FROM payroll_calendar WHERE period LIKE $1 ORDER BY period`, [`${year}-%`]),
    payScales: await q("SELECT code, name_en, name_ar, name_fr, min_gross::float8 AS min_gross, max_gross::float8 AS max_gross FROM hr_grades ORDER BY code"),
  };
}

export async function saveCentre(u: AuthUser, x: any) {
  if (!mofHr(u)) throw forbidden();
  if (!/^[A-Z0-9-]{3,20}$/.test(x?.code ?? "") || !text(x.nameEn) || !text(x.nameAr) || !text(x.nameFr) || !text(x.address, 5)) throw badRequest("payroll.invalid_centre");
  return tx(async c => {
    if (x.treasuryOffice && !(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND kind IN ('REGIONAL_TREASURY','TREASURY_HQ')", [x.treasuryOffice])).rows[0]) throw badRequest("payroll.unknown_treasury_office");
    if (x.governorate && !(await c.query("SELECT 1 FROM governorates WHERE code = $1", [x.governorate])).rows[0]) throw badRequest("hr.unknown_governorate");
    if (x.active === false && (await c.query("SELECT 1 FROM payroll_employees WHERE disbursement_centre = $1 AND active AND pay_method = 'CASH'", [x.code])).rows[0]) throw conflict("payroll.centre_in_use");
    await c.query(`INSERT INTO payroll_disbursement_centres (code, name_en, name_ar, name_fr, address, governorate, treasury_office, paymaster, active, created_by)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9,TRUE),$10)
                   ON CONFLICT (code) DO UPDATE SET name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr, address = EXCLUDED.address,
                     governorate = EXCLUDED.governorate, treasury_office = EXCLUDED.treasury_office, paymaster = EXCLUDED.paymaster, active = EXCLUDED.active`,
      [x.code, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.address.trim(), x.governorate ?? null, x.treasuryOffice ?? null, x.paymaster ?? null, typeof x.active === "boolean" ? x.active : null, u.username]);
    await audit(c, { actor: u.username, action: "payroll.centre_save", entity: "disbursement_centre", entityId: x.code, data: x });
    return { code: x.code };
  });
}

export async function saveLeaveType(u: AuthUser, x: any) {
  if (!mofHr(u)) throw forbidden();
  if (!/^[A-Z_]{2,20}$/.test(x?.code ?? "") || !text(x.nameEn) || !text(x.nameAr) || !text(x.nameFr)) throw badRequest("payroll.invalid_leave_type");
  return tx(async c => {
    await c.query(`INSERT INTO hr_leave_types (code, name_en, name_ar, name_fr, paid, active) VALUES ($1,$2,$3,$4,$5,COALESCE($6,TRUE))
                   ON CONFLICT (code) DO UPDATE SET name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr, paid = EXCLUDED.paid, active = EXCLUDED.active`,
      [x.code, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.paid !== false, typeof x.active === "boolean" ? x.active : null]);
    await audit(c, { actor: u.username, action: "payroll.leave_type_save", entity: "leave_type", entityId: x.code, data: x });
    return { code: x.code };
  });
}

/** Runs allowed in a month (more than one when the calendar is changed to allow it). */
export async function setRunsAllowed(u: AuthUser, period: string, x: { runsAllowed: number; reason?: string }) {
  if (!mofHr(u)) throw forbidden();
  if (!isPeriod(period) || !Number.isInteger(x?.runsAllowed) || x.runsAllowed < 1 || x.runsAllowed > 9) throw badRequest("payroll.invalid_calendar");
  if (!text(x.reason, 10)) throw badRequest("payroll.reason_required");
  return tx(async c => {
    const r = await c.query("UPDATE payroll_calendar SET runs_allowed = $2, updated_by = $3, updated_at = now() WHERE period = $1 RETURNING period", [period, x.runsAllowed, u.username]);
    if (!r.rows.length) throw notFound();
    await audit(c, { actor: u.username, action: "payroll_calendar.runs", entity: "payroll_calendar", entityId: period, data: x });
    return { ok: true };
  });
}

/* ---------------- consistency check (FP 8.17.1) ---------------- */

export async function checkConsistency(u: AuthUser, q: { ministryId?: string; period?: string; units?: string[]; employees?: string[] }) {
  must(u, VIEWERS);
  if (!isPeriod(q.period)) throw badRequest("payroll.invalid_period");
  if (!q.ministryId) throw badRequest("payroll.unknown_ministry");
  inMinistry(u, q.ministryId);
  const scope = q.units?.length ? { kind: "UNITS", list: q.units } : q.employees?.length ? { kind: "EMPLOYEES", list: q.employees } : { kind: "MINISTRY" };
  const r = await consistencyCheck(db(), q.ministryId, q.period!, scope);
  if (!r.ok) await tx(async c => notify(c, { role: "ADMIN", key: "payroll.consistency_failed", params: { ministry: q.ministryId, period: q.period, n: r.blocking } }));
  return r;
}

/* ---------------- changes since the last run (FP 8.11.1) ---------------- */

const CHANGE_ACTIONS = ["pay_element.create", "pay_element.rate", "pay_element.activate", "pay_element.deactivate", "employee_element.assign", "employee_element.end",
  "payroll_variation.create", "payroll_variation.approve", "payroll_variation.reject", "payroll_batch.create", "payroll_batch.approve", "payroll_batch.reject",
  "employee.pay_details", "payroll_calendar.set", "payroll_calendar.runs", "payroll.centre_save", "payroll.leave_type_save", "rule.set", "hr.record_change",
  "hr.hire_approve", "hr.promotion_approve", "hr.transfer_approve", "hr.exit_approve", "hr.position_create", "hr.position_change", "hr.position_abolish",
  "pay_model.save", "pay_model.apply", "pay_increase.apply"];

/**
 * Every change that affects pay since the last approved run of the ministry (or since a given
 * date): who made it and when, at reference level (elements, rates, calendar, rules) and for each
 * employee (record, elements, variations, pay details, HR actions).
 */
export async function changesSince(u: AuthUser, q: { ministryId?: string; since?: string }) {
  must(u, VIEWERS);
  if (!q.ministryId) throw badRequest("payroll.unknown_ministry");
  inMinistry(u, q.ministryId);
  const c = db();
  const last = (await c.query("SELECT id, period, run_no, approved_at FROM payroll_runs WHERE ministry_id = $1 AND status = 'APPROVED' ORDER BY approved_at DESC NULLS LAST LIMIT 1", [q.ministryId])).rows[0];
  const since = q.since && !isNaN(Date.parse(q.since)) ? new Date(q.since).toISOString() : last?.approved_at ? new Date(last.approved_at).toISOString() : "1970-01-01T00:00:00Z";
  const rows = (await c.query(
    `SELECT a.id, a.ts, a.actor, a.action, a.entity, a.entity_id, a.data,
            COALESCE(CASE WHEN a.entity = 'employee' THEN a.entity_id END, a.data->>'employeeNo', a.data->>'employee_no') AS employee_no
       FROM audit_log a WHERE a.ts > $1 AND a.action = ANY($2::text[]) ORDER BY a.ts, a.id LIMIT 5000`, [since, CHANGE_ACTIONS])).rows;
  const emp = new Map((await c.query("SELECT employee_no, ministry_id, full_name_ar FROM payroll_employees WHERE employee_no = ANY($1::text[])",
    [[...new Set(rows.map((r: any) => r.employee_no).filter(Boolean))]])).rows.map((e: any) => [e.employee_no, e]));
  const out = rows.filter((r: any) => {
    if (r.entity === "hr_position") return String(r.data?.ministry ?? r.entity_id).includes(q.ministryId!.replace(/^MIN-/, ""));
    if (!r.employee_no) return true;            // reference level: applies to every ministry
    return emp.get(r.employee_no)?.ministry_id === q.ministryId;
  }).map((r: any) => ({
    at: r.ts, actor: r.actor, action: r.action, level: r.employee_no ? "EMPLOYEE" : "REFERENCE", entity: r.entity, entity_id: r.entity_id,
    employee_no: r.employee_no ?? null, employee_name: r.employee_no ? emp.get(r.employee_no)?.full_name_ar ?? null : null,
    detail: summarise(r.data),
  }));
  return { ministryId: q.ministryId, since, lastRun: last ? { id: last.id, period: last.period, runNo: last.run_no, approvedAt: last.approved_at } : null, changes: out };
}
function summarise(d: any) {
  if (!d || typeof d !== "object") return "";
  const skip = new Set(["signature", "pages", "employeeNo", "employee_no"]);
  return Object.entries(d).filter(([k, v]) => !skip.has(k) && v !== null && v !== undefined && typeof v !== "object").map(([k, v]) => `${k}: ${v}`).join(" · ").slice(0, 300)
    || JSON.stringify(d).slice(0, 300);
}

/* ---------------- contract ends before the next pay run (FP 8.19.15) ---------------- */

/** Employees whose contract ends between today and the pay date after the next one (time to pay them off). */
export async function contractEndRows(c: Db, ministryId?: string | null) {
  const t = today();
  const cal = (await c.query("SELECT period, pay_date::text AS pay_date FROM payroll_calendar WHERE pay_date >= $1 ORDER BY period LIMIT 2", [t])).rows;
  const nextRun = cal[0] ?? null, horizon = cal[1]?.pay_date ?? (nextRun ? addDays(nextRun.pay_date, 31) : addDays(t, 45));
  const rows = (await c.query(
    `SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.ministry_id, e.contract_end::text AS contract_end, e.employment_type, e.monthly_gross::float8 AS monthly_gross, e.position_id
       FROM payroll_employees e WHERE e.active AND e.contract_end IS NOT NULL AND e.contract_end <= $1::date ${ministryId ? "AND e.ministry_id = $2" : ""}
      ORDER BY e.contract_end, e.employee_no`, ministryId ? [horizon, ministryId] : [horizon])).rows;
  return rows.map((r: any) => {
    const period = r.contract_end.slice(0, 7);
    const dim = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).getUTCDate();
    const days = Number(r.contract_end.slice(8, 10));
    return { ...r, lastPeriod: period, daysPaidInLastMonth: days, daysInLastMonth: dim, proratedBasic: round2(r.monthly_gross * days / dim),
             overdue: r.contract_end < t, nextRunPeriod: nextRun?.period ?? null, nextPayDate: nextRun?.pay_date ?? null };
  });
}
export async function contractEndAlerts(u: AuthUser) {
  must(u, VIEWERS);
  return contractEndRows(db(), scopeOf(u));
}
/** Raises each contract end once to the employee's ministry HR (and MoF HR); safe to run as often as wanted. */
export async function runHrAlerts(c: Db = db()) {
  let sent = 0;
  for (const r of await contractEndRows(c)) {
    const fresh = (await c.query("INSERT INTO hr_alerts (kind, employee_no, due_date, ministry_id) VALUES ('CONTRACT_END',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",
      [r.employee_no, r.contract_end, r.ministry_id])).rows.length;
    if (!fresh) continue;
    const params = { employee: r.employee_no, name: r.full_name_ar, date: r.contract_end, period: r.lastPeriod };
    await notify(c, { role: "HR_OFFICER", orgId: r.ministry_id, key: "payroll.contract_end", params });
    await notify(c, { role: "HR_OFFICER", orgId: "MOF", key: "payroll.contract_end", params });
    sent++;
  }
  return { sent };
}
let timer: NodeJS.Timeout | null = null;
export function startHrAlerts(log: (m: string) => void = console.warn) {
  const run = () => runHrAlerts().then(() => runCaseAlerts()).then(() => runLeaveAlerts()).catch(e => log(`hr alerts: ${e?.message ?? e}`));
  run();
  timer = setInterval(run, 6 * 3600e3);
  timer.unref();
}

/* ---------------- variations for a group (FP 8.9.1) ---------------- */

interface Criteria { units?: string[]; grades?: string[]; jobs?: string[]; categories?: string[]; employees?: string[]; employmentTypes?: string[] }
async function selectEmployees(c: Db, ministryId: string | null, k: Criteria) {
  const where = ["e.active"], vals: any[] = [];
  const add = (sql: string, v: any) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  if (ministryId) add("e.ministry_id = ?", ministryId);
  if (k.units?.length) add("e.spending_unit_id = ANY(?::text[])", k.units);
  if (k.grades?.length) add("e.grade = ANY(?::text[])", k.grades);
  if (k.jobs?.length) add("p.job_code = ANY(?::text[])", k.jobs);
  if (k.categories?.length) add("p.category = ANY(?::text[])", k.categories);
  if (k.employees?.length) add("e.employee_no = ANY(?::text[])", k.employees);
  if (k.employmentTypes?.length) add("e.employment_type = ANY(?::text[])", k.employmentTypes);
  return (await c.query(`SELECT e.employee_no, e.ministry_id, e.monthly_gross::float8 AS basic, e.grade, p.category FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id
                          WHERE ${where.join(" AND ")} ORDER BY e.employee_no`, vals)).rows;
}
const cleanCriteria = (k: any): Criteria => {
  const out: any = {};
  for (const f of ["units", "grades", "jobs", "categories", "employees", "employmentTypes"]) if (Array.isArray(k?.[f]) && k[f].length) {
    if (k[f].some((v: any) => typeof v !== "string" || v.length > 40)) throw badRequest("payroll.invalid_criteria");
    out[f] = k[f];
  }
  return out;
};

export async function createBatch(u: AuthUser, x: any) {
  if (!(u.role === "HR_OFFICER" || u.role === "ADMIN")) throw forbidden();
  if (!isPeriod(x?.period)) throw badRequest("payroll.invalid_period");
  if (!x.ministryId) throw badRequest("payroll.unknown_ministry");
  if (u.role === "HR_OFFICER" && u.orgId !== "MOF" && u.orgId !== x.ministryId) throw forbidden();
  if (!["AMOUNT", "PCT_BASIC"].includes(x.method) || !(typeof x.value === "number" && x.value > 0) || (x.method === "PCT_BASIC" && x.value > 1) || (x.method === "AMOUNT" && !isMoney(x.value))) throw badRequest("payroll.invalid_rate");
  if (!text(x.reason, 10)) throw badRequest("payroll.reason_required");
  const criteria = cleanCriteria(x.criteria);
  return tx(async c => {
    const el = (await c.query("SELECT * FROM pay_elements WHERE code = $1 AND active", [x.element])).rows[0];
    if (!el) throw badRequest("payroll.unknown_element");
    const emps = await selectEmployees(c, x.ministryId, criteria);
    if (!emps.length) throw badRequest("payroll.no_employees_selected");
    const eligible: any[] = [];
    for (const e of emps) if (!(await paidInPeriod(c, e.employee_no, x.period))) eligible.push(e);
    if (!eligible.length) throw conflict("payroll.already_approved");
    const amountOf = (e: any) => round2(x.method === "AMOUNT" ? x.value : e.basic * x.value);
    const total = round2(eligible.reduce((s, e) => s + amountOf(e), 0));
    const n = (await c.query("SELECT nextval('payroll_variation_batch_seq') AS n")).rows[0].n;
    const ref = `PVB-${x.period.replace("-", "")}-${String(n).padStart(4, "0")}`;
    const b = (await c.query(
      `INSERT INTO payroll_variation_batches (ref, period, ministry_id, element, criteria, method, value, employees, total, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [ref, x.period, x.ministryId, el.code, JSON.stringify(criteria), x.method, x.value, eligible.length, total, x.reason.trim(), u.username])).rows[0];
    for (const [k, e] of eligible.entries()) {
      const vref = `${ref}-${String(k + 1).padStart(4, "0")}`;
      await c.query("INSERT INTO payroll_variations (ref, period, employee_no, element, amount, reason, created_by, batch_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [vref, x.period, e.employee_no, el.code, amountOf(e), x.reason.trim(), u.username, b.id]);
    }
    await audit(c, { actor: u.username, action: "payroll_batch.create", entity: "payroll_batch", entityId: b.id, data: { ref, period: x.period, ministry: x.ministryId, element: el.code, criteria, method: x.method, value: x.value, employees: eligible.length, total } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: x.ministryId, key: "payroll.batch_pending", params: { ref, n: eligible.length } });
    return { id: b.id, ref, employees: eligible.length, total, skipped: emps.length - eligible.length };
  });
}

export async function listBatches(u: AuthUser) {
  must(u, VIEWERS);
  const m = scopeOf(u);
  return (await db().query(
    `SELECT b.id, b.ref, b.period, b.ministry_id, b.element, e.name_en, e.name_ar, e.name_fr, e.kind, b.criteria, b.method, b.value::float8 AS value, b.employees, b.total::float8 AS total,
            b.reason, b.status, b.created_by, b.created_at, b.decided_by, b.decided_at, b.decision_reason
       FROM payroll_variation_batches b JOIN pay_elements e ON e.code = b.element ${m ? "WHERE b.ministry_id = $1" : ""} ORDER BY b.id DESC LIMIT 200`, m ? [m] : [])).rows;
}

export async function decideBatch(u: AuthUser, id: number, x: { decision: string; reason?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!["approve", "reject"].includes(x?.decision)) throw badRequest("request.invalid_decision");
  return tx(async c => {
    const b = (await c.query("SELECT * FROM payroll_variation_batches WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!b) throw notFound();
    if (b.ministry_id !== u.orgId) throw forbidden();
    if (b.created_by === u.username) throw forbidden("document.segregation_of_duties");
    if (b.status !== "PENDING") throw conflict("payroll.variation_decided");
    if (x.decision === "reject" && !text(x.reason, 10)) throw badRequest("document.reason_required");
    const status = x.decision === "approve" ? "APPROVED" : "REJECTED";
    await c.query("UPDATE payroll_variation_batches SET status = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE id = $1", [id, status, u.username, x.reason ?? null]);
    await c.query("UPDATE payroll_variations SET status = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE batch_id = $1 AND status = 'PENDING'", [id, status, u.username, x.reason ?? null]);
    await audit(c, { actor: u.username, action: `payroll_batch.${x.decision}`, entity: "payroll_batch", entityId: id, data: { ref: b.ref, reason: x.reason } });
    return { ok: true, status };
  });
}

/* ---------------- reports by pay period (FP 8.21.9, 8.21.10, 8.21.14, 8.21.15, 8.21.17) ---------------- */

/** Pay and allowances (EARNING) or deductions (DEDUCTION) by month, for the ministries chosen, from approved runs. */
export async function byPeriod(u: AuthUser, kind: "EARNING" | "DEDUCTION", q: { from?: string; to?: string; ministries?: string[] }) {
  must(u, ANALYSTS);
  if (!isPeriod(q.from) || !isPeriod(q.to) || q.from! > q.to!) throw badRequest("payroll.invalid_period");
  const m = scopeOf(u);
  const ministries = m ? [m] : (q.ministries ?? []).filter(Boolean);
  return (await db().query(
    `SELECT r.ministry_id, o.name_en AS ministry_en, o.name_ar AS ministry_ar, o.name_fr AS ministry_fr, r.period, i.element,
            COALESCE(e.name_en, i.element) AS name_en, COALESCE(e.name_ar, i.element) AS name_ar, COALESCE(e.name_fr, i.element) AS name_fr,
            SUM(i.amount)::float8 AS amount, COUNT(DISTINCT i.employee_no)::int AS employees
       FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id AND r.status = 'APPROVED'
       JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
       JOIN orgs o ON o.id = r.ministry_id LEFT JOIN pay_elements e ON e.code = i.element
      WHERE i.kind = $1 AND r.period BETWEEN $2 AND $3 AND (cardinality($4::text[]) = 0 OR r.ministry_id = ANY($4::text[]))
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY r.ministry_id, r.period, i.element = 'BASIC' DESC, i.element = 'TAX', i.element`,
    [kind, q.from, q.to, ministries])).rows;
}

export async function centresListing(u: AuthUser) {
  must(u, ANALYSTS);
  return (await db().query(
    `SELECT d.code, d.name_en, d.name_ar, d.name_fr, d.address, d.governorate, d.treasury_office, t.name_en AS treasury_en, t.name_ar AS treasury_ar, t.name_fr AS treasury_fr,
            d.paymaster, d.active, (SELECT COUNT(*)::int FROM payroll_employees e WHERE e.disbursement_centre = d.code AND e.active AND e.pay_method = 'CASH') AS employees
       FROM payroll_disbursement_centres d LEFT JOIN orgs t ON t.id = d.treasury_office ORDER BY d.code`)).rows;
}

/** The budget lines payroll charges in a year, with their releases (sub-warrants) and the institution's name and address. */
export async function costCodes(u: AuthUser, q: { year?: number; ministries?: string[] }) {
  must(u, ANALYSTS);
  const year = Number.isInteger(q.year) ? q.year! : new Date().getUTCFullYear();
  const m = scopeOf(u);
  const ministries = m ? [m] : (q.ministries ?? []).filter(Boolean);
  const rule = await payrollRule(db(), `${year}-01-01`);
  const economics = [...new Set([rule.salaryEconomic, ...(await db().query("SELECT DISTINCT COALESCE(economic, $1) AS e FROM pay_elements WHERE kind <> 'DEDUCTION' AND active", [rule.salaryEconomic])).rows.map((r: any) => r.e)])];
  return (await db().query(
    `SELECT b.id AS cost_code, b.ministry_id, o.name_en AS ministry_en, o.name_ar AS ministry_ar, o.name_fr AS ministry_fr, hu.address, b.spending_unit_id,
            su.name_en AS unit_en, su.name_ar AS unit_ar, su.name_fr AS unit_fr, b.economic, b.allotment::float8 AS allotment, b.released::float8 AS released,
            (SELECT string_agg(w.ref || ' (Q' || w.quarter || ')', ', ' ORDER BY w.quarter) FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id
              WHERE wl.budget_line_id = b.id AND w.status = 'APPROVED') AS warrants,
            (SELECT COUNT(DISTINCT e.employee_no)::int FROM payroll_employees e WHERE e.active AND e.ministry_id = b.ministry_id AND (e.spending_unit_id = b.spending_unit_id OR e.spending_unit_id IS NULL)) AS employees
       FROM budget_lines b JOIN orgs o ON o.id = b.ministry_id LEFT JOIN orgs su ON su.id = b.spending_unit_id
       LEFT JOIN LATERAL (SELECT address FROM hr_units WHERE org_id = b.ministry_id LIMIT 1) hu ON TRUE
      WHERE b.year = $1 AND b.economic = ANY($2::text[]) AND (cardinality($3::text[]) = 0 OR b.ministry_id = ANY($3::text[]))
        AND b.ministry_id IN (SELECT DISTINCT ministry_id FROM payroll_employees WHERE active)
      ORDER BY b.ministry_id, b.id`, [year, economics, ministries])).rows;
}

/** Month on month: headcount, gross and net against the ministry's previous approved month, and each employee whose pay changed. */
export async function variance(u: AuthUser, runId: number) {
  must(u, VIEWERS);
  const c = db();
  const run = (await c.query("SELECT * FROM payroll_runs WHERE id = $1", [runId])).rows[0];
  if (!run) throw notFound();
  inMinistry(u, run.ministry_id);
  const prev = (await c.query("SELECT period FROM payroll_runs WHERE ministry_id = $1 AND status = 'APPROVED' AND period < $2 ORDER BY period DESC LIMIT 1", [run.ministry_id, run.period])).rows[0];
  const sumOf = async (period: string | null, ids: number[] | null) => {
    const where = ids ? "l.run_id = ANY($1::int[])" : "r.ministry_id = $1 AND r.period = $2 AND r.status = 'APPROVED'";
    const vals = ids ? [ids] : [run.ministry_id, period];
    return (await c.query(`SELECT l.employee_no, p.full_name_ar, SUM(l.gross)::float8 AS gross, SUM(l.net)::float8 AS net FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id
                            JOIN payroll_employees p ON p.employee_no = l.employee_no WHERE ${where} AND l.included GROUP BY 1, 2`, vals)).rows;
  };
  const cur = await sumOf(null, [runId]);
  const old = prev ? await sumOf(prev.period, null) : [];
  const om = new Map(old.map((r: any) => [r.employee_no, r])), cm = new Map(cur.map((r: any) => [r.employee_no, r]));
  const tot = (rows: any[], k: string) => round2(rows.reduce((s, r) => s + Number(r[k] ?? 0), 0));
  const lines: any[] = [];
  for (const r of cur) {
    const o: any = om.get(r.employee_no);
    if (!o) lines.push({ employee_no: r.employee_no, full_name_ar: r.full_name_ar, change: "NEW", previous_net: null, net: r.net, difference: r.net });
    else if (Math.abs(r.net - Number(o.net)) >= 0.01) lines.push({ employee_no: r.employee_no, full_name_ar: r.full_name_ar, change: "CHANGED", previous_net: Number(o.net), net: r.net, difference: round2(r.net - Number(o.net)) });
  }
  for (const o of old) if (!cm.has(o.employee_no)) lines.push({ employee_no: o.employee_no, full_name_ar: o.full_name_ar, change: "GONE", previous_net: Number(o.net), net: null, difference: -Number(o.net) });
  const pct = (a: number, b: number) => b ? round2((a - b) / b * 100) : null;
  const summary = {
    period: run.period, previousPeriod: prev?.period ?? null,
    employees: cur.length, previousEmployees: old.length, gross: tot(cur, "gross"), previousGross: tot(old, "gross"), net: tot(cur, "net"), previousNet: tot(old, "net"),
  };
  return { ...summary, grossChangePct: pct(summary.gross, summary.previousGross), netChangePct: pct(summary.net, summary.previousNet), employeesChange: summary.employees - summary.previousEmployees,
           lines: lines.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference)) };
}

/* ---------------- wage-bill analysis (FP 8.20.11) ---------------- */

const GROUPS: Record<string, string> = {
  ministry: "r.ministry_id", period: "r.period", category: "COALESCE(p.category, '—')", employment_type: "e.employment_type", grade: "COALESCE(e.grade, '—')",
  job: "COALESCE(p.job_code, '—')", gender: "COALESCE(e.gender, '—')", unit: "COALESCE(e.spending_unit_id, '—')", hr_unit: "COALESCE(p.hr_unit, '—')",
};
export async function wageBill(u: AuthUser, q: { from?: string; to?: string; groupBy?: string; ministry?: string; unit?: string; employees?: string[]; category?: string }) {
  must(u, ANALYSTS);
  if (!isPeriod(q.from) || !isPeriod(q.to) || q.from! > q.to!) throw badRequest("payroll.invalid_period");
  const g = GROUPS[q.groupBy ?? "ministry"];
  if (!g) throw badRequest("payroll.invalid_group");
  const vals: any[] = [q.from, q.to], where = ["r.status = 'APPROVED'", "l.included", "r.period BETWEEN $1 AND $2"];
  const add = (sql: string, v: any) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  const m = scopeOf(u);
  if (m) add("r.ministry_id = ?", m);
  if (q.ministry) add("r.ministry_id = ?", q.ministry);
  if (q.unit) add("e.spending_unit_id = ?", q.unit);
  if (q.category) add("p.category = ?", q.category);
  if (q.employees?.length) add("l.employee_no = ANY(?::text[])", q.employees);
  const rows = (await db().query(
    `SELECT ${g} AS k, COUNT(DISTINCT l.employee_no)::int AS employees, COUNT(*)::int AS payslips, SUM(l.basic)::float8 AS basic, SUM(l.gross)::float8 AS gross,
            SUM(l.deductions)::float8 AS deductions, SUM(l.tax)::float8 AS tax, SUM(l.net)::float8 AS net, SUM(l.employer)::float8 AS employer,
            (SUM(l.gross) + SUM(COALESCE(l.employer, 0)))::float8 AS cost
       FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id JOIN payroll_employees e ON e.employee_no = l.employee_no LEFT JOIN hr_positions p ON p.id = e.position_id
      WHERE ${where.join(" AND ")} GROUP BY 1 ORDER BY 1`, vals)).rows;
  const total = rows.reduce((s: number, r: any) => s + Number(r.cost ?? 0), 0);
  return { from: q.from, to: q.to, groupBy: q.groupBy ?? "ministry", total: round2(total), rows: rows.map((r: any) => ({ ...r, share: total ? round2(Number(r.cost) / total * 100) : null })) };
}

/* ---------------- compensation models (FP 8.20.12, 8.20.13) ---------------- */

export async function listModels(u: AuthUser) {
  must(u, ANALYSTS);
  const models = (await db().query("SELECT m.*, (SELECT COUNT(DISTINCT a.employee_no)::int FROM employee_pay_elements a WHERE a.model = m.code AND a.to_period IS NULL) AS employees FROM pay_models m ORDER BY code")).rows;
  const els = (await db().query("SELECT me.model, me.element, me.amount::float8 AS amount, me.rate::float8 AS rate, e.kind, e.method, e.name_en, e.name_ar, e.name_fr FROM pay_model_elements me JOIN pay_elements e ON e.code = me.element ORDER BY e.kind, me.element")).rows;
  return models.map((m: any) => ({ ...m, elements: els.filter((e: any) => e.model === m.code) }));
}
export async function saveModel(u: AuthUser, x: any) {
  if (!mofHr(u)) throw forbidden();
  if (!/^[A-Z][A-Z0-9_-]{1,29}$/.test(x?.code ?? "") || !text(x.nameEn) || !text(x.nameAr) || !text(x.nameFr)) throw badRequest("payroll.invalid_model");
  if (!Array.isArray(x.elements) || !x.elements.length) throw badRequest("payroll.model_elements_required");
  return tx(async c => {
    for (const e of x.elements) {
      const el = (await c.query("SELECT * FROM pay_elements WHERE code = $1 AND active", [e?.element])).rows[0];
      if (!el) throw badRequest("payroll.unknown_element");
      if (el.method === "PER_EMPLOYEE" && !(isMoney(e.amount) && e.amount > 0)) throw badRequest("payroll.amount_required");
      if (e.rate !== undefined && e.rate !== null && !(typeof e.rate === "number" && e.rate >= 0 && e.rate <= 1)) throw badRequest("payroll.invalid_rate");
    }
    await c.query(`INSERT INTO pay_models (code, name_en, name_ar, name_fr, description, created_by) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (code) DO UPDATE SET name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr, description = EXCLUDED.description`,
      [x.code, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.description ?? null, u.username]);
    await c.query("DELETE FROM pay_model_elements WHERE model = $1", [x.code]);
    for (const e of x.elements) await c.query("INSERT INTO pay_model_elements (model, element, amount, rate) VALUES ($1,$2,$3,$4)", [x.code, e.element, e.amount ?? null, e.rate ?? null]);
    await audit(c, { actor: u.username, action: "pay_model.save", entity: "pay_model", entityId: x.code, data: { elements: x.elements.map((e: any) => e.element) } });
    return { code: x.code };
  });
}
/** Assigns a model's elements to the employees selected, from a period; an element already assigned to someone is left as it is and reported. */
export async function applyModel(u: AuthUser, code: string, x: any) {
  if (!(u.role === "HR_OFFICER" || u.role === "ADMIN")) throw forbidden();
  if (!isPeriod(x?.fromPeriod)) throw badRequest("payroll.invalid_period");
  const criteria = cleanCriteria(x.criteria);
  if (!Object.keys(criteria).length) throw badRequest("payroll.no_employees_selected");
  return tx(async c => {
    const m = (await c.query("SELECT * FROM pay_models WHERE code = $1 AND active", [code])).rows[0];
    if (!m) throw notFound();
    const els = (await c.query("SELECT * FROM pay_model_elements WHERE model = $1", [code])).rows;
    const ministry = u.role === "HR_OFFICER" && u.orgId !== "MOF" ? u.orgId : null;
    const emps = await selectEmployees(c, ministry, criteria);
    if (!emps.length) throw badRequest("payroll.no_employees_selected");
    let assigned = 0; const skipped: any[] = [];
    for (const e of emps) for (const el of els) {
      const overlap = (await c.query("SELECT 1 FROM employee_pay_elements WHERE employee_no = $1 AND element = $2 AND (to_period IS NULL OR to_period >= $3)", [e.employee_no, el.element, x.fromPeriod])).rows.length;
      if (overlap) { skipped.push({ employee_no: e.employee_no, element: el.element }); continue; }
      await c.query("INSERT INTO employee_pay_elements (employee_no, element, amount, rate, from_period, reference, created_by, model) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [e.employee_no, el.element, el.amount, el.rate, x.fromPeriod, `Model ${code}`, u.username, code]);
      assigned++;
    }
    await audit(c, { actor: u.username, action: "pay_model.apply", entity: "pay_model", entityId: code, data: { fromPeriod: x.fromPeriod, criteria, employees: emps.length, assigned, skipped: skipped.length } });
    return { employees: emps.length, assigned, skipped };
  });
}

/* ---------------- simulations (FP 8.20.14, 8.20.15) ---------------- */

interface Assumptions {
  globalPct?: number;                                                             // e.g. 0.05 = all pay up 5%
  headcount?: { category?: string; ministry?: string; pct?: number; count?: number }[];   // more or fewer staff in a group
  averagePay?: { category?: string; ministry?: string; pct: number }[];            // average pay of a group up or down
  elements?: { action: "ADD" | "REMOVE" | "CHANGE"; element: string; amount?: number; rate?: number; pct?: number; category?: string; ministry?: string }[];
}
const inGroup = (e: any, g: { category?: string; ministry?: string }) => (!g.category || e.category === g.category) && (!g.ministry || e.ministry_id === g.ministry);

/** Runs the payroll engine over the staff in scope for a month, under the assumptions; nothing is written unless saved. */
export async function simulate(u: AuthUser, x: { name?: string; basePeriod?: string; scope?: { ministries?: string[] }; assumptions?: Assumptions; save?: boolean }) {
  must(u, ANALYSTS);
  if (!isPeriod(x?.basePeriod)) throw badRequest("payroll.invalid_period");
  const a: Assumptions = x.assumptions ?? {};
  const pctOk = (n: any) => n === undefined || (typeof n === "number" && n > -1 && n <= 5);
  if (!pctOk(a.globalPct) || (a.headcount ?? []).some(h => !pctOk(h.pct) || (h.count !== undefined && !Number.isInteger(h.count)))
    || (a.averagePay ?? []).some(p => !pctOk(p.pct)) || (a.elements ?? []).some(e => !["ADD", "REMOVE", "CHANGE"].includes(e.action) || !pctOk(e.pct))) throw badRequest("payroll.invalid_assumptions");
  if (x.save && !text(x.name, 3)) throw badRequest("payroll.simulation_name_required");
  const c = db();
  const m = scopeOf(u);
  const ministries = m ? [m] : (x.scope?.ministries ?? []).filter(Boolean);
  const first = `${x.basePeriod}-01`;
  const taxRule = (await getRule("INCOME_TAX", [], first, c)) as TaxRule | null;
  const defs = await elementsOn(c, first);
  for (const e of a.elements ?? []) if (e.action !== "REMOVE" && !defs.has(e.element)) throw badRequest("payroll.unknown_element");
  const emps = (await c.query(
    `SELECT e.employee_no, e.ministry_id, e.monthly_gross::float8 AS basic, COALESCE(p.category, '—') AS category FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id
      WHERE e.active AND e.paid_via_module AND (cardinality($1::text[]) = 0 OR e.ministry_id = ANY($1::text[])) ORDER BY e.employee_no`, [ministries])).rows;
  const assigned = new Map<string, any[]>();
  for (const r of (await c.query(
    `SELECT employee_no, element, amount::float8 AS amount, rate::float8 AS rate, total_limit::float8 AS total_limit FROM employee_pay_elements
      WHERE employee_no = ANY($1::text[]) AND from_period <= $2 AND (to_period IS NULL OR to_period >= $2)`, [emps.map((e: any) => e.employee_no), x.basePeriod])).rows) {
    const l = assigned.get(r.employee_no) ?? []; l.push({ element: r.element, amount: r.amount, rate: r.rate, totalLimit: r.total_limit, recovered: 0 }); assigned.set(r.employee_no, l);
  }
  type Acc = { employees: number; gross: number; net: number; tax: number; deductions: number; employer: number; cost: number };
  const blank = (): Acc => ({ employees: 0, gross: 0, net: 0, tax: 0, deductions: 0, employer: 0, cost: 0 });
  const tally = (acc: Map<string, Acc>, k: string, p: any, weight = 1) => {
    const t = acc.get(k) ?? blank();
    t.employees += weight; t.gross += p.gross * weight; t.net += p.net * weight; t.tax += p.tax * weight; t.deductions += p.deductions * weight; t.employer += p.employer * weight;
    t.cost += (p.gross + p.employer) * weight; acc.set(k, t);
  };
  const base = new Map<string, Acc>(), scen = new Map<string, Acc>();
  for (const e of emps) {
    const mine = assigned.get(e.employee_no) ?? [];
    tally(base, e.category, computePay(e.basic, defs, mine, [], taxRule));
    // scenario: pay changes, then element changes, then headcount
    let basic = e.basic * (1 + (a.globalPct ?? 0));
    for (const p of a.averagePay ?? []) if (inGroup(e, p)) basic *= 1 + p.pct;
    const sDefs = new Map(defs);
    let sMine = [...mine];
    for (const ch of a.elements ?? []) {
      if (!inGroup(e, ch)) continue;
      if (ch.action === "REMOVE") { sMine = sMine.filter(m2 => m2.element !== ch.element); const d = sDefs.get(ch.element); if (d?.appliesToAll) sDefs.set(ch.element, { ...d, amount: 0, rate: 0 }); }
      if (ch.action === "ADD") { sMine = sMine.filter(m2 => m2.element !== ch.element); sMine.push({ element: ch.element, amount: ch.amount ?? null, rate: ch.rate ?? null, totalLimit: null, recovered: 0 }); }
      if (ch.action === "CHANGE") {
        const d = sDefs.get(ch.element)!, own = sMine.find(m2 => m2.element === ch.element);
        if (own) Object.assign(own, { amount: own.amount !== null ? own.amount * (1 + (ch.pct ?? 0)) : null, rate: own.rate !== null ? own.rate * (1 + (ch.pct ?? 0)) : null });
        else sDefs.set(ch.element, { ...d, amount: d.amount !== null ? d.amount * (1 + (ch.pct ?? 0)) : null, rate: d.rate !== null ? Math.min(1, d.rate * (1 + (ch.pct ?? 0))) : null });
      }
    }
    const sp = computePay(basic, sDefs, sMine, [], taxRule);
    let weight = 1;
    for (const h of a.headcount ?? []) if (inGroup(e, h) && h.pct !== undefined) weight *= 1 + h.pct;
    tally(scen, e.category, sp, weight);
  }
  // headcount added (or removed) by number: at the group's average scenario cost
  for (const h of a.headcount ?? []) if (h.count) {
    const k = h.category ?? "—", t = scen.get(k);
    if (!t || !t.employees) continue;
    const f = h.count / t.employees;
    for (const key of Object.keys(t) as (keyof Acc)[]) t[key] = t[key] * (1 + f);
  }
  const finish = (acc: Map<string, Acc>) => {
    const rows = [...acc.entries()].sort(([a1], [b1]) => a1.localeCompare(b1)).map(([category, t]) => ({ category, employees: Math.round(t.employees), monthly: { gross: round2(t.gross), net: round2(t.net), tax: round2(t.tax), deductions: round2(t.deductions), employer: round2(t.employer), cost: round2(t.cost) }, annualCost: round2(t.cost * 12) }));
    const total = rows.reduce((s, r) => ({ employees: s.employees + r.employees, monthlyCost: round2(s.monthlyCost + r.monthly.cost), annualCost: round2(s.annualCost + r.annualCost) }), { employees: 0, monthlyCost: 0, annualCost: 0 });
    return { rows, total };
  };
  const baseline = finish(base), scenario = finish(scen);
  const result = { basePeriod: x.basePeriod, ministries, baseline, scenario,
    delta: { employees: scenario.total.employees - baseline.total.employees, monthlyCost: round2(scenario.total.monthlyCost - baseline.total.monthlyCost), annualCost: round2(scenario.total.annualCost - baseline.total.annualCost),
             pct: baseline.total.annualCost ? round2((scenario.total.annualCost - baseline.total.annualCost) / baseline.total.annualCost * 100) : null } };
  if (!x.save) return { saved: false, ...result };
  return tx(async c2 => {
    const n = (await c2.query("SELECT nextval('payroll_simulation_seq') AS n")).rows[0].n;
    const ref = `SIM-${String(n).padStart(5, "0")}`;
    const r = (await c2.query("INSERT INTO payroll_simulations (ref, name, base_period, scope, assumptions, result, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [ref, x.name!.trim(), x.basePeriod, JSON.stringify({ ministries }), JSON.stringify(a), JSON.stringify(result), u.username])).rows[0];
    await audit(c2, { actor: u.username, action: "payroll.simulation_save", entity: "payroll_simulation", entityId: r.id, data: { ref, name: x.name, delta: result.delta } });
    return { saved: true, id: r.id, ref, ...result };
  });
}
export async function listSimulations(u: AuthUser) {
  must(u, ANALYSTS);
  return (await db().query("SELECT id, ref, name, base_period, scope, assumptions, result->'delta' AS delta, result->'scenario'->'total' AS total, created_by, created_at FROM payroll_simulations ORDER BY id DESC LIMIT 200")).rows;
}
/** Side by side: the baseline and each saved simulation's totals and its cost by category. */
export async function compareSimulations(u: AuthUser, ids: number[]) {
  must(u, ANALYSTS);
  if (!ids.length || ids.length > 6 || ids.some(i => !Number.isInteger(i))) throw badRequest("payroll.invalid_comparison");
  const sims = (await db().query("SELECT id, ref, name, base_period, assumptions, result FROM payroll_simulations WHERE id = ANY($1::int[]) ORDER BY id", [ids])).rows;
  if (sims.length !== ids.length) throw notFound();
  const cats = [...new Set(sims.flatMap((s: any) => [...s.result.baseline.rows, ...s.result.scenario.rows].map((r: any) => r.category)))].sort();
  return {
    simulations: sims.map((s: any) => ({ id: s.id, ref: s.ref, name: s.name, basePeriod: s.base_period, assumptions: s.assumptions, baseline: s.result.baseline.total, scenario: s.result.scenario.total, delta: s.result.delta })),
    byCategory: cats.map(k => ({ category: k, ...Object.fromEntries(sims.map((s: any) => [s.ref, s.result.scenario.rows.find((r: any) => r.category === k)?.annualCost ?? 0])),
      baseline: sims[0].result.baseline.rows.find((r: any) => r.category === k)?.annualCost ?? 0 })),
  };
}

/* ---------------- salary increase sessions (FP 8.20.16) ---------------- */

interface IncreaseRule { pct: number; categories?: string[]; grades?: string[]; ministries?: string[]; raiseScales?: boolean }
const STEP_DAYS = 5;
async function increaseScope(c: Db, r: IncreaseRule) {
  return selectEmployees(c, null, { categories: r.categories, grades: r.grades }).then(rows => rows.filter((e: any) => !r.ministries?.length || r.ministries.includes(e.ministry_id)));
}
export async function listIncreases(u: AuthUser) {
  must(u, ANALYSTS);
  const s = (await db().query("SELECT *, monthly_cost::float8 AS monthly_cost FROM pay_increase_sessions ORDER BY id DESC LIMIT 100")).rows;
  const steps = (await db().query("SELECT session_id, step, actor, note, due_date::text AS due_date, signature, at FROM pay_increase_steps WHERE session_id = ANY($1::int[]) ORDER BY at", [s.map((x: any) => x.id)])).rows;
  const t = today();
  return s.map((x: any) => {
    const mine = steps.filter((st: any) => st.session_id === x.id);
    const due = mine.length ? mine[mine.length - 1].due_date : null;
    return { ...x, steps: mine, nextDue: ["APPLIED", "REJECTED"].includes(x.status) ? null : due, overdue: !!due && due < t && !["APPLIED", "REJECTED"].includes(x.status) };
  });
}
export async function createIncrease(u: AuthUser, x: any) {
  if (!mofHr(u)) throw forbidden();
  const r: IncreaseRule = x?.rule ?? {};
  if (!text(x.title, 5) || !isPeriod(x.effectivePeriod) || !(typeof r.pct === "number" && r.pct > 0 && r.pct <= 1)) throw badRequest("payroll.invalid_increase");
  for (const f of ["categories", "grades", "ministries"] as const) if (r[f] !== undefined && (!Array.isArray(r[f]) || r[f]!.some(v => typeof v !== "string"))) throw badRequest("payroll.invalid_increase");
  return tx(async c => {
    if (x.simulationId && !(await c.query("SELECT 1 FROM payroll_simulations WHERE id = $1", [x.simulationId])).rows[0]) throw badRequest("payroll.unknown_simulation");
    const emps = await increaseScope(c, r);
    const cost = round2(emps.reduce((s: number, e: any) => s + e.basic * r.pct, 0));
    const n = (await c.query("SELECT nextval('pay_increase_seq') AS n")).rows[0].n;
    const ref = `PIS-${x.effectivePeriod.slice(0, 4)}-${String(n).padStart(3, "0")}`;
    const s = (await c.query(`INSERT INTO pay_increase_sessions (ref, title, effective_period, simulation_id, rule, employees, monthly_cost, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [ref, x.title.trim(), x.effectivePeriod, x.simulationId ?? null, JSON.stringify({ ...r, raiseScales: !!r.raiseScales }), emps.length, cost, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "pay_increase.create", entity: "pay_increase", entityId: s.id, data: { ref, rule: r, employees: emps.length, monthlyCost: cost } });
    return { id: s.id, ref, employees: emps.length, monthlyCost: cost };
  });
}
/**
 * The session's workflow, each step with its deadline: MoF HR submits; the Budget Directorate
 * costs it against the budget; Treasury HQ approves (signed); MoF HR applies it from the
 * effective month: salaries (and the pay scales, if asked) rise, each change kept on the record.
 */
export async function stepIncrease(u: AuthUser, id: number, x: { step: string; note?: string }) {
  const step = x?.step;
  if (!["SUBMIT", "COST", "APPROVE", "APPLY", "REJECT"].includes(step)) throw badRequest("payroll.invalid_step");
  return tx(async c => {
    const s = (await c.query("SELECT * FROM pay_increase_sessions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!s) throw notFound();
    const need: Record<string, [string, (u: AuthUser) => boolean]> = {
      SUBMIT: ["DRAFT", mofHr], COST: ["SUBMITTED", v => v.role === "BUDGET_DIRECTOR"], APPROVE: ["COSTED", v => v.role === "TREASURY_HQ"], APPLY: ["APPROVED", mofHr],
    };
    if (step === "REJECT") {
      if (!["SUBMITTED", "COSTED"].includes(s.status) || !["BUDGET_DIRECTOR", "TREASURY_HQ"].includes(u.role)) throw conflict("payroll.wrong_step", { status: s.status });
      if (!text(x.note, 10)) throw badRequest("document.reason_required");
    } else {
      const [from, who] = need[step];
      if (!who(u)) throw forbidden();
      if (s.status !== from) throw conflict("payroll.wrong_step", { status: s.status });
    }
    if (step === "COST" && !text(x.note, 10)) throw badRequest("payroll.costing_note_required");
    if (step === "APPROVE" && s.created_by === u.username) throw forbidden("document.segregation_of_duties");
    const nextStatus: Record<string, string> = { SUBMIT: "SUBMITTED", COST: "COSTED", APPROVE: "APPROVED", APPLY: "APPLIED", REJECT: "REJECTED" };
    let signature: string | null = null, applied: any = null;
    if (step === "APPROVE") signature = (await signDecision(c, u.id, { type: "pay_increase", id, ref: s.ref, rule: s.rule, effectivePeriod: s.effective_period })).fingerprint;
    if (step === "APPLY") {
      const cal = (await c.query("SELECT period FROM payroll_calendar WHERE pay_date >= CURRENT_DATE ORDER BY period LIMIT 1")).rows[0];
      if (cal && s.effective_period > cal.period) throw conflict("payroll.increase_not_due", { period: s.effective_period });
      applied = await applyIncrease(c, u, s);
    }
    // deadlines: five days for costing and approval; applying is due by the effective month's cut-off (or in two days if it has passed)
    const cutoff = step === "APPROVE" ? (await c.query("SELECT cutoff_date::text AS d FROM payroll_calendar WHERE period = $1", [s.effective_period])).rows[0]?.d as string | undefined : undefined;
    const due = ["SUBMIT", "COST"].includes(step) ? addDays(today(), STEP_DAYS) : step === "APPROVE" ? (cutoff && cutoff >= today() ? cutoff : addDays(today(), 2)) : null;
    await c.query("UPDATE pay_increase_sessions SET status = $2 WHERE id = $1", [id, nextStatus[step]]);
    await c.query("INSERT INTO pay_increase_steps (session_id, step, actor, note, due_date, signature) VALUES ($1,$2,$3,$4,$5,$6)", [id, step, u.username, x.note?.trim() ?? null, due, signature]);
    await audit(c, { actor: u.username, action: `pay_increase.${step.toLowerCase()}`, entity: "pay_increase", entityId: id, data: { ref: s.ref, note: x.note, signature, applied } });
    const nextRole: Record<string, string> = { SUBMIT: "BUDGET_DIRECTOR", COST: "TREASURY_HQ", APPROVE: "HR_OFFICER" };
    if (nextRole[step]) await notify(c, { role: nextRole[step], orgId: nextRole[step] === "HR_OFFICER" ? "MOF" : undefined, key: "payroll.increase_step", params: { ref: s.ref, step: nextStatus[step], due } });
    return { ok: true, status: nextStatus[step], due, applied };
  });
}
async function applyIncrease(c: Db, u: AuthUser, s: any) {
  const r: IncreaseRule = s.rule;
  const emps = await increaseScope(c, r);
  if (r.raiseScales) {
    const grades = r.grades?.length ? r.grades : null;
    await c.query(`UPDATE hr_grades SET min_gross = round(min_gross * (1 + $1::numeric), 2), max_gross = round(max_gross * (1 + $1::numeric), 2) WHERE $2::text[] IS NULL OR code = ANY($2::text[])`, [r.pct, grades]);
  }
  const grades = new Map((await c.query("SELECT code, max_gross::float8 AS max FROM hr_grades")).rows.map((g: any) => [g.code, g.max]));
  let capped = 0, added = 0;
  for (const e of emps) {
    let next = round2(e.basic * (1 + r.pct));
    const max = e.grade ? grades.get(e.grade) : undefined;
    if (max !== undefined && next > max) { next = Math.max(e.basic, max); capped++; }
    if (next === e.basic) continue;
    await c.query("UPDATE payroll_employees SET monthly_gross = $2 WHERE employee_no = $1", [e.employee_no, next]);
    await c.query("INSERT INTO hr_record_changes (employee_no, field, old_value, new_value, reason, changed_by) VALUES ($1,'monthlyGross',$2,$3,$4,$5)",
      [e.employee_no, String(e.basic), String(next), `Salary increase ${s.ref} from ${s.effective_period}`, u.username]);
    added += next - e.basic;
  }
  return { employees: emps.length, capped, monthlyAdded: round2(added) };
}
