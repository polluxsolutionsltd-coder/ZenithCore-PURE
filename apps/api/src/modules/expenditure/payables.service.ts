/**
 * FP 4.2.3, 4.4.1, 4.5.x – accounts payable after a claim is authorised.
 *
 *  - Authorisation reversal (4.2.3): Treasury HQ reverses the authorisation of a claim while its
 *    payment data has not gone to payment yet (the order not sent to the bank, no cheque printed, no
 *    cash advice prepared). The claim returns to "awaiting authorisation"; afterwards it is locked.
 *  - Sub-warrant balances (4.4.1): for each line (and agency) the limit under the sub-warrant (or
 *    sub-sub-warrant), the amounts gone into payment orders and paid, and the balance.
 *  - Cheques (4.5.9, 4.5.10): a cheque register per bank account and year with the starting number;
 *    cheques printed for selected payment orders in sequence, details checked against the claim and
 *    recorded with the bank details; a Cheque Usage report per batch; manual cheques with unique
 *    numbers; cheques cleared for reconciliation, outstanding ones listed.
 *  - Cash disbursement advices (4.5.15): authorisation to a bank branch to release cash to a named
 *    employee of a remote unit; transmitted electronically where the branch's link is reliable,
 *    otherwise printed for the courier.
 *  - Payment freezes (4.5.16): by vendor, invoice number, spending unit, economic code, amount or all
 *    claims; freezing needs the user's password again, unfreezing a super user's password.
 *  - Cancellation of payment orders (4.5.19): for a mistake, a frozen or closed vendor account, invalid
 *    data or an administrative decision; status "Cancelled" with date and reason, reversal entries if
 *    it was posted, the claim back to its status before the order, a cancellation advice to the unit;
 *    the number is never reused and the claim can be paid again under a new order.
 *  - Payment data (4.5.12): analysis by budgetary or extra-budgetary, payment method, spending unit,
 *    period, economic classification and governorate.
 */
