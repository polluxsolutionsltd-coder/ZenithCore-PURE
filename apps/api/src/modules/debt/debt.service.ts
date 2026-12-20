/**
 * Debt and aid transactions (FP 6.1.2, 6.1.4, 6.3.1, 6.4.1, 6.5.1, 6.5.2):
 *  - disbursements received (into the TSA or a special account; grants also join the revenue
 *    book), matched to the credit on the Central Bank statement when it arrives;
 *  - debt service paid through the Treasury: the DMD prepares a payment request from an
 *    obligation (funds checked on the budget lines), Treasury HQ authorises and signs it, then
 *    sends it to the Central Bank; settlement posts to the ledger and records the payment
 *    against the obligation. Rescheduled and written-off amounts are recorded by the DMD;
 *  - arrears registered with the accounts;
 *  - calls on guarantees: verified by a second DMD officer, paid by the Treasury; payment
 *    liquidates the contingent liability and opens the recovery from the beneficiary;
 *  - loans given by the government: disbursed through the Treasury, invoiced on the repayment
 *    dates (receivables), repayment advices received through the bank posted to the loan account;
 *  - the receivables side: expected disbursements transferred from the drawdown plan;
 *  - forecasts sent to the Budget Directorate.
 */
import crypto from "node:crypto";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import { lineAvailability } from "../budget/budget.service.js";
import { ibanValid } from "../documents/documents.service.js";
import { startOutbound, updateOutbound } from "../integration/gateway.service.js";
import { queryStatus, sendOnce, Outcome } from "../payments/cbs.client.js";
import {
  OFFICER, DIRECT_DEBT, r2, isDate, isCur, today, num, pos, text, dstr, mustView, mustOfficer,
  sypRate, instrument, tranche, netCommitment, debtRule, debtAccount, loanAccount, post, seqRef,
} from "./debt.common.js";
import { obligationsOf, currentDrawdowns, regenerateIn, sidesOf } from "./debt.register.js";

/* ---------------- disbursements ---------------- */

/** A disbursement received from the lender (or, for a guarantee, by the beneficiary). */
export async function recordDisbursement(u: AuthUser, trancheId: number, x: any) {
  mustOfficer(u);
  if (!isDate(x?.valueDate)) throw badRequest("debt.invalid_date", { field: "valueDate" });
  if (x.valueDate > today()) throw badRequest("debt.future_disbursement");
  if (!pos(x.amount)) throw badRequest("debt.invalid_amount");
  if (x.currency && !isCur(x.currency)) throw badRequest("debt.invalid_currency");
  if (x.recordType && !["ACTUAL", "BALANCE"].includes(x.recordType)) throw badRequest("debt.invalid_record_type");
  for (const k of ["rateTrancheDisb", "rateDomestic", "rateTranchePool"]) if (x[k] != null && !pos(x[k])) throw badRequest("debt.invalid_rate");
  if (x.requestDate && !isDate(x.requestDate)) throw badRequest("debt.invalid_date", { field: "requestDate" });
  return tx(async c => {
    const t = await tranche(c, trancheId);
    const i = await instrument(c, t.iid, true);
    if (i.status !== "VALIDATED") throw conflict("debt.not_validated");
    if (i.kind === "GOVERNMENT_LOAN") throw badRequest("debt.loan_given_disburse_through_treasury");
    if (["CANCELLED", "CLOSED", "SUSPENDED"].includes(t.status)) throw conflict("debt.tranche_not_open", { status: t.status });
    const currency = x.currency ?? t.currency;
    const rateTD = currency === t.currency ? 1 : num(x.rateTrancheDisb ?? 0);
    if (!(rateTD > 0)) throw badRequest("debt.rate_tranche_disb_required");
    const outstanding = r2(x.amountOutstanding != null ? num(x.amountOutstanding) : num(x.amount) * rateTD);
    const received = r2(x.amountReceived != null ? num(x.amountReceived) : num(x.amount));
    const disbursed = Number((await c.query("SELECT COALESCE(SUM(amount_outstanding),0) AS n FROM debt_disbursements WHERE tranche_id = $1 AND side = 'BORROWING' AND status <> 'REVERSED'", [trancheId])).rows[0].n);
    const commitment = await netCommitment(c, trancheId);
    if (x.recordType !== "BALANCE" && r2(disbursed + outstanding) > r2(commitment)) throw conflict("debt.over_commitment", { undisbursed: r2(commitment - disbursed) });
    if (t.disb_to && x.recordType !== "BALANCE" && x.valueDate > dstr(t.disb_to)!) throw conflict("debt.after_disbursement_period", { disbTo: dstr(t.disb_to) });
    const rateDom = x.rateDomestic != null ? num(x.rateDomestic) : await sypRate(c, t.currency, x.valueDate);
    const syp = r2(outstanding * rateDom);
    const account = x.specialAccount ?? t.special_account ?? (await debtRule(c)).tsaAccount;
    if (!(await c.query("SELECT 1 FROM bank_accounts WHERE id = $1", [account])).rows[0]) throw badRequest("debt.unknown_account", { account });
    const ref = seqRef("DSB", (await c.query("SELECT nextval('debt_disb_seq') AS n")).rows[0].n);
    const direct = !!x.directPayment;
    const journal = `DSB-${ref}`;
    const d = (await c.query(
      `INSERT INTO debt_disbursements (ref, tranche_id, side, value_date, currency, amount, amount_outstanding, amount_received, rate_tranche_disb, rate_tranche_pool, rate_domestic, amount_syp,
                                       direct_payment, special_account, interest_rate, request_no, request_date, receiver, purpose, record_type, journal, created_by)
       VALUES ($1,$2,'BORROWING',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
      [ref, trancheId, x.valueDate, currency, num(x.amount), outstanding, received, rateTD, x.rateTranchePool != null ? num(x.rateTranchePool) : null, rateDom, syp, direct, direct ? null : account,
       x.interestRate != null ? num(x.interestRate) : null, x.requestNo ?? null, x.requestDate ?? null, x.receiver ?? null, x.purpose ?? null, x.recordType ?? "ACTUAL",
       i.kind === "GUARANTEE" || x.recordType === "BALANCE" ? null : journal, u.username])).rows[0];
    const fc = t.currency !== "SYP" ? { currency: t.currency, amount: outstanding } : null;
    const memo = `${i.borrower_no} ${t.tranche_no}: disbursement ${ref}`;
    // guarantees are contingent: the beneficiary's loan is tracked, nothing is posted;
    // an opening balance (restructured loan, data take-on) is not a cash movement
    if (i.kind !== "GUARANTEE" && x.recordType !== "BALANCE") {
      if (i.kind === "GRANT") {
        if (!i.receipt_class) throw conflict("debt.no_receipt_class");
        if (direct) { /* paid by the donor straight to suppliers: kept in the register, reported as aid in kind */ }
        else {
          await post(c, journal, x.valueDate, [{ account: `BANK:${account}`, debit: syp, fc }, { account: `REV:${i.receipt_class}`, credit: syp, fc }], "debt_disbursement", ref, memo);
          await c.query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, amount, central, local, share_status, note, created_by)
                         VALUES ('DEBT_RECEIPT',$1,$2,$3,$4,$4,0,'NONE',$5,$6)`, [ref, x.valueDate, i.receipt_class, syp, `Grant ${i.borrower_no} – tranche ${t.tranche_no}`, u.username]);
        }
      } else if (direct && i.kind === "ON_LENDING") {
        // paid by the lender to the end user: the government owes the lender and is owed by the end user
        await post(c, journal, x.valueDate, [{ account: loanAccount(i.borrower_no), debit: syp, fc }, { account: debtAccount(i.borrower_no), credit: syp, fc }], "debt_disbursement", ref, memo);
      } else if (direct) {
        // paid by the lender straight to a supplier of the project: the debt increases with no cash; recorded as a memorandum in the register
        await c.query("UPDATE debt_disbursements SET journal = NULL WHERE id = $1", [d.id]);
      } else {
        await post(c, journal, x.valueDate, [{ account: `BANK:${account}`, debit: syp, fc }, { account: debtAccount(i.borrower_no), credit: syp, fc }], "debt_disbursement", ref, memo);
      }
    }
    // the expected disbursement transferred to receivables is now received
    await settleReceivable(c, i.id, "EXPECTED_DISBURSEMENT", outstanding);
    const disbTotal = r2(disbursed + outstanding);
    if (disbTotal >= r2(commitment) && t.status === "ACTIVE") await c.query("UPDATE debt_tranches SET status = 'FULLY_DISBURSED', status_changed_on = $2 WHERE id = $1", [trancheId, x.valueDate]);
    await audit(c, { actor: u.username, action: "debt.disbursement_record", entity: "debt_disbursement", entityId: d.id, data: { ref, borrowerNo: i.borrower_no, amount: num(x.amount), currency, syp, direct, account: direct ? null : account } });
    // interest and fees follow what was actually disbursed
    await regenerateIn(c, u.username, i.id, `After disbursement ${ref}`, "CALCULATED");
    return { id: d.id, ref, amountSyp: syp };
  });
}

