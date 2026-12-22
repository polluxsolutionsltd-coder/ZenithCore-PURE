/**
 * FP 4.1.1 – the Item Master: commonly procured items coded on the United Nations Standard Products
 * and Services Code (UNSPSC), with indicative prices.
 *
 *  - The Budget Directorate (or the Ministry's procurement officers) keep the items: an 8-digit
 *    UNSPSC commodity code (segment, family, class and commodity are read from it), names in three
 *    languages, a unit, the usual economic code and an indicative price; every price change is kept.
 *  - Ministries cost their budget requests from it (budgetprep.saveLines: a line's `costing`).
 *  - Purchase requisitions name the item they buy; the variance report compares the prices paid
 *    with the indicative prices.
 */
import { db, tx } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const KEEPERS = ["BUDGET_DIRECTOR", "PROCUREMENT_OFFICER", "ADMIN"];
const READERS = [...KEEPERS, "MINISTRY_APPROVER", "SPENDING_UNIT", "TREASURY_HQ", "FIN_CONTROLLER", "AUDITOR", "TOP_MANAGEMENT"];

/** The four UNSPSC levels a commodity code sits under. */
export function unspscLevels(code: string) {
  return { segment: code.slice(0, 2) + "000000", family: code.slice(0, 4) + "0000", class: code.slice(0, 6) + "00", commodity: code };
}

export async function listItems(u: AuthUser, q: { search?: string; segment?: string; all?: boolean } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  const vals: any[] = [];
  const where = [q.all && KEEPERS.includes(u.role) ? "TRUE" : "i.active"];
  if (q.search?.trim()) {
    vals.push(`%${q.search.trim().toLowerCase()}%`);
    where.push(`(i.code LIKE $${vals.length} OR lower(i.name_en) LIKE $${vals.length} OR i.name_ar LIKE $${vals.length} OR lower(i.name_fr) LIKE $${vals.length})`);
  }
  if (q.segment && /^\d{2}$/.test(q.segment)) { vals.push(q.segment + "%"); where.push(`i.code LIKE $${vals.length}`); }
  const rows = (await db().query(
    `SELECT i.code, i.name_en, i.name_ar, i.name_fr, i.unit, i.economic, i.indicative_price::float8 AS indicative_price, i.currency, i.active, i.price_set_at, u.username AS price_set_by
       FROM item_master i LEFT JOIN users u ON u.id = i.price_set_by WHERE ${where.join(" AND ")} ORDER BY i.code LIMIT 500`, vals)).rows;
  return rows.map((r: any) => ({ ...r, ...unspscLevels(r.code) }));
}

type ItemInput = { code?: string; nameEn?: string; nameAr?: string; nameFr?: string; unit?: string; economic?: string | null; indicativePrice?: number; active?: boolean; reason?: string };