import crypto from "node:crypto";
import { db, tx, type Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";
import { checkPasswordAsync } from "../../lib/security.js";
import { postSettlement } from "../payments/payments.service.js";
import { startOutbound, updateOutbound } from "../integration/gateway.service.js";
import { LIVE_PO, paymentFreezeFor } from "./controls.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const thisYear = () => new Date().getFullYear();
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const HQ = ["TREASURY_HQ"];
const READERS = ["TREASURY_HQ", "REGIONAL_TREASURY", "ACCOUNTANT", "ADMIN", "AUDITOR"];

async function minReason(c: Db) { return (await getRule("REJECTION_REASON_MIN", [], undefined, c))?.chars ?? 10; }
async function confirmPassword(c: Db, u: AuthUser, password?: string) {
  const h = (await c.query("SELECT password_hash FROM users WHERE id = $1", [u.id])).rows[0]?.password_hash;
  if (!password || !h || !(await checkPasswordAsync(String(password), h))) throw forbidden("payment.password_required");
}
async function loadPo(c: Db, id: number) {
  const po = (await c.query(
    `SELECT p.*, p.amount::float8 AS amt, d.ref AS document_ref, d.status AS document_status, d.spending_unit_id, d.ministry_id, d.created_by AS doc_creator, d.version
       FROM payment_orders p JOIN documents d ON d.id = p.document_id WHERE p.id = $1 FOR UPDATE OF p`, [id])).rows[0];
  if (!po) throw notFound("payment.not_found");
  return po;
}

/* ---------------- cancellation of payment orders, and authorisation reversal ---------------- */

const CODES = ["MISTAKE", "ACCOUNT_FROZEN", "INVALID_DATA", "ADMINISTRATIVE"];

/** Whether the order's payment data has gone to payment: sent to the bank, a cheque printed, a cash advice made. */
async function inPayment(c: Db, po: any) {
  const cheque = (await c.query("SELECT cheque_no, status FROM cheques WHERE payment_order_id = $1 AND status <> 'VOID'", [po.id])).rows[0];
  const advice = (await c.query("SELECT ref, status FROM cash_advices WHERE payment_order_id = $1 AND status <> 'CANCELLED'", [po.id])).rows[0];
  return { sent: !!po.sent_at, cheque, advice, any: !!po.sent_at || !!cheque || !!advice };
}

async function cancelOrder(c: Db, u: AuthUser, po: any, code: string, reason: string, cancelledOn: string) {
  const p = await inPayment(c, po);
  // an order still at the bank, or money gone and not returned, cannot be cancelled
  if (po.status === "SENDING") throw conflict("payment.at_bank");
  if (po.status === "SETTLED" && po.method === "EFT") throw conflict("payment.already_paid");
  if (p.cheque?.status === "CLEARED") throw conflict("payment.cheque_cleared", { cheque: p.cheque.cheque_no });
  if (p.advice && p.advice.status !== "PREPARED") throw conflict("payment.cash_released", { advice: p.advice.ref });
  if ((await c.query("SELECT 1 FROM payment_orders WHERE replaces_id = $1", [po.id])).rows.length) throw conflict("payment.already_reissued");
  if (p.cheque) await c.query("UPDATE cheques SET status = 'VOID', void_reason = $2 WHERE payment_order_id = $1 AND status = 'ISSUED'", [po.id, `Payment order cancelled: ${reason}`]);
  if (p.advice) await c.query("UPDATE cash_advices SET status = 'CANCELLED' WHERE payment_order_id = $1 AND status = 'PREPARED'", [po.id]);
  // reversal entries, when the payment was posted and not already reversed by a bank return
  const posted = (await c.query("SELECT account, budget_line_id, debit, credit, fc_currency, fc_amount FROM ledger_entries WHERE source = 'payment_order' AND source_ref = $1 AND journal = $2", [po.ref, `PAY-${po.ref}`])).rows;
  const reversed = (await c.query("SELECT 1 FROM ledger_entries WHERE source = 'payment_order' AND source_ref = $1 AND journal IN ($2, $3) LIMIT 1", [po.ref, `RTN-${po.ref}`, `CAN-${po.ref}`])).rows.length;
  if (posted.length && !reversed) {
    for (const l of posted) await c.query(
      "INSERT INTO ledger_entries (journal, account, budget_line_id, debit, credit, source, source_ref, memo, fc_currency, fc_amount, value_date) VALUES ($1,$2,$3,$4,$5,'payment_order',$6,$7,$8,$9,$10)",
      [`CAN-${po.ref}`, l.account, l.budget_line_id, l.credit, l.debit, po.ref, `Reversal – payment order cancelled (${code})`, l.fc_currency, l.fc_amount, cancelledOn]);
  }
  await c.query("UPDATE payment_orders SET status = 'CANCELLED', cancelled_at = $2::date, cancelled_by = $3, cancel_code = $4, cancel_reason = $5 WHERE id = $1", [po.id, cancelledOn, u.id, code, reason]);
  // the claim goes back to where it stood before the order was generated: awaiting Treasury HQ
  await c.query("UPDATE documents SET status = 'AWAITING_HQ', version = version + 1, updated_at = now() WHERE id = $1", [po.document_id]);
  await c.query("INSERT INTO approvals (document_id, step, decision, actor_id, reason, amount) VALUES ($1,'HQ',$2,$3,$4,$5)",
    [po.document_id, code === "AUTH_REVERSED" ? "AUTHORISATION_REVERSED" : "PAYMENT_ORDER_CANCELLED", u.id, reason, po.amt]);
  return { reversed: posted.length > 0 && !reversed, voidedCheque: p.cheque ? Number(p.cheque.cheque_no) : null };
}

export async function cancelPaymentOrder(u: AuthUser, id: number, x: { code?: string; reason?: string; date?: string }) {
  if (!HQ.includes(u.role)) throw forbidden();
  if (!CODES.includes(x.code ?? "")) throw badRequest("payment.invalid_cancel_code");
  const reason = (x.reason ?? "").trim();
  const on = x.date && isDate(x.date) ? x.date : new Date().toISOString().slice(0, 10);
  return tx(async c => {
    if (reason.length < await minReason(c)) throw badRequest("payment.reason_required", { min: await minReason(c) });
    const po = await loadPo(c, id);
    if (po.status === "CANCELLED") throw conflict("payment.already_cancelled");
    const r = await cancelOrder(c, u, po, x.code!, reason, on);
    await audit(c, { actor: u.username, action: "payment_order.cancel", entity: "payment_order", entityId: id, data: { ref: po.ref, code: x.code, reason, date: on, ...r, document: po.document_ref } });
    await notify(c, { role: "SPENDING_UNIT", orgId: po.spending_unit_id, key: "po.cancelled", params: { ref: po.ref, request: po.document_ref, reason }, documentId: po.document_id });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: po.ministry_id, key: "po.cancelled", params: { ref: po.ref, request: po.document_ref, reason }, documentId: po.document_id });
    return { id, ref: po.ref, status: "CANCELLED", documentStatus: "AWAITING_HQ", ...r };
  });
}

/** FP 4.2.3: reverse a claim's authorisation before its payment data has gone to payment. */
export async function reverseAuthorisation(u: AuthUser, documentId: number, x: { reason?: string }) {
  if (!HQ.includes(u.role)) throw forbidden();
  const reason = (x.reason ?? "").trim();
  return tx(async c => {
    if (reason.length < await minReason(c)) throw badRequest("payment.reason_required", { min: await minReason(c) });
    const d = (await c.query("SELECT * FROM documents WHERE id = $1 FOR UPDATE", [documentId])).rows[0];
    if (!d) throw notFound("document.not_found");
    if (d.status !== "AUTHORISED") throw conflict("document.not_authorised");
    const poRow = (await c.query("SELECT id FROM payment_orders WHERE document_id = $1 AND status <> 'CANCELLED' ORDER BY id DESC LIMIT 1", [documentId])).rows[0];
    if (!poRow) throw conflict("document.not_authorised");
    const po = await loadPo(c, poRow.id);
    const p = await inPayment(c, po);
    if (p.any || po.status !== "ISSUED") throw conflict("document.in_payables", { ref: po.ref, status: po.status }); // locked once it has gone to payment
    await cancelOrder(c, u, po, "AUTH_REVERSED", reason, new Date().toISOString().slice(0, 10));
    await audit(c, { actor: u.username, action: "document.authorisation_reverse", entity: "document", entityId: documentId, data: { ref: d.ref, paymentOrder: po.ref, reason, status: { from: "AUTHORISED", to: "AWAITING_HQ" } } });
    await notify(c, { userId: d.created_by, key: "doc.auth_reversed", params: { ref: d.ref, reason }, documentId });
    return { id: documentId, status: "AWAITING_HQ", cancelledOrder: po.ref };
  });
}

