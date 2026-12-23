/**
 * Stage 7 (GS 1.4.1, 1.4.2) – fiscal years.
 *
 *  - The accounts of a new year are prepared by Treasury HQ ahead of 1 January: its calendar is confirmed
 *    (calendar months unless another was defined) and accounts not to be used from that year are retired.
 *  - The former year stays open beside the new one – postings, adjustment vouchers in its adjustment period –
 *    until Treasury HQ confirms it is finalised and closes it (signed). Then nothing can be posted to it or
 *    changed in it; it can only be queried and reported on.
 *  - Closing a year (after the commitments are carried forward or lapse, in the statements module):
 *      revenue balances by classification go to the credit side, and expenditure balances to the debit side,
 *      of the State Consolidated Fund (NET:ACCUMULATED); its balance, and every other balance-sheet account,
 *      is carried forward as the new year's opening balance; revenue collected and refunded by classification
 *      and month is recorded for the former year; its adjustment period closes.
 *  - Once a year is locked, its detail entries may be purged to save space: they are first summarised by
 *    account, budget line and month (posted as summary entries, so every balance and report total is
 *    unchanged) and archived complete (gzip, SHA-256); a purged year can be restored from its archive.
 */
import crypto from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { signDecision } from "../esign/esign.service.js";
import { insertPeriodClose } from "../ledger/ledger.service.js";
import { confirmIn, generate, periodsOf, today } from "./calendar.service.js";

const READERS = ["ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN", "BUDGET_DIRECTOR"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const thisYear = () => new Date().getFullYear();
export const SCF = "NET:ACCUMULATED";

export async function listYears(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const first = Number(((await c.query("SELECT min(value_date)::text AS d FROM ledger_entries")).rows[0].d ?? today()).slice(0, 4));
  const out: any[] = [];
  for (let y = Math.min(first, thisYear()); y <= thisYear() + 1; y++) {
    const closed = (await c.query("SELECT g.closed_at, u.username AS closed_by, g.revenue::float8 AS revenue, g.expenditure::float8 AS expenditure FROM gl_years g JOIN users u ON u.id = g.closed_by WHERE g.year = $1", [y])).rows[0];
    const opened = (await c.query("SELECT o.opened_at, u.username AS opened_by, o.retired FROM gl_open_years o JOIN users u ON u.id = o.opened_by WHERE o.year = $1", [y])).rows[0];
    const cal = await periodsOf(c, y);
    const adj = cal.periods.find(p => p.adjustment)!;
    const adjClosed = !!(await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [adj.key])).rows[0];
    const adjEntries = (await c.query("SELECT count(*)::int AS n FROM ledger_entries WHERE gl_period = $1", [adj.key])).rows[0].n;
    const entries = (await c.query("SELECT count(*)::int AS n FROM ledger_entries WHERE extract(year FROM value_date) = $1", [y])).rows[0].n;
    const archive = (await c.query("SELECT status, rows, summary_rows, sha256, purged_at, restored_at FROM gl_archives WHERE year = $1", [y])).rows[0] ?? null;
    const status = closed ? "CLOSED" : y > thisYear() ? (opened ? "PREPARED" : "NOT_PREPARED") : "OPEN";
    out.push({ year: y, status, former: status === "OPEN" && y < thisYear(), entries, frequency: cal.frequency, calendarConfirmed: cal.confirmed,
      adjustment: { key: adj.key, status: adjClosed ? "CLOSED" : "OPEN", entries: adjEntries }, opened: opened ?? null, closed: closed ?? null, archive,
      actions: u.role !== "TREASURY_HQ" ? [] : [
        ...(y >= thisYear() && !opened && !closed ? ["prepare"] : []),
        ...(closed && (!archive || archive.status === "RESTORED") ? ["purge"] : []),
        ...(archive?.status === "PURGED" ? ["restore"] : []),
      ] });
  }
  return out.reverse();
}

