/**
 * FMIS 4 – Financial statements and year-end close.
 *
 *  - Statement of cash receipts and payments (IPSAS cash basis) for a fiscal year, from
 *    the ledger: receipts by revenue code, amounts collected for governorates, payments
 *    by economic code, other movements, and cash at the start and end; it must reconcile.
 *    Opening balances brought from the legacy system count as opening cash.
 *  - Statement of comparison of budget and actual amounts: original and final budget,
 *    actual payments in the line's currency, difference, and open commitments.
 *  - Notes: open commitments by ministry and the fixed-asset register by class
 *    (memorandum: outside cash receipts and payments).
 *  - Year-end close (Treasury HQ, signed), once the year has ended and its checklist is
 *    clear: open commitments carry forward to next year's matching line, or lapse; revenue
 *    and expenditure close into the accumulated surplus or deficit; the year is locked.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { assetSummary, MEMO_ACCOUNTS_SQL } from "../assets/assets.service.js";
import { syncChart } from "../ledger/ledger.service.js";

const READERS = ["ACCOUNTANT", "TREASURY_HQ", "BUDGET_DIRECTOR", "AUDITOR", "ADMIN"];
const IN_APPROVAL = ["SUBMITTED", "AWAITING_VISA", "AWAITING_RTO", "AWAITING_HQ"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const thisYear = () => new Date().getFullYear();

function checkYear(y: any) {
  const year = Number(y ?? thisYear());
  if (!Number.isInteger(year) || year < 2000 || year > thisYear()) throw badRequest("statements.invalid_year");
  return year;
}
const span = (year: number) => ({ from: `${year}-01-01`, to: year === thisYear() ? today() : `${year}-12-31` });
/** Ledger rows that are movements of the year: not memorandum, not the closing entry, not legacy opening balances. */
const MOVES = `value_date BETWEEN $1 AND $2 AND source <> 'year_end' AND source <> 'opening_balance' AND NOT ${MEMO_ACCOUNTS_SQL}`;

async function yearClose(c: Db, year: number) {
  const r = (await c.query("SELECT y.*, y.revenue::float8 AS revenue, y.expenditure::float8 AS expenditure, u.username AS closed_by_name FROM gl_years y JOIN users u ON u.id = y.closed_by WHERE y.year = $1", [year])).rows[0];
  if (!r) return null;
  const valid = await verifyDecision(c, r.closed_by, r.signed_payload, r.signature);
  return { year, closedAt: r.closed_at, closedBy: r.closed_by_name, revenue: r.revenue, expenditure: r.expenditure, carried: r.carried, lapsed: r.lapsed, signatureValid: valid };
}

export async function years(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const r = (await db().query(
    `SELECT DISTINCT y FROM (SELECT year AS y FROM budget_lines UNION SELECT extract(year FROM value_date)::int FROM ledger_entries) t WHERE y <= $1 ORDER BY y DESC`, [thisYear()])).rows;
  return r.map((x: any) => x.y);
}

