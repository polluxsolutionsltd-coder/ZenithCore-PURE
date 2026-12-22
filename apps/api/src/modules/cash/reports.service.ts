/**
 * FP 5.4 – cash management reports, each on screen, as a file or as a hard copy (PDF/A).
 *
 *  revenue_forecast     5.4.1  annual estimate and monthly forecasts by revenue classification, sub-totals by sub-class, class, category
 *  funds_requirement    5.4.3  monthly funds requirement by budget classification for each ministry
 *  cash_requirement     5.4.5  monthly cash requirement by budget classification for each ministry
 *  financial_position   5.4.6  forecasted receipts (Treasury Committee) by revenue category against planned expenditure by economic category
 *  cash_availability    5.4.7  per bank account: opening balance, dedicated receipts, projected loan receipts, projected payments, cash available
 *  bank_month           5.4.8  per bank account: opening balance, daily deposits and withdrawals, closing balance
 *  bank_year            5.4.9  per bank account: opening balance, monthly deposits and withdrawals, closing balance
 *  unspent_summary      5.4.11 unspent expenditure limits by economic classification, with grand total
 *  unspent_detail       5.4.12 unspent expenditure limits by institution and economic classification, sub-totals and grand total
 *  daily_withdrawals    5.4.13 budget withdrawals (payments) day by day in the month, progressive, by governorate
 *  ytd_receipts         5.4.14 year to date: tax, non-tax, capital and financing receipts and budget withdrawals, by governorate
 */