/** Prepares the accounts of a year (the current or the next one): calendar confirmed, accounts retired from it. */
export async function prepareYear(u: AuthUser, y: any, body: { retire?: string[] }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = Number(y);
  if (![thisYear(), thisYear() + 1].includes(year)) throw badRequest("years.invalid_year");
  const retire = Array.isArray(body?.retire) ? [...new Set(body.retire.map(String))] : [];
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM gl_open_years WHERE year = $1", [year])).rows[0]) throw conflict("years.already_prepared", { year });
    const cal = await periodsOf(c, year);
    if (!cal.confirmed) await confirmIn(c, u, year, "MONTH", generate(year, "MONTH").map(p => ({ name: p.name, start: p.start, end: p.end! })));
    for (const code of retire) {
      const acc = (await c.query("SELECT code FROM gl_accounts WHERE code = $1", [code])).rows[0];
      if (!acc) throw badRequest("ledger.unknown_account", { code });
      await c.query("UPDATE gl_accounts SET retired_from = $2, updated_by = $3, updated_at = now() WHERE code = $1", [code, year, u.id]);
    }
    await c.query("INSERT INTO gl_open_years (year, opened_by, retired) VALUES ($1,$2,$3)", [year, u.id, retire]);
    await audit(c, { actor: u.username, action: "ledger.year_prepare", entity: "gl_year", entityId: String(year), data: { frequency: cal.confirmed ? cal.frequency : "MONTH", retired: retire } });
    return { year, status: "PREPARED", frequency: cal.confirmed ? cal.frequency : "MONTH", retired: retire };
  });
}

/**
 * The closing entries of a year: revenue to the credit and expenditure to the debit of the State Consolidated
 * Fund, one line per classification. Returns the totals.
 */
export async function closingEntries(c: Db, year: number) {
  const bal = (await c.query(
    `SELECT account, SUM(debit - credit)::float8 AS b FROM ledger_entries
      WHERE (account LIKE 'REV:%' OR account LIKE 'EXP:%') AND value_date <= $1 GROUP BY account HAVING SUM(debit - credit) <> 0 ORDER BY account`, [`${year}-12-31`])).rows;
  let revenue = 0, expenditure = 0;
  const journal = `YE-${year}`, vd = `${year}-12-31`;
  const put = (account: string, d: number, cr: number, memo: string) => c.query(
    "INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'year_end',$1,$5,$6)", [journal, account, d, cr, memo, vd]);
  for (const r of bal) {
    const b = money(r.b);
    if (r.account.startsWith("REV:")) revenue = money(revenue - b); else expenditure = money(expenditure + b);
    await put(r.account, b < 0 ? -b : 0, b > 0 ? b : 0, `Year-end close ${year}: to the State Consolidated Fund`);
  }
  if (revenue !== 0) await put(SCF, revenue < 0 ? -revenue : 0, revenue > 0 ? revenue : 0, `Revenue of ${year} to the State Consolidated Fund`);
  if (expenditure !== 0) await put(SCF, expenditure > 0 ? expenditure : 0, expenditure < 0 ? -expenditure : 0, `Expenditure of ${year} to the State Consolidated Fund`);
  return { revenue, expenditure };
}

/** After the closing entries, inside the year-end close: monthly revenue, opening balances, adjustment period. */
export async function afterClose(c: Db, u: AuthUser, year: number) {
  await c.query("DELETE FROM gl_revenue_months WHERE year = $1", [year]);
  await c.query(
    `INSERT INTO gl_revenue_months (year, code, month, collected, refunded)
     SELECT $1::int, split_part(account, ':', 2), extract(month FROM value_date)::int, SUM(credit), SUM(debit)
       FROM ledger_entries WHERE account LIKE 'REV:%' AND extract(year FROM value_date) = $1::int AND source <> 'year_end'
      GROUP BY 2, 3`, [year]);
  await c.query("DELETE FROM gl_opening_balances WHERE year = $1", [year + 1]);
  await c.query(
    `INSERT INTO gl_opening_balances (year, account, balance)
     SELECT $1, l.account, SUM(l.debit - l.credit) FROM ledger_entries l JOIN gl_accounts g ON g.code = l.account
      WHERE g.class IN ('ASSET','LIABILITY','NET_ASSETS') AND l.value_date <= $2 GROUP BY l.account HAVING SUM(l.debit - l.credit) <> 0`, [year + 1, `${year}-12-31`]);
  const adj = `${year}-ADJ`;
  if (!(await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [adj])).rows[0]) {
    const t = (await c.query("SELECT COALESCE(SUM(debit),0)::float8 AS d, COALESCE(SUM(credit),0)::float8 AS c FROM ledger_entries WHERE gl_period = $1", [adj])).rows[0];
    await insertPeriodClose(c, u, adj, t.d, t.c);
  }
  const scf = (await c.query("SELECT balance::float8 AS b FROM gl_opening_balances WHERE year = $1 AND account = $2", [year + 1, SCF])).rows[0]?.b ?? 0;
  return { scfCarriedForward: money(-scf) };
}