/** Reverses a disbursement recorded in error (e.g. a transmission error), with its posting. */
export async function reverseDisbursement(u: AuthUser, id: number, x: { reason?: string }) {
  mustOfficer(u);
  if (!text(x?.reason, 15)) throw badRequest("debt.reason_required", { min: 15 });
  return tx(async c => {
    const d = (await c.query("SELECT d.*, t.instrument_id FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id WHERE d.id = $1 FOR UPDATE OF d", [id])).rows[0];
    if (!d) throw notFound();
    if (d.status !== "RECORDED") throw conflict("debt.not_reversible");
    if (d.side === "LENDING") throw conflict("debt.not_reversible");
    if (d.created_by === u.username) throw forbidden("debt.segregation_of_duties");
    if (d.journal) {
      const lines = (await c.query("SELECT account, debit::float8 AS debit, credit::float8 AS credit, budget_line_id, fc_currency, fc_amount::float8 AS fc_amount FROM ledger_entries WHERE journal = $1", [d.journal])).rows;
      await post(c, `REV-${d.journal}`, today(), lines.map((l: any) => ({ account: l.account, debit: l.credit, credit: l.debit, line: l.budget_line_id, fc: l.fc_currency ? { currency: l.fc_currency, amount: l.fc_amount } : null })),
        "debt_disbursement", d.ref, `Reversal of ${d.ref}: ${x.reason!.trim()}`);
      await c.query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, amount, central, local, share_status, note, created_by)
                     SELECT source, source_ref, $2, revenue_code, -amount, -central, 0, 'NONE', $3, $4 FROM revenue_entries WHERE source = 'DEBT_RECEIPT' AND source_ref = $1 AND amount > 0`,
        [d.ref, today(), `Reversal: ${x.reason!.trim()}`, u.username]);
    }
    await c.query("UPDATE debt_disbursements SET status = 'REVERSED' WHERE id = $1", [id]);
    await audit(c, { actor: u.username, action: "debt.disbursement_reverse", entity: "debt_disbursement", entityId: id, data: { ref: d.ref, reason: x.reason } });
    await regenerateIn(c, u.username, d.instrument_id, `After reversal of ${d.ref}`, "CALCULATED");
    return { status: "REVERSED" };
  });
}

/** Credits on the Central Bank statements not yet matched, that could be a disbursement or a loan repayment. */
export async function unmatchedCredits(u: AuthUser) {
  mustView(u);
  return (await db().query(
    `SELECT l.id, l.account_id, l.booking_date::text AS booking_date, l.amount::float8 AS amount, l.remittance, l.end_to_end_id FROM bank_statement_lines l
      WHERE l.direction = 'CRDT' AND l.match_status = 'UNMATCHED' ORDER BY l.booking_date DESC, l.id DESC LIMIT 200`)).rows;
}
/** The payment of a tranche into the TSA, as seen on the bank statement (FP 6.5.2). */
export async function matchDisbursement(u: AuthUser, id: number, x: { lineId?: number }) {
  mustOfficer(u);
  return tx(async c => {
    const d = (await c.query("SELECT * FROM debt_disbursements WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!d) throw notFound();
    if (d.bank_line_id) throw conflict("debt.already_matched");
    const l = (await c.query("SELECT * FROM bank_statement_lines WHERE id = $1 FOR UPDATE", [x?.lineId])).rows[0];
    if (!l || l.direction !== "CRDT" || l.match_status !== "UNMATCHED") throw badRequest("debt.invalid_statement_line");
    if (d.special_account && l.account_id !== d.special_account) throw badRequest("debt.statement_other_account", { account: l.account_id });
    const expected = d.currency === "SYP" ? Number(d.amount_received) : Number(d.amount_syp);
    if (Math.abs(Number(l.amount) - expected) > 0.01 && Math.abs(Number(l.amount) - Number(d.amount_received)) > 0.01) throw conflict("debt.statement_amount_differs", { expected, onStatement: Number(l.amount) });
    await c.query("UPDATE bank_statement_lines SET match_status = 'MATCHED', matched_transfer_ref = $2 WHERE id = $1", [l.id, d.ref]);
    await c.query("UPDATE debt_disbursements SET bank_line_id = $2 WHERE id = $1", [id, l.id]);
    await audit(c, { actor: u.username, action: "debt.disbursement_match", entity: "debt_disbursement", entityId: id, data: { ref: d.ref, statementLine: l.id } });
    return { ok: true };
  });
}

/* ---------------- payment requests (to the Treasury) ---------------- */

async function lineOk(c: Db, line: string | null, amount: number, what: string) {
  if (!line) throw conflict("debt.no_budget_line", { component: what });
  if (amount <= 0) return;
  const a = await lineAvailability(c, line);
  if (a.available < amount) throw conflict("debt.insufficient_funds", { line, available: r2(a.available), amount: r2(amount) });
}
async function debitAccount(c: Db, t: any, currency: string) {
  const rule = await debtRule(c);
  const acct = t?.special_account ?? (currency === "SYP" ? rule.tsaAccount : rule.fxAccount);
  if (!(await c.query("SELECT 1 FROM bank_accounts WHERE id = $1", [acct])).rows[0]) throw conflict("debt.unknown_account", { account: acct });
  return acct;
}
async function newRequest(c: Db, u: AuthUser, r: any, lines: { component: string; line: string; syp: number }[]) {
  const ref = seqRef("DPR", (await c.query("SELECT nextval('debt_pr_seq') AS n")).rows[0].n);
  const row = (await c.query(
    `INSERT INTO debt_payment_requests (ref, purpose, instrument_id, obligation_id, tranche_id, currency, amount, principal, interest, fees, fx_rate, amount_syp, debit_account,
                                        beneficiary_name, beneficiary_iban, value_date, note, prepared_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [ref, r.purpose, r.instrumentId, r.obligationId ?? null, r.trancheId ?? null, r.currency, r2(r.amount), r2(r.principal ?? 0), r2(r.interest ?? 0), r2(r.fees ?? 0), r.fxRate, r2(r.amount * r.fxRate),
     r.debitAccount, r.beneficiaryName, r.beneficiaryIban, r.valueDate, r.note ?? null, u.username])).rows[0];
  for (const l of lines) await c.query("INSERT INTO debt_payment_request_lines (request_id, component, budget_line_id, amount_syp) VALUES ($1,$2,$3,$4)", [row.id, l.component, l.line, r2(l.syp)]);
  await audit(c, { actor: u.username, action: "debt.payment_request_prepare", entity: "debt_payment_request", entityId: row.id, data: { ref, purpose: r.purpose, amount: r2(r.amount), currency: r.currency, syp: r2(r.amount * r.fxRate) } });
  await notify(c, { role: "TREASURY_HQ", key: "debt.payment_to_authorise", params: { ref } });
  return { id: row.id, ref };
}

/**
 * Debt service: a request to pay an obligation (or part of it) to the lender. The amount is the
 * lender's bill when there is one, otherwise the calculation; components are charged to the
 * agreement's principal, interest and fees budget lines, whose funds are checked and reserved.
 */
export async function requestPayment(u: AuthUser, obligationId: number, x: any = {}) {
  mustOfficer(u);
  if (x.valueDate && !isDate(x.valueDate)) throw badRequest("debt.invalid_date", { field: "valueDate" });
  return tx(async c => {
    const o = (await obligationsOf(c, null, "AND o.id = $1", [obligationId]))[0];
    if (!o) throw notFound();
    const i = await instrument(c, o.instrument_id, true);
    if (i.status !== "VALIDATED") throw conflict("debt.not_validated");
    if (o.side !== "BORROWING" || !DIRECT_DEBT.includes(i.kind)) throw badRequest("debt.not_government_debt");
    if (o.open_request) throw conflict("debt.request_open", { ref: o.open_request });
    if (o.balance <= 0) throw conflict("debt.nothing_due");
    // components still due (bill first, else calculation), less what is paid
    const due = { principal: r2((o.billed_principal ?? o.principal) - o.paid_principal), interest: r2((o.billed_interest ?? o.interest) - o.paid_interest), fees: r2((o.billed_fees ?? o.fees) - o.paid_fees) };
    let part = { ...due };
    if (x.amount != null) { // a part payment: interest and fees first, then principal
      if (!pos(x.amount) || num(x.amount) > o.balance) throw badRequest("debt.invalid_amount");
      let left = num(x.amount);
      const take = (k: "fees" | "interest" | "principal") => { const v = Math.min(left, Math.max(0, due[k])); left = r2(left - v); return r2(v); };
      part = { fees: take("fees"), interest: take("interest"), principal: take("principal") };
    }
    const totalTranche = r2(part.principal + part.interest + part.fees);
    const t = await tranche(c, o.tranche_id);
    const currency = o.repayment_currency ?? t.currency;
    const rpt = Number(o.rate_payment_tranche ?? 1) || 1;
    const amount = r2(totalTranche * (currency === t.currency ? 1 : rpt));
    const valueDate = x.valueDate ?? (o.due_date > today() ? o.due_date : today());
    const fx = x.fxRate != null ? num(x.fxRate) : await sypRate(c, currency, today());
    const syp = r2(amount * fx), share = (v: number) => totalTranche ? r2(syp * v / totalTranche) : 0;
    const lines = [
      { component: "PRINCIPAL", line: i.principal_line, syp: share(part.principal) },
      { component: "INTEREST", line: i.interest_line, syp: share(part.interest) },
      { component: "FEES", line: i.fees_line ?? i.interest_line, syp: r2(syp - share(part.principal) - share(part.interest)) },
    ].filter(l => l.syp > 0);
    for (const l of lines) await lineOk(c, l.line, l.syp, l.component);
    const lender = (await c.query("SELECT * FROM debt_lenders WHERE code = $1", [i.lender_code])).rows[0];
    if (!lender?.pay_iban) throw conflict("debt.lender_no_account", { lender: i.lender_code });
    return newRequest(c, u, { purpose: "DEBT_SERVICE", instrumentId: i.id, obligationId, trancheId: t.id, currency, amount, ...part, fxRate: fx, debitAccount: await debitAccount(c, t, currency),
      beneficiaryName: lender.pay_name ?? lender.name, beneficiaryIban: lender.pay_iban, valueDate, note: x.note ?? (o.invoice_no ? `Invoice ${o.invoice_no}` : `Due ${o.due_date}`) }, lines);
  });
}

export async function listRequests(u: AuthUser, status?: string) {
  mustView(u);
  return (await db().query(
    `SELECT r.id, r.ref, r.purpose, r.status, r.currency, r.amount::float8 AS amount, r.principal::float8 AS principal, r.interest::float8 AS interest, r.fees::float8 AS fees,
            r.fx_rate::float8 AS fx_rate, r.amount_syp::float8 AS amount_syp, r.debit_account, r.beneficiary_name, r.beneficiary_iban, r.value_date::text AS value_date, r.note,
            r.prepared_by, r.prepared_at, r.decided_by, r.decided_at, r.decision_reason, r.cbs_reason, r.settled_at, r.end_to_end_id,
            i.borrower_no, i.kind, o.due_date::text AS due_date,
            (SELECT json_agg(json_build_object('component', x.component, 'line', x.budget_line_id, 'syp', x.amount_syp::float8)) FROM debt_payment_request_lines x WHERE x.request_id = r.id) AS lines
       FROM debt_payment_requests r JOIN debt_instruments i ON i.id = r.instrument_id LEFT JOIN debt_obligations o ON o.id = r.obligation_id
      WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.status IN ('PREPARED','AUTHORISED','SEND_FAILED') DESC, r.id DESC`, [status || null])).rows;
}

/** Treasury HQ authorises (and signs) or declines; never the person who prepared it. */
export async function decideRequest(u: AuthUser, id: number, x: { decision?: string; reason?: string }) {
  if (!["TREASURY_HQ"].includes(u.role)) throw forbidden();
  if (!["authorise", "decline"].includes(x?.decision ?? "")) throw badRequest("debt.invalid_decision");
  return tx(async c => {
    const r = (await c.query("SELECT * FROM debt_payment_requests WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (r.status !== "PREPARED") throw conflict("debt.not_prepared", { status: r.status });
    if (r.prepared_by === u.username) throw forbidden("debt.segregation_of_duties");
    if (x.decision === "decline") {
      if (!text(x.reason, 15)) throw badRequest("debt.reason_required", { min: 15 });
      await c.query("UPDATE debt_payment_requests SET status = 'DECLINED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.username, x.reason!.trim()]);
      await audit(c, { actor: u.username, action: "debt.payment_request_decline", entity: "debt_payment_request", entityId: id, data: { ref: r.ref, reason: x.reason } });
      await notify(c, { role: OFFICER, key: "debt.payment_declined", params: { ref: r.ref, reason: x.reason } });
      return { status: "DECLINED" };
    }
    const sig = await signDecision(c, u.id, { type: "debt_payment", ref: r.ref, purpose: r.purpose, currency: r.currency, amount: Number(r.amount).toFixed(2), beneficiary: r.beneficiary_iban });
    await c.query("UPDATE debt_payment_requests SET status = 'AUTHORISED', decided_by = $2, decided_at = now(), signature = $3, signed_payload = $4 WHERE id = $1", [id, u.username, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "debt.payment_request_authorise", entity: "debt_payment_request", entityId: id, data: { ref: r.ref, fingerprint: sig.fingerprint } });
    return { status: "AUTHORISED" };
  });
}

/** The DMD withdraws a request not yet authorised. */
export async function cancelRequest(u: AuthUser, id: number, x: { reason?: string }) {
  mustOfficer(u);
  if (!text(x?.reason, 10)) throw badRequest("debt.reason_required", { min: 10 });
  return tx(async c => {
    const r = (await c.query("SELECT * FROM debt_payment_requests WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (r.status !== "PREPARED") throw conflict("debt.not_prepared", { status: r.status });
    await c.query("UPDATE debt_payment_requests SET status = 'CANCELLED', decision_reason = $2 WHERE id = $1", [id, x.reason!.trim()]);
    if (r.purpose === "GUARANTEE_CALL") await c.query("UPDATE debt_guarantee_calls SET status = 'VERIFIED', request_id = NULL WHERE request_id = $1", [id]);
    await audit(c, { actor: u.username, action: "debt.payment_request_cancel", entity: "debt_payment_request", entityId: id, data: { ref: r.ref, reason: x.reason } });
    return { status: "CANCELLED" };
  });
}

/** Sends an authorised request to the Central Bank (pacs.008); a resend asks the bank first, never pays twice. */
export async function sendRequest(u: AuthUser, id: number, correlationId: string) {
  if (!["TREASURY_HQ", "ADMIN"].includes(u.role)) throw forbidden();
  const claim = await tx(async c => {
    const r = (await c.query("SELECT * FROM debt_payment_requests WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (!["AUTHORISED", "SEND_FAILED"].includes(r.status)) throw conflict("payment.not_sendable", { status: r.status });
    const e2e = r.end_to_end_id ?? `E2E-${r.ref}-${crypto.randomUUID().slice(0, 8)}`;
    await c.query("UPDATE debt_payment_requests SET status = 'SENDING', end_to_end_id = $2, sent_at = COALESCE(sent_at, now()) WHERE id = $1", [id, e2e]);
    await audit(c, { actor: u.username, action: "debt.payment_send", entity: "debt_payment_request", entityId: id, data: { ref: r.ref, endToEndId: e2e, correlationId } });
    const msgId = await startOutbound(c, { partner: "CBS", msgType: "pacs.008", correlationId, businessRef: r.ref, request: "" });
    return { r, e2e, msgId, wasFailed: r.status === "SEND_FAILED" };
  });
  const { r, e2e, msgId } = claim;
  const started = Date.now();
  let outcome: Outcome | null = claim.wasFailed ? await queryStatus(e2e, correlationId) : null, request = "";
  if (!outcome) {
    const s = await sendOnce({ endToEndId: e2e, amount: Number(r.amount), currency: r.currency, debtorName: "Ministry of Finance – Treasury", debtorAccount: r.debit_account,
      creditorName: r.beneficiary_name, creditorIban: r.beneficiary_iban, remittance: `${r.ref} / ${r.note ?? r.purpose}` }, correlationId);
    outcome = s.outcome; request = s.request;
  }
  if (request) await db().query("UPDATE integration_messages SET request = $2 WHERE id = $1", [msgId, request]);
  if (outcome.kind === "unknown") {
    await updateOutbound(msgId, { status: "DEAD_LETTER", attempts: 1, error: outcome.error, durationMs: Date.now() - started });
    await tx(async c => {
      await c.query("UPDATE debt_payment_requests SET status = 'SEND_FAILED' WHERE id = $1", [id]);
      await audit(c, { actor: "system", action: "debt.payment_dead_letter", entity: "debt_payment_request", entityId: id, data: { ref: r.ref, error: (outcome as any).error } });
    });
    return requestById(id);
  }
  const final = outcome;
  await updateOutbound(msgId, { status: final.status === "ACSC" ? "DELIVERED" : "REJECTED_BY_PARTNER", attempts: 1, httpStatus: final.httpStatus, response: final.response, durationMs: Date.now() - started });
  await tx(async c => {
    if (final.status === "ACSC") {
      await c.query("UPDATE debt_payment_requests SET status = 'SETTLED', cbs_reason = NULL, settled_at = COALESCE($2::timestamptz, now()) WHERE id = $1", [id, final.settledAt]);
      await settle(c, id);
    } else {
      await c.query("UPDATE debt_payment_requests SET status = 'REJECTED', cbs_reason = $2 WHERE id = $1", [id, final.reason]);
      await audit(c, { actor: "system", action: "debt.payment_rejected_by_cbs", entity: "debt_payment_request", entityId: id, data: { ref: r.ref, reason: final.reason } });
      await notify(c, { role: "TREASURY_HQ", key: "po.rejected", params: { ref: r.ref, reason: final.reason } });
    }
  });
  return requestById(id);
}
async function requestById(id: number) {
  return (await db().query("SELECT id, ref, status, cbs_reason, amount::float8 AS amount, currency, amount_syp::float8 AS amount_syp, journal FROM debt_payment_requests WHERE id = $1", [id])).rows[0];
}

/** Settlement: post to the ledger and record what the payment did in the register. */
async function settle(c: Db, id: number) {
  const r = (await c.query("SELECT *, settled_at::date::text AS vd FROM debt_payment_requests WHERE id = $1", [id])).rows[0];
  const i = await instrument(c, r.instrument_id);
  const lines = (await c.query("SELECT x.*, x.amount_syp::float8 AS syp, b.economic FROM debt_payment_request_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.request_id = $1", [id])).rows;
  const journal = `DPR-${r.ref}`, vd = r.vd ?? today(), syp = Number(r.amount_syp);
  const fc = r.currency !== "SYP" ? { currency: r.currency, amount: Number(r.amount) } : null;
  const dr = lines.map((l: any) => ({
    account: l.component === "PRINCIPAL" ? debtAccount(i.borrower_no) : l.component === "DISBURSEMENT" ? loanAccount(i.borrower_no) : `EXP:${l.economic}`,
    debit: l.syp, line: l.budget_line_id,
  }));
  await post(c, journal, vd, [...dr, { account: `BANK:${r.debit_account}`, credit: syp, fc }], "debt_payment", r.ref, `${i.borrower_no}: ${r.purpose.toLowerCase().replace("_", " ")} ${r.ref}`);
  await c.query("UPDATE debt_payment_requests SET journal = $2 WHERE id = $1", [id, journal]);
  if (r.purpose === "DEBT_SERVICE") {
    await addPayment(c, "system", { obligationId: r.obligation_id, valueDate: vd, type: "PAID", principal: Number(r.principal), interest: Number(r.interest), fees: Number(r.fees),
      currency: r.currency, amount: Number(r.amount), amountSyp: syp, poNo: r.ref, poDate: dstr(r.decided_at), bankAccount: r.debit_account, requestId: id, journal });
  } else if (r.purpose === "GUARANTEE_CALL") {
    const call = (await c.query("SELECT * FROM debt_guarantee_calls WHERE request_id = $1", [id])).rows[0];
    // the beneficiary's obligation to its lender is paid by the government: the contingent liability is liquidated by that amount
    if (call.obligation_id) await addPayment(c, "system", { obligationId: call.obligation_id, valueDate: vd, type: "PAID", principal: Number(r.principal), interest: Number(r.interest), fees: Number(r.fees),
      currency: r.currency, amount: Number(r.amount), amountSyp: syp, poNo: r.ref, poDate: vd, bankAccount: r.debit_account, requestId: id, journal, note: `Paid by the government under guarantee (call ${call.ref})` });
    // the beneficiary now owes the government what was paid
    const t = (await c.query("SELECT id, currency FROM debt_tranches WHERE instrument_id = $1 ORDER BY id LIMIT 1", [i.id])).rows[0];
    const rec = (await c.query(
      `INSERT INTO debt_obligations (tranche_id, side, due_date, principal, manual, created_by, calc_note, repayment_currency, rate_payment_tranche, invoice_no, invoice_date, billing_source)
       VALUES ($1,'LENDING',$2,$3,TRUE,'system',$4,$5,1,$6,$2,'ISSUED') RETURNING id`,
      [t.id, vd, r2(Number(r.principal) + Number(r.interest) + Number(r.fees)), `Recovery of guarantee call ${call.ref}`, t.currency, `INV-${call.ref}`])).rows[0];
    await c.query("UPDATE debt_guarantee_calls SET status = 'PAID', recovery_obligation_id = $2 WHERE id = $1", [call.id, rec.id]);
    await c.query(`INSERT INTO debt_receivables (kind, instrument_id, obligation_id, due_date, currency, amount, transferred_by) VALUES ('GUARANTEE_RECOVERY',$1,$2,$3,$4,$5,'system')`,
      [i.id, rec.id, vd, t.currency, r2(Number(r.principal) + Number(r.interest) + Number(r.fees))]);
    await notify(c, { role: OFFICER, key: "debt.call_paid", params: { ref: call.ref } });
  } else if (r.purpose === "LOAN_DISBURSEMENT") {
    // registered in the loanee's account
    const t = await tranche(c, r.tranche_id);
    const ref = seqRef("DSB", (await c.query("SELECT nextval('debt_disb_seq') AS n")).rows[0].n);
    const rate = Number(r.fx_rate);
    await c.query(
      `INSERT INTO debt_disbursements (ref, tranche_id, side, value_date, currency, amount, amount_outstanding, amount_received, rate_tranche_disb, rate_domestic, amount_syp, receiver, purpose, payment_request_id, journal, created_by)
       VALUES ($1,$2,'LENDING',$3,$4,$5,$6,$6,1,$7,$8,$9,$10,$11,$12,'system')`,
      [ref, t.id, vd, r.currency, Number(r.amount), Number(r.principal), rate, syp, i.beneficiary, r.note, id, journal]);
    await regenerateIn(c, "system", i.id, `After disbursement ${ref} to the loanee`, "CALCULATED");
  }
  await audit(c, { actor: "system", action: "debt.payment_settled", entity: "debt_payment_request", entityId: id, data: { ref: r.ref, journal } });
}

/* ---------------- payments on obligations ---------------- */

async function addPayment(c: Db, actor: string, p: any) {
  const ref = seqRef("DPY", (await c.query("SELECT nextval('debt_pay_seq') AS n")).rows[0].n);
  const row = (await c.query(
    `INSERT INTO debt_payments (ref, obligation_id, value_date, type, principal, interest, fees, currency, amount, amount_syp, po_no, po_date, bank_account, request_id, bank_line_id, note, journal, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [ref, p.obligationId, p.valueDate, p.type, r2(p.principal ?? 0), r2(p.interest ?? 0), r2(p.fees ?? 0), p.currency, r2(p.amount ?? 0), r2(p.amountSyp ?? 0), p.poNo ?? null, p.poDate ?? null,
     p.bankAccount ?? null, p.requestId ?? null, p.bankLineId ?? null, p.note ?? null, p.journal ?? null, actor])).rows[0];
  return { id: row.id, ref };
}

/**
 * Rescheduled or written-off amounts of an obligation (DMD), and payments made by a guaranteed
 * beneficiary to its own lender (no cash of the government; it lowers the contingent liability).
 */
export async function recordPayment(u: AuthUser, obligationId: number, x: any) {
  mustOfficer(u);
  if (!["RESCHEDULED", "WRITTEN_OFF", "PAID"].includes(x?.type)) throw badRequest("debt.invalid_payment_type");
  if (!isDate(x.valueDate)) throw badRequest("debt.invalid_date", { field: "valueDate" });
  for (const k of ["principal", "interest", "fees"]) if (x[k] != null && !(num(x[k]) >= 0)) throw badRequest("debt.invalid_amount");
  if (!text(x.note, 10)) throw badRequest("debt.reason_required", { min: 10 });
  return tx(async c => {
    const o = (await obligationsOf(c, null, "AND o.id = $1", [obligationId]))[0];
    if (!o) throw notFound();
    const total = r2(num(x.principal ?? 0) + num(x.interest ?? 0) + num(x.fees ?? 0));
    if (total <= 0 || total > o.balance) throw badRequest("debt.invalid_amount");
    if (x.type === "PAID" && !(o.kind === "GUARANTEE" && o.side === "BORROWING")) throw badRequest("debt.paid_through_treasury");
    if (o.open_request) throw conflict("debt.request_open", { ref: o.open_request });
    const p = await addPayment(c, u.username, { obligationId, valueDate: x.valueDate, type: x.type, principal: x.principal, interest: x.interest, fees: x.fees, currency: o.currency, amount: total,
      poNo: x.poNo, poDate: x.poDate, note: x.note.trim() });
    await audit(c, { actor: u.username, action: `debt.obligation_${x.type.toLowerCase()}`, entity: "debt_obligation", entityId: obligationId, data: { ref: p.ref, amount: total, note: x.note } });
    // rescheduled amounts fall due again: they become a new obligation on the new date
    if (x.type === "RESCHEDULED") {
      if (!isDate(x.newDueDate) || x.newDueDate <= x.valueDate) throw badRequest("debt.invalid_date", { field: "newDueDate" });
      const n = (await c.query(
        `INSERT INTO debt_obligations (tranche_id, side, due_date, principal, interest, fees, manual, created_by, calc_note, repayment_currency, rate_payment_tranche)
         VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$8,$9,1) RETURNING id`,
        [o.tranche_id, o.side, x.newDueDate, num(x.principal ?? 0), num(x.interest ?? 0), num(x.fees ?? 0), u.username, `Rescheduled from ${o.due_date}: ${x.note.trim()}`, o.repayment_currency ?? o.currency])).rows[0];
      return { ...p, newObligationId: n.id };
    }
    return p;
  });
}

/* ---------------- arrears ---------------- */

/** Registers what is overdue at a date (government debt and amounts owed to the government). */
export async function registerArrears(u: AuthUser, x: { asOf?: string }) {
  if (![OFFICER, "ACCOUNTANT"].includes(u.role)) throw forbidden();
  const asOf = x?.asOf ?? today();
  if (!isDate(asOf)) throw badRequest("debt.invalid_date", { field: "asOf" });
  return tx(async c => {
    const due = (await obligationsOf(c, null, "AND o.due_date < $1", [asOf])).filter((o: any) => o.balance > 0 && o.kind !== "GRANT");
    let n = 0, total = 0;
    for (const o of due) {
      const p = r2(Math.max(0, (o.billed_principal ?? o.principal) - o.paid_principal)), i = r2(Math.max(0, (o.billed_interest ?? o.interest) - o.paid_interest)), f = r2(Math.max(0, (o.billed_fees ?? o.fees) - o.paid_fees));
      const syp = r2((p + i + f) * await sypRate(c, o.currency, asOf));
      const r = await c.query(`INSERT INTO debt_arrears (obligation_id, as_of, days_overdue, principal, interest, fees, amount_syp, registered_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
        [o.id, asOf, Math.round((Date.parse(asOf) - Date.parse(o.due_date)) / 86_400_000), p, i, f, syp, u.username]);
      if (r.rows[0]) { n++; total = r2(total + syp); }
    }
    await audit(c, { actor: u.username, action: "debt.arrears_register", entity: "debt_arrears", entityId: asOf, data: { obligations: n, totalSyp: total } });
    if (n) await notify(c, { role: "ACCOUNTANT", key: "debt.arrears_registered", params: { n, asOf } });
    return { asOf, registered: n, totalSyp: total };
  });
}

/* ---------------- guarantees ---------------- */

/** A call on a guarantee (the beneficiary cannot pay its lender). */
export async function recordCall(u: AuthUser, instrumentId: number, x: any) {
  mustOfficer(u);
  if (!isDate(x?.requestedOn) || !pos(x.amount) || !text(x.reason, 10)) throw badRequest("debt.invalid_call");
  return tx(async c => {
    const i = await instrument(c, instrumentId, true);
    if (i.kind !== "GUARANTEE") throw badRequest("debt.not_guarantee");
    if (i.status !== "VALIDATED") throw conflict("debt.not_validated");
    let currency = i.currency;
    if (x.obligationId) {
      const o = (await obligationsOf(c, instrumentId, "AND o.id = $2 AND o.side = 'BORROWING'", [x.obligationId]))[0];
      if (!o) throw badRequest("debt.unknown_obligation");
      currency = o.currency;
      if (num(x.amount) > r2(o.balance * Number(i.guaranteed_share ?? 1))) throw conflict("debt.call_over_guarantee", { max: r2(o.balance * Number(i.guaranteed_share ?? 1)) });
    }
    const ref = seqRef("GC", (await c.query("SELECT nextval('debt_call_seq') AS n")).rows[0].n);
    const r = (await c.query(`INSERT INTO debt_guarantee_calls (ref, instrument_id, obligation_id, requested_on, currency, amount, reason, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [ref, instrumentId, x.obligationId ?? null, x.requestedOn, currency, num(x.amount), x.reason.trim(), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "debt.call_record", entity: "debt_guarantee_call", entityId: r.id, data: { ref, amount: num(x.amount), currency } });
    await notify(c, { role: OFFICER, key: "debt.call_to_verify", params: { ref } });
    return { id: r.id, ref };
  });
}
/** A second DMD officer verifies the liability and asks the Treasury to pay (or rejects the call). */
export async function verifyCall(u: AuthUser, id: number, x: { decision?: string; reason?: string; fxRate?: number }) {
  mustOfficer(u);
  if (!["verify", "reject"].includes(x?.decision ?? "")) throw badRequest("debt.invalid_decision");
  return tx(async c => {
    const call = (await c.query("SELECT * FROM debt_guarantee_calls WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!call) throw notFound();
    if (call.status !== "REQUESTED") throw conflict("debt.call_not_open");
    if (call.recorded_by === u.username) throw forbidden("debt.segregation_of_duties");
    if (x.decision === "reject") {
      if (!text(x.reason, 15)) throw badRequest("debt.reason_required", { min: 15 });
      await c.query("UPDATE debt_guarantee_calls SET status = 'REJECTED', verified_by = $2, verified_at = now(), decision_reason = $3 WHERE id = $1", [id, u.username, x.reason!.trim()]);
      await audit(c, { actor: u.username, action: "debt.call_reject", entity: "debt_guarantee_call", entityId: id, data: { ref: call.ref, reason: x.reason } });
      return { status: "REJECTED" };
    }
    const i = await instrument(c, call.instrument_id);
    const fx = x.fxRate != null ? num(x.fxRate) : await sypRate(c, call.currency, today());
    const syp = r2(Number(call.amount) * fx);
    await lineOk(c, i.principal_line, syp, "CALL");
    const lender = (await c.query("SELECT * FROM debt_lenders WHERE code = $1", [i.lender_code])).rows[0];
    if (!lender?.pay_iban) throw conflict("debt.lender_no_account", { lender: i.lender_code });
    let comp = { principal: Number(call.amount), interest: 0, fees: 0 };
    if (call.obligation_id) { // split like the obligation: interest and fees first
      const o = (await obligationsOf(c, null, "AND o.id = $1", [call.obligation_id]))[0];
      let left = Number(call.amount);
      const take = (v: number) => { const t = Math.min(left, Math.max(0, v)); left = r2(left - t); return r2(t); };
      const fees = take((o.billed_fees ?? o.fees) - o.paid_fees), interest = take((o.billed_interest ?? o.interest) - o.paid_interest);
      comp = { fees, interest, principal: take((o.billed_principal ?? o.principal) - o.paid_principal) + left };
    }
    const t = (await c.query("SELECT * FROM debt_tranches WHERE instrument_id = $1 ORDER BY id LIMIT 1", [i.id])).rows[0];
    const req = await newRequest(c, u, { purpose: "GUARANTEE_CALL", instrumentId: i.id, obligationId: null, trancheId: t?.id, currency: call.currency, amount: Number(call.amount), ...comp, fxRate: fx,
      debitAccount: await debitAccount(c, null, call.currency), beneficiaryName: lender.pay_name ?? lender.name, beneficiaryIban: lender.pay_iban, valueDate: today(), note: `Call ${call.ref} on guarantee ${i.borrower_no}` },
      [{ component: "CALL", line: i.principal_line, syp }]);
    await c.query("UPDATE debt_guarantee_calls SET status = 'VERIFIED', verified_by = $2, verified_at = now(), request_id = $3 WHERE id = $1", [id, u.username, req.id]);
    await audit(c, { actor: u.username, action: "debt.call_verify", entity: "debt_guarantee_call", entityId: id, data: { ref: call.ref, request: req.ref } });
    return { status: "VERIFIED", request: req.ref };
  });
}
export async function listCalls(u: AuthUser) {
  mustView(u);
  return (await db().query(
    `SELECT g.id, g.ref, g.status, g.currency, g.amount::float8 AS amount, g.requested_on::text AS requested_on, g.reason, g.recorded_by, g.verified_by, g.decision_reason,
            i.borrower_no, i.beneficiary, r.ref AS request_ref, r.status AS request_status
       FROM debt_guarantee_calls g JOIN debt_instruments i ON i.id = g.instrument_id LEFT JOIN debt_payment_requests r ON r.id = g.request_id ORDER BY g.id DESC`)).rows;
}

/* ---------------- loans given by the government ---------------- */

/** Disbursing a loan given by the government (or the on-lent amount) to the loanee, through the Treasury. */
export async function requestLoanDisbursement(u: AuthUser, trancheId: number, x: any) {
  mustOfficer(u);
  if (!pos(x?.amount)) throw badRequest("debt.invalid_amount");
  return tx(async c => {
    const t = await tranche(c, trancheId);
    const i = await instrument(c, t.iid, true);
    if (!["GOVERNMENT_LOAN", "ON_LENDING"].includes(i.kind)) throw badRequest("debt.not_loan_given");
    if (i.status !== "VALIDATED") throw conflict("debt.not_validated");
    if (!i.beneficiary_iban) throw conflict("debt.loanee_no_account");
    const lent = Number((await c.query("SELECT COALESCE(SUM(amount_outstanding),0) AS n FROM debt_disbursements WHERE tranche_id = $1 AND side = 'LENDING' AND status <> 'REVERSED'", [trancheId])).rows[0].n);
    const pending = Number((await c.query("SELECT COALESCE(SUM(principal),0) AS n FROM debt_payment_requests WHERE tranche_id = $1 AND purpose = 'LOAN_DISBURSEMENT' AND status IN ('PREPARED','AUTHORISED','SENDING','SEND_FAILED')", [trancheId])).rows[0].n);
    const limit = r2((await netCommitment(c, trancheId)) - lent - pending);
    if (num(x.amount) > limit) throw conflict("debt.over_commitment", { undisbursed: limit });
    const fx = await sypRate(c, t.currency, today());
    const syp = r2(num(x.amount) * fx);
    await lineOk(c, i.principal_line, syp, "DISBURSEMENT");
    return newRequest(c, u, { purpose: "LOAN_DISBURSEMENT", instrumentId: i.id, trancheId, currency: t.currency, amount: num(x.amount), principal: num(x.amount), fxRate: fx,
      debitAccount: await debitAccount(c, t, t.currency), beneficiaryName: i.beneficiary, beneficiaryIban: i.beneficiary_iban, valueDate: today(), note: x.note ?? `Loan ${i.borrower_no} to ${i.beneficiary}` },
      [{ component: "DISBURSEMENT", line: i.principal_line, syp }]);
  });
}

/** Invoices for the instalments falling due up to a date, registered as receivables (FP 6.5.2). */
export async function issueInvoices(u: AuthUser, x: { upTo?: string }) {
  mustOfficer(u);
  const upTo = x?.upTo ?? today();
  if (!isDate(upTo)) throw badRequest("debt.invalid_date", { field: "upTo" });
  return tx(async c => {
    const due = (await obligationsOf(c, null, "AND o.side = 'LENDING' AND o.invoice_no IS NULL AND o.due_date <= $1", [upTo])).filter((o: any) => o.balance > 0);
    const out: any[] = [];
    for (const o of due) {
      const no = `INV-${new Date().getUTCFullYear()}-${String((await c.query("SELECT nextval('debt_invoice_seq') AS n")).rows[0].n).padStart(6, "0")}`;
      await c.query("UPDATE debt_obligations SET invoice_no = $2, invoice_date = $3, billed_principal = principal, billed_interest = interest, billed_fees = fees, billing_source = 'ISSUED' WHERE id = $1", [o.id, no, today()]);
      await c.query(`INSERT INTO debt_receivables (kind, instrument_id, obligation_id, due_date, currency, amount, transferred_by) VALUES ('LOAN_INSTALMENT',$1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [o.instrument_id, o.id, o.due_date, o.currency, o.balance, u.username]);
      out.push({ invoiceNo: no, borrowerNo: o.borrower_no, beneficiary: o.beneficiary, dueDate: o.due_date, amount: o.balance, currency: o.currency });
    }
    await audit(c, { actor: u.username, action: "debt.invoices_issue", entity: "debt_obligation", entityId: upTo, data: { invoices: out.length } });
    return { upTo, issued: out.length, invoices: out };
  });
}

/** A repayment advice received through the bank, posted to the loanee's account (principal, then the interest and fees). */
export async function recordRepayment(u: AuthUser, obligationId: number, x: any) {
  mustOfficer(u);
  if (!isDate(x?.valueDate) || !pos(x.amount)) throw badRequest("debt.invalid_repayment");
  return tx(async c => {
    const o = (await obligationsOf(c, null, "AND o.id = $1 AND o.side = 'LENDING'", [obligationId]))[0];
    if (!o) throw notFound();
    if (num(x.amount) > o.balance) throw conflict("debt.repayment_over_due", { due: o.balance });
    const i = await instrument(c, o.instrument_id);
    const rule = await debtRule(c);
    let left = num(x.amount);
    const take = (v: number) => { const t = Math.min(left, Math.max(0, v)); left = r2(left - t); return r2(t); };
    const fees = take((o.billed_fees ?? o.fees) - o.paid_fees), interest = take((o.billed_interest ?? o.interest) - o.paid_interest), principal = take((o.billed_principal ?? o.principal) - o.paid_principal);
    const rate = x.rateDomestic != null ? num(x.rateDomestic) : await sypRate(c, o.currency, x.valueDate);
    const pSyp = r2(principal * rate), iSyp = r2((interest + fees) * rate);
    const t = await tranche(c, o.tranche_id);
    const account = x.bankAccount ?? (o.currency === "SYP" ? rule.tsaAccount : rule.fxAccount);
    let bankLineId: number | null = null;
    if (x.lineId) {
      const l = (await c.query("SELECT * FROM bank_statement_lines WHERE id = $1 FOR UPDATE", [x.lineId])).rows[0];
      if (!l || l.direction !== "CRDT" || l.match_status !== "UNMATCHED") throw badRequest("debt.invalid_statement_line");
      bankLineId = l.id;
    }
    const journal = `RPY-${o.id}-${Date.now().toString(36)}`;
    const fc = o.currency !== "SYP" ? { currency: o.currency, amount: num(x.amount) } : null;
    const lines: any[] = [{ account: `BANK:${account}`, debit: r2(pSyp + iSyp), fc }];
    if (pSyp) lines.push({ account: loanAccount(i.borrower_no), credit: pSyp });
    if (iSyp) lines.push({ account: `REV:${rule.interestRevenueCode}`, credit: iSyp });
    await post(c, journal, x.valueDate, lines, "debt_repayment", o.invoice_no ?? String(o.id), `${i.borrower_no}: repayment by ${i.beneficiary ?? i.borrower_name}`);
    if (iSyp) await c.query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, amount, central, local, share_status, note, created_by) VALUES ('DEBT_RECEIPT',$1,$2,$3,$4,$4,0,'NONE',$5,$6)`,
      [journal, x.valueDate, rule.interestRevenueCode, iSyp, `Interest and fees on ${i.borrower_no}`, u.username]);
    const p = await addPayment(c, u.username, { obligationId, valueDate: x.valueDate, type: "PAID", principal, interest, fees, currency: o.currency, amount: num(x.amount), amountSyp: r2(pSyp + iSyp),
      poNo: x.adviceNo ?? null, poDate: x.valueDate, bankAccount: account, bankLineId, journal, note: x.note ?? "Repayment advice received through the bank" });
    if (bankLineId) await c.query("UPDATE bank_statement_lines SET match_status = 'MATCHED', matched_transfer_ref = $2 WHERE id = $1", [bankLineId, p.ref]);
    await settleReceivableFor(c, obligationId, num(x.amount));
    await audit(c, { actor: u.username, action: "debt.repayment_record", entity: "debt_obligation", entityId: obligationId, data: { ref: p.ref, amount: num(x.amount), principal, interest, fees, account } });
    return { ...p, principal, interest, fees, journal, trancheNo: t.tranche_no };
  });
}

/* ---------------- receivables ---------------- */

async function settleReceivable(c: Db, instrumentId: number, kind: string, amount: number) {
  let left = amount;
  for (const r of (await c.query(`SELECT * FROM debt_receivables WHERE instrument_id = $1 AND kind = $2 AND status IN ('OPEN','PARTLY_RECEIVED') ORDER BY due_date, id FOR UPDATE`, [instrumentId, kind])).rows) {
    if (left <= 0) break;
    const open = r2(Number(r.amount) - Number(r.received)), take = Math.min(open, left);
    left = r2(left - take);
    await c.query("UPDATE debt_receivables SET received = received + $2, status = CASE WHEN received + $2 >= amount THEN 'RECEIVED' ELSE 'PARTLY_RECEIVED' END WHERE id = $1", [r.id, take]);
  }
}
async function settleReceivableFor(c: Db, obligationId: number, amount: number) {
  await c.query("UPDATE debt_receivables SET received = received + $2, status = CASE WHEN received + $2 >= amount THEN 'RECEIVED' ELSE 'PARTLY_RECEIVED' END WHERE obligation_id = $1 AND status IN ('OPEN','PARTLY_RECEIVED')", [obligationId, amount]);
}
/** Transfers the drawdown plan in force (expected disbursements) to the receivables (FP 6.5.1). */
export async function transferSchedules(u: AuthUser, x: { instrumentId?: number }) {
  mustOfficer(u);
  return tx(async c => {
    const ids = x?.instrumentId ? [Number(x.instrumentId)] : (await c.query("SELECT id FROM debt_instruments WHERE status = 'VALIDATED' AND kind IN ('BUDGET_LOAN','ON_LENDING','GRANT','SECURITY')")).rows.map((r: any) => r.id);
    let n = 0;
    for (const id of ids) {
      const i = await instrument(c, id);
      for (const d of (await currentDrawdowns(c, id)).filter((d: any) => String(d.due_date).slice(0, 10) >= today())) {
        const t = (await c.query("SELECT currency FROM debt_tranches WHERE id = $1", [d.tranche_id])).rows[0];
        const r = await c.query(`INSERT INTO debt_receivables (kind, instrument_id, drawdown_id, due_date, currency, amount, transferred_by) VALUES ('EXPECTED_DISBURSEMENT',$1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
          [i.id, d.id, d.due_date, t.currency, d.amount, u.username]);
        if (r.rows[0]) n++;
      }
    }
    await audit(c, { actor: u.username, action: "debt.schedules_transfer", entity: "debt_receivables", entityId: x?.instrumentId ?? "all", data: { transferred: n } });
    return { transferred: n };
  });
}
export async function listReceivables(u: AuthUser, status?: string) {
  mustView(u);
  return (await db().query(
    `SELECT r.id, r.kind, r.status, r.due_date::text AS due_date, r.currency, r.amount::float8 AS amount, r.received::float8 AS received, (r.amount - r.received)::float8 AS open,
            i.borrower_no, i.kind AS instrument_kind, COALESCE(i.beneficiary, l.name) AS counterparty, o.invoice_no
       FROM debt_receivables r JOIN debt_instruments i ON i.id = r.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code LEFT JOIN debt_obligations o ON o.id = r.obligation_id
      WHERE ($1::text IS NULL AND r.status <> 'SUPERSEDED' OR r.status = $1) ORDER BY r.due_date, r.id`, [status || null])).rows;
}

/* ---------------- budget proposals ---------------- */

/** Sends next year's forecasts (debt service, calls on guarantees, on-lending, aid and loan inflows) to the Budget Directorate. */
export async function sendProposals(u: AuthUser, x: { year?: number }, forecast: (year: number) => Promise<{ kind: string; economic: string | null; amount: number; basis: string }[]>) {
  mustOfficer(u);
  const year = Number(x?.year ?? new Date().getUTCFullYear() + 1);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("debt.invalid_year");
  const rows = await forecast(year);
  return tx(async c => {
    await c.query("UPDATE debt_budget_proposals SET status = 'SUPERSEDED' WHERE year = $1 AND status = 'SENT'", [year]);
    for (const r of rows) await c.query("INSERT INTO debt_budget_proposals (year, kind, economic, amount_syp, basis, sent_by) VALUES ($1,$2,$3,$4,$5,$6)", [year, r.kind, r.economic, r2(r.amount), r.basis, u.username]);
    await audit(c, { actor: u.username, action: "debt.proposals_send", entity: "debt_budget_proposals", entityId: year, data: { lines: rows.length, total: r2(rows.reduce((s, r) => s + r.amount, 0)) } });
    await notify(c, { role: "BUDGET_DIRECTOR", key: "debt.proposals_sent", params: { year: String(year) } });
    return { year, lines: rows.length };
  });
}
export async function listProposals(u: AuthUser, year?: number) {
  mustView(u);
  return (await db().query(`SELECT id, year, kind, economic, amount_syp::float8 AS amount_syp, basis, status, sent_by, sent_at, decided_by, accepted_amount::float8 AS accepted_amount, decision_reason
                              FROM debt_budget_proposals WHERE ($1::int IS NULL OR year = $1) AND status <> 'SUPERSEDED' ORDER BY year DESC, kind`, [year ?? null])).rows;
}
/** The Budget Directorate records each proposal in the budget (accepted, possibly at another amount) or returns it. */
export async function decideProposal(u: AuthUser, id: number, x: { decision?: string; amount?: number; reason?: string }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  if (!["accept", "return"].includes(x?.decision ?? "")) throw badRequest("debt.invalid_decision");
  return tx(async c => {
    const p = (await c.query("SELECT * FROM debt_budget_proposals WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!p) throw notFound();
    if (p.status !== "SENT") throw conflict("debt.proposal_decided");
    if (x.decision === "return" && !text(x.reason, 15)) throw badRequest("debt.reason_required", { min: 15 });
    if (x.amount != null && !(num(x.amount) >= 0)) throw badRequest("debt.invalid_amount");
    const amount = x.decision === "accept" ? (x.amount != null ? num(x.amount) : Number(p.amount_syp)) : null;
    if (x.decision === "accept" && amount !== Number(p.amount_syp) && !text(x.reason, 15)) throw badRequest("debt.reason_required", { min: 15 });
    await c.query("UPDATE debt_budget_proposals SET status = $2, decided_by = $3, decided_at = now(), accepted_amount = $4, decision_reason = $5 WHERE id = $1",
      [id, x.decision === "accept" ? "ACCEPTED" : "RETURNED", u.username, amount, x.reason ?? null]);
    await audit(c, { actor: u.username, action: `debt.proposal_${x.decision}`, entity: "debt_budget_proposal", entityId: id, data: { kind: p.kind, year: p.year, amount, reason: x.reason } });
    await notify(c, { role: OFFICER, key: "debt.proposal_decided", params: { year: String(p.year), kind: p.kind } });
    return { status: x.decision === "accept" ? "ACCEPTED" : "RETURNED" };
  });
}

/* ---------------- outbound to the external debt management system ---------------- */

/** Transactions recorded here since a date, for the external debt management system to pull. */
export async function transactionsSince(since: string) {
  if (!isDate(since)) throw badRequest("debt.invalid_date", { field: "since" });
  const disb = (await db().query(
    `SELECT 'DISBURSEMENT' AS type, d.ref, i.borrower_no, i.external_ref, t.tranche_no, d.side, d.value_date::text AS value_date, d.currency, d.amount::float8 AS amount,
            d.amount_outstanding::float8 AS principal, 0::float8 AS interest, 0::float8 AS fees, d.status, d.created_at
       FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id WHERE d.created_at >= $1::date`, [since])).rows;
  const pay = (await db().query(
    `SELECT 'PAYMENT' AS type, p.ref, i.borrower_no, i.external_ref, t.tranche_no, o.side, p.value_date::text AS value_date, p.currency, p.amount::float8 AS amount,
            p.principal::float8 AS principal, p.interest::float8 AS interest, p.fees::float8 AS fees, p.type AS status, p.created_at, o.due_date::text AS due_date
       FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id WHERE p.created_at >= $1::date`, [since])).rows;
  return { since, transactions: [...disb, ...pay].sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at))) };
}