/* ---------------- sub-warrant balances (FP 4.4.1) ---------------- */

export async function subWarrantBalances(u: AuthUser, q: { ministryId?: string; unitId?: string } = {}) {
  if (![...READERS, "MINISTRY_APPROVER", "SPENDING_UNIT", "BUDGET_DIRECTOR"].includes(u.role)) throw forbidden();
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : q.unitId ?? null;
  const ministry = u.role === "MINISTRY_APPROVER" ? u.orgId : q.ministryId ?? null;
  const rows = (await db().query(
    `WITH x AS (
       SELECT b.id AS line, NULL::text AS agency, b.spending_unit_id, b.ministry_id, b.currency, b.name_en, b.name_ar, b.name_fr,
              CASE WHEN b.released IS NULL THEN NULL ELSE LEAST(b.released, b.allotment) END AS lim
         FROM budget_lines b WHERE b.year = $1
       UNION ALL
       SELECT b.id, s.recipient_id, b.spending_unit_id, b.ministry_id, b.currency, b.name_en, b.name_ar, b.name_fr, agency_allocated(b.id, s.recipient_id)
         FROM budget_lines b JOIN (SELECT DISTINCT l.budget_line_id, w.recipient_id FROM sub_warrant_lines l JOIN sub_warrants w ON w.id = l.sub_warrant_id WHERE w.tier = 3) s ON s.budget_line_id = b.id
        WHERE b.year = $1)
     SELECT x.*, COALESCE(o.name_en, '') AS agency_en, o.name_ar AS agency_ar, o.name_fr AS agency_fr,
            COALESCE((SELECT SUM(p.amount) FROM payment_orders p JOIN documents d ON d.id = p.document_id WHERE d.budget_line_id = x.line AND ${LIVE_PO}
                       AND (x.agency IS NULL OR d.agency_id = x.agency)), 0)::float8 AS in_payment,
            COALESCE((SELECT SUM(p.amount) FROM payment_orders p JOIN documents d ON d.id = p.document_id WHERE d.budget_line_id = x.line AND p.status = 'SETTLED'
                       AND (x.agency IS NULL OR d.agency_id = x.agency)), 0)::float8 AS paid
       FROM x LEFT JOIN orgs o ON o.id = x.agency
      WHERE ($2::text IS NULL OR x.spending_unit_id = $2) AND ($3::text IS NULL OR x.ministry_id = $3)
      ORDER BY x.line, x.agency NULLS FIRST`, [thisYear(), unit, ministry])).rows;
  return rows.map((r: any) => ({ ...r, limit: r.lim === null ? null : Number(r.lim), balance: r.lim === null ? null : money(Number(r.lim) - r.in_payment) }));
}

/* ---------------- cheques (FP 4.5.9, 4.5.10) ---------------- */

export async function createChequeRegister(u: AuthUser, x: { bankAccount?: string; year?: number; firstNo?: number; bankCode?: string }) {
  if (!HQ.includes(u.role)) throw forbidden();
  const year = Number(x.year ?? thisYear()), first = Number(x.firstNo);
  if (!Number.isInteger(first) || first <= 0) throw badRequest("cheque.invalid_number");
  if (!x.bankCode?.trim()) throw badRequest("cheque.bank_code_required");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM bank_accounts WHERE id = $1 AND active", [x.bankAccount])).rows.length) throw badRequest("cheque.unknown_account");
    if ((await c.query("SELECT 1 FROM cheque_registers WHERE bank_account = $1 AND year = $2", [x.bankAccount, year])).rows.length) throw conflict("cheque.register_exists");
    // numbers already used on the account (manual cheques) cannot be handed out again
    const used = Number((await c.query("SELECT COALESCE(MAX(cheque_no), 0) AS m FROM cheques WHERE bank_account = $1", [x.bankAccount])).rows[0].m);
    if (first <= used) throw conflict("cheque.number_used", { last: used });
    const r = (await c.query("INSERT INTO cheque_registers (bank_account, year, first_no, next_no, bank_code, created_by) VALUES ($1,$2,$3,$3,$4,$5) RETURNING id",
      [x.bankAccount, year, first, String(x.bankCode).trim(), u.id])).rows[0];
    await audit(c, { actor: u.username, action: "cheque.register_create", entity: "cheque_register", entityId: r.id, data: { bankAccount: x.bankAccount, year, firstNo: first } });
    return { id: r.id };
  });
}

