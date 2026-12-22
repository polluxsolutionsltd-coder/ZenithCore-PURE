/**
 * D1 – payment request lifecycle.
 *
 * Spending unit → line ministry → Financial Controller visa (above threshold)
 * → Regional Treasury Office second-level controls → MoF Treasury HQ
 * authorisation → electronic payment order (debit TSA).
 */
import { Db, db, tx } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { getRule } from "../rules/rules.service.js";
import { notify } from "../notifications/notifications.service.js";
import { fxRate } from "../currency/currency.service.js";
import { signApproval } from "../esign/esign.service.js";
import { lineAvailability, scopeFilter } from "../budget/budget.service.js";
import { assertNotFrozen, checkAgency, commitmentRemaining } from "../commitments/commitments.service.js";
import { delegatesOf, identities, Identity } from "../delegation/delegation.service.js";
import { paymentFreezeFor, subWarrantPosition } from "../expenditure/controls.js";

export const OPEN = ["SUBMITTED", "AWAITING_VISA", "AWAITING_RTO", "AWAITING_HQ"];

export type Action = "approve" | "reject" | "grant_visa" | "refuse_visa" | "authorise";

/** Who acts at each status, and what the actions lead to. */
const STEPS: Record<string, { role: string; step: string; actions: Partial<Record<Action, string>> }> = {
  SUBMITTED:     { role: "MINISTRY_APPROVER", step: "MINISTRY", actions: { approve: "NEXT", reject: "REJECTED" } },
  AWAITING_VISA: { role: "FIN_CONTROLLER",    step: "VISA",     actions: { grant_visa: "NEXT", refuse_visa: "REJECTED" } },
  AWAITING_RTO:  { role: "REGIONAL_TREASURY", step: "RTO",      actions: { approve: "NEXT", reject: "REJECTED" } },
  AWAITING_HQ:   { role: "TREASURY_HQ",       step: "HQ",       actions: { authorise: "NEXT", reject: "REJECTED" } },
};

/**
 * Configurable route (D4). The WORKFLOW_ROUTE rule lists the steps for a
 * ministry, in this order: MINISTRY, VISA, RTO, HQ (HQ is always last and
 * required). VISA applies only at or above the visa threshold. The route is
 * stored on the request at submission.
 */
export const ROUTE_ORDER = ["MINISTRY", "VISA", "RTO", "HQ"];
export const DEFAULT_ROUTE = ROUTE_ORDER;
const STEP_STATUS: Record<string, string> = { MINISTRY: "SUBMITTED", VISA: "AWAITING_VISA", RTO: "AWAITING_RTO", HQ: "AWAITING_HQ" };

export function validRoute(steps: any): boolean {
  if (!Array.isArray(steps) || !steps.length || steps[steps.length - 1] !== "HQ") return false;
  let last = -1;
  for (const st of steps) { const i = ROUTE_ORDER.indexOf(st); if (i <= last) return false; last = i; }
  return true;
}
export function routeStatuses(route: string[] | null, visa: boolean): string[] {
  return (route ?? DEFAULT_ROUTE).filter(st => st !== "VISA" || visa).map(st => STEP_STATUS[st]);
}
function nextStatus(route: string[] | null, visa: boolean, current: string): string {
  const list = routeStatuses(route, visa);
  const i = list.indexOf(current);
  return i >= 0 && i < list.length - 1 ? list[i + 1] : "AUTHORISED";
}
async function routeFor(c: Db, ministryId: string): Promise<string[]> {
  const r = await getRule("WORKFLOW_ROUTE", [ministryId], undefined, c);
  return validRoute(r?.steps) ? r.steps : DEFAULT_ROUTE;
}

const DECISION: Record<Action, string> = { approve: "APPROVED", reject: "REJECTED", grant_visa: "VISA_GRANTED", refuse_visa: "VISA_REFUSED", authorise: "AUTHORISED" };

