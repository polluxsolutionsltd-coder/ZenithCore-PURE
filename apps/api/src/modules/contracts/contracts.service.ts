/**
 * GRP 5 – Contract management (first version).
 *
 *  - Register: the ministry's procurement officer registers a contract on an active
 *    commitment (usually the one raised by a procurement award): kind, signature and
 *    start/end dates, a milestone schedule that adds up to the commitment, and the terms
 *    for an advance, retention and a performance guarantee (limits in CONTRACT_MANAGEMENT).
 *  - Guarantees (performance, advance, warranty) are recorded with issuer, number, amount
 *    and expiry; they are released only when nothing is left for them to cover.
 *  - The spending unit accepts each milestone (signed acceptance certificate). Payment
 *    requests are raised from the contract only: the advance (needs a valid advance
 *    guarantee), each accepted milestone net of retention and advance recovery, and the
 *    release of retention (after the defects period, or early against a warranty
 *    guarantee). Every payment needs a valid performance guarantee when the contract
 *    calls for one. The requests then follow the normal approval chain, drawn on the
 *    commitment.
 *  - Variations of amount and time are proposed by the procurement officer and approved
 *    by the ministry (signed, by someone else). Increases are limited cumulatively to a
 *    share of the original amount; beyond it a new procurement (or the financier's prior
 *    review) is needed. An approved change moves the commitment and the schedule together.
 *  - Alerts: guarantees about to lapse, milestones overdue, contracts past their end date;
 *    sent to the procurement officers once a day.
 *  - Closure records the supplier's performance (quality, time, compliance); termination
 *    is signed by the ministry, cancels what is left and releases the undrawn commitment.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { lineAvailability, scopeFilter } from "../budget/budget.service.js";
import { createDocument } from "../documents/documents.service.js";
import { raiseCommitment } from "../commitments/commitments.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const cents = (n: any) => Math.round(Number(n) * 100);
const isAmount = (n: any, allowNegative = false) => Number.isFinite(Number(n)) && (allowNegative ? Number(n) !== 0 : Number(n) > 0) && Math.round(Number(n) * 100) === Number(n) * 100;
const today = () => new Date().toISOString().slice(0, 10);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const asDate = (d: any) => d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null;
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export const CONTRACT_KINDS = ["GOODS", "WORKS", "SERVICES", "CONSULTING"];
/** FP 4.3.7: how a contract is funded – from the current sub-warrant, from the year's planned allocation, or over several years. */
export const FUNDING_TYPES = ["CURRENT", "YEARLY", "LONG_TERM"];
const READERS = ["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER", "PROCUREMENT_OFFICER", "REGIONAL_TREASURY", "TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"];
const OPEN = ["ACTIVE", "COMPLETED"];
const IN_APPROVAL = ["DRAFT", "SUBMITTED", "AWAITING_VISA", "AWAITING_RTO", "AWAITING_HQ"];
/** A payment request that was rejected no longer counts against the contract. */
const LIVE = `d.status <> 'REJECTED'`;
const SETTLED = `EXISTS (SELECT 1 FROM payment_orders po WHERE po.document_id = d.id AND po.status = 'SETTLED')`;

type Settings = { variationLimitPct: number; maxAdvancePct: number; maxRetentionPct: number; maxPerformancePct: number; guaranteeWarningDays: number };
async function settings(c: Db): Promise<Settings> {
  return { variationLimitPct: 15, maxAdvancePct: 20, maxRetentionPct: 10, maxPerformancePct: 10, guaranteeWarningDays: 30, ...((await getRule("CONTRACT_MANAGEMENT", [], undefined, c)) ?? {}) };
}
async function minReason(c: Db) { return (await getRule("REJECTION_REASON_MIN", [], undefined, c))?.chars ?? 10; }

function scope(u: AuthUser, start: number) {
  return u.role === "PROCUREMENT_OFFICER" ? { sql: `ct.ministry_id = $${start}`, vals: [u.orgId] } : scopeFilter(u, "ct", start);
}

async function loadContract(c: Db, id: number, lock = false) {
  const ct = (await c.query(
    `SELECT ct.*, ct.original_amount::float8 AS original_amount, ct.advance_pct::float8 AS advance_pct, ct.retention_pct::float8 AS retention_pct,
            ct.performance_pct::float8 AS performance_pct, (SELECT k.year FROM commitments k WHERE k.id = ct.commitment_id) AS commitment_year
       FROM contracts ct WHERE ct.id = $1 ${lock ? "FOR UPDATE OF ct" : ""}`, [id])).rows[0];
  if (!ct) throw notFound("contract.not_found");
  for (const k of ["signed_on", "start_date", "end_date", "completed_on"]) ct[k] = asDate(ct[k]);
  return ct;
}

/** Everything the money side of a contract depends on, computed from the database. */
async function figures(c: Db, ct: any) {
  const milestones = (await c.query(
    `SELECT m.*, m.amount::float8 AS amount FROM contract_milestones m WHERE m.contract_id = $1 ORDER BY m.seq`, [ct.id])).rows
    .map((m: any) => ({ ...m, due_date: asDate(m.due_date), accepted_on: asDate(m.accepted_on) }));
  const payments = (await c.query(
    `SELECT p.id, p.kind, p.milestone_id, p.gross::float8 AS gross, p.retention::float8 AS retention, p.advance_recovery::float8 AS advance_recovery,
            p.net::float8 AS net, p.document_id, p.created_at, d.ref AS document_ref, d.status AS document_status,
            ${LIVE} AS live, ${SETTLED} AS paid
       FROM contract_payments p JOIN documents d ON d.id = p.document_id WHERE p.contract_id = $1 ORDER BY p.id`, [ct.id])).rows;
  const live = payments.filter((p: any) => p.live);
  const variationTotal = money((await c.query(
    "SELECT COALESCE(SUM(amount_change), 0)::float8 AS v FROM contract_variations WHERE contract_id = $1 AND status = 'APPROVED'", [ct.id])).rows[0].v);
  const increases = money((await c.query(
    "SELECT COALESCE(SUM(amount_change), 0)::float8 AS v FROM contract_variations WHERE contract_id = $1 AND status = 'APPROVED' AND amount_change > 0", [ct.id])).rows[0].v);
  const guarantees = (await c.query(
    "SELECT g.*, g.amount::float8 AS amount FROM contract_guarantees g WHERE g.contract_id = $1 ORDER BY g.id", [ct.id])).rows
    .map((g: any) => ({ ...g, expiry: asDate(g.expiry) }));
  const sum = (rows: any[], f: string) => money(rows.reduce((a, r) => a + Number(r[f]), 0));
  const current = money(ct.original_amount + variationTotal);
  const advanceAmount = money(ct.original_amount * ct.advance_pct / 100);
  const advancePaid = sum(live.filter((p: any) => p.kind === "ADVANCE"), "net");
  const advanceRecovered = sum(live.filter((p: any) => p.kind === "MILESTONE"), "advance_recovery");
  const retentionHeld = money(sum(live.filter((p: any) => p.kind === "MILESTONE"), "retention") - sum(live.filter((p: any) => p.kind === "RETENTION"), "gross"));
  const accepted = sum(milestones.filter((m: any) => m.status === "ACCEPTED"), "amount");
  return {
    milestones, payments, guarantees, current, variationTotal, increases, advanceAmount, advancePaid, advanceRecovered,
    advanceOutstanding: money(advancePaid - advanceRecovered), retentionHeld, accepted,
    invoiced: sum(live, "net"), paid: sum(payments.filter((p: any) => p.paid), "net"),
    progressPct: current > 0 ? Math.round(accepted / current * 1000) / 10 : 0,
    liveFor: (milestoneId: number) => live.find((p: any) => p.kind === "MILESTONE" && p.milestone_id === milestoneId),
    live,
  };
}
type Figures = Awaited<ReturnType<typeof figures>>;

function validGuarantee(f: Figures, kind: string, amount: number) {
  return f.guarantees.find((g: any) => g.kind === kind && g.status === "VALID" && g.amount + 0.001 >= amount && g.expiry >= today());
}

