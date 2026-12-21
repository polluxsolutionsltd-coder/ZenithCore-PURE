/**
 * Payroll runs: monthly per ministry, with further runs in the month when the calendar allows
 * them, for the whole ministry, some spending units or chosen employees.
 *
 *  - Only staff whose MoAD record is active in the same ministry are paid (the
 *    ghost-worker control); whole-month unpaid leave also takes them off.
 *  - Pay is calculated by the payroll engine from the pay elements and their dated
 *    rates, the employee's own elements and the approved variations of the period.
 *  - Every earning and employer contribution is charged to a budget line (the
 *    employee's spending unit and the element's economic code for the year). Funds are
 *    checked line by line: the staff of a line that cannot pay them are left out and
 *    listed in the rejection report, the rest are paid.
 *  - Approval (Treasury, not the preparer) reserves the lines, posts the run to the
 *    ledger and prepares the transfers: net pay per bank or wallet, cash for the
 *    paymasters, deductions and employer contributions to their payees. Income tax
 *    withheld goes straight to revenue.
 *  - Treasury sends each transfer to the Central Bank of Syria; settlement clears the
 *    amount owed. Banks get the list of credits as a file.
 */
import crypto from "node:crypto";
import { onUnpaidLeave } from "../hr/hr.service.js";
import { payHolds } from "../biometrics/biometrics.service.js";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";
import { lineAvailability } from "../budget/budget.service.js";
import { queryStatus, sendOnce, Outcome } from "../payments/cbs.client.js";
import { startOutbound, updateOutbound } from "../integration/gateway.service.js";
import { Assignment, computePay, ElementDef, round2, TaxRule, Variation } from "./payroll.engine.js";
import { consistencyCheck, scopeEmployees } from "./payroll.checks.js";
export { incomeTax } from "./payroll.engine.js";
export type { TaxRule } from "./payroll.engine.js";

const PREPARERS = ["HR_OFFICER", "ADMIN"];
const APPROVERS = ["TREASURY_HQ"];
const VIEWERS = ["HR_OFFICER", "ADMIN", "AUDITOR", "TREASURY_HQ"];
const isPeriod = (p: any) => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);

/** PAYROLL rule: economic code of basic salaries and the revenue code income tax goes to. */
export async function payrollRule(c: Db, date: string) {
  const r = await getRule("PAYROLL", [null], date, c);
  return { salaryEconomic: r?.salaryEconomic ?? "2111", taxRevenueCode: r?.taxRevenueCode ?? null, netPayableAccount: "PAY:NET_SALARIES" };
}

/** Pay elements with the rate in force on `date`. */
export async function elementsOn(c: Db, date: string): Promise<Map<string, ElementDef>> {
  const rows = (await c.query(
    `SELECT e.*, r.amount::float8 AS r_amount, r.rate::float8 AS r_rate, r.cap::float8 AS r_cap
       FROM pay_elements e LEFT JOIN LATERAL (SELECT * FROM pay_element_rates x WHERE x.element = e.code AND x.effective_from <= $1::date ORDER BY x.effective_from DESC LIMIT 1) r ON TRUE
      WHERE e.active`, [date])).rows;
  return new Map(rows.map(e => [e.code, {
    code: e.code, kind: e.kind, method: e.method, appliesToAll: e.applies_to_all, taxable: e.taxable, pensionable: e.pensionable, preTax: e.pre_tax,
    economic: e.economic, amount: e.r_amount, rate: e.r_rate, cap: e.r_cap,
  } as ElementDef]));
}

const daysIn = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).getUTCDate();
const dayNo = (d: string) => Date.parse(d + "T00:00:00Z") / 864e5;
/** Days of the period the employee is paid for: from joining (if in the month) to leaving or the end of the contract. */
export function daysPaid(period: string, e: { hire_date?: string | null; exit_date?: string | null; contract_end?: string | null }) {
  const first = `${period}-01`, dim = daysIn(period), last = `${period}-${String(dim).padStart(2, "0")}`;
  const start = e.hire_date && e.hire_date > first ? e.hire_date : first;
  const ends = [last, e.exit_date, e.contract_end].filter((x): x is string => !!x).sort();
  const end = ends[0];
  const n = end < start ? 0 : dayNo(end) - dayNo(start) + 1;
  return { days: Math.min(dim, n), dim, start, end };
}

export interface RunInput { period: string; ministryId: string; runNo?: number; scope?: "MINISTRY" | "UNITS" | "EMPLOYEES"; units?: string[]; employees?: string[] }

/**
 * Calculates (or recalculates) a payroll run. The run number is the month's run: 1 is the
 * regular run; further runs need the calendar to allow them and pay only the staff not yet paid
 * that month. A run covers the whole ministry, some of its spending units, or chosen employees.
 */
