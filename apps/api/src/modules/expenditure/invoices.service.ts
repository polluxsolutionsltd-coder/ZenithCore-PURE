/**
 * FP 4.2.1 – registration of claims (invoices), and the vendor side of accounts payable (FP 4.3.6, 4.5.12).
 *
 *  - A supplier lodges its invoice through the supplier portal (role SUPPLIER, its own records only),
 *    or the spending unit enters it. Each invoice names the purchase order (LPO) or the general
 *    expense requisition it is for, with invoice number, date, due date and payment method.
 *  - Registration checks the invoice against that order or requisition in commitment accounting:
 *    the same supplier, items and quantities not beyond what was ordered, and the total invoiced not
 *    beyond the commitment. A difference in quantity or price needs the commitment increased first:
 *    proposed by the unit, checked against the funds under the sub-warrant (or sub-sub-warrant) and
 *    classification, and approved by the ministry (signed, by someone else).
 *  - On registration the invoice becomes "Invoice registered", the commitment "Claim registered"
 *    (with the date), and a payment request is drafted on the commitment for the net amount, net of
 *    the part of the supplier's advance it recovers. Several invoices can be registered on one order.
 *  - The vendor enquiry searches, with predictive text and wild cards, on the vendor's name, short
 *    name, registration and tax numbers, address, mobile, bank account, invoice, purchase order and
 *    payment order numbers, dates, values and invoice status. Vendor history follows each supplier
 *    over the years, including years whose invoices were moved off line (summary kept).
 */