export async function revenueMonths(u: AuthUser, y: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = Number(y);
  const rows = (await db().query(
    `SELECT m.code, r.name_en, r.name_ar, r.name_fr, m.month, m.collected::float8 AS collected, m.refunded::float8 AS refunded, (m.collected - m.refunded)::float8 AS net
       FROM gl_revenue_months m LEFT JOIN revenue_codes r ON r.code = m.code WHERE m.year = $1 ORDER BY m.code, m.month`, [year])).rows;
  return { year, rows };
}

export async function openingBalances(u: AuthUser, y: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = Number(y);
  const rows = (await db().query(
    `SELECT o.account, g.class, g.name_en, g.name_ar, g.name_fr, o.balance::float8 AS balance
       FROM gl_opening_balances o JOIN gl_accounts g ON g.code = o.account WHERE o.year = $1
      ORDER BY array_position(ARRAY['ASSET','LIABILITY','NET_ASSETS'], g.class), o.account`, [year])).rows;
  return { year, rows, total: money(rows.reduce((s: number, r: any) => s + r.balance, 0)) };
}

const COLS = ["id", "journal", "posted_at", "account", "budget_line_id", "debit", "credit", "source", "source_ref", "memo", "fc_currency", "fc_amount", "value_date", "gl_period"];

/** Purges the detail entries of a locked year after summarising and archiving them. Treasury HQ, signed. */
export async function purgeYear(u: AuthUser, y: any) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = Number(y);
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM gl_years WHERE year = $1", [year])).rows[0]) throw conflict("years.not_locked", { year });
    const prev = (await c.query("SELECT status FROM gl_archives WHERE year = $1 FOR UPDATE", [year])).rows[0];
    if (prev?.status === "PURGED") throw conflict("years.already_purged", { year });
    await c.query("SELECT set_config('zc.ledger_bypass', 'on', true)");
    const detail = (await c.query(
      `SELECT ${COLS.map(k => k === "value_date" ? "value_date::text AS value_date" : k === "posted_at" ? "posted_at::text AS posted_at" : k === "debit" || k === "credit" || k === "fc_amount" ? `${k}::text AS ${k}` : k).join(", ")}
         FROM ledger_entries WHERE extract(year FROM value_date) = $1 AND source NOT IN ('year_end','purge_summary') ORDER BY id`, [year])).rows;
    if (!detail.length) throw conflict("years.nothing_to_purge", { year });
    const before = (await c.query("SELECT account, SUM(debit)::numeric AS d, SUM(credit)::numeric AS c FROM ledger_entries WHERE extract(year FROM value_date) = $1 GROUP BY account ORDER BY account", [year])).rows;
    // 1. complete archive of the detail, checksummed
    const json = JSON.stringify({ year, columns: COLS, rows: detail.map((r: any) => COLS.map(k => r[k] ?? null)) });
    const sha256 = crypto.createHash("sha256").update(json).digest("hex");
    const data = gzipSync(Buffer.from(json)).toString("base64");
    // 2. summarise to a higher level: one entry per account, budget line, month and side
    const sum = await c.query(
      `INSERT INTO ledger_entries (journal, account, budget_line_id, debit, credit, source, source_ref, memo, value_date, gl_period)
       SELECT 'SUM-' || to_char(value_date, 'YYYY-MM'), account, budget_line_id, SUM(debit), SUM(credit), 'purge_summary', 'SUM-' || to_char(value_date, 'YYYY-MM'),
              'Summary of ' || COUNT(*) || ' entries (detail archived)', (date_trunc('month', value_date) + interval '1 month - 1 day')::date, gl_period
         FROM ledger_entries WHERE extract(year FROM value_date) = $1 AND source NOT IN ('year_end','purge_summary')
        GROUP BY to_char(value_date, 'YYYY-MM'), account, budget_line_id, gl_period, (date_trunc('month', value_date) + interval '1 month - 1 day')::date
       RETURNING id`, [year]);
    // 3. purge the detail
    await c.query("DELETE FROM ledger_entries WHERE extract(year FROM value_date) = $1 AND source NOT IN ('year_end','purge_summary') AND id = ANY($2::bigint[])", [year, detail.map((r: any) => r.id)]);
    const after = (await c.query("SELECT account, SUM(debit)::numeric AS d, SUM(credit)::numeric AS c FROM ledger_entries WHERE extract(year FROM value_date) = $1 GROUP BY account ORDER BY account", [year])).rows;
    if (JSON.stringify(before.map((r: any) => [r.account, money(r.d), money(r.c)])) !== JSON.stringify(after.map((r: any) => [r.account, money(r.d), money(r.c)]))) throw conflict("years.purge_totals_changed");
    await c.query(
      `INSERT INTO gl_archives (year, status, rows, summary_rows, sha256, data, purged_by) VALUES ($1,'PURGED',$2,$3,$4,$5,$6)
       ON CONFLICT (year) DO UPDATE SET status = 'PURGED', rows = $2, summary_rows = $3, sha256 = $4, data = $5, purged_by = $6, purged_at = now(), restored_by = NULL, restored_at = NULL`,
      [year, detail.length, sum.rows.length, sha256, data, u.id]);
    const sig = await signDecision(c, u.id, { type: "year_purge", year, rows: detail.length, sha256 });
    await audit(c, { actor: u.username, action: "ledger.year_purge", entity: "gl_year", entityId: String(year), data: { rows: detail.length, summaries: sum.rows.length, sha256, signature: sig.fingerprint } });
    return { year, status: "PURGED", rows: detail.length, summaryRows: sum.rows.length, sha256 };
  });
}