/** The split of a milestone payment: retention kept back and advance recovered. */
function milestoneSplit(ct: any, f: Figures, m: any) {
  const retention = money(m.amount * ct.retention_pct / 100);
  const others = f.milestones.filter((x: any) => x.id !== m.id && x.status !== "CANCELLED" && !f.liveFor(x.id));
  const recovery = others.length === 0 ? f.advanceOutstanding
    : Math.min(f.advanceOutstanding, money(f.advancePaid * m.amount / (f.current || 1)));
  return { gross: m.amount, retention, advanceRecovery: money(recovery), net: money(m.amount - retention - recovery) };
}

/** The checks a payment of the given kind must pass. Shown on the contract page and enforced. */
async function paymentChecks(c: Db, ct: any, f: Figures, kind: string, m?: any) {
  const k = (await c.query("SELECT k.status, s.status AS supplier_status FROM commitments k JOIN suppliers s ON s.id = k.supplier_id WHERE k.id = $1", [ct.commitment_id])).rows[0];
  const checks: { key: string; ok: boolean; params?: any }[] = [
    { key: "ct.check_open", ok: OPEN.includes(ct.status) },
    { key: "ct.check_commitment", ok: k.status === "ACTIVE" },
    { key: "ct.check_supplier", ok: k.supplier_status === "ACTIVE" },
  ];
  if (ct.performance_pct > 0) {
    const need = money(f.current * ct.performance_pct / 100);
    checks.push({ key: "ct.check_performance_guarantee", ok: !!validGuarantee(f, "PERFORMANCE", need), params: { amount: need } });
  }
  if (kind === "ADVANCE") {
    checks.push({ key: "ct.check_advance_terms", ok: f.advanceAmount > 0 && f.advancePaid === 0, params: { amount: f.advanceAmount } });
    checks.push({ key: "ct.check_advance_guarantee", ok: !!validGuarantee(f, "ADVANCE", f.advanceAmount), params: { amount: f.advanceAmount } });
  }
  if (kind === "MILESTONE" && m) {
    checks.push({ key: "ct.check_accepted", ok: m.status === "ACCEPTED", params: { seq: m.seq } });
    checks.push({ key: "ct.check_not_invoiced", ok: !f.liveFor(m.id), params: { seq: m.seq } });
  }
  if (kind === "RETENTION") {
    const allDone = f.milestones.every((x: any) => x.status === "CANCELLED" || (x.status === "ACCEPTED" && f.liveFor(x.id)?.paid));
    const pending = f.live.some((p: any) => p.kind === "RETENTION" && !p.paid);
    const defectsEnd = ct.completed_on ? addDays(ct.completed_on, ct.defects_days) : null;
    const warranty = !!validGuarantee(f, "WARRANTY", f.retentionHeld);
    checks.push({ key: "ct.check_retention_held", ok: f.retentionHeld > 0 && !pending, params: { amount: f.retentionHeld } });
    checks.push({ key: "ct.check_all_paid", ok: allDone });
    checks.push({ key: "ct.check_defects", ok: (!!defectsEnd && today() >= defectsEnd) || warranty, params: { date: defectsEnd, warranty } });
  }
  return checks;
}

/* ---------------- Register ---------------- */

type MilestoneInput = { description: string; dueDate: string; amount: number };
export async function createContract(u: AuthUser, input: {
  commitmentId: number; title?: string; kind: string; signedOn: string; startDate: string; endDate: string;
  advancePct?: number; retentionPct?: number; performancePct?: number; defectsDays?: number; milestones: MilestoneInput[];
  fundingType?: string; laterYears?: { year: number; amount: number }[];
}) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  if (!CONTRACT_KINDS.includes(input.kind)) throw badRequest("contract.invalid_kind");
  if (input.fundingType !== undefined && !FUNDING_TYPES.includes(input.fundingType)) throw badRequest("contract.invalid_funding_type");
  for (const d of ["signedOn", "startDate", "endDate"] as const) if (!isDate(input[d])) throw badRequest("contract.invalid_date", { field: d });
  if (!(input.signedOn <= input.startDate && input.startDate <= input.endDate)) throw badRequest("contract.dates_order");
  const ms = Array.isArray(input.milestones) ? input.milestones : [];
  if (!ms.length || ms.length > 50) throw badRequest("contract.milestones_required");
  ms.forEach((m, i) => {
    if (!m || String(m.description ?? "").trim().length < 3) throw badRequest("contract.milestone_description", { row: i + 1 });
    if (!isDate(m.dueDate) || m.dueDate < input.startDate || m.dueDate > input.endDate) throw badRequest("contract.milestone_date", { row: i + 1 });
    if (!isAmount(m.amount)) throw badRequest("contract.milestone_amount", { row: i + 1 });
  });
  const pct = (v: any) => v === undefined || v === null || v === "" ? 0 : Number(v);
  const advancePct = pct(input.advancePct), retentionPct = pct(input.retentionPct), performancePct = pct(input.performancePct);
  const defectsDays = Number(input.defectsDays ?? 0);
  if (!Number.isInteger(defectsDays) || defectsDays < 0 || defectsDays > 1095) throw badRequest("contract.invalid_defects_days");
  return tx(async c => {
    const s = await settings(c);
    for (const [v, max, field] of [[advancePct, s.maxAdvancePct, "advancePct"], [retentionPct, s.maxRetentionPct, "retentionPct"], [performancePct, s.maxPerformancePct, "performancePct"]] as const) {
      if (!Number.isFinite(v) || v < 0 || v > max) throw badRequest("contract.pct_out_of_range", { field, max });
    }
    const k = (await c.query("SELECT k.*, k.amount::float8 AS amount FROM commitments k WHERE k.id = $1 FOR UPDATE", [Number(input.commitmentId)])).rows[0];
    if (!k) throw badRequest("contract.commitment_not_found");
    if (k.ministry_id !== u.orgId) throw forbidden();
    if (k.status !== "ACTIVE") throw conflict("contract.commitment_not_active", { ref: k.ref });
    if ((await c.query("SELECT 1 FROM contracts WHERE commitment_id = $1", [k.id])).rows.length) throw conflict("contract.already_registered", { ref: k.ref });
    const drawn = Number((await c.query("SELECT commitment_consumed($1)::float8 AS v", [k.id])).rows[0].v);
    if (drawn > 0) throw conflict("contract.commitment_drawn", { ref: k.ref });
    // FP 4.3.7: the funding type decides what the contract may be funded from and how long it may run
    const yearEnd = `${k.year}-12-31`;
    // not stated: a contract running past the year is long term, otherwise it follows how its commitment was funded
    const fundingType = input.fundingType ?? (input.endDate > yearEnd ? "LONG_TERM" : k.funding_basis === "ALLOTMENT" ? "YEARLY" : "CURRENT");
    const later = Array.isArray(input.laterYears) ? input.laterYears.map(y => ({ year: Number(y?.year), amount: money(y?.amount) })) : [];
    if (fundingType === "LONG_TERM") {
      if (input.endDate <= yearEnd) throw badRequest("contract.long_term_one_year");
      // the later years' budgets that will fund it (none when this year's commitment covers the whole value)
      if (later.some((y, i) => !Number.isInteger(y.year) || y.year <= k.year || !(y.amount > 0) || later.findIndex(z => z.year === y.year) !== i)) throw badRequest("contract.invalid_later_years");
    } else {
      if (input.endDate > yearEnd) throw badRequest("contract.needs_long_term", { yearEnd });
      if (later.length) throw badRequest("contract.invalid_later_years");
      if (fundingType === "CURRENT") {
        // funded from the sub-warrant now available: the commitment must have been reserved against released funds, and still be covered
        if (k.funding_basis !== "RELEASED") throw conflict("contract.current_needs_release", { ref: k.ref });
        const a = await lineAvailability(c, k.budget_line_id, undefined, k.agency_id);
        if (a.available < 0) throw conflict("contract.current_needs_release", { ref: k.ref });
      }
    }
    const totalValue = money(k.amount + later.reduce((t, y) => t + y.amount, 0));
    const total = ms.reduce((a, m) => a + cents(m.amount), 0);
    if (total !== cents(totalValue)) throw badRequest("contract.milestones_total", { total: total / 100, amount: totalValue });
    const seq = (await c.query("SELECT nextval('contract_ref_seq') AS n")).rows[0].n;
    const ref = `CT-${new Date().getFullYear()}-${String(seq).padStart(6, "0")}`;
    const title = String(input.title ?? "").trim() || k.description;
    const ct = (await c.query(
      `INSERT INTO contracts (ref, commitment_id, procurement_id, supplier_id, ministry_id, spending_unit_id, title, kind, signed_on, start_date, end_date,
                             original_amount, currency, advance_pct, retention_pct, performance_pct, defects_days, created_by, funding_type, total_value)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$12) RETURNING id`,
      [ref, k.id, k.procurement_id, k.supplier_id, k.ministry_id, k.spending_unit_id, title, input.kind, input.signedOn, input.startDate, input.endDate,
       totalValue, k.currency, advancePct, retentionPct, performancePct, defectsDays, u.id, fundingType])).rows[0];
    await c.query("INSERT INTO contract_years (contract_id, year, amount) VALUES ($1,$2,$3)", [ct.id, k.year, k.amount]);
    for (const y of later) await c.query("INSERT INTO contract_years (contract_id, year, amount) VALUES ($1,$2,$3)", [ct.id, y.year, y.amount]);
    for (const [i, m] of ms.entries()) {
      await c.query("INSERT INTO contract_milestones (contract_id, seq, description, due_date, amount) VALUES ($1,$2,$3,$4,$5)",
        [ct.id, i + 1, m.description.trim(), m.dueDate, money(m.amount)]);
    }
    await audit(c, { actor: u.username, action: "contract.register", entity: "contract", entityId: ct.id,
      data: { ref, commitment: k.ref, amount: k.amount, totalValue, fundingType, laterYears: later, currency: k.currency, kind: input.kind, milestones: ms.length, advancePct, retentionPct, performancePct, endDate: input.endDate } });
    await notify(c, { role: "SPENDING_UNIT", orgId: k.spending_unit_id, key: "contract.registered", params: { contractId: ct.id, ref, title } });
    return { id: ct.id, ref };
  });
}

