/**
 * Government Finance Statistics (GFSM 2014) and COFOG reporting.
 *
 * The national chart stays the country's (economic codes on budget lines, revenue codes on
 * receipts, functional codes); a bridge table maps each national code to GFS 2014 or COFOG,
 * with effective dates, so reports can be produced in the international format without
 * changing how ministries budget and spend. Every code in use must be mapped: the bridge
 * screen lists what is not, the reports show it on its own line, and new budget
 * submissions are refused with unmapped codes.
 *
 * Reports are for budgetary central government on a cash basis, from the general ledger:
 * the statement of sources and uses of cash (GFSM 2014, cash basis), expense and
 * investment by economic classification, outlays by COFOG function, and function by
 * economic type. Budget figures are the year's revised allotments.
 */
import { db, tx, type Db } from "../../db/index.js";
import { badRequest, forbidden, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { GFS_ECON, COFOG_CODES, gfsCode, cofogCode, gfsAncestors, validTarget, cofogFromNational } from "./gfs-codes.js";

export const GFS_READERS = ["BUDGET_DIRECTOR", "TREASURY_HQ", "ACCOUNTANT", "AUDITOR", "ADMIN"];
const EDITORS = ["BUDGET_DIRECTOR", "ADMIN"];
export type Scheme = "EXPENSE" | "REVENUE" | "FUNCTION";
const SCHEMES: Scheme[] = ["EXPENSE", "REVENUE", "FUNCTION"];
const money = (n: number) => Math.round(n * 100) / 100;

/* ---------- the bridge ---------- */

export interface Maps { EXPENSE: Map<string, string>; REVENUE: Map<string, string>; FUNCTION: Map<string, string> }

/** The mapping in force on a date, for every scheme. */
export async function loadMaps(c: Db, asOf: string): Promise<Maps> {
  const rows = (await c.query(
    `SELECT DISTINCT ON (scheme, national_code) scheme, national_code, gfs_code FROM gfs_map
      WHERE effective_from <= $1 ORDER BY scheme, national_code, effective_from DESC`, [asOf])).rows;
  const m: Maps = { EXPENSE: new Map(), REVENUE: new Map(), FUNCTION: new Map() };
  for (const r of rows) m[r.scheme as Scheme].set(r.national_code, r.gfs_code);
  return m;
}
/** COFOG group of a national functional code: an explicit mapping, else the code read as a COFOG class. */
export const functionOf = (maps: Maps, functional: string) => maps.FUNCTION.get(functional) ?? cofogFromNational(functional);

/** Codes a budget submission uses that the bridge cannot classify (checked before it is saved). */
/** National economic codes of financing transactions (32 loans given, 33 debt repayment): reported in the financing section, not as expense. */
export const isFinancing = (economic: string) => /^3[23]/.test(economic ?? "");

export async function unmappedCodes(c: Db, lines: { economic: string; functional: string }[], asOf: string) {
  const maps = await loadMaps(c, asOf);
  return {
    economic: [...new Set(lines.map(l => l.economic).filter(e => !isFinancing(e) && !maps.EXPENSE.has(e)))],
    functional: [...new Set(lines.map(l => l.functional).filter(f => !functionOf(maps, f)))],
  };
}

/** Every national code in use, with its mapping today (and whether it was read automatically). */
export async function bridge(u: AuthUser) {
  if (!GFS_READERS.includes(u.role)) throw forbidden();
  const c = db();
  const today = new Date().toISOString().slice(0, 10);
  const maps = await loadMaps(c, today);
  const history = (await c.query("SELECT scheme, national_code, gfs_code, effective_from::text AS effective_from, note, created_by, created_at FROM gfs_map ORDER BY scheme, national_code, effective_from DESC")).rows;
  const econ = (await c.query(
    `SELECT code, MIN(name_en) AS name_en, MIN(name_ar) AS name_ar, MIN(name_fr) AS name_fr, SUM(n)::int AS lines FROM (
       SELECT economic AS code, name_en, name_ar, name_fr, 1 AS n FROM budget_lines
       UNION ALL SELECT economic, name_en, name_ar, name_fr, 1 FROM budget_submission_lines
       UNION ALL SELECT economic, name_en, name_ar, name_fr, 1 FROM forward_estimates) x GROUP BY code ORDER BY code`)).rows;
  const rev = (await c.query("SELECT code, name_en, name_ar, name_fr FROM revenue_codes ORDER BY code")).rows;
  const fun = (await c.query(
    `SELECT code, SUM(n)::int AS lines FROM (SELECT functional AS code, 1 AS n FROM budget_lines UNION ALL SELECT functional, 1 FROM budget_submission_lines) x GROUP BY code ORDER BY code`)).rows;
  const row = (scheme: Scheme, r: any) => {
    const explicit = maps[scheme].get(r.code);
    const target = scheme === "FUNCTION" ? explicit ?? cofogFromNational(r.code) : explicit;
    const ref = target ? (scheme === "FUNCTION" ? cofogCode(target) : gfsCode(target)) : undefined;
    return {
      scheme, code: r.code, name_en: r.name_en ?? null, name_ar: r.name_ar ?? null, name_fr: r.name_fr ?? null, lines: r.lines ?? null,
      gfs: target ?? null, gfs_en: ref?.en ?? null, gfs_ar: ref?.ar ?? null, gfs_fr: ref?.fr ?? null,
      automatic: scheme === "FUNCTION" && !explicit && !!target,
      history: history.filter((h: any) => h.scheme === scheme && h.national_code === r.code),
    };
  };
  const rows = [...econ.filter((r: any) => !isFinancing(r.code)).map((r: any) => row("EXPENSE", r)), ...rev.map((r: any) => row("REVENUE", r)), ...fun.map((r: any) => row("FUNCTION", r))];
  return { rows, unmapped: rows.filter(r => !r.gfs).length, canEdit: EDITORS.includes(u.role) };
}

/** The reference lists a mapping can point to. */
export function referenceCodes() {
  return { economic: GFS_ECON, cofog: COFOG_CODES };
}

export async function setMapping(u: AuthUser, input: { scheme: string; nationalCode: string; gfsCode: string; effectiveFrom: string; note?: string }) {
  if (!EDITORS.includes(u.role)) throw forbidden();
  const scheme = input.scheme as Scheme;
  if (!SCHEMES.includes(scheme)) throw badRequest("gfs.invalid_scheme");
  const nat = String(input.nationalCode ?? "").trim();
  if (!/^[0-9A-Z.-]{2,12}$/.test(nat)) throw badRequest("gfs.invalid_national_code");
  const target = String(input.gfsCode ?? "").trim();
  if (!validTarget(scheme, target)) throw badRequest("gfs.invalid_target", { scheme, code: target });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom ?? "")) throw badRequest("gfs.invalid_date");
  const note = (input.note ?? "").trim();
  if (note.length < 5) throw badRequest("gfs.note_required");
  return tx(async c => {
    const before = (await loadMaps(c, input.effectiveFrom))[scheme].get(nat) ?? null;
    await c.query(
      `INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (scheme, national_code, effective_from) DO UPDATE SET gfs_code = EXCLUDED.gfs_code, note = EXCLUDED.note, created_by = EXCLUDED.created_by, created_at = now()`,
      [scheme, nat, target, input.effectiveFrom, note, u.username]);
    await audit(c, { actor: u.username, action: "gfs.map", entity: "gfs_map", entityId: `${scheme}:${nat}`, data: { from: before, to: target, effectiveFrom: input.effectiveFrom, note } });
    return { scheme, nationalCode: nat, gfsCode: target, effectiveFrom: input.effectiveFrom };
  });
}