/** Restores the detail entries of a purged year from its archive (checksum verified). Treasury HQ. */
export async function restoreYear(u: AuthUser, y: any) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = Number(y);
  return tx(async c => {
    const a = (await c.query("SELECT * FROM gl_archives WHERE year = $1 FOR UPDATE", [year])).rows[0];
    if (!a) throw notFound("years.no_archive");
    if (a.status !== "PURGED") throw conflict("years.not_purged", { year });
    const json = gunzipSync(Buffer.from(a.data, "base64")).toString("utf8");
    if (crypto.createHash("sha256").update(json).digest("hex") !== a.sha256) throw conflict("years.archive_corrupt", { year });
    const { columns, rows } = JSON.parse(json);
    await c.query("SELECT set_config('zc.ledger_bypass', 'on', true)");
    await c.query("DELETE FROM ledger_entries WHERE extract(year FROM value_date) = $1 AND source = 'purge_summary'", [year]);
    for (let i = 0; i < rows.length; i += 400) {
      const chunk = rows.slice(i, i + 400), vals: any[] = [], ph: string[] = [];
      chunk.forEach((r: any[], j: number) => { ph.push(`(${columns.map((_: any, k: number) => `$${j * columns.length + k + 1}`).join(",")})`); vals.push(...r); });
      await c.query(`INSERT INTO ledger_entries (${columns.join(", ")}) VALUES ${ph.join(",")}`, vals);
    }
    await c.query("UPDATE gl_archives SET status = 'RESTORED', restored_by = $2, restored_at = now() WHERE year = $1", [year, u.id]);
    await audit(c, { actor: u.username, action: "ledger.year_restore", entity: "gl_year", entityId: String(year), data: { rows: rows.length, sha256: a.sha256 } });
    return { year, status: "RESTORED", rows: rows.length };
  });
}