/* ---------------- Guarantees ---------------- */

export async function recordGuarantee(u: AuthUser, id: number, input: { kind: string; issuer: string; number: string; amount: number; expiry: string; note?: string }) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  if (!["PERFORMANCE", "ADVANCE", "WARRANTY"].includes(input.kind)) throw badRequest("contract.invalid_guarantee_kind");
  if (String(input.issuer ?? "").trim().length < 3 || String(input.number ?? "").trim().length < 2) throw badRequest("contract.guarantee_details");
  if (!isAmount(input.amount)) throw badRequest("contract.invalid_amount");
  if (!isDate(input.expiry) || input.expiry < today()) throw badRequest("contract.guarantee_expiry");
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    if (!OPEN.includes(ct.status)) throw conflict("contract.not_open");
    const dup = (await c.query("SELECT 1 FROM contract_guarantees WHERE contract_id = $1 AND kind = $2 AND number = $3", [id, input.kind, input.number.trim()])).rows.length;
    if (dup) throw conflict("contract.guarantee_duplicate");
    const g = (await c.query(
      "INSERT INTO contract_guarantees (contract_id, kind, issuer, number, amount, expiry, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [id, input.kind, input.issuer.trim(), input.number.trim(), money(input.amount), input.expiry, (input.note ?? "").trim() || null, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "contract.guarantee_record", entity: "contract", entityId: id,
      data: { ref: ct.ref, kind: input.kind, issuer: input.issuer.trim(), number: input.number.trim(), amount: money(input.amount), expiry: input.expiry } });
    return { id: g.id };
  });
}

export async function releaseGuarantee(u: AuthUser, id: number, guaranteeId: number) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    const f = await figures(c, ct);
    const g = f.guarantees.find((x: any) => x.id === guaranteeId);
    if (!g) throw notFound("contract.guarantee_not_found");
    if (g.status !== "VALID") throw conflict("contract.guarantee_not_valid");
    const stillNeeded =
      g.kind === "ADVANCE" ? f.advanceOutstanding > 0 :
      g.kind === "PERFORMANCE" ? ct.status === "ACTIVE" :
      /* WARRANTY */ f.retentionHeld > 0 && !(ct.completed_on && today() >= addDays(ct.completed_on, ct.defects_days));
    if (stillNeeded) throw conflict("contract.guarantee_still_needed", { kind: g.kind });
    await c.query("UPDATE contract_guarantees SET status = 'RELEASED', released_by = $2, released_at = now() WHERE id = $1", [g.id, u.id]);
    await audit(c, { actor: u.username, action: "contract.guarantee_release", entity: "contract", entityId: id, data: { ref: ct.ref, kind: g.kind, number: g.number, amount: g.amount } });
    return { status: "RELEASED" };
  });
}

/* ---------------- Acceptance and payment ---------------- */

async function refreshCompletion(c: Db, ct: any) {
  const left = (await c.query("SELECT COUNT(*)::int AS n FROM contract_milestones WHERE contract_id = $1 AND status = 'PENDING'", [ct.id])).rows[0].n;
  if (left === 0 && ct.status === "ACTIVE") {
    await c.query("UPDATE contracts SET status = 'COMPLETED', completed_on = $2 WHERE id = $1", [ct.id, today()]);
    return "COMPLETED";
  }
  if (left > 0 && ct.status === "COMPLETED") {
    await c.query("UPDATE contracts SET status = 'ACTIVE', completed_on = NULL WHERE id = $1", [ct.id]);
    return "ACTIVE";
  }
  return ct.status;
}

export async function acceptMilestone(u: AuthUser, id: number, milestoneId: number, input: { note?: string }) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  const note = (input.note ?? "").trim();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.spending_unit_id !== u.orgId) throw forbidden();
    if (ct.status !== "ACTIVE") throw conflict("contract.not_active");
    const m = (await c.query("SELECT *, amount::float8 AS amount FROM contract_milestones WHERE id = $1 AND contract_id = $2 FOR UPDATE", [milestoneId, id])).rows[0];
    if (!m) throw notFound("contract.milestone_not_found");
    if (m.status !== "PENDING") throw conflict("contract.milestone_not_pending");
    if (note.length < 5) throw badRequest("contract.acceptance_note_required");
    const sig = await signDecision(c, u.id, { type: "contract_acceptance", contractId: id, ref: ct.ref, milestoneId, seq: m.seq, amount: m.amount.toFixed(2), currency: ct.currency, note });
    await c.query("UPDATE contract_milestones SET status = 'ACCEPTED', accepted_by = $2, accepted_at = now(), accepted_on = $3, acceptance_note = $4, signature = $5, signed_payload = $6 WHERE id = $1",
      [milestoneId, u.id, today(), note, sig.signature, sig.payload]);
    const status = await refreshCompletion(c, ct);
    await audit(c, { actor: u.username, action: "contract.milestone_accept", entity: "contract", entityId: id,
      data: { ref: ct.ref, seq: m.seq, amount: m.amount, signature: sig.fingerprint, contractStatus: status } });
    await notify(c, { role: "PROCUREMENT_OFFICER", orgId: ct.ministry_id, key: "contract.milestone_accepted", params: { contractId: ct.id, ref: ct.ref, seq: m.seq } });
    return { status: "ACCEPTED", contractStatus: status };
  });
}

/** Raises a payment request from the contract: the advance, an accepted milestone, or the release of retention. */
export async function raisePayment(u: AuthUser, id: number, input: { kind: string; milestoneId?: number }) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  if (!["ADVANCE", "MILESTONE", "RETENTION"].includes(input.kind)) throw badRequest("contract.invalid_payment_kind");
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.spending_unit_id !== u.orgId) throw forbidden();
    const f = await figures(c, ct);
    let m: any = null;
    if (input.kind === "MILESTONE") {
      m = f.milestones.find((x: any) => x.id === Number(input.milestoneId));
      if (!m) throw notFound("contract.milestone_not_found");
    }
    const checks = await paymentChecks(c, ct, f, input.kind, m);
    const failed = checks.filter(x => !x.ok).map(x => x.key);
    if (failed.length) throw conflict("contract.checks_failed", { failed: failed.join(", ") });
    const split = input.kind === "ADVANCE" ? { gross: f.advanceAmount, retention: 0, advanceRecovery: 0, net: f.advanceAmount }
      : input.kind === "RETENTION" ? { gross: f.retentionHeld, retention: 0, advanceRecovery: 0, net: f.retentionHeld }
      : milestoneSplit(ct, f, m);
    if (!(split.net > 0)) throw conflict("contract.nothing_to_pay");
    const what = input.kind === "ADVANCE" ? `advance ${ct.advance_pct}%` : input.kind === "RETENTION" ? "retention release" : `milestone ${m.seq}: ${m.description}`;
    const doc = await createDocument(u, { commitmentId: ct.commitment_id, amount: split.net, description: `${ct.ref} – ${what}` }, { c, viaContract: true });
    await c.query(
      "INSERT INTO contract_payments (contract_id, kind, milestone_id, gross, retention, advance_recovery, net, document_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [id, input.kind, m?.id ?? null, split.gross, split.retention, split.advanceRecovery, split.net, doc.id, u.id]);
    await audit(c, { actor: u.username, action: "contract.payment_raise", entity: "contract", entityId: id,
      data: { ref: ct.ref, kind: input.kind, seq: m?.seq, document: doc.ref, ...split } });
    return { documentId: doc.id, documentRef: doc.ref, ...split };
  });
}

