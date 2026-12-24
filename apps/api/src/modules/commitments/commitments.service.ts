/**
 * FMIS 3 – Commitment control.
 *
 *  - A commitment is a contract or purchase order with a registered supplier. It reserves
 *    its full amount on the budget line as soon as it is raised, so the line cannot be
 *    promised twice (line_reserved() in migration 009).
 *  - At or above the visa threshold it needs the Financial Controller's visa (signed)
 *    before anything can be paid against it; below the threshold it is active at once.
 *  - Small purchases can be committed directly by the spending unit, within the DIRECT
 *    band of the PROCUREMENT_METHOD rule; anything larger comes from a procurement award.
 *  - Payment requests drawn on an active commitment consume it rather than reserving the
 *    line again, and skip the visa step: the visa was given on the commitment.
 *  - Closing a commitment releases what was not drawn. One that was never drawn on is
 *    cancelled instead.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { fxRate } from "../currency/currency.service.js";
import { lineAvailability, scopeFilter } from "../budget/budget.service.js";

export const OPEN_COMMITMENT = ["PENDING_VISA", "ACTIVE"];
const IN_APPROVAL = ["SUBMITTED", "AWAITING_VISA", "AWAITING_RTO", "AWAITING_HQ"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
export const isMoney = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const thisYear = () => new Date().getFullYear();

export type MethodBand = { upTo: number | null; method: string; minBids: number; minDays: number };

/** The procurement method an amount (in SYP) calls for, from the PROCUREMENT_METHOD rule. */
export async function methodFor(c: Db, amountSyp: number): Promise<MethodBand> {
  const r = await getRule("PROCUREMENT_METHOD", [], undefined, c);
  const bands: MethodBand[] = r?.bands ?? [{ upTo: null, method: "OPEN_TENDER", minBids: 1, minDays: 0 }];
  return bands.find(b => b.upTo === null || amountSyp <= b.upTo) ?? bands[bands.length - 1];
}

async function minReason(c: Db) { return (await getRule("REJECTION_REASON_MIN", [], undefined, c))?.chars ?? 10; }

/** Whether the commitment needs the Financial Controller's visa (same threshold as payment requests). */
async function needsVisa(c: Db, ministryId: string, amount: number, currency: string) {
  const t = (await getRule("VISA_THRESHOLD", [ministryId], undefined, c))?.amount ?? 0;
  return amount * (await fxRate(currency, undefined, c)) >= t;
}

export async function loadCommitment(c: Db, id: number, lock = false) {
  const k = (await c.query(`SELECT k.*, k.amount::float8 AS amount FROM commitments k WHERE k.id = $1 ${lock ? "FOR UPDATE" : ""}`, [id])).rows[0];
  if (!k) throw notFound("commitment.not_found");
  return k;
}

/** What is still available on a commitment for payment requests (excluding one request, when re-checking it). */
export async function commitmentRemaining(c: Db, id: number, excludeDoc = -1) {
  const r = (await c.query("SELECT k.amount::float8 AS amount, commitment_consumed(k.id, $2)::float8 AS consumed FROM commitments k WHERE k.id = $1", [id, excludeDoc])).rows[0];
  return money(r.amount - r.consumed);
}

/**
 * Raises a commitment: funds are checked and reserved on the line at once. Used for direct
 * commitments by a spending unit and, through `procurement`, for an award.
 */
