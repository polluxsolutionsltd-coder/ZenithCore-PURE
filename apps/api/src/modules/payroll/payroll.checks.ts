/**
 * Payroll data consistency check (FP 8.17.1), run before every payroll run and on demand.
 *
 * Checks that the budget classifications the payroll charges exist in the budget (the
 * commitment and payment side), that they have an approved release (sub-warrant) for the
 * quarter, that the payees of deductions and contributions are valid, that each employee's pay
 * is within the range of their grade, that the pay elements used are valid, and that each
 * employee's organisation and location codes are valid.
 *
 * BLOCKING findings are missing essential data (no income-tax rule, an element with no rate in
 * force, a payee with an invalid account): the run is refused until they are fixed. WARNING
 * findings are reported; the employees concerned are left out of the run with the reason.
 */
import { Db } from "../../db/index.js";
import { getRule } from "../rules/rules.service.js";
import { ibanValid } from "../documents/documents.service.js";

export type Severity = "BLOCKING" | "WARNING";
export interface Finding { check: string; severity: Severity; employee_no?: string | null; subject?: string | null; detail: Record<string, unknown> }
export interface Consistency { ministryId: string; period: string; checkedAt: string; employees: number; blocking: number; warnings: number; ok: boolean; findings: Finding[] }

export const CHECKS = ["TAX_RULE_MISSING", "CALENDAR_MISSING", "ELEMENT_NO_RATE", "PAYEE_INVALID", "PAYEE_MISSING", "BUDGET_LINE_MISSING", "WARRANT_MISSING",
  "PAY_OUT_OF_SCALE", "ELEMENT_INACTIVE", "ORGANISATION_INVALID", "LOCATION_INVALID", "CENTRE_INVALID"] as const;

/** The employees a run covers (before taking out those already paid in the month). */
export async function scopeEmployees(c: Db, ministryId: string, period: string, scope: { kind: string; list?: string[] | null }) {
  const first = `${period}-01`;
  const vals: any[] = [ministryId, first];
  let extra = "";
  if (scope.kind === "UNITS") { vals.push(scope.list ?? []); extra = ` AND p.spending_unit_id = ANY($${vals.length}::text[])`; }
  if (scope.kind === "EMPLOYEES") { vals.push(scope.list ?? []); extra = ` AND p.employee_no = ANY($${vals.length}::text[])`; }
  return (await c.query(
    `SELECT p.employee_no, p.monthly_gross::float8 AS basic, p.spending_unit_id, p.pay_method, p.pay_channel, p.account_no, p.disbursement_centre, p.grade, p.governorate,
            p.hire_date::text AS hire_date, p.exit_date::text AS exit_date, p.contract_end::text AS contract_end, p.employment_type, p.active, p.ministry_id,
            m.status AS moad_status, m.ministry_id AS moad_ministry, p.status_code, COALESCE(sc.paid, TRUE) AS status_paid
       FROM payroll_employees p LEFT JOIN moad_registry m ON m.national_id = p.national_id LEFT JOIN hr_status_codes sc ON sc.code = p.status_code
      WHERE p.paid_via_module AND p.ministry_id = $1 AND (p.active OR (p.exit_date IS NOT NULL AND p.exit_date >= $2::date))${extra}
      ORDER BY p.employee_no`, vals)).rows;
}