export async function calculateRun(u: AuthUser, input: RunInput) {
  if (!PREPARERS.includes(u.role)) throw forbidden();
  if (!isPeriod(input?.period)) throw badRequest("payroll.invalid_period");
  if (u.role === "HR_OFFICER" && u.orgId !== "MOF" && u.orgId !== input.ministryId) throw forbidden();
  const scopeKind = input.scope ?? "MINISTRY";
  if (!["MINISTRY", "UNITS", "EMPLOYEES"].includes(scopeKind)) throw badRequest("payroll.invalid_scope");
  const scopeList = scopeKind === "UNITS" ? input.units : scopeKind === "EMPLOYEES" ? input.employees : null;
  if (scopeKind !== "MINISTRY" && (!Array.isArray(scopeList) || !scopeList.length || scopeList.length > 50000 || scopeList.some(x => typeof x !== "string"))) throw badRequest("payroll.invalid_scope");
  if (input.runNo !== undefined && !(Number.isInteger(input.runNo) && input.runNo >= 1 && input.runNo <= 9)) throw badRequest("payroll.invalid_run_no");
  return tx(async c => {
    const m = (await c.query("SELECT id FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [input.ministryId])).rows[0];
    if (!m) throw badRequest("payroll.unknown_ministry");
    const cal = (await c.query("SELECT status, runs_allowed FROM payroll_calendar WHERE period = $1", [input.period])).rows[0];
    if (cal?.status === "CLOSED") throw conflict("payroll.period_closed");
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`payroll:${input.period}:${m.id}`]);
    const existing = (await c.query("SELECT * FROM payroll_runs WHERE period = $1 AND ministry_id = $2 ORDER BY run_no", [input.period, m.id])).rows;
    let runNo: number;
    if (input.runNo !== undefined) {
      runNo = input.runNo;
      const same = existing.find((r: any) => r.run_no === runNo);
      if (same?.status === "APPROVED") throw conflict("payroll.already_approved");
      if (!same) {
        if (runNo > Number(cal?.runs_allowed ?? 1)) throw conflict("payroll.run_not_in_calendar", { runNo, allowed: Number(cal?.runs_allowed ?? 1) });
        for (let k = 1; k < runNo; k++) if (existing.find((r: any) => r.run_no === k)?.status !== "APPROVED") throw conflict("payroll.previous_run_pending", { runNo: k });
      }
    } else {
      const pending = existing.find((r: any) => r.status === "CALCULATED");
      if (pending) runNo = pending.run_no;
      else if (!existing.length) runNo = 1;
      else throw conflict("payroll.already_approved");
    }
    const prev = existing.find((r: any) => r.run_no === runNo);
    if (prev) {
      await c.query("DELETE FROM payroll_run_items WHERE run_id = $1", [prev.id]);
      await c.query("DELETE FROM payroll_run_lines WHERE run_id = $1", [prev.id]);
      await c.query("DELETE FROM payroll_runs WHERE id = $1", [prev.id]);
    }
    if (scopeKind === "UNITS") {
      const ok = (await c.query("SELECT id FROM orgs WHERE id = ANY($1::text[]) AND parent_id = $2 AND kind = 'SPENDING_UNIT'", [scopeList, m.id])).rows.length;
      if (ok !== new Set(scopeList).size) throw badRequest("payroll.unit_not_in_ministry");
    }
    if (scopeKind === "EMPLOYEES") {
      const ok = (await c.query("SELECT employee_no FROM payroll_employees WHERE employee_no = ANY($1::text[]) AND ministry_id = $2", [scopeList, m.id])).rows.length;
      if (ok !== new Set(scopeList).size) throw badRequest("payroll.employee_not_in_ministry");
    }
    const scope = { kind: scopeKind, list: scopeList ?? null };
    const consistency = await consistencyCheck(c, m.id, input.period, scope);
    if (!consistency.ok) throw conflict("payroll.consistency_failed", { blocking: consistency.blocking, checks: [...new Set(consistency.findings.filter(f => f.severity === "BLOCKING").map(f => f.check))].join(", ") });
    const flagged = new Map<string, string>();
    for (const f of consistency.findings) if (f.employee_no && !flagged.has(f.employee_no)) {
      if (f.check === "ORGANISATION_INVALID") flagged.set(f.employee_no, "INVALID_ORGANISATION");
      if (f.check === "CENTRE_INVALID") flagged.set(f.employee_no, "INVALID_DISBURSEMENT_CENTRE");
    }

    const first = `${input.period}-01`, year = Number(input.period.slice(0, 4));
    const taxRule = (await getRule("INCOME_TAX", [], first, c)) as TaxRule | null;
    const rule = await payrollRule(c, first);
    const defs = await elementsOn(c, first);

    // staff already paid this month in another run are not paid again
    const paid = new Set((await c.query(
      `SELECT l.employee_no FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE r.period = $1 AND r.ministry_id = $2 AND r.status = 'APPROVED' AND l.included`,
      [input.period, m.id])).rows.map((r: any) => r.employee_no));
    const emps = (await scopeEmployees(c, m.id, input.period, scope)).filter((e: any) => !paid.has(e.employee_no));
    const nos = emps.map((e: any) => e.employee_no);
    const assigned = new Map<string, Assignment[]>();
    for (const a of (await c.query(
      `SELECT a.employee_no, a.element, a.amount::float8 AS amount, a.rate::float8 AS rate, a.total_limit::float8 AS total_limit,
              COALESCE((SELECT SUM(i.amount) FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id AND r.status = 'APPROVED'
                         JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
                        WHERE i.employee_no = a.employee_no AND i.element = a.element AND r.period >= a.from_period), 0)::float8 AS recovered
         FROM employee_pay_elements a
        WHERE a.employee_no = ANY($1::text[]) AND a.from_period <= $2 AND (a.to_period IS NULL OR a.to_period >= $2)`, [nos, input.period])).rows) {
      const list = assigned.get(a.employee_no) ?? [];
      list.push({ element: a.element, amount: a.amount, rate: a.rate, totalLimit: a.total_limit, recovered: a.recovered });
      assigned.set(a.employee_no, list);
    }
    const vars = new Map<string, Variation[]>();
    for (const v of (await c.query(
      `SELECT v.id, v.employee_no, v.element, v.amount::float8 AS amount FROM payroll_variations v
        WHERE v.period = $1 AND v.status = 'APPROVED' AND v.employee_no = ANY($2::text[])`, [input.period, nos])).rows) {
      const list = vars.get(v.employee_no) ?? [];
      list.push({ id: v.id, element: v.element, amount: v.amount });
      vars.set(v.employee_no, list);
    }
    // budget lines of the year: by spending unit and economic code, and by ministry for staff with no unit
    const byUnit = new Map<string, string>(), byMinistry = new Map<string, string>();
    for (const l of (await c.query("SELECT id, spending_unit_id, economic FROM budget_lines WHERE ministry_id = $1 AND year = $2 ORDER BY id", [m.id, year])).rows) {
      byUnit.set(`${l.spending_unit_id}|${l.economic}`, l.id);
      if (!byMinistry.has(l.economic)) byMinistry.set(l.economic, l.id);
    }
    const lineFor = (unit: string | null, economic: string) => (unit ? byUnit.get(`${unit}|${economic}`) : undefined) ?? (unit ? undefined : byMinistry.get(economic));

    const unpaid = await onUnpaidLeave(c, input.period);
    const holds = await payHolds(c, m.id, input.period); // biometrics: duplicates, enrolment and proof of life when required
    const lines = emps.map((e: any) => {
      const dp = daysPaid(input.period, e);
      const pay = computePay(Number(e.basic), defs, assigned.get(e.employee_no) ?? [], vars.get(e.employee_no) ?? [], taxRule, dp.dim ? dp.days / dp.dim : 1);
      const charges = pay.items.filter(i => i.kind !== "DEDUCTION").map(i => {
        const economic = i.element === "BASIC" ? rule.salaryEconomic : defs.get(i.element)?.economic ?? rule.salaryEconomic;
        return { ...i, budgetLineId: lineFor(e.spending_unit_id, economic) ?? null };
      });
      const exclusion = !e.moad_status ? "NOT_IN_REGISTRY" : e.moad_status !== "ACTIVE" && e.active ? "NOT_ACTIVE_IN_REGISTRY" : e.moad_ministry !== m.id ? "DIFFERENT_MINISTRY"
        : dp.days <= 0 ? (e.contract_end && e.contract_end < first ? "CONTRACT_ENDED" : "NOT_EMPLOYED_IN_PERIOD")
        : e.status_paid === false || e.status_paid === "f" ? "STATUS_NOT_PAID"   // laid off, on availability, seconded…
        : flagged.get(e.employee_no)
        ?? (holds.has(e.employee_no) ? holds.get(e.employee_no)!
        : unpaid.has(e.employee_no) ? "ON_UNPAID_LEAVE"
        : charges.some(ch => !ch.budgetLineId) ? "NO_BUDGET_LINE"
        : pay.net < 0 ? "NET_BELOW_ZERO"
        : e.pay_method !== "CASH" && (!e.pay_channel || !e.account_no) ? "NO_PAY_ACCOUNT" : null);
      return { no: e.employee_no, pay, charges, exclusion: exclusion as string | null, mainLine: charges[0]?.budgetLineId ?? null, days: dp.days, dim: dp.dim };
    });

    // funds, line by line: leave out the staff of a line that cannot pay them, until every line can
    const check = new Map<string, { line: string; required: number; available: number; ok: boolean }>();
    for (let pass = 0; pass < 5; pass++) {
      const need = new Map<string, number>();
      for (const l of lines) if (!l.exclusion) for (const ch of l.charges) need.set(ch.budgetLineId!, (need.get(ch.budgetLineId!) ?? 0) + ch.amount);
      const short = new Set<string>();
      for (const [line, required] of need) {
        const available = check.get(line)?.available ?? (await lineAvailability(c, line)).available;
        const ok = round2(required) <= available;
        if (!check.has(line) || pass === 0) check.set(line, { line, required: round2(required), available, ok });
        if (!ok) short.add(line);
      }
      if (!short.size) break;
      for (const l of lines) if (!l.exclusion && l.charges.some(ch => short.has(ch.budgetLineId!))) l.exclusion = "INSUFFICIENT_FUNDS";
    }

    const included = lines.filter(l => !l.exclusion);
    const sum = (f: (l: typeof lines[number]) => number) => round2(included.reduce((s, l) => s + f(l), 0));
    const totals = {
      total: sum(l => l.pay.net), totalGross: sum(l => l.pay.gross), totalTax: sum(l => l.pay.tax),
      totalEarnings: sum(l => l.pay.gross - l.pay.basic), totalDeductions: sum(l => l.pay.deductions), totalEmployer: sum(l => l.pay.employer),
    };
    const fundsCheck = [...check.values()];
    const run = (await c.query(
      `INSERT INTO payroll_runs (period, ministry_id, run_no, scope, scope_list, consistency, status, employees, excluded, total_net, total_gross, total_tax, total_earnings, total_deductions, total_employer, funds_check, tax_rule, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'CALCULATED',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
      [input.period, m.id, runNo, scopeKind, scopeList ?? null, JSON.stringify(consistency), included.length, lines.length - included.length, totals.total, totals.totalGross, totals.totalTax,
       totals.totalEarnings, totals.totalDeductions, totals.totalEmployer, JSON.stringify(fundsCheck), taxRule ? JSON.stringify(taxRule) : null, u.username])).rows[0];
    // in blocks: a ministry of 450,000 civil servants is a few statements per block, not one per person
    for (let i = 0; i < lines.length; i += 5000) {
      const b = lines.slice(i, i + 5000);
      await c.query(
        `INSERT INTO payroll_run_lines (run_id, employee_no, basic, gross, taxable, tax, deductions, net, employer, included, exclusion, budget_line_id, days_paid, days_in_period)
         SELECT $1, * FROM unnest($2::text[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[], $9::numeric[], $10::boolean[], $11::text[], $12::text[], $13::int[], $14::int[])`,
        [run.id, b.map(l => l.no), b.map(l => l.pay.basic), b.map(l => l.pay.gross), b.map(l => l.pay.taxable), b.map(l => l.pay.tax), b.map(l => l.pay.deductions),
         b.map(l => l.pay.net), b.map(l => l.pay.employer), b.map(l => !l.exclusion), b.map(l => l.exclusion), b.map(l => l.mainLine), b.map(l => l.days), b.map(l => l.dim)]);
      const items = b.flatMap(l => l.pay.items.map(it => ({ no: l.no, ...it, line: l.charges.find(ch => ch.element === it.element && ch.kind === it.kind)?.budgetLineId ?? null })));
      await c.query(
        `INSERT INTO payroll_run_items (run_id, employee_no, element, kind, amount, budget_line_id, variation_id)
         SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::int[])`,
        [run.id, items.map(x => x.no), items.map(x => x.element), items.map(x => x.kind), items.map(x => x.amount), items.map(x => x.line), items.map(x => x.variationId ?? null)]);
    }
    await audit(c, { actor: u.username, action: "payroll.calculate", entity: "payroll_run", entityId: run.id,
      data: { period: input.period, ministry: m.id, runNo, scope: scopeKind, scopeList, employees: included.length, excluded: lines.length - included.length, ...totals,
              shortLines: fundsCheck.filter(f => !f.ok).map(f => f.line), consistency: { blocking: consistency.blocking, warnings: consistency.warnings } } });
    return { id: run.id, runNo, employees: included.length, excluded: lines.length - included.length, ...totals, fundsCheck, taxRule, consistency: { ok: consistency.ok, warnings: consistency.warnings } };
  });
}

export async function approveRun(u: AuthUser, id: number) {
  if (!APPROVERS.includes(u.role)) throw forbidden();
  return tx(async c => {
    const r = (await c.query("SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (r.status !== "CALCULATED") throw conflict("payroll.already_approved");
    if (r.created_by === u.username) throw forbidden("document.segregation_of_duties");
    const cal = (await c.query("SELECT status FROM payroll_calendar WHERE period = $1", [r.period])).rows[0];
    if (cal?.status === "CLOSED") throw conflict("payroll.period_closed");
    // funds may have been used since the run was calculated
    const need = (await c.query(
      `SELECT i.budget_line_id AS line, SUM(i.amount)::float8 AS amount FROM payroll_run_items i JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
        WHERE i.run_id = $1 AND i.kind IN ('EARNING','EMPLOYER') GROUP BY i.budget_line_id ORDER BY i.budget_line_id`, [id])).rows;
    for (const n of need) {
      await c.query("SELECT id FROM budget_lines WHERE id = $1 FOR UPDATE", [n.line]);
      const a = await lineAvailability(c, n.line);
      if (round2(n.amount) > a.available) throw conflict("payroll.funds_changed", { line: n.line, required: round2(n.amount), available: a.available });
    }
    const journal = `PRL-${r.period}-${r.ministry_id}${r.run_no > 1 ? `-R${r.run_no}` : ""}`;
    await c.query("UPDATE payroll_runs SET status = 'APPROVED', approved_by = $2, approved_at = now(), journal = $3 WHERE id = $1", [id, u.username, journal]);
    await postRun(c, r, journal);
    const transfers = await prepareTransfers(c, r);
    await audit(c, { actor: u.username, action: "payroll.approve", entity: "payroll_run", entityId: id,
      data: { period: r.period, ministry: r.ministry_id, runNo: r.run_no, total: Number(r.total_net), journal, transfers: transfers.length } });
    await notify(c, { role: "TREASURY_HQ", key: "payroll.transfers_ready", params: { period: r.period, ministry: r.ministry_id, n: transfers.length } });
    return { ok: true, journal, transfers };
  });
}

/** Dr expenditure (line by line), Cr net salaries payable, Cr each deduction and contribution payable; tax withheld to revenue. */
async function postRun(c: Db, r: any, journal: string) {
  const first = `${r.period}-01`;
  const rule = await payrollRule(c, first);
  const ref = String(r.id), memo = `Payroll ${r.period} ${r.ministry_id}${r.run_no > 1 ? ` run ${r.run_no}` : ""}`;
  const q = (sql: string) => c.query(sql, [r.id]);
  const debits = (await q(
    `SELECT i.budget_line_id AS line, b.economic, SUM(i.amount)::numeric AS amount
       FROM payroll_run_items i JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
       JOIN budget_lines b ON b.id = i.budget_line_id
      WHERE i.run_id = $1 AND i.kind IN ('EARNING','EMPLOYER') GROUP BY i.budget_line_id, b.economic ORDER BY i.budget_line_id`)).rows;
  for (const d of debits) await c.query("INSERT INTO ledger_entries (journal, account, budget_line_id, debit, source, source_ref, memo) VALUES ($1,$2,$3,$4,'payroll',$5,$6)",
    [journal, `EXP:${d.economic}`, d.line, d.amount, ref, memo]);
  const credits = (await q(
    `SELECT CASE WHEN i.element = 'TAX' THEN 'PAY:INCOME_TAX' ELSE 'PAY:' || i.element END AS account, SUM(i.amount)::numeric AS amount
       FROM payroll_run_items i JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
      WHERE i.run_id = $1 AND i.kind IN ('DEDUCTION','EMPLOYER') GROUP BY 1 ORDER BY 1`)).rows;
  const net = (await q("SELECT COALESCE(SUM(net),0)::numeric AS n FROM payroll_run_lines WHERE run_id = $1 AND included")).rows[0].n;
  if (Number(net) > 0) await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,$2,$3,'payroll',$4,$5)", [journal, rule.netPayableAccount, net, ref, memo]);
  for (const k of credits) await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,$2,$3,'payroll',$4,$5)", [journal, k.account, k.amount, ref, memo]);
  const tax = credits.find(k => k.account === "PAY:INCOME_TAX");
  if (tax && rule.taxRevenueCode) {
    await c.query("INSERT INTO ledger_entries (journal, account, debit, source, source_ref, memo) VALUES ($1,'PAY:INCOME_TAX',$2,'payroll',$3,$4)", [journal, tax.amount, ref, "Income tax withheld to revenue"]);
    await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,$2,$3,'payroll',$4,$5)", [journal, `REV:${rule.taxRevenueCode}`, tax.amount, ref, "Income tax withheld to revenue"]);
  }
}

async function prepareTransfers(c: Db, r: any) {
  const out: any[] = [];
  const add = async (kind: string, channel: string | null, name: string, iban: string | null, amount: number, employees: number) => {
    if (round2(amount) <= 0) return;
    const ref = `PT-${r.period.replace("-", "")}-${String((await c.query("SELECT nextval('payroll_transfer_seq') AS n")).rows[0].n).padStart(6, "0")}`;
    const t = (await c.query(
      `INSERT INTO payroll_transfers (ref, run_id, kind, channel, beneficiary_name, beneficiary_iban, amount, employees) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, ref, kind, channel, amount::float8 AS amount, employees`,
      [ref, r.id, kind, channel, name, iban, round2(amount), employees])).rows[0];
    out.push(t);
  };
  const nets = (await c.query(
    `SELECT CASE WHEN p.pay_method = 'CASH' THEN NULL ELSE p.pay_channel END AS channel, p.pay_method, SUM(l.net)::float8 AS amount, COUNT(*)::int AS n
       FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no
      WHERE l.run_id = $1 AND l.included AND l.net > 0 GROUP BY 1, 2 ORDER BY 2, 1`, [r.id])).rows;
  for (const n of nets) {
    if (n.pay_method === "CASH") { await add("CASH", "CASH", "Paymasters – disbursement centres", null, n.amount, n.n); continue; }
    const ch = (await c.query("SELECT * FROM payroll_channels WHERE code = $1", [n.channel])).rows[0];
    await add("NET_PAY", n.channel, ch.name_en, ch.settlement_iban, n.amount, n.n);
  }
  const others = (await c.query(
    `SELECT i.element, i.kind, e.payee_name, e.payee_iban, SUM(i.amount)::float8 AS amount, COUNT(*)::int AS n
       FROM payroll_run_items i JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
       JOIN pay_elements e ON e.code = i.element
      WHERE i.run_id = $1 AND i.kind IN ('DEDUCTION','EMPLOYER') AND e.payee_iban IS NOT NULL GROUP BY 1, 2, 3, 4 ORDER BY 2, 1`, [r.id])).rows;
  for (const o of others) await add(o.kind, o.element, o.payee_name, o.payee_iban, o.amount, o.n);
  return out;
}

/** Salaries and pensions are paid the same way; each has its own transfers, runs and payable account. */
export type Book = "payroll" | "pension";
const BOOK = {
  payroll: { t: "payroll_transfers", r: "payroll_runs", net: "PAY:NET_SALARIES", memo: "Payroll" },
  pension: { t: "pension_transfers", r: "pension_runs", net: "PAY:NET_PENSIONS", memo: "Pensions" },
} as const;
const T_COLS = `t.id, t.ref, t.run_id, t.kind, t.channel, t.beneficiary_name, t.beneficiary_iban, t.amount::float8 AS amount, t.employees, t.status, t.end_to_end_id, t.cbs_reason, t.sent_at, t.settled_at`;

const TVIEWERS = [...VIEWERS, "PENSION_OFFICER"];
export async function listTransfers(u: AuthUser, runId?: number, book: Book = "payroll") {
  if (!TVIEWERS.includes(u.role)) throw forbidden();
  const B = BOOK[book];
  return (await db().query(`SELECT ${T_COLS}, r.period${book === "payroll" ? ", r.ministry_id" : ""} FROM ${B.t} t JOIN ${B.r} r ON r.id = t.run_id ${runId ? "WHERE t.run_id = $1" : ""} ORDER BY t.id DESC LIMIT 500`, runId ? [runId] : [])).rows;
}

const payableOf = (t: any, book: Book) => t.kind === "NET_PAY" || t.kind === "CASH" ? BOOK[book].net : `PAY:${t.channel}`;

async function postSettled(c: Db, t: any, book: Book) {
  const tsa = (await getRule("TSA_DEBIT_ACCOUNT", [null], undefined, c))?.account ?? "SY-CBS-TSA-0001";
  const j = `PTS-${t.ref}`, memo = `${BOOK[book].memo}: ${t.kind === "CASH" ? "paid in cash" : "transfer settled"}`;
  const src = `${book}_transfer`;
  await c.query("INSERT INTO ledger_entries (journal, account, debit, source, source_ref, memo) VALUES ($1,$2,$3,$4,$5,$6)", [j, payableOf(t, book), t.amount, src, t.ref, memo]);
  await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,$2,$3,$4,$5,$6)", [j, `BANK:${tsa}`, t.amount, src, t.ref, memo]);
}

/** Sends a transfer to the Central Bank (ISO 20022 pacs.008). Same safety rule as payment orders: a resend first asks for the status. */
export async function sendTransfer(u: AuthUser, id: number, correlationId: string, book: Book = "payroll") {
  if (!["TREASURY_HQ", "ADMIN"].includes(u.role)) throw forbidden();
  const B = BOOK[book];
  const claim = await tx(async c => {
    const t = (await c.query(`SELECT ${T_COLS}, r.period FROM ${B.t} t JOIN ${B.r} r ON r.id = t.run_id WHERE t.id = $1 FOR UPDATE OF t`, [id])).rows[0];
    if (!t) throw notFound();
    if (t.kind === "CASH") throw conflict("payroll.cash_not_sent");
    if (!["READY", "SEND_FAILED"].includes(t.status)) throw conflict("payment.not_sendable", { status: t.status });
    const e2e = t.end_to_end_id ?? `E2E-${t.ref}-${crypto.randomUUID().slice(0, 8)}`;
    await c.query(`UPDATE ${B.t} SET status = 'SENDING', end_to_end_id = $2, sent_at = COALESCE(sent_at, now()) WHERE id = $1`, [id, e2e]);
    await audit(c, { actor: u.username, action: `${book}_transfer.send`, entity: `${book}_transfer`, entityId: id, data: { ref: t.ref, endToEndId: e2e, correlationId } });
    const msgId = await startOutbound(c, { partner: "CBS", msgType: "pacs.008", correlationId, businessRef: t.ref, request: "" });
    return { t, e2e, msgId, wasFailed: t.status === "SEND_FAILED" };
  });
  const { t, e2e, msgId } = claim;
  const tsa = (await getRule("TSA_DEBIT_ACCOUNT"))?.account ?? "SY-CBS-TSA-0001";
  const started = Date.now();
  let outcome: Outcome | null = claim.wasFailed ? await queryStatus(e2e, correlationId) : null, request = "";
  if (!outcome) {
    const r = await sendOnce({ endToEndId: e2e, amount: Number(t.amount), currency: "SYP", debtorName: "Ministry of Finance – Treasury Single Account", debtorAccount: tsa,
      creditorName: t.beneficiary_name, creditorIban: t.beneficiary_iban, remittance: `${t.ref} / ${B.memo} ${t.period}` }, correlationId);
    outcome = r.outcome; request = r.request;
  }
  if (request) await db().query("UPDATE integration_messages SET request = $2 WHERE id = $1", [msgId, request]);
  if (outcome.kind === "unknown") {
    await updateOutbound(msgId, { status: "DEAD_LETTER", attempts: 1, error: outcome.error, durationMs: Date.now() - started });
    await tx(async c => {
      await c.query(`UPDATE ${B.t} SET status = 'SEND_FAILED' WHERE id = $1`, [id]);
      await audit(c, { actor: "system", action: `${book}_transfer.dead_letter`, entity: `${book}_transfer`, entityId: id, data: { ref: t.ref, error: outcome!.kind === "unknown" ? outcome!.error : null } });
    });
    return transferById(id, book);
  }
  const final = outcome;
  await updateOutbound(msgId, { status: final.status === "ACSC" ? "DELIVERED" : "REJECTED_BY_PARTNER", attempts: 1, httpStatus: final.httpStatus, response: final.response, durationMs: Date.now() - started });
  await tx(async c => {
    if (final.status === "ACSC") {
      await c.query(`UPDATE ${B.t} SET status = 'SETTLED', cbs_reason = NULL, settled_at = COALESCE($2::timestamptz, now()) WHERE id = $1`, [id, final.settledAt]);
      await postSettled(c, t, book);
      await audit(c, { actor: "system", action: `${book}_transfer.settled`, entity: `${book}_transfer`, entityId: id, data: { ref: t.ref } });
    } else {
      await c.query(`UPDATE ${B.t} SET status = 'REJECTED', cbs_reason = $2 WHERE id = $1`, [id, final.reason]);
      await audit(c, { actor: "system", action: `${book}_transfer.rejected_by_cbs`, entity: `${book}_transfer`, entityId: id, data: { ref: t.ref, reason: final.reason } });
      await notify(c, { role: "TREASURY_HQ", key: "po.rejected", params: { ref: t.ref, reason: final.reason } });
    }
  });
  return transferById(id, book);
}

/** Cash salaries: the Treasury confirms the paymasters paid (signed pay sheets returned). */
export async function confirmCashPaid(u: AuthUser, id: number, input: { note?: string }, book: Book = "payroll") {
  if (!["TREASURY_HQ", "REGIONAL_TREASURY"].includes(u.role)) throw forbidden();
  if (!input?.note || input.note.trim().length < 5) throw badRequest("payroll.cash_note_required");
  return tx(async c => {
    const t = (await c.query(`SELECT ${T_COLS} FROM ${BOOK[book].t} t WHERE t.id = $1 FOR UPDATE`, [id])).rows[0];
    if (!t) throw notFound();
    if (t.kind !== "CASH" || t.status !== "READY") throw conflict("payroll.not_cash_ready");
    await c.query(`UPDATE ${BOOK[book].t} SET status = 'PAID_IN_CASH', settled_at = now() WHERE id = $1`, [id]);
    await postSettled(c, t, book);
    await audit(c, { actor: u.username, action: `${book}_transfer.cash_paid`, entity: `${book}_transfer`, entityId: id, data: { ref: t.ref, note: input.note!.trim() } });
    return { ok: true };
  });
}

async function transferById(id: number, book: Book = "payroll") {
  return (await db().query(`SELECT ${T_COLS} FROM ${BOOK[book].t} t WHERE t.id = $1`, [id])).rows[0];
}

/**
 * The credits behind a transfer: for a bank or wallet, employee, account and amount (the
 * file the bank credits from); for cash, the pay sheet by disbursement centre with a
 * signature column; for a deduction or contribution, who it was taken from.
 */
export async function transferDetail(u: AuthUser, id: number, book: Book = "payroll") {
  if (!TVIEWERS.includes(u.role)) throw forbidden();
  const t = await transferById(id, book);
  if (!t) throw notFound();
  if (book === "pension") return (await db().query(
    `SELECT p.disbursement_centre, p.pension_no, p.name, p.account_no, l.net::float8 AS amount, '' AS signature
       FROM pension_run_lines l JOIN pensioners p ON p.id = l.pensioner_id
      WHERE l.run_id = $1 AND l.included AND l.net > 0 AND ${t.kind === "CASH" ? "p.pay_method = 'CASH'" : "p.pay_method <> 'CASH' AND p.pay_channel = $2"}
      ORDER BY p.disbursement_centre NULLS FIRST, p.pension_no`, t.kind === "CASH" ? [t.run_id] : [t.run_id, t.channel])).rows;
  if (t.kind === "NET_PAY" || t.kind === "CASH") return (await db().query(
    `SELECT p.disbursement_centre, dc.name_ar AS centre_name, CASE WHEN p.chargeable_services THEN l.employee_no || ' *' ELSE l.employee_no END AS employee_no,
            p.full_name_ar, p.account_no, l.net::float8 AS amount, '' AS signature
       FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no LEFT JOIN payroll_disbursement_centres dc ON dc.code = p.disbursement_centre
      WHERE l.run_id = $1 AND l.included AND l.net > 0 AND ${t.kind === "CASH" ? "p.pay_method = 'CASH'" : "p.pay_method <> 'CASH' AND p.pay_channel = $2"}
      ORDER BY p.disbursement_centre NULLS FIRST, l.employee_no`, t.kind === "CASH" ? [t.run_id] : [t.run_id, t.channel])).rows;
  return (await db().query(
    `SELECT l.employee_no, p.full_name_ar, i.amount::float8 AS amount FROM payroll_run_items i
       JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included JOIN payroll_employees p ON p.employee_no = i.employee_no
      WHERE i.run_id = $1 AND i.element = $2 AND i.kind = $3 ORDER BY l.employee_no`, [t.run_id, t.channel, t.kind])).rows;
}

export async function listRuns(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT r.id, r.period, r.ministry_id, r.run_no, r.scope, r.scope_list, r.status, r.employees, r.excluded, r.total_net::float8 AS total_net, r.total_gross::float8 AS total_gross, r.total_tax::float8 AS total_tax,
            r.total_deductions::float8 AS total_deductions, r.total_employer::float8 AS total_employer, r.created_by, r.created_at, r.approved_by, r.approved_at,
            o.name_en, o.name_ar, o.name_fr FROM payroll_runs r JOIN orgs o ON o.id = r.ministry_id ORDER BY r.period DESC, r.ministry_id, r.run_no DESC`)).rows;
}

const RUN_LINES_SHOWN = 500;
const LINE_COLS = `l.employee_no, l.basic::float8 AS basic, l.gross::float8 AS gross, l.taxable::float8 AS taxable, l.tax::float8 AS tax, l.deductions::float8 AS deductions,
  l.net::float8 AS net, l.employer::float8 AS employer, l.included, l.exclusion, l.budget_line_id, l.days_paid, l.days_in_period, p.full_name_ar, p.biometric_enrolled`;

export async function getRun(u: AuthUser, id: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const run = (await db().query(
    `SELECT *, total_net::float8 AS total_net, total_gross::float8 AS total_gross, total_tax::float8 AS total_tax, total_earnings::float8 AS total_earnings,
            total_deductions::float8 AS total_deductions, total_employer::float8 AS total_employer FROM payroll_runs WHERE id = $1`, [id])).rows[0];
  if (!run) throw notFound();
  // every excluded line (they need attention), then the first included ones: a national
  // ministry's run has hundreds of thousands of lines, which no screen shows at once
  const lines = (await db().query(
    `SELECT ${LINE_COLS} FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no WHERE l.run_id = $1 AND NOT l.included
     UNION ALL
     (SELECT ${LINE_COLS} FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no WHERE l.run_id = $1 AND l.included ORDER BY l.employee_no LIMIT $2)
     ORDER BY included, employee_no`, [id, RUN_LINES_SHOWN])).rows;
  const elements = (await db().query(
    `SELECT i.element, i.kind, COALESCE(e.name_en, i.element) AS name_en, COALESCE(e.name_ar, i.element) AS name_ar, COALESCE(e.name_fr, i.element) AS name_fr,
            SUM(i.amount)::float8 AS amount, COUNT(*)::int AS employees
       FROM payroll_run_items i JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
       LEFT JOIN pay_elements e ON e.code = i.element WHERE i.run_id = $1 GROUP BY 1, 2, 3, 4, 5 ORDER BY 2 DESC, 1`, [id])).rows;
  const transfers = run.status === "APPROVED" ? await listTransfers(u, id) : [];
  const total = Number(run.employees) + Number(run.excluded);
  return { ...run, lines, linesTotal: total, linesShown: lines.length, elements, transfers };
}

/** One employee's pay in a run, element by element (payslip). */
export async function runEmployee(u: AuthUser, id: number, employeeNo: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const line = (await db().query(`SELECT ${LINE_COLS}, r.period, r.ministry_id, r.status FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no JOIN payroll_runs r ON r.id = l.run_id
     WHERE l.run_id = $1 AND l.employee_no = $2`, [id, employeeNo])).rows[0];
  if (!line) throw notFound();
  const items = (await db().query(
    `SELECT i.element, i.kind, i.amount::float8 AS amount, i.budget_line_id, i.variation_id, e.name_en, e.name_ar, e.name_fr
       FROM payroll_run_items i LEFT JOIN pay_elements e ON e.code = i.element WHERE i.run_id = $1 AND i.employee_no = $2 ORDER BY i.kind DESC, i.element = 'BASIC' DESC, i.element`, [id, employeeNo])).rows;
  return { ...line, items };
}

/**
 * Payroll reports of a run (FP 8.21): register (every employee, every element), cost by budget
 * line and element, rejection (lines without funds), exceptions (staff not paid and why),
 * elements (pay, allowances and deductions in total). Bounded by the run itself.
 */
export async function runReport(u: AuthUser, id: number, kind: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const run = (await db().query("SELECT id, funds_check FROM payroll_runs WHERE id = $1", [id])).rows[0];
  if (!run) throw notFound();
  switch (kind) {
    case "register": return (await db().query(
      `SELECT l.employee_no, p.full_name_ar, l.budget_line_id, i.kind, i.element, i.amount::float8 AS amount FROM payroll_run_items i
         JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included JOIN payroll_employees p ON p.employee_no = l.employee_no
        WHERE i.run_id = $1 ORDER BY l.budget_line_id, l.employee_no, i.kind DESC, i.element`, [id])).rows;
    case "cost": return (await db().query(
      `SELECT i.budget_line_id, b.economic, i.kind, i.element, SUM(i.amount)::float8 AS amount, COUNT(*)::int AS employees FROM payroll_run_items i
         JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included JOIN budget_lines b ON b.id = i.budget_line_id
        WHERE i.run_id = $1 AND i.kind IN ('EARNING','EMPLOYER') GROUP BY 1, 2, 3, 4 ORDER BY 1, 3, 4`, [id])).rows;
    case "rejection": {
      const rows = (run.funds_check ?? []).filter((f: any) => !f.ok);
      for (const f of rows) f.employees = Number((await db().query(
        `SELECT COUNT(DISTINCT l.employee_no)::int AS n FROM payroll_run_lines l JOIN payroll_run_items i ON i.run_id = l.run_id AND i.employee_no = l.employee_no
          WHERE l.run_id = $1 AND l.exclusion = 'INSUFFICIENT_FUNDS' AND i.budget_line_id = $2`, [id, f.line])).rows[0].n);
      return rows.map((f: any) => ({ budget_line_id: f.line, required: f.required, available: f.available, shortfall: round2(f.required - f.available), employees: f.employees }));
    }
    case "exceptions": return (await db().query(
      `SELECT l.employee_no, p.full_name_ar, p.ministry_id, l.exclusion, l.budget_line_id, l.net::float8 AS net FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no
        WHERE l.run_id = $1 AND NOT l.included ORDER BY l.exclusion, l.employee_no`, [id])).rows;
    case "elements": return (await getRun(u, id)).elements;
    default: throw badRequest("payroll.unknown_report");
  }
}

/** Month by month pay of an employee over a period of approved runs (pay history), or the year's statement of earnings. */
export async function payHistory(u: AuthUser, employeeNo: string, from?: string, to?: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const lo = isPeriod(from) ? from! : "0000-01", hi = isPeriod(to) ? to! : "9999-12";
  return (await db().query(
    `SELECT r.period, r.ministry_id, l.basic::float8 AS basic, l.gross::float8 AS gross, l.taxable::float8 AS taxable, l.tax::float8 AS tax, l.deductions::float8 AS deductions,
            l.net::float8 AS net, l.employer::float8 AS employer, l.included, l.exclusion
       FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id
      WHERE l.employee_no = $1 AND r.status = 'APPROVED' AND r.period BETWEEN $2 AND $3 ORDER BY r.period`, [employeeNo, lo, hi])).rows;
}

export async function earningsStatement(u: AuthUser, employeeNo: string, year: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  if (!Number.isInteger(year)) throw badRequest("payroll.invalid_year");
  const e = (await db().query("SELECT employee_no, national_id, full_name_ar, ministry_id FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  if (!e) throw notFound();
  const months = (await payHistory(u, employeeNo, `${year}-01`, `${year}-12`)).filter(m => m.included);
  const items = (await db().query(
    `SELECT i.kind, i.element, SUM(i.amount)::float8 AS amount FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id AND r.status = 'APPROVED'
       JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
      WHERE i.employee_no = $1 AND r.period BETWEEN $2 AND $3 GROUP BY 1, 2 ORDER BY 1 DESC, 2`, [employeeNo, `${year}-01`, `${year}-12`])).rows;
  const sum = (k: string) => round2(months.reduce((s: number, m: any) => s + m[k], 0));
  return { employee: e, year, months: months.length, gross: sum("gross"), taxable: sum("taxable"), tax: sum("tax"), deductions: sum("deductions"), net: sum("net"), items };
}

/** Employees, those still to enrol first; at most `limit` (national payrolls run to millions). */
export async function listEmployees(u: AuthUser, limit = 1000) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT employee_no, full_name_ar, ministry_id, position_id, spending_unit_id, pay_method, pay_channel, account_no, disbursement_centre,
            monthly_gross::float8 AS monthly_gross, monthly_net::float8 AS monthly_net, paid_via_module, biometric_enrolled, biometric_at
       FROM payroll_employees WHERE active ORDER BY biometric_enrolled, employee_no LIMIT $1`, [Math.min(Math.max(1, limit || 1000), 5000)])).rows;
}

/** How many active employees there are and how many have enrolled their biometrics. */
export async function employeeSummary(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT count(*)::int AS total, count(*) FILTER (WHERE biometric_enrolled)::int AS enrolled FROM payroll_employees WHERE active")).rows[0];
}

/**
 * Indicator 4: staff paid through the module ÷ headcount in scope. Each
 * ministry counts with its most recent approved run, so a ministry whose
 * month is not run yet still counts with the previous month.
 */
export async function payrollShare() {
  const headcount = Number((await db().query("SELECT value FROM reference_figures WHERE key = 'PAYROLL_HEADCOUNT' ORDER BY period DESC LIMIT 1")).rows[0]?.value ?? 0);
  const runs = (await db().query(
    `SELECT DISTINCT ON (ministry_id) id, ministry_id, period FROM payroll_runs WHERE status = 'APPROVED' ORDER BY ministry_id, period DESC`)).rows;
  if (!runs.length) return { period: null, periods: {}, paid: 0, headcount, ratio: headcount ? 0 : null };
  const paid = (await db().query("SELECT COUNT(DISTINCT employee_no)::int AS n FROM payroll_run_lines WHERE run_id = ANY($1) AND included", [runs.map(r => r.id)])).rows[0].n;
  const periods = Object.fromEntries(runs.map(r => [r.ministry_id, r.period]));
  return { period: runs.map(r => r.period).sort().pop()!, periods, paid, headcount, ratio: headcount ? paid / headcount : null };
}

/** Indicator 7: share of active staff biometrically registered. */
export async function biometricShare() {
  const r = (await db().query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE biometric_enrolled)::int AS enrolled FROM payroll_employees WHERE active")).rows[0];
  return { ...r, ratio: r.total ? r.enrolled / r.total : null };
}
