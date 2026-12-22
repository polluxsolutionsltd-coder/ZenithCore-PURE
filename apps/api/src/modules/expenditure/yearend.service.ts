/**
 * FP 4.6 – expenditure at the end of the fiscal year.
 *
 *  - Reports (4.6.1), each on screen and as a hard copy (PDF/A) or file: expenditure analysis by
 *    spending unit, by subordinate unit (agency), by budget classification, by vendor and by contract;
 *    vendor business history for the year; the reconciliation of each spending unit's requests
 *    (lodged, processed, payment orders cancelled, pending, with counts and amounts); a reconciliation
 *    statement for each bank account showing the variances.
 *  - Closing (4.6.2): payment orders completed in the year are marked with the year; invoices of a
 *    closed year that are no longer needed on line are moved to the archive, keeping a summary by unit
 *    and vendor and an audit report of what was moved; vendor details and history are not purged
 *    (and the summary keeps the history beyond the three years required). Balances of the control,
 *    procedural, chargeable services, sponsor and deposit accounts (assets and liabilities in the
 *    ledger) are carried to the new year as its opening balances.
 *  - Two years at once: the ledger keeps a month open until the Treasury closes it, so in January the
 *    past year's adjustments are posted with a December value date while the new year runs.
 */
import { db, tx } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { getRule } from "../rules/rules.service.js";
import { syncChart } from "../ledger/ledger.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const thisYear = () => new Date().getFullYear();
const READERS = ["TREASURY_HQ", "ACCOUNTANT", "BUDGET_DIRECTOR", "AUDITOR", "ADMIN", "TOP_MANAGEMENT", "MINISTRY_APPROVER"];

export const YEAR_END_REPORTS = ["by_unit", "by_agency", "by_classification", "by_vendor", "by_contract", "vendor_history", "unit_reconciliation", "bank_reconciliation"] as const;
export const REPORT_COLUMNS: Record<string, string[]> = {
  by_unit: ["unit", "unit_name", "requests", "authorised", "paid", "payments"],
  by_agency: ["unit", "agency", "agency_name", "requests", "authorised", "paid"],
  by_classification: ["economic", "name", "allotment", "authorised", "paid", "payments"],
  by_vendor: ["supplier_ref", "supplier", "invoices", "invoiced", "paid", "payments"],
  by_contract: ["contract", "title", "supplier", "status", "value", "paid"],
  vendor_history: ["supplier_ref", "supplier", "orders", "ordered", "invoices", "invoiced", "payments", "paid", "contracts"],
  unit_reconciliation: ["unit", "unit_name", "lodged", "lodged_amount", "processed", "processed_amount", "cancelled", "cancelled_amount", "pending", "pending_amount", "rejected", "rejected_amount"],
  bank_reconciliation: ["account", "name", "ledger_payments", "bank_debits", "variance", "unmatched_lines", "cheques_outstanding", "outstanding_amount"],
};

function yearOf(y: any) {
  const year = Number(y ?? thisYear());
  if (!Number.isInteger(year) || year < 2000 || year > thisYear()) throw badRequest("yearend.invalid_year");
  return year;
}

/** Ministry users see their own ministry only. */
function scope(u: AuthUser) { return u.role === "MINISTRY_APPROVER" ? u.orgId : null; }