/* ---------- the figures ---------- */

interface Cell { budget: number; actual: number }
const add = (m: Map<string, Cell>, k: string, b: number, a: number) => { const x = m.get(k) ?? { budget: 0, actual: 0 }; x.budget += b; x.actual += a; m.set(k, x); };

/** Budget and cash actuals of a year, keyed by GFS economic code and COFOG group. */
async function figures(year: number) {
  const c = db();
  const maps = await loadMaps(c, `${year}-12-31`);
  const from = `${year}-01-01`, to = `${year}-12-31`;
  // budget: the year's revised allotments in the national currency
  const budget = (await c.query(
    `SELECT economic, functional, SUM(allotment)::float8 AS amount FROM budget_lines WHERE year = $1 AND currency = 'SYP' AND economic !~ '^3[23]' GROUP BY 1, 2`, [year])).rows;
  // spending: cash paid, from the ledger (by line where the entry has one)
  const spent = (await c.query(
    `SELECT COALESCE(b.economic, substr(l.account, 5)) AS economic, b.functional, SUM(l.debit - l.credit)::float8 AS amount
       FROM ledger_entries l LEFT JOIN budget_lines b ON b.id = l.budget_line_id
      WHERE l.account LIKE 'EXP:%' AND l.value_date BETWEEN $1 AND $2 AND l.source <> 'year_end' GROUP BY 1, 2`, [from, to])).rows;
  const revenue = (await c.query(
    `SELECT substr(account, 5) AS code, SUM(credit - debit)::float8 AS amount FROM ledger_entries
      WHERE account LIKE 'REV:%' AND value_date BETWEEN $1 AND $2 AND source <> 'year_end' GROUP BY 1`, [from, to])).rows;
  const framework = (await c.query(
    `SELECT y.revenue::float8 AS revenue, y.expenditure::float8 AS expenditure FROM mtef_framework_years y JOIN mtef_framework f ON f.call_id = y.call_id
      JOIN budget_calls bc ON bc.id = f.call_id WHERE y.year = $1 AND f.status = 'APPROVED' ORDER BY bc.year DESC LIMIT 1`, [year])).rows[0] ?? null;

  const econ = new Map<string, Cell>();            // GFS code (every level) -> figures
  const fn = new Map<string, Cell>();              // COFOG group and division -> outlays
  const matrix = new Map<string, Cell>();          // division|GFS two digits -> figures
  const unmapped = { expense: new Map<string, Cell>(), revenue: new Map<string, Cell>(), function: new Map<string, Cell>() };
  const spend = (economic: string, functional: string | null, b: number, a: number) => {
    const g = maps.EXPENSE.get(economic);
    if (g) for (const anc of gfsAncestors(g)) add(econ, anc, b, a);
    else add(unmapped.expense, economic, b, a);
    const grp = functional ? functionOf(maps, functional) : null;
    if (grp) { add(fn, grp, b, a); add(fn, grp.slice(0, 2), b, a); }
    else add(unmapped.function, functional ?? "—", b, a);
    if (g && grp) add(matrix, `${grp.slice(0, 2)}|${g.slice(0, 2)}`, b, a);
  };
  for (const r of budget) spend(r.economic, r.functional, r.amount, 0);
  for (const r of spent) spend(r.economic, r.functional, 0, r.amount);
  for (const r of revenue) {
    const g = maps.REVENUE.get(r.code);
    if (g) for (const anc of gfsAncestors(g)) add(econ, anc, 0, r.amount);
    else add(unmapped.revenue, r.code, 0, r.amount);
  }
  return { econ, fn, matrix, unmapped, framework, maps };
}

