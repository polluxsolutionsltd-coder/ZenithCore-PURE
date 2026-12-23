/**
 * Stage 7 (GS 1.2.7) – the daily close and the daily trial balance; the monthly balance of budget execution.
 *
 *  - Daily trial balance for any day, reproduced on request for past days: for every ledger account the
 *    progressive (year-to-date) debits and credits and the day's movements, by class and by GFSM 2014
 *    category, and the totals, which must agree.
 *  - The balances of the cash control accounts of all regions (CC:<governorate>) and of the Central
 *    Treasury's TSA accounts are added up to give the TSA position in the books, for reconciliation with the
 *    Central Bank's daily statement: the balance it reports (entered at the close) and the day's movements on
 *    the imported camt.053 statement lines.
 *  - Treasury HQ closes the days (signed): every day up to the chosen one that has entries, each balanced and
 *    without vouchers awaiting approval. Nothing can then be posted with a closed value date. The trial
 *    balance as closed is fingerprinted; reproducing it later shows whether it is unchanged.
 *  - Monthly balance of budget execution by account (opening, debits, credits, closing), with the
 *    extra-balance accounts of the Treasury (government reserve, repayable credits and loans, deposits to the
 *    Government ...) shown apart; the prefixes come from rule EXTRA_BALANCE_ACCOUNTS.
 */