export async function cashStatement(u: AuthUser, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = checkYear(y), { from, to } = span(year), c = db();
  await syncChart(c); // names for every account posted to
  const group = async (prefix: string, sign: 1 | -1) => (await c.query(
    `SELECT l.account, g.name_en, g.name_ar, g.name_fr, (${sign} * SUM(l.credit - l.debit))::float8 AS amount
       FROM ledger_entries l LEFT JOIN gl_accounts g ON g.code = l.account
      WHERE l.account LIKE $3 AND ${MOVES.replace(/value_date|source|account/g, m => "l." + m)}
      GROUP BY l.account, g.name_en, g.name_ar, g.name_fr HAVING SUM(l.credit - l.debit) <> 0 ORDER BY l.account`, [from, to, prefix])).rows;
  const receipts = await group("REV:%", 1);
  const governorates = await group("GOV:%", 1);
  const payments = await group("EXP:%", -1);
  const other = (await c.query(
    `SELECT l.account, g.name_en, g.name_ar, g.name_fr, SUM(l.credit - l.debit)::float8 AS amount
       FROM ledger_entries l LEFT JOIN gl_accounts g ON g.code = l.account
      WHERE l.account NOT LIKE 'REV:%' AND l.account NOT LIKE 'GOV:%' AND l.account NOT LIKE 'EXP:%' AND l.account NOT LIKE 'BANK:%'
        AND ${MOVES.replace(/value_date|source|account/g, m => "l." + m)}
      GROUP BY l.account, g.name_en, g.name_ar, g.name_fr HAVING SUM(l.credit - l.debit) <> 0 ORDER BY l.account`, [from, to])).rows;
  const cash = (await c.query(
    `SELECT b.id, b.name_en, b.name_ar, b.name_fr, b.currency,
            COALESCE((SELECT SUM(debit - credit) FROM ledger_entries l WHERE l.account = 'BANK:' || b.id AND (l.value_date < $1 OR (l.source = 'opening_balance' AND l.value_date <= $2))), 0)::float8 AS opening,
            COALESCE((SELECT SUM(debit - credit) FROM ledger_entries l WHERE l.account = 'BANK:' || b.id AND l.value_date <= $2), 0)::float8 AS closing
       FROM bank_accounts b ORDER BY b.id`, [from, to])).rows.filter((b: any) => b.opening || b.closing);
  const sum = (rows: any[]) => money(rows.reduce((s, r) => s + r.amount, 0));
  const totals = {
    receipts: sum(receipts), governorates: sum(governorates), payments: sum(payments), other: sum(other),
    opening: money(cash.reduce((s: number, b: any) => s + b.opening, 0)), closing: money(cash.reduce((s: number, b: any) => s + b.closing, 0)),
  };
  const computed = money(totals.opening + totals.receipts + totals.governorates - totals.payments + totals.other);
  return { year, from, to, final: false, receipts, governorates, payments, other, cash, totals, reconciles: computed === totals.closing, difference: money(totals.closing - computed),
    close: await yearClose(c, year) };
}

export async function budgetStatement(u: AuthUser, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = checkYear(y), { from, to } = span(year), c = db();
  const rows = (await c.query(
    `SELECT b.id AS line, b.ministry_id, b.economic, b.name_en, b.name_ar, b.name_fr, b.currency,
            COALESCE(b.original_allotment, b.allotment)::float8 AS original, b.allotment::float8 AS final,
            COALESCE((SELECT SUM(CASE WHEN l.fc_currency IS NOT NULL THEN (CASE WHEN l.debit > 0 THEN l.fc_amount ELSE -l.fc_amount END) ELSE l.debit - l.credit END)
                        FROM ledger_entries l WHERE l.budget_line_id = b.id AND (l.account LIKE 'EXP:%' OR l.account LIKE 'DEBT:%' OR l.account LIKE 'LOAN:%') AND l.value_date BETWEEN $2 AND $3 AND l.source <> 'year_end'), 0)::float8 AS actual,
            COALESCE((SELECT SUM(k.amount - commitment_consumed(k.id)) FROM commitments k WHERE k.budget_line_id = b.id AND k.status IN ('PENDING_VISA','ACTIVE')), 0)::float8 AS committed,
            o.name_en AS ministry_en, o.name_ar AS ministry_ar, o.name_fr AS ministry_fr
       FROM budget_lines b JOIN orgs o ON o.id = b.ministry_id WHERE b.year = $1 ORDER BY b.ministry_id, b.id`, [year, from, to])).rows
    .map((r: any) => ({ ...r, difference: money(r.final - r.actual), execution: r.final ? r.actual / r.final : 0 }));
  const syp = rows.filter((r: any) => r.currency === "SYP");
  const t = (k: string) => money(syp.reduce((s: number, r: any) => s + r[k], 0));
  const totals = { original: t("original"), final: t("final"), actual: t("actual"), committed: t("committed"), difference: t("difference") };
  return { year, from, to, rows, totals, foreignLines: rows.length - syp.length, close: await yearClose(c, year) };
}