const cell = (m: Map<string, Cell>, k: string) => m.get(k) ?? { budget: 0, actual: 0 };
const out = (c: Cell, budget = true) => ({ budget: budget ? money(c.budget) : null, actual: money(c.actual), rate: budget && c.budget ? Math.round(c.actual / c.budget * 1000) / 10 : null });
const names = (code: string) => { const g = gfsCode(code) ?? cofogCode(code); return { en: g?.en ?? code, ar: g?.ar ?? code, fr: g?.fr ?? code }; };
const yearOf = (y: any) => { const n = Number(y || new Date().getFullYear()); if (!Number.isInteger(n) || n < 2000 || n > 2100) throw badRequest("gfs.invalid_year"); return n; };

/** Statement of sources and uses of cash (GFSM 2014, cash basis), budget against actual. */
export async function cashStatement(u: AuthUser, y: any) {
  if (!GFS_READERS.includes(u.role)) throw forbidden();
  const year = yearOf(y);
  const f = await figures(year);
  const rows: any[] = [];
  const line = (code: string, level: number, label?: { en: string; ar: string; fr: string }, c?: Cell, withBudget = true) =>
    rows.push({ code, level, ...(label ?? names(code)), ...out(c ?? cell(f.econ, code), withBudget) });
  // receipts: the budget for revenue comes from the approved fiscal framework, in total only
  const rev = cell(f.econ, "1");
  rows.push({ code: "1", level: 0, ...LABELS.receipts, budget: f.framework ? money(f.framework.revenue) : null, actual: money(rev.actual), rate: f.framework?.revenue ? Math.round(rev.actual / f.framework.revenue * 1000) / 10 : null });
  for (const k of ["11", "12", "13", "14"]) line(k, 1, undefined, undefined, false);
  const exp = cell(f.econ, "2");
  line("2", 0, LABELS.payments, exp);
  for (const k of ["21", "22", "24", "25", "26", "27", "28"]) line(k, 1);
  const unmappedExp = [...f.unmapped.expense.values()].reduce((s, c) => ({ budget: s.budget + c.budget, actual: s.actual + c.actual }), { budget: 0, actual: 0 });
  const opBudget = f.framework ? f.framework.revenue - exp.budget : null;
  rows.push({ code: "CIO", level: 0, total: true, ...LABELS.operating, budget: opBudget === null ? null : money(opBudget), actual: money(rev.actual - exp.actual), rate: null });
  const nfa = cell(f.econ, "31");
  line("31", 0, LABELS.investment, nfa);
  for (const k of ["311", "312", "313", "314"]) line(k, 1);
  rows.push({ code: "CSD", level: 0, total: true, ...LABELS.surplus, budget: opBudget === null ? null : money(opBudget - nfa.budget), actual: money(rev.actual - exp.actual - nfa.actual), rate: null });
  // financing (FP 7.1.13), from the debt register's ledger accounts: loans given (LOAN:) and the government's debt (DEBT:)
  const fin = await financing(year);
  rows.push({ code: "32", level: 0, ...names("32"), budget: money(fin.lendingBudget), actual: fin.assets.total, rate: null });
  rows.push({ code: "321", level: 1, ...names("321"), budget: null, actual: fin.assets.domestic, rate: null });
  rows.push({ code: "322", level: 1, ...names("322"), budget: null, actual: fin.assets.foreign, rate: null });
  rows.push({ code: "33", level: 0, ...names("33"), budget: null, actual: fin.liabilities.total, rate: null });
  rows.push({ code: "331", level: 1, ...names("331"), budget: null, actual: fin.liabilities.domestic, rate: null });
  rows.push({ code: "332", level: 1, ...names("332"), budget: null, actual: fin.liabilities.foreign, rate: null });
  return {
    year, basis: "cash", rows,
    unmapped: { expense: money(unmappedExp.actual), expenseBudget: money(unmappedExp.budget), revenue: money([...f.unmapped.revenue.values()].reduce((s, c) => s + c.actual, 0)) },
    revenueBudgetFrom: f.framework ? "framework" : null,
  };
}

