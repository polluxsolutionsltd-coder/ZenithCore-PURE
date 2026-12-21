/**
 * Revenue fiscal years and the year-end rollover (FP 3.3.3).
 *
 *  - Opening the next year ("rollover") creates its set of accounts: the revenue control
 *    accounts open with the balances carried from the year before (provisional while that year
 *    is still open). Reference data – revenue classifications, governorates and districts, tax
 *    offices, collectors, banks, taxpayers – is kept from one year to the next, so nothing is
 *    entered again; the rollover records what was carried.
 *  - Until the previous year is closed, both years take postings (late postings dated in the
 *    previous year, new ones in the current year).
 *  - The administrator closes the previous year once the completeness check finds nothing left
 *    open. The closing balances are frozen, the next year's opening balances become final, and
 *    from then on the database refuses any change to the revenue book of the closed year: it is
 *    there for viewing and reporting only.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { VIEWERS, yearEndCheck } from "./revenue.service.js";

const ADMIN = ["ADMIN"];
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Balances of the revenue control accounts at the end of a year (from the ledger). */
async function closingBalances(c: Db, year: number) {
  return (await c.query(
    `SELECT a.code, COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.value_date <= $1), 0)::float8 AS balance
       FROM revenue_control_accounts a LEFT JOIN ledger_entries l ON (a.account LIKE '%:' AND l.account LIKE a.account || '%') OR l.account = a.account
      GROUP BY a.code ORDER BY a.code`, [`${year}-12-31`])).rows as { code: string; balance: number }[];
}

export async function listYears(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const years = (await db().query("SELECT * FROM revenue_years ORDER BY year DESC")).rows;
  const balances = (await db().query(
    `SELECT b.year, b.account_code, b.opening::float8 AS opening, b.final, b.closing::float8 AS closing, a.name_en, a.name_ar, a.name_fr
       FROM revenue_year_balances b JOIN revenue_control_accounts a ON a.code = b.account_code ORDER BY b.year DESC, b.account_code`)).rows;
  return years.map((y: any) => ({ ...y, balances: balances.filter((b: any) => b.year === y.year) }));
}

/** Opens the next revenue year with its accounts; the year before stays open for late postings. */
export async function openYear(u: AuthUser, input: { year: number }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  const year = Number(input?.year);
  if (!Number.isInteger(year)) throw badRequest("revenue.invalid_year");
  const now = new Date(), thisYear = now.getUTCFullYear();
  // the next year can be opened from the last quarter of the current one
  if (year > thisYear + 1 || (year === thisYear + 1 && now.getUTCMonth() < 9)) throw badRequest("revenue.too_early_to_open");
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM revenue_years WHERE year = $1", [year])).rows[0]) throw conflict("revenue.year_exists");
    const prev = (await c.query("SELECT * FROM revenue_years WHERE year = $1", [year - 1])).rows[0];
    if (!prev) throw conflict("revenue.previous_year_missing");
    const open = (await c.query("SELECT year FROM revenue_years WHERE status = 'OPEN' ORDER BY year")).rows.map((r: any) => r.year);
    if (open.length >= 2) throw conflict("revenue.two_years_open", { open });
    const count = async (sql: string) => Number((await c.query(sql)).rows[0].n);
    const carried = {
      revenueCodes: await count("SELECT COUNT(*)::int AS n FROM revenue_codes WHERE active"),
      governorates: await count("SELECT COUNT(*)::int AS n FROM governorates"),
      districts: await count("SELECT COUNT(*)::int AS n FROM districts WHERE active"),
      taxOffices: await count("SELECT COUNT(*)::int AS n FROM tax_offices WHERE active"),
      collectors: await count("SELECT COUNT(*)::int AS n FROM revenue_collectors WHERE active"),
      banks: await count("SELECT COUNT(*)::int AS n FROM revenue_banks WHERE active"),
      taxpayers: await count("SELECT COUNT(*)::int AS n FROM taxpayers"),
      feeServices: await count("SELECT COUNT(*)::int AS n FROM fee_services WHERE active"),
    };
    await c.query("INSERT INTO revenue_years (year, opened_by, carried) VALUES ($1,$2,$3)", [year, u.username, carried]);
    const bal = await closingBalances(c, year - 1);
    for (const b of bal) await c.query("INSERT INTO revenue_year_balances (year, account_code, opening, final) VALUES ($1,$2,$3,$4)", [year, b.code, r2(b.balance), prev.status === "CLOSED"]);
    await audit(c, { actor: u.username, action: "revenue.year_open", entity: "revenue_year", entityId: year, data: { carried, balances: bal.length, previousStatus: prev.status } });
    return { year, carried, balances: bal.length, provisional: prev.status !== "CLOSED" };
  });
}

/**
 * Closes a year after the completeness check: closing balances frozen, the next year's opening
 * balances made final (and corrected for late postings), the year's revenue book locked.
 */
export async function closeYear(u: AuthUser, year: number, input: { note: string }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  if (!Number.isInteger(year)) throw badRequest("revenue.invalid_year");
  if (typeof input?.note !== "string" || input.note.trim().length < 10) throw badRequest("revenue.reason_required");
  if (year >= new Date().getUTCFullYear()) throw badRequest("revenue.year_not_over");
  const check = await yearEndCheck(u, year);
  if (!check.complete) throw conflict("revenue.year_incomplete", check.checks);
  return tx(async c => {
    const y = (await c.query("SELECT * FROM revenue_years WHERE year = $1 FOR UPDATE", [year])).rows[0];
    if (!y) throw conflict("revenue.year_missing");
    if (y.status === "CLOSED") throw conflict("revenue.year_closed");
    if (!(await c.query("SELECT 1 FROM revenue_years WHERE year = $1", [year + 1])).rows[0]) throw conflict("revenue.next_year_not_open");
    const bal = await closingBalances(c, year);
    const before = new Map((await closingBalances(c, year - 1)).map(b => [b.code, b.balance]));
    for (const b of bal) {
      await c.query(`INSERT INTO revenue_year_balances (year, account_code, opening, closing, final) VALUES ($1,$2,$4,$3,TRUE)
                     ON CONFLICT (year, account_code) DO UPDATE SET closing = $3`, [year, b.code, r2(b.balance), r2(before.get(b.code) ?? 0)]);
      await c.query(`INSERT INTO revenue_year_balances (year, account_code, opening, final) VALUES ($1,$2,$3,TRUE)
                     ON CONFLICT (year, account_code) DO UPDATE SET opening = $3, final = TRUE`, [year + 1, b.code, r2(b.balance)]);
    }
    await c.query("UPDATE revenue_years SET status = 'CLOSED', closed_by = $2, closed_at = now(), close_note = $3, close_checks = $4 WHERE year = $1", [year, u.username, input.note.trim(), check.checks]);
    await audit(c, { actor: u.username, action: "revenue.year_close", entity: "revenue_year", entityId: year, data: { note: input.note.trim(), balances: bal } });
    return { year, status: "CLOSED", balances: bal.length };
  });
}