export async function listChequeRegisters(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT r.id, r.bank_account, r.year, r.first_no::float8 AS first_no, r.next_no::float8 AS next_no, r.bank_code, a.name_en, a.name_ar, a.name_fr,
            (SELECT COUNT(*) FROM cheques q WHERE q.register_id = r.id)::int AS issued
       FROM cheque_registers r JOIN bank_accounts a ON a.id = r.bank_account ORDER BY r.year DESC, r.bank_account`)).rows;
}

/** Payment orders waiting for a cheque, or for a cash advice. */
export async function awaitingPayment(u: AuthUser, method: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  if (!["CHEQUE", "CASH"].includes(method)) throw badRequest("payment.invalid_method");
  const rows = (await db().query(
    `SELECT p.id, p.ref, p.amount::float8 AS amount, p.currency, p.beneficiary_name, p.beneficiary_iban, p.debit_account, p.created_at, d.id AS document_id, d.ref AS document_ref,
            d.spending_unit_id, o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr, o.governorate
       FROM payment_orders p JOIN documents d ON d.id = p.document_id JOIN orgs o ON o.id = d.spending_unit_id
      WHERE p.status = 'ISSUED' AND p.method = $1
        AND NOT EXISTS (SELECT 1 FROM cash_advices a WHERE a.payment_order_id = p.id AND a.status <> 'CANCELLED')
      ORDER BY p.id`, [method])).rows;
  for (const r of rows) r.frozen = !!(await paymentFreezeFor(db(), { id: r.document_id }));
  return rows;
}

/** Prints cheques for the selected payment orders, numbered from the register of the account chosen. */
export async function printCheques(u: AuthUser, x: { paymentOrderIds?: number[]; bankAccount?: string; printer?: string }) {
  if (!HQ.includes(u.role)) throw forbidden();
  const ids = Array.isArray(x.paymentOrderIds) ? [...new Set(x.paymentOrderIds.map(Number))] : [];
  if (!ids.length) throw badRequest("cheque.none_selected");
  const printer = String(x.printer ?? "").trim();
  if (!printer) throw badRequest("cheque.printer_required");
  return tx(async c => {
    const reg = (await c.query("SELECT * FROM cheque_registers WHERE bank_account = $1 AND year = $2 FOR UPDATE", [x.bankAccount, thisYear()])).rows[0];
    if (!reg) throw conflict("cheque.no_register", { account: x.bankAccount, year: thisYear() });
    const batchRef = `CHQ-${thisYear()}-${String((await c.query("SELECT nextval('cheque_batch_seq') AS n")).rows[0].n).padStart(5, "0")}`;
    const batch = (await c.query("INSERT INTO cheque_batches (ref, register_id, printer, printed_by) VALUES ($1,$2,$3,$4) RETURNING id", [batchRef, reg.id, printer, u.id])).rows[0];
    let next = Number(reg.next_no);
    const out: any[] = [];
    for (const id of ids.sort((a, b) => a - b)) {
      const po = await loadPo(c, id);
      if (po.status !== "ISSUED" || po.method !== "CHEQUE") throw conflict("cheque.not_payable", { ref: po.ref, status: po.status, method: po.method });
      const fz = await paymentFreezeFor(c, { id: po.document_id });
      if (fz) throw conflict("payment.frozen", { freeze: fz.id, reason: fz.reason, ref: po.ref });
      // amount and payee must be those of the claim (and its commitment)
      const d = (await c.query(
        `SELECT d.amount::float8 AS amount, d.supplier_name, d.supplier_iban, k.amount::float8 AS k_amount, s.address
           FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id LEFT JOIN suppliers s ON s.id = k.supplier_id OR (k.id IS NULL AND s.iban = d.supplier_iban) WHERE d.id = $1 LIMIT 1`, [po.document_id])).rows[0];
      if (money(d.amount) !== money(po.amt) || d.supplier_name !== po.beneficiary_name) throw conflict("cheque.details_mismatch", { ref: po.ref });
      // charged to the bank account chosen for the cheques
      if (po.debit_account !== reg.bank_account) await c.query("UPDATE payment_orders SET debit_account = $2 WHERE id = $1", [id, reg.bank_account]);
      const no = next++;
      await c.query(
        `INSERT INTO cheques (register_id, bank_account, cheque_no, batch_id, payment_order_id, payee, payee_address, amount, currency, bank_code, unit_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [reg.id, reg.bank_account, no, batch.id, id, po.beneficiary_name, d.address ?? null, po.amt, po.currency, reg.bank_code, po.spending_unit_id]);
      await c.query("UPDATE payment_orders SET status = 'SETTLED', settled_at = now(), paid_at = now() WHERE id = $1", [id]);
      await postSettlement(c, po.ref, id);
      await notify(c, { orgId: po.spending_unit_id, role: "SPENDING_UNIT", key: "po.cheque", params: { ref: po.ref, cheque: no }, documentId: po.document_id });
      out.push({ paymentOrder: po.ref, chequeNo: no, amount: po.amt, payee: po.beneficiary_name });
    }
    await c.query("UPDATE cheque_registers SET next_no = $2 WHERE id = $1", [reg.id, next]);
    await audit(c, { actor: u.username, action: "cheque.print", entity: "cheque_batch", entityId: batch.id, data: { ref: batchRef, account: reg.bank_account, printer, from: out[0].chequeNo, to: out[out.length - 1].chequeNo, cheques: out.length } });
    return { batchId: batch.id, ref: batchRef, cheques: out };
  });
}