export async function notes(u: AuthUser, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = checkYear(y), { to } = span(year), c = db();
  const commitments = (await c.query(
    `SELECT k.ministry_id, o.name_en, o.name_ar, o.name_fr, k.currency, COUNT(*)::int AS n, SUM(k.amount - commitment_consumed(k.id))::float8 AS outstanding
       FROM commitments k JOIN orgs o ON o.id = k.ministry_id WHERE k.year = $1 AND k.status IN ('PENDING_VISA','ACTIVE')
      GROUP BY k.ministry_id, o.name_en, o.name_ar, o.name_fr, k.currency ORDER BY k.ministry_id`, [year])).rows;
  const carried = (await c.query("SELECT COUNT(*)::int AS n, COALESCE(SUM(amount),0)::float8 AS amount FROM commitments WHERE year = $1 AND carried_from IS NOT NULL", [year + 1])).rows[0];
  return { year, asAt: to, commitments, carriedToNextYear: carried, assets: await assetSummary(c, to) };
}

/* ---------------- Year-end close ---------------- */

async function checklist(c: Db, year: number) {
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const ended = today() > to;
  const closedPeriods = new Set((await c.query("SELECT period FROM gl_periods WHERE period LIKE $1", [`${year}-%`])).rows.map((r: any) => r.period));
  const withEntries = (await c.query("SELECT DISTINCT to_char(value_date,'YYYY-MM') AS p FROM ledger_entries WHERE value_date BETWEEN $1 AND $2 AND source <> 'year_end' ORDER BY 1", [from, to])).rows.map((r: any) => r.p);
  const openPeriods = withEntries.filter((p: string) => !closedPeriods.has(p));
  const pendingVouchers = (await c.query("SELECT ref FROM journal_vouchers WHERE status = 'SUBMITTED' AND value_date BETWEEN $1 AND $2", [from, to])).rows.map((r: any) => r.ref);
  const inApproval = (await c.query("SELECT d.ref FROM documents d JOIN budget_lines b ON b.id = d.budget_line_id WHERE b.year = $1 AND d.status = ANY($2) ORDER BY d.id", [year, IN_APPROVAL])).rows.map((r: any) => r.ref);
  const depreciationDue = (await c.query("SELECT COUNT(*)::int AS n FROM assets WHERE status <> 'DISPOSED' AND acquired_on <= $1 AND depreciated_to < $2", [to, `${year}-12`])).rows[0].n;
  const commitments = (await c.query(
    `SELECT k.id, k.ref, k.status, k.budget_line_id, k.currency, (k.amount - commitment_consumed(k.id))::float8 AS remaining,
            (SELECT n.id FROM budget_lines b JOIN budget_lines n ON n.year = b.year + 1 AND n.ministry_id = b.ministry_id AND n.spending_unit_id = b.spending_unit_id AND n.economic = b.economic AND n.currency = b.currency
              WHERE b.id = k.budget_line_id LIMIT 1) AS target
       FROM commitments k JOIN budget_lines b ON b.id = k.budget_line_id WHERE b.year = $1 AND k.status IN ('PENDING_VISA','ACTIVE') ORDER BY k.id`, [year])).rows
    .map((k: any) => ({ ...k, outcome: k.status === "ACTIVE" && k.target && k.remaining > 0 ? "carry" : "lapse" }));
  const prevOpen = (await c.query("SELECT 1 FROM ledger_entries WHERE extract(year FROM value_date) = $1 AND source <> 'year_end' LIMIT 1", [year - 1])).rows.length > 0
    && !(await c.query("SELECT 1 FROM gl_years WHERE year = $1", [year - 1])).rows.length;
  const closed = (await c.query("SELECT 1 FROM gl_years WHERE year = $1", [year])).rows.length > 0;
  const items = [
    { key: "ye.year_ended", ok: ended, params: { date: to } },
    { key: "ye.previous_closed", ok: !prevOpen, params: { year: year - 1 } },
    { key: "ye.periods_closed", ok: !openPeriods.length, params: { periods: openPeriods.join(", ") } },
    { key: "ye.no_pending_vouchers", ok: !pendingVouchers.length, params: { refs: pendingVouchers.join(", ") } },
    { key: "ye.no_requests_in_approval", ok: !inApproval.length, params: { refs: inApproval.slice(0, 10).join(", "), n: inApproval.length } },
    { key: "ye.depreciation_run", ok: depreciationDue === 0, params: { n: depreciationDue, period: `${year}-12` } },
  ];
  return { year, closed, ready: !closed && items.every(i => i.ok), items, commitments };
}

export async function yearEnd(u: AuthUser, y: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = checkYear(y), c = db();
  return { ...(await checklist(c, year)), close: await yearClose(c, year) };
}