/* ---------------- Variations ---------------- */

export async function proposeVariation(u: AuthUser, id: number, input: {
  amountChange?: number; newEndDate?: string; milestoneId?: number; newMilestoneDescription?: string; newMilestoneDue?: string; reason: string;
}) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  const change = input.amountChange === undefined || input.amountChange === null || (input.amountChange as any) === "" ? 0 : Number(input.amountChange);
  if (change !== 0 && !isAmount(change, true)) throw badRequest("contract.invalid_amount");
  if (input.newEndDate && !isDate(input.newEndDate)) throw badRequest("contract.invalid_date", { field: "newEndDate" });
  if (change === 0 && !input.newEndDate) throw badRequest("contract.variation_empty");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    if (!OPEN.includes(ct.status)) throw conflict("contract.not_open");
    if (reason.length < await minReason(c)) throw badRequest("contract.reason_required", { min: await minReason(c) });
    if ((await c.query("SELECT 1 FROM contract_variations WHERE contract_id = $1 AND status = 'PROPOSED'", [id])).rows.length) throw conflict("contract.variation_pending");
    const newEnd = input.newEndDate || null;
    if (newEnd && newEnd <= ct.end_date) throw badRequest("contract.end_date_not_later", { current: ct.end_date });
    const f = await figures(c, ct);
    let milestoneId: number | null = null, desc: string | null = null, due: string | null = null;
    if (change !== 0) {
      if (input.milestoneId) {
        const m = f.milestones.find((x: any) => x.id === Number(input.milestoneId));
        if (!m || m.status !== "PENDING") throw badRequest("contract.milestone_not_pending");
        if (change < 0 && m.amount + change < 0) throw badRequest("contract.reduction_exceeds_milestone", { amount: m.amount });
        milestoneId = m.id;
      } else if (change > 0) {
        desc = String(input.newMilestoneDescription ?? "").trim();
        due = input.newMilestoneDue ?? null;
        if (desc.length < 3) throw badRequest("contract.milestone_description", { row: 0 });
        if (!isDate(due) || due! < ct.start_date || due! > (newEnd ?? ct.end_date)) throw badRequest("contract.milestone_date", { row: 0 });
      } else throw badRequest("contract.reduction_needs_milestone");
    }
    const s = await settings(c);
    if (change > 0 && f.increases + change > ct.original_amount * s.variationLimitPct / 100 + 0.001) {
      throw conflict("contract.variation_over_limit", { limitPct: s.variationLimitPct, cumulative: money(f.increases + change), limit: money(ct.original_amount * s.variationLimitPct / 100) });
    }
    const seq = (await c.query("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM contract_variations WHERE contract_id = $1", [id])).rows[0].n;
    const v = (await c.query(
      `INSERT INTO contract_variations (contract_id, seq, amount_change, new_end_date, milestone_id, new_milestone_description, new_milestone_due, reason, proposed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [id, seq, money(change), newEnd, milestoneId, desc, due, reason, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "contract.variation_propose", entity: "contract", entityId: id, data: { ref: ct.ref, seq, amountChange: money(change), newEndDate: newEnd, reason } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: ct.ministry_id, key: "contract.variation_proposed", params: { contractId: ct.id, ref: ct.ref, seq } });
    return { id: v.id, seq };
  });
}

export async function decideVariation(u: AuthUser, id: number, variationId: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!["approve", "reject"].includes(input.decision)) throw badRequest("contract.invalid_decision");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    const v = (await c.query("SELECT *, amount_change::float8 AS amount_change FROM contract_variations WHERE id = $1 AND contract_id = $2 FOR UPDATE", [variationId, id])).rows[0];
    if (!v) throw notFound("contract.variation_not_found");
    if (v.status !== "PROPOSED") throw conflict("contract.variation_not_pending");
    if (v.proposed_by === u.id) throw forbidden("document.segregation_of_duties");
    if (input.decision === "reject") {
      if (reason.length < await minReason(c)) throw badRequest("contract.reason_required", { min: await minReason(c) });
      await c.query("UPDATE contract_variations SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [variationId, u.id, reason]);
      await audit(c, { actor: u.username, action: "contract.variation_reject", entity: "contract", entityId: id, data: { ref: ct.ref, seq: v.seq, reason } });
      await notify(c, { userId: v.proposed_by, key: "contract.variation_rejected", params: { contractId: ct.id, ref: ct.ref, seq: v.seq, reason } });
      return { status: "REJECTED" };
    }
    if (!OPEN.includes(ct.status)) throw conflict("contract.not_open");
    const f = await figures(c, ct);
    const s = await settings(c);
    const change = v.amount_change;
    if (change > 0 && f.increases + change > ct.original_amount * s.variationLimitPct / 100 + 0.001) {
      throw conflict("contract.variation_over_limit", { limitPct: s.variationLimitPct, cumulative: money(f.increases + change), limit: money(ct.original_amount * s.variationLimitPct / 100) });
    }
    const k = (await c.query("SELECT k.*, k.amount::float8 AS amount FROM commitments k WHERE k.id = $1 FOR UPDATE", [ct.commitment_id])).rows[0];
    if (k.status !== "ACTIVE") throw conflict("contract.commitment_not_active", { ref: k.ref });
    if (change > 0) {
      await c.query("SELECT 1 FROM budget_lines WHERE id = $1 FOR UPDATE", [k.budget_line_id]);
      const avail = await lineAvailability(c, k.budget_line_id);
      if (avail.available < change) throw conflict("commitment.insufficient_funds", { available: avail.available, amount: change });
    }
    if (change < 0) {
      const consumed = Number((await c.query("SELECT commitment_consumed($1)::float8 AS v", [k.id])).rows[0].v);
      if (k.amount + change < consumed) throw conflict("contract.below_drawn", { drawn: consumed });
    }
    if (change !== 0) {
      if (v.milestone_id) {
        const m = (await c.query("SELECT *, amount::float8 AS amount FROM contract_milestones WHERE id = $1 FOR UPDATE", [v.milestone_id])).rows[0];
        if (m.status !== "PENDING" || m.amount + change < 0) throw conflict("contract.milestone_not_pending");
        const amount = money(m.amount + change);
        await c.query("UPDATE contract_milestones SET amount = $2, status = $3 WHERE id = $1", [m.id, amount, amount === 0 ? "CANCELLED" : "PENDING"]);
      } else {
        const seq = (await c.query("SELECT MAX(seq) + 1 AS n FROM contract_milestones WHERE contract_id = $1", [id])).rows[0].n;
        await c.query("INSERT INTO contract_milestones (contract_id, seq, description, due_date, amount, added_by_variation) VALUES ($1,$2,$3,$4,$5,$6)",
          [id, seq, v.new_milestone_description, v.new_milestone_due, change, variationId]);
      }
      await c.query("UPDATE commitments SET amount = amount + $2 WHERE id = $1", [k.id, change]);
    }
    if (v.new_end_date) await c.query("UPDATE contracts SET end_date = $2 WHERE id = $1", [id, v.new_end_date]);
    const newAmount = money(f.current + change);
    const sig = await signDecision(c, u.id, { type: "contract_variation", contractId: id, ref: ct.ref, seq: v.seq, amountChange: change.toFixed(2),
      newAmount: newAmount.toFixed(2), newEndDate: asDate(v.new_end_date), currency: ct.currency });
    await c.query("UPDATE contract_variations SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [variationId, u.id, reason || null, sig.signature, sig.payload]);
    const status = await refreshCompletion(c, ct);
    await audit(c, { actor: u.username, action: "contract.variation_approve", entity: "contract", entityId: id,
      data: { ref: ct.ref, seq: v.seq, amountChange: change, newAmount, newEndDate: asDate(v.new_end_date), commitment: k.ref, signature: sig.fingerprint, contractStatus: status } });
    await notify(c, { userId: v.proposed_by, key: "contract.variation_approved", params: { contractId: ct.id, ref: ct.ref, seq: v.seq } });
    if (change !== 0) {
      const fc = (await c.query("SELECT id FROM orgs WHERE kind = 'CONTROLLER' AND parent_id = $1", [ct.ministry_id])).rows[0]?.id;
      await notify(c, { role: "FIN_CONTROLLER", orgId: fc, key: "contract.variation_approved", params: { contractId: ct.id, ref: ct.ref, seq: v.seq } });
    }
    return { status: "APPROVED", newAmount };
  });
}

/* ---------------- Closure and termination ---------------- */

async function openRequests(c: Db, id: number) {
  return (await c.query(
    `SELECT d.ref FROM contract_payments p JOIN documents d ON d.id = p.document_id WHERE p.contract_id = $1 AND d.status = ANY($2)`, [id, IN_APPROVAL])).rows.map((r: any) => r.ref);
}
async function closeTheCommitment(c: Db, u: AuthUser, ct: any, reason: string) {
  const k = (await c.query("SELECT k.ref, k.amount::float8 AS amount, commitment_consumed(k.id)::float8 AS drawn FROM commitments k WHERE k.id = $1 FOR UPDATE", [ct.commitment_id])).rows[0];
  const status = k.drawn > 0 ? "CLOSED" : "CANCELLED";
  await c.query("UPDATE commitments SET status = $2, closed_by = $3, closed_at = now(), close_reason = $4 WHERE id = $1 AND status IN ('PENDING_VISA','ACTIVE')", [ct.commitment_id, status, u.id, reason]);
  await audit(c, { actor: u.username, action: `commitment.${status === "CLOSED" ? "close" : "cancel"}`, entity: "commitment", entityId: ct.commitment_id,
    data: { ref: k.ref, amount: k.amount, drawn: k.drawn, released: money(k.amount - k.drawn), reason, contract: ct.ref } });
  return { commitmentStatus: status, released: money(k.amount - k.drawn) };
}

export async function closeContract(u: AuthUser, id: number, input: { quality: number; time: number; compliance: number; note?: string }) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  const ratings = [input.quality, input.time, input.compliance].map(Number);
  if (!ratings.every(r => Number.isInteger(r) && r >= 1 && r <= 5)) throw badRequest("contract.invalid_rating");
  const note = (input.note ?? "").trim();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    if (ct.status !== "COMPLETED") throw conflict("contract.not_completed");
    const open = await openRequests(c, id);
    if (open.length) throw conflict("contract.requests_open", { refs: open.join(", ") });
    const f = await figures(c, ct);
    const unpaid = f.milestones.filter((m: any) => m.status === "ACCEPTED" && !f.liveFor(m.id)?.paid).map((m: any) => m.seq);
    if (unpaid.length) throw conflict("contract.milestones_unpaid", { seqs: unpaid.join(", ") });
    if (f.retentionHeld > 0) throw conflict("contract.retention_held", { amount: f.retentionHeld });
    if (f.live.some((p: any) => !p.paid)) throw conflict("contract.payments_unpaid");
    if (f.advanceOutstanding > 0) throw conflict("contract.advance_outstanding", { amount: f.advanceOutstanding });
    await c.query("UPDATE contract_guarantees SET status = 'RELEASED', released_by = $2, released_at = now() WHERE contract_id = $1 AND status = 'VALID'", [id, u.id]);
    const k = await closeTheCommitment(c, u, ct, `Contract ${ct.ref} closed`);
    await c.query(`UPDATE contracts SET status = 'CLOSED', rating_quality = $2, rating_time = $3, rating_compliance = $4, rating_note = $5,
                   closed_by = $6, closed_at = now() WHERE id = $1`, [id, ...ratings, note || null, u.id]);
    await audit(c, { actor: u.username, action: "contract.close", entity: "contract", entityId: id,
      data: { ref: ct.ref, amount: f.current, paid: f.paid, rating: { quality: ratings[0], time: ratings[1], compliance: ratings[2] }, note, ...k } });
    await notify(c, { role: "SPENDING_UNIT", orgId: ct.spending_unit_id, key: "contract.closed", params: { contractId: ct.id, ref: ct.ref } });
    return { status: "CLOSED", ...k };
  });
}

export async function terminateContract(u: AuthUser, id: number, input: { reason: string; callPerformance?: boolean }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    if (!OPEN.includes(ct.status)) throw conflict("contract.not_open");
    if (reason.length < await minReason(c)) throw badRequest("contract.reason_required", { min: await minReason(c) });
    const open = await openRequests(c, id);
    if (open.length) throw conflict("contract.requests_open", { refs: open.join(", ") });
    const f = await figures(c, ct);
    const called = input.callPerformance ? f.guarantees.filter((g: any) => g.kind === "PERFORMANCE" && g.status === "VALID") : [];
    const sig = await signDecision(c, u.id, { type: "contract_termination", contractId: id, ref: ct.ref, reason, amount: f.current.toFixed(2), paid: f.invoiced.toFixed(2),
      called: called.map((g: any) => g.number) });
    const cancelled = (await c.query("UPDATE contract_milestones SET status = 'CANCELLED' WHERE contract_id = $1 AND status = 'PENDING' RETURNING seq", [id])).rows.map((r: any) => r.seq);
    for (const g of called) await c.query("UPDATE contract_guarantees SET status = 'CALLED', released_by = $2, released_at = now() WHERE id = $1", [g.id, u.id]);
    const k = await closeTheCommitment(c, u, ct, `Contract ${ct.ref} terminated: ${reason}`);
    await c.query("UPDATE contracts SET status = 'TERMINATED', close_reason = $2, closed_by = $3, closed_at = now(), signature = $4, signed_payload = $5 WHERE id = $1",
      [id, reason, u.id, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "contract.terminate", entity: "contract", entityId: id,
      data: { ref: ct.ref, reason, cancelledMilestones: cancelled, calledGuarantees: called.map((g: any) => ({ number: g.number, amount: g.amount })), signature: sig.fingerprint, ...k } });
    await notify(c, { role: "PROCUREMENT_OFFICER", orgId: ct.ministry_id, key: "contract.terminated", params: { contractId: ct.id, ref: ct.ref } });
    await notify(c, { role: "SPENDING_UNIT", orgId: ct.spending_unit_id, key: "contract.terminated", params: { contractId: ct.id, ref: ct.ref } });
    return { status: "TERMINATED", cancelledMilestones: cancelled, calledGuarantees: called.length, ...k };
  });
}

/**
 * FP 4.3.10: cancellation of a registered contract. The contract becomes "Contract cancelled"; the
 * commitment records what was paid; the reservation of the unpaid amount is reversed – from the
 * year's planned allocation or from the sub-warrant (sub-sub-warrant), whichever funded it.
 */
export async function cancelContract(u: AuthUser, id: number, input: { reason?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    if (!OPEN.includes(ct.status)) throw conflict("contract.not_open");
    if (reason.length < await minReason(c)) throw badRequest("contract.reason_required", { min: await minReason(c) });
    const open = await openRequests(c, id);
    if (open.length) throw conflict("contract.requests_open", { refs: open.join(", ") });
    const f = await figures(c, ct);
    if (f.live.some((p: any) => !p.paid && p.document_status === "AUTHORISED")) throw conflict("contract.payments_pending");
    const k = (await c.query("SELECT k.*, k.amount::float8 AS amount FROM commitments k WHERE k.id = $1 FOR UPDATE", [ct.commitment_id])).rows[0];
    const paid = money((await c.query(
      `SELECT COALESCE(SUM(d.amount), 0)::float8 AS v FROM documents d WHERE d.commitment_id = $1 AND ${SETTLED}`, [k.id])).rows[0].v);
    const sig = await signDecision(c, u.id, { type: "contract_cancellation", contractId: id, ref: ct.ref, reason, paid: paid.toFixed(2), commitment: k.ref });
    const cancelled = (await c.query("UPDATE contract_milestones SET status = 'CANCELLED' WHERE contract_id = $1 AND status = 'PENDING' RETURNING seq", [id])).rows.map((r: any) => r.seq);
    await c.query("UPDATE contract_guarantees SET status = 'RELEASED', released_by = $2, released_at = now() WHERE contract_id = $1 AND status = 'VALID'", [id, u.id]);
    // the commitment keeps what was paid; the rest of its reservation goes back
    await c.query("UPDATE commitments SET paid_at_close = $2 WHERE id = $1", [k.id, paid]);
    const kc = await closeTheCommitment(c, u, ct, `Contract ${ct.ref} cancelled: ${reason}`);
    await c.query("UPDATE contracts SET status = 'CANCELLED', close_reason = $2, closed_by = $3, closed_at = now(), signature = $4, signed_payload = $5 WHERE id = $1",
      [id, reason, u.id, sig.signature, sig.payload]);
    const returnedTo = k.agency_id ? "SUB_SUB_WARRANT" : k.funding_basis === "ALLOTMENT" ? "PLANNED_ALLOCATION" : "SUB_WARRANT";
    await audit(c, { actor: u.username, action: "contract.cancel", entity: "contract", entityId: id,
      data: { ref: ct.ref, reason, paid, cancelledMilestones: cancelled, returnedTo, signature: sig.fingerprint, ...kc } });
    await notify(c, { role: "PROCUREMENT_OFFICER", orgId: ct.ministry_id, key: "contract.cancelled", params: { contractId: ct.id, ref: ct.ref } });
    await notify(c, { role: "SPENDING_UNIT", orgId: ct.spending_unit_id, key: "contract.cancelled", params: { contractId: ct.id, ref: ct.ref } });
    return { status: "CANCELLED", paid, returnedTo, cancelledMilestones: cancelled, ...kc };
  });
}

/**
 * FP 4.3.11: a contract not complete at the end of the fiscal year is registered again in the new
 * year. The total value must be that of the original contract; the amount funded this year cannot be
 * more than what is outstanding. The new registration is funded on a line (and sub-warrant or
 * sub-sub-warrant) of the new year; the old one is closed as carried forward and its unpaid
 * reservation returns to the old year.
 */
export async function reregisterContract(u: AuthUser, id: number, input: { totalValue?: number; currentYearAmount?: number; budgetLineId?: string; agencyId?: string | null; fundingBasis?: string }) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  return tx(async c => {
    const ct = await loadContract(c, id, true);
    if (ct.ministry_id !== u.orgId) throw forbidden();
    if (!OPEN.includes(ct.status)) throw conflict("contract.not_open");
    const year = new Date().getFullYear();
    if (!(ct.commitment_year < year)) throw conflict("contract.not_previous_year", { year: ct.commitment_year });
    const open = await openRequests(c, id);
    if (open.length) throw conflict("contract.requests_open", { refs: open.join(", ") });
    const f = await figures(c, ct);
    if (f.live.some((p: any) => !p.paid)) throw conflict("contract.payments_unpaid");
    const total = money(input.totalValue);
    const contractValue = money(f.current);
    if (total !== contractValue) throw badRequest("contract.total_mismatch", { total: contractValue });
    const paidAll = money(Number(ct.paid_before ?? 0) + f.paid);
    const outstanding = money(contractValue - paidAll);
    const now = money(input.currentYearAmount);
    if (!(now > 0)) throw badRequest("contract.invalid_amount");
    if (now > outstanding + 0.001) throw badRequest("contract.over_outstanding", { outstanding });
    const line = (await c.query("SELECT * FROM budget_lines WHERE id = $1", [String(input.budgetLineId ?? "")])).rows[0];
    if (!line || line.ministry_id !== ct.ministry_id || line.spending_unit_id !== ct.spending_unit_id) throw badRequest("contract.line_not_allowed");
    if (line.year !== year) throw badRequest("commitment.line_not_this_year");
    const k = await raiseCommitment(c, u, { lineId: line.id, supplierId: ct.supplier_id, description: `${ct.title} – ${ct.ref} carried forward to ${year}`, amount: now,
      agencyId: input.agencyId ?? null, basis: input.fundingBasis ?? "RELEASED" });
    // the old registration closes; its unpaid reservation returns to the old year
    const old = await closeTheCommitment(c, u, ct, `Contract ${ct.ref} carried forward to ${year}`);
    await c.query("UPDATE contracts SET status = 'CARRIED_FORWARD', closed_by = $2, closed_at = now(), close_reason = $3 WHERE id = $1", [id, u.id, `Re-registered for ${year}`]);
    const seq = (await c.query("SELECT nextval('contract_ref_seq') AS n")).rows[0].n;
    const ref = `CT-${year}-${String(seq).padStart(6, "0")}`;
    const rest = f.milestones.filter((m: any) => m.status !== "CANCELLED" && !f.liveFor(m.id));
    const original = money(rest.reduce((t: number, m: any) => t + m.amount, 0));
    const longTerm = outstanding - now > 0.001;
    const n = (await c.query(
      `INSERT INTO contracts (ref, commitment_id, procurement_id, supplier_id, ministry_id, spending_unit_id, title, kind, signed_on, start_date, end_date, original_amount, currency,
                              advance_pct, retention_pct, performance_pct, defects_days, created_by, funding_type, total_value, carried_from_id, paid_before)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,0,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
      [ref, k.id, ct.procurement_id, ct.supplier_id, ct.ministry_id, ct.spending_unit_id, ct.title, ct.kind, ct.signed_on, ct.start_date, ct.end_date, original || now, ct.currency,
       ct.retention_pct, ct.performance_pct, ct.defects_days, u.id, longTerm ? "LONG_TERM" : ct.funding_type === "LONG_TERM" ? "YEARLY" : ct.funding_type, total, id, paidAll])).rows[0];
    await c.query("INSERT INTO contract_years (contract_id, year, amount) VALUES ($1,$2,$3)", [n.id, year, now]);
    if (longTerm) await c.query("INSERT INTO contract_years (contract_id, year, amount) VALUES ($1,$2,$3)", [n.id, year + 1, money(outstanding - now)]);
    for (const [i, m] of rest.entries()) {
      await c.query("INSERT INTO contract_milestones (contract_id, seq, description, due_date, amount, status, accepted_on, accepted_by, acceptance_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [n.id, i + 1, m.description, m.due_date, m.amount, m.status, m.accepted_on, m.accepted_by, m.acceptance_note]);
    }
    for (const g of f.guarantees.filter((g: any) => g.status === "VALID")) {
      await c.query("INSERT INTO contract_guarantees (contract_id, kind, issuer, number, amount, expiry, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [n.id, g.kind, g.issuer, g.number, g.amount, g.expiry, `Carried from ${ct.ref}`, u.id]);
    }
    await c.query("UPDATE contract_guarantees SET status = 'RELEASED', released_by = $2, released_at = now() WHERE contract_id = $1 AND status = 'VALID'", [id, u.id]);
    await audit(c, { actor: u.username, action: "contract.reregister", entity: "contract", entityId: n.id,
      data: { ref, from: ct.ref, totalValue: total, paidBefore: paidAll, outstanding, thisYear: now, commitment: k.ref, line: line.id, oldCommitment: old } });
    await notify(c, { role: "SPENDING_UNIT", orgId: ct.spending_unit_id, key: "contract.registered", params: { contractId: n.id, ref, title: ct.title } });
    return { id: n.id, ref, commitment: k.ref, outstanding, thisYear: now, nextYears: money(outstanding - now) };
  });
}