/** A cheque drawn by hand: its number recorded on the payment order (unique on the account). */
export async function recordManualCheque(u: AuthUser, paymentOrderId: number, x: { chequeNo?: number; bankAccount?: string; bankCode?: string }) {
  if (!HQ.includes(u.role)) throw forbidden();
  const no = Number(x.chequeNo);
  if (!Number.isInteger(no) || no <= 0) throw badRequest("cheque.invalid_number");
  return tx(async c => {
    const po = await loadPo(c, paymentOrderId);
    if (po.status !== "ISSUED" || po.method !== "CHEQUE") throw conflict("cheque.not_payable", { ref: po.ref, status: po.status, method: po.method });
    const account = x.bankAccount ?? po.debit_account;
    if ((await c.query("SELECT 1 FROM cheques WHERE bank_account = $1 AND cheque_no = $2", [account, no])).rows.length) throw conflict("cheque.number_used", { chequeNo: no });
    const reg = (await c.query("SELECT * FROM cheque_registers WHERE bank_account = $1 AND year = $2", [account, thisYear()])).rows[0];
    if (reg && no >= Number(reg.next_no)) throw conflict("cheque.number_in_printed_range", { next: Number(reg.next_no) }); // kept for the printer's sequence
    const fz = await paymentFreezeFor(c, { id: po.document_id });
    if (fz) throw conflict("payment.frozen", { freeze: fz.id, reason: fz.reason, ref: po.ref });
    if (account !== po.debit_account) await c.query("UPDATE payment_orders SET debit_account = $2 WHERE id = $1", [po.id, account]);
    await c.query(`INSERT INTO cheques (register_id, bank_account, cheque_no, manual, payment_order_id, payee, amount, currency, bank_code, unit_id) VALUES ($1,$2,$3,TRUE,$4,$5,$6,$7,$8,$9)`,
      [reg?.id ?? null, account, no, po.id, po.beneficiary_name, po.amt, po.currency, x.bankCode ?? reg?.bank_code ?? "CBS", po.spending_unit_id]);
    await c.query("UPDATE payment_orders SET status = 'SETTLED', settled_at = now(), paid_at = now() WHERE id = $1", [po.id]);
    await postSettlement(c, po.ref, po.id);
    await audit(c, { actor: u.username, action: "cheque.manual", entity: "payment_order", entityId: po.id, data: { ref: po.ref, chequeNo: no, account } });
    return { paymentOrder: po.ref, chequeNo: no };
  });
}

