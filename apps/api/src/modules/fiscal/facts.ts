/**
 * Stage 8 (FP 7) – the facts the fiscal reports are built from, read from the books of record:
 *
 *  revenue      the revenue book (revenue_entries: collections, refunds as negative amounts, the central and
 *               governorate shares once shared – counted central until shared), plus the revenue posted from
 *               regional batches (central section to the ledger, local section to the local ledgers)
 *  expenditure  the ledger's expenditure accounts (payments and other postings, by budget line), plus the
 *               local ledgers' expenditure from regional batches
 *  allocations  funds authorised to spending units, by type: AUTHORIZED (issues), RECOVERED (withdrawals),
 *               OFFSET (moves between classifications) – sub-warrants where a ministry releases in three
 *               tiers, Treasury warrants where it releases in two
 *  TSA          the balance of the Central Treasury's TSA accounts and the regions' cash control accounts
 *  financing    loan disbursements by lender category and repayments of principal, from the debt register
 */
import { Db } from "../../db/index.js";
import { getRule } from "../rules/rules.service.js";
import { tiersOf } from "../budget/funds.service.js";

export const money = (n: any) => Math.round(Number(n) * 100) / 100;
export const today = () => new Date().toISOString().slice(0, 10);
export const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
export const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const monthEnd = (y: number, m: number) => addDays(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10), -1);
export const pad2 = (n: number) => String(n).padStart(2, "0");

/* ---------------- working days ---------------- */

export async function workCalendar(c: Db, date: string) {
  const r = await getRule("FISCAL_CALENDAR", [], date, c);
  const att = await getRule("ATTENDANCE", [], date, c);
  return { weekend: (r?.weekend ?? [5, 6]) as number[], holidays: new Set<string>([...(r?.holidays ?? []), ...(att?.holidays ?? [])]) };
}
export function isWorking(cal: { weekend: number[]; holidays: Set<string> }, d: string) {
  return !cal.weekend.includes(new Date(d + "T00:00:00Z").getUTCDay()) && !cal.holidays.has(d);
}
export function previousWorkingDay(cal: any, d: string) { let x = addDays(d, -1); while (!isWorking(cal, x)) x = addDays(x, -1); return x; }
/** The n working days ending on d (d itself if it is a working day). */
export function workingDaysEnding(cal: any, d: string, n: number) {
  const out: string[] = []; let x = d;
  while (out.length < n) { if (isWorking(cal, x)) out.unshift(x); x = addDays(x, -1); }
  return out;
}
export function workingDaysBetween(cal: any, from: string, to: string) {
  let n = 0; for (let x = from; x <= to; x = addDays(x, 1)) if (isWorking(cal, x)) n++;
  return n;
}

/* ---------------- revenue ---------------- */

/** Revenue facts (one row per entry): value date, code, governorate, central and local shares, refund flag. */
export const REVENUE_SQL = `
  SELECT e.value_date AS d, e.revenue_code AS code, e.governorate AS gov,
         COALESCE(e.central, e.amount - COALESCE(e.local, 0)) AS central, COALESCE(e.local, 0) AS local, e.amount AS amount,
         (e.source = 'REFUND') AS refund
    FROM revenue_entries e
   WHERE e.share_status <> 'INCORRECT' AND (e.share_status <> 'NONE' OR e.source = 'DEBT_RECEIPT') AND e.source <> 'OFFICE_TRANSFER'
  UNION ALL
  SELECT l.value_date, split_part(l.account, ':', 2), rb.governorate, l.credit - l.debit, 0, l.credit - l.debit, FALSE
    FROM ledger_entries l JOIN regional_batches rb ON rb.ref = l.journal
   WHERE l.source = 'regional_batch' AND l.account LIKE 'REV:%'
  UNION ALL
  SELECT value_date, split_part(account, ':', 2), governorate, 0, credit - debit, credit - debit, FALSE
    FROM local_ledger_entries WHERE account LIKE 'REV:%'`;