export async function closeYear(u: AuthUser, y: any) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = checkYear(y);
  return tx(async c => {
    await c.query("LOCK TABLE gl_years IN EXCLUSIVE MODE");
    const cl = await checklist(c, year);
    if (cl.closed) throw conflict("ye.already_closed", { year });
    const failed = cl.items.filter(i => !i.ok);
    if (failed.length) throw conflict("ye.not_ready", { items: failed.map(i => i.key).join(", ") });

    // 1. open commitments: carry forward to next year's matching line, or lapse
    let carried = 0, lapsed = 0;
    for (const k of cl.commitments) {
      const old = (await c.query("SELECT * FROM commitments WHERE id = $1 FOR UPDATE", [k.id])).rows[0];
      if (k.outcome === "carry") {
        const seq = (await c.query("SELECT nextval('commitment_ref_seq') AS n")).rows[0].n;
        const ref = `CM-${year + 1}-${String(seq).padStart(6, "0")}`;
        const line = (await c.query("SELECT spending_unit_id, ministry_id FROM budget_lines WHERE id = $1", [k.target])).rows[0];
        await c.query(
          `INSERT INTO commitments (ref, year, budget_line_id, spending_unit_id, ministry_id, supplier_id, procurement_id, description, amount, currency, status, created_by, visa_by, visa_at, carried_from)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ACTIVE',$11,$12,$13,$14)`,
          [ref, year + 1, k.target, line.spending_unit_id, line.ministry_id, old.supplier_id, old.procurement_id, old.description, k.remaining, old.currency, u.id, old.visa_by, old.visa_at, old.id]);
        await c.query("UPDATE commitments SET status = 'CLOSED', closed_by = $2, closed_at = now(), close_reason = $3 WHERE id = $1", [k.id, u.id, `Carried forward to ${ref} at year-end ${year}`]);
        carried++;
      } else {
        const drawn = Number(old.amount) - k.remaining;
        await c.query("UPDATE commitments SET status = $2, closed_by = $3, closed_at = now(), close_reason = $4 WHERE id = $1",
          [k.id, drawn > 0 ? "CLOSED" : "CANCELLED", u.id, `Lapsed at year-end ${year}${k.status === "PENDING_VISA" ? " (no visa)" : k.target ? "" : " (no matching line next year)"}`]);
        lapsed++;
      }
    }

    // 2. close revenue and expenditure into the accumulated surplus or deficit
    const bal = (await c.query(
      `SELECT account, SUM(debit - credit)::float8 AS b FROM ledger_entries
        WHERE (account LIKE 'REV:%' OR account LIKE 'EXP:%') AND value_date <= $1 GROUP BY account HAVING SUM(debit - credit) <> 0 ORDER BY account`, [`${year}-12-31`])).rows;
    let revenue = 0, expenditure = 0, net = 0;
    const journal = `YE-${year}`, vd = `${year}-12-31`;
    for (const r of bal) {
      const b = money(r.b);
      if (r.account.startsWith("REV:")) revenue = money(revenue - b); else expenditure = money(expenditure + b);
      net = money(net + b);
      await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'year_end',$1,$5,$6)",
        [journal, r.account, b < 0 ? -b : 0, b > 0 ? b : 0, `Year-end close ${year}`, vd]);
    }
    if (net !== 0) await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,'NET:ACCUMULATED',$2,$3,'year_end',$1,$4,$5)",
      [journal, net > 0 ? net : 0, net < 0 ? -net : 0, `Surplus or deficit ${year}`, vd]);

    // 3. lock the year (signed)
    const sig = await signDecision(c, u.id, { type: "year_end_close", year, revenue: revenue.toFixed(2), expenditure: expenditure.toFixed(2), carried, lapsed });
    await c.query("INSERT INTO gl_years (year, closed_by, revenue, expenditure, carried, lapsed, signature, signed_payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [year, u.id, revenue, expenditure, carried, lapsed, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "ledger.year_close", entity: "gl_year", entityId: String(year), data: { revenue, expenditure, surplus: money(revenue - expenditure), carried, lapsed, signature: sig.fingerprint } });
    return { year, status: "CLOSED", revenue, expenditure, surplus: money(revenue - expenditure), carried, lapsed };
  });
}