export async function listCheques(u: AuthUser, q: { status?: string; batchId?: number; account?: string } = {}) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT q.id, q.cheque_no::float8 AS cheque_no, q.bank_account, q.bank_code, q.manual, q.payee, q.payee_address, q.amount::float8 AS amount, q.currency, q.status, q.issued_at,
            to_char(q.cleared_on,'YYYY-MM-DD') AS cleared_on, q.void_reason, q.unit_id, p.ref AS payment_order_ref, d.ref AS document_ref, b.ref AS batch_ref
       FROM cheques q JOIN payment_orders p ON p.id = q.payment_order_id JOIN documents d ON d.id = p.document_id LEFT JOIN cheque_batches b ON b.id = q.batch_id
      WHERE ($1::text IS NULL OR q.status = $1) AND ($2::int IS NULL OR q.batch_id = $2) AND ($3::text IS NULL OR q.bank_account = $3)
      ORDER BY q.bank_account, q.cheque_no DESC LIMIT 1000`, [q.status ?? null, q.batchId ?? null, q.account ?? null])).rows;
}

/** Cheques presented at the bank: cleared, for the reconciliation; the rest stay outstanding. */
export async function clearCheques(u: AuthUser, x: { bankAccount?: string; chequeNos?: number[]; clearedOn?: string }) {
  if (!["TREASURY_HQ", "ACCOUNTANT"].includes(u.role)) throw forbidden();
  const nos = Array.isArray(x.chequeNos) ? x.chequeNos.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
  if (!nos.length) throw badRequest("cheque.none_selected");
  if (!isDate(x.clearedOn)) throw badRequest("cheque.invalid_date");
  return tx(async c => {
    const done = (await c.query("UPDATE cheques SET status = 'CLEARED', cleared_on = $3 WHERE bank_account = $1 AND cheque_no = ANY($2) AND status = 'ISSUED' RETURNING cheque_no",
      [x.bankAccount, nos, x.clearedOn])).rows.map((r: any) => Number(r.cheque_no));
    const missing = nos.filter(n => !done.includes(n));
    await audit(c, { actor: u.username, action: "cheque.clear", entity: "bank_account", entityId: String(x.bankAccount), data: { cleared: done, notFound: missing, on: x.clearedOn } });
    return { cleared: done, notFound: missing };
  });
}

/** What the Cheque Usage report prints for a batch. */
export async function chequeBatch(u: AuthUser, batchId: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const b = (await db().query(
    `SELECT b.*, r.bank_account, r.bank_code, a.name_en AS account_en, a.name_ar AS account_ar, a.name_fr AS account_fr, us.username AS printed_by_name, us.full_name_en, us.full_name_ar
       FROM cheque_batches b JOIN cheque_registers r ON r.id = b.register_id JOIN bank_accounts a ON a.id = r.bank_account JOIN users us ON us.id = b.printed_by WHERE b.id = $1`, [batchId])).rows[0];
  if (!b) throw notFound("cheque.batch_not_found");
  const cheques = (await db().query(
    `SELECT q.cheque_no::float8 AS cheque_no, q.payee, q.payee_address, q.amount::float8 AS amount, q.currency, q.status, q.bank_code, q.bank_account, q.unit_id, q.issued_at,
            p.ref AS payment_order_ref, d.ref AS document_ref, d.description
       FROM cheques q JOIN payment_orders p ON p.id = q.payment_order_id JOIN documents d ON d.id = p.document_id WHERE q.batch_id = $1 ORDER BY q.cheque_no`, [batchId])).rows;
  return { ...b, cheques };
}

/* ---------------- cash disbursement advices (FP 4.5.15) ---------------- */

export async function listBranches(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT * FROM bank_branches ORDER BY bank_name, code")).rows;
}

export async function prepareCashAdvice(u: AuthUser, x: { paymentOrderId?: number; branchCode?: string; releaseDate?: string; collectorName?: string; collectorIdNo?: string; employeeNo?: string; purpose?: string }) {
  if (!["TREASURY_HQ", "REGIONAL_TREASURY"].includes(u.role)) throw forbidden();
  if (!isDate(x.releaseDate) || x.releaseDate! < new Date().toISOString().slice(0, 10)) throw badRequest("cash.invalid_release_date");
  if ((x.collectorName ?? "").trim().length < 3 || (x.collectorIdNo ?? "").trim().length < 5) throw badRequest("cash.collector_required");
  if ((x.purpose ?? "").trim().length < 5) throw badRequest("cash.purpose_required");
  return tx(async c => {
    const po = await loadPo(c, Number(x.paymentOrderId));
    if (po.status !== "ISSUED" || po.method !== "CASH") throw conflict("cash.not_payable", { ref: po.ref, status: po.status, method: po.method });
    if (u.role === "REGIONAL_TREASURY" && (await c.query("SELECT rto_id FROM documents WHERE id = $1", [po.document_id])).rows[0].rto_id !== u.orgId) throw forbidden();
    if ((await c.query("SELECT 1 FROM cash_advices WHERE payment_order_id = $1 AND status <> 'CANCELLED'", [po.id])).rows.length) throw conflict("cash.advice_exists");
    const br = (await c.query("SELECT * FROM bank_branches WHERE code = $1", [x.branchCode])).rows[0];
    if (!br) throw badRequest("cash.unknown_branch");
    if (x.employeeNo) {
      const e = (await c.query("SELECT 1 FROM payroll_employees WHERE employee_no = $1 AND active", [x.employeeNo])).rows[0];
      if (!e) throw badRequest("requisition.unknown_traveller");
    }
    const fz = await paymentFreezeFor(c, { id: po.document_id });
    if (fz) throw conflict("payment.frozen", { freeze: fz.id, reason: fz.reason, ref: po.ref });
    const ref = `CDA-${thisYear()}-${String((await c.query("SELECT nextval('cash_advice_seq') AS n")).rows[0].n).padStart(6, "0")}`;
    const r = (await c.query(
      `INSERT INTO cash_advices (ref, payment_order_id, branch_code, advice_date, release_date, collector_name, collector_id_no, employee_no, amount, currency, purpose, agency_id, prepared_by)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [ref, po.id, br.code, x.releaseDate, x.collectorName!.trim(), x.collectorIdNo!.trim(), x.employeeNo || null, po.amt, po.currency, x.purpose!.trim(), po.spending_unit_id, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "cash_advice.prepare", entity: "cash_advice", entityId: r.id, data: { ref, paymentOrder: po.ref, branch: br.code, amount: po.amt, collector: x.collectorName } });
    return { id: r.id, ref, channel: br.link_reliable ? "ELECTRONIC" : "COURIER" };
  });
}

