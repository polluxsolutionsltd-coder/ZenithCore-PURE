/**
 * FP 10.6: stores reports, on screen and in every export format.
 *   balance       item balance by store: quantity, average cost, value, reorder level (10.6.1)
 *   transactions  item transaction list for a period: receipts, issues, transfers, adjustments (10.6.2)
 *   valuation     stock value by store and category (10.6.3)
 *   reorder       items at or below their reorder level
 *   slow_moving   items held but not issued for a number of days (default 90)
 *   consumption   issues by unit and item in a period
 *   receipts      goods received by supplier and purchase order in a period
 *   pending       store documents waiting in their workflow, with the step and how long
 */
import { db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { workflow } from "./stores.service.js";

export const STOCK_REPORTS = ["balance", "transactions", "valuation", "reorder", "slow_moving", "consumption", "receipts", "pending"] as const;
const READERS = ["STORES_OFFICER", "MINISTRY_APPROVER", "ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN", "PROCUREMENT_OFFICER", "FIN_CONTROLLER"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));

export async function stockReport(u: AuthUser, report: string, q: { from?: string; to?: string; days?: string; store?: string }) {
  if (!READERS.includes(u.role)) throw forbidden();
  if (!(STOCK_REPORTS as readonly string[]).includes(report)) throw badRequest("stock.unknown_report");
  const c = db();
  const m = ["STORES_OFFICER", "MINISTRY_APPROVER", "PROCUREMENT_OFFICER"].includes(u.role) ? u.orgId
    : u.role === "FIN_CONTROLLER" ? (await c.query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.parent_id : null;
  const from = isDate(q.from) ? q.from! : `${new Date().getFullYear()}-01-01`, to = isDate(q.to) ? q.to! : new Date().toISOString().slice(0, 10);
  if (from > to) throw badRequest("stock.invalid_period");
  const store = q.store ? Number(q.store) : null;
  const scope = `($1::text IS NULL OR i.ministry_id = $1) AND ($2::int IS NULL OR s.id = $2)`;
  const base = [m, store];
  const params = { from, to };
  const sum = (rows: any[], k: string) => money(rows.reduce((t, r) => t + Number(r[k] ?? 0), 0));

  if (report === "balance" || report === "reorder") {
    const rows = (await c.query(
      `SELECT i.ministry_id, s.code AS store, i.code, i.name, i.unit, i.category, i.reorder_level::float8 AS reorder_level,
              SUM(m.qty)::float8 AS qty, SUM(m.value)::float8 AS value, max(m.created_at) AS last_move,
              (SELECT SUM(x.qty) FROM stock_moves x WHERE x.item_id = i.id)::float8 AS item_total
         FROM stock_items i JOIN stock_moves m ON m.item_id = i.id JOIN stores s ON s.id = m.store_id
        WHERE ${scope} AND ($3::date IS NULL OR m.created_at::date <= $3::date) GROUP BY i.id, s.code ORDER BY i.ministry_id, s.code, i.code`, [...base, report === "balance" ? to : null])).rows
      .map((r: any) => ({ ...r, avg_cost: r.qty > 0 ? money(r.value / r.qty) : 0, value: money(r.value), low: r.item_total <= r.reorder_level }));
    const out = report === "reorder" ? rows.filter(r => r.low) : rows;
    return { report, columns: ["ministry_id", "store", "code", "name", "category", "unit", "qty", "avg_cost", "value", "reorder_level", "last_move"], rows: out, totals: { value: sum(out, "value") }, params };
  }
  if (report === "transactions") {
    const rows = (await c.query(
      `SELECT m.created_at::date AS date, m.ref, m.kind, s.code AS store, i.code, i.name, m.qty::float8 AS qty, m.value::float8 AS value, o.id AS unit, p.ref AS po_ref, u.username AS by, m.note
         FROM stock_moves m JOIN stock_items i ON i.id = m.item_id JOIN stores s ON s.id = m.store_id JOIN users u ON u.id = m.created_by
         LEFT JOIN orgs o ON o.id = m.issued_to LEFT JOIN purchase_orders p ON p.id = m.purchase_order_id
        WHERE ${scope} AND m.created_at::date BETWEEN $3 AND $4 ORDER BY m.id`, [...base, from, to])).rows.map((r: any) => ({ ...r, date: String(r.date).slice(0, 10) }));
    return { report, columns: ["date", "ref", "kind", "store", "code", "name", "qty", "value", "unit", "po_ref", "by", "note"], rows, params,
      groups: ["RECEIPT", "ISSUE", "TRANSFER_OUT", "TRANSFER_IN", "ADJUST"].map(k => ({ key: k, count: rows.filter((r: any) => r.kind === k).length, value: sum(rows.filter((r: any) => r.kind === k), "value") })) };
  }
  if (report === "valuation") {
    const rows = (await c.query(
      `SELECT i.ministry_id, s.code AS store, COALESCE(i.category, '—') AS category, COUNT(DISTINCT i.id)::int AS items, SUM(m.value)::float8 AS value
         FROM stock_items i JOIN stock_moves m ON m.item_id = i.id JOIN stores s ON s.id = m.store_id WHERE ${scope} AND m.created_at::date <= $3
        GROUP BY i.ministry_id, s.code, i.category ORDER BY i.ministry_id, s.code, category`, [...base, to])).rows.map((r: any) => ({ ...r, value: money(r.value) }));
    return { report, columns: ["ministry_id", "store", "category", "items", "value"], rows, totals: { value: sum(rows, "value") }, params: { to } };
  }
  if (report === "slow_moving") {
    const days = Math.min(Math.max(Number(q.days ?? 90) || 90, 7), 1000);
    const rows = (await c.query(
      `SELECT i.ministry_id, i.code, i.name, i.unit, SUM(m.qty)::float8 AS qty, SUM(m.value)::float8 AS value,
              (SELECT max(x.created_at)::date FROM stock_moves x WHERE x.item_id = i.id AND x.kind = 'ISSUE') AS last_issue
         FROM stock_items i JOIN stock_moves m ON m.item_id = i.id JOIN stores s ON s.id = m.store_id WHERE ${scope}
        GROUP BY i.id HAVING SUM(m.qty) > 0 ORDER BY i.code`, base)).rows
      .filter((r: any) => !r.last_issue || (Date.now() - Date.parse(String(r.last_issue).slice(0, 10))) / 86400e3 >= days)
      .map((r: any) => ({ ...r, value: money(r.value), last_issue: r.last_issue ? String(r.last_issue).slice(0, 10) : null }));
    return { report, columns: ["ministry_id", "code", "name", "unit", "qty", "value", "last_issue"], rows, totals: { value: sum(rows, "value") }, params: { days } };
  }
  if (report === "consumption") {
    const rows = (await c.query(
      `SELECT o.id AS unit, o.name_en AS unit_name, i.code, i.name, i.unit AS measure, (-SUM(m.qty))::float8 AS qty, (-SUM(m.value))::float8 AS value
         FROM stock_moves m JOIN stock_items i ON i.id = m.item_id JOIN stores s ON s.id = m.store_id JOIN orgs o ON o.id = m.issued_to
        WHERE ${scope} AND m.kind = 'ISSUE' AND m.created_at::date BETWEEN $3 AND $4 GROUP BY o.id, i.id ORDER BY o.id, i.code`, [...base, from, to])).rows.map((r: any) => ({ ...r, value: money(r.value) }));
    return { report, columns: ["unit", "unit_name", "code", "name", "measure", "qty", "value"], rows, totals: { value: sum(rows, "value") }, params };
  }
  if (report === "receipts") {
    const rows = (await c.query(
      `SELECT d.ref, d.finalized_at::date AS date, p.ref AS po_ref, sp.name AS supplier, d.delivery_note, s.code AS store, COUNT(l.id)::int AS lines, SUM(l.qty * l.unit_cost)::float8 AS value
         FROM store_docs d JOIN store_doc_lines l ON l.doc_id = d.id JOIN stores s ON s.id = d.store_id JOIN purchase_orders p ON p.id = d.purchase_order_id JOIN suppliers sp ON sp.id = p.supplier_id
         JOIN stock_items i ON i.id = l.item_id
        WHERE ${scope} AND d.kind = 'RECEIPT' AND d.status = 'FINALIZED' AND d.finalized_at::date BETWEEN $3 AND $4 GROUP BY d.id, p.ref, sp.name, s.code ORDER BY d.finalized_at`, [...base, from, to])).rows
      .map((r: any) => ({ ...r, date: String(r.date).slice(0, 10), value: money(r.value) }));
    return { report, columns: ["date", "ref", "po_ref", "supplier", "delivery_note", "store", "lines", "value"], rows, totals: { value: sum(rows, "value") }, params };
  }
  // pending
  const wf = await workflow(c);
  const rows = (await c.query(
    `SELECT d.ref, d.kind, d.status, d.next_step, d.ministry_id, s.code AS store, d.submitted_at, (now()::date - d.submitted_at::date) AS days
       FROM store_docs d JOIN stores s ON s.id = d.store_id WHERE ($1::text IS NULL OR d.ministry_id = $1) AND ($2::int IS NULL OR s.id = $2) AND d.status IN ('SUBMITTED','REVIEWED','APPROVED')
      ORDER BY d.submitted_at`, base)).rows
    .map((r: any) => ({ ...r, submitted_at: String(r.submitted_at instanceof Date ? r.submitted_at.toISOString() : r.submitted_at).slice(0, 10), awaiting: wf[r.kind as keyof typeof wf][r.next_step]?.step ?? null, duty: wf[r.kind as keyof typeof wf][r.next_step]?.duty ?? null }));
  return { report, columns: ["ref", "kind", "status", "store", "awaiting", "duty", "submitted_at", "days"], rows, params: {} };
}