export async function saveItem(u: AuthUser, x: ItemInput) {
  if (!KEEPERS.includes(u.role)) throw forbidden();
  const code = String(x.code ?? "").trim();
  if (!/^\d{8}$/.test(code) || code.endsWith("000000")) throw badRequest("item.invalid_code"); // a commodity, not a segment
  if (!x.nameEn?.trim() || !x.nameAr?.trim() || !x.nameFr?.trim()) throw badRequest("item.names_required");
  if (!x.unit?.trim()) throw badRequest("item.unit_required");
  if (x.economic && !/^\d{4}$/.test(x.economic)) throw badRequest("item.invalid_economic");
  const names = { en: x.nameEn.trim(), ar: x.nameAr.trim(), fr: x.nameFr.trim() }, unit = x.unit.trim();
  const price = Number(x.indicativePrice);
  if (!(price >= 0) || Math.round(price * 100) !== price * 100) throw badRequest("item.invalid_price");
  return tx(async c => {
    const old = (await c.query("SELECT *, indicative_price::float8 AS p FROM item_master WHERE code = $1 FOR UPDATE", [code])).rows[0];
    if (old) {
      const priceChanged = money(old.p) !== money(price);
      if (priceChanged && (x.reason ?? "").trim().length < 5) throw badRequest("item.reason_required");
      await c.query(`UPDATE item_master SET name_en = $2, name_ar = $3, name_fr = $4, unit = $5, economic = $6, indicative_price = $7, active = $8,
                       price_set_by = CASE WHEN $9 THEN $10 ELSE price_set_by END, price_set_at = CASE WHEN $9 THEN now() ELSE price_set_at END WHERE code = $1`,
        [code, names.en, names.ar, names.fr, unit, x.economic || null, money(price), x.active !== false, priceChanged, u.id]);
      if (priceChanged) await c.query("INSERT INTO item_price_history (code, price, set_by, reason) VALUES ($1,$2,$3,$4)", [code, money(price), u.id, x.reason!.trim()]);
      await audit(c, { actor: u.username, action: "item.update", entity: "item", entityId: code, data: { price: priceChanged ? { from: old.p, to: money(price) } : undefined, active: x.active !== false } });
      return { code, created: false };
    }
    await c.query(`INSERT INTO item_master (code, name_en, name_ar, name_fr, unit, economic, indicative_price, price_set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [code, names.en, names.ar, names.fr, unit, x.economic || null, money(price), u.id]);
    await c.query("INSERT INTO item_price_history (code, price, set_by, reason) VALUES ($1,$2,$3,'Item created')", [code, money(price), u.id]);
    await audit(c, { actor: u.username, action: "item.create", entity: "item", entityId: code, data: { price: money(price), unit } });
    return { code, created: true };
  });
}

export async function itemHistory(u: AuthUser, code: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  const item = (await db().query("SELECT code FROM item_master WHERE code = $1", [code])).rows[0];
  if (!item) throw notFound("item.not_found");
  return (await db().query(
    `SELECT h.price::float8 AS price, h.set_at, h.reason, u.username AS set_by FROM item_price_history h LEFT JOIN users u ON u.id = h.set_by WHERE h.code = $1 ORDER BY h.id DESC`, [code])).rows;
}

/** Costs a list of items at their indicative prices (used when a ministry prepares a request line). */
export async function costItems(u: AuthUser, items: { itemCode: string; quantity: number }[]) {
  if (!READERS.includes(u.role)) throw forbidden();
  if (!Array.isArray(items) || !items.length) throw badRequest("item.items_required");
  const out: any[] = [];
  for (const it of items) {
    const m = (await db().query("SELECT code, name_en, name_ar, name_fr, unit, indicative_price::float8 AS price FROM item_master WHERE code = $1 AND active", [String(it.itemCode)])).rows[0];
    if (!m) throw badRequest("item.unknown", { code: it.itemCode });
    if (!(Number(it.quantity) > 0)) throw badRequest("item.invalid_quantity", { code: it.itemCode });
    out.push({ ...m, quantity: Number(it.quantity), amount: money(Number(it.quantity) * m.price) });
  }
  return { items: out, total: money(out.reduce((t, r) => t + r.amount, 0)) };
}

/**
 * Prices paid against indicative prices, per item: from the purchase requisitions that named the item
 * (FUNDS_COMMITTED), optionally for one ministry and from a date.
 */
export async function priceVariance(u: AuthUser, q: { from?: string; ministryId?: string } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  const ministry = ["MINISTRY_APPROVER", "SPENDING_UNIT", "PROCUREMENT_OFFICER"].includes(u.role) ? (u.role === "SPENDING_UNIT" ? null : u.orgId) : q.ministryId ?? null;
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  const rows = (await db().query(
    `WITH bought AS (
       SELECT x->>'itemCode' AS code, (x->>'quantity')::numeric AS qty, (x->>'unitPrice')::numeric AS price, r.ministry_id, r.ref
         FROM requisitions r, jsonb_array_elements(r.details->'items') x
        WHERE r.kind = 'PURCHASE' AND r.status = 'FUNDS_COMMITTED' AND x ? 'itemCode'
          AND ($1::text IS NULL OR r.ministry_id = $1) AND ($2::text IS NULL OR r.spending_unit_id = $2) AND ($3::date IS NULL OR r.created_at >= $3::date))
     SELECT i.code, i.name_en, i.name_ar, i.name_fr, i.unit, i.indicative_price::float8 AS indicative_price,
            COUNT(b.ref)::int AS purchases, COALESCE(SUM(b.qty), 0)::float8 AS quantity,
            CASE WHEN SUM(b.qty) > 0 THEN (SUM(b.qty * b.price) / SUM(b.qty))::float8 END AS average_price,
            MIN(b.price)::float8 AS lowest, MAX(b.price)::float8 AS highest
       FROM item_master i JOIN bought b ON b.code = i.code GROUP BY i.code ORDER BY i.code`, [ministry, unit, q.from || null])).rows;
  return rows.map((r: any) => ({
    ...r, average_price: r.average_price === null ? null : money(r.average_price),
    variance: r.average_price === null ? null : money(r.average_price - r.indicative_price),
    variance_pct: r.average_price === null || !r.indicative_price ? null : Math.round((r.average_price - r.indicative_price) / r.indicative_price * 1000) / 10,
  }));
}

export async function deactivateItem(u: AuthUser, code: string) {
  if (!KEEPERS.includes(u.role)) throw forbidden();
  return tx(async c => {
    const r = await c.query("UPDATE item_master SET active = FALSE WHERE code = $1 AND active RETURNING code", [code]);
    if (!r.rows.length) throw conflict("item.not_active");
    await audit(c, { actor: u.username, action: "item.deactivate", entity: "item", entityId: code });
    return { code, active: false };
  });
}
