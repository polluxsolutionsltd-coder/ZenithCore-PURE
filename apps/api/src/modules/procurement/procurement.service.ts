/**
 * GRP 3 – Procurement (first version).
 *
 *  - Supplier register: procurement officers register suppliers (tax number and IBAN,
 *    each unique) and can suspend them. Only active suppliers can bid or be committed to.
 *  - A spending unit requests a purchase against a budget line with an estimate. The
 *    PROCUREMENT_METHOD rule sets the method from the estimate (in SYP): the minimum
 *    number of bids and of days between opening and closing. Funds are checked, not yet
 *    reserved.
 *  - The ministry's procurement officer opens it with a closing date, records the bids
 *    received up to that date, and after it proposes an award. Choosing a compliant bid
 *    that is not the lowest compliant one needs a written justification.
 *  - The ministry approves the award (signed). The award raises the commitment for the
 *    winning bid (FMIS 3), which reserves the funds and goes to the Financial Controller
 *    for visa at or above the threshold.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { fxRate } from "../currency/currency.service.js";
import { lineAvailability, scopeFilter } from "../budget/budget.service.js";
import { ibanValid } from "../documents/documents.service.js";
import { isMoney, methodFor, raiseCommitment } from "../commitments/commitments.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const thisYear = () => new Date().getFullYear();
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const asDate = (d: any) => d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null;
async function minReason(c: Db) { return (await getRule("REJECTION_REASON_MIN", [], undefined, c))?.chars ?? 10; }

/* ---------------- Supplier register ---------------- */