/* ---------------- Alerts ---------------- */

/** Guarantees about to lapse (or lapsed), milestones overdue and contracts past their end date. */
export async function alertRows(c: Db, where = "TRUE", vals: any[] = []) {
  const s = await settings(c);
  const limit = addDays(today(), s.guaranteeWarningDays);
  const n = vals.length;
  const rows = (await c.query(
    `SELECT * FROM (
       SELECT ct.id AS contract_id, ct.ref, ct.title, ct.ministry_id, ct.spending_unit_id, CASE WHEN g.expiry < $${n + 1}::date THEN 'GUARANTEE_EXPIRED' ELSE 'GUARANTEE_EXPIRING' END AS kind,
              g.id AS subject_id, g.kind AS detail, g.number AS label, g.expiry AS date, g.amount::float8 AS amount
         FROM contract_guarantees g JOIN contracts ct ON ct.id = g.contract_id
        WHERE g.status = 'VALID' AND ct.status IN ('ACTIVE','COMPLETED') AND g.expiry <= $${n + 2}::date AND ${where}
       UNION ALL
       SELECT ct.id, ct.ref, ct.title, ct.ministry_id, ct.spending_unit_id, 'MILESTONE_OVERDUE', m.id, NULL, m.description, m.due_date, m.amount::float8
         FROM contract_milestones m JOIN contracts ct ON ct.id = m.contract_id
        WHERE m.status = 'PENDING' AND ct.status = 'ACTIVE' AND m.due_date < $${n + 1}::date AND ${where}
       UNION ALL
       SELECT ct.id, ct.ref, ct.title, ct.ministry_id, ct.spending_unit_id, 'CONTRACT_OVERDUE', ct.id, NULL, NULL, ct.end_date, NULL
         FROM contracts ct WHERE ct.status = 'ACTIVE' AND ct.end_date < $${n + 1}::date AND ${where}
     ) a ORDER BY date, ref`, [...vals, today(), limit])).rows;
  return rows.map((r: any) => ({ ...r, date: asDate(r.date), days: Math.round((Date.parse(asDate(r.date)! + "T00:00:00Z") - Date.parse(today() + "T00:00:00Z")) / 864e5) }));
}