/* ---------------- expenditure ---------------- */

/** Expenditure facts: value date, economic code, budget line, governorate, ministry, unit, function, programme, central and local amounts. */
export const EXPENDITURE_SQL = `
  SELECT l.value_date AS d, split_part(l.account, ':', 2) AS economic, l.budget_line_id AS line,
         COALESCE(rb.governorate, su.governorate) AS gov, b.ministry_id, b.spending_unit_id, b.functional, b.programme, b.fund,
         (l.debit - l.credit) AS central, 0::numeric AS local
    FROM ledger_entries l
    LEFT JOIN budget_lines b ON b.id = l.budget_line_id LEFT JOIN orgs su ON su.id = b.spending_unit_id
    LEFT JOIN regional_batches rb ON l.source = 'regional_batch' AND rb.ref = l.journal
   WHERE l.account LIKE 'EXP:%' AND l.source <> 'year_end'
  UNION ALL
  SELECT value_date, split_part(account, ':', 2), NULL, governorate, NULL, NULL, NULL, NULL, NULL, 0, debit - credit
    FROM local_ledger_entries WHERE account LIKE 'EXP:%'`;

/** Payments (ledger expenditure) by budget line between two dates. */
export async function paidByLine(c: Db, from: string, to: string): Promise<Map<string, number>> {
  const rows = (await c.query(
    `SELECT budget_line_id AS line, SUM(debit - credit)::float8 AS paid FROM ledger_entries
      WHERE account LIKE 'EXP:%' AND budget_line_id IS NOT NULL AND source <> 'year_end' AND value_date BETWEEN $1 AND $2 GROUP BY 1`, [from, to])).rows;
  return new Map(rows.map((r: any) => [r.line, money(r.paid)]));
}

/* ---------------- allocations ---------------- */

export type Alloc = { auth: number; rec: number; off: number; net: number };
const zero = (): Alloc => ({ auth: 0, rec: 0, off: 0, net: 0 });

/**
 * Funds authorised to spending units on each line, by type, approved between two dates: sub-warrants (tier 2)
 * for ministries in three tiers, Treasury warrants for ministries in two.
 */
export async function allocations(c: Db, year: number, from: string, to: string): Promise<Map<string, Alloc>> {
  const out = new Map<string, Alloc>();
  const add = (line: string, kind: string, amount: number) => {
    const a = out.get(line) ?? zero();
    if (kind === "ISSUE") a.auth = money(a.auth + amount);
    else if (kind === "WITHDRAWAL") a.rec = money(a.rec + amount);
    else a.off = money(a.off + amount);
    a.net = money(a.auth - a.rec + a.off);
    out.set(line, a);
  };
  const tiers = new Map<string, number>();
  for (const m of (await c.query("SELECT DISTINCT ministry_id FROM budget_lines WHERE year = $1", [year])).rows) tiers.set(m.ministry_id, await tiersOf(c, m.ministry_id));
  const sw = (await c.query(
    `SELECT x.budget_line_id AS line, b.ministry_id, s.kind, x.amount::float8 AS amount FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id JOIN budget_lines b ON b.id = x.budget_line_id
      WHERE s.tier = 2 AND s.status = 'APPROVED' AND b.year = $1 AND s.decided_at::date BETWEEN $2 AND $3`, [year, from, to])).rows;
  for (const r of sw) if (tiers.get(r.ministry_id) === 3) add(r.line, r.kind, r.amount);
  const w = (await c.query(
    `SELECT wl.budget_line_id AS line, b.ministry_id, w.kind, wl.amount::float8 AS amount FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id JOIN budget_lines b ON b.id = wl.budget_line_id
      WHERE w.status = 'APPROVED' AND b.year = $1 AND w.decided_at::date BETWEEN $2 AND $3`, [year, from, to])).rows;
  for (const r of w) if (tiers.get(r.ministry_id) !== 3) add(r.line, r.kind, r.amount);
  return out;
}
export const allocOf = (m: Map<string, Alloc>, line: string) => m.get(line) ?? zero();