export async function listSuppliers(u: AuthUser) {
  if (["HELPDESK", "REVENUE_OFFICER"].includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT s.id, s.ref, s.name, s.tax_id, s.iban, s.status, s.status_reason, s.created_at,
            (SELECT COUNT(*) FROM commitments k WHERE k.supplier_id = s.id AND k.status IN ('PENDING_VISA','ACTIVE'))::int AS open_commitments,
            (SELECT COUNT(*) FROM contracts ct WHERE ct.supplier_id = s.id AND ct.status IN ('CLOSED','TERMINATED'))::int AS rated_contracts,
            (SELECT ROUND(AVG((ct.rating_quality + ct.rating_time + ct.rating_compliance) / 3.0), 1) FROM contracts ct WHERE ct.supplier_id = s.id AND ct.status = 'CLOSED')::float8 AS rating
       FROM suppliers s ORDER BY s.name`)).rows;
}

export async function createSupplier(u: AuthUser, input: { name: string; taxId: string; iban: string }) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  const name = String(input.name ?? "").trim(), taxId = String(input.taxId ?? "").trim().toUpperCase(), iban = String(input.iban ?? "").replace(/\s+/g, "").toUpperCase();
  if (name.length < 3) throw badRequest("supplier.name_required");
  if (!/^[A-Z0-9-]{5,20}$/.test(taxId)) throw badRequest("supplier.invalid_tax_id");
  if (!ibanValid(iban)) throw badRequest("document.invalid_iban");
  return tx(async c => {
    const dup = (await c.query("SELECT ref, tax_id = $1 AS same_tax FROM suppliers WHERE tax_id = $1 OR iban = $2", [taxId, iban])).rows[0];
    if (dup) throw conflict(dup.same_tax ? "supplier.duplicate_tax_id" : "supplier.duplicate_iban", { ref: dup.ref });
    const seq = (await c.query("SELECT nextval('supplier_ref_seq') AS n")).rows[0].n;
    const ref = `SUP-${String(seq).padStart(6, "0")}`;
    const s = (await c.query("INSERT INTO suppliers (ref, name, tax_id, iban, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [ref, name, taxId, iban, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "supplier.register", entity: "supplier", entityId: s.id, data: { ref, name, taxId, iban } });
    return { id: s.id, ref };
  });
}

export async function setSupplierStatus(u: AuthUser, id: number, input: { status: "ACTIVE" | "SUSPENDED"; reason?: string }) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  if (!["ACTIVE", "SUSPENDED"].includes(input.status)) throw badRequest("supplier.invalid_status");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const s = (await c.query("SELECT * FROM suppliers WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!s) throw notFound();
    if (s.status === input.status) return { status: s.status };
    const min = await minReason(c);
    if (reason.length < min) throw badRequest("supplier.reason_required", { min });
    await c.query("UPDATE suppliers SET status = $2, status_reason = $3 WHERE id = $1", [id, input.status, reason]);
    await audit(c, { actor: u.username, action: input.status === "SUSPENDED" ? "supplier.suspend" : "supplier.reinstate", entity: "supplier", entityId: id, data: { ref: s.ref, reason } });
    return { status: input.status };
  });
}

/* ---------------- Procurement ---------------- */

async function loadProc(c: Db, id: number, lock = false) {
  const p = (await c.query(`SELECT p.*, p.estimate::float8 AS estimate FROM procurements p WHERE p.id = $1 ${lock ? "FOR UPDATE" : ""}`, [id])).rows[0];
  if (!p) throw notFound("procurement.not_found");
  return { ...p, closing_date: asDate(p.closing_date) };
}

const officerOf = (u: AuthUser, p: any) => u.role === "PROCUREMENT_OFFICER" && u.orgId === p.ministry_id;

export async function requestProcurement(u: AuthUser, input: { budgetLineId: string; title: string; estimate: number }) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  const title = String(input.title ?? "").trim();
  if (title.length < 5) throw badRequest("procurement.title_required");
  if (!isMoney(input.estimate)) throw badRequest("procurement.invalid_estimate");
  return tx(async c => {
    const line = (await c.query("SELECT * FROM budget_lines WHERE id = $1", [input.budgetLineId])).rows[0];
    if (!line || line.spending_unit_id !== u.orgId) throw badRequest("procurement.line_not_allowed");
    if (line.year !== thisYear()) throw badRequest("commitment.line_not_this_year");
    const estimate = money(input.estimate);
    const avail = await lineAvailability(c, line.id);
    if (avail.available < estimate) throw conflict("procurement.insufficient_funds", { available: avail.available, amount: estimate });
    const band = await methodFor(c, estimate * (await fxRate(line.currency, undefined, c)));
    const seq = (await c.query("SELECT nextval('procurement_ref_seq') AS n")).rows[0].n;
    const ref = `PP-${thisYear()}-${String(seq).padStart(4, "0")}`;
    const p = (await c.query(
      `INSERT INTO procurements (ref, year, spending_unit_id, ministry_id, budget_line_id, title, estimate, method, min_bids, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'REQUESTED',$10) RETURNING id`,
      [ref, thisYear(), u.orgId, line.ministry_id, line.id, title, estimate, band.method, band.minBids, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "procurement.request", entity: "procurement", entityId: p.id, data: { ref, line: line.id, estimate, method: band.method } });
    await notify(c, { role: "PROCUREMENT_OFFICER", orgId: line.ministry_id, key: "proc.requested", params: { ref, title } });
    return { id: p.id, ref, method: band.method, minBids: band.minBids, minDays: band.minDays };
  });
}

export async function openProcurement(u: AuthUser, id: number, input: { closingDate: string }) {
  return tx(async c => {
    const p = await loadProc(c, id, true);
    if (!officerOf(u, p)) throw forbidden();
    if (p.status !== "REQUESTED") throw conflict("procurement.wrong_status");
    if (!isDate(input.closingDate)) throw badRequest("procurement.invalid_closing_date");
    const line = (await c.query("SELECT currency FROM budget_lines WHERE id = $1", [p.budget_line_id])).rows[0];
    const band = await methodFor(c, p.estimate * (await fxRate(line.currency, undefined, c)));
    const earliest = addDays(today(), band.minDays);
    if (input.closingDate < earliest) throw badRequest("procurement.closing_too_soon", { earliest, days: band.minDays });
    await c.query("UPDATE procurements SET status = 'OPEN', closing_date = $2 WHERE id = $1", [id, input.closingDate]);
    await audit(c, { actor: u.username, action: "procurement.open", entity: "procurement", entityId: id, data: { ref: p.ref, method: p.method, closingDate: input.closingDate } });
    return { status: "OPEN", closingDate: input.closingDate };
  });
}

export async function recordBid(u: AuthUser, id: number, input: { supplierId: number; amount: number; compliant: boolean; note?: string }) {
  return tx(async c => {
    const p = await loadProc(c, id, true);
    if (!officerOf(u, p)) throw forbidden();
    if (p.status !== "OPEN") throw conflict("procurement.wrong_status");
    if (today() > p.closing_date) throw conflict("procurement.bids_closed", { closingDate: p.closing_date });
    if (!isMoney(input.amount)) throw badRequest("procurement.invalid_bid");
    const s = (await c.query("SELECT * FROM suppliers WHERE id = $1", [Number(input.supplierId)])).rows[0];
    if (!s) throw badRequest("commitment.supplier_not_found");
    if (s.status !== "ACTIVE") throw badRequest("commitment.supplier_suspended");
    if ((await c.query("SELECT 1 FROM bids WHERE procurement_id = $1 AND supplier_id = $2", [id, s.id])).rows.length) throw conflict("procurement.duplicate_bid");
    const compliant = input.compliant !== false;
    const note = (input.note ?? "").trim();
    if (!compliant && note.length < 10) throw badRequest("procurement.note_required");
    const b = (await c.query("INSERT INTO bids (procurement_id, supplier_id, amount, compliant, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [id, s.id, money(input.amount), compliant, note || null, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "procurement.bid", entity: "procurement", entityId: id, data: { ref: p.ref, supplier: s.ref, amount: money(input.amount), compliant } });
    return { id: b.id };
  });
}

async function bidsOf(c: Db, id: number) {
  return (await c.query(
    `SELECT b.id, b.supplier_id, b.amount::float8 AS amount, b.compliant, b.note, b.recorded_at, s.ref AS supplier_ref, s.name AS supplier_name, s.status AS supplier_status
       FROM bids b JOIN suppliers s ON s.id = b.supplier_id WHERE b.procurement_id = $1 ORDER BY b.amount, b.id`, [id])).rows;
}

export async function proposeAward(u: AuthUser, id: number, input: { bidId: number; justification?: string }) {
  return tx(async c => {
    const p = await loadProc(c, id, true);
    if (!officerOf(u, p)) throw forbidden();
    if (p.status !== "OPEN") throw conflict("procurement.wrong_status");
    if (today() < p.closing_date) throw conflict("procurement.not_closed", { closingDate: p.closing_date });
    const bids = await bidsOf(c, id);
    if (bids.length < p.min_bids) throw conflict("procurement.too_few_bids", { min: p.min_bids, received: bids.length });
    const bid = bids.find((b: any) => b.id === Number(input.bidId));
    if (!bid) throw badRequest("procurement.bid_not_found");
    if (!bid.compliant) throw badRequest("procurement.bid_not_compliant");
    if (bid.supplier_status !== "ACTIVE") throw badRequest("commitment.supplier_suspended");
    const lowest = bids.filter((b: any) => b.compliant && b.supplier_status === "ACTIVE")[0];
    const justification = (input.justification ?? "").trim();
    if (lowest && bid.amount > lowest.amount && justification.length < 20) throw badRequest("procurement.justification_required", { lowest: lowest.amount });
    await c.query("UPDATE procurements SET status = 'AWARD_PROPOSED', proposed_bid_id = $2, justification = $3, proposed_by = $4, decision_reason = NULL WHERE id = $1",
      [id, bid.id, justification || null, u.id]);
    await audit(c, { actor: u.username, action: "procurement.propose_award", entity: "procurement", entityId: id,
      data: { ref: p.ref, supplier: bid.supplier_ref, amount: bid.amount, lowest: lowest?.amount, justification: justification || undefined } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: p.ministry_id, key: "proc.award_proposed", params: { ref: p.ref, supplier: bid.supplier_name } });
    return { status: "AWARD_PROPOSED" };
  });
}

export async function decideAward(u: AuthUser, id: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (!["approve", "reject"].includes(input.decision)) throw badRequest("procurement.invalid_decision");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const p = await loadProc(c, id, true);
    if (!(u.role === "MINISTRY_APPROVER" && u.orgId === p.ministry_id)) throw forbidden();
    if (p.status !== "AWARD_PROPOSED") throw conflict("procurement.wrong_status");
    if (input.decision === "reject") {
      const min = await minReason(c);
      if (reason.length < min) throw badRequest("procurement.reason_required", { min });
      await c.query("UPDATE procurements SET status = 'OPEN', proposed_bid_id = NULL, justification = NULL, proposed_by = NULL, decision_reason = $2 WHERE id = $1", [id, reason]);
      await audit(c, { actor: u.username, action: "procurement.reject_award", entity: "procurement", entityId: id, data: { ref: p.ref, reason } });
      await notify(c, { userId: p.proposed_by, key: "proc.award_rejected", params: { ref: p.ref } });
      return { status: "OPEN" };
    }
    const bid = (await bidsOf(c, id)).find((b: any) => b.id === p.proposed_bid_id)!;
    const commitment = await raiseCommitment(c, u, { lineId: p.budget_line_id, supplierId: bid.supplier_id, description: p.title, amount: bid.amount, procurementId: id });
    const sig = await signDecision(c, u.id, { type: "procurement_award", procurementId: id, ref: p.ref, bidId: bid.id, supplierId: bid.supplier_id, amount: bid.amount.toFixed(2), commitment: commitment.ref });
    await c.query("UPDATE procurements SET status = 'AWARDED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "procurement.award", entity: "procurement", entityId: id,
      data: { ref: p.ref, supplier: bid.supplier_ref, amount: bid.amount, commitment: commitment.ref, signature: sig.fingerprint } });
    await notify(c, { userId: p.created_by, key: "proc.awarded", params: { ref: p.ref, supplier: bid.supplier_name, commitment: commitment.ref } });
    return { status: "AWARDED", commitment };
  });
}

export async function cancelProcurement(u: AuthUser, id: number, input: { reason?: string }) {
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const p = await loadProc(c, id, true);
    const mine = (u.role === "SPENDING_UNIT" && u.orgId === p.spending_unit_id && p.status === "REQUESTED") || officerOf(u, p);
    if (!mine) throw forbidden();
    if (!["REQUESTED", "OPEN", "AWARD_PROPOSED"].includes(p.status)) throw conflict("procurement.wrong_status");
    const min = await minReason(c);
    if (reason.length < min) throw badRequest("procurement.reason_required", { min });
    await c.query("UPDATE procurements SET status = 'CANCELLED', decision_reason = $2 WHERE id = $1", [id, reason]);
    await audit(c, { actor: u.username, action: "procurement.cancel", entity: "procurement", entityId: id, data: { ref: p.ref, reason } });
    return { status: "CANCELLED" };
  });
}

function procScope(u: AuthUser) {
  if (u.role === "PROCUREMENT_OFFICER") return { sql: "p.ministry_id = $1", vals: [u.orgId] };
  if (["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER"].includes(u.role)) return scopeFilter(u, "p", 1);
  if (["TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"].includes(u.role)) return { sql: "TRUE", vals: [] };
  throw forbidden();
}

function actionsFor(u: AuthUser, p: any): string[] {
  const out: string[] = [];
  const officer = officerOf(u, p);
  if (p.status === "REQUESTED" && officer) out.push("open");
  if (p.status === "OPEN" && officer && today() <= p.closing_date) out.push("bid");
  if (p.status === "OPEN" && officer && today() >= p.closing_date) out.push("propose");
  if (p.status === "AWARD_PROPOSED" && u.role === "MINISTRY_APPROVER" && u.orgId === p.ministry_id) out.push("approve", "reject");
  if (["REQUESTED", "OPEN", "AWARD_PROPOSED"].includes(p.status) && (officer || (p.status === "REQUESTED" && u.role === "SPENDING_UNIT" && u.orgId === p.spending_unit_id))) out.push("cancel");
  return out;
}

export async function listProcurements(u: AuthUser) {
  const f = procScope(u);
  const rows = (await db().query(
    `SELECT p.id, p.ref, p.year, p.spending_unit_id, p.ministry_id, p.budget_line_id, p.title, p.estimate::float8 AS estimate, p.method, p.min_bids, p.status,
            p.closing_date, p.created_at, p.decided_at, o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr,
            (SELECT COUNT(*) FROM bids b WHERE b.procurement_id = p.id)::int AS bids,
            (SELECT k.ref FROM commitments k WHERE k.procurement_id = p.id AND k.status <> 'REFUSED' ORDER BY k.id DESC LIMIT 1) AS commitment_ref
       FROM procurements p JOIN orgs o ON o.id = p.spending_unit_id WHERE ${f.sql} ORDER BY p.id DESC LIMIT 300`, f.vals)).rows;
  return rows.map((p: any) => { const x = { ...p, closing_date: asDate(p.closing_date) }; return { ...x, actions: actionsFor(u, x) }; });
}

export async function getProcurement(u: AuthUser, id: number) {
  const f = procScope(u);
  const c = db();
  const r = (await c.query(`SELECT p.id FROM procurements p WHERE p.id = $${f.vals.length + 1} AND ${f.sql}`, [...f.vals, id])).rows[0];
  if (!r) throw notFound("procurement.not_found");
  const p = await loadProc(c, id);
  const bids = await bidsOf(c, id);
  const line = (await c.query("SELECT id, name_en, name_ar, name_fr, currency FROM budget_lines WHERE id = $1", [p.budget_line_id])).rows[0];
  const availability = await lineAvailability(c, p.budget_line_id);
  const commitments = (await c.query("SELECT id, ref, status, amount::float8 AS amount FROM commitments WHERE procurement_id = $1 ORDER BY id", [id])).rows;
  const names = async (uid: number | null) => uid ? (await c.query("SELECT username FROM users WHERE id = $1", [uid])).rows[0]?.username : null;
  let signatureValid: boolean | null = null;
  if (p.signature) signatureValid = await verifyDecision(c, p.decided_by, p.signed_payload, p.signature);
  const lowest = bids.find((b: any) => b.compliant && b.supplier_status === "ACTIVE");
  const { signature, signed_payload, ...rest } = p;
  return { ...rest, line, availability, commitments, signed: !!signature, signatureValid,
    bids: bids.map((b: any) => ({ ...b, lowest: lowest?.id === b.id, proposed: b.id === p.proposed_bid_id })),
    created_by_name: await names(p.created_by), proposed_by_name: await names(p.proposed_by), decided_by_name: await names(p.decided_by),
    actions: actionsFor(u, p), today: today() };
}