/** Net acquisition of financial assets and net incurrence of liabilities in a year (cash), by residency of the counterpart. */
async function financing(year: number) {
  const c = db(), from = `${year}-01-01`, to = `${year}-12-31`;
  const rows = (await c.query(
    `SELECT split_part(l.account, ':', 1) AS kind, COALESCE(i.residency, 'DOMESTIC') AS residency, SUM(l.debit - l.credit)::float8 AS net
       FROM ledger_entries l LEFT JOIN debt_instruments i ON i.borrower_no = split_part(l.account, ':', 2)
      WHERE (l.account LIKE 'DEBT:%' OR l.account LIKE 'LOAN:%') AND l.value_date BETWEEN $1 AND $2 AND l.source NOT IN ('year_end','opening_balance') GROUP BY 1, 2`, [from, to])).rows;
  const get = (kind: string, res: string) => rows.filter((r: any) => r.kind === kind && r.residency === res).reduce((s: number, r: any) => s + r.net, 0);
  const lendingBudget = Number((await c.query("SELECT COALESCE(SUM(allotment),0)::float8 AS n FROM budget_lines WHERE year = $1 AND economic LIKE '32%' AND currency = 'SYP'", [year])).rows[0].n);
  // assets: debit = acquired; liabilities: credit = incurred
  const a = { domestic: money(get("LOAN", "DOMESTIC")), foreign: money(get("LOAN", "EXTERNAL")) }, l = { domestic: money(-get("DEBT", "DOMESTIC")), foreign: money(-get("DEBT", "EXTERNAL")) };
  return { assets: { ...a, total: money(a.domestic + a.foreign) }, liabilities: { ...l, total: money(l.domestic + l.foreign) }, lendingBudget };
}

