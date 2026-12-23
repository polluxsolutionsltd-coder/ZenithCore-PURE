/**
 * Stage 8 (FP 7) – fiscal reports. Every report has one or more sections, each with its columns and rows;
 * rows may be group headings, sub-totals and totals, so the screen, the PDF/A hard copy and the files show
 * the same layout. Names come in Arabic, English and French (name_en / name_ar / name_fr).
 *
 * Daily and periodic (FP 7.1.2 – 7.1.6)
 *   progressive          revenue and expenditure by region: year to date, to the preceding working day, the day
 *   watchlist            the classifications the Treasury monitors continuously
 *   tsa_direct           receipts deposited directly into the TSA: medium and long-term loans, short-term loans
 *   resources            availability of the Government's financial resources, and statistical data
 *   five_day             financial status of the budget over the present five working days (the four sections)
 * Monthly (FP 7.1.7 – 7.1.14)
 *   expenditure_summary  by spending unit, function, programme and economic code: plan, warrants, authorisations
 *                        by type, payments, outstanding commitments, unspent limits
 *   state_revenue        state revenue by classification, central and local, against plan
 *   revenue_summary      revenue by classification: annual, approved and revised plan, collections, refunds, net
 *   revenue_comparison   net revenue of a month against the same month of the previous year (codes mapped)
 *   sgfo                 statement of government financial operations: revenue, expense, balance, financing
 *   financing            financing of the deficit by lender category, repayments, change in the TSA
 *   functional           budget, commitments and payments by function and sub-function (COFOG)
 * Funds, commitments, vendors and contracts (FP 7.2) – in reports2.service.ts
 */