export async function listAlerts(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const sc = scope(u, 1);
  return alertRows(db(), sc.sql, sc.vals);
}

/** Sends each alert once a day to the ministry's procurement officers (and the spending unit for overdue milestones). */
export async function runContractAlerts(c: Db = db()) {
  let sent = 0;
  for (const a of await alertRows(c)) {
    const fresh = (await c.query("INSERT INTO contract_alerts_sent (contract_id, key, subject_id, day) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1",
      [a.contract_id, a.kind, a.subject_id, today()])).rows.length;
    if (!fresh) continue;
    const key = `contract.alert_${a.kind.toLowerCase()}`;
    const params = { contractId: a.contract_id, ref: a.ref, date: a.date, days: Math.abs(a.days), label: a.label, kind: a.detail };
    await notify(c, { role: "PROCUREMENT_OFFICER", orgId: a.ministry_id, key, params });
    if (a.kind === "MILESTONE_OVERDUE") await notify(c, { role: "SPENDING_UNIT", orgId: a.spending_unit_id, key, params });
    sent++;
  }
  return { sent };
}

let timer: NodeJS.Timeout | null = null;
/** Runs the alerts at start-up and every six hours. */
export function startContractAlerts(log: (m: string) => void = console.warn) {
  const run = () => runContractAlerts().catch(e => log(`contract alerts: ${e?.message ?? e}`));
  run();
  timer = setInterval(run, 6 * 3600e3);
  timer.unref();
}