import crypto from "node:crypto";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { signDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { revenueCategoryNames, summaryName, summaryOf, syncChart } from "../ledger/ledger.service.js";
import { ECONOMIC_CATEGORIES } from "../cash/reports.service.js";
import { today } from "./calendar.service.js";

const READERS = ["ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN", "BUDGET_DIRECTOR"];
const ORDER = "array_position(ARRAY['ASSET','LIABILITY','NET_ASSETS','REVENUE','EXPENSE'], g.class)";
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function category(code: string, revCats: Record<string, [string, string, string]>) {
  const s = summaryOf(code, 2);
  const [p, digits] = s.split(":");
  if (!digits) return { category: p, names: null };
  const e = p === "EXP" ? ECONOMIC_CATEGORIES[digits] : null;
  return { category: s, names: e ?? (p === "REV" && !revCats[digits] ? null : summaryName(s, revCats)) };
}

/** The TSA accounts in the books: the Central Treasury's TSA accounts and the regions' cash control accounts. */
async function cashControlAccounts(c: Db) {
  return (await c.query(
    `SELECT g.code, g.name_en, g.name_ar, g.name_fr, CASE WHEN g.code LIKE 'CC:%' THEN 'REGION' ELSE 'CENTRAL' END AS kind
       FROM gl_accounts g LEFT JOIN bank_accounts b ON 'BANK:' || b.id = g.code
      WHERE g.code LIKE 'CC:%' OR b.kind IN ('TSA_MAIN','TSA_SUB') ORDER BY 4 DESC, g.code`)).rows;
}

async function compute(c: Db, date: string) {
  const y0 = `${date.slice(0, 4)}-01-01`;
  await syncChart(c);
  const revCats = await revenueCategoryNames(c);
  const rows = (await c.query(
    `SELECT g.code, g.class, g.name_en, g.name_ar, g.name_fr,
            COALESCE(SUM(CASE WHEN l.value_date < $1 THEN l.debit - l.credit END), 0)::float8 AS opening,
            COALESCE(SUM(CASE WHEN l.value_date >= $1 THEN l.debit END), 0)::float8 AS debits,
            COALESCE(SUM(CASE WHEN l.value_date >= $1 THEN l.credit END), 0)::float8 AS credits,
            COALESCE(SUM(CASE WHEN l.value_date = $2 THEN l.debit END), 0)::float8 AS day_debits,
            COALESCE(SUM(CASE WHEN l.value_date = $2 THEN l.credit END), 0)::float8 AS day_credits
       FROM gl_accounts g JOIN ledger_entries l ON l.account = g.code AND l.value_date <= $2
      GROUP BY g.code ORDER BY ${ORDER}, g.code`, [y0, date])).rows
    .map((r: any) => ({ ...r, ...category(r.code, revCats), balance: money(r.opening + r.debits - r.credits) }));
  const sum = (k: string) => money(rows.reduce((s: number, r: any) => s + r[k], 0));
  const totals = { opening: sum("opening"), debits: sum("debits"), credits: sum("credits"), dayDebits: sum("day_debits"), dayCredits: sum("day_credits") };
  const digest = crypto.createHash("sha256").update(rows.map((r: any) => `${r.code}|${money(r.opening).toFixed(2)}|${money(r.debits).toFixed(2)}|${money(r.credits).toFixed(2)}`).join("\n")).digest("hex");
  const byCode = new Map(rows.map((r: any) => [r.code, r]));
  const cc = (await cashControlAccounts(c)).map((a: any) => ({ ...a, balance: (byCode.get(a.code) as any)?.balance ?? 0, day: money(((byCode.get(a.code) as any)?.day_debits ?? 0) - ((byCode.get(a.code) as any)?.day_credits ?? 0)) }));
  const tsaBalance = money(cc.reduce((s: number, a: any) => s + a.balance, 0));
  const tsaIds = cc.filter((a: any) => a.kind === "CENTRAL").map((a: any) => a.code.slice(5));
  const stmt = (await c.query(
    `SELECT COUNT(*)::int AS n, COALESCE(SUM(CASE WHEN direction = 'CRDT' THEN amount ELSE -amount END), 0)::float8 AS movement
       FROM bank_statement_lines WHERE booking_date = $1 AND account_id = ANY($2::text[])`, [date, tsaIds])).rows[0];
  const bookMovement = money(cc.filter((a: any) => a.kind === "CENTRAL").reduce((s: number, a: any) => s + a.day, 0));
  return { rows, totals, digest, cashControl: { accounts: cc, tsaBalance, bookMovementCentral: bookMovement, statement: { lines: stmt.n, movement: money(stmt.movement), difference: stmt.n ? money(bookMovement - stmt.movement) : null } } };
}

export async function dailyTrialBalance(u: AuthUser, d?: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  const date = isDate(d) ? d! : addDays(today(), -1);
  if (date > today()) throw badRequest("daily.future_date");
  const c = db();
  const x = await compute(c, date);
  const closed = (await c.query("SELECT d.*, d.day::text AS day, u.username AS closed_by_name FROM gl_days d JOIN users u ON u.id = d.closed_by WHERE d.day = $1", [date])).rows[0];
  const balanced = x.totals.debits === x.totals.credits && x.totals.opening === 0 && x.totals.dayDebits === x.totals.dayCredits;
  const cbs = closed?.cbs_balance == null ? null : Number(closed.cbs_balance);
  return {
    date, ...x, balanced,
    cashControl: { ...x.cashControl, cbsBalance: cbs, difference: cbs === null ? null : money(x.cashControl.tsaBalance - cbs) },
    closed: closed ? { at: closed.closed_at, by: closed.closed_by_name, debits: Number(closed.debits), credits: Number(closed.credits), digest: closed.digest, unchanged: closed.digest === x.digest } : null,
  };
}

/** Days with entries or closed, between two dates (default: the last 31 days). */
export async function listDays(u: AuthUser, q: { from?: string; to?: string }) {
  if (!READERS.includes(u.role)) throw forbidden();
  const to = isDate(q.to) ? q.to! : today(), from = isDate(q.from) ? q.from! : addDays(to, -30);
  const rows = (await db().query(
    `WITH e AS (SELECT value_date AS day, COUNT(*)::int AS entries, SUM(debit)::float8 AS debits, SUM(credit)::float8 AS credits FROM ledger_entries WHERE value_date BETWEEN $1 AND $2 GROUP BY value_date)
     SELECT COALESCE(e.day, d.day)::text AS day, COALESCE(e.entries, 0) AS entries, COALESCE(e.debits, 0) AS debits, COALESCE(e.credits, 0) AS credits,
            d.closed_at, u.username AS closed_by, d.tsa_balance::float8 AS tsa_balance, d.cbs_balance::float8 AS cbs_balance, d.digest
       FROM e FULL JOIN (SELECT * FROM gl_days WHERE day BETWEEN $1 AND $2) d ON d.day = e.day LEFT JOIN users u ON u.id = d.closed_by
      ORDER BY 1 DESC`, [from, to])).rows;
  const lastClosed = (await db().query("SELECT max(day)::text AS d FROM gl_days")).rows[0].d;
  return { from, to, lastClosed, days: rows.map((r: any) => ({ ...r, status: r.closed_at ? "CLOSED" : "OPEN", balanced: money(r.debits) === money(r.credits),
    difference: r.cbs_balance == null ? null : money(r.tsa_balance - r.cbs_balance) })) };
}

/**
 * Closes every open day up to and including `through` that has entries (and `through` itself). The balance on
 * the Central Bank's statement for `through` may be given; the difference with the books is recorded.
 */
export async function closeDays(u: AuthUser, body: { through?: string; cbsBalance?: number | null }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const through = body?.through;
  if (!isDate(through) || through! >= today()) throw badRequest("daily.day_not_ended");
  const cbs = body?.cbsBalance == null || (body.cbsBalance as any) === "" ? null : Number(body.cbsBalance);
  if (cbs !== null && !Number.isFinite(cbs)) throw badRequest("daily.invalid_cbs_balance");
  return tx(async c => {
    await c.query("LOCK TABLE gl_days IN EXCLUSIVE MODE");
    if ((await c.query("SELECT 1 FROM gl_days WHERE day = $1", [through])).rows[0]) throw conflict("daily.already_closed", { day: through });
    if ((await c.query("SELECT 1 FROM gl_years WHERE year = $1", [Number(through!.slice(0, 4))])).rows[0]) throw conflict("ledger.year_closed", { year: Number(through!.slice(0, 4)) });
    const lastClosed = (await c.query("SELECT max(day)::text AS d FROM gl_days")).rows[0].d as string | null;
    if (lastClosed && lastClosed > through!) throw conflict("daily.later_day_closed", { day: lastClosed });
    const days = (await c.query(
      `SELECT DISTINCT value_date::text AS d FROM ledger_entries WHERE value_date <= $1 AND ($2::date IS NULL OR value_date > $2::date)
          AND extract(year FROM value_date) = $3 AND gl_period IS NULL
        AND value_date NOT IN (SELECT day FROM gl_days) ORDER BY 1`, [through, lastClosed, Number(through!.slice(0, 4))])).rows.map((r: any) => r.d);
    if (!days.includes(through)) days.push(through);
    const closed: any[] = [];
    for (const day of days) {
      const pending = (await c.query("SELECT ref FROM journal_vouchers WHERE status = 'SUBMITTED' AND NOT adjustment AND value_date = $1", [day])).rows.map((r: any) => r.ref);
      if (pending.length) throw conflict("daily.pending_vouchers", { day, refs: pending.join(", ") });
      const x = await compute(c, day);
      if (x.totals.dayDebits !== x.totals.dayCredits) throw conflict("daily.unbalanced", { day, debits: x.totals.dayDebits, credits: x.totals.dayCredits });
      const dayCbs = day === through ? cbs : null;
      const sig = await signDecision(c, u.id, { type: "day_close", day, debits: x.totals.debits.toFixed(2), credits: x.totals.credits.toFixed(2), tsa: x.cashControl.tsaBalance.toFixed(2), digest: x.digest });
      await c.query(
        `INSERT INTO gl_days (day, closed_by, debits, credits, day_debits, day_credits, tsa_balance, cbs_balance, digest, signature, signed_payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [day, u.id, x.totals.debits, x.totals.credits, x.totals.dayDebits, x.totals.dayCredits, x.cashControl.tsaBalance, dayCbs, x.digest, sig.signature, sig.payload]);
      closed.push({ day, debits: x.totals.debits, credits: x.totals.credits, dayDebits: x.totals.dayDebits, tsaBalance: x.cashControl.tsaBalance,
        cbsBalance: dayCbs, difference: dayCbs === null ? null : money(x.cashControl.tsaBalance - dayCbs) });
    }
    await audit(c, { actor: u.username, action: "ledger.days_close", entity: "gl_day", entityId: through!, data: { days: closed.length, from: days[0], through, cbsBalance: cbs } });
    return { through, closed };
  });
}

/** Monthly balance of budget execution by account, with the extra-balance accounts apart. */
export async function budgetExecution(u: AuthUser, m?: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  const month = /^\d{4}-\d{2}$/.test(m ?? "") ? m! : today().slice(0, 7);
  const from = `${month}-01`, to = addDays(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10), -1);
  const c = db();
  await syncChart(c);
  const prefixes: string[] = (await getRule("EXTRA_BALANCE_ACCOUNTS", [], to, c))?.prefixes ?? ["DEP", "LOAN", "DEBT", "RES"];
  const rows = (await c.query(
    `SELECT g.code, g.class, g.name_en, g.name_ar, g.name_fr,
            COALESCE(SUM(CASE WHEN l.value_date < $1 THEN l.debit - l.credit END), 0)::float8 AS opening,
            COALESCE(SUM(CASE WHEN l.value_date >= $1 THEN l.debit END), 0)::float8 AS debits,
            COALESCE(SUM(CASE WHEN l.value_date >= $1 THEN l.credit END), 0)::float8 AS credits
       FROM gl_accounts g JOIN ledger_entries l ON l.account = g.code AND l.value_date <= $2
      GROUP BY g.code ORDER BY ${ORDER}, g.code`, [from, to])).rows
    .map((r: any) => ({ ...r, section: prefixes.includes(r.code.split(":")[0]) ? "EXTRA" : "BALANCE", closing: money(r.opening + r.debits - r.credits) }));
  const tot = (rs: any[]) => ({ opening: money(rs.reduce((s, r) => s + r.opening, 0)), debits: money(rs.reduce((s, r) => s + r.debits, 0)), credits: money(rs.reduce((s, r) => s + r.credits, 0)), closing: money(rs.reduce((s, r) => s + r.closing, 0)) });
  const bal = rows.filter((r: any) => r.section === "BALANCE"), extra = rows.filter((r: any) => r.section === "EXTRA");
  return { month, from, to, extraPrefixes: prefixes, rows, totals: { balance: tot(bal), extra: tot(extra), all: tot(rows) } };
}
