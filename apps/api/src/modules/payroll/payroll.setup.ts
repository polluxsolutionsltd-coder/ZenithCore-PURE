/**
 * Payroll reference data (FP 8.4, 8.5, 8.9, 8.10, 8.20.12):
 *  - pay elements and their dated rates (a new rate applies from its date; history kept),
 *  - elements assigned to an employee (own amount or rate, from/to period, total to recover),
 *  - one-off variations for a period, approved by the employee's ministry (four eyes),
 *  - the payroll calendar (cut-off, pay date, closing a period),
 *  - banks and wallets salaries are paid through, and each employee's pay details.
 * Element and rate changes are made by Ministry of Finance HR or the administrator.
 */
import { db, tx } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { ibanValid } from "../documents/documents.service.js";

const KINDS = ["EARNING", "DEDUCTION", "EMPLOYER"];
const METHODS = ["FIXED", "PCT_BASIC", "PCT_GROSS", "PCT_PENSIONABLE", "PER_EMPLOYEE"];
const isPeriod = (p: any) => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const isMoney = (n: any) => typeof n === "number" && Number.isFinite(n) && n >= 0 && Math.round(n * 100) === n * 100;
const isRate = (n: any) => typeof n === "number" && n >= 0 && n <= 1;
const VIEWERS = ["HR_OFFICER", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"];
const RESERVED = ["BASIC", "TAX"];

/** Element and rate changes: MoF HR or the administrator. */
const configures = (u: AuthUser) => u.role === "ADMIN" || (u.role === "HR_OFFICER" && u.orgId === "MOF");
/** Day-to-day payroll input for an employee: HR of MoF or of the employee's ministry. */
async function hrFor(u: AuthUser, employeeNo: string, c = db() as any) {
  const e = (await c.query("SELECT employee_no, ministry_id, full_name_ar FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  if (!e) throw notFound("payroll.unknown_employee");
  if (!(u.role === "ADMIN" || (u.role === "HR_OFFICER" && (u.orgId === "MOF" || u.orgId === e.ministry_id)))) throw forbidden();
  return e;
}

export async function listElements(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const els = (await db().query("SELECT * FROM pay_elements ORDER BY CASE kind WHEN 'EARNING' THEN 1 WHEN 'DEDUCTION' THEN 2 ELSE 3 END, code")).rows;
  const rates = (await db().query("SELECT element, effective_from::text AS effective_from, amount::float8 AS amount, rate::float8 AS rate, cap::float8 AS cap, note, created_by FROM pay_element_rates ORDER BY element, effective_from DESC")).rows;
  const today = new Date().toISOString().slice(0, 10);
  return els.map(e => {
    const history = rates.filter(r => r.element === e.code);
    return { ...e, current: history.find(r => r.effective_from <= today) ?? null, next: history.filter(r => r.effective_from > today).pop() ?? null, history };
  });
}

export async function createElement(u: AuthUser, input: any) {
  if (!configures(u)) throw forbidden();
  const i = input ?? {};
  if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(i.code ?? "") || RESERVED.includes(i.code)) throw badRequest("payroll.invalid_element_code");
  if (!KINDS.includes(i.kind) || !METHODS.includes(i.method)) throw badRequest("payroll.invalid_element");
  if (i.kind === "EARNING" && i.method === "PCT_GROSS") throw badRequest("payroll.earning_on_gross");
  if (![i.nameEn, i.nameAr, i.nameFr].every((s: any) => typeof s === "string" && s.trim().length >= 2)) throw badRequest("payroll.names_required");
  if (i.payeeIban && !ibanValid(i.payeeIban)) throw badRequest("document.invalid_iban");
  if (i.economic && !/^\d{3,8}$/.test(i.economic)) throw badRequest("payroll.invalid_economic");
  if (i.method !== "PER_EMPLOYEE") validateRate(i.method, i.rate);
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM pay_elements WHERE code = $1", [i.code])).rows.length) throw conflict("payroll.element_exists");
    await c.query(
      `INSERT INTO pay_elements (code, kind, name_en, name_ar, name_fr, method, applies_to_all, taxable, pensionable, pre_tax, economic, payee_name, payee_iban, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [i.code, i.kind, i.nameEn.trim(), i.nameAr.trim(), i.nameFr.trim(), i.method, !!i.appliesToAll, i.kind === "EARNING" ? i.taxable !== false : false,
       i.kind === "EARNING" ? !!i.pensionable : false, i.kind === "DEDUCTION" ? !!i.preTax : false, i.kind === "DEDUCTION" ? null : i.economic ?? null,
       i.kind === "EARNING" ? null : i.payeeName ?? null, i.kind === "EARNING" ? null : i.payeeIban ?? null, u.username]);
    if (i.method !== "PER_EMPLOYEE") await c.query("INSERT INTO pay_element_rates (element, effective_from, amount, rate, cap, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [i.code, i.rate.effectiveFrom, i.rate.amount ?? null, i.rate.rate ?? null, i.rate.cap ?? null, i.rate.note ?? null, u.username]);
    await audit(c, { actor: u.username, action: "pay_element.create", entity: "pay_element", entityId: i.code, data: i });
    return { code: i.code };
  });
}

function validateRate(method: string, r: any) {
  if (!r || !isDate(r.effectiveFrom)) throw badRequest("payroll.rate_date_required");
  if (method === "FIXED" ? !isMoney(r.amount) : !isRate(r.rate)) throw badRequest("payroll.invalid_rate");
  if (r.cap !== undefined && r.cap !== null && !(isMoney(r.cap) && r.cap > 0)) throw badRequest("payroll.invalid_rate");
}

/** A new rate from a date (payroll periods from that month use it); earlier periods keep theirs. */
export async function setRate(u: AuthUser, code: string, input: any) {
  if (!configures(u)) throw forbidden();
  return tx(async c => {
    const e = (await c.query("SELECT * FROM pay_elements WHERE code = $1", [code])).rows[0];
    if (!e) throw notFound();
    if (e.method === "PER_EMPLOYEE") throw badRequest("payroll.rate_per_employee");
    validateRate(e.method, input);
    if (!input.effectiveFrom.endsWith("-01")) throw badRequest("payroll.rate_from_first_of_month");
    const used = (await c.query("SELECT 1 FROM payroll_runs WHERE status = 'APPROVED' AND period >= $1 LIMIT 1", [input.effectiveFrom.slice(0, 7)])).rows.length;
    if (used) throw conflict("payroll.rate_for_paid_period");
    await c.query(
      `INSERT INTO pay_element_rates (element, effective_from, amount, rate, cap, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (element, effective_from) DO UPDATE SET amount = EXCLUDED.amount, rate = EXCLUDED.rate, cap = EXCLUDED.cap, note = EXCLUDED.note, created_by = EXCLUDED.created_by, created_at = now()`,
      [code, input.effectiveFrom, input.amount ?? null, input.rate ?? null, input.cap ?? null, input.note ?? null, u.username]);
    await audit(c, { actor: u.username, action: "pay_element.rate", entity: "pay_element", entityId: code, data: input });
    return { ok: true };
  });
}

export async function setElementActive(u: AuthUser, code: string, input: { active: boolean }) {
  if (!configures(u)) throw forbidden();
  return tx(async c => {
    const r = await c.query("UPDATE pay_elements SET active = $2 WHERE code = $1 RETURNING code", [code, !!input?.active]);
    if (!r.rows.length) throw notFound();
    await audit(c, { actor: u.username, action: input?.active ? "pay_element.activate" : "pay_element.deactivate", entity: "pay_element", entityId: code, data: {} });
    return { ok: true };
  });
}

/* ---------------- employee elements ---------------- */

export async function employeeElements(u: AuthUser, employeeNo: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT a.id, a.element, e.kind, e.method, e.name_en, e.name_ar, e.name_fr, a.amount::float8 AS amount, a.rate::float8 AS rate, a.from_period, a.to_period,
            a.total_limit::float8 AS total_limit, a.reference, a.created_by, a.created_at, a.ended_by,
            COALESCE((SELECT SUM(i.amount) FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id AND r.status = 'APPROVED'
                       JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
                      WHERE i.employee_no = a.employee_no AND i.element = a.element AND r.period >= a.from_period), 0)::float8 AS recovered
       FROM employee_pay_elements a JOIN pay_elements e ON e.code = a.element WHERE a.employee_no = $1 ORDER BY a.from_period DESC, a.id DESC`, [employeeNo])).rows;
}

export async function assignElement(u: AuthUser, employeeNo: string, input: any) {
  const i = input ?? {};
  return tx(async c => {
    await hrFor(u, employeeNo, c);
    const e = (await c.query("SELECT * FROM pay_elements WHERE code = $1 AND active", [i.element])).rows[0];
    if (!e) throw badRequest("payroll.unknown_element");
    if (!isPeriod(i.fromPeriod) || (i.toPeriod && (!isPeriod(i.toPeriod) || i.toPeriod < i.fromPeriod))) throw badRequest("payroll.invalid_period");
    if (e.method === "PER_EMPLOYEE" && !(isMoney(i.amount) && i.amount > 0)) throw badRequest("payroll.amount_required");
    if (i.amount !== undefined && i.amount !== null && !isMoney(i.amount)) throw badRequest("payroll.invalid_rate");
    if (i.rate !== undefined && i.rate !== null && !isRate(i.rate)) throw badRequest("payroll.invalid_rate");
    if (i.totalLimit !== undefined && i.totalLimit !== null && !(isMoney(i.totalLimit) && i.totalLimit > 0)) throw badRequest("payroll.invalid_rate");
    if (i.totalLimit && e.kind !== "DEDUCTION") throw badRequest("payroll.limit_on_deduction_only");
    const overlap = (await c.query(
      `SELECT 1 FROM employee_pay_elements WHERE employee_no = $1 AND element = $2 AND (to_period IS NULL OR to_period >= $3) AND ($4::text IS NULL OR from_period <= $4)`,
      [employeeNo, e.code, i.fromPeriod, i.toPeriod ?? null])).rows.length;
    if (overlap) throw conflict("payroll.element_overlap");
    const r = (await c.query(
      `INSERT INTO employee_pay_elements (employee_no, element, amount, rate, from_period, to_period, total_limit, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [employeeNo, e.code, i.amount ?? null, i.rate ?? null, i.fromPeriod, i.toPeriod ?? null, i.totalLimit ?? null, i.reference ?? null, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "employee_element.assign", entity: "employee", entityId: employeeNo, data: { id: r.id, ...i } });
    return { id: r.id };
  });
}

/** Ends an assignment after the given period (history is kept). */
export async function endElement(u: AuthUser, employeeNo: string, id: number, input: { lastPeriod: string }) {
  return tx(async c => {
    await hrFor(u, employeeNo, c);
    const a = (await c.query("SELECT * FROM employee_pay_elements WHERE id = $1 AND employee_no = $2 FOR UPDATE", [id, employeeNo])).rows[0];
    if (!a) throw notFound();
    if (!isPeriod(input?.lastPeriod)) throw badRequest("payroll.invalid_period");
    const last = input.lastPeriod < a.from_period ? null : input.lastPeriod;
    if (last === null) {
      const paid = (await c.query("SELECT 1 FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id AND r.status = 'APPROVED' WHERE i.employee_no = $1 AND i.element = $2 AND r.period >= $3 LIMIT 1", [employeeNo, a.element, a.from_period])).rows.length;
      if (paid) throw conflict("payroll.element_already_paid");
    }
    if (last === null) await c.query("DELETE FROM employee_pay_elements WHERE id = $1", [id]); // never took effect
    else await c.query("UPDATE employee_pay_elements SET to_period = $2, ended_by = $3 WHERE id = $1", [id, last, u.username]);
    await audit(c, { actor: u.username, action: "employee_element.end", entity: "employee", entityId: employeeNo, data: { id, element: a.element, lastPeriod: last, removed: last === null } });
    return { ok: true };
  });
}

/* ---------------- variations ---------------- */

/** Whether the employee has been paid in an approved run of the period (a variation can no longer reach that month). */
export async function paidInPeriod(c: any, employeeNo: string, period: string) {
  return (await c.query(`SELECT 1 FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id
                          WHERE l.employee_no = $1 AND r.period = $2 AND r.status = 'APPROVED' AND l.included LIMIT 1`, [employeeNo, period])).rows.length > 0;
}

export async function listVariations(u: AuthUser, q: { period?: string; status?: string } = {}) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const where: string[] = [], vals: any[] = [];
  if (isPeriod(q.period)) { vals.push(q.period); where.push(`v.period = $${vals.length}`); }
  if (q.status) { vals.push(q.status); where.push(`v.status = $${vals.length}`); }
  if (u.role === "MINISTRY_APPROVER" || (u.role === "HR_OFFICER" && u.orgId !== "MOF")) { vals.push(u.orgId); where.push(`p.ministry_id = $${vals.length}`); }
  return (await db().query(
    `SELECT v.id, v.ref, v.period, v.employee_no, p.full_name_ar, p.ministry_id, v.element, e.kind, e.name_en, e.name_ar, e.name_fr, v.amount::float8 AS amount, v.reason, v.status,
            v.created_by, v.created_at, v.decided_by, v.decided_at, v.decision_reason
       FROM payroll_variations v JOIN payroll_employees p ON p.employee_no = v.employee_no JOIN pay_elements e ON e.code = v.element
      ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY v.id DESC LIMIT 500`, vals)).rows;
}

export async function createVariation(u: AuthUser, input: any) {
  const i = input ?? {};
  return tx(async c => {
    const emp = await hrFor(u, i.employeeNo, c);
    if (!isPeriod(i.period)) throw badRequest("payroll.invalid_period");
    const e = (await c.query("SELECT * FROM pay_elements WHERE code = $1 AND active", [i.element])).rows[0];
    if (!e) throw badRequest("payroll.unknown_element");
    if (!(isMoney(i.amount) && i.amount > 0)) throw badRequest("payroll.amount_required");
    if (typeof i.reason !== "string" || i.reason.trim().length < 10) throw badRequest("payroll.reason_required");
    if (await paidInPeriod(c, i.employeeNo, i.period)) throw conflict("payroll.already_approved");
    const n = (await c.query("SELECT nextval('payroll_variation_seq') AS n")).rows[0].n;
    const ref = `PV-${i.period.replace("-", "")}-${String(n).padStart(5, "0")}`;
    const r = (await c.query("INSERT INTO payroll_variations (ref, period, employee_no, element, amount, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [ref, i.period, i.employeeNo, e.code, i.amount, i.reason.trim(), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "payroll_variation.create", entity: "payroll_variation", entityId: r.id, data: { ref, ...i } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: emp.ministry_id, key: "payroll.variation_pending", params: { ref, employee: i.employeeNo } });
    return { id: r.id, ref };
  });
}

/** The employee's ministry approves or rejects; never the person who entered it. */
export async function decideVariation(u: AuthUser, id: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!["approve", "reject"].includes(input?.decision)) throw badRequest("request.invalid_decision");
  return tx(async c => {
    const v = (await c.query("SELECT v.*, p.ministry_id FROM payroll_variations v JOIN payroll_employees p ON p.employee_no = v.employee_no WHERE v.id = $1 FOR UPDATE OF v", [id])).rows[0];
    if (!v) throw notFound();
    if (v.ministry_id !== u.orgId) throw forbidden();
    if (v.created_by === u.username) throw forbidden("document.segregation_of_duties");
    if (v.status !== "PENDING") throw conflict("payroll.variation_decided");
    if (input.decision === "reject" && (!input.reason || input.reason.trim().length < 10)) throw badRequest("document.reason_required");
    if (await paidInPeriod(c, v.employee_no, v.period)) throw conflict("payroll.already_approved");
    const status = input.decision === "approve" ? "APPROVED" : "REJECTED";
    await c.query("UPDATE payroll_variations SET status = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE id = $1", [id, status, u.username, input.reason ?? null]);
    await audit(c, { actor: u.username, action: `payroll_variation.${input.decision}`, entity: "payroll_variation", entityId: id, data: { ref: v.ref, reason: input.reason } });
    return { ok: true, status };
  });
}

/* ---------------- calendar, channels, pay details ---------------- */

export async function calendar(u: AuthUser, year?: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const y = Number.isInteger(year) ? year! : new Date().getFullYear();
  return (await db().query(
    `SELECT c.period, c.cutoff_date::text AS cutoff_date, c.pay_date::text AS pay_date, c.status, c.runs_allowed, c.updated_by,
            (SELECT COUNT(*)::int FROM payroll_runs r WHERE r.period = c.period AND r.status = 'APPROVED') AS approved_runs
       FROM payroll_calendar c WHERE c.period LIKE $1 ORDER BY c.period`, [`${y}-%`])).rows;
}

export async function setCalendar(u: AuthUser, period: string, input: { cutoffDate: string; payDate: string; status?: "OPEN" | "CLOSED" }) {
  if (!configures(u)) throw forbidden();
  if (!isPeriod(period) || !isDate(input?.cutoffDate) || !isDate(input?.payDate) || input.payDate < input.cutoffDate) throw badRequest("payroll.invalid_calendar");
  const status = input.status ?? "OPEN";
  if (!["OPEN", "CLOSED"].includes(status)) throw badRequest("payroll.invalid_calendar");
  return tx(async c => {
    await c.query(
      `INSERT INTO payroll_calendar (period, cutoff_date, pay_date, status, updated_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (period) DO UPDATE SET cutoff_date = EXCLUDED.cutoff_date, pay_date = EXCLUDED.pay_date, status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [period, input.cutoffDate, input.payDate, status, u.username]);
    await audit(c, { actor: u.username, action: "payroll_calendar.set", entity: "payroll_calendar", entityId: period, data: input });
    return { ok: true };
  });
}

export async function channels(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT * FROM payroll_channels ORDER BY kind, code")).rows;
}

/** How and where an employee is paid, and the spending unit charged. */
export async function setPayDetails(u: AuthUser, employeeNo: string, input: any) {
  const i = input ?? {};
  return tx(async c => {
    const emp = await hrFor(u, employeeNo, c);
    if (!["BANK", "WALLET", "CASH"].includes(i.payMethod)) throw badRequest("payroll.invalid_pay_method");
    if (i.payMethod === "CASH") {
      if (typeof i.disbursementCentre !== "string" || !(await c.query("SELECT 1 FROM payroll_disbursement_centres WHERE code = $1 AND active", [i.disbursementCentre.trim()])).rows[0]) throw badRequest("payroll.centre_required");
    } else {
      const ch = (await c.query("SELECT * FROM payroll_channels WHERE code = $1 AND active", [i.payChannel])).rows[0];
      if (!ch || ch.kind !== i.payMethod) throw badRequest("payroll.invalid_channel");
      if (i.payMethod === "BANK" && !ibanValid(i.accountNo ?? "")) throw badRequest("document.invalid_iban");
      if (i.payMethod === "WALLET" && !/^[0-9]{8,15}$/.test(i.accountNo ?? "")) throw badRequest("payroll.invalid_wallet");
    }
    if (i.spendingUnitId) {
      const su = (await c.query("SELECT id FROM orgs WHERE id = $1 AND parent_id = $2", [i.spendingUnitId, emp.ministry_id])).rows[0];
      if (!su) throw badRequest("payroll.unit_not_in_ministry");
    }
    await c.query(
      `UPDATE payroll_employees SET pay_method = $2, pay_channel = $3, account_no = $4, disbursement_centre = $5, spending_unit_id = COALESCE($6, spending_unit_id),
              chargeable_services = COALESCE($7, chargeable_services) WHERE employee_no = $1`,
      [employeeNo, i.payMethod, i.payMethod === "CASH" ? null : i.payChannel, i.payMethod === "CASH" ? null : i.accountNo, i.payMethod === "CASH" ? i.disbursementCentre.trim() : null, i.spendingUnitId ?? null,
       typeof i.chargeableServices === "boolean" ? i.chargeableServices : null]);
    await audit(c, { actor: u.username, action: "employee.pay_details", entity: "employee", entityId: employeeNo, data: i });
    return { ok: true };
  });
}