import { db, type Db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { getRule } from "../rules/rules.service.js";
import { fxRate } from "../currency/currency.service.js";
import { lineAvailability } from "../budget/budget.service.js";
import { bankBalance } from "./plans.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const thisYear = () => new Date().getFullYear();
const READERS = ["TREASURY_HQ", "BUDGET_DIRECTOR", "AUDITOR", "ADMIN", "TOP_MANAGEMENT", "ACCOUNTANT", "MINISTRY_APPROVER", "REGIONAL_TREASURY", "REVENUE_OFFICER"];
export const CASH_REPORTS = ["revenue_forecast", "funds_requirement", "cash_requirement", "financial_position", "cash_availability", "bank_month", "bank_year",
  "unspent_summary", "unspent_detail", "daily_withdrawals", "ytd_receipts"] as const;
const M = Array.from({ length: 12 }, (_, i) => `m${i + 1}`);

/** GFSM 2014 categories of the economic code (2 digits): expense (2x) and transactions in assets and liabilities (3x). */
export const ECONOMIC_CATEGORIES: Record<string, [string, string, string]> = {
  "21": ["Compensation of employees", "تعويضات العاملين", "Rémunération des salariés"],
  "22": ["Use of goods and services", "استخدام السلع والخدمات", "Utilisation de biens et services"],
  "23": ["Consumption of fixed capital", "استهلاك رأس المال الثابت", "Consommation de capital fixe"],
  "24": ["Interest", "الفوائد", "Intérêts"],
  "25": ["Subsidies", "الإعانات", "Subventions"],
  "26": ["Grants", "المنح", "Dons"],
  "27": ["Social benefits", "المنافع الاجتماعية", "Prestations sociales"],
  "28": ["Other expense", "مصروفات أخرى", "Autres charges"],
  "31": ["Non-financial assets", "الأصول غير المالية", "Actifs non financiers"],
  "32": ["Financial assets (lending)", "الأصول المالية (الإقراض)", "Actifs financiers (prêts)"],
  "33": ["Liabilities (repayment of principal)", "الخصوم (سداد أصل الدين)", "Passifs (remboursement du principal)"],
};

type Params = { year?: any; month?: any; source?: string; ministryId?: string; regions?: string; lang?: string };
type Report = { report: string; year: number; month?: number; columns: string[]; rows: any[]; meta?: any };

const nm = (row: any, lang?: string) => lang === "ar" ? row.name_ar : lang === "fr" ? row.name_fr : row.name_en;

async function revenueCategories(c: Db): Promise<Record<string, { group: string; name_en: string; name_ar: string; name_fr: string }>> {
  return (await getRule("REVENUE_CATEGORIES", [], undefined, c))?.categories ?? {};
}

export async function cashReport(u: AuthUser, report: string, p: Params): Promise<Report> {
  if (!READERS.includes(u.role)) throw forbidden();
  if (!(CASH_REPORTS as readonly string[]).includes(report)) throw badRequest("cashrep.unknown_report");
  const year = Number(p.year ?? thisYear());
  if (!Number.isInteger(year) || year < 2000 || year > thisYear() + 1) throw badRequest("yearend.invalid_year");
  const month = Number(p.month ?? (year === thisYear() ? new Date().getMonth() + 1 : 12));
  if (!(month >= 1 && month <= 12)) throw badRequest("cashrep.invalid_month");
  const ministry = u.role === "MINISTRY_APPROVER" ? u.orgId : p.ministryId || null;
  const c = db();
  switch (report) {
    case "revenue_forecast": return revenueForecast(c, year, p.source ?? "CENTRAL_TREASURY", p.lang);
    case "funds_requirement": case "cash_requirement": return requirement(c, year, ministry, report === "funds_requirement" ? "funds" : "cash", report, p.lang);
    case "financial_position": return financialPosition(c, year, month, p.source ?? "CENTRAL_TREASURY", p.lang);
    case "cash_availability": return cashAvailability(c, year, month, p.source ?? "CENTRAL_TREASURY", p.lang);
    case "bank_month": return bankMonth(c, year, month, p.lang);
    case "bank_year": return bankYear(c, year, p.lang);
    case "unspent_summary": case "unspent_detail": return unspent(c, year, ministry, report, p.lang);
    case "daily_withdrawals": return dailyWithdrawals(c, year, month, p.regions, p.lang);
    default: return ytdReceipts(c, year, month, p.regions, p.lang);
  }
}

/* 5.4.1 */
async function revenueForecast(c: Db, year: number, source: string, lang?: string): Promise<Report> {
  const f = (await c.query(
    `SELECT f.revenue_code AS code, r.name_en, r.name_ar, r.name_fr, f.month, SUM(f.amount)::float8 AS amount
       FROM revenue_forecasts f JOIN revenue_codes r ON r.code = f.revenue_code WHERE f.year = $1 AND f.source = $2 GROUP BY 1, 2, 3, 4, 5`, [year, source])).rows;
  const est = (await c.query("SELECT revenue_code AS code, SUM(annual)::float8 AS annual FROM revenue_plans WHERE year = $1 AND current AND governorate IS NULL GROUP BY 1", [year])).rows;
  const cats = await revenueCategories(c);
  const codes = [...new Set(f.map((r: any) => r.code))].sort();
  const leaf = codes.map(code => {
    const rs = f.filter((r: any) => r.code === code);
    const row: any = { level: "code", code, name: nm(rs[0], lang), estimate: money(est.find((e: any) => e.code === code)?.annual ?? rs.reduce((s: number, r: any) => s + r.amount, 0)) };
    M.forEach((k, i) => row[k] = money(rs.find((r: any) => r.month === i + 1)?.amount ?? 0));
    row.total = money(M.reduce((s, k) => s + row[k], 0));
    return row;
  });
  const sum = (rows: any[], extra: any) => { const r: any = { ...extra, estimate: money(rows.reduce((s, x) => s + x.estimate, 0)) }; for (const k of [...M, "total"]) r[k] = money(rows.reduce((s, x) => s + x[k], 0)); return r; };
  const out: any[] = [];
  for (const cat of [...new Set(leaf.map(r => r.code.slice(0, 2)))]) {
    const inCat = leaf.filter(r => r.code.startsWith(cat));
    for (const cls of [...new Set(inCat.map(r => r.code.slice(0, 3)))]) {
      const inCls = inCat.filter(r => r.code.startsWith(cls));
      for (const sub of [...new Set(inCls.map(r => r.code.slice(0, 4)))]) {
        const inSub = inCls.filter(r => r.code.startsWith(sub));
        out.push(...inSub);
        if (inSub.some(r => r.code.length > 4)) out.push(sum(inSub, { level: "subclass", code: sub, name: "" }));
      }
      out.push(sum(inCls, { level: "class", code: cls, name: "" }));
    }
    const cn = cats[cat];
    out.push(sum(inCat, { level: "category", code: cat, name: cn ? nm(cn, lang) : "" }));
  }
  out.push(sum(leaf, { level: "total", code: "", name: "" }));
  return { report: "revenue_forecast", year, columns: ["level", "code", "name", "estimate", ...M, "total"], rows: out, meta: { source } };
}

/* 5.4.3 / 5.4.5 */
async function requirement(c: Db, year: number, ministry: string | null, kind: "funds" | "cash", report: string, lang?: string): Promise<Report> {
  const rs = (await c.query(
    `SELECT b.ministry_id, o.name_en, o.name_ar, o.name_fr, b.id AS line, b.economic, b.name_en AS line_en, b.name_ar AS line_ar, b.name_fr AS line_fr,
            json_agg(json_build_object('month', p.month, 'v', p.${kind}::float8) ORDER BY p.month) AS months
       FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id JOIN orgs o ON o.id = b.ministry_id
      WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) GROUP BY b.ministry_id, o.name_en, o.name_ar, o.name_fr, b.id ORDER BY b.ministry_id, b.id`, [year, ministry])).rows;
  const out: any[] = [];
  const total = (rows: any[], extra: any) => { const r: any = { ...extra }; for (const k of [...M, "total"]) r[k] = money(rows.reduce((s, x) => s + x[k], 0)); return r; };
  const all: any[] = [];
  for (const mid of [...new Set(rs.map((r: any) => r.ministry_id))]) {
    const lines = rs.filter((r: any) => r.ministry_id === mid).map((r: any) => {
      const row: any = { level: "line", ministry: mid, classification: r.line, economic: r.economic, name: lang === "ar" ? r.line_ar : lang === "fr" ? r.line_fr : r.line_en };
      M.forEach((k, i) => row[k] = money(r.months.find((m: any) => m.month === i + 1)?.v ?? 0));
      row.total = money(M.reduce((s, k) => s + row[k], 0));
      return row;
    });
    out.push(...lines, total(lines, { level: "ministry", ministry: mid, classification: "", economic: "", name: nm(rs.find((r: any) => r.ministry_id === mid), lang) }));
    all.push(...lines);
  }
  out.push(total(all, { level: "total", ministry: "", classification: "", economic: "", name: "" }));
  return { report, year, columns: ["level", "ministry", "classification", "economic", "name", ...M, "total"], rows: out };
}

/** Forecast receipts for a month: the Treasury Committee's (Central Treasury) forecast, by revenue code. */
async function receiptsForMonth(c: Db, year: number, month: number, source: string, account?: string) {
  return (await c.query(
    `SELECT f.revenue_code AS code, r.name_en, r.name_ar, r.name_fr, f.bank_account, SUM(f.amount)::float8 AS amount
       FROM revenue_forecasts f JOIN revenue_codes r ON r.code = f.revenue_code
      WHERE f.year = $1 AND f.month = $2 AND f.source = $3 AND ($4::text IS NULL OR f.bank_account = $4) GROUP BY 1, 2, 3, 4, 5 ORDER BY 1`, [year, month, source, account ?? null])).rows;
}

/* 5.4.6 */
async function financialPosition(c: Db, year: number, month: number, source: string, lang?: string): Promise<Report> {
  const rec = await receiptsForMonth(c, year, month, source);
  const cats = await revenueCategories(c);
  const exp = (await c.query(
    `SELECT LEFT(b.economic, 2) AS cat, SUM(p.cash)::float8 AS amount FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id
      WHERE b.year = $1 AND p.month = $2 GROUP BY 1 ORDER BY 1`, [year, month])).rows;
  const rows: any[] = [];
  const recCats = [...new Set(rec.map((r: any) => r.code.slice(0, 2)))].sort();
  for (const k of recCats) rows.push({ section: "RECEIPTS", category: k, name: cats[k] ? nm(cats[k], lang) : "", amount: money(rec.filter((r: any) => r.code.startsWith(k)).reduce((s: number, r: any) => s + r.amount, 0)) });
  const rt = money(rows.reduce((s, r) => s + r.amount, 0));
  rows.push({ section: "RECEIPTS", category: "", name: "TOTAL", amount: rt });
  for (const e of exp) { const n = ECONOMIC_CATEGORIES[e.cat]; rows.push({ section: "EXPENDITURE", category: e.cat, name: n ? n[lang === "ar" ? 1 : lang === "fr" ? 2 : 0] : "", amount: money(e.amount) }); }
  const et = money(exp.reduce((s: number, e: any) => s + e.amount, 0));
  rows.push({ section: "EXPENDITURE", category: "", name: "TOTAL", amount: et });
  rows.push({ section: "BALANCE", category: "", name: rt >= et ? "SURPLUS" : "DEFICIT", amount: money(rt - et) });
  return { report: "financial_position", year, month, columns: ["section", "category", "name", "amount"], rows, meta: { source, receipts: rt, expenditure: et, balance: money(rt - et) } };
}

/** Drawdowns of borrowing due in a month (the instrument's latest drawdown schedule), in SYP, by receiving account. */
async function loansForMonth(c: Db, year: number, month: number) {
  const rows = (await c.query(
    `SELECT i.id, i.borrower_no AS ref, i.purpose AS name_en, i.purpose AS name_ar, i.purpose AS name_fr, t.currency, SUM(d.amount)::float8 AS amount
       FROM debt_drawdowns d JOIN debt_revisions v ON v.id = d.revision_id JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = v.instrument_id
      WHERE v.kind = 'DRAWDOWN' AND v.rev_no = (SELECT MAX(x.rev_no) FROM debt_revisions x WHERE x.instrument_id = v.instrument_id AND x.kind = 'DRAWDOWN')
        AND i.kind IN ('BUDGET_LOAN','GRANT','SECURITY') AND i.status = 'VALIDATED'
        AND EXTRACT(YEAR FROM d.due_date) = $1 AND EXTRACT(MONTH FROM d.due_date) = $2
      GROUP BY i.id, i.borrower_no, i.purpose, t.currency`, [year, month])).rows;
  const out: any[] = [];
  for (const r of rows) {
    const account = (await getRule("TSA_DEBIT_ACCOUNT", [`CUR:${r.currency}`], undefined, c))?.account ?? "SY-CBS-TSA-0001";
    let rate = 1; try { rate = await fxRate(r.currency, undefined, c); } catch { rate = 0; }
    out.push({ ...r, account, amount_fc: r.amount, amount: money(r.amount * rate) });
  }
  return out;
}

/* 5.4.7 */
async function cashAvailability(c: Db, year: number, month: number, source: string, lang?: string): Promise<Report> {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const dayBefore = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
  const accounts = (await c.query("SELECT id, name_en, name_ar, name_fr, kind FROM bank_accounts WHERE active ORDER BY id")).rows;
  const rec = await receiptsForMonth(c, year, month, source);
  const loans = await loansForMonth(c, year, month);
  // planned cash of each line, paid from the account its currency is paid from
  const plans = (await c.query(
    `SELECT b.currency, LEFT(b.economic, 2) AS cat, SUM(p.cash)::float8 AS amount FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id
      WHERE b.year = $1 AND p.month = $2 GROUP BY 1, 2`, [year, month])).rows;
  for (const p of plans) p.account = (await getRule("TSA_DEBIT_ACCOUNT", [`CUR:${p.currency}`], undefined, c))?.account ?? "SY-CBS-TSA-0001";
  const rows: any[] = [];
  const details: any[] = [];
  for (const a of accounts) {
    const opening = money(await bankBalance(c, a.id, dayBefore));
    const r = rec.filter((x: any) => x.bank_account === a.id), l = loans.filter(x => x.account === a.id), p = plans.filter((x: any) => x.account === a.id);
    const receipts = money(r.reduce((s: number, x: any) => s + x.amount, 0)), loanIn = money(l.reduce((s, x) => s + x.amount, 0)), pay = money(p.reduce((s: number, x: any) => s + x.amount, 0));
    rows.push({ account: a.id, name: nm(a, lang), opening, receipts, loans: loanIn, payments: pay, available: money(opening + receipts + loanIn - pay) });
    details.push({ account: a.id, receipts: r.map((x: any) => ({ code: x.code, name: nm(x, lang), amount: money(x.amount) })), loans: l.map(x => ({ ref: x.ref, name: nm(x, lang), currency: x.currency, amount_fc: x.amount_fc, amount: x.amount })),
      payments: p.map((x: any) => ({ category: x.cat, name: ECONOMIC_CATEGORIES[x.cat]?.[lang === "ar" ? 1 : lang === "fr" ? 2 : 0] ?? "", amount: money(x.amount) })) });
  }
  return { report: "cash_availability", year, month, columns: ["account", "name", "opening", "receipts", "loans", "payments", "available"], rows, meta: { source, from: start, details } };
}

/** Deposits (debits to the bank account) and withdrawals (credits) in the ledger, grouped. */
async function movements(c: Db, from: string, to: string, by: "day" | "month") {
  return (await c.query(
    `SELECT SUBSTRING(l.account FROM 6) AS account, EXTRACT(${by === "day" ? "DAY" : "MONTH"} FROM l.value_date)::int AS k,
            SUM(l.debit)::float8 AS deposits, SUM(l.credit)::float8 AS withdrawals
       FROM ledger_entries l WHERE l.account LIKE 'BANK:%' AND l.value_date BETWEEN $1::date AND $2::date GROUP BY 1, 2`, [from, to])).rows;
}

/* 5.4.8 */
async function bankMonth(c: Db, year: number, month: number, lang?: string): Promise<Report> {
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const to = `${year}-${String(month).padStart(2, "0")}-${last}`;
  const before = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
  const accounts = (await c.query("SELECT id, name_en, name_ar, name_fr FROM bank_accounts WHERE active ORDER BY id")).rows;
  const mv = await movements(c, from, to, "day");
  const rows: any[] = [];
  for (const a of accounts) {
    let bal = money(await bankBalance(c, a.id, before));
    rows.push({ account: a.id, name: nm(a, lang), day: "OPENING", deposits: null, withdrawals: null, balance: bal });
    for (const m of mv.filter((x: any) => x.account === a.id).sort((x: any, y: any) => x.k - y.k)) {
      bal = money(bal + m.deposits - m.withdrawals);
      rows.push({ account: a.id, name: nm(a, lang), day: `${from.slice(0, 8)}${String(m.k).padStart(2, "0")}`, deposits: money(m.deposits), withdrawals: money(m.withdrawals), balance: bal });
    }
    rows.push({ account: a.id, name: nm(a, lang), day: "CLOSING", deposits: money(mv.filter((x: any) => x.account === a.id).reduce((s: number, x: any) => s + x.deposits, 0)),
      withdrawals: money(mv.filter((x: any) => x.account === a.id).reduce((s: number, x: any) => s + x.withdrawals, 0)), balance: bal });
  }
  return { report: "bank_month", year, month, columns: ["account", "name", "day", "deposits", "withdrawals", "balance"], rows };
}

/* 5.4.9 */
async function bankYear(c: Db, year: number, lang?: string): Promise<Report> {
  const accounts = (await c.query("SELECT id, name_en, name_ar, name_fr FROM bank_accounts WHERE active ORDER BY id")).rows;
  const carried = (await c.query("SELECT account_id, balance::float8 AS balance FROM bank_opening_balances WHERE year = $1", [year])).rows;
  const mv = await movements(c, `${year}-01-01`, `${year}-12-31`, "month");
  const rows: any[] = [];
  for (const a of accounts) {
    const open = carried.find((x: any) => x.account_id === a.id);
    let bal = money(open ? open.balance : await bankBalance(c, a.id, `${year - 1}-12-31`));
    const row: any = { account: a.id, name: nm(a, lang), opening: bal, opening_source: open ? "ROLLOVER" : "LEDGER" };
    let dep = 0, wd = 0;
    M.forEach((k, i) => { const m = mv.find((x: any) => x.account === a.id && x.k === i + 1); row[`${k}_in`] = money(m?.deposits ?? 0); row[`${k}_out`] = money(m?.withdrawals ?? 0); dep += m?.deposits ?? 0; wd += m?.withdrawals ?? 0; });
    row.deposits = money(dep); row.withdrawals = money(wd); row.closing = money(bal + dep - wd);
    rows.push(row);
  }
  return { report: "bank_year", year, columns: ["account", "name", "opening", ...M.flatMap(k => [`${k}_in`, `${k}_out`]), "deposits", "withdrawals", "closing"], rows };
}

/* 5.4.11 / 5.4.12 */
async function unspent(c: Db, year: number, ministry: string | null, report: string, lang?: string): Promise<Report> {
  const lines = (await c.query(
    `SELECT b.id, b.ministry_id, b.economic, b.currency, b.allotment::float8 AS allotment, b.released::float8 AS released, o.name_en, o.name_ar, o.name_fr,
            COALESCE((SELECT SUM(po.amount) FROM payment_orders po JOIN documents d ON d.id = po.document_id WHERE d.budget_line_id = b.id AND po.status = 'SETTLED'), 0)::float8 AS cash
       FROM budget_lines b JOIN orgs o ON o.id = b.ministry_id WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) ORDER BY b.ministry_id, b.economic`, [year, ministry])).rows;
  const per: any[] = [];
  for (const l of lines) {
    const a = await lineAvailability(c, l.id);
    let rate = 1; if (l.currency !== "SYP") { try { rate = await fxRate(l.currency, undefined, c); } catch { rate = 0; } }
    const allocated = (l.released === null ? l.allotment : Math.min(l.released, l.allotment)) * rate; // warrants (releases) to date; the allotment where releases are not controlled
    const used = a.reserved * rate, cash = l.cash * rate;
    per.push({ ministry: l.ministry_id, mname: nm(l, lang), economic: l.economic, allocated, cash, outstanding: Math.max(0, used - cash), utilised: used, balance: allocated - used - a.held * rate });
  }
  const agg = (rows: any[], extra: any) => {
    const r: any = { ...extra };
    for (const k of ["allocated", "cash", "outstanding", "utilised", "balance"]) r[k] = money(rows.reduce((s, x) => s + x[k], 0));
    r.utilisation_pct = r.allocated ? Math.round(r.utilised / r.allocated * 1000) / 10 : null;
    return r;
  };
  const rows: any[] = [];
  if (report === "unspent_summary") {
    for (const e of [...new Set(per.map(p => p.economic))].sort()) rows.push(agg(per.filter(p => p.economic === e), { level: "economic", economic: e }));
    rows.push(agg(per, { level: "total", economic: "" }));
    return { report, year, columns: ["level", "economic", "allocated", "cash", "outstanding", "utilised", "utilisation_pct", "balance"], rows };
  }
  for (const m of [...new Set(per.map(p => p.ministry))]) {
    const inM = per.filter(p => p.ministry === m);
    for (const e of [...new Set(inM.map(p => p.economic))].sort()) rows.push(agg(inM.filter(p => p.economic === e), { level: "economic", institution: m, name: inM[0].mname, economic: e }));
    rows.push(agg(inM, { level: "institution", institution: m, name: inM[0].mname, economic: "" }));
  }
  rows.push(agg(per, { level: "total", institution: "", name: "", economic: "" }));
  return { report, year, columns: ["level", "institution", "name", "economic", "allocated", "cash", "outstanding", "utilised", "utilisation_pct", "balance"], rows };
}

function regionList(regions?: string) { return regions ? regions.split(",").map(s => s.trim().toUpperCase()).filter(Boolean) : null; }

/* 5.4.13 */
async function dailyWithdrawals(c: Db, year: number, month: number, regions?: string, lang?: string): Promise<Report> {
  const list = regionList(regions);
  const rows = (await c.query(
    `SELECT COALESCE(o.governorate, '—') AS region, EXTRACT(DAY FROM COALESCE(po.settled_at, po.paid_at))::int AS day, SUM(po.amount * COALESCE(po.fx_rate, 1))::float8 AS amount
       FROM payment_orders po JOIN documents d ON d.id = po.document_id JOIN orgs o ON o.id = d.spending_unit_id
      WHERE po.status = 'SETTLED' AND EXTRACT(YEAR FROM COALESCE(po.settled_at, po.paid_at)) = $1 AND EXTRACT(MONTH FROM COALESCE(po.settled_at, po.paid_at)) = $2
        AND ($3::text[] IS NULL OR o.governorate = ANY($3)) GROUP BY 1, 2 ORDER BY 1, 2`, [year, month, list])).rows;
  const names = new Map((await c.query("SELECT code, name_en, name_ar, name_fr FROM governorates")).rows.map((g: any) => [g.code, g]));
  const out: any[] = [];
  for (const r of [...new Set(rows.map((x: any) => x.region))]) {
    let cum = 0;
    for (const x of rows.filter((y: any) => y.region === r)) { cum += x.amount; out.push({ region: r, name: names.get(r) ? nm(names.get(r), lang) : r, day: x.day, amount: money(x.amount), cumulative: money(cum) }); }
  }
  return { report: "daily_withdrawals", year, month, columns: ["region", "name", "day", "amount", "cumulative"], rows: out, meta: { regions: list } };
}

/* 5.4.14 */
async function ytdReceipts(c: Db, year: number, month: number, regions?: string, lang?: string): Promise<Report> {
  const list = regionList(regions);
  const to = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const cats = await revenueCategories(c);
  const group = (code: string) => cats[code.slice(0, 2)]?.group ?? "NON_TAX";
  // receipts: the revenue ledger by governorate, and receipts not yet in it, by the office's governorate
  const rev = (await c.query(
    `SELECT COALESCE(e.governorate, '—') AS region, e.revenue_code AS code, SUM(e.amount)::float8 AS amount FROM revenue_entries e
      WHERE e.value_date BETWEEN make_date($1, 1, 1) AND $2::date GROUP BY 1, 2
     UNION ALL
     SELECT COALESCE(r.governorate, o.governorate, '—'), r.revenue_code, SUM(r.amount)::float8 FROM receipts r JOIN orgs o ON o.id = r.office_id
      WHERE r.status = 'ISSUED' AND r.issued_at::date BETWEEN make_date($1, 1, 1) AND $2::date
        AND NOT EXISTS (SELECT 1 FROM revenue_entries e WHERE e.source = 'RECEIPT' AND e.source_ref = r.ref) GROUP BY 1, 2`, [year, to])).rows;
  const wd = (await c.query(
    `SELECT COALESCE(o.governorate, '—') AS region, SUM(po.amount * COALESCE(po.fx_rate, 1))::float8 AS amount
       FROM payment_orders po JOIN documents d ON d.id = po.document_id JOIN orgs o ON o.id = d.spending_unit_id
      WHERE po.status = 'SETTLED' AND COALESCE(po.settled_at, po.paid_at)::date BETWEEN make_date($1, 1, 1) AND $2::date GROUP BY 1`, [year, to])).rows;
  // borrowing received centrally
  const borrowed = (await c.query(
    `SELECT d.currency, SUM(d.amount_received)::float8 AS amount FROM debt_disbursements d WHERE d.side = 'BORROWING' AND d.value_date BETWEEN make_date($1, 1, 1) AND $2::date GROUP BY 1`, [year, to])).rows;
  let borrowing = 0;
  for (const b of borrowed) { try { borrowing += b.amount * await fxRate(b.currency, undefined, c); } catch { /* no rate */ } }
  const names = new Map((await c.query("SELECT code, name_en, name_ar, name_fr FROM governorates")).rows.map((g: any) => [g.code, g]));
  const regs = [...new Set([...rev.map((r: any) => r.region), ...wd.map((r: any) => r.region)])].filter(r => !list || list.includes(r)).sort();
  const rows: any[] = regs.map(r => {
    const rr = rev.filter((x: any) => x.region === r);
    const by = (g: string) => money(rr.filter((x: any) => group(x.code) === g).reduce((s: number, x: any) => s + x.amount, 0));
    const tax = by("TAX"), nonTax = by("NON_TAX"), capital = by("CAPITAL"), grants = by("GRANT");
    const total = money(tax + nonTax + capital + grants);
    const withdrawals = money(wd.find((x: any) => x.region === r)?.amount ?? 0);
    return { region: r, name: names.get(r) ? nm(names.get(r), lang) : r, tax, non_tax: nonTax, capital, financing: grants, receipts: total, withdrawals, net: money(total - withdrawals) };
  });
  if (!list && borrowing) rows.push({ region: "CENTRAL", name: "", tax: 0, non_tax: 0, capital: 0, financing: money(borrowing), receipts: money(borrowing), withdrawals: 0, net: money(borrowing) });
  const tot: any = { region: "TOTAL", name: "" };
  for (const k of ["tax", "non_tax", "capital", "financing", "receipts", "withdrawals", "net"]) tot[k] = money(rows.reduce((s, x) => s + x[k], 0));
  rows.push(tot);
  return { report: "ytd_receipts", year, month, columns: ["region", "name", "tax", "non_tax", "capital", "financing", "receipts", "withdrawals", "net"], rows, meta: { to, regions: list } };
}