/** Sends the advice: electronically where the branch's link is reliable, otherwise printed for the courier. Cash is then released. */
export async function sendCashAdvice(u: AuthUser, id: number, correlationId: string = crypto.randomUUID()) {
  if (!HQ.includes(u.role)) throw forbidden();
  const prepared = await tx(async c => {
    const a = (await c.query("SELECT a.*, b.link_reliable, b.bank_name, b.address AS branch_address FROM cash_advices a JOIN bank_branches b ON b.code = a.branch_code WHERE a.id = $1 FOR UPDATE OF a", [id])).rows[0];
    if (!a) throw notFound("cash.not_found");
    if (a.status !== "PREPARED") throw conflict("cash.already_sent");
    if (a.prepared_by === u.id) throw forbidden("document.segregation_of_duties");
    const po = await loadPo(c, a.payment_order_id);
    const fz = await paymentFreezeFor(c, { id: po.document_id });
    if (fz) throw conflict("payment.frozen", { freeze: fz.id, reason: fz.reason, ref: po.ref });
    return { a, po };
  });
  const { a, po } = prepared;
  const channel = a.link_reliable ? "ELECTRONIC" : "COURIER";
  if (channel === "ELECTRONIC") {
    const body = JSON.stringify({ advice: a.ref, bank: a.bank_name, branch: a.branch_code, releaseDate: a.release_date, collector: a.collector_name, idNo: a.collector_id_no, amount: Number(a.amount), currency: a.currency, purpose: a.purpose, paymentOrder: po.ref });
    const msg = await startOutbound(db(), { partner: "CBS", msgType: "cash.advice", correlationId, businessRef: a.ref, request: body });
    await updateOutbound(msg, { status: "DELIVERED", attempts: 1, httpStatus: 202, response: "SANDBOX: accepted for release", durationMs: 0 });
  }
  return tx(async c => {
    await c.query("UPDATE cash_advices SET status = $2, channel = $3, sent_by = $4, sent_at = now() WHERE id = $1", [id, channel === "ELECTRONIC" ? "TRANSMITTED" : "PRINTED", channel, u.id]);
    await c.query("UPDATE payment_orders SET status = 'SETTLED', settled_at = now(), paid_at = now() WHERE id = $1", [po.id]);
    await postSettlement(c, po.ref, po.id);
    await audit(c, { actor: u.username, action: "cash_advice.send", entity: "cash_advice", entityId: id, data: { ref: a.ref, channel, paymentOrder: po.ref, amount: Number(a.amount), correlationId } });
    await notify(c, { role: "SPENDING_UNIT", orgId: a.agency_id, key: "cash.released", params: { ref: a.ref, date: String(a.release_date).slice(0, 10) }, documentId: po.document_id });
    return { id, ref: a.ref, status: channel === "ELECTRONIC" ? "TRANSMITTED" : "PRINTED", channel };
  });
}

export async function listCashAdvices(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT a.id, a.ref, a.status, a.channel, a.amount::float8 AS amount, a.currency, a.purpose, a.collector_name, a.collector_id_no, a.employee_no,
            to_char(a.advice_date,'YYYY-MM-DD') AS advice_date, to_char(a.release_date,'YYYY-MM-DD') AS release_date, a.branch_code, b.bank_name, b.address AS branch_address, b.link_reliable,
            p.ref AS payment_order_ref, o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr, pu.username AS prepared_by_name, su.username AS sent_by_name, a.prepared_by
       FROM cash_advices a JOIN bank_branches b ON b.code = a.branch_code JOIN payment_orders p ON p.id = a.payment_order_id JOIN orgs o ON o.id = a.agency_id
       JOIN users pu ON pu.id = a.prepared_by LEFT JOIN users su ON su.id = a.sent_by ORDER BY a.id DESC LIMIT 300`)).rows
    .map((r: any) => ({ ...r, canSend: r.status === "PREPARED" && u.role === "TREASURY_HQ" && r.prepared_by !== u.id }));
}

export async function getCashAdvice(u: AuthUser, id: number) {
  const rows = await listCashAdvices(u);
  const a = rows.find((r: any) => r.id === id);
  if (!a) throw notFound("cash.not_found");
  return a;
}

/* ---------------- payment freezes (FP 4.5.16) ---------------- */

export async function freezePayments(u: AuthUser, x: { supplierId?: number; invoiceNo?: string; spendingUnitId?: string; economic?: string; minAmount?: number; allClaims?: boolean; reason?: string; password?: string }) {
  if (!["TREASURY_HQ", "SUPER_USER"].includes(u.role)) throw forbidden();
  const reason = (x.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("payment.reason_required", { min: 10 });
  const all = x.allClaims === true;
  const any = all || x.supplierId || x.invoiceNo?.trim() || x.spendingUnitId || x.economic?.trim() || (x.minAmount !== undefined && x.minAmount !== null && String(x.minAmount) !== "");
  if (!any) throw badRequest("pfreeze.criteria_required");
  if (x.economic && !/^\d{1,4}$/.test(x.economic.trim())) throw badRequest("pfreeze.invalid_economic");
  return tx(async c => {
    await confirmPassword(c, u, x.password); // strictly controlled: the password is asked again
    if (x.supplierId && !(await c.query("SELECT 1 FROM suppliers WHERE id = $1", [Number(x.supplierId)])).rows.length) throw badRequest("commitment.supplier_not_found");
    const r = (await c.query(
      `INSERT INTO payment_freezes (supplier_id, invoice_no, spending_unit_id, economic, min_amount, all_claims, reason, frozen_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [x.supplierId ? Number(x.supplierId) : null, x.invoiceNo?.trim() || null, x.spendingUnitId || null, x.economic?.trim() || null,
       x.minAmount !== undefined && x.minAmount !== null && String(x.minAmount) !== "" ? money(x.minAmount) : null, all, reason, u.id])).rows[0];
    const caught = Number((await c.query(
      `SELECT COUNT(*) AS n FROM payment_orders p WHERE p.status = 'ISSUED'`)).rows[0].n);
    await audit(c, { actor: u.username, action: "payment.freeze", entity: "payment_freeze", entityId: r.id, data: { supplierId: x.supplierId, invoiceNo: x.invoiceNo, unit: x.spendingUnitId, economic: x.economic, minAmount: x.minAmount, all, reason, ordersWaiting: caught } });
    await notify(c, { role: "TREASURY_HQ", key: "pay.frozen", params: { reason } });
    return { id: r.id };
  });
}