/** Treasury warrants (net of withdrawals) approved between two dates, over all lines of the year. */
export async function treasuryWarrants(c: Db, year: number, from: string, to: string) {
  return money((await c.query(
    `SELECT COALESCE(SUM(CASE WHEN w.kind = 'WITHDRAWAL' THEN -wl.amount ELSE wl.amount END), 0)::float8 AS n
       FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id WHERE w.status = 'APPROVED' AND w.year = $1 AND w.decided_at::date BETWEEN $2 AND $3`, [year, from, to])).rows[0].n);
}

/* ---------------- commitments ---------------- */

/** Commitments by line: made between two dates, and outstanding now (amount less drawn) for those made up to `to`. */
export async function commitmentsByLine(c: Db, year: number, from: string, to: string) {
  const rows = (await c.query(
    `SELECT k.budget_line_id AS line,
            COALESCE(SUM(k.amount) FILTER (WHERE k.created_at::date BETWEEN $2 AND $3 AND k.status NOT IN ('CANCELLED','REFUSED')), 0)::float8 AS made,
            COALESCE(SUM(k.amount - commitment_consumed(k.id)) FILTER (WHERE k.created_at::date <= $3 AND k.status IN ('PENDING_VISA','ACTIVE')), 0)::float8 AS outstanding,
            COALESCE(SUM(k.amount) FILTER (WHERE k.created_at::date <= $3 AND k.status IN ('ACTIVE','CLOSED')), 0)::float8 AS accepted,
            COALESCE(SUM(k.amount) FILTER (WHERE k.created_at::date <= $3 AND k.status = 'PENDING_VISA'), 0)::float8 AS pending
       FROM commitments k JOIN budget_lines b ON b.id = k.budget_line_id WHERE b.year = $1 GROUP BY 1`, [year, from, to])).rows;
  return new Map(rows.map((r: any) => [r.line, { made: money(r.made), outstanding: money(r.outstanding), accepted: money(r.accepted), pending: money(r.pending) }]));
}

/* ---------------- TSA ---------------- */

/** The TSA balance in the books at the end of a day: the Central Treasury's TSA accounts and the regions' cash control accounts. */
export async function tsaBalance(c: Db, at: string) {
  return money((await c.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::float8 AS b FROM ledger_entries l
      WHERE l.value_date <= $1 AND (l.account LIKE 'CC:%' OR l.account IN (SELECT 'BANK:' || id FROM bank_accounts WHERE kind IN ('TSA_MAIN','TSA_SUB')))`, [at])).rows[0].b);
}

/** Movement of the TSA between two dates, without balances brought over from the legacy system (not flows). */
export async function tsaFlow(c: Db, from: string, to: string) {
  return money((await c.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::float8 AS b FROM ledger_entries l
      WHERE l.value_date BETWEEN $1 AND $2 AND l.source <> 'opening_balance'
        AND (l.account LIKE 'CC:%' OR l.account IN (SELECT 'BANK:' || id FROM bank_accounts WHERE kind IN ('TSA_MAIN','TSA_SUB')))`, [from, to])).rows[0].b);
}

/** Net increase of amounts the Treasury holds for others (governorate shares, deposits) between two dates. */
export async function heldForOthers(c: Db, from: string, to: string) {
  return money((await c.query(
    `SELECT COALESCE(SUM(credit - debit), 0)::float8 AS b FROM ledger_entries
      WHERE value_date BETWEEN $1 AND $2 AND source <> 'opening_balance' AND (account LIKE 'GOV:%' OR account LIKE 'DEP:%')`, [from, to])).rows[0].b);
}

/* ---------------- financing ---------------- */