/* ---------------- Reading ---------------- */

export async function listContracts(u: AuthUser, q: { status?: string; supplier?: number } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  const sc = scope(u, 1);
  const where = [sc.sql], vals: any[] = [...sc.vals];
  if (q.status === "open") where.push("ct.status IN ('ACTIVE','COMPLETED')");
  else if (q.status) { vals.push(q.status); where.push(`ct.status = $${vals.length}`); }
  if (q.supplier) { vals.push(Number(q.supplier)); where.push(`ct.supplier_id = $${vals.length}`); }
  const rows = (await db().query(
    `SELECT ct.id, ct.ref, ct.title, ct.kind, ct.status, ct.funding_type, ct.total_value::float8 AS total_value, ct.ministry_id, ct.spending_unit_id, ct.signed_on, ct.start_date, ct.end_date, ct.currency,
            ct.original_amount::float8 AS original_amount, k.ref AS commitment_ref, p.ref AS procurement_ref, s.name AS supplier_name, s.ref AS supplier_ref,
            (ct.original_amount + COALESCE((SELECT SUM(v.amount_change) FROM contract_variations v WHERE v.contract_id = ct.id AND v.status = 'APPROVED'), 0))::float8 AS current_amount,
            COALESCE((SELECT SUM(m.amount) FROM contract_milestones m WHERE m.contract_id = ct.id AND m.status = 'ACCEPTED'), 0)::float8 AS accepted,
            COALESCE((SELECT SUM(cp.net) FROM contract_payments cp JOIN documents d ON d.id = cp.document_id WHERE cp.contract_id = ct.id AND ${SETTLED}), 0)::float8 AS paid,
            (SELECT MIN(m.due_date) FROM contract_milestones m WHERE m.contract_id = ct.id AND m.status = 'PENDING') AS next_due,
            (SELECT COUNT(*) FROM contract_variations v WHERE v.contract_id = ct.id AND v.status = 'PROPOSED')::int AS variations_pending
       FROM contracts ct JOIN commitments k ON k.id = ct.commitment_id JOIN suppliers s ON s.id = ct.supplier_id LEFT JOIN procurements p ON p.id = ct.procurement_id
      WHERE ${where.join(" AND ")} ORDER BY ct.id DESC LIMIT 500`, vals)).rows;
  const alerts = await alertRows(db(), sc.sql, sc.vals);
  return rows.map((r: any) => ({
    ...r, signed_on: asDate(r.signed_on), start_date: asDate(r.start_date), end_date: asDate(r.end_date), next_due: asDate(r.next_due),
    progress_pct: r.current_amount > 0 ? Math.round(r.accepted / r.current_amount * 1000) / 10 : 0,
    alerts: alerts.filter((a: any) => a.contract_id === r.id).map((a: any) => a.kind),
  }));
}

/** Active commitments of the ministry that have no contract yet: what a contract can be registered on. */
export async function registrable(u: AuthUser) {
  if (u.role !== "PROCUREMENT_OFFICER") throw forbidden();
  return (await db().query(
    `SELECT k.id, k.ref, k.description, k.amount::float8 AS amount, k.currency, k.budget_line_id, s.name AS supplier_name, p.ref AS procurement_ref
       FROM commitments k JOIN suppliers s ON s.id = k.supplier_id LEFT JOIN procurements p ON p.id = k.procurement_id
      WHERE k.ministry_id = $1 AND k.status = 'ACTIVE' AND commitment_consumed(k.id) = 0
        AND NOT EXISTS (SELECT 1 FROM contracts ct WHERE ct.commitment_id = k.id) ORDER BY k.id DESC`, [u.orgId])).rows;
}

/** A supplier's record on closed contracts: average ratings. */
export async function supplierPerformance(c: Db, supplierId: number, exceptContract = -1) {
  const r = (await c.query(
    `SELECT COUNT(*)::int AS contracts, AVG(rating_quality)::float8 AS quality, AVG(rating_time)::float8 AS time, AVG(rating_compliance)::float8 AS compliance,
            COUNT(*) FILTER (WHERE status = 'TERMINATED')::int AS terminated
       FROM contracts WHERE supplier_id = $1 AND status IN ('CLOSED','TERMINATED') AND id <> $2`, [supplierId, exceptContract])).rows[0];
  const round = (x: any) => x === null ? null : Math.round(x * 10) / 10;
  return { contracts: r.contracts, terminated: r.terminated, quality: round(r.quality), time: round(r.time), compliance: round(r.compliance) };
}

