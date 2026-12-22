/**
 * Controls the payment side applies to a claim before and after it becomes a payment order:
 *  - FP 4.4.1: funds under the sub-warrant (the line's released amount) or, for spending in an
 *    agency's name, its sub-sub-warrant – payment orders are generated only when they cover the claim;
 *  - FP 4.5.16: payment freezes by vendor, invoice, spending unit, classification, amount or all claims.
 * Kept apart from the services so documents and payments can call them without import cycles.
 */
import type { Db } from "../../db/index.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;

/** Payment orders that still take money: everything except those cancelled, rejected by the bank or returned. */
export const LIVE_PO = `p.status NOT IN ('CANCELLED','REJECTED','RETURNED')`;

/**
 * The sub-warrant (or sub-sub-warrant) a claim is paid under: its limit, what has already gone into
 * payment orders, and whether this claim fits. Lines without release control have no limit.
 */
export async function subWarrantPosition(c: Db, doc: { id: number; budget_line_id: string; agency_id?: string | null; amount: number }) {
  const line = (await c.query("SELECT id, released::float8 AS released, allotment::float8 AS allotment FROM budget_lines WHERE id = $1", [doc.budget_line_id])).rows[0];
  const agency = doc.agency_id ?? null;
  const limit = agency
    ? Number((await c.query("SELECT agency_allocated($1, $2)::float8 AS v", [line.id, agency])).rows[0].v)
    : line.released === null ? null : Math.min(line.released, line.allotment);
  const expended = Number((await c.query(
    `SELECT COALESCE(SUM(p.amount), 0)::float8 AS v FROM payment_orders p JOIN documents d ON d.id = p.document_id
      WHERE d.budget_line_id = $1 AND ${LIVE_PO} AND d.id <> $2 AND ($3::text IS NULL OR d.agency_id = $3)`, [line.id, doc.id, agency])).rows[0].v);
  const balance = limit === null ? null : money(limit - expended);
  return { tier: agency ? "SUB_SUB_WARRANT" : "SUB_WARRANT", agency, limit, expended: money(expended), balance, amount: Number(doc.amount), ok: balance === null || balance + 0.001 >= Number(doc.amount) };
}

/** The active payment freeze that stops this claim, if any. */
export async function paymentFreezeFor(c: Db, doc: any) {
  const ctx = (await c.query(
    `SELECT d.id, d.amount::float8 AS amount, d.spending_unit_id, b.economic,
            COALESCE(k.supplier_id, (SELECT s.id FROM suppliers s WHERE s.iban = d.supplier_iban LIMIT 1)) AS supplier_id,
            i.invoice_no
       FROM documents d JOIN budget_lines b ON b.id = d.budget_line_id LEFT JOIN commitments k ON k.id = d.commitment_id LEFT JOIN invoices i ON i.id = d.invoice_id
      WHERE d.id = $1`, [doc.id])).rows[0];
  if (!ctx) return null;
  return (await c.query(
    `SELECT f.*, u.username AS frozen_by_name FROM payment_freezes f JOIN users u ON u.id = f.frozen_by
      WHERE f.lifted_at IS NULL
        AND (f.all_claims OR f.supplier_id IS NOT NULL OR f.invoice_no IS NOT NULL OR f.spending_unit_id IS NOT NULL OR f.economic IS NOT NULL OR f.min_amount IS NOT NULL)
        AND (f.supplier_id IS NULL OR f.supplier_id = $1) AND (f.invoice_no IS NULL OR f.invoice_no = $2)
        AND (f.spending_unit_id IS NULL OR f.spending_unit_id = $3) AND (f.economic IS NULL OR $4 LIKE f.economic || '%')
        AND (f.min_amount IS NULL OR $5 >= f.min_amount)
      ORDER BY f.id LIMIT 1`, [ctx.supplier_id, ctx.invoice_no ?? null, ctx.spending_unit_id, ctx.economic, ctx.amount])).rows[0] ?? null;
}