import { db, tx, type Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import { lineAvailability } from "../budget/budget.service.js";
import { createDocument } from "../documents/documents.service.js";
import { supplierPerformance } from "../contracts/contracts.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const asDate = (d: any) => d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null;
const METHODS = ["EFT", "CHEQUE", "CASH"];
const READERS = ["SPENDING_UNIT", "MINISTRY_APPROVER", "REGIONAL_TREASURY", "TREASURY_HQ", "FIN_CONTROLLER", "ADMIN", "AUDITOR", "SUPPLIER"];

/** The supplier a portal user acts for. */
export async function portalSupplier(c: Db, u: AuthUser): Promise<number> {
  const s = (await c.query("SELECT supplier_id FROM users WHERE id = $1", [u.id])).rows[0]?.supplier_id;
  if (!s) throw forbidden();
  return s;
}

/** What an invoice is entered against: a purchase order (LPO-…) or a general expense requisition (RQ-…). */
async function target(c: Db, ref: string, lock = false) {
  const r = String(ref ?? "").trim().toUpperCase();
  const row = r.startsWith("LPO-")
    ? (await c.query(
        `SELECT p.id AS purchase_order_id, q.id AS requisition_id, p.ref, k.id AS commitment_id, k.ref AS commitment_ref, k.status AS commitment_status, k.amount::float8 AS commitment_amount,
                k.spending_unit_id, k.ministry_id, k.supplier_id, k.budget_line_id, k.agency_id, k.currency, p.amount::float8 AS order_amount, p.advance_amount::float8 AS advance_amount,
                p.advance_document_id, q.details, q.kind
           FROM purchase_orders p JOIN requisitions q ON q.id = p.requisition_id JOIN commitments k ON k.id = p.commitment_id WHERE p.ref = $1 ${lock ? "FOR UPDATE OF k" : ""}`, [r])).rows[0]
    : r.startsWith("RQ-")
      ? (await c.query(
          `SELECT NULL::int AS purchase_order_id, q.id AS requisition_id, q.ref, k.id AS commitment_id, k.ref AS commitment_ref, k.status AS commitment_status, k.amount::float8 AS commitment_amount,
                  k.spending_unit_id, k.ministry_id, k.supplier_id, k.budget_line_id, k.agency_id, k.currency, q.amount::float8 AS order_amount, 0::float8 AS advance_amount,
                  NULL::int AS advance_document_id, q.details, q.kind
             FROM requisitions q JOIN commitments k ON k.id = q.commitment_id WHERE q.ref = $1 AND q.kind IN ('GENERAL','TRAVEL') ${lock ? "FOR UPDATE OF k" : ""}`, [r])).rows[0]
      : null;
  if (!row) throw badRequest("invoice.unknown_order", { ref: r });
  return row;
}

type InvoiceInput = { orderRef?: string; invoiceNo?: string; invoiceDate?: string; dueDate?: string; paymentMethod?: string; amount?: number;
  lines?: { description: string; quantity: number; unitPrice: number }[] };

function checkInvoice(x: InvoiceInput) {
  const no = String(x.invoiceNo ?? "").trim();
  if (no.length < 2 || no.length > 40) throw badRequest("invoice.number_required");
  if (!isDate(x.invoiceDate) || !isDate(x.dueDate)) throw badRequest("invoice.invalid_date");
  if (x.dueDate! < x.invoiceDate!) throw badRequest("invoice.due_before_date");
  if (x.invoiceDate! > new Date().toISOString().slice(0, 10)) throw badRequest("invoice.future_date");
  const method = x.paymentMethod ?? "EFT";
  if (!METHODS.includes(method)) throw badRequest("document.invalid_payment_method");
  const lines = Array.isArray(x.lines) ? x.lines.map(l => ({ description: String(l?.description ?? "").trim(), quantity: Number(l?.quantity), unitPrice: money(l?.unitPrice) })) : [];
  if (lines.some(l => !l.description || !(l.quantity > 0) || !(l.unitPrice >= 0))) throw badRequest("invoice.invalid_line");
  const amount = lines.length ? money(lines.reduce((t, l) => t + l.quantity * l.unitPrice, 0)) : money(x.amount);
  if (!(amount > 0)) throw badRequest("invoice.invalid_amount");
  return { no, method, lines, amount };
}

/** Invoiced so far on a commitment (invoices not rejected or cancelled), and the advance offsets taken. */
async function invoicedOn(c: Db, commitmentId: number, except = -1) {
  return (await c.query(
    `SELECT COALESCE(SUM(amount), 0)::float8 AS amount, COALESCE(SUM(advance_offset), 0)::float8 AS offset
       FROM invoices WHERE commitment_id = $1 AND status = 'REGISTERED' AND id <> $2`, [commitmentId, except])).rows[0];
}

/**
 * The checks of an invoice against its order: same supplier, items and quantities within what was
 * ordered (prices within the order's, unless the commitment was increased), total within the commitment.
 */
async function matchOrder(c: Db, t: any, supplierId: number, inv: ReturnType<typeof checkInvoice>, exceptInvoice = -1) {
  if (t.supplier_id !== supplierId) throw badRequest("invoice.supplier_mismatch", { ref: t.ref });
  if (t.commitment_status !== "ACTIVE") throw conflict("invoice.commitment_not_active", { ref: t.commitment_ref });
  if ((await c.query("SELECT ref FROM contracts WHERE commitment_id = $1", [t.commitment_id])).rows[0]) throw conflict("invoice.use_contract", { ref: t.commitment_ref });
  const before = await invoicedOn(c, t.commitment_id, exceptInvoice);
  const ordered: any[] = t.details?.items ?? [];
  if (t.purchase_order_id && inv.lines.length) {
    // each invoice line must be an item of the order; quantities invoiced so far plus these within what was ordered
    const prior = (await c.query("SELECT lines FROM invoices WHERE commitment_id = $1 AND status = 'REGISTERED' AND id <> $2", [t.commitment_id, exceptInvoice])).rows
      .flatMap((r: any) => r.lines ?? []);
    for (const l of inv.lines) {
      const o = ordered.find((x: any) => x.description.toLowerCase() === l.description.toLowerCase());
      if (!o) throw badRequest("invoice.item_not_ordered", { item: l.description, ref: t.ref });
      const done = prior.filter((p: any) => p.description.toLowerCase() === l.description.toLowerCase()).reduce((s: number, p: any) => s + Number(p.quantity), 0);
      if (done + l.quantity > Number(o.quantity) + 1e-9) throw conflict("invoice.quantity_exceeds_order", { item: l.description, ordered: o.quantity, invoiced: done, quantity: l.quantity });
    }
  }
  const open = money(t.commitment_amount - before.amount);
  if (inv.amount > open + 0.001) throw conflict("invoice.exceeds_commitment", { open, amount: inv.amount, excess: money(inv.amount - open), ref: t.commitment_ref });
  // the part of the supplier's advance this invoice recovers: in proportion, all that is left on the last one
  let offset = 0;
  if (t.advance_amount > 0 && t.advance_document_id) {
    const adv = (await c.query("SELECT status FROM documents WHERE id = $1", [t.advance_document_id])).rows[0];
    if (adv && !["DRAFT", "REJECTED"].includes(adv.status)) { // an advance on its way to the supplier, or paid
      const left = money(t.advance_amount - before.offset);
      offset = inv.amount + 0.001 >= open ? left : Math.min(left, money(t.advance_amount * inv.amount / t.commitment_amount));
    }
  }
  return { offset: money(Math.max(0, offset)), open };
}

/** The supplier lodges an invoice through the portal; the spending unit then registers it. */
export async function lodgeClaim(u: AuthUser, x: InvoiceInput) {
  if (u.role !== "SUPPLIER") throw forbidden();
  const inv = checkInvoice(x);
  return tx(async c => {
    const supplierId = await portalSupplier(c, u);
    const t = await target(c, String(x.orderRef));
    if ((await c.query("SELECT 1 FROM invoices WHERE supplier_id = $1 AND invoice_no = $2", [supplierId, inv.no])).rows.length) throw conflict("invoice.duplicate", { invoiceNo: inv.no });
    await matchOrder(c, t, supplierId, inv);
    const ref = `INV-${new Date().getFullYear()}-${String((await c.query("SELECT nextval('invoice_seq') AS n")).rows[0].n).padStart(6, "0")}`;
    const r = (await c.query(
      `INSERT INTO invoices (ref, year, supplier_id, invoice_no, invoice_date, due_date, payment_method, commitment_id, purchase_order_id, requisition_id, spending_unit_id, amount, net, lines, status, via_portal, lodged_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,'LODGED',TRUE,$14) RETURNING id`,
      [ref, new Date().getFullYear(), supplierId, inv.no, x.invoiceDate, x.dueDate, inv.method, t.commitment_id, t.purchase_order_id, t.requisition_id, t.spending_unit_id, inv.amount, JSON.stringify(inv.lines), u.id])).rows[0];
    await audit(c, { actor: u.username, action: "invoice.lodge", entity: "invoice", entityId: r.id, data: { ref, invoiceNo: inv.no, order: t.ref, amount: inv.amount, portal: true } });
    await notify(c, { role: "SPENDING_UNIT", orgId: t.spending_unit_id, key: "inv.lodged", params: { ref, invoiceNo: inv.no, order: t.ref } });
    return { id: r.id, ref, status: "LODGED" };
  });
}

/**
 * The spending unit registers an invoice: one it enters, or one the supplier lodged (claimId).
 * A payment request is drafted on the commitment for the net amount.
 */
export async function registerInvoice(u: AuthUser, x: InvoiceInput & { claimId?: number }) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  return tx(async c => {
    let lodged: any = null;
    if (x.claimId) {
      lodged = (await c.query("SELECT i.*, to_char(i.invoice_date,'YYYY-MM-DD') AS d1, to_char(i.due_date,'YYYY-MM-DD') AS d2, p.ref AS po_ref, q.ref AS rq_ref FROM invoices i LEFT JOIN purchase_orders p ON p.id = i.purchase_order_id LEFT JOIN requisitions q ON q.id = i.requisition_id WHERE i.id = $1 FOR UPDATE OF i", [Number(x.claimId)])).rows[0];
      if (!lodged || lodged.spending_unit_id !== u.orgId) throw notFound("invoice.not_found");
      if (lodged.status !== "LODGED") throw conflict("invoice.not_lodged");
      x = { orderRef: lodged.po_ref ?? lodged.rq_ref, invoiceNo: lodged.invoice_no, invoiceDate: lodged.d1, dueDate: lodged.d2, paymentMethod: x.paymentMethod ?? lodged.payment_method, amount: Number(lodged.amount), lines: lodged.lines };
    }
    const inv = checkInvoice(x);
    const t = await target(c, String(x.orderRef), true);
    if (t.spending_unit_id !== u.orgId) throw badRequest("invoice.order_not_allowed");
    if (!lodged && (await c.query("SELECT 1 FROM invoices WHERE supplier_id = $1 AND invoice_no = $2", [t.supplier_id, inv.no])).rows.length) throw conflict("invoice.duplicate", { invoiceNo: inv.no });
    const m = await matchOrder(c, t, t.supplier_id, inv, lodged?.id ?? -1);
    const net = money(inv.amount - m.offset);
    let id: number, ref: string;
    if (lodged) {
      id = lodged.id; ref = lodged.ref;
      await c.query("UPDATE invoices SET status = 'REGISTERED', payment_method = $2, advance_offset = $3, net = $4, registered_by = $5, registered_at = now() WHERE id = $1", [id, inv.method, m.offset, net, u.id]);
    } else {
      ref = `INV-${new Date().getFullYear()}-${String((await c.query("SELECT nextval('invoice_seq') AS n")).rows[0].n).padStart(6, "0")}`;
      id = (await c.query(
        `INSERT INTO invoices (ref, year, supplier_id, invoice_no, invoice_date, due_date, payment_method, commitment_id, purchase_order_id, requisition_id, spending_unit_id, amount, advance_offset, net, lines, status, lodged_by, registered_by, registered_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'REGISTERED',$16,$16,now()) RETURNING id`,
        [ref, new Date().getFullYear(), t.supplier_id, inv.no, x.invoiceDate, x.dueDate, inv.method, t.commitment_id, t.purchase_order_id, t.requisition_id, t.spending_unit_id, inv.amount, m.offset, net, JSON.stringify(inv.lines), u.id])).rows[0].id;
    }
    // "Claim registered", with the date it first happened
    await c.query("UPDATE commitments SET claim_registered_at = COALESCE(claim_registered_at, now()) WHERE id = $1", [t.commitment_id]);
    let doc: { id: number; ref: string } | null = null;
    if (net > 0) {
      doc = await createDocument(u, { commitmentId: t.commitment_id, amount: net, paymentMethod: inv.method,
        description: `Invoice ${inv.no} (${ref}) on ${t.ref}${m.offset > 0 ? ` – advance recovered ${m.offset.toFixed(2)}` : ""}` }, { c, invoiceId: id }) as any;
      await c.query("UPDATE invoices SET document_id = $2 WHERE id = $1", [id, doc!.id]);
    }
    await audit(c, { actor: u.username, action: "invoice.register", entity: "invoice", entityId: id,
      data: { ref, invoiceNo: inv.no, order: t.ref, commitment: t.commitment_ref, amount: inv.amount, advanceOffset: m.offset, net, document: doc?.ref, portal: !!lodged } });
    if (lodged) {
      const portalUsers = (await c.query("SELECT id FROM users WHERE supplier_id = $1 AND active", [t.supplier_id])).rows;
      for (const pu of portalUsers) await notify(c, { userId: pu.id, key: "inv.registered", params: { ref, invoiceNo: inv.no } });
    }
    return { id, ref, status: "REGISTERED", amount: inv.amount, advanceOffset: m.offset, net, document: doc };
  });
}

