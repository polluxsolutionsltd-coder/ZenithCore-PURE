/**
 * FP 10 – Stores and inventory.
 *
 *  - Each ministry keeps a catalogue of stock items (unit, reorder level, item master code) and one or
 *    more stores (warehouses). Stock is held per store at weighted average cost per item. Under the cash
 *    basis, stores were expensed when paid: stock values are management information and are not posted
 *    to the ledger.
 *  - Nothing moves without a store document that has passed its workflow (rule STORES_WORKFLOW, set
 *    by the Ministry; each step is done by a holder of a store duty in the ministry, never by the same
 *    person twice on one document, and is electronically signed):
 *      RECEIPT     against an approved purchase order and its lines, once the delivery note is final;
 *                  submitted by the store officer, reviewed, approved, finalised by the head of
 *                  administration; it is the goods receipt note (GRN) and is printed (FP 10.1)
 *      REQUEST     a unit's request for store items, submitted by the unit (or the store officer once the
 *                  approved request is received), reviewed, approved, finalised by the head (FP 10.2)
 *      ISSUE       to a unit, against a finalised request or not, submitted by the store officer, reviewed,
 *                  approved, finalised by the procurement head (FP 10.3)
 *      TRANSFER    between stores (also of another ministry), finalised by the procurement head (FP 10.4)
 *      ADJUSTMENT  after a count: reviewed by the chief store officer, approved by the procurement head,
 *                  finalised by the financial controller (FP 10.5)
 *    A step can return the document to its author for correction or reject it, with a reason.
 *  - Automatic entry from purchasing (FP 10.1.1): when a purchase order is issued, lines that meet the
 *    Ministry's criteria (rule STORES_AUTO_RECEIPT: economic codes, item codes, minimum amount) open a
 *    draft receipt in the ministry's main store, waiting for the delivery.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const qtyOk = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const READERS = ["STORES_OFFICER", "MINISTRY_APPROVER", "ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN", "PROCUREMENT_OFFICER", "FIN_CONTROLLER", "SPENDING_UNIT"];
export const KINDS = ["RECEIPT", "REQUEST", "ISSUE", "TRANSFER", "ADJUSTMENT"] as const;
type Kind = typeof KINDS[number];
export const DUTIES = ["STORES_REVIEWER", "STORES_APPROVER", "HEAD_ADMIN", "PROCUREMENT_HEAD", "CHIEF_STORES", "FINANCE_CONTROLLER"] as const;
const PREFIX: Record<Kind, string> = { RECEIPT: "GRN", REQUEST: "SRQ", ISSUE: "SIV", TRANSFER: "STR", ADJUSTMENT: "SAJ" };
export type Step = { step: "REVIEW" | "APPROVE" | "FINALIZE"; duty: typeof DUTIES[number] };
export const DEFAULT_WORKFLOW: Record<Kind, Step[]> = {
  RECEIPT: [{ step: "REVIEW", duty: "STORES_REVIEWER" }, { step: "APPROVE", duty: "STORES_APPROVER" }, { step: "FINALIZE", duty: "HEAD_ADMIN" }],
  REQUEST: [{ step: "REVIEW", duty: "STORES_REVIEWER" }, { step: "APPROVE", duty: "STORES_APPROVER" }, { step: "FINALIZE", duty: "HEAD_ADMIN" }],
  ISSUE: [{ step: "REVIEW", duty: "STORES_REVIEWER" }, { step: "APPROVE", duty: "STORES_APPROVER" }, { step: "FINALIZE", duty: "PROCUREMENT_HEAD" }],
  TRANSFER: [{ step: "REVIEW", duty: "STORES_REVIEWER" }, { step: "APPROVE", duty: "STORES_APPROVER" }, { step: "FINALIZE", duty: "PROCUREMENT_HEAD" }],
  ADJUSTMENT: [{ step: "REVIEW", duty: "CHIEF_STORES" }, { step: "APPROVE", duty: "PROCUREMENT_HEAD" }, { step: "FINALIZE", duty: "FINANCE_CONTROLLER" }],
};
const STATUS_AFTER: Record<string, string> = { REVIEW: "REVIEWED", APPROVE: "APPROVED", FINALIZE: "FINALIZED" };

export async function workflow(c: Db = db()): Promise<Record<Kind, Step[]>> {
  return { ...DEFAULT_WORKFLOW, ...((await getRule("STORES_WORKFLOW", [], undefined, c)) ?? {}) };
}

/** The ministry a user works for (spending units and controllers belong to one). */
async function ministryOf(c: Db, u: AuthUser): Promise<string | null> {
  if (["STORES_OFFICER", "MINISTRY_APPROVER", "PROCUREMENT_OFFICER"].includes(u.role)) return u.orgId;
  if (["SPENDING_UNIT", "FIN_CONTROLLER"].includes(u.role)) return (await c.query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.parent_id ?? null;
  return null; // central readers see every ministry
}
async function dutiesOf(c: Db, u: AuthUser, ministry: string) {
  return (await c.query("SELECT duty FROM store_duties WHERE ministry_id = $1 AND user_id = $2", [ministry, u.id])).rows.map((r: any) => r.duty as string);
}

/* ---------------- stores, items, balances ---------------- */

export async function ensureMainStore(c: Db, ministry: string) {
  const s = (await c.query("SELECT id FROM stores WHERE ministry_id = $1 AND code = 'MAIN'", [ministry])).rows[0];
  if (s) return s.id as number;
  return (await c.query(`INSERT INTO stores (ministry_id, code, name_en, name_ar, name_fr, governorate) SELECT $1, 'MAIN', 'Main store', 'المستودع الرئيسي', 'Magasin principal', governorate FROM orgs WHERE id = $1 RETURNING id`, [ministry])).rows[0].id;
}

async function balance(c: Db, itemId: number, storeId?: number) {
  const r = (await c.query(`SELECT COALESCE(SUM(qty),0)::float8 AS qty, COALESCE(SUM(value),0)::float8 AS value FROM stock_moves WHERE item_id = $1 ${storeId ? "AND store_id = $2" : ""}`, storeId ? [itemId, storeId] : [itemId])).rows[0];
  return { qty: money(r.qty), value: money(r.value), avg: r.qty > 0 ? r.value / r.qty : 0 };
}

async function move(c: Db, by: AuthUser | { id: number; username: string }, it: any, storeId: number, kind: string, qty: number, value: number,
  extra: { ref: string; docId?: number | null; commitmentId?: number | null; purchaseOrderId?: number | null; issuedTo?: string | null; note?: string | null }) {
  const before = await balance(c, it.id);
  await c.query("INSERT INTO stock_moves (ref, item_id, store_id, kind, qty, value, commitment_id, purchase_order_id, issued_to, note, created_by, doc_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
    [extra.ref, it.id, storeId, kind, money(qty), money(value), extra.commitmentId ?? null, extra.purchaseOrderId ?? null, extra.issuedTo ?? null, extra.note ?? null, by.id, extra.docId ?? null]);
  const b = await balance(c, it.id);
  if (qty < 0 && b.qty <= Number(it.reorder_level) && before.qty > Number(it.reorder_level))
    await notify(c, { role: "STORES_OFFICER", orgId: it.ministry_id, key: "stock.reorder", params: { item: it.name, qty: b.qty } });
  return b;
}

export async function listStores(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = await ministryOf(db(), u);
  return (await db().query(`SELECT s.*, (SELECT COALESCE(SUM(value),0)::float8 FROM stock_moves x WHERE x.store_id = s.id) AS value FROM stores s ${m ? "WHERE s.ministry_id = $1" : ""} ORDER BY s.ministry_id, s.code`, m ? [m] : [])).rows;
}
export async function saveStore(u: AuthUser, b: { code?: string; nameEn?: string; nameAr?: string; nameFr?: string; location?: string; governorate?: string; ministryId?: string }) {
  if (!["STORES_OFFICER", "ADMIN"].includes(u.role)) throw forbidden();
  const ministry = u.role === "ADMIN" ? b?.ministryId : u.orgId;
  const code = String(b?.code ?? "").trim().toUpperCase();
  if (!ministry || !/^[A-Z0-9-]{2,20}$/.test(code)) throw badRequest("stock.invalid_code");
  if (!b?.nameEn?.trim() || !b?.nameAr?.trim()) throw badRequest("stock.fields_required");
  return tx(async c => {
    const r = (await c.query(`INSERT INTO stores (ministry_id, code, name_en, name_ar, name_fr, location, governorate) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (ministry_id, code) DO UPDATE SET name_en=$3, name_ar=$4, name_fr=$5, location=$6, governorate=$7 RETURNING *`,
      [ministry, code, b.nameEn!.trim(), b.nameAr!.trim(), b.nameFr?.trim() || b.nameEn!.trim(), b.location?.trim() || null, b.governorate?.trim() || null])).rows[0];
    await audit(c, { actor: u.username, action: "stock.store_saved", entity: "store", entityId: r.id, data: { ministry, code } });
    return r;
  });
}

export async function listItems(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = await ministryOf(db(), u);
  const rows = (await db().query(
    `SELECT i.id, i.ministry_id, i.code, i.item_code, i.category, i.name, i.unit, i.reorder_level::float8 AS reorder_level,
            COALESCE(SUM(s.qty),0)::float8 AS qty, COALESCE(SUM(s.value),0)::float8 AS value, max(s.created_at) AS last_move,
            COALESCE((SELECT json_agg(json_build_object('store', x.code, 'storeId', x.store_id, 'qty', x.q)) FROM (SELECT st.code, m2.store_id, SUM(m2.qty)::float8 AS q FROM stock_moves m2 JOIN stores st ON st.id = m2.store_id WHERE m2.item_id = i.id GROUP BY st.code, m2.store_id HAVING SUM(m2.qty) <> 0) x), '[]') AS by_store
       FROM stock_items i LEFT JOIN stock_moves s ON s.item_id = i.id ${m ? "WHERE i.ministry_id = $1" : ""}
      GROUP BY i.id ORDER BY i.ministry_id, i.code`, m ? [m] : [])).rows;
  return rows.map((r: any) => ({ ...r, by_store: typeof r.by_store === "string" ? JSON.parse(r.by_store) : r.by_store, avg: r.qty > 0 ? money(r.value / r.qty) : 0, low: r.qty <= r.reorder_level }));
}

export async function createItem(u: AuthUser, input: { code: string; name: string; unit: string; reorderLevel?: number; itemCode?: string; category?: string }) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,20}$/.test(code)) throw badRequest("stock.invalid_code");
  if (!input.name?.trim() || input.name.trim().length < 3 || !input.unit?.trim()) throw badRequest("stock.fields_required");
  const reorder = Number(input.reorderLevel ?? 0);
  if (!(reorder >= 0)) throw badRequest("stock.invalid_qty");
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM stock_items WHERE ministry_id = $1 AND code = $2", [u.orgId, code])).rows[0]) throw conflict("stock.duplicate_code");
    if (input.itemCode && !(await c.query("SELECT 1 FROM item_master WHERE code = $1", [input.itemCode])).rows[0]) throw badRequest("stock.unknown_item_code");
    await ensureMainStore(c, u.orgId);
    const r = (await c.query("INSERT INTO stock_items (ministry_id, code, name, unit, reorder_level, created_by, item_code, category) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [u.orgId, code, input.name.trim(), input.unit.trim(), reorder, u.id, input.itemCode || null, input.category?.trim() || null])).rows[0];
    await audit(c, { actor: u.username, action: "stock.item_add", entity: "stock_item", entityId: r.id, data: { code, name: input.name.trim() } });
    return { id: r.id, code };
  });
}

