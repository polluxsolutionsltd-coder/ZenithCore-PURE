/**
 * GRP 4 – Stores (inventory), first version.
 *
 *  - Each ministry keeps a catalogue of stock items with a unit and a reorder level.
 *  - The stores officer records receipts (quantity and unit cost; optionally against an
 *    active commitment of the ministry, so deliveries can be checked against the order),
 *    issues to the ministry's units at weighted average cost, and count adjustments
 *    with a reason.
 *  - Under the cash basis, stores were expensed when paid: stock values are management
 *    information and are not posted to the ledger.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const qtyOk = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const READERS = ["STORES_OFFICER", "MINISTRY_APPROVER", "ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN"];
const ministryScope = (u: AuthUser) => ["STORES_OFFICER", "MINISTRY_APPROVER"].includes(u.role) ? u.orgId : null;

async function balance(c: Db, itemId: number) {
  const r = (await c.query("SELECT COALESCE(SUM(qty),0)::float8 AS qty, COALESCE(SUM(value),0)::float8 AS value FROM stock_moves WHERE item_id = $1", [itemId])).rows[0];
  return { qty: money(r.qty), value: money(r.value), avg: r.qty > 0 ? r.value / r.qty : 0 };
}

async function lockItem(c: Db, u: AuthUser, itemId: number) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  const it = (await c.query("SELECT * FROM stock_items WHERE id = $1 FOR UPDATE", [Number(itemId)])).rows[0];
  if (!it || it.ministry_id !== u.orgId) throw notFound("stock.item_not_found");
  return it;
}

async function move(c: Db, u: AuthUser, it: any, kind: string, qty: number, value: number, extra: { commitmentId?: number | null; issuedTo?: string | null; note?: string | null }) {
  const n = (await c.query("SELECT nextval('stock_ref_seq') AS n")).rows[0].n;
  const ref = `${{ RECEIPT: "GRN", ISSUE: "SIV", ADJUST: "ADJ" }[kind]}-${new Date().getFullYear()}-${String(n).padStart(6, "0")}`;
  await c.query("INSERT INTO stock_moves (ref, item_id, kind, qty, value, commitment_id, issued_to, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [ref, it.id, kind, money(qty), money(value), extra.commitmentId ?? null, extra.issuedTo ?? null, extra.note ?? null, u.id]);
  await audit(c, { actor: u.username, action: `stock.${kind.toLowerCase()}`, entity: "stock_item", entityId: it.id, data: { ref, item: it.code, qty: money(qty), value: money(value), ...extra } });
  const b = await balance(c, it.id);
  if (kind !== "RECEIPT" && b.qty <= Number(it.reorder_level) && b.qty - qty > Number(it.reorder_level)) {
    await notify(c, { role: "STORES_OFFICER", orgId: it.ministry_id, key: "stock.reorder", params: { item: it.name, qty: b.qty } });
  }
  return { ref, balance: b };
}

export async function listItems(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ministryScope(u);
  const rows = (await db().query(
    `SELECT i.id, i.ministry_id, i.code, i.name, i.unit, i.reorder_level::float8 AS reorder_level,
            COALESCE(SUM(s.qty),0)::float8 AS qty, COALESCE(SUM(s.value),0)::float8 AS value, max(s.created_at) AS last_move
       FROM stock_items i LEFT JOIN stock_moves s ON s.item_id = i.id ${m ? "WHERE i.ministry_id = $1" : ""}
      GROUP BY i.id ORDER BY i.ministry_id, i.code`, m ? [m] : [])).rows;
  return rows.map((r: any) => ({ ...r, avg: r.qty > 0 ? money(r.value / r.qty) : 0, low: r.qty <= r.reorder_level }));
}

export async function createItem(u: AuthUser, input: { code: string; name: string; unit: string; reorderLevel?: number }) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,20}$/.test(code)) throw badRequest("stock.invalid_code");
  if (!input.name?.trim() || input.name.trim().length < 3 || !input.unit?.trim()) throw badRequest("stock.fields_required");
  const reorder = Number(input.reorderLevel ?? 0);
  if (!(reorder >= 0)) throw badRequest("stock.invalid_qty");
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM stock_items WHERE ministry_id = $1 AND code = $2", [u.orgId, code])).rows[0]) throw conflict("stock.duplicate_code");
    const r = (await c.query("INSERT INTO stock_items (ministry_id, code, name, unit, reorder_level, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [u.orgId, code, input.name.trim(), input.unit.trim(), reorder, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "stock.item_add", entity: "stock_item", entityId: r.id, data: { code, name: input.name.trim() } });
    return { id: r.id, code };
  });
}

export async function receive(u: AuthUser, input: { itemId: number; qty: number; unitCost: number; commitmentId?: number; note?: string }) {
  if (!qtyOk(input.qty)) throw badRequest("stock.invalid_qty");
  if (!(Number(input.unitCost) >= 0)) throw badRequest("stock.invalid_cost");
  return tx(async c => {
    const it = await lockItem(c, u, input.itemId);
    let commitmentId: number | null = null;
    if (input.commitmentId) {
      const k = (await c.query("SELECT id, ministry_id, status FROM commitments WHERE id = $1", [Number(input.commitmentId)])).rows[0];
      if (!k || k.ministry_id !== it.ministry_id || k.status !== "ACTIVE") throw badRequest("stock.commitment_not_active");
      commitmentId = k.id;
    }
    return move(c, u, it, "RECEIPT", Number(input.qty), Number(input.qty) * Number(input.unitCost), { commitmentId, note: input.note?.trim() || null });
  });
}

export async function issue(u: AuthUser, input: { itemId: number; qty: number; issuedTo: string; note?: string }) {
  if (!qtyOk(input.qty)) throw badRequest("stock.invalid_qty");
  return tx(async c => {
    const it = await lockItem(c, u, input.itemId);
    const unit = (await c.query("SELECT id, parent_id FROM orgs WHERE id = $1", [input.issuedTo])).rows[0];
    if (!unit || unit.parent_id !== it.ministry_id) throw badRequest("stock.unit_not_in_ministry");
    const b = await balance(c, it.id);
    const qty = Number(input.qty);
    if (qty > b.qty) throw conflict("stock.insufficient", { available: b.qty });
    const value = qty === b.qty ? b.value : money(b.avg * qty); // the last unit takes what is left, so no residue remains
    return move(c, u, it, "ISSUE", -qty, -value, { issuedTo: unit.id, note: input.note?.trim() || null });
  });
}

export async function adjust(u: AuthUser, input: { itemId: number; countedQty: number; note: string }) {
  const counted = Number(input.countedQty);
  if (!(counted >= 0) || Math.round(counted * 100) !== counted * 100) throw badRequest("stock.invalid_qty");
  const note = (input.note ?? "").trim();
  if (note.length < 10) throw badRequest("stock.reason_required");
  return tx(async c => {
    const it = await lockItem(c, u, input.itemId);
    const b = await balance(c, it.id);
    const diff = money(counted - b.qty);
    if (diff === 0) throw badRequest("stock.no_difference");
    if (diff > 0 && b.qty === 0) throw badRequest("stock.receipt_needed");
    const value = counted === 0 ? -b.value : money(b.avg * diff);
    return move(c, u, it, "ADJUST", diff, value, { note });
  });
}

export async function itemMoves(u: AuthUser, itemId: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const it = (await db().query("SELECT * FROM stock_items WHERE id = $1", [itemId])).rows[0];
  const m = ministryScope(u);
  if (!it || (m && it.ministry_id !== m)) throw notFound("stock.item_not_found");
  const rows = (await db().query(
    `SELECT s.ref, s.kind, s.qty::float8 AS qty, s.value::float8 AS value, s.note, s.created_at, s.issued_to, k.ref AS commitment_ref, u.username AS by,
            o.name_en AS to_en, o.name_ar AS to_ar, o.name_fr AS to_fr
       FROM stock_moves s JOIN users u ON u.id = s.created_by LEFT JOIN commitments k ON k.id = s.commitment_id LEFT JOIN orgs o ON o.id = s.issued_to
      WHERE s.item_id = $1 ORDER BY s.id`, [itemId])).rows;
  let q = 0, v = 0;
  return { item: it, moves: rows.map((r: any) => ({ ...r, balanceQty: (q = money(q + r.qty)), balanceValue: (v = money(v + r.value)) })) };
}

/** Units of the user's ministry (to issue to). */
export async function issueUnits(u: AuthUser) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  return (await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE parent_id = $1 AND kind = 'SPENDING_UNIT' ORDER BY id", [u.orgId])).rows;
}
