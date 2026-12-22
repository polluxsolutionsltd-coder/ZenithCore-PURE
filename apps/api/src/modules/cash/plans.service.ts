/**
 * FP 5.1, 5.3.5 – cash management plans.
 *
 *  - Expenditure plans (5.1.1): for each budget classification (budget line) of a ministry or institution,
 *    the funds requirement (planned commitments) and the cash requirement (planned cash expenditure) for
 *    12 months. Classifications for overseas transactions (lines in foreign currency, or economic codes
 *    listed in the rule OVERSEAS_ECONOMIC) are entered in their currency and recorded in local currency at
 *    the rate of the day the plan is compiled.
 *  - Cash-flow forecast (5.1.1, "including AI"): a statistical forecasting model trained on the monthly
 *    payment history (five years taken over from the legacy systems, then live payments). It fits a trend
 *    to the annual totals and a seasonal profile to the months, adjusts the level by least squares on this
 *    year's actuals, and gives a 90% band. It is shown beside the plan to help the user, with the method
 *    explained; it never approves or refuses anything.
 *  - Revenue forecasts (5.1.3): monthly forecasts by revenue classification from each governorate
 *    treasury, the Revenue Department and the Central Treasury; the controlling bank account is the TSA
 *    unless the user changes it; receipts from overseas (grants, borrowing) in their currency and in local.
 *  - Year-end rollover (5.3.5): the bank accounts' balances become the new year's opening balances; plans
 *    and forecasts copied to the new year if the user chooses. One database keyed by fiscal year: nothing is
 *    deleted, so plans, forecasts, actuals and bank summaries stay for at least five years.
 */