export async function itemMoves(u: AuthUser, itemId: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const it = (await db().query("SELECT * FROM stock_items WHERE id = $1", [itemId])).rows[0];
  const m = await ministryOf(db(), u);
  if (!it || (m && it.ministry_id !== m)) throw notFound("stock.item_not_found");
  const rows = (await db().query(
    `SELECT s.ref, s.kind, s.qty::float8 AS qty, s.value::float8 AS value, s.note, s.created_at, s.issued_to, k.ref AS commitment_ref, p.ref AS po_ref, u.username AS by,
            st.code AS store, o.name_en AS to_en, o.name_ar AS to_ar, o.name_fr AS to_fr
       FROM stock_moves s JOIN users u ON u.id = s.created_by JOIN stores st ON st.id = s.store_id LEFT JOIN commitments k ON k.id = s.commitment_id
       LEFT JOIN purchase_orders p ON p.id = s.purchase_order_id LEFT JOIN orgs o ON o.id = s.issued_to
      WHERE s.item_id = $1 ORDER BY s.id`, [itemId])).rows;
  let q = 0, v = 0;
  return { item: it, moves: rows.map((r: any) => ({ ...r, balanceQty: (q = money(q + r.qty)), balanceValue: (v = money(v + r.value)) })) };
}

/** Units of the user's ministry (to issue to). */
export async function issueUnits(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = await ministryOf(db(), u);
  return (await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE parent_id = $1 AND kind = 'SPENDING_UNIT' ORDER BY id", [m ?? u.orgId])).rows;
}

/* ---------------- duties ---------------- */

export async function listDuties(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = await ministryOf(db(), u);
  return (await db().query(`SELECT d.ministry_id, d.duty, d.user_id, u.username, u.full_name_en, u.full_name_ar, u.role, d.assigned_by, d.assigned_at
      FROM store_duties d JOIN users u ON u.id = d.user_id ${m ? "WHERE d.ministry_id = $1" : ""} ORDER BY d.ministry_id, d.duty, u.username`, m ? [m] : [])).rows;
}
export async function setDuty(u: AuthUser, b: { ministryId?: string; duty?: string; username?: string; remove?: boolean }) {
  if (u.role !== "ADMIN") throw forbidden();
  if (!(DUTIES as readonly string[]).includes(b?.duty ?? "")) throw badRequest("stock.bad_duty");
  return tx(async c => {
    const m = (await c.query("SELECT id FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [b.ministryId])).rows[0];
    const usr = (await c.query("SELECT id, username FROM users WHERE username = $1 AND active", [b.username])).rows[0];
    if (!m || !usr) throw badRequest("stock.bad_duty");
    if (b.remove) await c.query("DELETE FROM store_duties WHERE ministry_id = $1 AND duty = $2 AND user_id = $3", [m.id, b.duty, usr.id]);
    else await c.query("INSERT INTO store_duties (ministry_id, duty, user_id, assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [m.id, b.duty, usr.id, u.username]);
    await audit(c, { actor: u.username, action: b.remove ? "stock.duty_removed" : "stock.duty_assigned", entity: "store_duty", entityId: `${m.id}:${b.duty}`, data: { user: usr.username } });
    return { ministry: m.id, duty: b.duty, user: usr.username, assigned: !b.remove };
  });
}

/* ---------------- purchase orders waiting for delivery ---------------- */

/** Purchase order lines of the ministry and what has been received (finalised) or is on a receipt in progress. */
async function poLines(c: Db, poId: number) {
  const po = (await c.query(
    `SELECT p.id, p.ref, p.supplier_id, s.name AS supplier, r.ministry_id, r.details, r.description, k.status AS commitment_status, b.economic, p.created_at
       FROM purchase_orders p JOIN requisitions r ON r.id = p.requisition_id JOIN commitments k ON k.id = p.commitment_id JOIN suppliers s ON s.id = p.supplier_id
       JOIN budget_lines b ON b.id = r.budget_line_id WHERE p.id = $1`, [poId])).rows[0];
  if (!po) return null;
  const done = (await c.query(
    `SELECT l.po_line, SUM(l.qty)::float8 AS qty, SUM(l.qty) FILTER (WHERE d.status = 'FINALIZED')::float8 AS received
       FROM store_doc_lines l JOIN store_docs d ON d.id = l.doc_id WHERE d.purchase_order_id = $1 AND d.kind = 'RECEIPT' AND d.status NOT IN ('REJECTED','CANCELLED') GROUP BY l.po_line`, [poId])).rows;
  const items = (po.details?.items ?? []).map((it: any, i: number) => {
    const d = done.find((x: any) => x.po_line === i + 1);
    return { line: i + 1, description: it.description, itemCode: it.itemCode ?? null, ordered: Number(it.quantity), unitPrice: Number(it.unitPrice),
      received: money(d?.received ?? 0), pending: money((d?.qty ?? 0) - (d?.received ?? 0)), remaining: money(Number(it.quantity) - (d?.qty ?? 0)) };
  });
  return { ...po, items };
}

export async function openPurchaseOrders(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const m = await ministryOf(c, u);
  const ids = (await c.query(
    `SELECT p.id FROM purchase_orders p JOIN requisitions r ON r.id = p.requisition_id JOIN commitments k ON k.id = p.commitment_id
      WHERE k.status = 'ACTIVE' AND jsonb_array_length(COALESCE(r.details->'items','[]'::jsonb)) > 0 ${m ? "AND r.ministry_id = $1" : ""} ORDER BY p.id`, m ? [m] : [])).rows;
  const out: any[] = [];
  for (const r of ids) { const p = await poLines(c, r.id); if (p && p.items.some((i: any) => i.remaining > 0)) out.push(p); }
  return out;
}

/* ---------------- documents ---------------- */

type LineIn = { itemId?: number; poLine?: number; qty?: number; countedQty?: number; unitCost?: number; note?: string; description?: string };

async function nextRef(c: Db, kind: Kind) {
  const n = (await c.query("SELECT nextval('store_doc_seq') AS n")).rows[0].n;
  return `${PREFIX[kind]}-${new Date().getFullYear()}-${String(n).padStart(6, "0")}`;
}

/** Checks and writes the lines of a document (replacing any earlier lines while it is a draft). */
async function writeLines(c: Db, d: any, lines: LineIn[]) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 200) throw badRequest("stock.lines_required");
  const po = d.kind === "RECEIPT" ? await poLines(c, d.purchase_order_id) : null;
  const req = d.kind === "ISSUE" && d.request_id ? await requestRemaining(c, d.request_id, d.id) : null;
  const errors: { row: number; code: string; details?: any }[] = [];
  const rows: any[] = [];
  for (const [i, l] of lines.entries()) {
    const err = (code: string, details?: any) => errors.push({ row: i + 1, code, details });
    const it = l.itemId ? (await c.query("SELECT * FROM stock_items WHERE id = $1", [Number(l.itemId)])).rows[0] : null;
    if (!it || it.ministry_id !== d.ministry_id) { err("stock.item_not_found"); continue; }
    if (d.kind === "ADJUSTMENT") {
      const counted = Number(l.countedQty);
      if (!(counted >= 0) || Math.round(counted * 100) !== counted * 100) { err("stock.invalid_qty"); continue; }
      const b = await balance(c, it.id, d.store_id);
      const diff = money(counted - b.qty);
      if (diff === 0) { err("stock.no_difference"); continue; }
      if (diff > 0 && (await balance(c, it.id)).qty === 0) { err("stock.receipt_needed"); continue; }
      rows.push({ item: it, qty: diff, counted, note: l.note });
      continue;
    }
    if (!qtyOk(l.qty)) { err("stock.invalid_qty"); continue; }
    const qty = Number(l.qty);
    if (d.kind === "RECEIPT") {
      const pl = po!.items.find((x: any) => x.line === Number(l.poLine));
      if (!pl) { err("stock.po_line_required"); continue; }
      const already = (await c.query(`SELECT COALESCE(SUM(l.qty),0)::float8 AS q FROM store_doc_lines l JOIN store_docs x ON x.id = l.doc_id
         WHERE x.purchase_order_id = $1 AND x.kind = 'RECEIPT' AND x.status NOT IN ('REJECTED','CANCELLED') AND l.po_line = $2 AND x.id <> $3`, [d.purchase_order_id, pl.line, d.id])).rows[0].q;
      if (qty > money(pl.ordered - already)) { err("stock.over_ordered", { remaining: money(pl.ordered - already) }); continue; }
      if (pl.itemCode && it.item_code && pl.itemCode !== it.item_code) { err("stock.item_mismatch"); continue; }
      rows.push({ item: it, qty, poLine: pl.line, unitCost: l.unitCost !== undefined && l.unitCost !== null && String(l.unitCost) !== "" ? Number(l.unitCost) : pl.unitPrice, note: l.note, description: pl.description });
      continue;
    }
    if (d.kind === "ISSUE" || d.kind === "TRANSFER") {
      const b = await balance(c, it.id, d.store_id);
      if (qty > b.qty) { err("stock.insufficient", { available: b.qty }); continue; }
      if (req) { const left = req.get(it.id) ?? 0; if (qty > left) { err("stock.over_requested", { remaining: left }); continue; } }
    }
    rows.push({ item: it, qty, note: l.note });
  }
  // one line in error is reported as itself; several as the list of lines and their errors
  if (errors.length === 1 && lines.length === 1) throw badRequest(errors[0].code, errors[0].details);
  if (errors.length) throw badRequest("stock.invalid_lines", { errors });
  await c.query("DELETE FROM store_doc_lines WHERE doc_id = $1", [d.id]);
  for (const [i, r] of rows.entries())
    await c.query("INSERT INTO store_doc_lines (doc_id, line_no, item_id, po_line, description, qty, counted_qty, unit_cost, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [d.id, i + 1, r.item.id, r.poLine ?? null, r.description ?? null, r.qty, r.counted ?? null, r.unitCost ?? null, r.note?.trim() || null]);
}

/** What is left to issue of a finalised request, by item (excluding one document). */
async function requestRemaining(c: Db, requestId: number, exceptDoc = 0) {
  const req = (await c.query("SELECT * FROM store_docs WHERE id = $1", [requestId])).rows[0];
  if (!req || req.kind !== "REQUEST" || req.status !== "FINALIZED") throw badRequest("stock.request_not_final");
  const asked = (await c.query("SELECT item_id, SUM(qty)::float8 AS q FROM store_doc_lines WHERE doc_id = $1 GROUP BY item_id", [requestId])).rows;
  const given = (await c.query(`SELECT l.item_id, SUM(l.qty)::float8 AS q FROM store_doc_lines l JOIN store_docs d ON d.id = l.doc_id
     WHERE d.request_id = $1 AND d.kind = 'ISSUE' AND d.status NOT IN ('REJECTED','CANCELLED') AND d.id <> $2 GROUP BY l.item_id`, [requestId, exceptDoc])).rows;
  return new Map<number, number>(asked.map((a: any) => [a.item_id, money(a.q - (given.find((g: any) => g.item_id === a.item_id)?.q ?? 0))]));
}

/** Creates a store document as a draft (or submits it at once with submit: true). */
export async function createDoc(u: AuthUser, b: { kind?: string; storeId?: number; toStoreId?: number; unitId?: string; purchaseOrderId?: number; deliveryNote?: string; requestId?: number; note?: string; lines?: LineIn[]; submit?: boolean }) {
  const kind = String(b?.kind ?? "") as Kind;
  if (!KINDS.includes(kind)) throw badRequest("stock.bad_kind");
  return tx(async c => {
    const ministry = await ministryOf(c, u);
    const officer = u.role === "STORES_OFFICER";
    const unitUser = u.role === "SPENDING_UNIT";
    if (!(officer || (unitUser && kind === "REQUEST")) || !ministry) throw forbidden();
    const store = Number(b?.storeId) || await ensureMainStore(c, ministry);
    const s = (await c.query("SELECT * FROM stores WHERE id = $1 AND active", [store])).rows[0];
    if (!s || s.ministry_id !== ministry) throw badRequest("stock.unknown_store");
    let unit: string | null = null, po: number | null = null, toStore: number | null = null, request: number | null = null;
    if (kind === "REQUEST" || kind === "ISSUE") {
      unit = unitUser ? u.orgId : b?.unitId ?? null;
      if (b?.requestId) {
        const r = (await c.query("SELECT * FROM store_docs WHERE id = $1", [Number(b.requestId)])).rows[0];
        if (!r || r.ministry_id !== ministry || r.kind !== "REQUEST" || kind !== "ISSUE") throw badRequest("stock.request_not_final");
        request = r.id; unit = r.unit_id;
      }
      const o = unit ? (await c.query("SELECT parent_id FROM orgs WHERE id = $1", [unit])).rows[0] : null;
      if (!o || o.parent_id !== ministry) throw badRequest("stock.unit_not_in_ministry");
    }
    if (kind === "RECEIPT") {
      const p = b?.purchaseOrderId ? await poLines(c, Number(b.purchaseOrderId)) : null;
      // every receipt is against an approved purchase order of the ministry (FP 10.1.2)
      if (!p || p.ministry_id !== ministry || p.commitment_status !== "ACTIVE") throw badRequest("stock.po_required");
      po = p.id;
    }
    if (kind === "TRANSFER") {
      const t = (await c.query("SELECT * FROM stores WHERE id = $1 AND active", [Number(b?.toStoreId)])).rows[0];
      if (!t || t.id === s.id) throw badRequest("stock.bad_destination");
      toStore = t.id;
    }
    const ref = await nextRef(c, kind);
    const d = (await c.query(
      `INSERT INTO store_docs (ref, kind, ministry_id, store_id, to_store_id, unit_id, purchase_order_id, delivery_note, request_id, status, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'DRAFT',$10,$11) RETURNING *`,
      [ref, kind, ministry, s.id, toStore, unit, po, b?.deliveryNote?.trim() || null, request, b?.note?.trim() || null, u.id])).rows[0];
    await writeLines(c, d, b?.lines ?? []);
    await audit(c, { actor: u.username, action: "stock.doc_created", entity: "store_doc", entityId: ref, data: { kind, store: s.code } });
    if (b?.submit) await submitIn(c, u, d);
    return { id: d.id, ref, status: b?.submit ? (await c.query("SELECT status FROM store_docs WHERE id = $1", [d.id])).rows[0].status : "DRAFT" };
  });
}

/** A draft (or a document returned for correction) is changed by its author. */
export async function updateDoc(u: AuthUser, id: number, b: { deliveryNote?: string; note?: string; lines?: LineIn[] }) {
  return tx(async c => {
    const d = (await c.query("SELECT * FROM store_docs WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!d) throw notFound();
    if (d.status !== "DRAFT") throw conflict("stock.not_draft");
    if (!(await canAuthor(c, u, d))) throw forbidden();
    await c.query("UPDATE store_docs SET delivery_note = COALESCE($2, delivery_note), note = COALESCE($3, note) WHERE id = $1", [id, b?.deliveryNote?.trim() || null, b?.note?.trim() || null]);
    if (b?.lines) await writeLines(c, d, b.lines);
    await audit(c, { actor: u.username, action: "stock.doc_updated", entity: "store_doc", entityId: d.ref });
    return { id, ref: d.ref, status: d.status };
  });
}

async function canAuthor(c: Db, u: AuthUser, d: any) {
  if (u.role === "STORES_OFFICER") return u.orgId === d.ministry_id;
  if (u.role === "SPENDING_UNIT") return d.kind === "REQUEST" && d.unit_id === u.orgId;
  return false;
}

async function submitIn(c: Db, u: AuthUser, d: any) {
  // a receipt is submitted once the delivery note is final (FP 10.1.3)
  if (d.kind === "RECEIPT" && !(await c.query("SELECT delivery_note FROM store_docs WHERE id = $1", [d.id])).rows[0].delivery_note) throw badRequest("stock.delivery_note_required");
  if (!(await c.query("SELECT 1 FROM store_doc_lines WHERE doc_id = $1", [d.id])).rows[0]) throw badRequest("stock.lines_required");
  // quantities are checked again at submission (stock may have moved since the draft)
  const lines = (await c.query("SELECT item_id AS \"itemId\", po_line AS \"poLine\", qty::float8 AS qty, counted_qty::float8 AS \"countedQty\", unit_cost::float8 AS \"unitCost\", note FROM store_doc_lines WHERE doc_id = $1 ORDER BY line_no", [d.id])).rows;
  await writeLines(c, d, lines);
  const sig = await signDecision(c, u.id, { type: "store_doc", ref: d.ref, step: "SUBMIT" });
  await c.query("INSERT INTO store_doc_steps (doc_id, step, decision, user_id, signature, signed_payload) VALUES ($1,'SUBMIT','SUBMIT',$2,$3,$4)", [d.id, u.id, sig.signature, sig.payload]);
  await c.query("UPDATE store_docs SET status = 'SUBMITTED', next_step = 0, submitted_by = $2, submitted_at = now() WHERE id = $1", [d.id, u.id]);
  await audit(c, { actor: u.username, action: "stock.doc_submitted", entity: "store_doc", entityId: d.ref, data: { kind: d.kind } });
  const steps = (await workflow(c))[d.kind as Kind];
  if (!steps.length) return finalize(c, u, d);
  await notifyDuty(c, d, steps[0]);
}

async function notifyDuty(c: Db, d: any, step: Step) {
  for (const r of (await c.query("SELECT user_id FROM store_duties WHERE ministry_id = $1 AND duty = $2", [d.ministry_id, step.duty])).rows)
    await notify(c, { userId: r.user_id, key: "stock.doc_awaiting", params: { ref: d.ref, kind: d.kind, step: step.step } });
}

export async function submitDoc(u: AuthUser, id: number) {
  return tx(async c => {
    const d = (await c.query("SELECT * FROM store_docs WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!d) throw notFound();
    if (d.status !== "DRAFT") throw conflict("stock.not_draft");
    if (!(await canAuthor(c, u, d))) throw forbidden();
    await submitIn(c, u, d);
    return { id, ref: d.ref, status: (await c.query("SELECT status FROM store_docs WHERE id = $1", [id])).rows[0].status };
  });
}

/** The next step of the workflow: done (review / approve / finalise), returned for correction, or rejected. */
export async function actDoc(u: AuthUser, id: number, b: { decision?: string; note?: string }) {
  const decision = String(b?.decision ?? "");
  if (!["done", "return", "reject"].includes(decision)) throw badRequest("stock.bad_decision");
  const note = String(b?.note ?? "").trim();
  if (decision !== "done" && note.length < 10) throw badRequest("stock.reason_required");
  return tx(async c => {
    const d = (await c.query("SELECT * FROM store_docs WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!d) throw notFound();
    if (!["SUBMITTED", "REVIEWED", "APPROVED"].includes(d.status)) throw conflict("stock.not_in_workflow");
    const steps = (await workflow(c))[d.kind as Kind];
    const step = steps[d.next_step];
    if (!step) throw conflict("stock.not_in_workflow");
    if (!(await dutiesOf(c, u, d.ministry_id)).includes(step.duty)) throw forbidden("stock.not_your_step");
    // segregation of duties: one person, one step on a document
    if ((await c.query("SELECT 1 FROM store_doc_steps WHERE doc_id = $1 AND user_id = $2 AND decision IN ('SUBMIT','DONE') AND at >= COALESCE((SELECT max(at) FROM store_doc_steps WHERE doc_id = $1 AND decision = 'SUBMIT'), 'epoch')", [id, u.id])).rows[0])
      throw forbidden("stock.same_person");
    const sig = await signDecision(c, u.id, { type: "store_doc", ref: d.ref, step: step.step, decision, note: note || null });
    await c.query("INSERT INTO store_doc_steps (doc_id, step, decision, user_id, duty, note, signature, signed_payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [id, step.step, decision === "done" ? "DONE" : decision.toUpperCase(), u.id, step.duty, note || null, sig.signature, sig.payload]);
    if (decision === "reject" || decision === "return") {
      await c.query("UPDATE store_docs SET status = $2, next_step = 0 WHERE id = $1", [id, decision === "reject" ? "REJECTED" : "DRAFT"]);
      await notify(c, { userId: d.submitted_by ?? d.created_by, key: decision === "reject" ? "stock.doc_rejected" : "stock.doc_returned", params: { ref: d.ref, reason: note } });
      await audit(c, { actor: u.username, action: `stock.doc_${decision === "reject" ? "rejected" : "returned"}`, entity: "store_doc", entityId: d.ref, data: { step: step.step, reason: note } });
      return { id, ref: d.ref, status: decision === "reject" ? "REJECTED" : "DRAFT" };
    }
    await audit(c, { actor: u.username, action: "stock.doc_step", entity: "store_doc", entityId: d.ref, data: { step: step.step, duty: step.duty, signature: sig.fingerprint } });
    if (d.next_step + 1 >= steps.length) { await finalize(c, u, d); return { id, ref: d.ref, status: "FINALIZED" }; }
    await c.query("UPDATE store_docs SET status = $2, next_step = next_step + 1 WHERE id = $1", [id, STATUS_AFTER[step.step] ?? "REVIEWED"]);
    await notifyDuty(c, d, steps[d.next_step + 1]);
    return { id, ref: d.ref, status: STATUS_AFTER[step.step] ?? "REVIEWED" };
  });
}

/** The last step: stock moves (none for a request). */
async function finalize(c: Db, u: AuthUser, d: any) {
  const lines = (await c.query("SELECT l.*, l.qty::float8 AS q, l.counted_qty::float8 AS counted, l.unit_cost::float8 AS cost FROM store_doc_lines l WHERE l.doc_id = $1 ORDER BY l.line_no", [d.id])).rows;
  const items = new Map<number, any>();
  for (const l of lines) items.set(l.item_id, (await c.query("SELECT * FROM stock_items WHERE id = $1 FOR UPDATE", [l.item_id])).rows[0]);
  if (d.kind === "ISSUE" || d.kind === "TRANSFER") {
    const need = new Map<number, number>();
    for (const l of lines) need.set(l.item_id, (need.get(l.item_id) ?? 0) + l.q);
    for (const [item, q] of need) { const b = await balance(c, item, d.store_id); if (q > b.qty) throw conflict("stock.insufficient", { available: b.qty, item: items.get(item).code }); }
    if (d.request_id) { const left = await requestRemaining(c, d.request_id, d.id); for (const [item, q] of need) if (q > (left.get(item) ?? 0)) throw conflict("stock.over_requested", { remaining: left.get(item) ?? 0 }); }
  }
  const commitment = d.purchase_order_id ? (await c.query("SELECT commitment_id FROM purchase_orders WHERE id = $1", [d.purchase_order_id])).rows[0].commitment_id : null;
  for (const l of lines) {
    const it = items.get(l.item_id);
    // one move per line (two for a transfer): the move refs carry the line number of the document
    const base = { ref: lines.length > 1 ? `${d.ref}/${l.line_no}` : d.ref, docId: d.id, note: l.note };
    if (d.kind === "RECEIPT") await move(c, u, it, d.store_id, "RECEIPT", l.q, money(l.q * l.cost), { ...base, commitmentId: commitment, purchaseOrderId: d.purchase_order_id });
    if (d.kind === "ISSUE") {
      const all = await balance(c, it.id);
      const value = l.q === all.qty ? all.value : money(all.avg * l.q); // the last unit takes what is left, so no residue remains
      await move(c, u, it, d.store_id, "ISSUE", -l.q, -value, { ...base, issuedTo: d.unit_id });
    }
    if (d.kind === "ADJUSTMENT") {
      const all = await balance(c, it.id), here = await balance(c, it.id, d.store_id);
      const diff = money(l.counted - here.qty);
      if (diff === 0) continue;
      const value = l.counted === 0 && here.qty === all.qty ? -all.value : money(all.avg * diff);
      await move(c, u, it, d.store_id, "ADJUST", diff, value, { ...base, note: l.note ?? d.note });
      await c.query("UPDATE store_doc_lines SET qty = $2 WHERE id = $1", [l.id, diff]);
    }
    if (d.kind === "TRANSFER") {
      const all = await balance(c, it.id);
      const value = l.q === all.qty ? all.value : money(all.avg * l.q);
      await move(c, u, it, d.store_id, "TRANSFER_OUT", -l.q, -value, base);
      // the receiving store may be another ministry's: the item is matched by code there (created if new)
      const dest = (await c.query("SELECT * FROM stores WHERE id = $1", [d.to_store_id])).rows[0];
      let target = it;
      if (dest.ministry_id !== it.ministry_id) {
        target = (await c.query("SELECT * FROM stock_items WHERE ministry_id = $1 AND code = $2", [dest.ministry_id, it.code])).rows[0]
          ?? (await c.query("INSERT INTO stock_items (ministry_id, code, name, unit, reorder_level, created_by, item_code, category) VALUES ($1,$2,$3,$4,0,$5,$6,$7) RETURNING *",
            [dest.ministry_id, it.code, it.name, it.unit, u.id, it.item_code, it.category])).rows[0];
      }
      await move(c, u, target, dest.id, "TRANSFER_IN", l.q, value, { ...base, ref: `${base.ref}-IN` });
    }
  }
  await c.query("UPDATE store_docs SET status = 'FINALIZED', finalized_at = now() WHERE id = $1", [d.id]);
  await audit(c, { actor: u.username, action: "stock.doc_finalized", entity: "store_doc", entityId: d.ref, data: { kind: d.kind, lines: lines.length } });
  await notify(c, { userId: d.submitted_by ?? d.created_by, key: "stock.doc_finalized", params: { ref: d.ref } });
  if (d.kind === "REQUEST") await notify(c, { role: "STORES_OFFICER", orgId: d.ministry_id, key: "stock.request_ready", params: { ref: d.ref } });
}

export async function cancelDoc(u: AuthUser, id: number) {
  return tx(async c => {
    const d = (await c.query("SELECT * FROM store_docs WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!d) throw notFound();
    if (d.status !== "DRAFT") throw conflict("stock.not_draft");
    if (!(await canAuthor(c, u, d))) throw forbidden();
    await c.query("UPDATE store_docs SET status = 'CANCELLED' WHERE id = $1", [id]);
    await c.query("INSERT INTO store_doc_steps (doc_id, step, decision, user_id) VALUES ($1,'CANCEL','CANCEL',$2)", [id, u.id]);
    await audit(c, { actor: u.username, action: "stock.doc_cancelled", entity: "store_doc", entityId: d.ref });
    return { id, ref: d.ref, status: "CANCELLED" };
  });
}

const DOC_SQL = `
  SELECT d.*, s.code AS store_code, s.name_en AS store_en, s.name_ar AS store_ar, s.name_fr AS store_fr, t.code AS to_store_code, t.ministry_id AS to_ministry,
         p.ref AS po_ref, rq.ref AS request_ref, o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr, cu.username AS created_by_name,
         (SELECT COUNT(*)::int FROM store_doc_lines l WHERE l.doc_id = d.id) AS lines,
         (SELECT COALESCE(SUM(l.qty * COALESCE(l.unit_cost, 0)), 0)::float8 FROM store_doc_lines l WHERE l.doc_id = d.id) AS value
    FROM store_docs d LEFT JOIN stores s ON s.id = d.store_id LEFT JOIN stores t ON t.id = d.to_store_id LEFT JOIN purchase_orders p ON p.id = d.purchase_order_id
    LEFT JOIN store_docs rq ON rq.id = d.request_id LEFT JOIN orgs o ON o.id = d.unit_id JOIN users cu ON cu.id = d.created_by`;

async function enrich(c: Db, u: AuthUser, docs: any[]) {
  const wf = await workflow(c);
  const mine = new Map<string, string[]>();
  for (const d of docs) {
    if (!mine.has(d.ministry_id)) mine.set(d.ministry_id, await dutiesOf(c, u, d.ministry_id));
    const step = ["SUBMITTED", "REVIEWED", "APPROVED"].includes(d.status) ? wf[d.kind as Kind][d.next_step] : null;
    d.awaiting = step ?? null;
    d.canAct = !!step && mine.get(d.ministry_id)!.includes(step.duty);
    d.canEdit = d.status === "DRAFT" && (await canAuthor(c, u, d));
  }
  return docs;
}

export async function listDocs(u: AuthUser, q: { kind?: string; status?: string; mine?: string }) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const m = await ministryOf(c, u);
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  const rows = (await c.query(`${DOC_SQL} WHERE ($1::text IS NULL OR d.ministry_id = $1 OR t.ministry_id = $1) AND ($2::text IS NULL OR d.unit_id = $2)
      AND ($3::text IS NULL OR d.kind = $3) AND ($4::text IS NULL OR d.status = $4) ORDER BY d.id DESC LIMIT 500`,
    [m, unit, q.kind || null, q.status || null])).rows;
  const out = await enrich(c, u, rows);
  return q.mine === "1" ? out.filter(d => d.canAct || d.canEdit) : out;
}

export async function getDoc(u: AuthUser, id: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const d = (await c.query(`${DOC_SQL} WHERE d.id = $1`, [id])).rows[0];
  const m = await ministryOf(c, u);
  if (!d || (m && d.ministry_id !== m && d.to_ministry !== m) || (u.role === "SPENDING_UNIT" && d.unit_id !== u.orgId)) throw notFound();
  const lines = (await c.query(`SELECT l.line_no, l.item_id, i.code, i.name, i.unit, l.po_line, l.description, l.qty::float8 AS qty, l.counted_qty::float8 AS counted_qty, l.unit_cost::float8 AS unit_cost, l.note
      FROM store_doc_lines l JOIN stock_items i ON i.id = l.item_id WHERE l.doc_id = $1 ORDER BY l.line_no`, [id])).rows;
  const steps = (await c.query(`SELECT s.step, s.decision, s.duty, s.note, s.at, u.username, u.full_name_en, u.full_name_ar, s.signature IS NOT NULL AS signed
      FROM store_doc_steps s JOIN users u ON u.id = s.user_id WHERE s.doc_id = $1 ORDER BY s.id`, [id])).rows;
  const wf = (await workflow(c))[d.kind as Kind];
  const remaining = d.kind === "REQUEST" && d.status === "FINALIZED" ? Object.fromEntries(await requestRemaining(c, d.id)) : null;
  return { ...(await enrich(c, u, [d]))[0], lines, steps, workflow: wf, remaining, po: d.purchase_order_id ? await poLines(c, d.purchase_order_id) : null };
}

/* ---------------- automatic entry from purchasing (FP 10.1.1) ---------------- */

export type AutoRule = { enabled: boolean; economic?: string[]; itemCodes?: string[]; minAmount?: number };
/** Called when a purchase order is issued: opens a draft receipt for the lines that meet the Ministry's criteria. */
export async function autoReceipt(c: Db, poId: number, by: { id: number; username: string }) {
  const r: AutoRule = (await getRule("STORES_AUTO_RECEIPT", [], undefined, c)) ?? { enabled: false };
  if (!r.enabled) return null;
  const po = await poLines(c, poId);
  if (!po) return null;
  const ecoOk = !r.economic?.length || r.economic.includes(po.economic);
  const lines: any[] = [];
  for (const it of po.items) {
    if (!ecoOk || (r.minAmount && it.ordered * it.unitPrice < r.minAmount)) continue;
    if (r.itemCodes?.length && !(it.itemCode && r.itemCodes.some(p => it.itemCode.startsWith(p)))) continue;
    const item = it.itemCode ? (await c.query("SELECT * FROM stock_items WHERE ministry_id = $1 AND item_code = $2", [po.ministry_id, it.itemCode])).rows[0] : null;
    if (item) lines.push({ item, line: it.line, qty: it.ordered, cost: it.unitPrice, description: it.description });
  }
  if (!lines.length) return null;
  const store = await ensureMainStore(c, po.ministry_id);
  const ref = await nextRef(c, "RECEIPT");
  const d = (await c.query(`INSERT INTO store_docs (ref, kind, ministry_id, store_id, purchase_order_id, status, auto, note, created_by) VALUES ($1,'RECEIPT',$2,$3,$4,'DRAFT',TRUE,$5,$6) RETURNING id`,
    [ref, po.ministry_id, store, poId, `Opened automatically from purchase order ${po.ref}`, by.id])).rows[0];
  for (const [i, l] of lines.entries())
    await c.query("INSERT INTO store_doc_lines (doc_id, line_no, item_id, po_line, description, qty, unit_cost) VALUES ($1,$2,$3,$4,$5,$6,$7)", [d.id, i + 1, l.item.id, l.line, l.description, l.qty, l.cost]);
  await audit(c, { actor: by.username, action: "stock.auto_receipt", entity: "store_doc", entityId: ref, data: { po: po.ref, lines: lines.length } });
  await notify(c, { role: "STORES_OFFICER", orgId: po.ministry_id, key: "stock.receipt_expected", params: { ref, po: po.ref } });
  return { id: d.id, ref };
}

/* ---------------- the one-step calls of the first version ---------------- */
// Kept for compatibility: each now creates the store document and submits it into its workflow.

export async function receive(u: AuthUser, input: { itemId: number; qty: number; unitCost: number; purchaseOrderId?: number; poLine?: number; deliveryNote?: string; note?: string; storeId?: number }) {
  return createDoc(u, { kind: "RECEIPT", storeId: input.storeId, purchaseOrderId: input.purchaseOrderId, deliveryNote: input.deliveryNote ?? input.note, submit: true,
    lines: [{ itemId: input.itemId, poLine: input.poLine, qty: input.qty, unitCost: input.unitCost, note: input.note }] });
}
export async function issue(u: AuthUser, input: { itemId: number; qty: number; issuedTo: string; note?: string; storeId?: number }) {
  return createDoc(u, { kind: "ISSUE", storeId: input.storeId, unitId: input.issuedTo, note: input.note, submit: true, lines: [{ itemId: input.itemId, qty: input.qty, note: input.note }] });
}
export async function adjust(u: AuthUser, input: { itemId: number; countedQty: number; note: string; storeId?: number }) {
  const note = (input.note ?? "").trim();
  if (note.length < 10) throw badRequest("stock.reason_required");
  return createDoc(u, { kind: "ADJUSTMENT", storeId: input.storeId, note, submit: true, lines: [{ itemId: input.itemId, countedQty: input.countedQty, note }] });
}