/** Expense and investment by GFS economic classification, every level. */
export async function economic(u: AuthUser, y: any) {
  if (!GFS_READERS.includes(u.role)) throw forbidden();
  const year = yearOf(y);
  const f = await figures(year);
  const rows = GFS_ECON.filter(c => (c.kind === "expense" || c.kind === "nfa" || c.kind === "revenue") && f.econ.has(c.code))
    .map(c => ({ code: c.code, kind: c.kind, level: c.code.length - 1, en: c.en, ar: c.ar, fr: c.fr, ...out(cell(f.econ, c.code), c.kind !== "revenue") }));
  const unmapped = [...f.unmapped.expense.entries(), ...f.unmapped.revenue.entries()].map(([code, c]) => ({ code, ...out(c) }));
  return { year, rows, unmapped };
}

/** Outlays (expense and net investment in nonfinancial assets) by COFOG division and group. */
export async function functional(u: AuthUser, y: any) {
  if (!GFS_READERS.includes(u.role)) throw forbidden();
  const year = yearOf(y);
  const f = await figures(year);
  const rows = COFOG_CODES.filter(c => f.fn.has(c.code)).map(c => ({ code: c.code, gfs: c.gfs, level: c.code.includes(".") ? 1 : 0, en: c.en, ar: c.ar, fr: c.fr, ...out(cell(f.fn, c.code)) }));
  const total = [...f.fn.entries()].filter(([k]) => !k.includes(".")).reduce((s, [, c]) => ({ budget: s.budget + c.budget, actual: s.actual + c.actual }), { budget: 0, actual: 0 });
  const unmapped = [...f.unmapped.function.entries()].map(([code, c]) => ({ code, ...out(c) }));
  return { year, rows, total: out(total), unmapped };
}

/** COFOG division by GFS economic type (two digits), budget or actual. */
export async function matrix(u: AuthUser, y: any, measure: any) {
  if (!GFS_READERS.includes(u.role)) throw forbidden();
  const year = yearOf(y);
  const m: "budget" | "actual" = measure === "budget" ? "budget" : "actual";
  const f = await figures(year);
  const cols = ["21", "22", "24", "25", "26", "27", "28", "31"].filter(k => [...f.matrix.keys()].some(x => x.endsWith(`|${k}`)));
  const divisions = COFOG_CODES.filter(c => !c.code.includes(".") && [...f.matrix.keys()].some(x => x.startsWith(`${c.code}|`)));
  const rows = divisions.map(d => ({ code: d.code, en: d.en, ar: d.ar, fr: d.fr, values: cols.map(k => money(cell(f.matrix, `${d.code}|${k}`)[m])), total: money(cols.reduce((s, k) => s + cell(f.matrix, `${d.code}|${k}`)[m], 0)) }));
  return { year, measure: m, columns: cols.map(k => ({ code: k, ...names(k) })), rows, totals: cols.map(k => money(rows.reduce((s, r) => s + r.values[cols.indexOf(k)], 0))) };
}

const LABELS = {
  receipts: { en: "Cash receipts from operating activities", ar: "المتحصلات النقدية من أنشطة التشغيل", fr: "Encaissements au titre des activités de fonctionnement" },
  payments: { en: "Cash payments for operating activities", ar: "المدفوعات النقدية لأنشطة التشغيل", fr: "Décaissements au titre des activités de fonctionnement" },
  operating: { en: "Net cash inflow from operating activities", ar: "صافي التدفق النقدي الداخل من أنشطة التشغيل", fr: "Entrées nettes de trésorerie au titre des activités de fonctionnement" },
  investment: { en: "Net cash outflow from investments in nonfinancial assets", ar: "صافي التدفق النقدي الخارج للاستثمار في الأصول غير المالية", fr: "Sorties nettes de trésorerie au titre des investissements en actifs non financiers" },
  surplus: { en: "Cash surplus (+) / deficit (−)", ar: "الفائض (+) / العجز (−) النقدي", fr: "Excédent (+) / déficit (−) de trésorerie" },
};