import { db, tx, type Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { getRule } from "../rules/rules.service.js";
import { fxRate } from "../currency/currency.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const thisYear = () => new Date().getFullYear();
const today = () => new Date().toISOString().slice(0, 10);
export const PLAN_READERS = ["MINISTRY_APPROVER", "SPENDING_UNIT", "TREASURY_HQ", "BUDGET_DIRECTOR", "AUDITOR", "ADMIN", "TOP_MANAGEMENT", "ACCOUNTANT", "REGIONAL_TREASURY", "REVENUE_OFFICER"];

/** Ministry a user plans for: a ministry its own; a unit its parent; central roles any (or the one asked). */
async function ministryScope(c: Db, u: AuthUser, asked?: string | null) {
  if (u.role === "MINISTRY_APPROVER") return u.orgId;
  if (u.role === "SPENDING_UNIT") return (await c.query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.parent_id ?? null;
  return asked || null;
}

async function overseasLine(c: Db, line: any) {
  if (line.currency !== "SYP") return true;
  const prefixes: string[] = (await getRule("OVERSEAS_ECONOMIC", [], undefined, c))?.economic ?? [];
  return prefixes.some(p => String(line.economic).startsWith(p));
}

/* ---------------- expenditure plans ---------------- */

type PlanInput = { budgetLineId?: string; funds?: number[]; cash?: number[]; currency?: string };

export async function saveExpenditurePlan(u: AuthUser, x: PlanInput) {
  if (!["MINISTRY_APPROVER", "SPENDING_UNIT", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const ok = (a: any) => Array.isArray(a) && a.length === 12 && a.every((v: any) => Number(v) >= 0 && Math.round(Number(v) * 100) === Math.round(Number(v) * 100));
  if (!ok(x.funds) || !ok(x.cash)) throw badRequest("cashplan.twelve_months");
  return tx(async c => {
    const line = (await c.query("SELECT *, allotment::float8 AS allot FROM budget_lines WHERE id = $1", [String(x.budgetLineId ?? "")])).rows[0];
    if (!line) throw notFound("budget.line_not_found");
    if (u.role === "MINISTRY_APPROVER" && line.ministry_id !== u.orgId) throw forbidden();
    if (u.role === "SPENDING_UNIT" && line.spending_unit_id !== u.orgId) throw forbidden();
    if (line.year < thisYear()) throw conflict("cashplan.year_closed");
    const overseas = await overseasLine(c, line);
    const currency = overseas ? (x.currency ?? (line.currency !== "SYP" ? line.currency : null)) : null;
    if (overseas && (!currency || currency === "SYP")) throw badRequest("cashplan.currency_required");
    const rate = currency ? await fxRate(currency, undefined, c) : 1;
    const funds = x.funds!.map(Number), cash = x.cash!.map(Number);
    for (let m = 0; m < 12; m++) {
      await c.query(
        `INSERT INTO expenditure_plans (budget_line_id, month, funds, cash, fc_currency, fc_funds, fc_cash, fx_rate, rate_date, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (budget_line_id, month) DO UPDATE SET funds = EXCLUDED.funds, cash = EXCLUDED.cash, fc_currency = EXCLUDED.fc_currency, fc_funds = EXCLUDED.fc_funds,
           fc_cash = EXCLUDED.fc_cash, fx_rate = EXCLUDED.fx_rate, rate_date = EXCLUDED.rate_date, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [line.id, m + 1, money(funds[m] * rate), money(cash[m] * rate), currency, currency ? money(funds[m]) : null, currency ? money(cash[m]) : null, currency ? rate : null, currency ? today() : null, u.id]);
    }
    const warnings = planWarnings(line, funds, cash);
    await audit(c, { actor: u.username, action: "cashplan.save", entity: "budget_line", entityId: line.id,
      data: { funds: money(funds.reduce((a, b) => a + b, 0)), cash: money(cash.reduce((a, b) => a + b, 0)), currency, rate: currency ? rate : undefined, warnings: warnings.map(w => w.code) } });
    return { budgetLineId: line.id, currency, rate: currency ? rate : null, warnings };
  });
}

/** What the plan does not square with: commitments planned against the allotment, cash ahead of commitments. */
function planWarnings(line: any, funds: number[], cash: number[]) {
  const w: { code: string; params?: any }[] = [];
  const tf = money(funds.reduce((a, b) => a + b, 0)), tc = money(cash.reduce((a, b) => a + b, 0));
  if (tf > Number(line.allot ?? line.allotment) + 0.001) w.push({ code: "cashplan.funds_over_allotment", params: { funds: tf, allotment: Number(line.allot ?? line.allotment) } });
  if (tc > tf + 0.001) w.push({ code: "cashplan.cash_over_funds", params: { cash: tc, funds: tf } });
  let cf = 0, cc = 0;
  for (let m = 0; m < 12; m++) { cf += funds[m]; cc += cash[m]; if (cc > cf + 0.001) { w.push({ code: "cashplan.cash_before_commitment", params: { month: m + 1 } }); break; } }
  return w;
}

export async function listExpenditurePlans(u: AuthUser, q: { year?: number; ministryId?: string } = {}) {
  if (!PLAN_READERS.includes(u.role)) throw forbidden();
  const year = Number(q.year ?? thisYear());
  const ministry = await ministryScope(db(), u, q.ministryId);
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  const lines = (await db().query(
    `SELECT b.id, b.ministry_id, b.spending_unit_id, b.economic, b.fund, b.currency, b.name_en, b.name_ar, b.name_fr, b.allotment::float8 AS allotment, b.released::float8 AS released,
            COALESCE(json_agg(json_build_object('month', p.month, 'funds', p.funds::float8, 'cash', p.cash::float8, 'fc_funds', p.fc_funds::float8, 'fc_cash', p.fc_cash::float8,
                                                'fc_currency', p.fc_currency, 'fx_rate', p.fx_rate::float8, 'rate_date', p.rate_date) ORDER BY p.month) FILTER (WHERE p.month IS NOT NULL), '[]') AS months,
            MAX(p.updated_at) AS updated_at
       FROM budget_lines b LEFT JOIN expenditure_plans p ON p.budget_line_id = b.id
      WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) AND ($3::text IS NULL OR b.spending_unit_id = $3)
      GROUP BY b.id ORDER BY b.ministry_id, b.id`, [year, ministry, unit])).rows;
  const prefixes: string[] = (await getRule("OVERSEAS_ECONOMIC", [], undefined, db()))?.economic ?? [];
  return lines.map((l: any) => {
    const months = Array.from({ length: 12 }, (_, i) => l.months.find((m: any) => m.month === i + 1) ?? { month: i + 1, funds: 0, cash: 0 });
    const funds = months.map((m: any) => Number(m.funds)), cash = months.map((m: any) => Number(m.cash));
    return {
      ...l, months, planned: l.months.length > 0,
      overseas: l.currency !== "SYP" || prefixes.some(p => String(l.economic).startsWith(p)),
      totals: { funds: money(funds.reduce((a, b) => a + b, 0)), cash: money(cash.reduce((a, b) => a + b, 0)) },
      warnings: l.months.length ? planWarnings({ allot: l.currency === "SYP" ? l.allotment : l.allotment * (months[0].fx_rate ?? 1) }, funds, cash) : [],
    };
  });
}

/* ---------------- the cash-flow forecasting model ---------------- */

const LIVE_MONTHLY = `
  SELECT EXTRACT(YEAR FROM COALESCE(po.settled_at, po.paid_at))::int AS year, EXTRACT(MONTH FROM COALESCE(po.settled_at, po.paid_at))::int AS month,
         SUM(po.amount * COALESCE(po.fx_rate, 1))::float8 AS cash
    FROM payment_orders po JOIN documents d ON d.id = po.document_id
   WHERE po.status = 'SETTLED' AND ($1::text IS NULL OR d.ministry_id = $1) GROUP BY 1, 2`;

/** Ordinary least squares of y on x: slope and intercept. */
function ols(xs: number[], ys: number[]) {
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const slope = sxx ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / sxx : 0;
  return { slope, intercept: my - slope * mx };
}

/**
 * Forecasts a year's monthly cash requirement for one ministry (or all), beside its plan.
 * Trained on the monthly cash history: trend of the annual totals (least squares), seasonal profile of
 * the months (average share of each month), level corrected on this year's actuals (least squares), and a
 * 90% band from the residuals.
 */
export async function forecastCash(u: AuthUser, q: { year?: number; ministryId?: string } = {}) {
  if (!PLAN_READERS.includes(u.role)) throw forbidden();
  const year = Number(q.year ?? thisYear());
  const ministry = await ministryScope(db(), u, q.ministryId);
  const hist = (await db().query(
    `SELECT year, month, SUM(cash)::float8 AS cash FROM cash_history WHERE ($1::text IS NULL OR ministry_id = $1) AND year < $2 GROUP BY 1, 2`, [ministry, year])).rows;
  const live = (await db().query(LIVE_MONTHLY, [ministry])).rows;
  const series = new Map<number, number[]>();
  // a year taken over from the legacy system is counted from its import, later years from the live payments
  const imported = new Set(hist.map((r: any) => r.year));
  for (const r of [...hist, ...live.filter((r: any) => !imported.has(r.year))]) {
    if (r.year > year) continue;
    const a = series.get(r.year) ?? Array(12).fill(0);
    a[r.month - 1] += Number(r.cash);
    series.set(r.year, a);
  }
  const past = [...series.keys()].filter(y => y < year).sort();
  const plan = (await db().query(
    `SELECT p.month, SUM(p.cash)::float8 AS cash FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id
      WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) GROUP BY 1`, [year, ministry])).rows;
  const planM = Array.from({ length: 12 }, (_, i) => Number(plan.find((p: any) => p.month === i + 1)?.cash ?? 0));
  const planTotal = planM.reduce((a, b) => a + b, 0);
  // seasonal profile: the average share of each month over the past years (flat if there is no history)
  let profile = Array(12).fill(1 / 12), method = "FLAT";
  const usable = past.filter(y => series.get(y)!.reduce((a, b) => a + b, 0) > 0);
  if (usable.length) {
    profile = Array.from({ length: 12 }, (_, m) => usable.reduce((s, y) => { const a = series.get(y)!; return s + a[m] / a.reduce((t, v) => t + v, 0); }, 0) / usable.length);
    method = "SEASONAL_TREND";
  } else if (planTotal > 0) { profile = planM.map(v => v / planTotal); method = "PLAN_PROFILE"; }
  // annual level: the trend of the past annual totals, or the plan when there is no history
  const totals = usable.map(y => series.get(y)!.reduce((a, b) => a + b, 0));
  let level = planTotal, trend: { slope: number; intercept: number } | null = null;
  if (usable.length >= 2) { trend = ols(usable, totals); level = Math.max(0, trend.intercept + trend.slope * year); }
  else if (usable.length === 1) level = totals[0];
  // this year's actuals so far correct the level (least squares of actual on profile over the elapsed months)
  const now = new Date();
  const elapsed = year < now.getFullYear() ? 12 : year === now.getFullYear() ? now.getMonth() : 0; // complete months
  const actual = series.get(year) ?? Array(12).fill(0);
  let corrected = false;
  if (elapsed >= 3) {
    const share = profile.slice(0, elapsed).reduce((a, b) => a + b, 0);
    const done = actual.slice(0, elapsed).reduce((a, b) => a + b, 0);
    if (share > 0.15 && done > 0) {
      const k = profile.slice(0, elapsed).reduce((s, p, i) => s + p * actual[i], 0) / profile.slice(0, elapsed).reduce((s, p) => s + p * p, 0);
      level = k; corrected = true;
    }
  }
  const forecast = profile.map(p => level * p);
  // residuals: on this year's elapsed months, else the past years against their own fit
  const res: number[] = [];
  if (corrected) for (let i = 0; i < elapsed; i++) res.push(actual[i] - forecast[i]);
  else for (const y of usable) { const a = series.get(y)!, t = a.reduce((s, v) => s + v, 0); for (let i = 0; i < 12; i++) res.push(a[i] - t * profile[i]); }
  const sigma = res.length > 1 ? Math.sqrt(res.reduce((s, r) => s + r * r, 0) / (res.length - 1)) : 0;
  const scale = usable.length ? level / (totals.reduce((a, b) => a + b, 0) / usable.length || 1) : 1;
  const band = 1.645 * sigma * (corrected ? 1 : Math.max(scale, 0));
  const months = forecast.map((f, i) => ({
    month: i + 1, plan: money(planM[i]), forecast: money(f), low: money(Math.max(0, f - band)), high: money(f + band),
    actual: i < elapsed || (year === now.getFullYear() && i === now.getMonth()) ? money(actual[i]) : null,
  }));
  const lc = (await db().query(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM expenditure_plans p WHERE p.budget_line_id = b.id))::int AS planned
       FROM budget_lines b WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2)`, [year, ministry])).rows[0];
  return {
    year, ministryId: ministry, method, corrected, lines: lc, trainedOn: { years: usable, months: usable.length * 12 + (corrected ? elapsed : 0) },
    annual: { forecast: money(level), plan: money(planTotal), trendPerYear: trend ? money(trend.slope) : null },
    months, note: "advisory",
  };
}

/* ---------------- revenue forecasts ---------------- */

const SOURCES = ["GOVERNORATE", "REVENUE_DEPT", "CENTRAL_TREASURY"];
async function sourceFor(c: Db, u: AuthUser, asked?: string, governorate?: string | null) {
  if (u.role === "REGIONAL_TREASURY") {
    const g = (await c.query("SELECT governorate FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.governorate;
    if (!g) throw forbidden();
    if (governorate && governorate !== g) throw forbidden();
    return { source: "GOVERNORATE", governorate: g };
  }
  if (u.role === "REVENUE_OFFICER") return { source: "REVENUE_DEPT", governorate: null };
  if (u.role === "TREASURY_HQ") {
    const s = asked ?? "CENTRAL_TREASURY";
    if (!SOURCES.includes(s)) throw badRequest("forecast.invalid_source");
    if (s === "GOVERNORATE" && !governorate) throw badRequest("forecast.governorate_required");
    return { source: s, governorate: s === "GOVERNORATE" ? governorate! : null };
  }
  throw forbidden();
}

export async function saveRevenueForecast(u: AuthUser, x: { year?: number; source?: string; governorate?: string; revenueCode?: string; months?: number[]; currency?: string; bankAccount?: string }) {
  const year = Number(x.year ?? thisYear());
  if (!(year >= thisYear() && year <= thisYear() + 1)) throw badRequest("forecast.invalid_year");
  if (!Array.isArray(x.months) || x.months.length !== 12 || x.months.some(v => !(Number(v) >= 0))) throw badRequest("cashplan.twelve_months");
  return tx(async c => {
    const s = await sourceFor(c, u, x.source, x.governorate ?? null);
    const code = (await c.query("SELECT * FROM revenue_codes WHERE code = $1", [String(x.revenueCode ?? "")])).rows[0];
    if (!code) throw badRequest("forecast.unknown_code");
    if (s.governorate && !(await c.query("SELECT 1 FROM governorates WHERE code = $1", [s.governorate])).rows.length) throw badRequest("forecast.unknown_governorate");
    // the TSA controls every classification unless the user names another account
    const tsa = (await getRule("TSA_DEBIT_ACCOUNT", ["CUR:SYP"], undefined, c))?.account ?? "SY-CBS-TSA-0001";
    const account = x.bankAccount || tsa;
    if (!(await c.query("SELECT 1 FROM bank_accounts WHERE id = $1 AND active", [account])).rows.length) throw badRequest("cheque.unknown_account");
    const foreign: string[] = (await getRule("FOREIGN_REVENUE_CODES", [], undefined, c))?.codes ?? [];
    const currency = x.currency && x.currency !== "SYP" ? x.currency : null;
    if (foreign.includes(code.code) && !currency) throw badRequest("forecast.currency_required");
    const rate = currency ? await fxRate(currency, undefined, c) : 1;
    for (let m = 0; m < 12; m++) {
      const v = Number(x.months![m]);
      await c.query(
        `INSERT INTO revenue_forecasts (year, source, governorate, revenue_code, month, amount, fc_currency, fc_amount, fx_rate, bank_account, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (year, source, COALESCE(governorate, '-'), revenue_code, month) DO UPDATE SET amount = EXCLUDED.amount, fc_currency = EXCLUDED.fc_currency,
           fc_amount = EXCLUDED.fc_amount, fx_rate = EXCLUDED.fx_rate, bank_account = EXCLUDED.bank_account, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [year, s.source, s.governorate, code.code, m + 1, money(v * rate), currency, currency ? money(v) : null, currency ? rate : null, account, u.id]);
    }
    const total = money(x.months!.reduce((a, b) => a + Number(b), 0) * rate);
    await audit(c, { actor: u.username, action: "forecast.save", entity: "revenue_forecast", entityId: `${year}-${s.source}-${s.governorate ?? "-"}-${code.code}`, data: { total, currency, rate: currency ? rate : undefined, account } });
    return { year, ...s, revenueCode: code.code, total, bankAccount: account, currency, rate: currency ? rate : null };
  });
}

/** The Revenue Department's forecasts taken from its approved revenue plans (national rows). */
export async function importRevenuePlans(u: AuthUser, x: { year?: number }) {
  if (!["REVENUE_OFFICER", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const year = Number(x.year ?? thisYear());
  return tx(async c => {
    const plans = (await c.query("SELECT revenue_code, months FROM revenue_plans WHERE year = $1 AND current AND governorate IS NULL", [year])).rows;
    if (!plans.length) throw conflict("forecast.no_plans", { year });
    const tsa = (await getRule("TSA_DEBIT_ACCOUNT", ["CUR:SYP"], undefined, c))?.account ?? "SY-CBS-TSA-0001";
    for (const p of plans) for (let m = 0; m < 12; m++) {
      await c.query(
        `INSERT INTO revenue_forecasts (year, source, governorate, revenue_code, month, amount, bank_account, updated_by) VALUES ($1,'REVENUE_DEPT',NULL,$2,$3,$4,
           COALESCE((SELECT bank_account FROM revenue_forecasts WHERE year = $1 AND source = 'REVENUE_DEPT' AND revenue_code = $2 LIMIT 1), $5), $6)
         ON CONFLICT (year, source, COALESCE(governorate, '-'), revenue_code, month) DO UPDATE SET amount = EXCLUDED.amount, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [year, p.revenue_code, m + 1, money((Array.isArray(p.months) ? p.months : String(p.months).replace(/[{}]/g, "").split(","))[m]), tsa, u.id]);
    }
    await audit(c, { actor: u.username, action: "forecast.import_plans", entity: "revenue_forecast", entityId: String(year), data: { codes: plans.map((p: any) => p.revenue_code) } });
    return { year, codes: plans.length };
  });
}

export async function listRevenueForecasts(u: AuthUser, q: { year?: number; source?: string } = {}) {
  if (![...PLAN_READERS].includes(u.role) || u.role === "SPENDING_UNIT") throw forbidden();
  const year = Number(q.year ?? thisYear());
  const rows = (await db().query(
    `SELECT f.source, f.governorate, f.revenue_code, c.name_en, c.name_ar, c.name_fr, f.bank_account, f.fc_currency, MAX(f.fx_rate)::float8 AS fx_rate,
            json_agg(json_build_object('month', f.month, 'amount', f.amount::float8, 'fc_amount', f.fc_amount::float8) ORDER BY f.month) AS months,
            SUM(f.amount)::float8 AS total, SUM(f.fc_amount)::float8 AS fc_total, MAX(f.updated_at) AS updated_at
       FROM revenue_forecasts f JOIN revenue_codes c ON c.code = f.revenue_code
      WHERE f.year = $1 AND ($2::text IS NULL OR f.source = $2)
      GROUP BY f.source, f.governorate, f.revenue_code, c.name_en, c.name_ar, c.name_fr, f.bank_account, f.fc_currency ORDER BY f.source, f.governorate NULLS FIRST, f.revenue_code`,
    [year, q.source ?? null])).rows;
  return rows;
}

/* ---------------- year-end rollover (FP 5.3.5) ---------------- */

/** Ledger balance of a bank account at the end of a date (debit balance = money in the account). */
export async function bankBalance(c: Db, account: string, asAt: string) {
  return Number((await c.query("SELECT COALESCE(SUM(debit - credit), 0)::float8 AS b FROM ledger_entries WHERE account = $1 AND value_date <= $2::date", [`BANK:${account}`, asAt])).rows[0].b);
}

export async function rollover(u: AuthUser, x: { year?: number; copyPlans?: boolean; copyForecasts?: boolean }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = Number(x.year ?? thisYear());
  if (!(year <= thisYear() && year >= thisYear() - 1)) throw badRequest("cashplan.invalid_rollover_year");
  return tx(async c => {
    const next = year + 1;
    const accounts = (await c.query("SELECT id FROM bank_accounts ORDER BY id")).rows;
    const balances: { account: string; balance: number }[] = [];
    for (const a of accounts) {
      const b = money(await bankBalance(c, a.id, `${year}-12-31`));
      balances.push({ account: a.id, balance: b });
      await c.query(`INSERT INTO bank_opening_balances (year, account_id, balance) VALUES ($1,$2,$3) ON CONFLICT (year, account_id) DO UPDATE SET balance = EXCLUDED.balance`, [next, a.id, b]);
    }
    // plans to the new year's lines of the same classification, where the new budget already has them
    let plans = { copied: 0, noLine: [] as string[] };
    if (x.copyPlans) {
      const src = (await c.query(
        `SELECT DISTINCT b.id, b.spending_unit_id, b.economic, b.fund FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id WHERE b.year = $1`, [year])).rows;
      for (const s of src) {
        const t = (await c.query("SELECT id FROM budget_lines WHERE year = $1 AND spending_unit_id = $2 AND economic = $3 AND fund = $4 LIMIT 1", [next, s.spending_unit_id, s.economic, s.fund])).rows[0];
        if (!t) { plans.noLine.push(s.id); continue; }
        await c.query(
          `INSERT INTO expenditure_plans (budget_line_id, month, funds, cash, fc_currency, fc_funds, fc_cash, fx_rate, rate_date, updated_by)
           SELECT $2, month, funds, cash, fc_currency, fc_funds, fc_cash, fx_rate, rate_date, $3 FROM expenditure_plans WHERE budget_line_id = $1
           ON CONFLICT (budget_line_id, month) DO NOTHING`, [s.id, t.id, u.id]);
        plans.copied++;
      }
    }
    let forecasts = 0;
    if (x.copyForecasts) {
      forecasts = (await c.query(
        `INSERT INTO revenue_forecasts (year, source, governorate, revenue_code, month, amount, fc_currency, fc_amount, fx_rate, bank_account, updated_by)
         SELECT $2, source, governorate, revenue_code, month, amount, fc_currency, fc_amount, fx_rate, bank_account, $3 FROM revenue_forecasts WHERE year = $1
         ON CONFLICT (year, source, COALESCE(governorate, '-'), revenue_code, month) DO NOTHING RETURNING id`, [year, next, u.id])).rows.length;
    }
    const result = { toYear: next, balances, plans, forecasts, asAt: `${year}-12-31`, provisional: year === thisYear() };
    await c.query(`INSERT INTO cash_years (year, rolled_by, result) VALUES ($1,$2,$3) ON CONFLICT (year) DO UPDATE SET rolled_by = EXCLUDED.rolled_by, rolled_at = now(), result = EXCLUDED.result`,
      [year, u.id, JSON.stringify(result)]);
    await audit(c, { actor: u.username, action: "cash.rollover", entity: "cash_year", entityId: String(year), data: { ...result, balances: balances.length } });
    return { year, ...result };
  });
}

/** Five (or more) years of plan against actual, forecast against actual, and bank summaries. */
export async function cashHistory(u: AuthUser) {
  if (!PLAN_READERS.includes(u.role) || ["SPENDING_UNIT", "REVENUE_OFFICER"].includes(u.role)) throw forbidden();
  const keep = (await getRule("CASH_RETENTION_YEARS", [], undefined, db()))?.years ?? 5;
  const ministry = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  const from = thisYear() - keep;
  const hist = (await db().query("SELECT year, SUM(cash)::float8 AS cash FROM cash_history WHERE year >= $1 AND ($2::text IS NULL OR ministry_id = $2) GROUP BY 1", [from, ministry])).rows;
  const live = (await db().query(`SELECT year, SUM(cash)::float8 AS cash FROM (${LIVE_MONTHLY}) x WHERE year >= $2 GROUP BY 1`, [ministry, from])).rows;
  const plan = (await db().query(`SELECT b.year, SUM(p.cash)::float8 AS cash, SUM(p.funds)::float8 AS funds FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id
                                   WHERE b.year >= $1 AND ($2::text IS NULL OR b.ministry_id = $2) GROUP BY 1`, [from, ministry])).rows;
  const rev = (await db().query("SELECT year, SUM(amount)::float8 AS amount FROM revenue_forecasts WHERE year >= $1 AND source = 'CENTRAL_TREASURY' GROUP BY 1", [from])).rows;
  const years = Array.from({ length: keep + 2 }, (_, i) => from + i).filter(y => y <= thisYear() + 1);
  const at = (rows: any[], y: number, k: string) => money(rows.filter((r: any) => r.year === y).reduce((s: number, r: any) => s + Number(r[k] ?? 0), 0));
  const rolled = (await db().query("SELECT year, rolled_at FROM cash_years")).rows;
  return {
    retentionYears: keep,
    years: years.map(y => ({ year: y, plannedCash: at(plan, y, "cash"), plannedFunds: at(plan, y, "funds"),
      actualCash: hist.some((r: any) => r.year === y) ? at(hist, y, "cash") : at(live, y, "cash"), source: hist.some((r: any) => r.year === y) ? "IMPORT" : "LIVE",
      revenueForecast: at(rev, y, "amount"), rolledOver: rolled.some((r: any) => r.year === y) })),
  };
}