export async function raiseCommitment(c: Db, u: AuthUser, input: { lineId: string; supplierId: number; description: string; amount: number; procurementId?: number; agencyId?: string | null; basis?: string }) {
  const line = (await c.query("SELECT * FROM budget_lines WHERE id = $1 FOR UPDATE", [input.lineId])).rows[0];
  if (!line) throw badRequest("commitment.line_not_found");
  const basis = input.basis ?? "RELEASED";
  if (!["RELEASED", "ALLOTMENT"].includes(basis)) throw badRequest("commitment.invalid_basis");
  if (line.year !== thisYear()) throw badRequest("commitment.line_not_this_year");
  const supplier = (await c.query("SELECT * FROM suppliers WHERE id = $1", [input.supplierId])).rows[0];
  if (!supplier) throw badRequest("commitment.supplier_not_found");
  if (supplier.status !== "ACTIVE") throw badRequest("commitment.supplier_suspended");
  const amount = money(input.amount);
  // drawn on an agency's sub-sub-warrant (FP 1.5.2): the agency must be under the unit and hold an allocation on the line
  const agency = input.agencyId ? await checkAgency(c, line, input.agencyId) : null;
  await assertNotFrozen(c, line, agency); // FP 2.5.1
  const avail = await lineAvailability(c, line.id, undefined, agency);
  // FP 4.3.7: a yearly contract is funded from the free balance of the year's allocation, not from what is released yet
  const free = basis === "ALLOTMENT" && !agency ? money(avail.allotment - avail.reserved - avail.held) : avail.available;
  if (free < amount) throw conflict(agency ? "commitment.insufficient_sub_warrant" : "commitment.insufficient_funds", { available: free, amount });
  const visa = await needsVisa(c, line.ministry_id, amount, line.currency);
  const seq = (await c.query("SELECT nextval('commitment_ref_seq') AS n")).rows[0].n;
  const ref = `CM-${thisYear()}-${String(seq).padStart(6, "0")}`;
  const status = visa ? "PENDING_VISA" : "ACTIVE";
  const k = (await c.query(
    `INSERT INTO commitments (ref, year, budget_line_id, spending_unit_id, ministry_id, supplier_id, procurement_id, description, amount, currency, status, created_by, agency_id, funding_basis)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [ref, thisYear(), line.id, line.spending_unit_id, line.ministry_id, supplier.id, input.procurementId ?? null, input.description.trim(), amount, line.currency, status, u.id, agency, basis])).rows[0];
  await audit(c, { actor: u.username, action: "commitment.raise", entity: "commitment", entityId: k.id,
    data: { ref, line: line.id, supplier: supplier.ref, amount, currency: line.currency, status, procurementId: input.procurementId, reservedFrom: free, agency, basis } });
  if (visa) {
    const fc = (await c.query("SELECT id FROM orgs WHERE kind = 'CONTROLLER' AND parent_id = $1", [line.ministry_id])).rows[0]?.id;
    await notify(c, { role: "FIN_CONTROLLER", orgId: fc, key: "commit.awaiting_visa", params: { ref, amount } });
  }
  return { id: k.id, ref, status, amount, visaRequired: visa };
}

/** The active freeze, if any, that stops a new commitment on this line (in this agency's name). */
export async function freezeFor(c: Db, line: any, agencyId: string | null) {
  return (await c.query(
    `SELECT f.*, u.username AS frozen_by_name FROM commitment_freezes f JOIN users u ON u.id = f.frozen_by
      WHERE f.lifted_at IS NULL AND f.ministry_id = $1 AND (f.fund IS NULL OR f.fund = $2) AND (f.programme IS NULL OR f.programme = $3)
        AND (f.economic IS NULL OR $4 LIKE f.economic || '%') AND (f.spending_unit_id IS NULL OR f.spending_unit_id = $5)
        AND (f.agency_id IS NULL OR f.agency_id = $6) ORDER BY f.id LIMIT 1`,
    [line.ministry_id, line.fund, line.programme, line.economic, line.spending_unit_id, agencyId])).rows[0] ?? null;
}
export async function assertNotFrozen(c: Db, line: any, agencyId: string | null) {
  const f = await freezeFor(c, line, agencyId);
  if (f) throw conflict("commitment.frozen", { freeze: f.id, reason: f.reason, by: f.frozen_by_name });
}

/** An agency spending may be drawn on: a subordinate unit of the line's spending unit with a sub-sub-warrant on the line. */
export async function checkAgency(c: Db, line: any, agencyId: string) {
  const a = (await c.query("SELECT id FROM orgs WHERE id = $1 AND parent_id = $2", [agencyId, line.spending_unit_id])).rows[0];
  if (!a) throw badRequest("funds.agency_not_under_unit");
  if (!(await c.query("SELECT 1 FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id WHERE x.budget_line_id = $1 AND s.tier = 3 AND s.recipient_id = $2 AND s.status = 'APPROVED'", [line.id, agencyId])).rows.length)
    throw badRequest("funds.no_sub_warrant");
  return agencyId;
}

export async function createCommitment(u: AuthUser, input: { budgetLineId: string; supplierId: number; description: string; amount: number; agencyId?: string | null; fundingBasis?: string }) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  if (!isMoney(input.amount)) throw badRequest("commitment.invalid_amount");
  if (!input.description || String(input.description).trim().length < 5) throw badRequest("commitment.description_required");
  return tx(async c => {
    const line = (await c.query("SELECT spending_unit_id, currency FROM budget_lines WHERE id = $1", [input.budgetLineId])).rows[0];
    if (!line || line.spending_unit_id !== u.orgId) throw badRequest("commitment.line_not_allowed");
    const band = await methodFor(c, Number(input.amount) * (await fxRate(line.currency, undefined, c)));
    if (band.method !== "DIRECT") throw badRequest("commitment.procurement_required", { method: band.method });
    return raiseCommitment(c, u, { lineId: input.budgetLineId, supplierId: Number(input.supplierId), description: input.description, amount: Number(input.amount), agencyId: input.agencyId ?? null, basis: input.fundingBasis });
  });
}

export async function decideVisa(u: AuthUser, id: number, input: { decision: "grant" | "refuse"; reason?: string }) {
  if (u.role !== "FIN_CONTROLLER") throw forbidden();
  if (!["grant", "refuse"].includes(input.decision)) throw badRequest("commitment.invalid_decision");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const k = await loadCommitment(c, id, true);
    const fcOf = (await c.query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.parent_id;
    if (fcOf !== k.ministry_id) throw forbidden();
    if (k.status !== "PENDING_VISA") throw conflict("commitment.not_pending");
    if (k.created_by === u.id) throw forbidden("document.segregation_of_duties");
    if (input.decision === "refuse") {
      const min = await minReason(c);
      if (reason.length < min) throw badRequest("commitment.reason_required", { min });
      await c.query("UPDATE commitments SET status = 'REFUSED', visa_by = $2, visa_at = now(), visa_reason = $3 WHERE id = $1", [id, u.id, reason]);
      if (k.procurement_id) { // the award falls; the procurement goes back for a new proposal
        await c.query("UPDATE procurements SET status = 'OPEN', proposed_bid_id = NULL, justification = NULL, proposed_by = NULL, decided_by = NULL, decided_at = NULL, signature = NULL, signed_payload = NULL, decision_reason = $2 WHERE id = $1", [k.procurement_id, reason]);
      }
      await audit(c, { actor: u.username, action: "commitment.visa_refuse", entity: "commitment", entityId: id, data: { ref: k.ref, reason, released: k.amount } });
      await notify(c, { userId: k.created_by, key: "commit.visa_refused", params: { ref: k.ref, reason } });
      return { status: "REFUSED" };
    }
    const sig = await signDecision(c, u.id, { type: "commitment_visa", commitmentId: id, ref: k.ref, line: k.budget_line_id, supplierId: k.supplier_id, amount: k.amount.toFixed(2), currency: k.currency });
    await c.query("UPDATE commitments SET status = 'ACTIVE', visa_by = $2, visa_at = now(), visa_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "commitment.visa_grant", entity: "commitment", entityId: id, data: { ref: k.ref, amount: k.amount, signature: sig.fingerprint } });
    await notify(c, { userId: k.created_by, key: "commit.visa_granted", params: { ref: k.ref } });
    // a purchase order is approved once its commitment has the visa: its lines may open a draft receipt in stores (FP 10.1.1)
    const { autoReceipt } = await import("../assets/stores.service.js");
    for (const po of (await c.query("SELECT id FROM purchase_orders WHERE commitment_id = $1", [id])).rows) await autoReceipt(c, po.id, u);
    if (k.procurement_id) {
      const p = (await c.query("SELECT created_by FROM procurements WHERE id = $1", [k.procurement_id])).rows[0];
      if (p && p.created_by !== k.created_by) await notify(c, { userId: p.created_by, key: "commit.visa_granted", params: { ref: k.ref } });
    }
    return { status: "ACTIVE" };
  });
}

/** Closes a commitment: the undrawn balance goes back to the line. Never drawn on → cancelled. */
export async function closeCommitment(u: AuthUser, id: number, input: { reason?: string }) {
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const k = await loadCommitment(c, id, true);
    if (!["SPENDING_UNIT", "MINISTRY_APPROVER"].includes(u.role)) throw forbidden();
    if (u.role === "SPENDING_UNIT" ? u.orgId !== k.spending_unit_id : u.orgId !== k.ministry_id) throw forbidden();
    if (!OPEN_COMMITMENT.includes(k.status)) throw conflict("commitment.not_open");
    const ct = (await c.query("SELECT ref FROM contracts WHERE commitment_id = $1", [id])).rows[0];
    if (ct) throw conflict("commitment.under_contract", { ref: ct.ref }); // closed through the contract
    const min = await minReason(c);
    if (reason.length < min) throw badRequest("commitment.reason_required", { min });
    const pending = (await c.query("SELECT ref FROM documents WHERE commitment_id = $1 AND status = ANY($2)", [id, IN_APPROVAL])).rows;
    if (pending.length) throw conflict("commitment.requests_in_approval", { refs: pending.map((d: any) => d.ref).join(", ") });
    const consumed = money((await c.query("SELECT commitment_consumed($1)::float8 AS v", [id])).rows[0].v);
    const status = consumed > 0 ? "CLOSED" : "CANCELLED";
    await c.query("UPDATE commitments SET status = $2, closed_by = $3, closed_at = now(), close_reason = $4 WHERE id = $1", [id, status, u.id, reason]);
    await audit(c, { actor: u.username, action: `commitment.${status === "CLOSED" ? "close" : "cancel"}`, entity: "commitment", entityId: id,
      data: { ref: k.ref, amount: k.amount, drawn: consumed, released: money(k.amount - consumed), reason } });
    return { status, drawn: consumed, released: money(k.amount - consumed) };
  });
}

/** Commitments the user may see, with what has been drawn, paid and what remains. The encumbrance report. */
export async function listCommitments(u: AuthUser, q: { status?: string; line?: string; supplier?: number } = {}) {
  const readers = ["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER", "PROCUREMENT_OFFICER", "REGIONAL_TREASURY", "TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"];
  if (!readers.includes(u.role)) throw forbidden();
  const scope = u.role === "PROCUREMENT_OFFICER" ? { sql: "k.ministry_id = $1", vals: [u.orgId] } : scopeFilter(u, "k", 1);
  const where = [scope.sql], vals: any[] = [...scope.vals];
  if (q.status === "open") where.push(`k.status IN ('PENDING_VISA','ACTIVE')`);
  else if (q.status) { vals.push(q.status); where.push(`k.status = $${vals.length}`); }
  if (q.line) { vals.push(q.line); where.push(`k.budget_line_id = $${vals.length}`); }
  if (q.supplier) { vals.push(Number(q.supplier)); where.push(`k.supplier_id = $${vals.length}`); }
  const rows = (await db().query(
    `SELECT k.id, k.ref, k.year, k.budget_line_id, k.spending_unit_id, k.ministry_id, k.description, k.amount::float8 AS amount, k.currency, k.status,
            k.created_at, k.visa_at, k.visa_reason, k.closed_at, k.close_reason, k.signature IS NOT NULL AS signed, k.created_by, k.supplier_id,
            s.ref AS supplier_ref, s.name AS supplier_name, s.iban AS supplier_iban, s.status AS supplier_status,
            p.ref AS procurement_ref, k.procurement_id,
            b.name_en AS line_en, b.name_ar AS line_ar, b.name_fr AS line_fr,
            commitment_consumed(k.id)::float8 AS drawn,
            COALESCE((SELECT SUM(po.amount) FROM payment_orders po JOIN documents d ON d.id = po.document_id WHERE d.commitment_id = k.id AND po.status = 'SETTLED'), 0)::float8 AS paid,
            cu.username AS created_by_name, vu.username AS visa_by_name,
            (SELECT ct.id FROM contracts ct WHERE ct.commitment_id = k.id) AS contract_id, (SELECT ct.ref FROM contracts ct WHERE ct.commitment_id = k.id) AS contract_ref
       FROM commitments k JOIN suppliers s ON s.id = k.supplier_id JOIN budget_lines b ON b.id = k.budget_line_id
       LEFT JOIN procurements p ON p.id = k.procurement_id JOIN users cu ON cu.id = k.created_by LEFT JOIN users vu ON vu.id = k.visa_by
      WHERE ${where.join(" AND ")} ORDER BY k.id DESC LIMIT 500`, vals)).rows;
  const fcMinistry = u.role === "FIN_CONTROLLER" ? (await db().query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.parent_id : null;
  return rows.map((k: any) => {
    const open = OPEN_COMMITMENT.includes(k.status);
    const actions: string[] = [];
    if (k.status === "PENDING_VISA" && u.role === "FIN_CONTROLLER" && fcMinistry === k.ministry_id && k.created_by !== u.id) actions.push("grant", "refuse");
    if (open && !k.contract_id && ((u.role === "SPENDING_UNIT" && u.orgId === k.spending_unit_id) || (u.role === "MINISTRY_APPROVER" && u.orgId === k.ministry_id))) actions.push("close");
    if (k.status === "ACTIVE" && !k.contract_id && u.role === "SPENDING_UNIT" && u.orgId === k.spending_unit_id && k.supplier_status === "ACTIVE" && k.amount - k.drawn > 0) actions.push("draw");
    const { created_by, ...rest } = k;
    return { ...rest, remaining: open ? money(k.amount - k.drawn) : 0, actions };
  });
}

export async function getCommitment(u: AuthUser, id: number) {
  const k = (await listCommitments(u)).find((x: any) => x.id === id);
  if (!k) throw notFound("commitment.not_found");
  const c = db();
  const docs = (await c.query(
    `SELECT d.id, d.ref, d.status, d.amount::float8 AS amount, d.description, d.updated_at,
            (SELECT po.status FROM payment_orders po WHERE po.document_id = d.id ORDER BY po.id DESC LIMIT 1) AS payment_status
       FROM documents d WHERE d.commitment_id = $1 ORDER BY d.id`, [id])).rows;
  let signatureValid: boolean | null = null;
  const raw = (await c.query("SELECT visa_by, signature, signed_payload, amount::float8 AS amount FROM commitments WHERE id = $1", [id])).rows[0];
  if (raw.signature) signatureValid = (await verifyDecision(c, raw.visa_by, raw.signed_payload, raw.signature)) && JSON.parse(raw.signed_payload).amount === raw.amount.toFixed(2);
  return { ...k, documents: docs, signatureValid };
}
