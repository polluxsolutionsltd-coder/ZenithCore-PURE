/**
 * FP 2 – commitments entered through requisitions, waiting for funds, deleted, and frozen.
 *
 *  - Requisitions (2.1.1): a purchase requisition commits funds for a purchase order; a travel
 *    requisition for a staff member's travel; a general expense requisition for current expenses.
 *    The funds check is the commitment's: line, sub-warrant and – in an agency's name – its
 *    sub-sub-warrant. A unique requisition number, and the commitment's own ascending number.
 *  - Awaiting funds (2.1.4, 2.2): a general expense requisition without enough funds is kept as
 *    "commitment entered and awaiting funds"; when funds become available the user confirms it and
 *    it becomes "funds committed". Waiting requisitions can be deleted (2.3.1).
 *  - Purchase orders (2.1.5, 2.1.6): a committed purchase requisition becomes a purchase order with
 *    its own number, printed, and the vendor's record is updated; an advance asked for by the vendor
 *    becomes a payment request on the commitment for accounts payable; further payments follow it.
 *  - Deleting a commitment (2.4): only one with funds committed and no claim; the user first sees
 *    the commitment, then confirms. A claim registered or authorised stops it, with the reason.
 *  - Freezes (2.5.1): new commitments stopped on a classification, for one spending unit (its
 *    sub-warrant) or one agency (its sub-sub-warrant), until lifted.
 */
import { db, tx, type Db } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { fxRate } from "../currency/currency.service.js";
import { lineAvailability } from "../budget/budget.service.js";
import { assertNotFrozen, checkAgency, freezeFor, isMoney, loadCommitment, methodFor, raiseCommitment } from "./commitments.service.js";
export { freezeFor, assertNotFrozen };
import { createDocument } from "../documents/documents.service.js";
import { autoReceipt } from "../assets/stores.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const thisYear = () => new Date().getFullYear();
const KINDS = ["PURCHASE", "TRAVEL", "GENERAL"];
const READERS = ["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER", "TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"];

/* ---------------- freezes ---------------- */