export async function consistencyCheck(c: Db, ministryId: string, period: string, scope: { kind: string; list?: string[] | null } = { kind: "MINISTRY" }): Promise<Consistency> {
  const first = `${period}-01`, year = Number(period.slice(0, 4)), quarter = Math.ceil(Number(period.slice(5, 7)) / 3);
  const findings: Finding[] = [];
  const add = (check: string, severity: Severity, detail: Record<string, unknown>, employee_no?: string | null, subject?: string | null) => findings.push({ check, severity, employee_no: employee_no ?? null, subject: subject ?? null, detail });

  const emps = await scopeEmployees(c, ministryId, period, scope);
  const nos = emps.map((e: any) => e.employee_no);

  // essential reference data
  if (!(await getRule("INCOME_TAX", [], first, c))) add("TAX_RULE_MISSING", "BLOCKING", { period });
  if (!(await c.query("SELECT 1 FROM payroll_calendar WHERE period = $1", [period])).rows[0]) add("CALENDAR_MISSING", "WARNING", { period });

  // elements used in the period: to everyone, or assigned to someone in scope, or in an approved variation
  const used = (await c.query(
    `SELECT e.code, e.kind, e.method, e.active, e.payee_name, e.payee_iban, e.economic,
            (SELECT COUNT(*)::int FROM pay_element_rates r WHERE r.element = e.code AND r.effective_from <= $2::date) AS rates
       FROM pay_elements e
      WHERE (e.active AND e.applies_to_all)
         OR e.code IN (SELECT a.element FROM employee_pay_elements a WHERE a.employee_no = ANY($1::text[]) AND a.from_period <= $3 AND (a.to_period IS NULL OR a.to_period >= $3))
         OR e.code IN (SELECT v.element FROM payroll_variations v WHERE v.employee_no = ANY($1::text[]) AND v.period = $3 AND v.status = 'APPROVED')`, [nos, first, period])).rows;
  for (const e of used) {
    if (e.active && e.method !== "PER_EMPLOYEE" && !e.rates) add("ELEMENT_NO_RATE", "BLOCKING", { element: e.code }, null, e.code);
    if (e.kind !== "EARNING") {
      if (e.payee_iban && !ibanValid(e.payee_iban)) add("PAYEE_INVALID", "BLOCKING", { element: e.code, payee: e.payee_name, iban: e.payee_iban }, null, e.code);
      else if (!e.payee_iban) add("PAYEE_MISSING", "WARNING", { element: e.code }, null, e.code);
    }
  }
  // elements assigned or varied that are no longer active
  for (const r of (await c.query(
    `SELECT a.employee_no, a.element FROM employee_pay_elements a JOIN pay_elements e ON e.code = a.element
      WHERE NOT e.active AND a.employee_no = ANY($1::text[]) AND a.from_period <= $2 AND (a.to_period IS NULL OR a.to_period >= $2)
     UNION SELECT v.employee_no, v.element FROM payroll_variations v JOIN pay_elements e ON e.code = v.element
      WHERE NOT e.active AND v.employee_no = ANY($1::text[]) AND v.period = $2 AND v.status = 'APPROVED'`, [nos, period])).rows)
    add("ELEMENT_INACTIVE", "WARNING", { element: r.element }, r.employee_no, r.element);

  // budget classifications charged: the employee's spending unit and each economic code used
  const rule = await getRule("PAYROLL", [null], first, c);
  const salaryEconomic = rule?.salaryEconomic ?? "2111";
  const economics = [...new Set([salaryEconomic, ...used.filter((e: any) => e.kind !== "DEDUCTION").map((e: any) => e.economic ?? salaryEconomic)])];
  const lines = (await c.query("SELECT id, spending_unit_id, economic FROM budget_lines WHERE ministry_id = $1 AND year = $2", [ministryId, year])).rows;
  const units = [...new Set(emps.map((e: any) => e.spending_unit_id ?? null))];
  const lineIds: string[] = [];
  for (const unit of units) for (const eco of economics) {
    const l = lines.find((x: any) => (unit ? x.spending_unit_id === unit : true) && x.economic === eco);
    const n = emps.filter((e: any) => (e.spending_unit_id ?? null) === unit).length;
    if (!l) add("BUDGET_LINE_MISSING", "WARNING", { unit, economic: eco, year, employees: n }, null, `${unit ?? ministryId}/${eco}`);
    else if (!lineIds.includes(l.id)) lineIds.push(l.id);
  }
  // the release (sub-warrant) of the quarter for each line charged
  const released = new Set((await c.query(
    `SELECT DISTINCT wl.budget_line_id FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id
      WHERE w.status = 'APPROVED' AND w.year = $1 AND w.quarter <= $2 AND wl.budget_line_id = ANY($3::text[])`, [year, quarter, lineIds])).rows.map((r: any) => r.budget_line_id));
  const control = new Set((await c.query("SELECT id FROM budget_lines WHERE id = ANY($1::text[]) AND released IS NOT NULL", [lineIds])).rows.map((r: any) => r.id));
  for (const id of lineIds) if (control.has(id) && !released.has(id)) add("WARRANT_MISSING", "WARNING", { line: id, year, quarter }, null, id);

  // each employee: pay within the grade's range, organisation and location codes
  const grades = new Map((await c.query("SELECT code, min_gross::float8 AS min, max_gross::float8 AS max FROM hr_grades")).rows.map((g: any) => [g.code, g]));
  const unitsOk = new Set((await c.query("SELECT id FROM orgs WHERE parent_id = $1 AND kind = 'SPENDING_UNIT'", [ministryId])).rows.map((r: any) => r.id));
  const govs = new Set((await c.query("SELECT code FROM governorates")).rows.map((r: any) => r.code));
  const centres = new Set((await c.query("SELECT code FROM payroll_disbursement_centres WHERE active")).rows.map((r: any) => r.code));
  const ministryOk = !!(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [ministryId])).rows[0];
  for (const e of emps) {
    const g = e.grade ? grades.get(e.grade) : null;
    if (g && (e.basic < g.min || e.basic > g.max)) add("PAY_OUT_OF_SCALE", "WARNING", { grade: e.grade, pay: e.basic, min: g.min, max: g.max }, e.employee_no);
    if (!ministryOk || (e.spending_unit_id && !unitsOk.has(e.spending_unit_id))) add("ORGANISATION_INVALID", "WARNING", { ministry: ministryId, unit: e.spending_unit_id }, e.employee_no);
    if (e.governorate && !govs.has(e.governorate)) add("LOCATION_INVALID", "WARNING", { governorate: e.governorate }, e.employee_no);
    if (e.pay_method === "CASH" && !centres.has(e.disbursement_centre)) add("CENTRE_INVALID", "WARNING", { centre: e.disbursement_centre }, e.employee_no);
  }

  const blocking = findings.filter(f => f.severity === "BLOCKING").length;
  return { ministryId, period, checkedAt: new Date().toISOString(), employees: emps.length, blocking, warnings: findings.length - blocking, ok: blocking === 0, findings };
}
