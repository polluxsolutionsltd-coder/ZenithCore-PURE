/**
 * FP 9.4: asset reports. Each answers on screen and downloads in every export format.
 *   codes        asset code listing
 *   register     asset register details (every field of the record)
 *   by_org, by_custodian, by_class, by_location, by_age, by_vendor, by_value, by_condition
 *                assets listed and totalled by the dimension (by_location also feeds the map by governorate)
 *   revaluation  asset revaluations in a period: value before, new value, surplus or deficit, valuer
 *   movements    acquisitions, transfers, disposals, retirements and other transactions in a period
 *   insurance    insured assets: carrier, policy, insured value, period, days to expiry; uninsured assets
 */
import { db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { ASSET_ROW, asDate, assetRule, money, READERS, ministryScope, shape } from "./assets.service.js";

export const REPORTS = ["codes", "register", "by_org", "by_custodian", "by_class", "by_location", "by_age", "by_vendor", "by_value", "by_condition", "revaluation", "movements", "insurance"] as const;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const AGE = [[0, 1, "0-1"], [1, 3, "1-3"], [3, 5, "3-5"], [5, 10, "5-10"], [10, 1000, "10+"]] as const;
const VALUE = [[0, 1_000_000, "<1m"], [1_000_000, 5_000_000, "1m-5m"], [5_000_000, 20_000_000, "5m-20m"], [20_000_000, 100_000_000, "20m-100m"], [100_000_000, Infinity, ">=100m"]] as const;

export type AssetReport = { report: string; columns: string[]; rows: any[]; totals?: any; groups?: any[]; params: any };

async function assets(u: AuthUser, includeClosed = false) {
  const m = ministryScope(u);
  const rule = await assetRule();
  const where = [m ? "a.ministry_id = $1" : null, includeClosed ? null : "a.status NOT IN ('DISPOSED','MERGED')"].filter(Boolean);
  const rows = (await db().query(`${ASSET_ROW} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY a.tag`, m ? [m] : [])).rows;
  return rows.map((a: any) => shape(a, rule));
}

const years = (from: string) => (Date.now() - Date.parse(from + "T00:00:00Z")) / (365.25 * 86400e3);

function grouped(rows: any[], key: (a: any) => string, label: (k: string, a: any) => string) {
  const g = new Map<string, any>();
  for (const a of rows) {
    const k = key(a) ?? "—";
    const x = g.get(k) ?? { key: k, label: label(k, a), count: 0, quantity: 0, gross: 0, accumulated: 0, nbv: 0 };
    x.count++; x.quantity += a.qty; x.gross += a.gross; x.accumulated += a.accumulated; x.nbv += a.nbv;
    g.set(k, x);
  }
  return [...g.values()].map(x => ({ ...x, gross: money(x.gross), accumulated: money(x.accumulated), nbv: money(x.nbv) }));
}

export async function assetReport(u: AuthUser, report: string, q: { from?: string; to?: string }): Promise<AssetReport> {
  if (!READERS.includes(u.role)) throw forbidden();
  if (!(REPORTS as readonly string[]).includes(report)) throw badRequest("asset.unknown_report");
  const DETAIL = ["tag", "description", "class", "ministry_id", "location", "governorate", "custodian", "condition", "qty", "unit", "acquired_on", "gross", "accumulated", "nbv", "status"];
  const total = (rows: any[]) => ({ count: rows.length, gross: money(rows.reduce((s, a) => s + a.gross, 0)), accumulated: money(rows.reduce((s, a) => s + a.accumulated, 0)), nbv: money(rows.reduce((s, a) => s + a.nbv, 0)) });

  if (report === "codes") {
    const rows = (await assets(u, true)).map(a => ({ tag: a.tag, description: a.description, class: a.class, status: a.status, memorandum: a.memorandum, template_code: a.template_code }));
    return { report, columns: ["tag", "description", "class", "status", "memorandum", "template_code"], rows, params: {} };
  }
  if (report === "register") {
    const rows = await assets(u, true);
    const columns = ["tag", "description", "class", "ministry_id", "unit_id", "location", "governorate", "custodian", "condition", "qty", "unit", "model", "serial_no",
      "po_ref", "po_line", "invoice_ref", "invoice_line", "supplier_name", "acquired_on", "life_years", "method", "rb_rate", "remaining_months", "cost", "gross", "accumulated", "nbv",
      "last_valuation_date", "transfer_date", "transferred_from", "status", "disposed_on", "disposal_proceeds", "disposal_expenses", "disposed_to",
      "insurer", "policy_no", "insured_value", "insured_from", "insured_to", "memorandum", "source", "document_ref"];
    return { report, columns, rows: rows.map(a => Object.fromEntries(columns.map(k => [k, a[k] ?? null]))), totals: total(rows.filter(a => !["DISPOSED", "MERGED"].includes(a.status))), params: {} };
  }
  const live = await assets(u);
  const by: Record<string, [(a: any) => string, (k: string, a: any) => string]> = {
    by_org: [a => a.ministry_id, (_, a) => a.name_en],
    by_custodian: [a => a.custodian ?? "—", k => k],
    by_class: [a => a.class, (_, a) => a.className?.en ?? a.class],
    by_location: [a => `${a.governorate ?? "—"} · ${a.location}`, k => k],
    by_age: [a => AGE.find(([lo, hi]) => years(a.acquired_on) >= lo && years(a.acquired_on) < hi)![2], k => k],
    by_vendor: [a => a.supplier_name ?? "—", k => k],
    by_value: [a => VALUE.find(([lo, hi]) => a.nbv >= lo && a.nbv < hi)![2], k => k],
    by_condition: [a => a.condition, k => k],
  };
  if (by[report]) {
    const [key, label] = by[report];
    const order = report === "by_age" ? AGE.map(x => x[2] as string) : report === "by_value" ? VALUE.map(x => x[2] as string) : null;
    let groups = grouped(live, key, label);
    groups = order ? order.map(k => groups.find(g => g.key === k)).filter(Boolean) : groups.sort((x, y) => String(x.key).localeCompare(String(y.key)));
    const rows = live.map(a => ({ group: key(a), ...Object.fromEntries(DETAIL.map(k => [k, a[k] ?? null])) })).sort((x, y) => String(x.group).localeCompare(String(y.group)));
    const extra = report === "by_location" ? { map: grouped(live, a => a.governorate ?? "—", k => k) } : {};
    return { report, columns: ["group", ...DETAIL], rows, groups, totals: total(live), params: {}, ...extra };
  }
  const from = isDate(q.from) ? q.from! : `${new Date().getFullYear()}-01-01`, to = isDate(q.to) ? q.to! : new Date().toISOString().slice(0, 10);
  if (from > to) throw badRequest("asset.invalid_period");
  const m = ministryScope(u);
  if (report === "revaluation") {
    const rows = (await db().query(
      `SELECT t.ref, a.tag, a.description, a.class, a.ministry_id, t.effective_date, t.params->>'valuationDate' AS valuation_date, t.params->>'valuer' AS valuer,
              t.gross_delta::float8 AS gross_delta, t.acc_delta::float8 AS acc_delta, (t.params->>'value')::float8 AS new_value, t.reversed_by IS NOT NULL AS reversed
         FROM asset_transactions t JOIN assets a ON a.id = t.asset_id
        WHERE t.kind = 'REVALUE' AND t.status = 'APPROVED' AND t.effective_date BETWEEN $1 AND $2 AND ($3::text IS NULL OR a.ministry_id = $3) ORDER BY t.effective_date, t.id`, [from, to, m])).rows
      .map((r: any) => {
        const grossBefore = money(r.new_value - r.gross_delta), accBefore = money(-r.acc_delta);
        const nbvBefore = money(grossBefore - accBefore);
        return { ref: r.ref, tag: r.tag, description: r.description, class: r.class, ministry_id: r.ministry_id, valuation_date: r.valuation_date, approved_on: asDate(r.effective_date), valuer: r.valuer,
          gross_before: grossBefore, accumulated_before: accBefore, nbv_before: nbvBefore, new_value: money(r.new_value), surplus: money(r.new_value - nbvBefore) };
      });
    const sum = (k: string) => money(rows.reduce((s: number, r: any) => s + r[k], 0));
    return { report, columns: ["ref", "tag", "description", "class", "ministry_id", "valuation_date", "approved_on", "valuer", "gross_before", "accumulated_before", "nbv_before", "new_value", "surplus"],
      rows, totals: { count: rows.length, nbv_before: sum("nbv_before"), new_value: sum("new_value"), surplus: sum("surplus") }, params: { from, to } };
  }
  if (report === "movements") {
    const acq = (await db().query(
      `SELECT 'ACQUISITION' AS movement, a.tag, a.description, a.class, a.ministry_id, a.created_at::date AS date, a.cost::float8 AS amount, a.quantity::float8 AS quantity, a.source AS detail
         FROM assets a WHERE a.source IN ('PAYMENT','LEGACY','MANUAL') AND a.created_at::date BETWEEN $1 AND $2 AND ($3::text IS NULL OR a.ministry_id = $3)`, [from, to, m])).rows;
    const txn = (await db().query(
      `SELECT t.kind AS movement, a.tag, a.description, a.class, a.ministry_id, t.effective_date AS date, -t.gross_delta::float8 AS amount, -t.qty_delta::float8 AS quantity,
              COALESCE(t.params->>'to', t.params->>'disposedTo', t.params->>'transactionRef', r.tag, '') AS detail
         FROM asset_transactions t JOIN assets a ON a.id = t.asset_id LEFT JOIN assets r ON r.id = t.related_asset_id
        WHERE t.status = 'APPROVED' AND t.kind <> 'MERGED_INTO' AND t.effective_date BETWEEN $1 AND $2 AND ($3::text IS NULL OR a.ministry_id = $3 OR t.params->>'approverOrg' = $3)`, [from, to, m])).rows;
    const rows = [...acq, ...txn].map((r: any) => ({ ...r, date: asDate(r.date), amount: r.movement === "DISPOSAL" ? null : money(r.amount) }))
      .sort((x, y) => String(x.date).localeCompare(String(y.date)) || x.tag.localeCompare(y.tag));
    const groups = [...new Set(rows.map(r => r.movement))].map(k => ({ key: k, count: rows.filter(r => r.movement === k).length }));
    return { report, columns: ["date", "movement", "tag", "description", "class", "ministry_id", "quantity", "amount", "detail"], rows, groups, params: { from, to } };
  }
  // insurance
  const rows = live.map(a => ({ tag: a.tag, description: a.description, class: a.class, ministry_id: a.ministry_id, insurer: a.insurer, policy_no: a.policy_no, insured_value: a.insured_value,
    insured_from: a.insured_from, insured_to: a.insured_to, nbv: a.nbv,
    days_left: a.insured_to ? Math.round((Date.parse(a.insured_to + "T00:00:00Z") - Date.now()) / 86400e3) : null,
    state: !a.insurer ? "UNINSURED" : a.insured_to && a.insured_to < to ? "EXPIRED" : "INSURED" }));
  return { report, columns: ["tag", "description", "class", "ministry_id", "insurer", "policy_no", "insured_value", "insured_from", "insured_to", "days_left", "nbv", "state"],
    rows, groups: ["INSURED", "EXPIRED", "UNINSURED"].map(k => ({ key: k, count: rows.filter(r => r.state === k).length })), params: { to } };
}