import { db, Db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { cofogCode } from "../gfs/gfs-codes.js";
import { ECONOMIC_CATEGORIES } from "../cash/reports.service.js";
import * as F from "./facts.js";
import { funds } from "./reports2.service.js";

export type Col = { key: string; type: "text" | "money" | "pct" | "num" | "date" | "code" };
export type Row = Record<string, any> & { _kind?: "group" | "subtotal" | "total" | "note"; _level?: number };
export type Section = { key: string; columns: Col[]; rows: Row[] };
export type Report = { report: string; params: Record<string, any>; sections: Section[]; notes?: string[] };
type P = Record<string, string | undefined>;

export const money = F.money;
const T = (key: string, type: Col["type"] = "money"): Col => ({ key, type });

export const DAILY = ["progressive", "watchlist", "tsa_direct", "resources", "five_day"];
export const MONTHLY = ["expenditure_summary", "state_revenue", "revenue_summary", "revenue_comparison", "sgfo", "financing", "functional"];
export const FUNDS = ["warrant_listing", "funds_movement", "period_commitments", "outstanding_summary", "payables_summary", "funds_position",
  "subwarrant_distribution", "warrant_distribution", "vendor_listing", "vendor_history", "contracted_funds", "contract_summary", "plan_balance"];
export const REPORTS = [...DAILY, ...MONTHLY, ...FUNDS];

export const CENTRAL = ["TREASURY_HQ", "BUDGET_DIRECTOR", "ACCOUNTANT", "AUDITOR", "ADMIN", "TOP_MANAGEMENT"];
const REV_ROLES = [...CENTRAL, "REVENUE_OFFICER"];
const MIN_ROLES = [...CENTRAL, "MINISTRY_APPROVER", "FIN_CONTROLLER"];
export const FUNDS_ROLES = [...MIN_ROLES, "SPENDING_UNIT"];
const ROLES: Record<string, string[]> = {
  progressive: CENTRAL, watchlist: CENTRAL, tsa_direct: [...CENTRAL, "DEBT_OFFICER"], resources: CENTRAL, five_day: CENTRAL,
  expenditure_summary: MIN_ROLES, state_revenue: REV_ROLES, revenue_summary: REV_ROLES, revenue_comparison: REV_ROLES,
  sgfo: CENTRAL, financing: [...CENTRAL, "DEBT_OFFICER"], functional: MIN_ROLES,
  vendor_listing: [...FUNDS_ROLES, "PROCUREMENT_OFFICER"], vendor_history: [...FUNDS_ROLES, "PROCUREMENT_OFFICER"],
  contracted_funds: [...FUNDS_ROLES, "PROCUREMENT_OFFICER"], contract_summary: [...FUNDS_ROLES, "PROCUREMENT_OFFICER"],
};
export const rolesOf = (r: string) => ROLES[r] ?? FUNDS_ROLES;

/** The scope of a user: a ministry or a spending unit, or everything. */
export async function scopeOf(c: Db, u: AuthUser): Promise<{ ministry: string | null; unit: string | null }> {
  if (u.role === "MINISTRY_APPROVER") return { ministry: u.orgId, unit: null };
  if (u.role === "FIN_CONTROLLER") return { ministry: (await c.query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.parent_id ?? u.orgId, unit: null };
  if (u.role === "SPENDING_UNIT") return { ministry: null, unit: u.orgId };
  return { ministry: null, unit: null };
}

/**
 * Groups rows level by level (each level: a key and the fields of its heading), with a sub-total after each group
 * and a grand total at the end; `sum` are the columns added up.
 */
export function grouped(rows: Row[], levels: ((r: Row) => { key: string; label: Record<string, any> })[], sum: string[], total = true): Row[] {
  const out: Row[] = [];
  const add = (a: Row, r: Row) => { for (const k of sum) a[k] = money((a[k] ?? 0) + Number(r[k] ?? 0)); };
  const walk = (rs: Row[], i: number): Row => {
    const acc: Row = {};
    if (i >= levels.length) { for (const r of rs) { out.push(r); add(acc, r); } return acc; }
    const groups = new Map<string, { label: any; rows: Row[] }>();
    for (const r of rs) { const g = levels[i](r); const e = groups.get(g.key) ?? { label: g.label, rows: [] }; e.rows.push(r); groups.set(g.key, e); }
    for (const [, g] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      out.push({ _kind: "group", _level: i, ...g.label });
      const s = walk(g.rows, i + 1);
      out.push({ _kind: "subtotal", _level: i, ...g.label, ...s });
      add(acc, s);
    }
    return acc;
  };
  const t = walk(rows, 0);
  if (total) out.push({ _kind: "total", ...t });
  return out;
}

function dateParam(p: P) {
  const d = F.isDate(p.date) ? p.date! : F.addDays(F.today(), -1);
  if (d > F.today()) throw badRequest("fiscal.future_date");
  return d;
}
function ymParam(p: P) {
  const year = Number(p.year ?? new Date().getFullYear()), month = Number(p.month ?? (new Date().getMonth() + 1));
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) throw badRequest("fiscal.invalid_month");
  return { year, month, from: `${year}-01-01`, mFrom: `${year}-${F.pad2(month)}-01`, to: F.monthEnd(year, month) };
}

export async function fiscalReport(u: AuthUser, report: string, p: P): Promise<Report> {
  if (!REPORTS.includes(report)) throw badRequest("fiscal.unknown_report");
  if (!rolesOf(report).includes(u.role)) throw forbidden();
  const c = db();
  switch (report) {
    case "progressive": { const d = dateParam(p); return { report, params: { date: d }, sections: [await progressive(c, d)] }; }
    case "watchlist": { const d = dateParam(p); return { report, params: { date: d }, sections: [await watchlist(c, d)] }; }
    case "tsa_direct": { const d = dateParam(p); return { report, params: { date: d }, sections: [await tsaDirect(c, d)] }; }
    case "resources": { const d = dateParam(p); return { report, params: { date: d }, sections: await resources(c, d) }; }
    case "five_day": return fiveDay(c, dateParam(p));
    case "expenditure_summary": return expenditureSummary(c, u, p);
    case "state_revenue": return stateRevenue(c, p);
    case "revenue_summary": return revenueSummary(c, p);
    case "revenue_comparison": return revenueComparison(c, p);
    case "sgfo": return sgfo(c, p);
    case "financing": { const m = ymParam(p); return { report, params: { year: m.year, month: m.month }, sections: [await financing(c, m)] }; }
    case "functional": return functional(c, u, p);
    default: return funds(c, u, report, p);
  }
}

/* ======================= daily and periodic ======================= */

const regionName = async (c: Db) => new Map((await c.query("SELECT code, name_en, name_ar, name_fr FROM governorates")).rows.map((r: any) => [r.code, r]));

/** Revenue and expenditure by region: year to date at d, at the preceding working day, and on d. */
async function byRegion(c: Db, d: string, from?: string) {
  const cal = await F.workCalendar(c, d), prev = F.previousWorkingDay(cal, d), y0 = `${d.slice(0, 4)}-01-01`, f = from ?? d;
  const rev = (await c.query(
    `SELECT COALESCE(gov, '-') AS gov, SUM(amount) FILTER (WHERE d <= $2)::float8 AS ytd, SUM(amount) FILTER (WHERE d <= $3)::float8 AS prev,
            SUM(amount) FILTER (WHERE d BETWEEN $4 AND $2)::float8 AS day, SUM(central) FILTER (WHERE d <= $2)::float8 AS central_ytd
       FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $2 GROUP BY 1`, [y0, d, prev, f])).rows;
  const exp = (await c.query(
    `SELECT COALESCE(gov, '-') AS gov, SUM(central + local) FILTER (WHERE d <= $2)::float8 AS ytd, SUM(central + local) FILTER (WHERE d <= $3)::float8 AS prev,
            SUM(central + local) FILTER (WHERE d BETWEEN $4 AND $2)::float8 AS day, SUM(central) FILTER (WHERE d <= $2)::float8 AS central_ytd
       FROM (${F.EXPENDITURE_SQL}) x WHERE d BETWEEN $1 AND $2 GROUP BY 1`, [y0, d, prev, f])).rows;
  return { prev, rev, exp };
}

async function progressive(c: Db, d: string): Promise<Section> {
  const { prev, rev, exp } = await byRegion(c, d);
  const names = await regionName(c);
  const govs = [...new Set([...rev.map((r: any) => r.gov), ...exp.map((r: any) => r.gov)])].sort();
  const rows: Row[] = govs.map(g => {
    const r = rev.find((x: any) => x.gov === g) ?? {}, e = exp.find((x: any) => x.gov === g) ?? {}, n = names.get(g);
    return { code: g === "-" ? "" : g, name_en: n?.name_en ?? "Central administration", name_ar: n?.name_ar ?? "الإدارة المركزية", name_fr: n?.name_fr ?? "Administration centrale",
      rev_ytd: money(r.ytd ?? 0), rev_prev: money(r.prev ?? 0), rev_day: money(r.day ?? 0), exp_ytd: money(e.ytd ?? 0), exp_prev: money(e.prev ?? 0), exp_day: money(e.day ?? 0) };
  });
  const sum = (k: string) => money(rows.reduce((s, r) => s + r[k], 0));
  const centralRev = money(rev.reduce((s: number, r: any) => s + Number(r.central_ytd ?? 0), 0)), centralExp = money(exp.reduce((s: number, r: any) => s + Number(r.central_ytd ?? 0), 0));
  rows.push({ _kind: "total", rev_ytd: sum("rev_ytd"), rev_prev: sum("rev_prev"), rev_day: sum("rev_day"), exp_ytd: sum("exp_ytd"), exp_prev: sum("exp_prev"), exp_day: sum("exp_day") });
  rows.push({ _kind: "note", label: "variance", rev_ytd: centralRev, exp_ytd: centralExp, variance: money(centralRev - centralExp), prev_day: prev });
  return { key: "progressive", columns: [T("code", "code"), T("name", "text"), T("rev_ytd"), T("rev_prev"), T("rev_day"), T("exp_ytd"), T("exp_prev"), T("exp_day")], rows };
}

/** One watch-list code's year to date, to the preceding working day, and between `from` and d. */
async function watchFigures(c: Db, d: string, from: string) {
  const cal = await F.workCalendar(c, d), prev = F.previousWorkingDay(cal, d), y0 = `${d.slice(0, 4)}-01-01`;
  const items = (await c.query("SELECT code, label_en FROM fiscal_watchlist ORDER BY code")).rows;
  const rows: Row[] = [];
  for (const it of items) {
    const [p, digits] = it.code.split(":");
    const like = `${digits}%`;
    const q = p === "REV"
      ? `SELECT SUM(amount) FILTER (WHERE d <= $2)::float8 AS ytd, SUM(amount) FILTER (WHERE d <= $3)::float8 AS prev, SUM(amount) FILTER (WHERE d BETWEEN $4 AND $2)::float8 AS day FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $2 AND code LIKE $5`
      : `SELECT SUM(central + local) FILTER (WHERE d <= $2)::float8 AS ytd, SUM(central + local) FILTER (WHERE d <= $3)::float8 AS prev, SUM(central + local) FILTER (WHERE d BETWEEN $4 AND $2)::float8 AS day FROM (${F.EXPENDITURE_SQL}) x WHERE d BETWEEN $1 AND $2 AND economic LIKE $5`;
    const f = (await c.query(q, [y0, d, prev, from, like])).rows[0];
    const n = p === "REV"
      ? (await c.query("SELECT name_en, name_ar, name_fr FROM revenue_codes WHERE code = $1", [digits])).rows[0] ?? (await c.query("SELECT name_en, name_ar, name_fr FROM bc_codes WHERE segment = 'ECONOMIC' AND code = $1", [digits])).rows[0]
      : (await c.query("SELECT name_en, name_ar, name_fr FROM bc_codes WHERE segment = 'ECONOMIC' AND code = $1", [digits])).rows[0] ?? (ECONOMIC_CATEGORIES[digits] ? { name_en: ECONOMIC_CATEGORIES[digits][0], name_ar: ECONOMIC_CATEGORIES[digits][1], name_fr: ECONOMIC_CATEGORIES[digits][2] } : null);
    rows.push({ kind: p, code: it.code, name_en: n?.name_en ?? it.label_en ?? it.code, name_ar: n?.name_ar ?? it.label_en ?? it.code, name_fr: n?.name_fr ?? it.label_en ?? it.code,
      ytd: money(f.ytd ?? 0), prev: money(f.prev ?? 0), day: money(f.day ?? 0) });
  }
  return rows;
}
async function watchlist(c: Db, d: string): Promise<Section> {
  const rows = await watchFigures(c, d, d);
  return { key: "watchlist", columns: [T("code", "code"), T("name", "text"), T("ytd"), T("prev"), T("day")], rows: grouped(rows, [r => ({ key: r.kind, label: { group: r.kind } })], ["ytd", "prev", "day"], false) };
}

async function tsaDirectRows(c: Db, d: string, from: string) {
  const cal = await F.workCalendar(c, d), prev = F.previousWorkingDay(cal, d), y0 = `${d.slice(0, 4)}-01-01`;
  const loans = (await F.loanReceipts(c, y0, d)).filter((l: any) => !l.direct_payment);
  const by = (term: (t: string) => boolean) => {
    const xs = loans.filter((l: any) => term(l.term ?? "LONG"));
    return { ytd: money(xs.reduce((s: number, l: any) => s + l.amount, 0)), prev: money(xs.filter((l: any) => l.d <= prev).reduce((s: number, l: any) => s + l.amount, 0)),
      day: money(xs.filter((l: any) => l.d >= from).reduce((s: number, l: any) => s + l.amount, 0)) };
  };
  const g = { ytd: await F.grantReceipts(c, y0, d), prev: await F.grantReceipts(c, y0, prev), day: await F.grantReceipts(c, from, d) };
  return [
    { item: "LOANS_ML", ...by(t => t !== "SHORT") },
    { item: "LOANS_ST", ...by(t => t === "SHORT") },
    { item: "GRANTS", ...g },
  ];
}
async function tsaDirect(c: Db, d: string): Promise<Section> {
  const rows = await tsaDirectRows(c, d, d);
  return { key: "tsa_direct", columns: [T("item", "text"), T("ytd"), T("prev"), T("day")], rows: [...rows, { _kind: "total", ytd: money(rows.reduce((s, r) => s + r.ytd, 0)), prev: money(rows.reduce((s, r) => s + r.prev, 0)), day: money(rows.reduce((s, r) => s + r.day, 0)) }] };
}

async function resources(c: Db, d: string): Promise<Section[]> {
  const year = Number(d.slice(0, 4)), y0 = `${year}-01-01`, m0 = `${d.slice(0, 7)}-01`;
  const cal = await F.workCalendar(c, d);
  const tsaStart = await F.tsaBalance(c, F.addDays(y0, -1)), tsaNow = await F.tsaBalance(c, d);
  const ytdWarrants = await F.treasuryWarrants(c, year, y0, d);
  const monthBefore = d > m0 ? await F.treasuryWarrants(c, year, m0, F.addDays(d, -1)) : 0;
  const onDay = await F.treasuryWarrants(c, year, d, d);
  // unspent warrants: on each warranted line, what was warranted by the date (warrant register, plus any amount
  // warranted before the register) less what has been paid on it
  const unspent = money((await c.query(
    `SELECT COALESCE(SUM(GREATEST(w - p, 0)), 0)::float8 AS n FROM (
       SELECT b.id,
              b.warranted - COALESCE((SELECT SUM(CASE WHEN w.kind = 'WITHDRAWAL' THEN -wl.amount ELSE wl.amount END) FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id WHERE wl.budget_line_id = b.id AND w.status = 'APPROVED'), 0)
            + COALESCE((SELECT SUM(CASE WHEN w.kind = 'WITHDRAWAL' THEN -wl.amount ELSE wl.amount END) FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id WHERE wl.budget_line_id = b.id AND w.status = 'APPROVED' AND w.decided_at::date <= $2), 0) AS w,
              COALESCE((SELECT SUM(l.debit - l.credit) FROM ledger_entries l WHERE l.budget_line_id = b.id AND l.account LIKE 'EXP:%' AND l.source <> 'year_end' AND l.value_date <= $2), 0) AS p
         FROM budget_lines b WHERE b.year = $1 AND b.warranted IS NOT NULL) x`, [year, d])).rows[0].n);
  const week = F.workingDaysEnding(cal, d, 5);
  const cats = await F.revenueCategories(c);
  const taxPrefixes = Object.entries(cats).filter(([, v]: any) => v.group === "TAX").map(([k]) => k);
  const revWeek = (await c.query(`SELECT code, SUM(central)::float8 AS central FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $2 GROUP BY 1`, [week[0], d])).rows;
  const taxWeek = money(revWeek.filter((r: any) => taxPrefixes.includes(String(r.code).slice(0, 2))).reduce((s: number, r: any) => s + r.central, 0));
  const allWeek = money(revWeek.reduce((s: number, r: any) => s + r.central, 0));
  const monthLast = F.monthEnd(year, Number(d.slice(5, 7)));
  const remaining = d < monthLast ? F.workingDaysBetween(cal, F.addDays(d, 1), monthLast) : 0;
  const plannedCash = money((await c.query(
    `SELECT COALESCE(SUM(p.cash), 0)::float8 AS n FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id WHERE b.year = $1 AND p.month = $2`, [year, Number(d.slice(5, 7))])).rows[0].n);
  const committee = money((await c.query(
    "SELECT COALESCE(SUM(amount), 0)::float8 AS n FROM revenue_forecasts WHERE year = $1 AND month = $2 AND source = 'CENTRAL_TREASURY'", [year, Number(d.slice(5, 7))])).rows[0].n);
  const avgTax = money(taxWeek / week.length), avgAll = money(allWeek / week.length);
  return [
    { key: "resources", columns: [T("item", "text"), T("amount")], rows: [
      { item: "tsa_start", amount: tsaStart }, { item: "tsa_now", amount: tsaNow }, { item: "unspent_warrants", amount: unspent },
      { item: "warrants_ytd", amount: ytdWarrants }, { item: "warrants_month", amount: monthBefore }, { item: "warrants_day", amount: onDay },
      { _kind: "total", item: "free_resources", amount: money(tsaNow - unspent) }] },
    { key: "statistics", columns: [T("item", "text"), T("amount")], rows: [
      { item: "tax_daily_avg", amount: avgTax, days: `${week[0]} … ${d}` }, { item: "tax_forecast_rest", amount: money(avgTax * remaining), days: remaining },
      { item: "rev_daily_avg", amount: avgAll, days: `${week[0]} … ${d}` }, { item: "rev_forecast_rest", amount: money(avgAll * remaining), days: remaining },
      { item: "committee_forecast_month", amount: committee }, { item: "exp_forecast_month", amount: plannedCash }] },
  ];
}

async function fiveDay(c: Db, d: string): Promise<Report> {
  const cal = await F.workCalendar(c, d);
  const days = F.workingDaysEnding(cal, d, 5), from = days[0];
  const { rev, exp } = await byRegion(c, d, from);
  const names = await regionName(c);
  const govs = [...new Set([...rev.map((r: any) => r.gov), ...exp.map((r: any) => r.gov)])].sort();
  const reg: Row[] = govs.map(g => {
    const r = rev.find((x: any) => x.gov === g) ?? {}, e = exp.find((x: any) => x.gov === g) ?? {}, n = names.get(g);
    return { code: g === "-" ? "" : g, name_en: n?.name_en ?? "Central administration", name_ar: n?.name_ar ?? "الإدارة المركزية", name_fr: n?.name_fr ?? "Administration centrale",
      rev_period: money(r.day ?? 0), rev_ytd: money(r.ytd ?? 0), exp_period: money(e.day ?? 0), exp_ytd: money(e.ytd ?? 0) };
  });
  const t = (k: string) => money(reg.reduce((s, r) => s + r[k], 0));
  reg.push({ _kind: "total", rev_period: t("rev_period"), rev_ytd: t("rev_ytd"), exp_period: t("exp_period"), exp_ytd: t("exp_ytd") });
  const watch = (await watchFigures(c, d, from)).map(r => ({ ...r, period: r.day }));
  const tsa = (await tsaDirectRows(c, d, from)).map(r => ({ ...r, period: r.day }));
  const res = await resources(c, d);
  return { report: "five_day", params: { date: d, from, days }, sections: [
    { key: "five_regions", columns: [T("code", "code"), T("name", "text"), T("rev_period"), T("rev_ytd"), T("exp_period"), T("exp_ytd")], rows: reg },
    { key: "five_watch", columns: [T("code", "code"), T("name", "text"), T("period"), T("ytd")], rows: watch },
    { key: "five_tsa", columns: [T("item", "text"), T("period"), T("ytd")], rows: tsa },
    ...res,
  ] };
}

/* ======================= monthly ======================= */

async function linesWithNames(c: Db, year: number, ministry: string | null, unit: string | null) {
  return (await c.query(
    `SELECT b.id, b.ministry_id, b.spending_unit_id, b.fund, b.economic, b.functional, b.programme, b.currency, b.allotment::float8 AS allotment,
            b.name_en, b.name_ar, b.name_fr, su.name_en AS unit_en, su.name_ar AS unit_ar, su.name_fr AS unit_fr, su.governorate,
            mo.name_en AS ministry_en, mo.name_ar AS ministry_ar, mo.name_fr AS ministry_fr,
            fn.name_en AS function_en, fn.name_ar AS function_ar, fn.name_fr AS function_fr,
            pg.name_en AS programme_en, pg.name_ar AS programme_ar, pg.name_fr AS programme_fr, pg.parent_code AS programme_parent
       FROM budget_lines b JOIN orgs su ON su.id = b.spending_unit_id JOIN orgs mo ON mo.id = b.ministry_id
       LEFT JOIN bc_codes fn ON fn.segment = 'FUNCTIONAL' AND fn.code = b.functional LEFT JOIN bc_codes pg ON pg.segment = 'PROGRAMME' AND pg.code = b.programme
      WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) AND ($3::text IS NULL OR b.spending_unit_id = $3)
      ORDER BY b.spending_unit_id, b.functional, b.programme, b.economic`, [year, ministry, unit])).rows;
}
const L = (prefix: string, r: any) => ({ name_en: r[`${prefix}_en`], name_ar: r[`${prefix}_ar`], name_fr: r[`${prefix}_fr`] });

async function expenditureSummary(c: Db, u: AuthUser, p: P): Promise<Report> {
  const m = ymParam(p), sc = await scopeOf(c, u);
  const ministry = sc.ministry ?? (p.ministry || null), unit = sc.unit ?? (p.unit || null);
  const lines = await linesWithNames(c, m.year, ministry, unit);
  const allocYtd = await F.allocations(c, m.year, m.from, m.to), allocMonth = await F.allocations(c, m.year, m.mFrom, m.to);
  const paidYtd = await F.paidByLine(c, m.from, m.to), paidMonth = await F.paidByLine(c, m.mFrom, m.to);
  const com = await F.commitmentsByLine(c, m.year, m.from, m.to);
  const { apportionment } = await import("../budget/apportion.service.js");
  const warr = new Map((await c.query(
    `SELECT wl.budget_line_id AS line, SUM(CASE WHEN w.kind = 'WITHDRAWAL' THEN -wl.amount ELSE wl.amount END)::float8 AS n FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id
      WHERE w.status = 'APPROVED' AND w.year = $1 AND w.decided_at::date <= $2 GROUP BY 1`, [m.year, m.to])).rows.map((r: any) => [r.line, money(r.n)]));
  const rows: Row[] = [];
  for (const l of lines) {
    const months = await apportionment(c, l.id);
    const a = F.allocOf(allocYtd, l.id), am = F.allocOf(allocMonth, l.id);
    const paid = paidYtd.get(l.id) ?? 0, out = com.get(l.id)?.outstanding ?? 0;
    rows.push({ code: l.id, economic: l.economic, name_en: l.name_en, name_ar: l.name_ar, name_fr: l.name_fr, l,
      plan: money(l.allotment), plan_ytd: money(months.slice(0, m.month).reduce((s, x) => s + Number(x), 0)), warrants: warr.get(l.id) ?? 0,
      auth_ytd: a.auth, auth_month: am.auth, recovery_ytd: a.rec, offset_ytd: a.off, total_ytd: a.net,
      paid_ytd: paid, paid_month: paidMonth.get(l.id) ?? 0, outstanding: out, unspent: money(a.net - paid - out) });
  }
  const sum = ["plan", "plan_ytd", "warrants", "auth_ytd", "auth_month", "recovery_ytd", "offset_ytd", "total_ytd", "paid_ytd", "paid_month", "outstanding", "unspent"];
  const g = grouped(rows, [
    r => ({ key: r.l.spending_unit_id, label: { level: "unit", code: r.l.spending_unit_id, ...L("unit", r.l) } }),
    r => ({ key: r.l.functional, label: { level: "function", code: r.l.functional, ...L("function", r.l) } }),
    r => ({ key: r.l.programme_parent ?? r.l.programme, label: { level: "programme", code: r.l.programme_parent ?? r.l.programme, ...L("programme", r.l) } }),
    ...(lines.some((l: any) => l.programme_parent) ? [(r: Row) => ({ key: r.l.programme, label: { level: "subprogramme", code: r.l.programme, ...L("programme", r.l) } })] : []),
  ], sum).map(({ l, ...r }) => r);
  return { report: "expenditure_summary", params: { year: m.year, month: m.month, ministry, unit }, sections: [{ key: "expenditure_summary",
    columns: [T("code", "code"), T("name", "text"), ...sum.map(k => T(k))], rows: g }] };
}

/** Plans of a year by revenue code: original (first version) and current, with the months of the current one. */
async function plansOf(c: Db, year: number) {
  const rows = (await c.query(
    `SELECT revenue_code AS code, version, current, annual::float8 AS annual, months FROM revenue_plans WHERE year = $1 AND governorate IS NULL ORDER BY revenue_code, version`, [year])).rows;
  const out = new Map<string, { original: number; current: number; months: number[] }>();
  for (const r of rows) {
    const months = (Array.isArray(r.months) ? r.months : String(r.months ?? "").replace(/[{}]/g, "").split(",").filter(Boolean)).map(Number);
    const e = out.get(r.code) ?? { original: money(r.annual), current: money(r.annual), months };
    if (r.current) { e.current = money(r.annual); e.months = months; }
    out.set(r.code, e);
  }
  return out;
}
async function localShare(c: Db, code: string, date: string) {
  const { getRule } = await import("../rules/rules.service.js");
  const budget = (await c.query("SELECT budget FROM revenue_codes WHERE code = $1", [code])).rows[0]?.budget;
  if (budget === "CENTRAL") return 0;
  if (budget === "LOCAL") return 1;
  return Number((await getRule("REVENUE_SHARING", [code], date, c))?.governorateShare ?? 0);
}

async function revenueCodes(c: Db) {
  return (await c.query("SELECT code, name_en, name_ar, name_fr, active, unclassified FROM revenue_codes ORDER BY code")).rows;
}

async function stateRevenue(c: Db, p: P): Promise<Report> {
  const m = ymParam(p);
  const plans = await plansOf(c, m.year);
  const f = (await c.query(
    `SELECT code, SUM(central) FILTER (WHERE d >= $2)::float8 AS c_m, SUM(local) FILTER (WHERE d >= $2)::float8 AS l_m, SUM(central)::float8 AS c_y, SUM(local)::float8 AS l_y
       FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $3 GROUP BY 1`, [m.from, m.mFrom, m.to])).rows;
  const cats = await F.revenueCategories(c);
  const rows: Row[] = [];
  for (const rc of await revenueCodes(c)) {
    const pl = plans.get(rc.code), x = f.find((r: any) => r.code === rc.code);
    if (!pl && !x) continue;
    const share = await localShare(c, rc.code, m.to);
    const plan = pl?.current ?? 0, ytdPlan = money((pl?.months ?? []).slice(0, m.month).reduce((s, v) => s + v, 0));
    const c_y = money(x?.c_y ?? 0), l_y = money(x?.l_y ?? 0);
    rows.push({ code: rc.code, name_en: rc.name_en, name_ar: rc.name_ar, name_fr: rc.name_fr, cat: rc.code.slice(0, 2),
      plan_central: money(plan * (1 - share)), plan_local: money(plan * share), plan_total: plan, plan_ytd: ytdPlan,
      month_central: money(x?.c_m ?? 0), month_local: money(x?.l_m ?? 0), month_total: money((x?.c_m ?? 0) + (x?.l_m ?? 0)),
      ytd_central: c_y, ytd_local: l_y, ytd_total: money(c_y + l_y), variance: money(c_y + l_y - ytdPlan) });
  }
  const sum = ["plan_central", "plan_local", "plan_total", "plan_ytd", "month_central", "month_local", "month_total", "ytd_central", "ytd_local", "ytd_total", "variance"];
  return { report: "state_revenue", params: { year: m.year, month: m.month }, sections: [{ key: "state_revenue", columns: [T("code", "code"), T("name", "text"), ...sum.map(k => T(k))],
    rows: grouped(rows, [r => ({ key: r.cat, label: { code: r.cat, name_en: cats[r.cat]?.name_en ?? r.cat, name_ar: cats[r.cat]?.name_ar ?? r.cat, name_fr: cats[r.cat]?.name_fr ?? r.cat } })], sum) }] };
}

async function revenueSummary(c: Db, p: P): Promise<Report> {
  const m = ymParam(p);
  const plans = await plansOf(c, m.year);
  const f = (await c.query(
    `SELECT code,
            SUM(amount) FILTER (WHERE d >= $2 AND NOT refund AND amount > 0)::float8 AS coll_m, -SUM(amount) FILTER (WHERE d >= $2 AND (refund OR amount < 0))::float8 AS ref_m,
            SUM(amount) FILTER (WHERE NOT refund AND amount > 0)::float8 AS coll_y, -SUM(amount) FILTER (WHERE refund OR amount < 0)::float8 AS ref_y
       FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $3 GROUP BY 1`, [m.from, m.mFrom, m.to])).rows;
  const cats = await F.revenueCategories(c);
  const rows: Row[] = [];
  for (const rc of await revenueCodes(c)) {
    const pl = plans.get(rc.code), x = f.find((r: any) => r.code === rc.code);
    if (!pl && !x) continue;
    const ytdPlan = money((pl?.months ?? []).slice(0, m.month).reduce((s, v) => s + v, 0));
    const cm = money(x?.coll_m ?? 0), rm = money(x?.ref_m ?? 0), cy = money(x?.coll_y ?? 0), ry = money(x?.ref_y ?? 0);
    rows.push({ code: rc.code, name_en: rc.name_en, name_ar: rc.name_ar, name_fr: rc.name_fr, cat: rc.code.slice(0, 2),
      annual: pl?.current ?? 0, approved: pl?.original ?? 0, revised: pl?.current ?? 0, plan_ytd: ytdPlan,
      coll_month: cm, refunds_month: rm, net_month: money(cm - rm), coll_ytd: cy, refunds_ytd: ry, net_ytd: money(cy - ry), variance: money(cy - ry - ytdPlan) });
  }
  const sum = ["annual", "approved", "revised", "plan_ytd", "coll_month", "refunds_month", "net_month", "coll_ytd", "refunds_ytd", "net_ytd", "variance"];
  return { report: "revenue_summary", params: { year: m.year, month: m.month }, sections: [{ key: "revenue_summary", columns: [T("code", "code"), T("name", "text"), ...sum.map(k => T(k))],
    rows: grouped(rows, [r => ({ key: r.cat, label: { code: r.cat, name_en: cats[r.cat]?.name_en ?? r.cat, name_ar: cats[r.cat]?.name_ar ?? r.cat, name_fr: cats[r.cat]?.name_fr ?? r.cat } })], sum) }] };
}

/** Net revenue of a month against the same month of the previous year; codes that changed (renamed, split, merged or excluded) are paired through the code maps. */
async function revenueComparison(c: Db, p: P): Promise<Report> {
  const m = ymParam(p);
  const used = new Set<string>();
  const scope = ["central", "local", "state"].includes(p.scope ?? "") ? p.scope! : "state";
  const col = scope === "central" ? "central" : scope === "local" ? "local" : "central + local";
  const py = m.year - 1, pFrom = `${py}-${F.pad2(m.month)}-01`, pTo = F.monthEnd(py, m.month);
  const cur = new Map((await c.query(`SELECT code, SUM(${col})::float8 AS n FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $2 GROUP BY 1`, [m.mFrom, m.to])).rows.map((r: any) => [r.code, money(r.n)]));
  const prev = new Map((await c.query(`SELECT code, SUM(${col})::float8 AS n FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $2 GROUP BY 1`, [pFrom, pTo])).rows.map((r: any) => [r.code, money(r.n)]));
  const map = (await c.query("SELECT code, previous_code, share::float8 AS share FROM code_maps WHERE segment = 'REVENUE' AND year = $1", [m.year])).rows;
  for (const x of map) if (!x.code) used.add(x.previous_code); // excluded from the comparison
  const codes = await revenueCodes(c);
  const rows: Row[] = [];
  for (const rc of codes) {
    const mine = map.filter((x: any) => x.code === rc.code);
    const olds = mine.map((x: any) => x.previous_code);
    const pairs: [string, number][] = mine.length ? mine.map((x: any) => [x.previous_code, x.share]) : (map.some((x: any) => x.previous_code === rc.code) ? [] : [[rc.code, 1]]);
    const prevAmt = money(pairs.reduce((s: number, [k, sh]) => s + (prev.get(k) ?? 0) * sh, 0));
    pairs.forEach(([k]) => used.add(k));
    const now = cur.get(rc.code) ?? 0;
    if (!now && !prevAmt) continue;
    rows.push({ code: rc.code, previous_code: olds.length ? olds.join(", ") : rc.code, name_en: rc.name_en, name_ar: rc.name_ar, name_fr: rc.name_fr, mapped: olds.length > 0,
      current: now, previous: prevAmt, change: money(now - prevAmt), change_pct: prevAmt ? Math.round((now - prevAmt) / Math.abs(prevAmt) * 1000) / 10 : null });
  }
  for (const [k, v] of prev) if (!used.has(k) && !rows.some(r => r.code === k) && v) {
    const rc = codes.find((x: any) => x.code === k);
    rows.push({ code: "", previous_code: k, name_en: rc?.name_en ?? k, name_ar: rc?.name_ar ?? k, name_fr: rc?.name_fr ?? k, current: 0, previous: v, change: -v, change_pct: -100 });
  }
  const t = (k: string) => money(rows.reduce((s, r) => s + r[k], 0));
  rows.push({ _kind: "total", current: t("current"), previous: t("previous"), change: t("change"), change_pct: t("previous") ? Math.round(t("change") / Math.abs(t("previous")) * 1000) / 10 : null });
  return { report: "revenue_comparison", params: { year: m.year, month: m.month, scope, previousYear: py }, sections: [{ key: "revenue_comparison",
    columns: [T("code", "code"), T("previous_code", "code"), T("name", "text"), T("current"), T("previous"), T("change"), T("change_pct", "pct")], rows }] };
}

/**
 * Financing of the deficit for a month and the year to date, from the ledger: new borrowing (credits to the loan
 * accounts) by lender category, repayment of state debts (debits to them, and budget payments on economic
 * codes 33), net lending (codes 32 and loans granted), the increase in amounts held for others (governorate
 * shares, deposits), and the change in the TSA and in other cash accounts. Balances brought over from the
 * legacy system are not flows.
 */
async function financing(c: Db, m: { year: number; month: number; from: string; mFrom: string; to: string }): Promise<Section> {
  const { getRule } = await import("../rules/rules.service.js");
  const scheme = await getRule("FINANCING_SCHEME", [], m.to, c);
  const inst = new Map((await c.query(
    "SELECT i.borrower_no, i.kind, i.residency, i.lender_code, l.kind AS lender_kind FROM debt_instruments i LEFT JOIN debt_lenders l ON l.code = i.lender_code")).rows.map((r: any) => [r.borrower_no, r]));
  const FLOW = `l.value_date BETWEEN $1 AND $3 AND l.source NOT IN ('year_end','opening_balance')`;
  const sums = async (where: string, expr: string) => (await c.query(
    `SELECT split_part(l.account, ':', 2) AS k, SUM(${expr}) FILTER (WHERE l.value_date >= $2)::float8 AS month, SUM(${expr})::float8 AS ytd
       FROM ledger_entries l WHERE ${FLOW} AND ${where} GROUP BY 1`, [m.from, m.mFrom, m.to])).rows;
  const borrowed = await sums("l.account LIKE 'DEBT:%'", "l.credit"), repaid = await sums("l.account LIKE 'DEBT:%'", "l.debit");
  const rows: Row[] = [];
  let tm = 0, ty = 0;
  for (const [side, cats] of F.FINANCING_ROWS) {
    const sm = { month: 0, ytd: 0 }, kids: Row[] = [];
    for (const cat of cats) {
      const xs = borrowed.filter((b: any) => F.financingCategory(scheme, inst.get(b.k) ?? { kind: "BUDGET_LOAN", residency: "DOMESTIC", lender_code: null, lender_kind: null }) === cat);
      const r = { item: cat, month: money(xs.reduce((s: number, x: any) => s + Number(x.month ?? 0), 0)), ytd: money(xs.reduce((s: number, x: any) => s + Number(x.ytd ?? 0), 0)) };
      sm.month = money(sm.month + r.month); sm.ytd = money(sm.ytd + r.ytd); kids.push(r);
    }
    rows.push({ _kind: "group", item: side, ...sm }, ...kids, { _kind: "subtotal", item: side, ...sm });
    tm += sm.month; ty += sm.ytd;
  }
  const one = async (where: string, expr: string) => { const r = (await c.query(
    `SELECT COALESCE(SUM(${expr}) FILTER (WHERE l.value_date >= $2), 0)::float8 AS month, COALESCE(SUM(${expr}), 0)::float8 AS ytd FROM ledger_entries l WHERE ${FLOW} AND ${where}`, [m.from, m.mFrom, m.to])).rows[0]; return { month: money(r.month), ytd: money(r.ytd) }; };
  const budgetRepay = await one("l.account LIKE 'EXP:33%'", "l.debit - l.credit");
  const rep = { month: money(repaid.reduce((s: number, x: any) => s + Number(x.month ?? 0), 0) + budgetRepay.month), ytd: money(repaid.reduce((s: number, x: any) => s + Number(x.ytd ?? 0), 0) + budgetRepay.ytd) };
  const lending = await one("(l.account LIKE 'EXP:32%' OR l.account LIKE 'LOAN:%')", "l.debit - l.credit");
  const held = await one("(l.account LIKE 'GOV:%' OR l.account LIKE 'DEP:%')", "l.credit - l.debit");
  const TSA = `(l.account LIKE 'CC:%' OR l.account IN (SELECT 'BANK:' || id FROM bank_accounts WHERE kind IN ('TSA_MAIN','TSA_SUB')))`;
  const tsa = await one(TSA, "l.debit - l.credit");
  const cash = await one(`l.account LIKE 'BANK:%' AND NOT ${TSA}`, "l.debit - l.credit");
  rows.push({ item: "REPAYMENT", month: -rep.month, ytd: -rep.ytd });
  rows.push({ item: "NET_LENDING", month: -lending.month, ytd: -lending.ytd });
  rows.push({ item: "HELD_FOR_OTHERS", month: held.month, ytd: held.ytd });
  // a fall in the TSA finances the deficit, a rise uses financing
  const tsa0 = await F.tsaBalance(c, F.addDays(m.from, -1)), tsaM0 = await F.tsaBalance(c, F.addDays(m.mFrom, -1)), tsaE = await F.tsaBalance(c, m.to);
  rows.push({ item: "TSA_CHANGE", month: -tsa.month, ytd: -tsa.ytd, tsa_start_month: tsaM0, tsa_start_year: tsa0, tsa_end: tsaE });
  rows.push({ item: "OTHER_CASH_CHANGE", month: -cash.month, ytd: -cash.ytd });
  rows.push({ _kind: "total", item: "FINANCING_TOTAL", month: money(tm - rep.month - lending.month + held.month - tsa.month - cash.month), ytd: money(ty - rep.ytd - lending.ytd + held.ytd - tsa.ytd - cash.ytd) });
  return { key: "financing", columns: [T("item", "text"), T("month"), T("ytd")], rows };
}

/** Statement of government financial operations for a month, from the ledger: revenue, expense, balance, financing. */
async function sgfo(c: Db, p: P): Promise<Report> {
  const m = ymParam(p);
  const cats = await F.revenueCategories(c);
  const FLOW = `l.value_date BETWEEN $1 AND $3 AND l.source NOT IN ('year_end','opening_balance')`;
  const rev = (await c.query(`SELECT substr(split_part(l.account, ':', 2), 1, 2) AS cat, SUM(l.credit - l.debit) FILTER (WHERE l.value_date >= $2)::float8 AS month, SUM(l.credit - l.debit)::float8 AS ytd
                                FROM ledger_entries l WHERE ${FLOW} AND l.account LIKE 'REV:%' GROUP BY 1 ORDER BY 1`, [m.from, m.mFrom, m.to])).rows;
  const exp = (await c.query(`SELECT substr(split_part(l.account, ':', 2), 1, 2) AS cat, SUM(l.debit - l.credit) FILTER (WHERE l.value_date >= $2)::float8 AS month, SUM(l.debit - l.credit)::float8 AS ytd
                                FROM ledger_entries l WHERE ${FLOW} AND l.account LIKE 'EXP:%' GROUP BY 1 ORDER BY 1`, [m.from, m.mFrom, m.to])).rows;
  const R: Row[] = rev.map((r: any) => ({ item: r.cat, name_en: cats[r.cat]?.name_en ?? r.cat, name_ar: cats[r.cat]?.name_ar ?? r.cat, name_fr: cats[r.cat]?.name_fr ?? r.cat, month: money(r.month ?? 0), ytd: money(r.ytd ?? 0) }));
  const revT = { month: money(R.reduce((s, r) => s + r.month, 0)), ytd: money(R.reduce((s, r) => s + r.ytd, 0)) };
  const E: Row[] = exp.filter((r: any) => !/^3[23]/.test(r.cat)).map((r: any) => { const n = ECONOMIC_CATEGORIES[r.cat]; return { item: r.cat, name_en: n?.[0] ?? r.cat, name_ar: n?.[1] ?? r.cat, name_fr: n?.[2] ?? r.cat, month: money(r.month ?? 0), ytd: money(r.ytd ?? 0) }; });
  const expense = E.filter(r => r.item.startsWith("2")), nfa = E.filter(r => !r.item.startsWith("2"));
  const sum = (xs: Row[], k: string) => money(xs.reduce((s, r) => s + r[k], 0));
  const balM = money(revT.month - sum(expense, "month") - sum(nfa, "month")), balY = money(revT.ytd - sum(expense, "ytd") - sum(nfa, "ytd"));
  const fin = await financing(c, m);
  const finTotal = fin.rows.find(r => r.item === "FINANCING_TOTAL")!;
  return { report: "sgfo", params: { year: m.year, month: m.month }, sections: [
    { key: "sgfo_revenue", columns: [T("item", "code"), T("name", "text"), T("month"), T("ytd")], rows: [...R, { _kind: "total", item: "REVENUE_TOTAL", ...revT }] },
    { key: "sgfo_expense", columns: [T("item", "code"), T("name", "text"), T("month"), T("ytd")], rows: [
      { _kind: "group", item: "EXPENSE" }, ...expense, { _kind: "subtotal", item: "EXPENSE", month: sum(expense, "month"), ytd: sum(expense, "ytd") },
      { _kind: "group", item: "NFA" }, ...nfa, { _kind: "subtotal", item: "NFA", month: sum(nfa, "month"), ytd: sum(nfa, "ytd") },
      { _kind: "total", item: "BALANCE", month: balM, ytd: balY }] },
    fin,
    { key: "sgfo_check", columns: [T("item", "text"), T("month"), T("ytd")], rows: [
      { item: "BALANCE", month: balM, ytd: balY }, { item: "FINANCING_TOTAL", month: finTotal.month, ytd: finTotal.ytd },
      { _kind: "total", item: "DISCREPANCY", month: money(balM + finTotal.month), ytd: money(balY + finTotal.ytd) }] },
  ], notes: ["sgfo_basis"] };
}

/** Budget, commitments and payments by function (COFOG division) and sub-function (group). */
async function functional(c: Db, u: AuthUser, p: P): Promise<Report> {
  const m = ymParam(p), sc = await scopeOf(c, u);
  const lines = await linesWithNames(c, m.year, sc.ministry ?? (p.ministry || null), sc.unit);
  const paid = await F.paidByLine(c, m.from, m.to), paidM = await F.paidByLine(c, m.mFrom, m.to), com = await F.commitmentsByLine(c, m.year, m.from, m.to);
  const rows: Row[] = lines.map((l: any) => {
    const g = `${l.functional.slice(0, 2)}.${l.functional.slice(2, 3)}`, div = l.functional.slice(0, 2);
    const cg = cofogCode(g), cd = cofogCode(div);
    return { code: l.id, name_en: l.name_en, name_ar: l.name_ar, name_fr: l.name_fr, div, divName: cd, grp: g, grpName: cg,
      budget: money(l.allotment), committed: com.get(l.id)?.made ?? 0, outstanding: com.get(l.id)?.outstanding ?? 0, paid_month: paidM.get(l.id) ?? 0, paid_ytd: paid.get(l.id) ?? 0 };
  });
  const sum = ["budget", "committed", "outstanding", "paid_month", "paid_ytd"];
  const lab = (code: string, n: any) => ({ code, name_en: n?.en ?? code, name_ar: n?.ar ?? code, name_fr: n?.fr ?? code });
  return { report: "functional", params: { year: m.year, month: m.month }, sections: [{ key: "functional", columns: [T("code", "code"), T("name", "text"), ...sum.map(k => T(k))],
    rows: grouped(rows, [r => ({ key: r.div, label: lab(r.div, r.divName) }), r => ({ key: r.grp, label: lab(r.grp, r.grpName) })], sum).map(({ divName, grpName, ...r }) => r) }] };
}

/* ---------------- the watch list ---------------- */

export async function listWatch(u: AuthUser) {
  if (!CENTRAL.includes(u.role)) throw forbidden();
  return (await db().query("SELECT w.code, w.label_en, w.added_at, u.username AS added_by FROM fiscal_watchlist w JOIN users u ON u.id = w.added_by ORDER BY w.code")).rows;
}
export async function addWatch(u: AuthUser, body: { code?: string }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const code = String(body?.code ?? "").trim().toUpperCase();
  if (!/^(REV|EXP):\d{2,8}$/.test(code)) throw badRequest("fiscal.invalid_watch_code");
  const c = db(), [p, d] = code.split(":");
  const known = p === "REV" ? (await c.query("SELECT 1 FROM revenue_codes WHERE code LIKE $1 LIMIT 1", [`${d}%`])).rows[0] : (await c.query("SELECT 1 FROM budget_lines WHERE economic LIKE $1 LIMIT 1", [`${d}%`])).rows[0];
  if (!known) throw badRequest("fiscal.unknown_watch_code", { code });
  await c.query("INSERT INTO fiscal_watchlist (code, added_by) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING", [code, u.id]);
  const { audit } = await import("../audit/audit.service.js");
  await audit(c, { actor: u.username, action: "fiscal.watch_add", entity: "fiscal_watchlist", entityId: code, data: {} });
  return { code };
}
export async function removeWatch(u: AuthUser, code: string) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const c = db();
  await c.query("DELETE FROM fiscal_watchlist WHERE code = $1", [code]);
  const { audit } = await import("../audit/audit.service.js");
  await audit(c, { actor: u.username, action: "fiscal.watch_remove", entity: "fiscal_watchlist", entityId: code, data: {} });
  return { code, removed: true };
}