export async function rejectClaim(u: AuthUser, id: number, reason?: string) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  const why = (reason ?? "").trim();
  if (why.length < 10) throw badRequest("invoice.reason_required");
  return tx(async c => {
    const i = (await c.query("SELECT * FROM invoices WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!i || i.spending_unit_id !== u.orgId) throw notFound("invoice.not_found");
    if (i.status !== "LODGED") throw conflict("invoice.not_lodged");
    await c.query("UPDATE invoices SET status = 'REJECTED', reject_reason = $2, registered_by = $3, registered_at = now() WHERE id = $1", [id, why, u.id]);
    await audit(c, { actor: u.username, action: "invoice.reject", entity: "invoice", entityId: id, data: { ref: i.ref, reason: why } });
    for (const pu of (await c.query("SELECT id FROM users WHERE supplier_id = $1 AND active", [i.supplier_id])).rows) await notify(c, { userId: pu.id, key: "inv.rejected", params: { ref: i.ref, invoiceNo: i.invoice_no, reason: why } });
    return { id, status: "REJECTED" };
  });
}

export async function listInvoices(u: AuthUser, q: { status?: string; commitmentId?: number } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  const supplier = u.role === "SUPPLIER" ? await portalSupplier(db(), u) : null;
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  const ministry = ["MINISTRY_APPROVER", "FIN_CONTROLLER"].includes(u.role) ? (u.role === "FIN_CONTROLLER" ? (await db().query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.parent_id : u.orgId) : null;
  const rows = (await db().query(
    `SELECT i.id, i.ref, i.invoice_no, to_char(i.invoice_date,'YYYY-MM-DD') AS invoice_date, to_char(i.due_date,'YYYY-MM-DD') AS due_date, i.payment_method, i.status, i.via_portal,
            i.amount::float8 AS amount, i.advance_offset::float8 AS advance_offset, i.net::float8 AS net, i.lines, i.reject_reason, i.lodged_at, i.registered_at,
            s.name AS supplier_name, s.ref AS supplier_ref, k.ref AS commitment_ref, k.currency, k.claim_registered_at, p.ref AS po_ref, q.ref AS requisition_ref,
            d.id AS document_id, d.ref AS document_ref, d.status AS document_status, po.ref AS payment_order_ref, po.status AS payment_order_status
       FROM invoices i JOIN suppliers s ON s.id = i.supplier_id JOIN commitments k ON k.id = i.commitment_id
       LEFT JOIN purchase_orders p ON p.id = i.purchase_order_id LEFT JOIN requisitions q ON q.id = i.requisition_id LEFT JOIN documents d ON d.id = i.document_id
       LEFT JOIN LATERAL (SELECT ref, status FROM payment_orders WHERE document_id = d.id ORDER BY id DESC LIMIT 1) po ON TRUE
      WHERE ($1::int IS NULL OR i.supplier_id = $1) AND ($2::text IS NULL OR i.spending_unit_id = $2) AND ($3::text IS NULL OR k.ministry_id = $3)
        AND ($4::text IS NULL OR i.status = $4) AND ($5::int IS NULL OR i.commitment_id = $5)
      ORDER BY i.id DESC LIMIT 500`, [supplier, unit, ministry, q.status ?? null, q.commitmentId ?? null])).rows;
  return rows;
}

/** For the portal: the supplier's purchase orders and requisitions it can invoice against. */
export async function portalOrders(u: AuthUser) {
  if (u.role !== "SUPPLIER") throw forbidden();
  const supplierId = await portalSupplier(db(), u);
  const rows = (await db().query(
    `SELECT p.ref, 'PURCHASE' AS kind, k.ref AS commitment_ref, k.amount::float8 AS amount, k.currency, q.description, q.details, o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr,
            COALESCE((SELECT SUM(i.amount) FROM invoices i WHERE i.commitment_id = k.id AND i.status IN ('LODGED','REGISTERED')), 0)::float8 AS invoiced
       FROM purchase_orders p JOIN requisitions q ON q.id = p.requisition_id JOIN commitments k ON k.id = p.commitment_id JOIN orgs o ON o.id = k.spending_unit_id
      WHERE p.supplier_id = $1 AND k.status = 'ACTIVE'
     UNION ALL
     SELECT q.ref, q.kind, k.ref, k.amount::float8, k.currency, q.description, q.details, o.name_en, o.name_ar, o.name_fr,
            COALESCE((SELECT SUM(i.amount) FROM invoices i WHERE i.commitment_id = k.id AND i.status IN ('LODGED','REGISTERED')), 0)::float8
       FROM requisitions q JOIN commitments k ON k.id = q.commitment_id JOIN orgs o ON o.id = k.spending_unit_id
      WHERE q.supplier_id = $1 AND q.kind = 'GENERAL' AND k.status = 'ACTIVE'
      ORDER BY 1 DESC`, [supplierId])).rows;
  const s = (await db().query("SELECT id, ref, name, iban FROM suppliers WHERE id = $1", [supplierId])).rows[0];
  return { supplier: s, orders: rows.map((r: any) => ({ ...r, open: money(r.amount - r.invoiced) })) };
}

/* ---------------- commitment increases (difference in quantity or price) ---------------- */

export async function proposeIncrease(u: AuthUser, x: { commitmentId?: number; amount?: number; reason?: string; invoiceNo?: string }) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  const amount = money(x.amount);
  if (!(amount > 0)) throw badRequest("invoice.invalid_amount");
  if ((x.reason ?? "").trim().length < 10) throw badRequest("invoice.reason_required");
  return tx(async c => {
    const k = (await c.query("SELECT * FROM commitments WHERE id = $1 FOR UPDATE", [Number(x.commitmentId)])).rows[0];
    if (!k || k.spending_unit_id !== u.orgId) throw notFound("commitment.not_found");
    if (k.status !== "ACTIVE") throw conflict("invoice.commitment_not_active", { ref: k.ref });
    if ((await c.query("SELECT 1 FROM commitment_increases WHERE commitment_id = $1 AND status = 'PROPOSED'", [k.id])).rows.length) throw conflict("increase.pending");
    // funds under the relevant sub-warrant (or sub-sub-warrant) and classification
    const a = await lineAvailability(c, k.budget_line_id, undefined, k.agency_id);
    if (a.available < amount) throw conflict(k.agency_id ? "commitment.insufficient_sub_warrant" : "commitment.insufficient_funds", { available: a.available, amount });
    const r = (await c.query("INSERT INTO commitment_increases (commitment_id, invoice_no, amount, reason, proposed_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [k.id, x.invoiceNo?.trim() || null, amount, x.reason!.trim(), u.id])).rows[0];
    await audit(c, { actor: u.username, action: "commitment.increase_propose", entity: "commitment", entityId: k.id, data: { ref: k.ref, amount, available: a.available, invoiceNo: x.invoiceNo } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: k.ministry_id, key: "inc.awaiting", params: { ref: k.ref, amount } });
    return { id: r.id, status: "PROPOSED", available: a.available };
  });
}

export async function decideIncrease(u: AuthUser, id: number, x: { decision?: string; reason?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!["approve", "reject"].includes(x.decision ?? "")) throw badRequest("increase.invalid_decision");
  const reason = (x.reason ?? "").trim();
  if (x.decision === "reject" && reason.length < 10) throw badRequest("invoice.reason_required");
  return tx(async c => {
    const inc = (await c.query("SELECT i.*, i.amount::float8 AS amount FROM commitment_increases i WHERE i.id = $1 FOR UPDATE", [id])).rows[0];
    if (!inc) throw notFound();
    const k = (await c.query("SELECT * FROM commitments WHERE id = $1 FOR UPDATE", [inc.commitment_id])).rows[0];
    if (k.ministry_id !== u.orgId) throw forbidden();
    if (inc.status !== "PROPOSED") throw conflict("increase.decided");
    if (inc.proposed_by === u.id) throw forbidden("document.segregation_of_duties");
    if (x.decision === "approve") {
      await c.query("SELECT id FROM budget_lines WHERE id = $1 FOR UPDATE", [k.budget_line_id]);
      const a = await lineAvailability(c, k.budget_line_id, undefined, k.agency_id); // checked again: funds may have gone since
      if (a.available < inc.amount) throw conflict(k.agency_id ? "commitment.insufficient_sub_warrant" : "commitment.insufficient_funds", { available: a.available, amount: inc.amount });
      const sig = await signDecision(c, u.id, { type: "commitment_increase", commitment: k.ref, amount: inc.amount.toFixed(2), reason: inc.reason });
      await c.query("UPDATE commitments SET amount = amount + $2 WHERE id = $1", [k.id, inc.amount]);
      await c.query("UPDATE purchase_orders SET amount = amount + $2 WHERE commitment_id = $1", [k.id, inc.amount]);
      await c.query("UPDATE commitment_increases SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
        [id, u.id, reason || null, sig.signature, sig.payload]);
      await audit(c, { actor: u.username, action: "commitment.increase_approve", entity: "commitment", entityId: k.id, data: { ref: k.ref, amount: inc.amount, from: Number(k.amount), signature: sig.fingerprint } });
    } else {
      await c.query("UPDATE commitment_increases SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.id, reason]);
      await audit(c, { actor: u.username, action: "commitment.increase_reject", entity: "commitment", entityId: k.id, data: { ref: k.ref, amount: inc.amount, reason } });
    }
    await notify(c, { userId: inc.proposed_by, key: x.decision === "approve" ? "inc.approved" : "inc.rejected", params: { ref: k.ref, amount: inc.amount } });
    return { id, status: x.decision === "approve" ? "APPROVED" : "REJECTED" };
  });
}

export async function listIncreases(u: AuthUser) {
  if (!["SPENDING_UNIT", "MINISTRY_APPROVER", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null, ministry = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  return (await db().query(
    `SELECT i.id, i.amount::float8 AS amount, i.reason, i.invoice_no, i.status, i.proposed_at, i.decided_at, i.decision_reason, pu.username AS proposed_by_name, du.username AS decided_by_name,
            k.id AS commitment_id, k.ref AS commitment_ref, k.amount::float8 AS commitment_amount, k.currency, s.name AS supplier_name, i.proposed_by
       FROM commitment_increases i JOIN commitments k ON k.id = i.commitment_id JOIN suppliers s ON s.id = k.supplier_id JOIN users pu ON pu.id = i.proposed_by LEFT JOIN users du ON du.id = i.decided_by
      WHERE ($1::text IS NULL OR k.spending_unit_id = $1) AND ($2::text IS NULL OR k.ministry_id = $2) ORDER BY i.id DESC LIMIT 300`, [unit, ministry])).rows
    .map((r: any) => ({ ...r, canDecide: r.status === "PROPOSED" && u.role === "MINISTRY_APPROVER" && r.proposed_by !== u.id }));
}

/* ---------------- vendor enquiry and history ---------------- */

const FIELDS = ["name", "short_name", "registration_no", "tax_id", "address", "mobile", "iban", "invoice_no", "po_ref", "payment_order", "date", "value", "invoice_status"] as const;

/** Predictive vendor enquiry; `*` and `?` are wild cards (any text, one character). */
export async function vendorEnquiry(u: AuthUser, q: { q?: string; field?: string }) {
  if (!["SPENDING_UNIT", "MINISTRY_APPROVER", "PROCUREMENT_OFFICER", "REGIONAL_TREASURY", "TREASURY_HQ", "FIN_CONTROLLER", "ADMIN", "AUDITOR", "ACCOUNTANT"].includes(u.role)) throw forbidden();
  const raw = String(q.q ?? "").trim();
  if (raw.length < 2) return [];
  const field = q.field && (FIELDS as readonly string[]).includes(q.field) ? q.field : null;
  const wild = /[*?]/.test(raw);
  const like = (wild ? raw.replace(/[%_]/g, "\\$&").replace(/\*/g, "%").replace(/\?/g, "_") : `${raw.replace(/[%_]/g, "\\$&")}%`).toLowerCase(); // predictive: starts with
  const contains = wild ? like : `%${raw.replace(/[%_]/g, "\\$&").toLowerCase()}%`;
  const num = Number(raw.replace(/,/g, ""));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  const hits: { supplier_id: number; field: string; value: string }[] = [];
  const want = (f: string) => !field || field === f;
  const add = async (f: string, sql: string, vals: any[]) => { if (want(f)) for (const r of (await db().query(sql, vals)).rows) hits.push({ supplier_id: r.sid, field: f, value: String(r.v) }); };
  await add("name", "SELECT id AS sid, name AS v FROM suppliers WHERE lower(name) LIKE $1 OR lower(name) LIKE $2 LIMIT 20", [like, wild ? like : `% ${raw.toLowerCase()}%`]);
  await add("short_name", "SELECT id AS sid, short_name AS v FROM suppliers WHERE lower(short_name) LIKE $1 LIMIT 20", [like]);
  await add("registration_no", "SELECT id AS sid, registration_no AS v FROM suppliers WHERE lower(registration_no) LIKE $1 LIMIT 20", [like]);
  await add("tax_id", "SELECT id AS sid, tax_id AS v FROM suppliers WHERE lower(tax_id) LIKE $1 LIMIT 20", [like]);
  await add("address", "SELECT id AS sid, address AS v FROM suppliers WHERE lower(address) LIKE $1 LIMIT 20", [contains]);
  await add("mobile", "SELECT id AS sid, mobile AS v FROM suppliers WHERE replace(mobile, ' ', '') LIKE $1 LIMIT 20", [like.replace(/\s/g, "")]);
  await add("iban", "SELECT id AS sid, iban AS v FROM suppliers WHERE lower(iban) LIKE $1 LIMIT 20", [like.replace(/\s/g, "")]);
  await add("invoice_no", "SELECT supplier_id AS sid, invoice_no || ' (' || ref || ')' AS v FROM invoices WHERE lower(invoice_no) LIKE $1 OR lower(ref) LIKE $1 LIMIT 20", [like]);
  await add("po_ref", "SELECT supplier_id AS sid, ref AS v FROM purchase_orders WHERE lower(ref) LIKE $1 LIMIT 20", [like]);
  await add("payment_order", `SELECT s.id AS sid, p.ref AS v FROM payment_orders p JOIN suppliers s ON s.iban = p.beneficiary_iban WHERE lower(p.ref) LIKE $1 LIMIT 20`, [like]);
  if (date) {
    await add("date", "SELECT supplier_id AS sid, 'invoice ' || invoice_no || ' – ' || to_char(invoice_date,'YYYY-MM-DD') AS v FROM invoices WHERE invoice_date = $1::date LIMIT 20", [date]);
    await add("date", `SELECT s.id AS sid, p.ref || ' – ' || to_char(p.created_at,'YYYY-MM-DD') AS v FROM payment_orders p JOIN suppliers s ON s.iban = p.beneficiary_iban WHERE p.created_at::date = $1::date LIMIT 20`, [date]);
  }
  if (Number.isFinite(num) && num > 0 && /^[\d,.]+$/.test(raw)) {
    await add("value", "SELECT supplier_id AS sid, 'invoice ' || invoice_no || ' – ' || amount::text AS v FROM invoices WHERE amount = $1 LIMIT 20", [num]);
    await add("value", `SELECT s.id AS sid, p.ref || ' – ' || p.amount::text AS v FROM payment_orders p JOIN suppliers s ON s.iban = p.beneficiary_iban WHERE p.amount = $1 LIMIT 20`, [num]);
  }
  const status = raw.toUpperCase();
  if (["LODGED", "REGISTERED", "REJECTED", "CANCELLED"].includes(status)) await add("invoice_status", "SELECT supplier_id AS sid, invoice_no || ' – ' || status AS v FROM invoices WHERE status = $1 LIMIT 50", [status]);
  if (!hits.length) return [];
  const ids = [...new Set(hits.map(h => h.supplier_id))].slice(0, 25);
  const sup = (await db().query("SELECT id, ref, name, short_name, tax_id, registration_no, iban, address, mobile, status FROM suppliers WHERE id = ANY($1)", [ids])).rows;
  return sup.map((s: any) => ({ ...s, matches: hits.filter(h => h.supplier_id === s.id).slice(0, 5) }))
    .sort((a: any, b: any) => a.name.localeCompare(b.name));
}

/** A supplier's business with the Government, year by year (orders, invoices, payments, contracts). */
export async function vendorHistory(u: AuthUser, supplierId: number) {
  if (!["SPENDING_UNIT", "MINISTRY_APPROVER", "PROCUREMENT_OFFICER", "TREASURY_HQ", "FIN_CONTROLLER", "ADMIN", "AUDITOR", "ACCOUNTANT", "SUPPLIER"].includes(u.role)) throw forbidden();
  if (u.role === "SUPPLIER" && (await portalSupplier(db(), u)) !== supplierId) throw forbidden();
  const s = (await db().query("SELECT id, ref, name, short_name, tax_id, registration_no, iban, address, mobile, status, po_count, po_total::float8 AS po_total, last_po_ref, last_po_at, created_at FROM suppliers WHERE id = $1", [supplierId])).rows[0];
  if (!s) throw notFound("supplier.not_found");
  const years = (await db().query(
    `WITH o AS (SELECT EXTRACT(YEAR FROM created_at)::int AS y, COUNT(*)::int AS n, SUM(amount)::float8 AS t FROM purchase_orders WHERE supplier_id = $1 GROUP BY 1),
          i AS (SELECT year AS y, COUNT(*)::int AS n, SUM(amount)::float8 AS t FROM invoices WHERE supplier_id = $1 AND status = 'REGISTERED' GROUP BY 1
                UNION ALL SELECT year, SUM(invoices)::int, SUM(invoiced)::float8 FROM expenditure_year_summary WHERE supplier_id = $1 GROUP BY 1),
          p AS (SELECT EXTRACT(YEAR FROM COALESCE(p.settled_at, p.paid_at))::int AS y, COUNT(*)::int AS n, SUM(p.amount)::float8 AS t,
                       AVG(EXTRACT(EPOCH FROM (COALESCE(p.settled_at, p.paid_at) - iv.registered_at)) / 86400)::float8 AS days
                  FROM payment_orders p JOIN documents d ON d.id = p.document_id LEFT JOIN invoices iv ON iv.id = d.invoice_id
                 WHERE p.status = 'SETTLED' AND (p.beneficiary_iban = $2) GROUP BY 1),
          ys AS (SELECT y FROM o UNION SELECT y FROM i UNION SELECT y FROM p)
     SELECT ys.y AS year, COALESCE(o.n, 0) AS orders, COALESCE(o.t, 0)::float8 AS ordered, COALESCE(SUM(i.n), 0)::int AS invoices, COALESCE(SUM(i.t), 0)::float8 AS invoiced,
            COALESCE(p.n, 0) AS payments, COALESCE(p.t, 0)::float8 AS paid, p.days AS average_days_to_pay
       FROM ys LEFT JOIN o ON o.y = ys.y LEFT JOIN i ON i.y = ys.y LEFT JOIN p ON p.y = ys.y GROUP BY ys.y, o.n, o.t, p.n, p.t, p.days ORDER BY ys.y DESC`, [supplierId, s.iban])).rows
    .map((r: any) => ({ ...r, average_days_to_pay: r.average_days_to_pay === null ? null : Math.round(r.average_days_to_pay * 10) / 10 }));
  const performance = await supplierPerformance(db(), supplierId);
  const contracts = (await db().query("SELECT ref, title, status, original_amount::float8 AS amount, currency FROM contracts WHERE supplier_id = $1 ORDER BY id DESC LIMIT 50", [supplierId])).rows;
  return { supplier: { ...s, last_po_at: s.last_po_at }, years, performance, contracts, retentionYears: 3 };
}

export { asDate };