const FREEZERS = ["TREASURY_HQ", "BUDGET_DIRECTOR", "MINISTRY_APPROVER"];
export async function freeze(u: AuthUser, x: { ministryId?: string; fund?: string; economic?: string; programme?: string; spendingUnitId?: string; agencyId?: string; reason?: string }) {
  if (!FREEZERS.includes(u.role)) throw forbidden();
  const ministry = u.role === "MINISTRY_APPROVER" ? u.orgId : x.ministryId;
  if (!ministry) throw badRequest("freeze.ministry_required");
  const reason = (x.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("release.reason_required");
  if (!x.fund && !x.economic && !x.programme && !x.spendingUnitId && !x.agencyId) throw badRequest("freeze.scope_required");
  return tx(async c => {
    if (x.spendingUnitId && !(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND parent_id = $2", [x.spendingUnitId, ministry])).rows.length) throw badRequest("freeze.unit_not_in_ministry");
    if (x.agencyId && !(await c.query("SELECT 1 FROM orgs a JOIN orgs s ON s.id = a.parent_id WHERE a.id = $1 AND s.parent_id = $2", [x.agencyId, ministry])).rows.length) throw badRequest("freeze.unit_not_in_ministry");
    const f = (await c.query(
      `INSERT INTO commitment_freezes (ministry_id, fund, economic, programme, spending_unit_id, agency_id, reason, frozen_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [ministry, x.fund || null, x.economic || null, x.programme || null, x.spendingUnitId || null, x.agencyId || null, reason, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "commitment.freeze", entity: "commitment_freeze", entityId: f.id, data: { ministry, ...x, reason } });
    await notify(c, { role: "SPENDING_UNIT", orgId: x.spendingUnitId ?? undefined, key: "commit.frozen", params: { reason } });
    return { id: f.id };
  });
}
export async function lift(u: AuthUser, id: number, x: { reason?: string }) {
  if (!FREEZERS.includes(u.role)) throw forbidden();
  const reason = (x.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("release.reason_required");
  return tx(async c => {
    const f = (await c.query("SELECT * FROM commitment_freezes WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!f) throw notFound();
    if (u.role === "MINISTRY_APPROVER" && f.ministry_id !== u.orgId) throw forbidden();
    if (f.lifted_at) throw conflict("freeze.already_lifted");
    await c.query("UPDATE commitment_freezes SET lifted_by = $2, lifted_at = now(), lift_reason = $3 WHERE id = $1", [id, u.id, reason]);
    await audit(c, { actor: u.username, action: "commitment.unfreeze", entity: "commitment_freeze", entityId: id, data: { reason } });
    return { id, lifted: true };
  });
}
export async function listFreezes(u: AuthUser) {
  if (![...FREEZERS, "SPENDING_UNIT", "ADMIN", "AUDITOR", "FIN_CONTROLLER"].includes(u.role)) throw forbidden();
  const own = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  return (await db().query(
    `SELECT f.*, fu.username AS frozen_by_name, lu.username AS lifted_by_name, o.name_en, o.name_ar, o.name_fr FROM commitment_freezes f
       JOIN users fu ON fu.id = f.frozen_by LEFT JOIN users lu ON lu.id = f.lifted_by JOIN orgs o ON o.id = f.ministry_id
      WHERE ($1::text IS NULL OR f.ministry_id = $1) AND ($2::text IS NULL OR f.ministry_id = (SELECT parent_id FROM orgs WHERE id = $2) AND (f.spending_unit_id IS NULL OR f.spending_unit_id = $2))
      ORDER BY (f.lifted_at IS NULL) DESC, f.id DESC LIMIT 300`, [own, unit])).rows;
}

/* ---------------- requisitions ---------------- */

/** A staff member's travel is paid to them: their payee record is created from the payroll file the first time. */
async function travellerPayee(c: Db, u: AuthUser, employeeNo: string) {
  const e = (await c.query("SELECT employee_no, full_name_ar, full_name_en, account_no, active FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  if (!e || !e.active) throw badRequest("requisition.unknown_traveller");
  const has = (await c.query("SELECT id, status FROM suppliers WHERE employee_no = $1", [employeeNo])).rows[0];
  if (has) return has.id;
  const iban = String(e.account_no ?? "").replace(/\s+/g, "").toUpperCase();
  if (!/^SY\d{2}[0-9A-Z]{10,30}$/.test(iban)) throw badRequest("requisition.traveller_no_iban");
  if ((await c.query("SELECT 1 FROM suppliers WHERE iban = $1", [iban])).rows.length) throw conflict("requisition.traveller_iban_taken");
  const seq = (await c.query("SELECT nextval('supplier_ref_seq') AS n")).rows[0].n;
  const id = (await c.query(`INSERT INTO suppliers (ref, name, tax_id, iban, created_by, employee_no) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [`SUP-${String(seq).padStart(6, "0")}`, e.full_name_en || e.full_name_ar, `STAFF-${employeeNo}`, iban, u.id, employeeNo])).rows[0].id;
  await audit(c, { actor: u.username, action: "supplier.staff_payee", entity: "supplier", entityId: id, data: { employeeNo } });
  return id;
}

type ReqInput = { kind?: string; budgetLineId?: string; agencyId?: string | null; supplierId?: number; employeeNo?: string; description?: string; amount?: number;
  items?: { description: string; quantity: number; unitPrice: number; itemCode?: string }[]; travel?: { destination: string; from: string; to: string; purpose: string; perDiem?: number; transport?: number };
  advancePercent?: number; deliverTo?: string; deliverBy?: string };

function checkInput(x: ReqInput) {
  if (!KINDS.includes(x.kind ?? "")) throw badRequest("requisition.invalid_kind");
  const desc = (x.description ?? "").trim();
  if (desc.length < 5) throw badRequest("commitment.description_required");
  let amount = Number(x.amount);
  const details: any = {};
  if (x.kind === "PURCHASE") {
    if (!Array.isArray(x.items) || !x.items.length) throw badRequest("requisition.items_required");
    for (const it of x.items) if (!it.description?.trim() || !(Number(it.quantity) > 0) || !isMoney(it.unitPrice)) throw badRequest("requisition.invalid_item");
    details.items = x.items.map(it => ({ description: it.description.trim(), quantity: Number(it.quantity), unitPrice: money(it.unitPrice), total: money(Number(it.quantity) * Number(it.unitPrice)),
      ...(it.itemCode ? { itemCode: String(it.itemCode) } : {}) }));
    amount = money(details.items.reduce((t: number, it: any) => t + it.total, 0));
    const adv = Number(x.advancePercent ?? 0);
    if (!(adv >= 0 && adv <= 30)) throw badRequest("requisition.invalid_advance");
    details.advancePercent = adv;
    if (x.deliverTo) details.deliverTo = String(x.deliverTo).trim();
    if (x.deliverBy) details.deliverBy = String(x.deliverBy);
  }
  if (x.kind === "TRAVEL") {
    const t = x.travel;
    if (!t || !t.destination?.trim() || !t.purpose?.trim() || Number.isNaN(Date.parse(t.from)) || Number.isNaN(Date.parse(t.to)) || t.to < t.from) throw badRequest("requisition.invalid_travel");
    if (!x.employeeNo) throw badRequest("requisition.unknown_traveller");
    details.travel = { ...t, employeeNo: x.employeeNo, days: Math.round((Date.parse(t.to) - Date.parse(t.from)) / 864e5) + 1 };
    if (t.perDiem !== undefined || t.transport !== undefined) amount = money(Number(t.perDiem ?? 0) * details.travel.days + Number(t.transport ?? 0));
  }
  if (!isMoney(amount)) throw badRequest("commitment.invalid_amount");
  return { desc, amount, details };
}

/**
 * Enters a requisition and commits it at once if funds allow. A general expense requisition without
 * funds is kept awaiting funds; a purchase or travel requisition without funds is refused.
 */
export async function createRequisition(u: AuthUser, x: ReqInput) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  const { desc, amount, details } = checkInput(x);
  return tx(async c => {
    const line = (await c.query("SELECT * FROM budget_lines WHERE id = $1 FOR UPDATE", [x.budgetLineId])).rows[0];
    if (!line || line.spending_unit_id !== u.orgId) throw badRequest("commitment.line_not_allowed");
    if (line.year !== thisYear()) throw badRequest("commitment.line_not_this_year");
    const agency = x.agencyId ? await checkAgency(c, line, x.agencyId) : null;
    await assertNotFrozen(c, line, agency);
    for (const it of details.items ?? []) if (it.itemCode && !(await c.query("SELECT 1 FROM item_master WHERE code = $1 AND active", [it.itemCode])).rows.length)
      throw badRequest("item.unknown", { code: it.itemCode }); // FP 4.1.1: priced items are coded on the Item Master
    const supplierId = x.kind === "TRAVEL" ? await travellerPayee(c, u, String(x.employeeNo)) : Number(x.supplierId);
    const s = (await c.query("SELECT status FROM suppliers WHERE id = $1", [supplierId])).rows[0];
    if (!s) throw badRequest("commitment.supplier_not_found");
    if (s.status !== "ACTIVE") throw badRequest("commitment.supplier_suspended");
    const avail = await lineAvailability(c, line.id, undefined, agency);
    const enough = avail.available >= amount;
    if (!enough && x.kind !== "GENERAL") throw conflict(agency ? "commitment.insufficient_sub_warrant" : "commitment.insufficient_funds", { available: avail.available, amount });
    // a purchase above the direct-purchase band goes through procurement
    if (x.kind === "PURCHASE") {
      const band = await methodFor(c, amount * (await fxRate(line.currency, undefined, c)));
      if (band.method !== "DIRECT") throw badRequest("commitment.procurement_required", { method: band.method });
    }
    const seq = (await c.query("SELECT nextval('requisition_seq') AS n")).rows[0].n;
    const ref = `RQ-${thisYear()}-${String(seq).padStart(6, "0")}`;
    const r = (await c.query(
      `INSERT INTO requisitions (ref, kind, year, budget_line_id, spending_unit_id, ministry_id, agency_id, supplier_id, description, amount, currency, details, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'AWAITING_FUNDS',$13) RETURNING id`,
      [ref, x.kind, thisYear(), line.id, line.spending_unit_id, line.ministry_id, agency, supplierId, desc, amount, line.currency, details, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "requisition.enter", entity: "requisition", entityId: r.id, data: { ref, kind: x.kind, line: line.id, amount, available: avail.available } });
    if (!enough) {
      await notify(c, { userId: u.id, key: "req.awaiting_funds", params: { ref } });
      return { id: r.id, ref, status: "AWAITING_FUNDS", available: avail.available };
    }
    return { id: r.id, ref, ...(await commitIt(c, u, r.id, x.deliverTo, x.deliverBy)) };
  });
}

/** Commits a requisition (funds checked again); a purchase requisition becomes a purchase order. */
async function commitIt(c: Db, u: AuthUser, id: number, deliverTo?: string, deliverBy?: string) {
  const r = (await c.query("SELECT * FROM requisitions WHERE id = $1 FOR UPDATE", [id])).rows[0];
  const line = (await c.query("SELECT * FROM budget_lines WHERE id = $1 FOR UPDATE", [r.budget_line_id])).rows[0];
  await assertNotFrozen(c, line, r.agency_id);
  const k = await raiseCommitment(c, u, { lineId: r.budget_line_id, supplierId: r.supplier_id, description: `${r.ref} – ${r.description}`, amount: Number(r.amount), agencyId: r.agency_id });
  await c.query("UPDATE requisitions SET status = 'FUNDS_COMMITTED', commitment_id = $2, committed_by = $3, committed_at = now() WHERE id = $1", [id, k.id, u.id]);
  let po: any = null;
  if (r.kind === "PURCHASE") {
    const seq = (await c.query("SELECT nextval('lpo_seq') AS n")).rows[0].n;
    const ref = `LPO-${thisYear()}-${String(seq).padStart(6, "0")}`;
    const advance = money(Number(r.amount) * Number(r.details.advancePercent ?? 0) / 100);
    po = (await c.query(`INSERT INTO purchase_orders (ref, requisition_id, commitment_id, supplier_id, amount, advance_amount, deliver_to, deliver_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, ref`,
      [ref, id, k.id, r.supplier_id, r.amount, advance, r.details.deliverTo ?? deliverTo ?? null, r.details.deliverBy ?? deliverBy ?? null])).rows[0];
    // the vendor database follows its purchase orders
    await c.query("UPDATE suppliers SET po_count = po_count + 1, po_total = po_total + $2, last_po_ref = $3, last_po_at = now() WHERE id = $1", [r.supplier_id, r.amount, ref]);
    await audit(c, { actor: u.username, action: "requisition.purchase_order", entity: "purchase_order", entityId: po.id, data: { ref, requisition: r.ref, commitment: k.ref, amount: Number(r.amount), advance } });
    // lines that meet the Ministry's criteria open a draft goods receipt in stores (FP 10.1.1)
    if (k.status === "ACTIVE") await autoReceipt(c, po.id, u);
    // an advance the vendor asks for goes to accounts payable as a payment request on the commitment
    if (advance > 0 && k.status === "ACTIVE") await raiseAdvance(c, u, po.id);
  }
  await audit(c, { actor: u.username, action: "requisition.commit", entity: "requisition", entityId: id, data: { ref: r.ref, commitment: k.ref, status: k.status } });
  return { status: "FUNDS_COMMITTED", commitment: { id: k.id, ref: k.ref, status: k.status }, purchaseOrder: po };
}

async function raiseAdvance(c: Db, u: AuthUser, poId: number) {
  const po = (await c.query("SELECT p.*, r.ref AS rq FROM purchase_orders p JOIN requisitions r ON r.id = p.requisition_id WHERE p.id = $1 FOR UPDATE", [poId])).rows[0];
  if (!po || Number(po.advance_amount) <= 0) throw badRequest("requisition.no_advance");
  if (po.advance_document_id) throw conflict("requisition.advance_exists");
  const d = await createDocument(u, { commitmentId: po.commitment_id, amount: Number(po.advance_amount), description: `Advance on ${po.ref} (${po.rq})` }, { c });
  await c.query("UPDATE purchase_orders SET advance_document_id = $2 WHERE id = $1", [poId, d.id]);
  await audit(c, { actor: u.username, action: "requisition.advance", entity: "purchase_order", entityId: poId, data: { ref: po.ref, document: d.ref, amount: Number(po.advance_amount) } });
  return d;
}
/** The advance of a purchase order whose commitment needed a visa: raised once the visa is given. */
export async function requestAdvance(u: AuthUser, poId: number) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  return tx(async c => {
    const po = (await c.query("SELECT p.*, k.spending_unit_id FROM purchase_orders p JOIN commitments k ON k.id = p.commitment_id WHERE p.id = $1", [poId])).rows[0];
    if (!po || po.spending_unit_id !== u.orgId) throw notFound();
    const d = await raiseAdvance(c, u, poId);
    return { document: d };
  });
}

/** FP 2.2: the user confirms waiting requisitions; each is committed if funds are now adequate. */
export async function commitWaiting(u: AuthUser, ids: number[]) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  if (!Array.isArray(ids) || !ids.length) throw badRequest("requisition.none_selected");
  const out: any[] = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    try {
      out.push({ id, ...(await tx(async c => {
        const r = (await c.query("SELECT * FROM requisitions WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!r || r.spending_unit_id !== u.orgId) throw notFound();
        if (r.status !== "AWAITING_FUNDS") throw conflict("requisition.not_awaiting");
        const avail = await lineAvailability(c, r.budget_line_id, undefined, r.agency_id);
        if (avail.available < Number(r.amount)) throw conflict("commitment.insufficient_funds", { available: avail.available, amount: Number(r.amount) });
        return { ref: r.ref, ...(await commitIt(c, u, id)) };
      })) });
    } catch (e: any) { out.push({ id, error: e.code ?? "error.generic", details: e.details }); }
  }
  return { results: out, committed: out.filter(r => !r.error).length };
}

/** FP 2.3.1: a requisition still awaiting funds can be deleted (kept as deleted, with the reason). */
export async function deleteRequisition(u: AuthUser, id: number, x: { reason?: string }) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  const reason = (x?.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("release.reason_required");
  return tx(async c => {
    const r = (await c.query("SELECT * FROM requisitions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r || r.spending_unit_id !== u.orgId) throw notFound("requisition.not_found");
    if (r.status !== "AWAITING_FUNDS") throw conflict("requisition.not_awaiting");
    await c.query("UPDATE requisitions SET status = 'DELETED', deleted_by = $2, deleted_at = now(), delete_reason = $3 WHERE id = $1", [id, u.id, reason]);
    await audit(c, { actor: u.username, action: "requisition.delete", entity: "requisition", entityId: id, data: { ref: r.ref, amount: Number(r.amount), reason } });
    return { status: "DELETED" };
  });
}

export async function listRequisitions(u: AuthUser, f: { status?: string; kind?: string } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  const ministry = ["MINISTRY_APPROVER"].includes(u.role) ? u.orgId : null;
  const rows = (await db().query(
    `SELECT r.*, r.amount::float8 AS amount, s.name AS supplier_name, s.ref AS supplier_ref, k.ref AS commitment_ref, k.status AS commitment_status,
            p.id AS po_id, p.ref AS po_ref, p.advance_amount::float8 AS advance_amount, p.advance_document_id, d.ref AS advance_ref, cu.username AS created_by_name,
            b.name_en AS line_en, b.name_ar AS line_ar, b.name_fr AS line_fr
       FROM requisitions r JOIN suppliers s ON s.id = r.supplier_id JOIN budget_lines b ON b.id = r.budget_line_id JOIN users cu ON cu.id = r.created_by
       LEFT JOIN commitments k ON k.id = r.commitment_id LEFT JOIN purchase_orders p ON p.requisition_id = r.id LEFT JOIN documents d ON d.id = p.advance_document_id
      WHERE ($1::text IS NULL OR r.spending_unit_id = $1) AND ($2::text IS NULL OR r.ministry_id = $2) AND ($3::text IS NULL OR r.status = $3) AND ($4::text IS NULL OR r.kind = $4)
      ORDER BY r.id DESC LIMIT 500`, [unit, ministry, f.status ?? null, f.kind ?? null])).rows;
  // for those waiting: are funds there now, or is the line frozen?
  for (const r of rows) if (r.status === "AWAITING_FUNDS") {
    const line = (await db().query("SELECT * FROM budget_lines WHERE id = $1", [r.budget_line_id])).rows[0];
    const a = await lineAvailability(db(), r.budget_line_id, undefined, r.agency_id);
    const fz = await freezeFor(db(), line, r.agency_id);
    r.available = a.available; r.fundsNow = a.available >= r.amount && !fz; r.frozen = !!fz;
  }
  return rows;
}

/* ---------------- FP 2.4: deleting a commitment ---------------- */

/** What the user sees before confirming: the commitment, and whether it can be deleted (and why not). */
export async function deletionCheck(u: AuthUser, id: number) {
  if (!["SPENDING_UNIT", "MINISTRY_APPROVER"].includes(u.role)) throw forbidden();
  const c = db();
  const k = (await c.query(
    `SELECT k.*, k.amount::float8 AS amount, s.name AS supplier_name, b.name_en, b.name_ar, b.name_fr FROM commitments k
       JOIN suppliers s ON s.id = k.supplier_id JOIN budget_lines b ON b.id = k.budget_line_id WHERE k.id = $1`, [id])).rows[0];
  if (!k || (u.role === "SPENDING_UNIT" ? k.spending_unit_id !== u.orgId : k.ministry_id !== u.orgId)) throw notFound("commitment.not_found");
  const claims = (await c.query("SELECT ref, status, amount::float8 AS amount FROM documents WHERE commitment_id = $1 AND status NOT IN ('DRAFT','REJECTED','RETURNED') ORDER BY id", [id])).rows;
  const authorised = claims.filter((d: any) => ["AUTHORISED", "PAID", "SENT", "SETTLED", "RECONCILED"].includes(d.status));
  const contract = (await c.query("SELECT ref FROM contracts WHERE commitment_id = $1", [id])).rows[0];
  const open = ["ACTIVE", "PENDING_VISA"].includes(k.status); // funds reserved on the line
  const reason = !open ? "commitment.not_funds_committed"
    : authorised.length ? "commitment.claim_authorised" : claims.length ? "commitment.claim_registered" : contract ? "commitment.under_contract" : null;
  return { commitment: k, claims, deletable: !reason, reason, status: open ? "FUNDS_COMMITTED" : k.status };
}

/** Deletes (cancels) a commitment after the user confirmed what they saw; the funds return to the line. */
export async function deleteCommitment(u: AuthUser, id: number, x: { confirm?: boolean; reason?: string }) {
  if (x?.confirm !== true) throw badRequest("commitment.confirm_required");
  const reason = (x.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("commitment.reason_required", { min: 10 });
  const check = await deletionCheck(u, id);
  if (!check.deletable) throw conflict(check.reason!, { claims: check.claims.map((d: any) => `${d.ref} (${d.status})`).join(", ") });
  return tx(async c => {
    const k = await loadCommitment(c, id, true);
    if (!["ACTIVE", "PENDING_VISA"].includes(k.status)) throw conflict("commitment.not_funds_committed");
    await c.query("UPDATE commitments SET status = 'CANCELLED', closed_by = $2, closed_at = now(), close_reason = $3 WHERE id = $1", [id, u.id, reason]);
    await c.query("UPDATE requisitions SET status = 'DELETED', deleted_by = $2, deleted_at = now(), delete_reason = $3 WHERE commitment_id = $1", [id, u.id, `Commitment ${k.ref} deleted: ${reason}`]);
    await audit(c, { actor: u.username, action: "commitment.delete", entity: "commitment", entityId: id, data: { ref: k.ref, amount: k.amount, released: k.amount, reason } });
    return { status: "CANCELLED", released: k.amount };
  });
}

export async function getPurchaseOrder(u: AuthUser, id: number) {
  if (!READERS.includes(u.role) && u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  const p = (await db().query(
    `SELECT p.*, p.amount::float8 AS amount, p.advance_amount::float8 AS advance_amount, r.ref AS requisition_ref, r.description, r.details, r.spending_unit_id, r.ministry_id, r.budget_line_id,
            k.ref AS commitment_ref, k.status AS commitment_status, s.name AS supplier_name, s.ref AS supplier_ref, s.iban AS supplier_iban, s.tax_id,
            o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr, b.name_en AS line_en, b.name_ar AS line_ar, b.name_fr AS line_fr, b.currency,
            cu.username AS created_by_name, cu.full_name_en, cu.full_name_ar
       FROM purchase_orders p JOIN requisitions r ON r.id = p.requisition_id JOIN commitments k ON k.id = p.commitment_id JOIN suppliers s ON s.id = p.supplier_id
       JOIN orgs o ON o.id = r.spending_unit_id JOIN budget_lines b ON b.id = r.budget_line_id JOIN users cu ON cu.id = r.created_by WHERE p.id = $1`, [id])).rows[0];
  if (!p) throw notFound();
  if (u.role === "SPENDING_UNIT" && p.spending_unit_id !== u.orgId) throw notFound();
  if (u.role === "MINISTRY_APPROVER" && p.ministry_id !== u.orgId) throw notFound();
  return p;
}