/* ---------------- revenue code correspondence ---------------- */

export async function listCodeMap(u: AuthUser, y?: any) {
  if (!REV_ROLES.includes(u.role)) throw forbidden();
  const year = Number(y ?? new Date().getFullYear());
  return (await db().query(
    `SELECT m.year, m.code, c.name_en, c.name_ar, c.name_fr, m.previous_code, p.name_en AS previous_en, p.name_ar AS previous_ar, p.name_fr AS previous_fr, m.kind, m.share::float8 AS share, m.note
       FROM code_maps m LEFT JOIN revenue_codes c ON c.code = m.code LEFT JOIN revenue_codes p ON p.code = m.previous_code WHERE m.segment = 'REVENUE' AND m.year = $1 ORDER BY m.code NULLS LAST, m.previous_code`, [year])).rows;
}
export async function addCodeMap(u: AuthUser, body: { year?: number; code?: string; previousCode?: string; note?: string }) {
  if (!["REVENUE_OFFICER", "BUDGET_DIRECTOR", "ADMIN"].includes(u.role)) throw forbidden();
  const year = Number(body?.year ?? new Date().getFullYear());
  const c = db();
  for (const k of [body?.code, body?.previousCode]) if (!(await c.query("SELECT 1 FROM revenue_codes WHERE code = $1", [k])).rows[0]) throw badRequest("fiscal.unknown_revenue_code", { code: k });
  await c.query("INSERT INTO code_maps (segment, year, code, previous_code, kind, note, created_by) VALUES ('REVENUE',$1,$2,$3,'RENAMED',$4,$5) ON CONFLICT DO NOTHING", [year, body.code, body.previousCode, body?.note ?? null, u.username]);
  const { audit } = await import("../audit/audit.service.js");
  await audit(c, { actor: u.username, action: "fiscal.code_map_add", entity: "code_maps", entityId: `${year}:${body.code}`, data: { previous: body.previousCode } });
  return { year, code: body.code, previousCode: body.previousCode };
}

/** Rows of a report section for downloads: headings and totals keep their label. */
export function flatRows(s: Section, lang = "en") {
  return s.rows.map(r => {
    const name = r[`name_${lang}`] ?? r.name_en ?? "";
    return { ...r, name, kind: r._kind ?? "", level: r._level ?? "" };
  });
}

/** Spending units a user may report on: those of the user's ministry, the user's own, or all. */
export async function listUnits(u: AuthUser) {
  if (!FUNDS_ROLES.includes(u.role) && !["PROCUREMENT_OFFICER"].includes(u.role)) throw forbidden();
  const c = db(), sc = await scopeOf(c, u);
  return (await c.query(
    `SELECT id, parent_id AS ministry_id, name_en, name_ar, name_fr, governorate FROM orgs WHERE kind = 'SPENDING_UNIT'
        AND ($1::text IS NULL OR parent_id = $1) AND ($2::text IS NULL OR id = $2) ORDER BY id`, [sc.ministry, sc.unit])).rows;
}