export async function getContract(u: AuthUser, id: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const sc = scope(u, 2);
  const visible = (await c.query(`SELECT 1 FROM contracts ct WHERE ct.id = $1 AND ${sc.sql}`, [id, ...sc.vals])).rows.length;
  if (!visible) throw notFound("contract.not_found");
  const ct = await loadContract(c, id);
  const f = await figures(c, ct);
  const extra = (await c.query(
    `SELECT s.name AS supplier_name, s.ref AS supplier_ref, s.iban AS supplier_iban, s.status AS supplier_status, k.ref AS commitment_ref, k.status AS commitment_status,
            k.amount::float8 AS commitment_amount, commitment_consumed(k.id)::float8 AS commitment_drawn, k.budget_line_id, p.ref AS procurement_ref, p.method AS procurement_method,
            mo.name_en AS ministry_en, mo.name_ar AS ministry_ar, mo.name_fr AS ministry_fr, so.name_en AS unit_en, so.name_ar AS unit_ar, so.name_fr AS unit_fr,
            cu.username AS created_by_name, xu.username AS closed_by_name
       FROM contracts ct JOIN suppliers s ON s.id = ct.supplier_id JOIN commitments k ON k.id = ct.commitment_id LEFT JOIN procurements p ON p.id = ct.procurement_id
       JOIN orgs mo ON mo.id = ct.ministry_id JOIN orgs so ON so.id = ct.spending_unit_id JOIN users cu ON cu.id = ct.created_by LEFT JOIN users xu ON xu.id = ct.closed_by
      WHERE ct.id = $1`, [id])).rows[0];
  const users = new Map<number, string>((await c.query("SELECT id, username FROM users")).rows.map((r: any) => [r.id, r.username]));
  const verify = async (userId: number | null, payload: string | null, signature: string | null) =>
    signature && userId ? await verifyDecision(c, userId, payload!, signature) : null;
  const milestones: any[] = [];
  for (const m of f.milestones) {
    const p = f.liveFor(m.id);
    const split = m.status !== "CANCELLED" ? milestoneSplit(ct, f, m) : null;
    milestones.push({
      id: m.id, seq: m.seq, description: m.description, due_date: m.due_date, amount: m.amount, status: m.status, accepted_on: m.accepted_on,
      accepted_by: m.accepted_by ? users.get(m.accepted_by) : null, acceptance_note: m.acceptance_note, added_by_variation: m.added_by_variation,
      signatureValid: await verify(m.accepted_by, m.signed_payload, m.signature),
      overdue: m.status === "PENDING" && m.due_date < today(),
      payment: p ? { gross: p.gross, retention: p.retention, advance_recovery: p.advance_recovery, net: p.net, document_id: p.document_id, document_ref: p.document_ref, document_status: p.document_status, paid: p.paid } : null,
      split: p ? null : split,
    });
  }
  const variations: any[] = [];
  for (const v of (await c.query("SELECT *, amount_change::float8 AS amount_change FROM contract_variations WHERE contract_id = $1 ORDER BY seq", [id])).rows) {
    variations.push({
      id: v.id, seq: v.seq, amount_change: v.amount_change, new_end_date: asDate(v.new_end_date), milestone_id: v.milestone_id,
      new_milestone_description: v.new_milestone_description, new_milestone_due: asDate(v.new_milestone_due), reason: v.reason, status: v.status,
      proposed_by: users.get(v.proposed_by), proposed_at: v.proposed_at, decided_by: v.decided_by ? users.get(v.decided_by) : null, decided_at: v.decided_at,
      decision_reason: v.decision_reason, signatureValid: await verify(v.decided_by, v.signed_payload, v.signature),
      canDecide: v.status === "PROPOSED" && u.role === "MINISTRY_APPROVER" && u.orgId === ct.ministry_id && v.proposed_by !== u.id,
    });
  }
  const s = await settings(c);
  const warnBy = addDays(today(), s.guaranteeWarningDays);
  const guarantees = f.guarantees.map((g: any) => ({
    id: g.id, kind: g.kind, issuer: g.issuer, number: g.number, amount: g.amount, expiry: g.expiry, status: g.status, note: g.note,
    recorded_by: users.get(g.recorded_by), released_at: g.released_at,
    expired: g.status === "VALID" && g.expiry < today(), expiring: g.status === "VALID" && g.expiry >= today() && g.expiry <= warnBy,
  }));
  const isUnit = u.role === "SPENDING_UNIT" && u.orgId === ct.spending_unit_id;
  const isProc = u.role === "PROCUREMENT_OFFICER" && u.orgId === ct.ministry_id;
  const isMin = u.role === "MINISTRY_APPROVER" && u.orgId === ct.ministry_id;
  const open = OPEN.includes(ct.status);
  const payments: Record<string, any> = {};
  if (ct.advance_pct > 0 && f.advancePaid === 0) payments.advance = { amount: f.advanceAmount, checks: await paymentChecks(c, ct, f, "ADVANCE") };
  for (const m of f.milestones.filter((x: any) => x.status === "ACCEPTED" && !f.liveFor(x.id))) payments[`m${m.id}`] = { checks: await paymentChecks(c, ct, f, "MILESTONE", m) };
  if (f.retentionHeld > 0) payments.retention = { amount: f.retentionHeld, checks: await paymentChecks(c, ct, f, "RETENTION") };
  const actions: string[] = [];
  if (isUnit && ct.status === "ACTIVE") actions.push("accept");
  if (isUnit && open) actions.push("pay");
  if (isProc && open) actions.push("guarantee", "propose_variation");
  if (isProc && ct.status === "COMPLETED") actions.push("close");
  if (isMin && open) actions.push("terminate", "cancel");
  if (isProc && open && ct.commitment_year < new Date().getFullYear()) actions.push("reregister");
  const alerts = (await alertRows(c, "ct.id = $1", [id]));
  return {
    id: ct.id, ref: ct.ref, title: ct.title, kind: ct.kind, status: ct.status, currency: ct.currency,
    funding_type: ct.funding_type, total_value: ct.total_value === null ? null : Number(ct.total_value), paid_before: Number(ct.paid_before ?? 0), spending_unit_id: ct.spending_unit_id,
    commitment_year: ct.commitment_year, years: (await c.query("SELECT year, amount::float8 AS amount FROM contract_years WHERE contract_id = $1 ORDER BY year", [id])).rows,
    carried_from: ct.carried_from_id ? (await c.query("SELECT id, ref FROM contracts WHERE id = $1", [ct.carried_from_id])).rows[0] : null,
    carried_to: (await c.query("SELECT id, ref FROM contracts WHERE carried_from_id = $1", [id])).rows[0] ?? null,
    signed_on: ct.signed_on, start_date: ct.start_date, end_date: ct.end_date, completed_on: ct.completed_on, defects_days: ct.defects_days,
    defects_end: ct.completed_on ? addDays(ct.completed_on, ct.defects_days) : null,
    advance_pct: ct.advance_pct, retention_pct: ct.retention_pct, performance_pct: ct.performance_pct,
    original_amount: ct.original_amount, current_amount: f.current, variation_total: f.variationTotal,
    variation_limit_pct: s.variationLimitPct, variation_used_pct: Math.round(f.increases / ct.original_amount * 1000) / 10,
    advance_amount: f.advanceAmount, advance_paid: f.advancePaid, advance_recovered: f.advanceRecovered, advance_outstanding: f.advanceOutstanding,
    retention_held: f.retentionHeld, accepted: f.accepted, invoiced: f.invoiced, paid: f.paid, progress_pct: f.progressPct,
    performance_required: ct.performance_pct > 0 ? money(f.current * ct.performance_pct / 100) : 0,
    rating: ct.rating_quality ? { quality: ct.rating_quality, time: ct.rating_time, compliance: ct.rating_compliance, note: ct.rating_note } : null,
    close_reason: ct.close_reason, closed_at: ct.closed_at,
    terminationSignatureValid: ct.status === "TERMINATED" ? await verify(ct.closed_by, ct.signed_payload, ct.signature) : null,
    ...extra, supplier_record: await supplierPerformance(c, ct.supplier_id, id),
    milestones, variations, guarantees,
    payments_list: f.payments.map((p: any) => ({ kind: p.kind, milestone_id: p.milestone_id, gross: p.gross, retention: p.retention, advance_recovery: p.advance_recovery, net: p.net,
      document_id: p.document_id, document_ref: p.document_ref, document_status: p.document_status, live: p.live, paid: p.paid, created_at: p.created_at })),
    payable: payments, actions, alerts,
  };
}

/** Contract awards for the public portal: what was bought, from whom, for how much. */
export async function publicContracts() {
  const rows = (await db().query(
    `SELECT ct.ref, ct.title, ct.kind, ct.status, ct.signed_on, ct.end_date, ct.currency, ct.original_amount::float8 AS original_amount,
            (ct.original_amount + COALESCE((SELECT SUM(v.amount_change) FROM contract_variations v WHERE v.contract_id = ct.id AND v.status = 'APPROVED'), 0))::float8 AS current_amount,
            s.name AS supplier_name, p.method AS method, (SELECT COUNT(*) FROM bids b WHERE b.procurement_id = ct.procurement_id)::int AS bids,
            mo.name_en AS ministry_en, mo.name_ar AS ministry_ar, mo.name_fr AS ministry_fr
       FROM contracts ct JOIN suppliers s ON s.id = ct.supplier_id LEFT JOIN procurements p ON p.id = ct.procurement_id JOIN orgs mo ON mo.id = ct.ministry_id
      ORDER BY ct.signed_on DESC, ct.id DESC LIMIT 200`)).rows;
  return rows.map((r: any) => ({ ...r, signed_on: asDate(r.signed_on), end_date: asDate(r.end_date) }));
}
