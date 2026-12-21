/**
 * Revenue reports (FP 3.4, 3.2.6–3.2.7, 3.2.10, 3.3.2 exports). All read the revenue book
 * (revenue_entries) or the source tables; each is available on screen and as CSV.
 * Parameters: `date` (a day), `month` (YYYY-MM), `year`, `from`/`to`, plus filters.
 */
import { db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { VIEWERS } from "./revenue.service.js";

const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
const isMonth = (m: any) => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const q = async (sql: string, vals: any[]) => (await db().query(sql, vals)).rows;
const NAMES = "c.name_en, c.name_ar, c.name_fr";
const COLLECTED = "e.source IN ('RECEIPT','PAYMENT_ORDER','COLLECTOR','FX_ADVICE') AND e.amount > 0 AND e.share_status <> 'INCORRECT'";

export const REPORTS: Record<string, { title: string; needs: ("date" | "month" | "year" | "range")[]; run: (p: any) => Promise<any[]> }> = {
  classification: { title: "Revenue classification listing with initial and current plans", needs: ["year"], run: p => q(
    `SELECT c.code, ${NAMES}, c.kind, c.budget, c.sharing,
            COALESCE(SUM(pl.annual) FILTER (WHERE pl.governorate IS NULL AND pl.current), 0)::float8 AS central_plan,
            COALESCE(SUM(pl.annual) FILTER (WHERE pl.governorate IS NOT NULL AND pl.current), 0)::float8 AS governorate_plan,
            COALESCE(SUM(pl.annual) FILTER (WHERE pl.version = 1), 0)::float8 AS initial_plan
       FROM revenue_codes c LEFT JOIN revenue_plans pl ON pl.revenue_code = c.code AND pl.year = $1
      WHERE ($2::text IS NULL OR c.budget = $2) AND ($3::text IS NULL OR c.sharing = $3)
      GROUP BY c.code, ${NAMES}, c.kind, c.budget, c.sharing ORDER BY c.code`, [p.year, p.budget ?? null, p.sharing ?? null]) },
  collectors: { title: "Collectors of public monies", needs: [], run: () => q(
    `SELECT k.collector_no, k.name, k.national_id, k.office_id, k.governorate, k.appointed_on::text AS appointed_on, k.ended_on::text AS ended_on, k.active FROM revenue_collectors k ORDER BY k.collector_no`, []) },
  banks: { title: "Revenue collecting banks", needs: [], run: () => q(`SELECT code, name_en, name_ar, name_fr, address, active FROM revenue_banks ORDER BY code`, []) },
  governorates: { title: "Governorates", needs: [], run: () => q(`SELECT code, name_en, name_ar, name_fr, entitled FROM governorates ORDER BY code`, []) },
  districts: { title: "Listing of districts: governorate, seat, tax offices and collections of the year", needs: ["year"], run: p => q(
    `SELECT d.code, d.name_en, d.name_ar, d.name_fr, d.governorate, g.name_en AS governorate_en, g.name_ar AS governorate_ar, d.seat_en, d.seat_ar, d.active,
            (SELECT COUNT(*)::int FROM tax_offices t WHERE t.district = d.code AND t.active) AS tax_offices,
            (SELECT string_agg(t.code, ', ' ORDER BY t.code) FROM tax_offices t WHERE t.district = d.code) AS office_codes,
            COALESCE((SELECT SUM(e.amount) FROM revenue_entries e JOIN tax_offices t ON t.code = e.tax_office
                       WHERE t.district = d.code AND e.share_status <> 'INCORRECT' AND e.source <> 'OFFICE_TRANSFER' AND EXTRACT(YEAR FROM e.value_date) = $1), 0)::float8 AS collected_year
       FROM districts d JOIN governorates g ON g.code = d.governorate
      WHERE ($2::text IS NULL OR d.governorate = $2) ORDER BY d.governorate, d.code`, [p.year, p.governorate ?? null]) },
  fee_documents: { title: "Certificates and licences issued for administrative fees", needs: ["range"], run: p => q(
    `SELECT d.ref, d.service_code, s.name_en, s.name_ar, s.name_fr, s.document_kind, d.holder_name, d.receipt_ref, s.fee::float8 AS fee, d.issued_on::text AS issued_on,
            d.valid_until::text AS valid_until, d.status, d.office_id
       FROM fee_documents d JOIN fee_services s ON s.code = d.service_code WHERE d.issued_on BETWEEN $1 AND $2 ORDER BY d.issued_on, d.ref`, [p.from, p.to]) },
  control_accounts: { title: "Revenue control accounts", needs: ["year"], run: p => q(
    `SELECT a.code, a.account, a.name_en, a.name_ar, a.name_fr,
            COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.value_date < $1), 0)::float8 AS opening,
            COALESCE(SUM(l.debit) FILTER (WHERE l.value_date BETWEEN $1 AND $2), 0)::float8 AS debits,
            COALESCE(SUM(l.credit) FILTER (WHERE l.value_date BETWEEN $1 AND $2), 0)::float8 AS credits,
            COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.value_date <= $2), 0)::float8 AS balance
       FROM revenue_control_accounts a LEFT JOIN ledger_entries l ON (a.account LIKE '%:' AND l.account LIKE a.account || '%') OR l.account = a.account
      GROUP BY a.code, a.account, a.name_en, a.name_ar, a.name_fr ORDER BY a.code`, [`${p.year}-01-01`, `${p.year}-12-31`]) },
  progressive: { title: "Progressive revenue collection to a date, by classification", needs: ["date"], run: p => q(
    `SELECT e.revenue_code, ${NAMES}, SUM(e.amount)::float8 AS net, SUM(e.amount) FILTER (WHERE ${COLLECTED})::float8 AS collected
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
      WHERE e.value_date BETWEEN date_trunc('year', $1::date) AND $1 AND e.share_status <> 'INCORRECT' AND e.source <> 'OFFICE_TRANSFER'
      GROUP BY e.revenue_code, ${NAMES} ORDER BY e.revenue_code`, [p.date]) },
  monthly_analysis: { title: "Monthly analysis: collections, refunds, corrections and net revenue", needs: ["month"], run: p => q(
    `SELECT e.revenue_code, ${NAMES},
            COALESCE(SUM(e.amount) FILTER (WHERE ${COLLECTED}), 0)::float8 AS collections,
            COALESCE(SUM(e.amount) FILTER (WHERE e.source = 'REFUND'), 0)::float8 AS refunds,
            COALESCE(SUM(e.amount) FILTER (WHERE e.source IN ('RECLASSIFICATION') OR (e.source = 'RECEIPT' AND e.amount < 0)), 0)::float8 AS corrections,
            SUM(e.amount)::float8 AS net
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
      WHERE to_char(e.value_date, 'YYYY-MM') = $1 AND e.share_status <> 'INCORRECT' AND e.source <> 'OFFICE_TRANSFER' AND NOT (e.share_status = 'NONE' AND e.source <> 'RECLASSIFICATION')
      GROUP BY e.revenue_code, ${NAMES} ORDER BY e.revenue_code`, [p.month]) },
  monthly_sharing: { title: "Monthly allocation of revenue shares, by classification and governorate", needs: ["month"], run: p => q(
    `SELECT e.revenue_code, ${NAMES}, e.governorate, SUM(e.amount)::float8 AS total, SUM(e.central)::float8 AS central, SUM(e.local)::float8 AS governorate_share
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
      WHERE e.share_status = 'SHARED' AND to_char(e.value_date, 'YYYY-MM') = $1 GROUP BY e.revenue_code, ${NAMES}, e.governorate ORDER BY 1, 5`, [p.month]) },
  plan_vs_actual: { title: "Monthly plan and actual receipts, by classification", needs: ["month"], run: p => q(
    `WITH plan AS (SELECT revenue_code, SUM(months[$2::int]) AS month_plan, SUM(annual) AS annual FROM revenue_plans WHERE year = $3 AND current GROUP BY 1),
          act AS (SELECT revenue_code, SUM(amount) FILTER (WHERE to_char(value_date,'YYYY-MM') = $1) AS month_actual,
                         SUM(amount) FILTER (WHERE value_date >= make_date($3, 1, 1) AND to_char(value_date,'YYYY-MM') <= $1) AS ytd_actual
                    FROM revenue_entries WHERE share_status <> 'INCORRECT' AND source <> 'OFFICE_TRANSFER' AND NOT (share_status = 'NONE' AND source <> 'RECLASSIFICATION') GROUP BY 1)
     SELECT c.code AS revenue_code, ${NAMES}, COALESCE(plan.month_plan,0)::float8 AS month_plan, COALESCE(act.month_actual,0)::float8 AS month_actual,
            (COALESCE(act.month_actual,0) - COALESCE(plan.month_plan,0))::float8 AS variance, COALESCE(plan.annual,0)::float8 AS annual_plan, COALESCE(act.ytd_actual,0)::float8 AS ytd_actual,
            CASE WHEN COALESCE(plan.annual,0) > 0 THEN round(COALESCE(act.ytd_actual,0) / plan.annual, 4)::float8 END AS ytd_rate
       FROM revenue_codes c LEFT JOIN plan ON plan.revenue_code = c.code LEFT JOIN act ON act.revenue_code = c.code
      WHERE NOT c.unclassified ORDER BY c.code`, [p.month, Number(p.month.slice(5)), Number(p.month.slice(0, 4))]) },
  daily_by_code: { title: "Daily collection: receipts, refunds and net, by classification (governorate revenue)", needs: ["date"], run: p => q(
    `SELECT e.revenue_code, ${NAMES}, COALESCE(SUM(e.amount) FILTER (WHERE e.amount > 0), 0)::float8 AS receipts, COALESCE(SUM(e.amount) FILTER (WHERE e.source = 'REFUND'), 0)::float8 AS refunds,
            SUM(e.amount)::float8 AS net, COALESCE(SUM(e.local), 0)::float8 AS governorate_share
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
      WHERE e.value_date = $1 AND e.share_status <> 'INCORRECT' AND e.source NOT IN ('OFFICE_TRANSFER') GROUP BY e.revenue_code, ${NAMES} ORDER BY 1`, [p.date]) },
  ytd_by_code: { title: "Year-to-date collection by classification", needs: ["date"], run: p => q(
    `SELECT e.revenue_code, ${NAMES}, COALESCE(SUM(e.amount) FILTER (WHERE e.amount > 0), 0)::float8 AS receipts, COALESCE(SUM(e.amount) FILTER (WHERE e.source = 'REFUND'), 0)::float8 AS refunds,
            SUM(e.amount)::float8 AS net, COALESCE(SUM(e.central), 0)::float8 AS central, COALESCE(SUM(e.local), 0)::float8 AS governorate_share
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
      WHERE e.value_date BETWEEN date_trunc('year', $1::date) AND $1 AND e.share_status <> 'INCORRECT' AND e.source <> 'OFFICE_TRANSFER' GROUP BY e.revenue_code, ${NAMES} ORDER BY 1`, [p.date]) },
  daily_by_governorate: { title: "Daily collection and sharing by governorate", needs: ["date"], run: p => q(
    `SELECT e.governorate, g.name_en, g.name_ar, g.name_fr, e.revenue_code, SUM(e.amount)::float8 AS collected, COALESCE(SUM(e.central),0)::float8 AS central, COALESCE(SUM(e.local),0)::float8 AS governorate_share
       FROM revenue_entries e LEFT JOIN governorates g ON g.code = e.governorate
      WHERE e.value_date = $1 AND e.share_status <> 'INCORRECT' AND e.source <> 'OFFICE_TRANSFER' GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 5`, [p.date]) },
  ytd_by_governorate: { title: "Year-to-date collection and sharing by governorate", needs: ["date"], run: p => q(
    `SELECT e.governorate, g.name_en, g.name_ar, g.name_fr, SUM(e.amount)::float8 AS collected, COALESCE(SUM(e.central),0)::float8 AS central, COALESCE(SUM(e.local),0)::float8 AS governorate_share
       FROM revenue_entries e LEFT JOIN governorates g ON g.code = e.governorate
      WHERE e.value_date BETWEEN date_trunc('year', $1::date) AND $1 AND e.share_status <> 'INCORRECT' AND e.source <> 'OFFICE_TRANSFER' GROUP BY 1, 2, 3, 4 ORDER BY 1`, [p.date]) },
  sharing_worksheet: { title: "Daily revenue sharing worksheet: total, rate, central and governorate shares", needs: ["date"], run: p => q(
    `SELECT e.revenue_code, ${NAMES}, e.governorate, SUM(e.amount)::float8 AS total,
            CASE WHEN SUM(e.amount) <> 0 THEN round(SUM(e.local) / SUM(e.amount), 4)::float8 END AS governorate_rate, SUM(e.central)::float8 AS central, SUM(e.local)::float8 AS governorate_share,
            SUM(e.local) FILTER (WHERE e.source = 'REFUND')::float8 AS refund_deductions
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code WHERE e.share_status = 'SHARED' AND e.value_date = $1
      GROUP BY e.revenue_code, ${NAMES}, e.governorate ORDER BY 1, 5`, [p.date]) },
  by_bank_detail: { title: "Daily revenues collected by each bank, by classification", needs: ["date"], run: p => q(
    `SELECT p.bank_code, b.name_en AS bank_en, b.name_ar AS bank_ar, b.name_fr AS bank_fr, p.revenue_code, p.po_number, p.payer_name, p.payer_tin, p.amount::float8 AS amount, p.status
       FROM revenue_payment_orders p JOIN revenue_banks b ON b.code = p.bank_code WHERE p.value_date = $1 ORDER BY p.bank_code, p.revenue_code, p.po_number`, [p.date]) },
  by_bank_summary: { title: "Summary of daily revenues by classification and bank", needs: ["date"], run: p => q(
    `SELECT p.revenue_code, p.bank_code, COUNT(*)::int AS orders, SUM(p.amount)::float8 AS amount FROM revenue_payment_orders p
      WHERE p.value_date = $1 AND p.status <> 'INCORRECT_RECIPIENT' GROUP BY 1, 2 ORDER BY 1, 2`, [p.date]) },
  po_summary_by_bank: { title: "Electronic payment orders of a day, by sending bank (reconciliation)", needs: ["date"], run: p => q(
    `SELECT p.bank_code, COUNT(*)::int AS orders, SUM(p.amount)::float8 AS amount, COUNT(*) FILTER (WHERE p.status = 'UNCLASSIFIED')::int AS unclassified,
            COUNT(*) FILTER (WHERE p.status = 'INCORRECT_RECIPIENT')::int AS incorrect, string_agg(DISTINCT f.ref, ' ') AS files, string_agg(DISTINCT f.source, ' ') AS sources
       FROM revenue_payment_orders p JOIN revenue_po_files f ON f.id = p.file_id WHERE p.value_date = $1 GROUP BY 1 ORDER BY 1`, [p.date]) },
  payment_orders: { title: "List of payment orders of a day, by governorate, classification and bank", needs: ["date"], run: p => q(
    `SELECT p.governorate, p.revenue_code, p.bank_code, p.po_number, p.bank_ref, p.payer_name, p.payer_tin, p.amount::float8 AS amount, p.status FROM revenue_payment_orders p
      WHERE p.value_date = $1 ORDER BY p.governorate, p.revenue_code, p.bank_code, p.po_number`, [p.date]) },
  incorrect_orders: { title: "Incorrect payment orders (recipient account is not a treasury account)", needs: ["range"], run: p => q(
    `SELECT p.po_number, p.bank_ref, p.value_date::text AS value_date, p.payer_bank, p.payer_account, p.recipient_bank, p.recipient_account, p.amount::float8 AS amount, p.payer_name
       FROM revenue_payment_orders p WHERE p.status = 'INCORRECT_RECIPIENT' AND p.value_date BETWEEN $1 AND $2 ORDER BY p.value_date, p.po_number`, [p.from, p.to]) },
  unclassified: { title: "Unclassified receipts for referral, by tax office", needs: ["range"], run: p => q(
    `SELECT COALESCE(e.tax_office, '—') AS tax_office, e.collector_no, e.source_ref, e.value_date::text AS value_date, po.given_code, po.payer_name, po.payer_tin, e.amount::float8 AS amount
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code AND c.unclassified
       LEFT JOIN revenue_payment_orders po ON e.source = 'PAYMENT_ORDER' AND po.bank_code || '/' || po.po_number = e.source_ref
      WHERE e.share_status = 'PENDING' AND e.value_date BETWEEN $1 AND $2 ORDER BY 1, 2, 4`, [p.from, p.to]) },
  collector_statement: { title: "Collector statement details", needs: [], run: p => q(
    `SELECT s.ref, s.collector_no, s.statement_no, s.statement_date::text AS statement_date, l.line_no, l.revenue_code, l.collected_on::text AS collected_on, l.payer_name, l.receipt_no, l.amount::float8 AS amount, l.method
       FROM collector_statements s JOIN collector_statement_lines l ON l.statement_id = s.id
      WHERE ($1::text IS NULL OR s.collector_no = $1) AND ($2::text IS NULL OR s.statement_no = $2) ORDER BY s.id DESC, l.line_no LIMIT 2000`, [p.collector ?? null, p.statement ?? null]) },
  collectors_daily: { title: "Daily revenues collected by collectors, by classification", needs: ["date"], run: p => q(
    `SELECT e.revenue_code, e.collector_no, COUNT(*)::int AS lines, SUM(e.amount)::float8 AS amount FROM revenue_entries e
      WHERE e.source = 'COLLECTOR' AND e.value_date = $1 GROUP BY 1, 2 ORDER BY 1, 2`, [p.date]) },
  banking_check: { title: "Collector statements and banking: collected, banked, difference", needs: ["range"], run: p => q(
    `SELECT s.ref, s.collector_no, s.statement_no, s.statement_date::text AS statement_date, s.total::float8 AS collected, s.banked_amount::float8 AS banked, s.bank_slip,
            (COALESCE(s.banked_amount, 0) - s.total)::float8 AS difference
       FROM collector_statements s WHERE s.statement_date BETWEEN $1 AND $2 ORDER BY s.statement_date, s.ref`, [p.from, p.to]) },
  daily_summary: { title: "Daily collection summary by bank and collector", needs: ["date"], run: p => q(
    `SELECT CASE WHEN e.bank_code IS NOT NULL THEN 'BANK' WHEN e.collector_no IS NOT NULL THEN 'COLLECTOR' ELSE e.source END AS channel,
            COALESCE(e.bank_code, e.collector_no, '—') AS who, COUNT(*)::int AS items, SUM(e.amount)::float8 AS amount
       FROM revenue_entries e WHERE e.value_date = $1 AND e.amount > 0 AND e.source IN ('RECEIPT','PAYMENT_ORDER','COLLECTOR','FX_ADVICE') AND e.share_status <> 'INCORRECT'
      GROUP BY 1, 2 ORDER BY 1, 2`, [p.date]) },
  journals: { title: "Journal listing of revenue postings", needs: ["range"], run: p => q(
    `SELECT l.journal, l.value_date::text AS value_date, l.account, g.name_en, g.name_ar, g.name_fr, l.debit::float8 AS debit, l.credit::float8 AS credit, l.memo
       FROM ledger_entries l LEFT JOIN gl_accounts g ON g.code = l.account
      WHERE l.source IN ('receipt','revenue_po_file','collector_statement','revenue_fx_advice','revenue_sharing','revenue_refund') AND l.value_date BETWEEN $1 AND $2
      ORDER BY l.value_date, l.journal, l.debit DESC LIMIT 5000`, [p.from, p.to]) },
  local_shares: { title: "Daily local budget shares: shares, refund deductions and net due to each governorate", needs: ["date"], run: p => q(
    `SELECT e.governorate, g.name_en, g.name_ar, g.name_fr, e.revenue_code,
            COALESCE(SUM(e.local) FILTER (WHERE e.amount > 0), 0)::float8 AS shares, COALESCE(SUM(e.local) FILTER (WHERE e.amount < 0), 0)::float8 AS deductions, SUM(e.local)::float8 AS net_due
       FROM revenue_entries e JOIN governorates g ON g.code = e.governorate
      WHERE e.share_status = 'SHARED' AND e.value_date = $1 AND e.local <> 0 GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 5`, [p.date]) },
  refunds: { title: "Revenue refunds of a day, by classification", needs: ["date"], run: p => q(
    `SELECT f.revenue_code, f.ref, f.payer_name, f.payer_tin, f.original_ref, f.amount::float8 AS amount, f.reason, f.requested_by, f.decided_by FROM revenue_refunds f
      WHERE f.status = 'APPROVED' AND f.decided_at::date = $1 ORDER BY f.revenue_code, f.ref`, [p.date]) },
  reclassifications: { title: "Inter-classification transfers of a day", needs: ["date"], run: p => q(
    `SELECT e.source_ref, e.revenue_code, e.amount::float8 AS amount, e.note, e.created_by FROM revenue_entries e WHERE e.source = 'RECLASSIFICATION' AND e.created_at::date = $1 ORDER BY e.id`, [p.date]) },
  office_transfers: { title: "Transfers of revenue between tax offices of a day", needs: ["date"], run: p => q(
    `SELECT e.source_ref, e.tax_office, e.revenue_code, e.amount::float8 AS amount, e.note, e.created_by FROM revenue_entries e WHERE e.source = 'OFFICE_TRANSFER' AND e.created_at::date = $1 ORDER BY e.id`, [p.date]) },
  receipts_summary: { title: "Revenue receipts summary: central and governorate, day and year to date", needs: ["date"], run: p => q(
    `SELECT e.revenue_code, ${NAMES},
            COALESCE(SUM(e.central) FILTER (WHERE e.value_date = $1), 0)::float8 AS central_day, COALESCE(SUM(e.local) FILTER (WHERE e.value_date = $1), 0)::float8 AS governorate_day,
            COALESCE(SUM(e.central), 0)::float8 AS central_ytd, COALESCE(SUM(e.local), 0)::float8 AS governorate_ytd
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
      WHERE e.share_status = 'SHARED' AND e.value_date BETWEEN date_trunc('year', $1::date) AND $1 GROUP BY e.revenue_code, ${NAMES} ORDER BY 1`, [p.date]) },
  receipts_detail: { title: "Revenue receipts detail: by classification then governorate, day and year to date", needs: ["date"], run: p => q(
    `SELECT e.revenue_code, e.governorate, COALESCE(SUM(e.central) FILTER (WHERE e.value_date = $1), 0)::float8 AS central_day, COALESCE(SUM(e.local) FILTER (WHERE e.value_date = $1), 0)::float8 AS governorate_day,
            COALESCE(SUM(e.central), 0)::float8 AS central_ytd, COALESCE(SUM(e.local), 0)::float8 AS governorate_ytd
       FROM revenue_entries e WHERE e.share_status = 'SHARED' AND e.value_date BETWEEN date_trunc('year', $1::date) AND $1 GROUP BY 1, 2 ORDER BY 1, 2`, [p.date]) },
  export_daily: { title: "Daily revenue by classification for the Central Treasury and tax offices (export)", needs: ["date"], run: p => q(
    `SELECT $1::text AS value_date, e.revenue_code, COALESCE(e.tax_office, '') AS tax_office, COALESCE(e.governorate, '') AS governorate, SUM(e.amount)::float8 AS net
       FROM revenue_entries e WHERE e.value_date = $1::date AND e.share_status <> 'INCORRECT' AND e.source <> 'OFFICE_TRANSFER' AND ($2::text IS NULL OR e.tax_office = $2)
      GROUP BY 2, 3, 4 ORDER BY 2, 3, 4`, [p.date, p.taxOffice ?? null]) },
};

export function reportList() {
  return Object.entries(REPORTS).map(([key, r]) => ({ key, title: r.title, needs: r.needs }));
}

export async function runReport(u: AuthUser, key: string, params: URLSearchParams) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const r = REPORTS[key];
  if (!r) throw badRequest("revenue.unknown_report");
  const p: any = Object.fromEntries(params.entries());
  const now = new Date();
  p.date = isDate(p.date) ? p.date : now.toISOString().slice(0, 10);
  p.month = isMonth(p.month) ? p.month : p.date.slice(0, 7);
  p.year = Number.isInteger(Number(p.year)) && p.year ? Number(p.year) : Number(p.date.slice(0, 4));
  p.from = isDate(p.from) ? p.from : `${p.date.slice(0, 4)}-01-01`;
  p.to = isDate(p.to) ? p.to : p.date;
  if (p.from > p.to) throw badRequest("revenue.invalid_range");
  return r.run(p);
}