export async function yearEndReport(u: AuthUser, report: string, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  if (!(YEAR_END_REPORTS as readonly string[]).includes(report)) throw badRequest("yearend.unknown_report");
  const year = yearOf(y), min = scope(u);
  const docs = `documents d JOIN budget_lines b ON b.id = d.budget_line_id`;
  const paidSql = `COALESCE((SELECT SUM(p.amount) FROM payment_orders p WHERE p.document_id = d.id AND p.status = 'SETTLED'), 0)`;
  const sql: Record<string, string> = {
    by_unit: `SELECT d.spending_unit_id AS unit, o.name_en AS unit_name, COUNT(*)::int AS requests,
                     SUM(CASE WHEN d.status = 'AUTHORISED' THEN d.amount ELSE 0 END)::float8 AS authorised, SUM(${paidSql})::float8 AS paid,
                     COUNT(*) FILTER (WHERE ${paidSql} > 0)::int AS payments
                FROM ${docs} JOIN orgs o ON o.id = d.spending_unit_id WHERE b.year = $1 AND d.status <> 'DRAFT' AND ($2::text IS NULL OR d.ministry_id = $2) GROUP BY 1, 2 ORDER BY 1`,
    by_agency: `SELECT d.spending_unit_id AS unit, d.agency_id AS agency, o.name_en AS agency_name, COUNT(*)::int AS requests,
                       SUM(CASE WHEN d.status = 'AUTHORISED' THEN d.amount ELSE 0 END)::float8 AS authorised, SUM(${paidSql})::float8 AS paid
                  FROM ${docs} JOIN orgs o ON o.id = d.agency_id WHERE b.year = $1 AND d.status <> 'DRAFT' AND d.agency_id IS NOT NULL AND ($2::text IS NULL OR d.ministry_id = $2) GROUP BY 1, 2, 3 ORDER BY 1, 2`,
    by_classification: `SELECT b.economic, MIN(b.name_en) AS name, (SELECT SUM(x.allotment) FROM budget_lines x WHERE x.year = $1 AND x.economic = b.economic AND ($2::text IS NULL OR x.ministry_id = $2))::float8 AS allotment,
                               SUM(CASE WHEN d.status = 'AUTHORISED' THEN d.amount ELSE 0 END)::float8 AS authorised, SUM(${paidSql})::float8 AS paid,
                               COUNT(*) FILTER (WHERE ${paidSql} > 0)::int AS payments
                          FROM ${docs} WHERE b.year = $1 AND d.status <> 'DRAFT' AND ($2::text IS NULL OR d.ministry_id = $2) GROUP BY b.economic ORDER BY b.economic`,
    by_vendor: `SELECT s.ref AS supplier_ref, s.name AS supplier,
                       (SELECT COUNT(*) FROM invoices i WHERE i.supplier_id = s.id AND i.year = $1 AND i.status = 'REGISTERED')::int AS invoices,
                       (SELECT COALESCE(SUM(i.amount), 0) FROM invoices i WHERE i.supplier_id = s.id AND i.year = $1 AND i.status = 'REGISTERED')::float8 AS invoiced,
                       COALESCE(SUM(p.amount), 0)::float8 AS paid, COUNT(p.id)::int AS payments
                  FROM suppliers s LEFT JOIN payment_orders p ON p.beneficiary_iban = s.iban AND p.status = 'SETTLED' AND EXTRACT(YEAR FROM COALESCE(p.settled_at, p.paid_at)) = $1
                   AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM documents d WHERE d.id = p.document_id AND d.ministry_id = $2))
                 GROUP BY s.id HAVING COUNT(p.id) > 0 OR EXISTS (SELECT 1 FROM invoices i WHERE i.supplier_id = s.id AND i.year = $1) ORDER BY s.name`,
    by_contract: `SELECT ct.ref AS contract, ct.title, s.name AS supplier, ct.status, COALESCE(ct.total_value, ct.original_amount)::float8 AS value,
                         (ct.paid_before + COALESCE((SELECT SUM(cp.net) FROM contract_payments cp JOIN documents d ON d.id = cp.document_id
                            WHERE cp.contract_id = ct.id AND EXISTS (SELECT 1 FROM payment_orders po WHERE po.document_id = d.id AND po.status = 'SETTLED')), 0))::float8 AS paid
                    FROM contracts ct JOIN suppliers s ON s.id = ct.supplier_id JOIN commitments k ON k.id = ct.commitment_id
                   WHERE k.year = $1 AND ($2::text IS NULL OR ct.ministry_id = $2) ORDER BY ct.ref`,
    vendor_history: `SELECT s.ref AS supplier_ref, s.name AS supplier,
                            (SELECT COUNT(*) FROM purchase_orders x WHERE x.supplier_id = s.id AND EXTRACT(YEAR FROM x.created_at) = $1)::int AS orders,
                            (SELECT COALESCE(SUM(x.amount), 0) FROM purchase_orders x WHERE x.supplier_id = s.id AND EXTRACT(YEAR FROM x.created_at) = $1)::float8 AS ordered,
                            ((SELECT COUNT(*) FROM invoices i WHERE i.supplier_id = s.id AND i.year = $1 AND i.status = 'REGISTERED')
                              + (SELECT COALESCE(SUM(e.invoices), 0) FROM expenditure_year_summary e WHERE e.supplier_id = s.id AND e.year = $1))::int AS invoices,
                            ((SELECT COALESCE(SUM(i.amount), 0) FROM invoices i WHERE i.supplier_id = s.id AND i.year = $1 AND i.status = 'REGISTERED')
                              + (SELECT COALESCE(SUM(e.invoiced), 0) FROM expenditure_year_summary e WHERE e.supplier_id = s.id AND e.year = $1))::float8 AS invoiced,
                            (SELECT COUNT(*) FROM payment_orders p WHERE p.beneficiary_iban = s.iban AND p.status = 'SETTLED' AND EXTRACT(YEAR FROM COALESCE(p.settled_at, p.paid_at)) = $1)::int AS payments,
                            (SELECT COALESCE(SUM(p.amount), 0) FROM payment_orders p WHERE p.beneficiary_iban = s.iban AND p.status = 'SETTLED' AND EXTRACT(YEAR FROM COALESCE(p.settled_at, p.paid_at)) = $1)::float8 AS paid,
                            (SELECT COUNT(*) FROM contracts ct WHERE ct.supplier_id = s.id AND EXTRACT(YEAR FROM ct.signed_on) = $1)::int AS contracts
                       FROM suppliers s WHERE s.employee_no IS NULL AND ($2::text IS NULL OR TRUE) ORDER BY s.name`,
    unit_reconciliation: `SELECT d.spending_unit_id AS unit, o.name_en AS unit_name,
                                 COUNT(*) FILTER (WHERE d.status <> 'DRAFT')::int AS lodged, COALESCE(SUM(d.amount) FILTER (WHERE d.status <> 'DRAFT'), 0)::float8 AS lodged_amount,
                                 COUNT(*) FILTER (WHERE d.status = 'AUTHORISED')::int AS processed, COALESCE(SUM(d.amount) FILTER (WHERE d.status = 'AUTHORISED'), 0)::float8 AS processed_amount,
                                 (SELECT COUNT(*) FROM payment_orders p JOIN documents x ON x.id = p.document_id JOIN budget_lines bb ON bb.id = x.budget_line_id WHERE x.spending_unit_id = d.spending_unit_id AND bb.year = $1 AND p.status = 'CANCELLED')::int AS cancelled,
                                 (SELECT COALESCE(SUM(p.amount), 0) FROM payment_orders p JOIN documents x ON x.id = p.document_id JOIN budget_lines bb ON bb.id = x.budget_line_id WHERE x.spending_unit_id = d.spending_unit_id AND bb.year = $1 AND p.status = 'CANCELLED')::float8 AS cancelled_amount,
                                 COUNT(*) FILTER (WHERE d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ'))::int AS pending,
                                 COALESCE(SUM(d.amount) FILTER (WHERE d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ')), 0)::float8 AS pending_amount,
                                 COUNT(*) FILTER (WHERE d.status = 'REJECTED')::int AS rejected, COALESCE(SUM(d.amount) FILTER (WHERE d.status = 'REJECTED'), 0)::float8 AS rejected_amount
                            FROM ${docs} JOIN orgs o ON o.id = d.spending_unit_id WHERE b.year = $1 AND ($2::text IS NULL OR d.ministry_id = $2) GROUP BY 1, 2 ORDER BY 1`,
    bank_reconciliation: `SELECT a.id AS account, a.name_en AS name,
                                 COALESCE((SELECT SUM(l.credit) FROM ledger_entries l WHERE l.account = 'BANK:' || a.id AND l.source = 'payment_order' AND EXTRACT(YEAR FROM l.value_date) = $1), 0)::float8
                                   - COALESCE((SELECT SUM(l.debit) FROM ledger_entries l WHERE l.account = 'BANK:' || a.id AND l.source = 'payment_order' AND EXTRACT(YEAR FROM l.value_date) = $1), 0)::float8 AS ledger_payments,
                                 COALESCE((SELECT SUM(CASE WHEN s.direction = 'DBIT' THEN s.amount ELSE -s.amount END) FROM bank_statement_lines s WHERE s.account_id = a.id AND s.matched_po_id IS NOT NULL AND EXTRACT(YEAR FROM s.booking_date) = $1), 0)::float8 AS bank_debits,
                                 (SELECT COUNT(*) FROM bank_statement_lines s WHERE s.account_id = a.id AND s.match_status = 'UNMATCHED' AND EXTRACT(YEAR FROM s.booking_date) = $1)::int AS unmatched_lines,
                                 (SELECT COUNT(*) FROM cheques q WHERE q.bank_account = a.id AND q.status = 'ISSUED')::int AS cheques_outstanding,
                                 (SELECT COALESCE(SUM(q.amount), 0) FROM cheques q WHERE q.bank_account = a.id AND q.status = 'ISSUED')::float8 AS outstanding_amount
                            FROM bank_accounts a WHERE a.active AND ($2::text IS NULL OR TRUE) ORDER BY a.id`,
  };
  let rows = (await db().query(sql[report], [year, min])).rows;
  if (report === "bank_reconciliation") {
    // payments the ledger shows and the bank does not yet: what the outstanding cheques explain, and the rest is the variance
    rows = rows.map((r: any) => ({ ...r, variance: money(r.ledger_payments - r.bank_debits - r.outstanding_amount) }));
  }
  if (report === "vendor_history") rows = rows.filter((r: any) => r.orders || r.invoices || r.payments || r.contracts);
  return { year, report, columns: REPORT_COLUMNS[report], rows: rows.map((r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" ? money(v) : v]))) };
}

/** Where the year stands: what has been run, and whether the past year can still take adjustments. */
export async function yearEndStatus(u: AuthUser, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = yearOf(y);
  const runs = (await db().query("SELECT r.kind, r.result, r.run_at, u.username AS run_by FROM year_end_runs r JOIN users u ON u.id = r.run_by WHERE r.year = $1 ORDER BY r.id", [year])).rows;
  const decClosed = !!(await db().query("SELECT 1 FROM gl_periods WHERE period = $1", [`${year}-12`])).rows[0];
  const onLine = Number((await db().query("SELECT COUNT(*) AS n FROM invoices WHERE year = $1", [year])).rows[0].n);
  const archived = Number((await db().query("SELECT COUNT(*) AS n FROM invoices_archive WHERE year = $1", [year])).rows[0].n);
  const onlineYears = (await getRule("EXPENDITURE_ONLINE_YEARS", [], undefined, db()))?.years ?? 1;
  return { year, runs, decemberOpen: !decClosed, adjustmentsAllowed: !decClosed, invoicesOnLine: onLine, invoicesArchived: archived, purgeAllowedFrom: thisYear() - onlineYears, vendorRetentionYears: 3 };
}

/** Marks the payment orders completed in the year (paid, cancelled, or replaced by a reissue). */
export async function markCompleted(u: AuthUser, y?: any) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = yearOf(y);
  return tx(async c => {
    const r = await c.query(
      `UPDATE payment_orders p SET completed_year = $1
        WHERE p.completed_year IS NULL AND EXTRACT(YEAR FROM p.created_at) = $1
          AND (p.status IN ('SETTLED','CANCELLED') OR (p.status IN ('REJECTED','RETURNED') AND EXISTS (SELECT 1 FROM payment_orders x WHERE x.replaces_id = p.id)))
        RETURNING p.status`, [year]);
    const open = Number((await c.query(
      `SELECT COUNT(*) AS n FROM payment_orders p WHERE EXTRACT(YEAR FROM p.created_at) = $1 AND p.completed_year IS NULL`, [year])).rows[0].n);
    const byStatus: Record<string, number> = {};
    for (const x of r.rows) byStatus[x.status] = (byStatus[x.status] ?? 0) + 1;
    const total = Number((await c.query("SELECT COUNT(*) AS n FROM payment_orders WHERE completed_year = $1", [year])).rows[0].n);
    const result = { marked: r.rows.length, totalMarked: total, byStatus, stillOpen: open };
    await c.query(`INSERT INTO year_end_runs (year, kind, result, run_by) VALUES ($1,'MARK',$2,$3)
                   ON CONFLICT (year, kind) DO UPDATE SET result = EXCLUDED.result, run_by = EXCLUDED.run_by, run_at = now()`, [year, JSON.stringify(result), u.id]);
    await audit(c, { actor: u.username, action: "yearend.mark", entity: "year_end", entityId: String(year), data: result });
    return { year, ...result };
  });
}

/**
 * Moves the year's settled invoices off line into the archive, keeping a summary by unit and vendor.
 * Only a year old enough (EXPENDITURE_ONLINE_YEARS, default 1) and only after the orders were marked.
 */
export async function purgeInvoices(u: AuthUser, y?: any) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = yearOf(y);
  return tx(async c => {
    const onlineYears = (await getRule("EXPENDITURE_ONLINE_YEARS", [], undefined, c))?.years ?? 1;
    if (year > thisYear() - onlineYears) throw conflict("yearend.purge_too_recent", { year, from: thisYear() - onlineYears });
    if (!(await c.query("SELECT 1 FROM year_end_runs WHERE year = $1 AND kind = 'MARK'", [year])).rows.length) throw conflict("yearend.mark_first");
    // invoices whose payment is finished (or that never led to one)
    const done = (await c.query(
      `SELECT i.*, i.amount::float8 AS amt, COALESCE((SELECT SUM(p.amount) FROM payment_orders p WHERE p.document_id = i.document_id AND p.status = 'SETTLED'), 0)::float8 AS paid
         FROM invoices i WHERE i.year = $1
          AND (i.status IN ('REJECTED','CANCELLED') OR i.document_id IS NULL
               OR EXISTS (SELECT 1 FROM documents d WHERE d.id = i.document_id AND d.status = 'REJECTED')
               OR EXISTS (SELECT 1 FROM payment_orders p WHERE p.document_id = i.document_id AND p.completed_year IS NOT NULL AND p.status = 'SETTLED'))
        FOR UPDATE`, [year])).rows;
    const kept = Number((await c.query("SELECT COUNT(*) AS n FROM invoices WHERE year = $1", [year])).rows[0].n) - done.length;
    for (const i of done) {
      const { amt, paid, ...record } = i;
      await c.query("INSERT INTO invoices_archive (id, year, record, archived_by) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING", [i.id, year, JSON.stringify(record), u.id]);
      if (i.status === "REGISTERED") {
        await c.query(`INSERT INTO expenditure_year_summary (year, spending_unit_id, supplier_id, invoices, invoiced, paid) VALUES ($1,$2,$3,1,$4,$5)
                       ON CONFLICT (year, spending_unit_id, supplier_id) DO UPDATE SET invoices = expenditure_year_summary.invoices + 1,
                         invoiced = expenditure_year_summary.invoiced + EXCLUDED.invoiced, paid = expenditure_year_summary.paid + EXCLUDED.paid`,
          [year, i.spending_unit_id, i.supplier_id, amt, paid]);
      }
      await c.query("UPDATE documents SET invoice_id = NULL WHERE invoice_id = $1", [i.id]);
      await c.query("DELETE FROM invoices WHERE id = $1", [i.id]);
    }
    const result = { archived: done.length, keptOnLine: kept, refs: done.map((i: any) => i.ref), invoiced: money(done.reduce((t: number, i: any) => t + (i.status === "REGISTERED" ? i.amt : 0), 0)) };
    await c.query(`INSERT INTO year_end_runs (year, kind, result, run_by) VALUES ($1,'PURGE',$2,$3)
                   ON CONFLICT (year, kind) DO UPDATE SET result = EXCLUDED.result, run_by = EXCLUDED.run_by, run_at = now()`, [year, JSON.stringify(result), u.id]);
    await audit(c, { actor: u.username, action: "yearend.purge", entity: "year_end", entityId: String(year), data: result });
    return { year, ...result };
  });
}

/** The audit report of a purge: every invoice moved off line, with who and when. */
export async function purgeReport(u: AuthUser, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = yearOf(y);
  return (await db().query(
    `SELECT a.record->>'ref' AS invoice, a.record->>'invoice_no' AS invoice_no, s.name AS supplier, a.record->>'status' AS status, (a.record->>'amount')::float8 AS amount,
            a.record->>'spending_unit_id' AS unit, a.archived_at, u.username AS archived_by
       FROM invoices_archive a JOIN users u ON u.id = a.archived_by LEFT JOIN suppliers s ON s.id = (a.record->>'supplier_id')::int WHERE a.year = $1 ORDER BY a.id`, [year])).rows;
}

/** Balances of asset and liability accounts at the end of the year, carried as the new year's opening balances. */
export async function carryForward(u: AuthUser, y?: any) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = yearOf(y);
  return tx(async c => {
    await syncChart(c);
    const rows = (await c.query(
      `SELECT g.code AS account, g.class, COALESCE(SUM(l.debit - l.credit), 0)::float8 AS balance
         FROM gl_accounts g LEFT JOIN ledger_entries l ON l.account = g.code AND l.value_date <= make_date($1, 12, 31)
        WHERE g.class IN ('ASSET','LIABILITY','NET_ASSETS') GROUP BY g.code, g.class HAVING COALESCE(SUM(l.debit - l.credit), 0) <> 0 ORDER BY g.code`, [year])).rows;
    await c.query("DELETE FROM year_opening_balances WHERE year = $1", [year + 1]);
    for (const r of rows) await c.query("INSERT INTO year_opening_balances (year, account, balance) VALUES ($1,$2,$3)", [year + 1, r.account, money(r.balance)]);
    const result = { accounts: rows.length, debit: money(rows.filter((r: any) => r.balance > 0).reduce((t: number, r: any) => t + r.balance, 0)), credit: money(-rows.filter((r: any) => r.balance < 0).reduce((t: number, r: any) => t + r.balance, 0)), asAt: `${year}-12-31`, partial: year === thisYear() };
    await c.query(`INSERT INTO year_end_runs (year, kind, result, run_by) VALUES ($1,'CARRY',$2,$3)
                   ON CONFLICT (year, kind) DO UPDATE SET result = EXCLUDED.result, run_by = EXCLUDED.run_by, run_at = now()`, [year, JSON.stringify(result), u.id]);
    await audit(c, { actor: u.username, action: "yearend.carry_forward", entity: "year_end", entityId: String(year), data: result });
    return { year, toYear: year + 1, ...result, balances: rows.map((r: any) => ({ ...r, balance: money(r.balance) })) };
  });
}

export async function openingBalances(u: AuthUser, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = Number(y ?? thisYear() + 1);
  return (await db().query(
    `SELECT o.account, o.balance::float8 AS balance, g.class, g.name_en, g.name_ar, g.name_fr FROM year_opening_balances o LEFT JOIN gl_accounts g ON g.code = o.account WHERE o.year = $1 ORDER BY o.account`, [year])).rows;
}