export const FINANCING_ROWS = [
  ["DOMESTIC", ["DOM_CENTRAL_BANK", "DOM_BONDS", "DOM_BANKS", "DOM_OTHER"]],
  ["FOREIGN", ["FOR_IFI", "FOR_IDO", "FOR_STATES", "FOR_BANKS", "FOR_OTHER"]],
] as const;

/** Category of a borrowing instrument in the financing scheme: rule FINANCING_SCHEME, by lender code first, then kind. */
export function financingCategory(scheme: any, x: { lender_code: string | null; lender_kind: string | null; residency: string | null; kind: string }) {
  if (x.lender_code && scheme?.byLender?.[x.lender_code]) return scheme.byLender[x.lender_code];
  if (x.kind === "SECURITY") return x.residency === "EXTERNAL" ? "FOR_OTHER" : "DOM_BONDS";
  const foreign = x.residency === "EXTERNAL";
  const k = x.lender_kind ?? "OTHER";
  const m: Record<string, string> = foreign
    ? { MULTILATERAL: "FOR_IFI", BILATERAL: "FOR_STATES", COMMERCIAL: "FOR_BANKS", BONDHOLDERS: "FOR_OTHER", OTHER: "FOR_OTHER", CENTRAL_BANK: "FOR_OTHER", DOMESTIC_BANK: "FOR_BANKS" }
    : { CENTRAL_BANK: "DOM_CENTRAL_BANK", DOMESTIC_BANK: "DOM_BANKS", BONDHOLDERS: "DOM_BONDS", COMMERCIAL: "DOM_BANKS", OTHER: "DOM_OTHER", MULTILATERAL: "DOM_OTHER", BILATERAL: "DOM_OTHER" };
  return (scheme?.byKind?.[`${foreign ? "FOREIGN" : "DOMESTIC"}:${k}`]) ?? m[k] ?? (foreign ? "FOR_OTHER" : "DOM_OTHER");
}

/** Loan receipts (disbursements of borrowing, in pounds) between two dates, with their category and term. */
export async function loanReceipts(c: Db, from: string, to: string) {
  const scheme = await getRule("FINANCING_SCHEME", [], to, c);
  const rows = (await c.query(
    `SELECT d.value_date::text AS d, d.amount_syp::float8 AS amount, d.direct_payment, i.kind, i.term, i.residency, i.lender_code, l.kind AS lender_kind
       FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code
      WHERE d.side = 'BORROWING' AND d.record_type = 'ACTUAL' AND i.kind NOT IN ('GRANT','GUARANTEE') AND d.value_date BETWEEN $1 AND $2`, [from, to])).rows;
  return rows.map((r: any) => ({ ...r, category: financingCategory(scheme, r) }));
}

/** Principal repaid on the Government's own borrowing between two dates (in pounds). */
export async function principalRepaid(c: Db, from: string, to: string) {
  return money((await c.query(
    `SELECT COALESCE(SUM(CASE WHEN p.amount > 0 THEN p.principal * p.amount_syp / p.amount ELSE 0 END), 0)::float8 AS n
       FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
      WHERE p.type = 'PAID' AND o.side = 'BORROWING' AND i.kind NOT IN ('GUARANTEE','GRANT') AND p.value_date BETWEEN $1 AND $2`, [from, to])).rows[0].n);
}

/** Grants received in cash between two dates (in pounds). */
export async function grantReceipts(c: Db, from: string, to: string) {
  return money((await c.query(
    `SELECT COALESCE(SUM(d.amount_syp), 0)::float8 AS n FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
      WHERE d.side = 'BORROWING' AND d.record_type = 'ACTUAL' AND i.kind = 'GRANT' AND d.value_date BETWEEN $1 AND $2`, [from, to])).rows[0].n);
}

/* ---------------- categories ---------------- */

export async function revenueCategories(c: Db): Promise<Record<string, any>> {
  return (await getRule("REVENUE_CATEGORIES", [], today(), c))?.categories ?? {};
}