export async function liftPaymentFreeze(u: AuthUser, id: number, x: { reason?: string; password?: string }) {
  if (u.role !== "SUPER_USER") throw forbidden("pfreeze.super_user_only");
  const reason = (x.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("payment.reason_required", { min: 10 });
  return tx(async c => {
    await confirmPassword(c, u, x.password);
    const f = (await c.query("SELECT * FROM payment_freezes WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!f) throw notFound();
    if (f.lifted_at) throw conflict("freeze.already_lifted");
    await c.query("UPDATE payment_freezes SET lifted_by = $2, lifted_at = now(), lift_reason = $3 WHERE id = $1", [id, u.id, reason]);
    await audit(c, { actor: u.username, action: "payment.unfreeze", entity: "payment_freeze", entityId: id, data: { reason } });
    return { id, lifted: true };
  });
}

export async function listPaymentFreezes(u: AuthUser) {
  if (![...READERS, "SUPER_USER"].includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT f.id, f.invoice_no, f.spending_unit_id, f.economic, f.min_amount::float8 AS min_amount, f.all_claims, f.reason, f.frozen_at, f.lifted_at, f.lift_reason,
            s.name AS supplier_name, fu.username AS frozen_by_name, lu.username AS lifted_by_name
       FROM payment_freezes f LEFT JOIN suppliers s ON s.id = f.supplier_id JOIN users fu ON fu.id = f.frozen_by LEFT JOIN users lu ON lu.id = f.lifted_by
      ORDER BY (f.lifted_at IS NULL) DESC, f.id DESC LIMIT 300`)).rows;
}

/* ---------------- payment data (FP 4.5.12) ---------------- */

const BY: Record<string, string> = {
  type: "CASE WHEN b.fund = ANY($3::text[]) THEN 'EXTRA_BUDGETARY' ELSE 'BUDGETARY' END",
  method: "p.method",
  unit: "d.spending_unit_id",
  period: "to_char(COALESCE(p.settled_at, p.paid_at), 'YYYY-MM')",
  classification: "b.economic",
  region: "COALESCE(o.governorate, '—')",
  ministry: "d.ministry_id",
};

export async function paymentAnalysis(u: AuthUser, q: { by?: string; from?: string; to?: string }) {
  if (![...READERS, "BUDGET_DIRECTOR", "TOP_MANAGEMENT"].includes(u.role)) throw forbidden();
  const by = q.by && BY[q.by] ? q.by : "type";
  const from = isDate(q.from) ? q.from! : `${thisYear()}-01-01`, to = isDate(q.to) ? q.to! : new Date().toISOString().slice(0, 10);
  const extra: string[] = (await getRule("EXTRA_BUDGETARY_FUNDS", [], undefined, db()))?.funds ?? ["DON"];
  const rows = (await db().query(
    `SELECT ${BY[by]} AS key, COUNT(*)::int AS payments, SUM(p.amount * COALESCE(p.fx_rate, 1))::float8 AS amount_syp,
            COUNT(*) FILTER (WHERE p.method = 'EFT')::int AS eft, COUNT(*) FILTER (WHERE p.method = 'CHEQUE')::int AS cheques, COUNT(*) FILTER (WHERE p.method = 'CASH')::int AS cash
       FROM payment_orders p JOIN documents d ON d.id = p.document_id JOIN budget_lines b ON b.id = d.budget_line_id JOIN orgs o ON o.id = d.spending_unit_id
      WHERE p.status = 'SETTLED' AND COALESCE(p.settled_at, p.paid_at)::date BETWEEN $1::date AND $2::date AND cardinality($3::text[]) >= 0
      GROUP BY 1 ORDER BY 1`, [from, to, extra])).rows;
  const names = by === "unit" || by === "ministry"
    ? new Map((await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs")).rows.map((r: any) => [r.id, r])) : null;
  return {
    by, from, to, extraBudgetaryFunds: extra,
    rows: rows.map((r: any) => ({ ...r, amount_syp: money(r.amount_syp), ...(names?.get(r.key) ? { name_en: names.get(r.key).name_en, name_ar: names.get(r.key).name_ar, name_fr: names.get(r.key).name_fr } : {}) })),
    total: money(rows.reduce((t: number, r: any) => t + r.amount_syp, 0)),
  };
}