/** IBAN format and ISO 13616 mod-97 check. */
export function ibanValid(iban: string): boolean {
  const s = iban.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

async function loadDoc(c: Db, id: number, lock = false) {
  const r = await c.query(`SELECT d.*, d.amount::float8 AS amount FROM documents d WHERE d.id = $1 ${lock ? "FOR UPDATE" : ""}`, [id]);
  if (!r.rows[0]) throw notFound("document.not_found");
  return r.rows[0];
}

/** Whether `u` is the right person (role and organisation) to act at the document's current status. */
async function isActor(c: Db, u: AuthUser, doc: any): Promise<boolean> {
  const s = STEPS[doc.status];
  if (!s || s.role !== u.role) return false;
  switch (u.role) {
    case "MINISTRY_APPROVER": return u.orgId === doc.ministry_id;
    case "FIN_CONTROLLER": {
      const r = await c.query("SELECT parent_id FROM orgs WHERE id = $1", [u.orgId]);
      return r.rows[0]?.parent_id === doc.ministry_id;
    }
    case "REGIONAL_TREASURY": return u.orgId === doc.rto_id;
    case "TREASURY_HQ": return true;
    default: return false;
  }
}

/** The identity (the user, or someone who delegated to the user) entitled to act now, if any. */
async function actingIdentity(c: Db, u: AuthUser, doc: any, ids?: Identity[]): Promise<Identity | null> {
  for (const id of ids ?? await identities(c, u)) if (await isActor(c, id, doc)) return id;
  return null;
}

/** Segregation of duties: one person decides at most one step of a request (delegation included). */
async function alreadyDecided(c: Db, u: AuthUser, doc: any): Promise<boolean> {
  const r = await c.query(
    "SELECT 1 FROM approvals WHERE document_id = $1 AND step <> 'SPENDING_UNIT' AND step <> $2 AND (actor_id = $3 OR on_behalf_of = $3) LIMIT 1",
    [doc.id, STEPS[doc.status]?.step ?? "", u.id]);
  return r.rows.length > 0 || doc.created_by === u.id;
}

export async function allowedActions(c: Db, u: AuthUser, doc: any, ids?: Identity[]): Promise<string[]> {
  const out: string[] = [];
  if (doc.status === "DRAFT" && u.role === "SPENDING_UNIT" && u.orgId === doc.spending_unit_id) out.push("submit");
  if (OPEN.includes(doc.status) && u.role === "SPENDING_UNIT" && u.orgId === doc.spending_unit_id) out.push("amend");
  if (STEPS[doc.status] && (await actingIdentity(c, u, doc, ids)) && !(await alreadyDecided(c, u, doc))) out.push(...Object.keys(STEPS[doc.status].actions));
  return out;
}

async function visaThreshold(c: Db, ministryId: string): Promise<number> {
  const v = await getRule("VISA_THRESHOLD", [ministryId], undefined, c);
  return v?.amount ?? 0;
}

/**
 * Funds for a request: what is available on the line or, for a request drawn on a
 * commitment, what is left on the commitment (the line was reserved when it was raised).
 */
async function fundsFor(c: Db, doc: any, amount: number) {
  if (doc.commitment_id) {
    const k = (await c.query("SELECT ref, status FROM commitments WHERE id = $1 FOR UPDATE", [doc.commitment_id])).rows[0];
    const remaining = k.status === "ACTIVE" ? await commitmentRemaining(c, doc.commitment_id, doc.id) : 0;
    return { ok: remaining >= amount, available: remaining, commitment: k.ref, commitmentStatus: k.status };
  }
  await c.query("SELECT id FROM budget_lines WHERE id = $1 FOR UPDATE", [doc.budget_line_id]); // serialise reservations on the line
  const avail = await lineAvailability(c, doc.budget_line_id, doc.id, doc.agency_id ?? null);
  return { ok: avail.available >= amount, available: avail.available, commitment: null as string | null, commitmentStatus: null as string | null };
}
function fundsError(doc: any, f: { available: number; commitment: string | null }, amount: number) {
  return f.commitment ? conflict("document.over_commitment", { remaining: f.available, amount, ref: f.commitment }) : conflict("document.insufficient_funds", { available: f.available, amount });
}

/** Regional Treasury Office second-level controls: budget, commitment (visa), monthly cash limit. */
export async function rtoChecks(c: Db, doc: any) {
  const funds = await fundsFor(c, doc, doc.amount);
  const checks: Array<{ key: string; ok: boolean; params: Record<string, any> }> = [];
  checks.push({ key: funds.commitment ? "check.budget_commitment" : "check.budget", ok: funds.ok, params: { available: funds.available, amount: doc.amount, commitment: funds.commitment ?? undefined } });

  let visaOk = true;
  if (funds.commitment) {
    checks.push({ key: "check.commitment_visa", ok: funds.commitmentStatus === "ACTIVE", params: { commitment: funds.commitment } });
  } else if (doc.visa_required) {
    const v = await c.query(
      "SELECT amount::float8 AS amount FROM approvals WHERE document_id = $1 AND decision = 'VISA_GRANTED' ORDER BY id DESC LIMIT 1", [doc.id]);
    visaOk = !!v.rows[0] && v.rows[0].amount >= doc.amount;
  }
  if (!funds.commitment) checks.push({ key: "check.commitment", ok: visaOk, params: { visaRequired: doc.visa_required } });

  // FP 4.4.1: the claim must fit what is left under its sub-warrant (or the agency's sub-sub-warrant) after earlier payment orders
  const sw = await subWarrantPosition(c, doc);
  checks.push({ key: "check.sub_warrant", ok: sw.ok, params: { tier: sw.tier, limit: sw.limit, expended: sw.expended, balance: sw.balance, amount: doc.amount } });

  const limit = await getRule("CASH_LIMIT_MONTHLY", [doc.spending_unit_id], undefined, c);
  const used = await c.query(
    `SELECT COALESCE(SUM(p.amount * COALESCE(p.fx_rate, 1)), 0)::float8 AS used FROM payment_orders p JOIN documents d ON d.id = p.document_id
      WHERE d.spending_unit_id = $1 AND date_trunc('month', p.created_at) = date_trunc('month', now()) AND p.status NOT IN ('REJECTED','RETURNED','CANCELLED')`,
    [doc.spending_unit_id]);
  const cap = limit?.amount ?? Infinity;
  const amountSyp = doc.amount * (await fxRate(doc.currency, undefined, c)); // limits are in SYP
  checks.push({ key: "check.cash_limit", ok: used.rows[0].used + amountSyp <= cap, params: { limit: Number.isFinite(cap) ? cap : null, used: used.rows[0].used, amount: amountSyp } });
  return checks;
}

const actorName = (u: AuthUser) => u.username;

/** Creates a payment request. Contract management calls it inside its own transaction (opts.c)
 *  for requests raised from a contract; a commitment under a contract cannot be drawn on directly. */
export async function createDocument(u: AuthUser, input: any, opts: { c?: Db; viaContract?: boolean; invoiceId?: number } = {}) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  let commitment: any = null;
  if (input.commitmentId) { // a payment drawn on a commitment: line and supplier come from it
    commitment = (await (opts.c ?? db()).query(
      `SELECT k.*, k.amount::float8 AS amount, s.name AS supplier_name, s.iban AS supplier_iban, s.status AS supplier_status
         FROM commitments k JOIN suppliers s ON s.id = k.supplier_id WHERE k.id = $1`, [Number(input.commitmentId)])).rows[0];
    if (!commitment || commitment.spending_unit_id !== u.orgId) throw badRequest("document.commitment_not_allowed");
    if (commitment.status !== "ACTIVE") throw badRequest("document.commitment_not_active", { ref: commitment.ref });
    if (commitment.supplier_status !== "ACTIVE") throw badRequest("commitment.supplier_suspended");
    if (!opts.viaContract) {
      const ct = (await (opts.c ?? db()).query("SELECT ref FROM contracts WHERE commitment_id = $1", [commitment.id])).rows[0];
      if (ct) throw badRequest("document.use_contract", { ref: ct.ref });
    }
    input = { ...input, budgetLineId: commitment.budget_line_id, supplierName: commitment.supplier_name, supplierIban: commitment.supplier_iban };
  }
  const amount = Number(input.amount);
  if (!(amount > 0)) throw badRequest("document.invalid_amount");
  for (const f of ["budgetLineId", "supplierName", "supplierIban", "description"]) {
    if (!input[f] || String(input[f]).trim().length < 2) throw badRequest("document.missing_field", { field: f });
  }
  if (!ibanValid(input.supplierIban)) throw badRequest("document.invalid_iban");
  const method = input.paymentMethod ?? "EFT"; // FP 4.5.9, 4.5.15: paid by transfer, cheque or cash released at a bank
  if (!["EFT", "CHEQUE", "CASH"].includes(method)) throw badRequest("document.invalid_payment_method");
  const clientRef = typeof input.clientRef === "string" && /^[A-Za-z0-9-]{8,64}$/.test(input.clientRef) ? input.clientRef : null;
  const body = async (c: Db) => {
    if (clientRef) { // a request captured offline and synced again: return the one already created
      const prev = (await c.query("SELECT id, ref FROM documents WHERE created_by = $1 AND client_ref = $2", [u.id, clientRef])).rows[0];
      if (prev) return { id: prev.id, ref: prev.ref, replay: true };
    }
    const line = (await c.query("SELECT * FROM budget_lines WHERE id = $1", [input.budgetLineId])).rows[0];
    if (!line || line.spending_unit_id !== u.orgId) throw badRequest("document.line_not_allowed");
    if (line.year > new Date().getFullYear()) throw badRequest("document.line_not_open", { year: line.year });
    if (commitment) {
      const remaining = await commitmentRemaining(c, commitment.id);
      if (amount > remaining) throw conflict("document.over_commitment", { remaining, amount, ref: commitment.ref });
    }
    // a request drawn on an agency's sub-sub-warrant (FP 1.5.2); a request on a commitment takes its agency
    const agency = commitment ? null : input.agencyId ? await checkAgency(c, line, String(input.agencyId)) : null;
    if (!commitment) await assertNotFrozen(c, line, agency); // a request not on a commitment commits funds itself (FP 2.5.1)
    const unit = (await c.query("SELECT * FROM orgs WHERE id = $1", [u.orgId])).rows[0];
    const rto = (await c.query("SELECT id FROM orgs WHERE kind = 'REGIONAL_TREASURY' AND governorate = $1", [unit.governorate])).rows[0];
    if (!rto) throw badRequest("document.no_regional_treasury");
    const seq = (await c.query("SELECT nextval('doc_ref_seq') AS n")).rows[0].n;
    const ref = `PR-${new Date().getFullYear()}-${String(seq).padStart(6, "0")}`;
    const r = await c.query(
      `INSERT INTO documents (ref, spending_unit_id, ministry_id, rto_id, budget_line_id, supplier_name, supplier_iban, description, amount, status, created_by, client_ref, currency, commitment_id, agency_id, payment_method, invoice_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'DRAFT',$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [ref, u.orgId, line.ministry_id, rto.id, line.id, input.supplierName.trim(), input.supplierIban.replace(/\s+/g, "").toUpperCase(), input.description.trim(), amount, u.id, clientRef, line.currency, commitment?.id ?? null, agency, method, opts.invoiceId ?? null]);
    const id = r.rows[0].id;
    await audit(c, { actor: actorName(u), action: "document.create", entity: "document", entityId: id, data: { ref, amount, currency: line.currency, budgetLineId: line.id, commitment: commitment?.ref, offline: clientRef ? true : undefined } });
    return { id, ref };
  };
  return opts.c ? body(opts.c) : tx(body);
}

function checkVersion(doc: any, version?: number) {
  if (version !== undefined && version !== null && Number(version) !== doc.version) throw conflict("document.stale", { current: doc.version });
}

async function notifyNext(c: Db, doc: any, status: string) {
  const key = { SUBMITTED: "doc.awaiting_ministry", AWAITING_VISA: "doc.awaiting_visa", AWAITING_RTO: "doc.awaiting_rto", AWAITING_HQ: "doc.awaiting_hq" }[status];
  if (!key) return;
  const role = STEPS[status].role;
  let orgId: string | undefined;
  if (status === "SUBMITTED") orgId = doc.ministry_id;
  if (status === "AWAITING_VISA") orgId = (await c.query("SELECT id FROM orgs WHERE kind = 'CONTROLLER' AND parent_id = $1", [doc.ministry_id])).rows[0]?.id;
  if (status === "AWAITING_RTO") orgId = doc.rto_id;
  await notify(c, { role, orgId, key, params: { ref: doc.ref, amount: doc.amount }, documentId: doc.id });
  for (const userId of await delegatesOf(c, role, role === "TREASURY_HQ" ? undefined : orgId)) {
    await notify(c, { userId, key, params: { ref: doc.ref, amount: doc.amount, delegated: true }, documentId: doc.id });
  }
}

export async function submitDocument(u: AuthUser, id: number, version?: number) {
  return tx(async c => {
    const doc = await loadDoc(c, id, true);
    if (!(await allowedActions(c, u, doc)).includes("submit")) throw forbidden("document.action_not_allowed");
    checkVersion(doc, version);
    const funds = await fundsFor(c, doc, doc.amount);
    if (!funds.ok) throw fundsError(doc, funds, doc.amount);
    const avail = { available: funds.available };
    const route = await routeFor(c, doc.ministry_id);
    // drawn on a commitment: the Financial Controller's visa was given on the commitment
    const visa = !doc.commitment_id && route.includes("VISA") && doc.amount * (await fxRate(doc.currency, undefined, c)) >= (await visaThreshold(c, doc.ministry_id)); // threshold in SYP
    const first = routeStatuses(route, visa)[0];
    await c.query("UPDATE documents SET status = $3, visa_required = $2, route = $4, version = version + 1, updated_at = now() WHERE id = $1", [id, visa, first, route]);
    const ap = await c.query("INSERT INTO approvals (document_id, step, decision, actor_id, amount, checks) VALUES ($1,'SPENDING_UNIT','SUBMITTED',$2,$3,$4) RETURNING id",
      [id, u.id, doc.amount, JSON.stringify([{ key: funds.commitment ? "check.budget_commitment" : "check.budget", ok: true, params: { available: avail.available, amount: doc.amount, commitment: funds.commitment ?? undefined } }])]);
    await signApproval(c, ap.rows[0].id);
    await audit(c, { actor: actorName(u), action: "document.submit", entity: "document", entityId: id, data: { status: { from: "DRAFT", to: first }, reserved: doc.amount, visaRequired: visa, route } });
    await notifyNext(c, { ...doc, status: first }, first);
    return { status: first, visaRequired: visa, route };
  });
}

export async function actOnDocument(u: AuthUser, id: number, action: Action, input: { reason?: string; version?: number }) {
  return tx(async c => {
    const doc = await loadDoc(c, id, true);
    const step = STEPS[doc.status];
    const who = step && action in step.actions ? await actingIdentity(c, u, doc) : null;
    if (!who) throw forbidden("document.action_not_allowed");
    if (await alreadyDecided(c, u, doc)) throw forbidden("document.segregation_of_duties");
    const onBehalfOf = who.id !== u.id ? who : null;
    checkVersion(doc, input.version);
    const reason = (input.reason ?? "").trim();
    const negative = action === "reject" || action === "refuse_visa";
    if (negative) {
      const min = (await getRule("REJECTION_REASON_MIN", [], undefined, c))?.chars ?? 10;
      if (reason.length < min) throw badRequest("document.reason_required", { min });
    }

    let next = step.actions[action]!;
    if (next === "NEXT") next = nextStatus(doc.route, doc.visa_required, doc.status);

    // second-level controls run at the Regional Treasury step, or at HQ when the route has no RTO step
    const route: string[] = doc.route ?? DEFAULT_ROUTE;
    let checks: any = null;
    if ((doc.status === "AWAITING_RTO" && action === "approve") || (doc.status === "AWAITING_HQ" && action === "authorise" && !route.includes("RTO"))) {
      checks = await rtoChecks(c, doc);
      if (checks.some((k: any) => !k.ok)) throw conflict("document.checks_failed", { checks });
    }

    await c.query("UPDATE documents SET status = $2, version = version + 1, updated_at = now() WHERE id = $1", [id, next]);
    const ap = await c.query("INSERT INTO approvals (document_id, step, decision, actor_id, reason, checks, amount, on_behalf_of) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [id, step.step, DECISION[action], u.id, reason || null, checks ? JSON.stringify(checks) : null, doc.amount, onBehalfOf?.id ?? null]);
    await signApproval(c, ap.rows[0].id); // electronic signature (Law 3/2014)

    let paymentOrder: any = null;
    if (next === "AUTHORISED") {
      // FP 4.5.16: a frozen claim is not turned into a payment order
      const fz = await paymentFreezeFor(c, doc);
      if (fz) throw conflict("payment.frozen", { freeze: fz.id, reason: fz.reason, by: fz.frozen_by_name });
      // FP 4.4.1: a payment order only when the sub-warrant (or sub-sub-warrant) still covers the claim
      const sw = await subWarrantPosition(c, doc);
      if (!sw.ok) throw conflict("payment.sub_warrant_exceeded", { tier: sw.tier, balance: sw.balance, amount: doc.amount });
      // SYP is paid from the TSA; a donor-funded line in foreign currency from its designated account
      const acct = (await getRule("TSA_DEBIT_ACCOUNT", [`CUR:${doc.currency}`], undefined, c))?.account ?? "TSA-CBS-0001";
      const rate = await fxRate(doc.currency, undefined, c);
      const seq = (await c.query("SELECT nextval('po_ref_seq') AS n")).rows[0].n;
      const ref = `PO-${new Date().getFullYear()}-${String(seq).padStart(6, "0")}`;
      paymentOrder = (await c.query(
        `INSERT INTO payment_orders (ref, document_id, amount, debit_account, via_tsa, beneficiary_name, beneficiary_iban, currency, fx_rate, method)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, ref, status, amount::float8 AS amount, currency, fx_rate::float8 AS fx_rate, debit_account, via_tsa, method`,
        [ref, id, doc.amount, acct, doc.currency === "SYP", doc.supplier_name, doc.supplier_iban, doc.currency, doc.currency === "SYP" ? null : rate, doc.payment_method ?? "EFT"])).rows[0];
      await audit(c, { actor: actorName(u), action: "payment_order.issue", entity: "payment_order", entityId: paymentOrder.id, data: { ref, documentId: id, amount: doc.amount, currency: doc.currency, fxRate: doc.currency === "SYP" ? undefined : rate, debitAccount: acct } });
    }

    await audit(c, { actor: actorName(u), action: `document.${action}`, entity: "document", entityId: id, data: { status: { from: doc.status, to: next }, reason: reason || undefined, checks: checks ?? undefined, onBehalfOf: onBehalfOf?.username } });

    if (next === "REJECTED") {
      await notify(c, { userId: doc.created_by, key: "doc.rejected", params: { ref: doc.ref, reason, by: u.role }, documentId: id });
    } else if (next === "AUTHORISED") {
      await notify(c, { userId: doc.created_by, key: "doc.authorised", params: { ref: doc.ref, po: paymentOrder.ref }, documentId: id });
    } else {
      await notifyNext(c, doc, next);
    }
    return { status: next, paymentOrder };
  });
}

/**
 * Amendment by the spending unit. A reduction keeps the approvals already
 * given; an increase re-checks funds and sends the request back to the
 * ministry, recalculating whether a visa is needed.
 */
export async function amendDocument(u: AuthUser, id: number, input: { amount: number; reason: string; version?: number }) {
  return tx(async c => {
    const doc = await loadDoc(c, id, true);
    if (!(await allowedActions(c, u, doc)).includes("amend")) throw forbidden("document.action_not_allowed");
    checkVersion(doc, input.version);
    const amount = Number(input.amount);
    const reason = (input.reason ?? "").trim();
    if (!(amount > 0) || amount === doc.amount) throw badRequest("document.invalid_amount");
    const min = (await getRule("REJECTION_REASON_MIN", [], undefined, c))?.chars ?? 10;
    if (reason.length < min) throw badRequest("document.reason_required", { min });

    const route: string[] = doc.route ?? DEFAULT_ROUTE;
    const visa = !doc.commitment_id && route.includes("VISA") && amount * (await fxRate(doc.currency, undefined, c)) >= (await visaThreshold(c, doc.ministry_id));
    let status = doc.status;
    if (amount > doc.amount) {
      const funds = await fundsFor(c, doc, amount);
      if (!funds.ok) throw fundsError(doc, funds, amount);
      status = routeStatuses(route, visa)[0]; // back to the start of the route
    } else if (doc.status === "AWAITING_VISA" && !visa) {
      status = nextStatus(route, true, "AWAITING_VISA");
    }
    await c.query("UPDATE documents SET amount = $2, status = $3, visa_required = $4, version = version + 1, updated_at = now() WHERE id = $1",
      [id, amount, status, visa]);
    const ap = await c.query("INSERT INTO approvals (document_id, step, decision, actor_id, reason, amount) VALUES ($1,'SPENDING_UNIT','AMENDED',$2,$3,$4) RETURNING id",
      [id, u.id, reason, amount]);
    await signApproval(c, ap.rows[0].id);
    await audit(c, { actor: actorName(u), action: "document.amend", entity: "document", entityId: id,
      data: { amount: { from: doc.amount, to: amount }, status: { from: doc.status, to: status }, reason } });
    if (status !== doc.status) await notifyNext(c, { ...doc, amount }, status);
    else if (STEPS[status]) await notify(c, { role: STEPS[status].role, key: "doc.amended", params: { ref: doc.ref, from: doc.amount, to: amount }, documentId: id });
    return { status, amount };
  });
}

export async function getDocument(u: AuthUser, id: number) {
  const c = db();
  const ids = await identities(c, u);
  const f = visibleTo(ids, "d", 2);
  const r = await c.query(`SELECT d.*, d.amount::float8 AS amount FROM documents d WHERE d.id = $1 AND ${f.sql}`, [id, ...f.vals]);
  const doc = r.rows[0];
  if (!doc) throw notFound("document.not_found");
  const orgIds = [doc.spending_unit_id, doc.ministry_id, doc.rto_id];
  const orgs = Object.fromEntries((await c.query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE id = ANY($1)", [orgIds])).rows.map(o => [o.id, o]));
  const line = (await c.query("SELECT id, name_en, name_ar, name_fr, economic, programme, currency FROM budget_lines WHERE id = $1", [doc.budget_line_id])).rows[0];
  const approvals = (await c.query(
    `SELECT a.id, a.step, a.decision, a.reason, a.checks, a.amount::float8 AS amount, a.created_at, a.signature IS NOT NULL AS signed, a.key_fingerprint, u.username, u.full_name_en, u.full_name_ar, u.role,
            b.username AS behalf_username, b.full_name_en AS behalf_en, b.full_name_ar AS behalf_ar
       FROM approvals a JOIN users u ON u.id = a.actor_id LEFT JOIN users b ON b.id = a.on_behalf_of WHERE a.document_id = $1 ORDER BY a.id`, [id])).rows;
  const paymentOrders = (await c.query(
    `SELECT id, ref, document_id, amount::float8 AS amount, currency, fx_rate::float8 AS fx_rate, debit_account, beneficiary_iban, status, end_to_end_id, cbs_status, cbs_reason, created_at, sent_at, settled_at, returned_at, paid_at, replaces_id,
            method, cancel_code, cancel_reason, cancelled_at
       FROM payment_orders WHERE document_id = $1 ORDER BY id`, [id])).rows;
  const paymentOrder = paymentOrders[paymentOrders.length - 1] ?? null; // the current order; earlier ones were replaced
  const actions = await allowedActions(c, u, doc, ids);
  const route: string[] = doc.route ?? DEFAULT_ROUTE;
  const checks = doc.status === "AWAITING_RTO" || (doc.status === "AWAITING_HQ" && !route.includes("RTO")) ? await rtoChecks(c, doc) : null;
  const delegatedFrom = actions.length && doc.status in STEPS ? (await actingIdentity(c, u, doc, ids)) : null;
  const availability = await lineAvailability(c, doc.budget_line_id); // after this request's reservation
  const commitment = doc.commitment_id ? (await c.query(
    "SELECT id, ref, status, amount::float8 AS amount, commitment_consumed(id)::float8 AS drawn FROM commitments WHERE id = $1", [doc.commitment_id])).rows[0] : null;
  const routeSteps = route.filter(st => st !== "VISA" || doc.visa_required || doc.status === "DRAFT");
  return { ...doc, orgs, line, approvals, paymentOrder, paymentOrders, actions, checks, availability, routeSteps, commitment,
    actingFor: delegatedFrom && delegatedFrom.id !== u.id ? { username: delegatedFrom.username, name: delegatedFrom.name } : null };
}

/** The statuses in which each role has something to do: the inbox looks only at those. */
const INBOX_STATUSES: Record<string, string[]> = {
  SPENDING_UNIT: ["DRAFT"], MINISTRY_APPROVER: ["SUBMITTED"], FIN_CONTROLLER: ["AWAITING_VISA"], REGIONAL_TREASURY: ["AWAITING_RTO"], TREASURY_HQ: ["AWAITING_HQ"],
};

/**
 * The 200 most recently changed requests the user may see; the inbox and "mine" are
 * filtered in the query itself, so at national volumes nothing waiting is missed
 * because newer requests from elsewhere fill the list.
 */
export async function listDocuments(u: AuthUser, scope: string) {
  const c = db();
  const ids = await identities(c, u);
  const f = visibleTo(ids, "d", 1);
  const vals = [...f.vals];
  let extra = "";
  if (scope === "inbox") {
    const statuses = [...new Set(ids.flatMap(i => INBOX_STATUSES[i.role] ?? []))];
    if (!statuses.length) return [];
    extra = ` AND d.status IN (${statuses.map(s => { vals.push(s); return "$" + vals.length; }).join(",")})`;
  } else if (scope === "mine") {
    vals.push(u.id);
    extra = ` AND d.created_by = $${vals.length}`;
  }
  const r = await c.query(
    `SELECT d.id, d.ref, d.status, d.route, d.version, d.amount::float8 AS amount, d.supplier_name, d.description, d.budget_line_id, d.spending_unit_id, d.ministry_id, d.rto_id,
            d.visa_required, d.created_by, d.updated_at, o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr
       FROM documents d JOIN orgs o ON o.id = d.spending_unit_id WHERE (${f.sql})${extra} ORDER BY d.updated_at DESC LIMIT 200`, vals);
  if (scope === "inbox") return inboxOnly(c, u, ids, r.rows);
  return r.rows;
}

/**
 * The same test as allowedActions (minus "amend"), for a whole list in two queries rather
 * than one or two per request: an approver's inbox at national volumes holds thousands.
 */
async function inboxOnly(c: Db, u: AuthUser, ids: Identity[], rows: any[]) {
  if (!rows.length) return rows;
  const fcMinistry = new Map<string, string>();
  const fcOrgs = [...new Set(ids.filter(i => i.role === "FIN_CONTROLLER").map(i => i.orgId))];
  if (fcOrgs.length) for (const o of (await c.query(`SELECT id, parent_id FROM orgs WHERE id IN (${fcOrgs.map((_, i) => "$" + (i + 1)).join(",")})`, fcOrgs)).rows) fcMinistry.set(o.id, o.parent_id);
  const decided = new Map<number, Set<string>>(); // request -> steps this person already decided
  const docIds = rows.map(d => d.id);
  for (const a of (await c.query(`SELECT document_id, step FROM approvals WHERE document_id IN (${docIds.map((_, i) => "$" + (i + 2)).join(",")}) AND step <> 'SPENDING_UNIT' AND (actor_id = $1 OR on_behalf_of = $1)`, [u.id, ...docIds])).rows) {
    if (!decided.has(a.document_id)) decided.set(a.document_id, new Set());
    decided.get(a.document_id)!.add(a.step);
  }
  const actor = (id: Identity, d: any) => {
    const s = STEPS[d.status];
    if (!s || s.role !== id.role) return false;
    switch (id.role) {
      case "MINISTRY_APPROVER": return id.orgId === d.ministry_id;
      case "FIN_CONTROLLER": return fcMinistry.get(id.orgId) === d.ministry_id;
      case "REGIONAL_TREASURY": return id.orgId === d.rto_id;
      case "TREASURY_HQ": return true;
      default: return false;
    }
  };
  return rows.filter(d => {
    if (d.status === "DRAFT") return u.role === "SPENDING_UNIT" && u.orgId === d.spending_unit_id;
    if (!STEPS[d.status] || !ids.some(id => actor(id, d))) return false;
    const steps = decided.get(d.id);
    const already = (steps && [...steps].some(st => st !== STEPS[d.status].step)) || d.created_by === u.id;
    return !already;
  });
}

/** Visibility for a user and the people who delegated to them. */
function visibleTo(ids: Identity[], alias: string, start: number) {
  const parts: string[] = [], vals: any[] = [];
  for (const id of ids) {
    const f = scopeFilter(id, alias, start + vals.length);
    parts.push(`(${f.sql})`); vals.push(...f.vals);
  }
  return { sql: `(${parts.join(" OR ")})`, vals }; // bracketed: callers AND it with other conditions
}
