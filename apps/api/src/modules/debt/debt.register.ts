/**
 * The debt and aid register (FP 6.1.1, 6.2.1, 6.3.1, 6.4.1; FP 5.3.1): lenders, agreements
 * (loans, on-lent loans, guarantees, grants, loans given by the government, securities),
 * tranches and their terms, additions and cancellations, fees, waivers and moratoria, the
 * drawdown plan and the obligations (amounts due), each schedule versioned.
 *
 * An agreement is recorded by one DMD officer and validated by another: nothing moves
 * (disbursements, payments) until it is validated. Entry is done once per loan; the
 * schedules can be revised during the year and every revision is kept.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import { ibanValid } from "../documents/documents.service.js";
import { schedule, Terms } from "./debt.engine.js";
import {
  OFFICER, KINDS, LENDING_KINDS, r2, isDate, isCur, today, num, pos, text, dstr, mustView, mustOfficer,
  sypRate, baseRateFn, instrument, tranche, netCommitment, debtRule,
} from "./debt.common.js";

/* ---------------- lenders ---------------- */

const LENDER_KINDS = ["MULTILATERAL", "BILATERAL", "COMMERCIAL", "BONDHOLDERS", "DOMESTIC_BANK", "CENTRAL_BANK", "OTHER"];
export async function listLenders(u: AuthUser) {
  mustView(u);
  return (await db().query("SELECT * FROM debt_lenders ORDER BY code")).rows;
}
export async function saveLender(u: AuthUser, x: any) {
  mustOfficer(u);
  const code = String(x?.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,20}$/.test(code)) throw badRequest("debt.invalid_lender_code");
  if (!text(x.name, 3)) throw badRequest("debt.lender_name_required");
  if (!LENDER_KINDS.includes(x.kind)) throw badRequest("debt.invalid_lender_kind");
  if (!["EXTERNAL", "DOMESTIC"].includes(x.residency)) throw badRequest("debt.invalid_residency");
  if (x.payIban && !ibanValid(x.payIban)) throw badRequest("document.invalid_iban");
  return tx(async c => {
    const before = (await c.query("SELECT * FROM debt_lenders WHERE code = $1", [code])).rows[0];
    await c.query(
      `INSERT INTO debt_lenders (code, name, kind, residency, country, address, contact, particulars, pay_name, pay_iban, active, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11,TRUE),$12)
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, residency = EXCLUDED.residency, country = EXCLUDED.country, address = EXCLUDED.address,
         contact = EXCLUDED.contact, particulars = EXCLUDED.particulars, pay_name = EXCLUDED.pay_name, pay_iban = EXCLUDED.pay_iban, active = EXCLUDED.active`,
      [code, x.name.trim(), x.kind, x.residency, x.country ?? null, x.address ?? null, x.contact ?? null, x.particulars ?? null, x.payName ?? null,
       x.payIban ? String(x.payIban).replace(/\s+/g, "").toUpperCase() : null, x.active ?? null, u.username]);
    await audit(c, { actor: u.username, action: before ? "debt.lender_change" : "debt.lender_create", entity: "debt_lender", entityId: code, data: { name: x.name, kind: x.kind } });
    return { code };
  });
}

/* ---------------- agreements ---------------- */

const TERMS = ["SHORT", "MEDIUM", "LONG"];
function checkInstrument(x: any) {
  if (!KINDS.includes(x?.kind)) throw badRequest("debt.invalid_kind");
  if (!text(x.borrowerNo, 3)) throw badRequest("debt.borrower_no_required");
  if (x.kind !== "GOVERNMENT_LOAN" && !text(x.lenderCode, 2)) throw badRequest("debt.lender_required");
  if (!text(x.borrowerName, 2)) throw badRequest("debt.borrower_required");
  if (["ON_LENDING", "GUARANTEE", "GOVERNMENT_LOAN"].includes(x.kind) && !text(x.beneficiary, 2)) throw badRequest("debt.beneficiary_required");
  if (!isDate(x.signedOn)) throw badRequest("debt.invalid_date", { field: "signedOn" });
  if (x.effectiveOn && !isDate(x.effectiveOn)) throw badRequest("debt.invalid_date", { field: "effectiveOn" });
  if (x.effectiveOn && x.effectiveOn < x.signedOn) throw badRequest("debt.effective_before_signed");
  if (!isCur(x.currency)) throw badRequest("debt.invalid_currency");
  if (!pos(x.amount)) throw badRequest("debt.invalid_amount");
  if (!text(x.purpose, 3)) throw badRequest("debt.purpose_required");
  if (x.term && !TERMS.includes(x.term)) throw badRequest("debt.invalid_term");
  if (x.kind === "GUARANTEE" && !(num(x.guaranteedShare) > 0 && num(x.guaranteedShare) <= 1)) throw badRequest("debt.invalid_guaranteed_share");
  if (x.callProbability != null && !(num(x.callProbability) >= 0 && num(x.callProbability) <= 1)) throw badRequest("debt.invalid_probability");
  if (x.beneficiaryIban && !ibanValid(x.beneficiaryIban)) throw badRequest("document.invalid_iban");
  if (x.sypRate != null && !pos(x.sypRate)) throw badRequest("debt.invalid_rate");
}
/** Term from the repayment period when not given: short up to 1 year, medium up to 5, long beyond (DEBT rule). */
async function termOf(c: Db, x: any) {
  if (x.term) return x.term;
  const t = x.tranches?.[0];
  if (!t?.firstRepayment || !t.instalments) return "LONG";
  const last = new Date(t.firstRepayment); last.setUTCMonth(last.getUTCMonth() + (Number(t.instalments) - 1) * Number(t.frequencyMonths ?? 6));
  const years = (last.getTime() - new Date(x.signedOn).getTime()) / (365.25 * 86_400_000);
  const r = (await debtRule(c)).termYears;
  return years <= r.short ? "SHORT" : years <= r.medium ? "MEDIUM" : "LONG";
}

export async function listInstruments(u: AuthUser, q: URLSearchParams | Record<string, any> = {}) {
  mustView(u);
  const get = (k: string) => q instanceof URLSearchParams ? q.get(k) : q[k];
  const rows = (await db().query(
    `SELECT i.id, i.borrower_no, i.lender_no, i.kind, i.lender_code, l.name AS lender_name, l.kind AS lender_kind, i.borrower_name, i.beneficiary, i.signed_on::text AS signed_on,
            i.effective_on::text AS effective_on, i.currency, i.amount::float8 AS amount, i.amount_syp::float8 AS amount_syp, i.purpose, i.term, i.residency, i.status, i.source,
            i.recorded_by, i.validated_by, i.guaranteed_share::float8 AS guaranteed_share,
            (SELECT COUNT(*)::int FROM debt_tranches t WHERE t.instrument_id = i.id) AS tranches,
            COALESCE((SELECT SUM(d.amount_outstanding) FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id WHERE t.instrument_id = i.id AND d.status <> 'REVERSED'
                        AND d.side = CASE WHEN i.kind = 'GOVERNMENT_LOAN' THEN 'LENDING' ELSE 'BORROWING' END), 0)::float8 AS disbursed,
            COALESCE((SELECT SUM(p.principal) FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id
                       WHERE t.instrument_id = i.id AND p.type <> 'RESCHEDULED' AND o.side = CASE WHEN i.kind = 'GOVERNMENT_LOAN' THEN 'LENDING' ELSE 'BORROWING' END), 0)::float8 AS repaid
       FROM debt_instruments i LEFT JOIN debt_lenders l ON l.code = i.lender_code
      WHERE ($1::text IS NULL OR i.kind = $1) AND ($2::text IS NULL OR i.status = $2)
      ORDER BY i.status = 'DRAFT' DESC, i.signed_on DESC, i.id DESC`, [get("kind") || null, get("status") || null])).rows;
  return rows.map((r: any) => ({ ...r, outstanding: r2(r.disbursed - r.repaid), undisbursed: r.kind === "GUARANTEE" ? null : r2(r.amount - r.disbursed) }));
}

export async function createInstrument(u: AuthUser, x: any, opts: { c?: Db; source?: "MANUAL" | "IMPORT" | "DMFAS"; actor?: string } = {}) {
  if (!opts.source || opts.source === "MANUAL") mustOfficer(u);
  checkInstrument(x);
  const body = async (c: Db) => {
    if ((await c.query("SELECT 1 FROM debt_instruments WHERE borrower_no = $1", [x.borrowerNo.trim()])).rows[0]) throw conflict("debt.borrower_no_exists", { borrowerNo: x.borrowerNo });
    let residency = x.residency;
    if (x.lenderCode) {
      const l = (await c.query("SELECT * FROM debt_lenders WHERE code = $1", [x.lenderCode])).rows[0];
      if (!l) throw badRequest("debt.unknown_lender", { code: x.lenderCode });
      residency = residency ?? l.residency;
    }
    residency = residency ?? "DOMESTIC";
    for (const k of ["principalLine", "interestLine", "feesLine"]) if (x[k] && !(await c.query("SELECT 1 FROM budget_lines WHERE id = $1", [x[k]])).rows[0]) throw badRequest("debt.unknown_budget_line", { line: x[k] });
    const rate = x.sypRate != null ? num(x.sypRate) : await sypRate(c, x.currency, x.signedOn);
    const term = await termOf(c, x);
    const actor = opts.actor ?? u.username;
    const i = (await c.query(
      `INSERT INTO debt_instruments (borrower_no, lender_no, kind, lender_code, borrower_name, borrower_particulars, beneficiary, beneficiary_iban, signed_on, effective_on, currency, amount,
                                     syp_rate, amount_syp, purpose, economic_purpose, term, residency, description, receipt_class, principal_line, interest_line, fees_line,
                                     guaranteed_share, call_probability, source, external_ref, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING id`,
      [x.borrowerNo.trim(), x.lenderNo ?? null, x.kind, x.lenderCode ?? null, x.borrowerName.trim(), x.borrowerParticulars ?? null, x.beneficiary ?? null,
       x.beneficiaryIban ? String(x.beneficiaryIban).replace(/\s+/g, "").toUpperCase() : null, x.signedOn, x.effectiveOn ?? null, x.currency, num(x.amount), rate, r2(num(x.amount) * rate),
       x.purpose.trim(), x.economicPurpose ?? null, term, residency, x.description ?? null, x.receiptClass ?? null, x.principalLine ?? null, x.interestLine ?? null, x.feesLine ?? null,
       x.kind === "GUARANTEE" ? num(x.guaranteedShare) : null, x.callProbability != null ? num(x.callProbability) : null, opts.source ?? "MANUAL", x.externalRef ?? null, actor])).rows[0];
    for (const t of x.tranches ?? []) await addTrancheIn(c, actor, i.id, x, t);
    for (const l of x.aidLines ?? []) await c.query("INSERT INTO debt_instrument_lines (instrument_id, budget_line_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [i.id, l]);
    await audit(c, { actor, action: "debt.instrument_record", entity: "debt_instrument", entityId: i.id, data: { borrowerNo: x.borrowerNo, kind: x.kind, amount: num(x.amount), currency: x.currency, source: opts.source ?? "MANUAL" } });
    await notify(c, { role: OFFICER, key: "debt.to_validate", params: { ref: x.borrowerNo } });
    return { id: i.id, borrowerNo: x.borrowerNo.trim() };
  };
  return opts.c ? body(opts.c) : tx(body);
}

/** Changes an agreement still in draft (validated agreements change through tranche amendments). */
export async function updateInstrument(u: AuthUser, id: number, x: any) {
  mustOfficer(u);
  return tx(async c => {
    const i = await instrument(c, id, true);
    if (i.status !== "DRAFT") throw conflict("debt.not_draft");
    if (x.version != null && Number(x.version) !== i.version) throw conflict("debt.stale", { current: i.version });
    const merged = { kind: i.kind, borrowerNo: i.borrower_no, lenderCode: i.lender_code, borrowerName: i.borrower_name, beneficiary: i.beneficiary, signedOn: dstr(i.signed_on),
      effectiveOn: dstr(i.effective_on), currency: i.currency, amount: Number(i.amount), purpose: i.purpose, term: i.term, guaranteedShare: i.guaranteed_share, ...x };
    checkInstrument(merged);
    const rate = x.sypRate != null ? num(x.sypRate) : Number(i.syp_rate);
    await c.query(
      `UPDATE debt_instruments SET lender_no = $2, borrower_name = $3, borrower_particulars = $4, beneficiary = $5, beneficiary_iban = $6, signed_on = $7, effective_on = $8, amount = $9,
              syp_rate = $10, amount_syp = $11, purpose = $12, economic_purpose = $13, term = $14, description = $15, receipt_class = $16, principal_line = $17, interest_line = $18,
              fees_line = $19, guaranteed_share = $20, call_probability = $21, version = version + 1 WHERE id = $1`,
      [id, merged.lenderNo ?? i.lender_no, merged.borrowerName, merged.borrowerParticulars ?? i.borrower_particulars, merged.beneficiary ?? null, merged.beneficiaryIban ?? i.beneficiary_iban,
       merged.signedOn, merged.effectiveOn ?? null, num(merged.amount), rate, r2(num(merged.amount) * rate), merged.purpose, merged.economicPurpose ?? i.economic_purpose, merged.term,
       merged.description ?? i.description, merged.receiptClass ?? i.receipt_class, merged.principalLine ?? i.principal_line, merged.interestLine ?? i.interest_line, merged.feesLine ?? i.fees_line,
       i.kind === "GUARANTEE" ? num(merged.guaranteedShare) : null, merged.callProbability ?? i.call_probability]);
    await audit(c, { actor: u.username, action: "debt.instrument_change", entity: "debt_instrument", entityId: id, data: { fields: Object.keys(x) } });
    return { ok: true };
  });
}

/** Validation by a second DMD officer: checks completeness and signs. */
export async function validateInstrument(u: AuthUser, id: number, input: { decision?: "validate" | "cancel"; reason?: string }) {
  mustOfficer(u);
  return tx(async c => {
    const i = await instrument(c, id, true);
    if (i.status !== "DRAFT") throw conflict("debt.not_draft");
    if (i.recorded_by === u.username) throw forbidden("debt.segregation_of_duties");
    if (input?.decision === "cancel") {
      if (!text(input.reason, 15)) throw badRequest("debt.reason_required", { min: 15 });
      await c.query("UPDATE debt_instruments SET status = 'CANCELLED', closure_note = $2, validated_by = $3, validated_at = now() WHERE id = $1", [id, input.reason!.trim(), u.username]);
      await audit(c, { actor: u.username, action: "debt.instrument_cancel", entity: "debt_instrument", entityId: id, data: { reason: input.reason } });
      return { status: "CANCELLED" };
    }
    const problems = await completeness(c, i);
    if (problems.length) throw badRequest("debt.incomplete", { problems: problems.join(", ") });
    const sig = await signDecision(c, u.id, { type: "debt_instrument", id, borrowerNo: i.borrower_no, kind: i.kind, currency: i.currency, amount: Number(i.amount).toFixed(2) });
    await c.query("UPDATE debt_instruments SET status = 'VALIDATED', validated_by = $2, validated_at = now(), signature = $3, signed_payload = $4 WHERE id = $1", [id, u.username, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "debt.instrument_validate", entity: "debt_instrument", entityId: id, data: { borrowerNo: i.borrower_no, fingerprint: sig.fingerprint } });
    // first service schedule, from the terms
    await regenerateIn(c, u.username, id, "Schedule calculated from the agreement terms at validation", "CALCULATED");
    return { status: "VALIDATED" };
  });
}
async function completeness(c: Db, i: any) {
  const out: string[] = [];
  const ts = (await c.query("SELECT * FROM debt_tranches WHERE instrument_id = $1", [i.id])).rows;
  if (!ts.length) out.push("tranche");
  const total = ts.reduce((s: number, t: any) => s + Number(t.commitment), 0);
  if (ts.length && r2(total) > r2(Number(i.amount))) out.push("tranche amounts exceed the agreement");
  if (i.kind === "GRANT" && !i.receipt_class) out.push("receipt classification");
  if (["BUDGET_LOAN", "ON_LENDING", "SECURITY"].includes(i.kind)) {
    if (!i.principal_line) out.push("principal budget line");
    if (!i.interest_line) out.push("interest budget line");
  }
  if (i.kind === "GUARANTEE" && !i.principal_line) out.push("budget line for calls");
  if (i.kind === "GOVERNMENT_LOAN" && !i.principal_line) out.push("budget line for disbursements");
  if (LENDING_KINDS.includes(i.kind) && i.kind === "GOVERNMENT_LOAN" && !i.beneficiary_iban) out.push("loanee bank account");
  if (i.kind !== "GRANT" && ts.some((t: any) => !t.first_repayment || !t.instalments)) out.push("repayment terms");
  return out;
}

/** Closure (e.g. a guarantee released at the end of the loan, or a loan fully repaid). */
export async function closeInstrument(u: AuthUser, id: number, input: { closedOn?: string; note?: string }) {
  mustOfficer(u);
  if (!isDate(input?.closedOn)) throw badRequest("debt.invalid_date", { field: "closedOn" });
  if (!text(input.note, 15)) throw badRequest("debt.reason_required", { min: 15 });
  return tx(async c => {
    const i = await instrument(c, id, true);
    if (i.status !== "VALIDATED") throw conflict("debt.not_validated");
    const open = (await c.query(
      `SELECT COUNT(*)::int AS n FROM debt_payment_requests WHERE instrument_id = $1 AND status IN ('PREPARED','AUTHORISED','SENDING','SEND_FAILED')`, [id])).rows[0].n;
    if (open) throw conflict("debt.open_payments");
    await c.query("UPDATE debt_instruments SET status = 'CLOSED', closed_on = $2, closure_note = $3 WHERE id = $1", [id, input.closedOn, input.note!.trim()]);
    await c.query("UPDATE debt_tranches SET status = 'CLOSED', status_changed_on = $2 WHERE instrument_id = $1", [id, input.closedOn]);
    await audit(c, { actor: u.username, action: "debt.instrument_close", entity: "debt_instrument", entityId: id, data: { closedOn: input.closedOn, note: input.note } });
    return { status: "CLOSED" };
  });
}

/* ---------------- tranches ---------------- */

const PAY_TYPES = ["PRINCIPAL_AND_INTEREST", "INTEREST_ONLY"], MODELS = ["FIXED", "DISBURSEMENT_RATE", "VARIABLE", "NONE"];
const DAY_COUNTS = ["ACT_360", "ACT_365", "30_360"], METHODS = ["EQUAL_PRINCIPAL", "ANNUITY", "BULLET"];
const CHARGES = ["FRONT_END", "COMMITMENT", "MANAGEMENT", "GUARANTEE", "SERVICE", "OTHER"], CALCS = ["FLAT", "PCT_OF_COMMITMENT", "PCT_UNDISBURSED_PA", "PCT_OUTSTANDING_PA"];
const RELIEFS = ["MORATORIUM_PRINCIPAL", "MORATORIUM_ALL", "WAIVER_INTEREST", "WAIVER_FEES"];

function checkTranche(t: any) {
  if (!text(t?.trancheNo, 1)) throw badRequest("debt.tranche_no_required");
  if (t.currency && !isCur(t.currency)) throw badRequest("debt.invalid_currency");
  if (!pos(t.commitment)) throw badRequest("debt.invalid_amount");
  for (const k of ["disbFrom", "disbTo", "firstRepayment"]) if (t[k] && !isDate(t[k])) throw badRequest("debt.invalid_date", { field: k });
  if (t.paymentType && !PAY_TYPES.includes(t.paymentType)) throw badRequest("debt.invalid_payment_type");
  if (t.interestModel && !MODELS.includes(t.interestModel)) throw badRequest("debt.invalid_interest_model");
  if (t.interestModel === "VARIABLE" && !text(t.baseRate, 2)) throw badRequest("debt.base_rate_required");
  if (t.dayCount && !DAY_COUNTS.includes(t.dayCount)) throw badRequest("debt.invalid_day_count");
  if (t.repaymentMethod && !METHODS.includes(t.repaymentMethod)) throw badRequest("debt.invalid_method");
  if (t.instalments != null && !(Number.isInteger(Number(t.instalments)) && Number(t.instalments) > 0)) throw badRequest("debt.invalid_instalments");
  if (t.frequencyMonths != null && ![1, 3, 6, 12].includes(Number(t.frequencyMonths))) throw badRequest("debt.invalid_frequency");
  if (t.interestRate != null && !(num(t.interestRate) >= 0 && num(t.interestRate) < 100)) throw badRequest("debt.invalid_rate");
  for (const f of t.fees ?? []) {
    if (!text(f.name, 2) || !CHARGES.includes(f.charge) || !CALCS.includes(f.calculation)) throw badRequest("debt.invalid_fee");
    if (f.calculation === "FLAT" ? !pos(f.amount) : !(num(f.rate) > 0)) throw badRequest("debt.invalid_fee");
  }
  for (const r of t.reliefs ?? []) if (!RELIEFS.includes(r.kind) || !isDate(r.from) || !isDate(r.to) || r.to < r.from || !text(r.note, 5)) throw badRequest("debt.invalid_relief");
}
async function addTrancheIn(c: Db, actor: string, instrumentId: number, i: any, t: any) {
  checkTranche(t);
  if (t.specialAccount && !(await c.query("SELECT 1 FROM bank_accounts WHERE id = $1", [t.specialAccount])).rows[0]) throw badRequest("debt.unknown_account", { account: t.specialAccount });
  const r = (await c.query(
    `INSERT INTO debt_tranches (instrument_id, tranche_no, currency, pool_name, use_pool, disb_from, disb_to, commitment, purpose_code, purpose, amount_allocated, special_account,
                                payment_type, interest_model, interest_rate, base_rate, day_count, repayment_method, first_repayment, instalments, frequency_months, onlend_margin, description, status_changed_on)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING id`,
    [instrumentId, String(t.trancheNo).trim(), t.currency ?? i.currency, t.poolName ?? null, !!t.usePool, t.disbFrom ?? null, t.disbTo ?? null, num(t.commitment), t.purposeCode ?? null,
     t.purpose ?? null, t.amountAllocated != null ? num(t.amountAllocated) : num(t.commitment), t.specialAccount ?? null, t.paymentType ?? "PRINCIPAL_AND_INTEREST",
     t.interestModel ?? (i.kind === "GRANT" ? "NONE" : "FIXED"), num(t.interestRate ?? 0), t.baseRate ?? null, t.dayCount ?? "ACT_360", t.repaymentMethod ?? "EQUAL_PRINCIPAL",
     t.firstRepayment ?? null, t.instalments ?? null, t.frequencyMonths ?? 6, num(t.onlendMargin ?? 0), t.description ?? null, i.signedOn ?? today()])).rows[0];
  for (const f of t.fees ?? []) await c.query("INSERT INTO debt_fees (tranche_id, name, charge, calculation, rate, amount, side) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [r.id, f.name.trim(), f.charge, f.calculation, f.rate != null ? num(f.rate) : null, f.amount != null ? num(f.amount) : null, f.side === "LENDING" ? "LENDING" : "BORROWING"]);
  for (const x of t.reliefs ?? []) await c.query("INSERT INTO debt_reliefs (tranche_id, kind, date_from, date_to, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [r.id, x.kind, x.from, x.to, x.note.trim(), actor]);
  if (t.drawdowns?.length) await saveDrawdownsIn(c, actor, instrumentId, [{ trancheId: r.id, rows: t.drawdowns }], "Drawdown plan from the agreement", "MANUAL");
  return r.id;
}
export async function addTranche(u: AuthUser, instrumentId: number, t: any) {
  mustOfficer(u);
  return tx(async c => {
    const i = await instrument(c, instrumentId, true);
    if (i.status !== "DRAFT") throw conflict("debt.not_draft");
    const id = await addTrancheIn(c, u.username, instrumentId, { ...i, signedOn: dstr(i.signed_on) }, t);
    await audit(c, { actor: u.username, action: "debt.tranche_add", entity: "debt_instrument", entityId: instrumentId, data: { trancheNo: t.trancheNo, commitment: num(t.commitment) } });
    return { id };
  });
}

/** Amendments to a validated tranche: additions, cancellations, status, fees, waivers and moratoria. */
export async function amendTranche(u: AuthUser, trancheId: number, x: any) {
  mustOfficer(u);
  if (!isDate(x?.date)) throw badRequest("debt.invalid_date", { field: "date" });
  if (!text(x.reason, 10)) throw badRequest("debt.reason_required", { min: 10 });
  return tx(async c => {
    const t = await tranche(c, trancheId);
    if (!["DRAFT", "VALIDATED"].includes(t.instrument_status)) throw conflict("debt.not_open");
    const kind = x.kind;
    if (kind === "ADDITION" || kind === "CANCELLATION") {
      if (!pos(x.amount)) throw badRequest("debt.invalid_amount");
      if (kind === "CANCELLATION") {
        const disbursed = Number((await c.query("SELECT COALESCE(SUM(amount_outstanding),0) AS n FROM debt_disbursements WHERE tranche_id = $1 AND status <> 'REVERSED'", [trancheId])).rows[0].n);
        if (num(x.amount) > r2((await netCommitment(c, trancheId)) - disbursed)) throw conflict("debt.cancellation_over_undisbursed", { undisbursed: r2((await netCommitment(c, trancheId)) - disbursed) });
      }
      await c.query("INSERT INTO debt_tranche_changes (tranche_id, kind, change_date, amount, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [trancheId, kind, x.date, num(x.amount), x.reason.trim(), u.username]);
      await c.query("UPDATE debt_tranches SET amount_changed_on = $2 WHERE id = $1", [trancheId, x.date]);
    } else if (kind === "STATUS") {
      if (!["ACTIVE", "FULLY_DISBURSED", "SUSPENDED", "CANCELLED", "CLOSED"].includes(x.status)) throw badRequest("debt.invalid_status");
      await c.query("INSERT INTO debt_tranche_changes (tranche_id, kind, change_date, status, reason, created_by) VALUES ($1,'STATUS',$2,$3,$4,$5)", [trancheId, x.date, x.status, x.reason.trim(), u.username]);
      await c.query("UPDATE debt_tranches SET status = $2, status_changed_on = $3 WHERE id = $1", [trancheId, x.status, x.date]);
    } else if (kind === "FEE") {
      checkTranche({ trancheNo: "x", commitment: 1, fees: [x.fee] });
      await c.query("INSERT INTO debt_fees (tranche_id, name, charge, calculation, rate, amount, side) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [trancheId, x.fee.name.trim(), x.fee.charge, x.fee.calculation, x.fee.rate ?? null, x.fee.amount ?? null, x.fee.side === "LENDING" ? "LENDING" : "BORROWING"]);
    } else if (kind === "RELIEF") {
      checkTranche({ trancheNo: "x", commitment: 1, reliefs: [{ ...x.relief, note: x.reason }] });
      await c.query("INSERT INTO debt_reliefs (tranche_id, kind, date_from, date_to, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [trancheId, x.relief.kind, x.relief.from, x.relief.to, x.reason.trim(), u.username]);
    } else if (kind === "TERMS") {
      checkTranche({ trancheNo: "x", commitment: 1, ...x.terms });
      const m: Record<string, string> = { interestRate: "interest_rate", interestModel: "interest_model", baseRate: "base_rate", dayCount: "day_count", repaymentMethod: "repayment_method",
        firstRepayment: "first_repayment", instalments: "instalments", frequencyMonths: "frequency_months", paymentType: "payment_type", disbTo: "disb_to", specialAccount: "special_account", onlendMargin: "onlend_margin" };
      for (const [k, col] of Object.entries(m)) if (x.terms?.[k] !== undefined) await c.query(`UPDATE debt_tranches SET ${col} = $2 WHERE id = $1`, [trancheId, x.terms[k]]);
    } else throw badRequest("debt.invalid_amendment");
    await audit(c, { actor: u.username, action: "debt.tranche_amend", entity: "debt_tranche", entityId: trancheId, data: { kind, amount: x.amount, status: x.status, reason: x.reason } });
    if (t.instrument_status === "VALIDATED" && x.regenerate !== false && kind !== "STATUS") await regenerateIn(c, u.username, t.iid, `After amendment: ${x.reason.trim()}`, "CALCULATED");
    return { ok: true };
  });
}

/* ---------------- drawdown plan (versioned) ---------------- */

async function nextRevision(c: Db, instrumentId: number, kind: "DRAWDOWN" | "SERVICE", reason: string, source: string, actor: string) {
  const n = (await c.query("SELECT COALESCE(MAX(rev_no), 0) + 1 AS n FROM debt_revisions WHERE instrument_id = $1 AND kind = $2", [instrumentId, kind])).rows[0].n;
  return (await c.query("INSERT INTO debt_revisions (instrument_id, kind, rev_no, reason, source, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, rev_no", [instrumentId, kind, n, reason, source, actor])).rows[0];
}
/** The drawdown plan in force: the latest revision. */
export async function currentDrawdowns(c: Db, instrumentId: number) {
  return (await c.query(
    `SELECT d.id, d.tranche_id, d.due_date::text AS due_date, d.amount::float8 AS amount, r.rev_no FROM debt_drawdowns d JOIN debt_revisions r ON r.id = d.revision_id
      WHERE r.id = (SELECT id FROM debt_revisions WHERE instrument_id = $1 AND kind = 'DRAWDOWN' ORDER BY rev_no DESC LIMIT 1) ORDER BY d.due_date`, [instrumentId])).rows;
}
async function saveDrawdownsIn(c: Db, actor: string, instrumentId: number, plan: { trancheId: number; rows: { date: string; amount: number }[] }[], reason: string, source: string) {
  for (const p of plan) for (const r of p.rows) if (!isDate(r.date) || !pos(r.amount)) throw badRequest("debt.invalid_drawdown");
  // keep tranches not mentioned from the previous revision
  const prev = await currentDrawdowns(c, instrumentId);
  const rev = await nextRevision(c, instrumentId, "DRAWDOWN", reason, source, actor);
  const given = new Set(plan.map(p => p.trancheId));
  for (const d of prev.filter((d: any) => !given.has(d.tranche_id))) await c.query("INSERT INTO debt_drawdowns (revision_id, tranche_id, due_date, amount) VALUES ($1,$2,$3,$4)", [rev.id, d.tranche_id, d.due_date, d.amount]);
  for (const p of plan) for (const r of p.rows) await c.query("INSERT INTO debt_drawdowns (revision_id, tranche_id, due_date, amount) VALUES ($1,$2,$3,$4)", [rev.id, p.trancheId, r.date, num(r.amount)]);
  // receivables already transferred for the old plan are superseded
  await c.query(`UPDATE debt_receivables SET status = 'SUPERSEDED' WHERE kind = 'EXPECTED_DISBURSEMENT' AND instrument_id = $1 AND status = 'OPEN'`, [instrumentId]);
  return rev;
}
export async function saveDrawdowns(u: AuthUser, instrumentId: number, x: { reason?: string; plan?: { trancheId: number; rows: { date: string; amount: number }[] }[] }) {
  mustOfficer(u);
  if (!text(x?.reason, 10)) throw badRequest("debt.reason_required", { min: 10 });
  if (!Array.isArray(x.plan) || !x.plan.length) throw badRequest("debt.invalid_drawdown");
  return tx(async c => {
    const i = await instrument(c, instrumentId, true);
    if (!["DRAFT", "VALIDATED"].includes(i.status)) throw conflict("debt.not_open");
    for (const p of x.plan!) {
      const t = (await c.query("SELECT id FROM debt_tranches WHERE id = $1 AND instrument_id = $2", [p.trancheId, instrumentId])).rows[0];
      if (!t) throw badRequest("debt.unknown_tranche");
      const total = r2(p.rows.reduce((s, r) => s + num(r.amount), 0));
      const disbursed = Number((await c.query("SELECT COALESCE(SUM(amount_outstanding),0) AS n FROM debt_disbursements WHERE tranche_id = $1 AND status <> 'REVERSED'", [p.trancheId])).rows[0].n);
      if (r2(total + disbursed) > r2(await netCommitment(c, p.trancheId))) throw conflict("debt.plan_over_commitment", { undisbursed: r2((await netCommitment(c, p.trancheId)) - disbursed) });
    }
    const rev = await saveDrawdownsIn(c, u.username, instrumentId, x.plan!, x.reason!.trim(), "MANUAL");
    await audit(c, { actor: u.username, action: "debt.drawdown_revise", entity: "debt_instrument", entityId: instrumentId, data: { revision: rev.rev_no, reason: x.reason } });
    if (i.status === "VALIDATED") await regenerateIn(c, u.username, instrumentId, `Drawdown plan revision ${rev.rev_no}`, "CALCULATED");
    return { revision: rev.rev_no };
  });
}

/* ---------------- obligations (amounts due) ---------------- */

/** Terms of a tranche for the engine (one side). */
export async function termsOf(c: Db, t: any, side: "BORROWING" | "LENDING", i: any): Promise<Terms> {
  return {
    commitment: await netCommitment(c, t.id), paymentType: t.payment_type, interestModel: t.interest_model, rate: Number(t.interest_rate), dayCount: t.day_count,
    method: t.repayment_method, firstRepayment: dstr(t.first_repayment)!, instalments: Number(t.instalments ?? 0), frequencyMonths: Number(t.frequency_months),
    effectiveOn: dstr(i.effective_on) ?? dstr(i.signed_on), disbTo: dstr(t.disb_to), margin: side === "LENDING" ? Number(t.onlend_margin) : 0,
  };
}
/** Disbursements forming principal on a side: actual (not reversed), then the plan in force from today. */
export async function disbursementsOf(c: Db, trancheId: number, side: "BORROWING" | "LENDING", withPlan = true, kind?: string) {
  // the on-lent side follows the government's own disbursements marked as direct payment, plus its own
  const actual = (await c.query(
    `SELECT value_date::text AS date, amount_outstanding::float8 AS amount, interest_rate::float8 AS rate FROM debt_disbursements
      WHERE tranche_id = $1 AND status <> 'REVERSED' AND (side = $2 OR ($2 = 'LENDING' AND $3 = 'ON_LENDING' AND side = 'BORROWING' AND direct_payment))`, [trancheId, side, kind ?? ""])).rows;
  if (!withPlan) return actual;
  const t = (await c.query("SELECT instrument_id FROM debt_tranches WHERE id = $1", [trancheId])).rows[0];
  const plan = (await currentDrawdowns(c, t.instrument_id)).filter((d: any) => d.tranche_id === trancheId && d.due_date >= today());
  return [...actual.map((a: any) => ({ ...a, date: String(a.date).slice(0, 10) })), ...plan.map((p: any) => ({ date: String(p.due_date).slice(0, 10), amount: p.amount }))];
}
/** The sides a kind of agreement has obligations on. */
export function sidesOf(kind: string): ("BORROWING" | "LENDING")[] {
  if (kind === "GRANT") return [];
  if (kind === "GOVERNMENT_LOAN") return ["LENDING"];
  if (kind === "ON_LENDING" || kind === "GUARANTEE") return ["BORROWING", "LENDING"];
  return ["BORROWING"];
}
/** Calculated obligations of one tranche side (used for the register and for analysis). */
export async function calculate(c: Db, t: any, i: any, side: "BORROWING" | "LENDING", withPlan = true) {
  const terms = await termsOf(c, t, side, i);
  const fees = (await c.query("SELECT * FROM debt_fees WHERE tranche_id = $1 AND side = $2", [t.id, side])).rows
    .map((f: any) => ({ name: f.name, charge: f.charge, calculation: f.calculation, rate: f.rate == null ? null : Number(f.rate), amount: f.amount == null ? null : Number(f.amount) }));
  const reliefs = (await c.query("SELECT kind, date_from::text AS from, date_to::text AS to FROM debt_reliefs WHERE tranche_id = $1", [t.id])).rows
    .map((r: any) => ({ kind: r.kind, from: String(r.from).slice(0, 10), to: String(r.to).slice(0, 10) }));
  let disbs = await disbursementsOf(c, t.id, side, withPlan, i.kind);
  // a guarantee's government side: only the fee on the guaranteed share of what the beneficiary owes
  if (i.kind === "GUARANTEE" && side === "LENDING") {
    const share = Number(i.guaranteed_share ?? 1);
    disbs = (await disbursementsOf(c, t.id, "BORROWING", withPlan)).map((d: any) => ({ ...d, amount: d.amount * share }));
    return schedule({ ...terms, interestModel: "NONE", paymentType: "INTEREST_ONLY" }, disbs, fees, reliefs);
  }
  const base = await baseRateFn(c, t.base_rate);
  return schedule(terms, disbs, fees, reliefs, base);
}

/**
 * New service schedule revision: obligations still only forecast (not billed, not requested,
 * nothing paid) are superseded and calculated again from the terms; billed, requested or paid
 * obligations are kept as they are.
 */
export async function regenerateIn(c: Db, actor: string, instrumentId: number, reason: string, source: "CALCULATED" | "IMPORT" | "DMFAS") {
  const i = await instrument(c, instrumentId);
  const sides = sidesOf(i.kind);
  if (!sides.length) return null;
  const rev = await nextRevision(c, instrumentId, "SERVICE", reason, source, actor);
  const ts = (await c.query("SELECT * FROM debt_tranches WHERE instrument_id = $1 AND status <> 'CANCELLED'", [instrumentId])).rows;
  let added = 0;
  for (const t of ts) for (const side of sides) {
    const frozen = (await c.query(
      `SELECT o.id, o.due_date::text AS due_date FROM debt_obligations o WHERE o.tranche_id = $1 AND o.side = $2 AND o.current
         AND (o.invoice_no IS NOT NULL OR o.manual OR EXISTS (SELECT 1 FROM debt_payments p WHERE p.obligation_id = o.id)
              OR EXISTS (SELECT 1 FROM debt_payment_requests r WHERE r.obligation_id = o.id AND r.status NOT IN ('DECLINED','CANCELLED','REJECTED')))`, [t.id, side])).rows;
    const keep = new Set(frozen.map((f: any) => String(f.due_date).slice(0, 10)));
    await c.query(`UPDATE debt_obligations SET current = FALSE WHERE tranche_id = $1 AND side = $2 AND current AND id <> ALL($3::int[])`, [t.id, side, frozen.map((f: any) => f.id)]);
    for (const d of await calculate(c, t, i, side)) {
      if (keep.has(d.dueDate)) continue;
      const o = (await c.query(
        `INSERT INTO debt_obligations (tranche_id, side, revision_id, period_from, period_to, due_date, principal, interest, fees, waived, calc_note, created_by, repayment_currency, rate_payment_tranche)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1) RETURNING id`,
        [t.id, side, rev.id, d.periodFrom, d.periodTo, d.dueDate, d.principal, d.interest, d.fees, d.waived, d.notes.join("; ") || null, actor, t.currency])).rows[0];
      for (const f of d.feeLines) await c.query("INSERT INTO debt_obligation_fees (obligation_id, name, amount) VALUES ($1,$2,$3)", [o.id, f.name, f.amount]);
      added++;
    }
  }
  // receivables of superseded instalments go too
  await c.query(`UPDATE debt_receivables r SET status = 'SUPERSEDED' FROM debt_obligations o WHERE r.obligation_id = o.id AND NOT o.current AND r.status = 'OPEN'`);
  await audit(c, { actor, action: "debt.schedule_revise", entity: "debt_instrument", entityId: instrumentId, data: { revision: rev.rev_no, reason, obligations: added } });
  return { revision: rev.rev_no, obligations: added };
}
export async function regenerate(u: AuthUser, instrumentId: number, x: { reason?: string }) {
  mustOfficer(u);
  if (!text(x?.reason, 10)) throw badRequest("debt.reason_required", { min: 10 });
  return tx(async c => {
    const i = await instrument(c, instrumentId, true);
    if (i.status !== "VALIDATED") throw conflict("debt.not_validated");
    return regenerateIn(c, u.username, instrumentId, x.reason!.trim(), "CALCULATED");
  });
}

/** An obligation entered by hand (e.g. from the lender's schedule). */
export async function addObligation(u: AuthUser, trancheId: number, x: any) {
  mustOfficer(u);
  if (!isDate(x?.dueDate)) throw badRequest("debt.invalid_date", { field: "dueDate" });
  const p = num(x.principal ?? 0), i = num(x.interest ?? 0), fees = (x.fees ?? []) as { name: string; amount: number }[];
  if ([p, i].some(v => !(v >= 0)) || fees.some(f => !text(f.name, 2) || !pos(f.amount)) || p + i + fees.reduce((s, f) => s + num(f.amount), 0) <= 0) throw badRequest("debt.invalid_amount");
  const side = x.side === "LENDING" ? "LENDING" : "BORROWING";
  return tx(async c => {
    const t = await tranche(c, trancheId);
    if (t.instrument_status !== "VALIDATED") throw conflict("debt.not_validated");
    if (!sidesOf(t.kind).includes(side)) throw badRequest("debt.invalid_side");
    const rev = await nextRevision(c, t.iid, "SERVICE", text(x.reason, 5) ? x.reason.trim() : "Obligation entered by hand", "MANUAL", u.username);
    const feeTotal = r2(fees.reduce((s, f) => s + num(f.amount), 0));
    const o = (await c.query(
      `INSERT INTO debt_obligations (tranche_id, side, revision_id, period_from, period_to, due_date, principal, interest, fees, manual, created_by, repayment_currency, rate_payment_tranche, rate_tranche_pool)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,$10,$11,$12,$13) RETURNING id`,
      [trancheId, side, rev.id, x.periodFrom ?? null, x.periodTo ?? null, x.dueDate, p, i, feeTotal, u.username, x.repaymentCurrency ?? t.currency, x.ratePaymentTranche ?? 1, x.rateTranchePool ?? null])).rows[0];
    for (const f of fees) await c.query("INSERT INTO debt_obligation_fees (obligation_id, name, amount) VALUES ($1,$2,$3)", [o.id, f.name.trim(), num(f.amount)]);
    await audit(c, { actor: u.username, action: "debt.obligation_add", entity: "debt_obligation", entityId: o.id, data: { trancheId, dueDate: x.dueDate, principal: p, interest: i, fees: feeTotal } });
    return { id: o.id };
  });
}

/** The lender's actual billing for an obligation (paper or electronic file), kept beside the calculation. */
export async function recordBilling(u: AuthUser, obligationId: number, x: any, c0?: Db) {
  if (!c0) mustOfficer(u);
  if (!text(x?.invoiceNo, 2) || !isDate(x.invoiceDate)) throw badRequest("debt.invalid_billing");
  for (const k of ["principal", "interest", "fees"]) if (x[k] != null && !(num(x[k]) >= 0)) throw badRequest("debt.invalid_billing");
  if (x.repaymentCurrency && !isCur(x.repaymentCurrency)) throw badRequest("debt.invalid_currency");
  const body = async (c: Db) => {
    const o = (await c.query("SELECT o.*, t.instrument_id FROM debt_obligations o JOIN debt_tranches t ON t.id = o.tranche_id WHERE o.id = $1 FOR UPDATE OF o", [obligationId])).rows[0];
    if (!o || !o.current) throw notFound();
    if (o.side !== "BORROWING") throw badRequest("debt.billing_borrowing_only");
    await c.query(
      `UPDATE debt_obligations SET invoice_no = $2, invoice_date = $3, billed_principal = $4, billed_interest = $5, billed_fees = $6, billing_source = $7,
              repayment_currency = COALESCE($8, repayment_currency), rate_payment_tranche = COALESCE($9, rate_payment_tranche), rate_tranche_pool = COALESCE($10, rate_tranche_pool) WHERE id = $1`,
      [obligationId, x.invoiceNo.trim(), x.invoiceDate, num(x.principal ?? o.principal), num(x.interest ?? o.interest), num(x.fees ?? o.fees), x.source === "FILE" ? "FILE" : "PAPER",
       x.repaymentCurrency ?? null, x.ratePaymentTranche != null ? num(x.ratePaymentTranche) : null, x.rateTranchePool != null ? num(x.rateTranchePool) : null]);
    const diff = r2(num(x.principal ?? o.principal) + num(x.interest ?? o.interest) + num(x.fees ?? o.fees) - (Number(o.principal) + Number(o.interest) + Number(o.fees)));
    await audit(c, { actor: u.username, action: "debt.billing_record", entity: "debt_obligation", entityId: obligationId, data: { invoiceNo: x.invoiceNo, difference: diff, source: x.source ?? "PAPER" } });
    return { difference: diff };
  };
  return c0 ? body(c0) : tx(body);
}

/** A lender's billing file: invoice_no,invoice_date,borrower_no,tranche_no,due_date,principal,interest,fees[,repayment_currency,rate]. */
export async function importBilling(u: AuthUser, x: { text?: string }) {
  mustOfficer(u);
  const rows = String(x?.text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const head = (rows.shift() ?? "").toLowerCase().split(",").map(s => s.trim());
  const need = ["invoice_no", "invoice_date", "borrower_no", "tranche_no", "due_date", "principal", "interest", "fees"];
  if (need.some((k, n) => head[n] !== k)) throw badRequest("debt.bad_file_columns", { expected: need.join(",") });
  return tx(async c => {
    const out: any[] = [];
    for (const [n, line] of rows.entries()) {
      const v = line.split(",").map(s => s.trim());
      const o = (await c.query(
        `SELECT o.id FROM debt_obligations o JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
          WHERE i.borrower_no = $1 AND t.tranche_no = $2 AND o.due_date = $3 AND o.side = 'BORROWING' AND o.current`, [v[2], v[3], v[4]])).rows[0];
      if (!o) throw badRequest("debt.billing_no_obligation", { line: n + 2, borrowerNo: v[2], dueDate: v[4] });
      const r = await recordBilling(u, o.id, { invoiceNo: v[0], invoiceDate: v[1], principal: v[5], interest: v[6], fees: v[7], repaymentCurrency: v[8] || undefined, ratePaymentTranche: v[9] || undefined, source: "FILE" }, c);
      out.push({ obligationId: o.id, invoiceNo: v[0], difference: r.difference });
    }
    return { recorded: out.length, rows: out };
  });
}

/* ---------------- reading an agreement ---------------- */

export async function getInstrument(u: AuthUser, id: number) {
  mustView(u);
  const c = db();
  const i = (await c.query(`SELECT i.*, i.amount::float8 AS amount, i.amount_syp::float8 AS amount_syp, i.syp_rate::float8 AS syp_rate, i.signed_on::text AS signed_on, i.effective_on::text AS effective_on,
                                   i.closed_on::text AS closed_on, i.guaranteed_share::float8 AS guaranteed_share, i.call_probability::float8 AS call_probability, l.name AS lender_name, l.kind AS lender_kind
                              FROM debt_instruments i LEFT JOIN debt_lenders l ON l.code = i.lender_code WHERE i.id = $1`, [id])).rows[0];
  if (!i) throw notFound();
  const tranches = (await c.query(`SELECT t.*, t.commitment::float8 AS commitment, t.interest_rate::float8 AS interest_rate, t.onlend_margin::float8 AS onlend_margin, t.amount_allocated::float8 AS amount_allocated,
                                          t.first_repayment::text AS first_repayment, t.disb_from::text AS disb_from, t.disb_to::text AS disb_to, t.status_changed_on::text AS status_changed_on, t.amount_changed_on::text AS amount_changed_on
                                     FROM debt_tranches t WHERE t.instrument_id = $1 ORDER BY t.tranche_no`, [id])).rows;
  for (const t of tranches) {
    t.net_commitment = await netCommitment(c, t.id);
    t.changes = (await c.query("SELECT id, kind, change_date::text AS change_date, amount::float8 AS amount, status, reason, created_by FROM debt_tranche_changes WHERE tranche_id = $1 ORDER BY change_date, id", [t.id])).rows;
    t.fees = (await c.query("SELECT id, name, charge, calculation, rate::float8 AS rate, amount::float8 AS amount, side FROM debt_fees WHERE tranche_id = $1 ORDER BY id", [t.id])).rows;
    t.reliefs = (await c.query("SELECT id, kind, date_from::text AS date_from, date_to::text AS date_to, note FROM debt_reliefs WHERE tranche_id = $1 ORDER BY date_from", [t.id])).rows;
  }
  const disbursements = (await c.query(
    `SELECT d.*, d.amount::float8 AS amount, d.amount_outstanding::float8 AS amount_outstanding, d.amount_received::float8 AS amount_received, d.amount_syp::float8 AS amount_syp,
            d.rate_domestic::float8 AS rate_domestic, d.rate_tranche_disb::float8 AS rate_tranche_disb, d.rate_tranche_pool::float8 AS rate_tranche_pool, d.interest_rate::float8 AS interest_rate,
            d.value_date::text AS value_date, d.request_date::text AS request_date, t.tranche_no
       FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id WHERE t.instrument_id = $1 ORDER BY d.value_date, d.id`, [id])).rows;
  const obligations = await obligationsOf(c, id);
  const drawdowns = await currentDrawdowns(c, id);
  const revisions = (await c.query("SELECT kind, rev_no, reason, source, created_by, created_at FROM debt_revisions WHERE instrument_id = $1 ORDER BY kind, rev_no DESC", [id])).rows;
  const aidLines = (await c.query("SELECT b.id, b.name_en, b.name_ar, b.name_fr, b.currency FROM debt_instrument_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.instrument_id = $1", [id])).rows;
  const requests = (await c.query(
    `SELECT id, ref, purpose, status, currency, amount::float8 AS amount, amount_syp::float8 AS amount_syp, value_date::text AS value_date, prepared_by, decided_by, obligation_id FROM debt_payment_requests
      WHERE instrument_id = $1 ORDER BY id DESC`, [id])).rows;
  const calls = i.kind === "GUARANTEE" ? (await c.query("SELECT id, ref, status, currency, amount::float8 AS amount, requested_on::text AS requested_on, reason FROM debt_guarantee_calls WHERE instrument_id = $1 ORDER BY id DESC", [id])).rows : [];
  return { instrument: i, tranches, disbursements, obligations, drawdowns, revisions, aidLines, requests, calls };
}

/** Current obligations with what has been paid on each. */
export async function obligationsOf(c: Db, instrumentId: number | null, where = "", vals: any[] = []) {
  return (await c.query(
    `SELECT o.id, o.tranche_id, t.tranche_no, t.currency, o.side, o.due_date::text AS due_date, o.period_from::text AS period_from, o.period_to::text AS period_to,
            o.principal::float8 AS principal, o.interest::float8 AS interest, o.fees::float8 AS fees, o.waived::float8 AS waived, o.invoice_no, o.invoice_date::text AS invoice_date,
            o.billed_principal::float8 AS billed_principal, o.billed_interest::float8 AS billed_interest, o.billed_fees::float8 AS billed_fees, o.billing_source,
            o.repayment_currency, o.rate_payment_tranche::float8 AS rate_payment_tranche, o.rate_tranche_pool::float8 AS rate_tranche_pool, o.calc_note, o.manual,
            i.id AS instrument_id, i.borrower_no, i.kind, i.lender_code, i.beneficiary,
            COALESCE(p.principal, 0)::float8 AS paid_principal, COALESCE(p.interest, 0)::float8 AS paid_interest, COALESCE(p.fees, 0)::float8 AS paid_fees,
            COALESCE(p.settled, 0)::float8 AS settled, COALESCE(p.rescheduled, 0)::float8 AS rescheduled, COALESCE(p.written_off, 0)::float8 AS written_off,
            (SELECT r.ref FROM debt_payment_requests r WHERE r.obligation_id = o.id AND r.status IN ('PREPARED','AUTHORISED','SENDING','SEND_FAILED') ORDER BY r.id DESC LIMIT 1) AS open_request,
            (SELECT array_agg(f.name || ': ' || f.amount) FROM debt_obligation_fees f WHERE f.obligation_id = o.id) AS fee_lines
       FROM debt_obligations o JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
       LEFT JOIN (SELECT obligation_id, SUM(principal) AS principal, SUM(interest) AS interest, SUM(fees) AS fees,
                         SUM(principal + interest + fees) FILTER (WHERE type = 'PAID') AS settled, SUM(principal + interest + fees) FILTER (WHERE type = 'RESCHEDULED') AS rescheduled,
                         SUM(principal + interest + fees) FILTER (WHERE type = 'WRITTEN_OFF') AS written_off FROM debt_payments GROUP BY obligation_id) p ON p.obligation_id = o.id
      WHERE o.current ${instrumentId != null ? "AND i.id = $1" : ""} ${where} ORDER BY o.due_date, o.id`, instrumentId != null ? [instrumentId, ...vals] : vals)).rows
    .map((o: any) => {
      const due = r2((o.billed_principal ?? o.principal) + (o.billed_interest ?? o.interest) + (o.billed_fees ?? o.fees));
      const done = r2(o.paid_principal + o.paid_interest + o.paid_fees);
      const balance = r2(due - done);
      const status = balance <= 0 ? (o.rescheduled && !o.settled ? "RESCHEDULED" : o.written_off && !o.settled ? "WRITTEN_OFF" : "PAID") : o.due_date < today() ? "OVERDUE" : done > 0 ? "PARTLY_PAID" : o.invoice_no ? "BILLED" : "FORECAST";
      return { ...o, due, done, balance, status };
    });
}

/* ---------------- aid lines, memorandum items, asset reports ---------------- */

export async function setAidLines(u: AuthUser, id: number, x: { lines?: string[] }) {
  mustOfficer(u);
  if (!Array.isArray(x?.lines)) throw badRequest("debt.invalid_lines");
  return tx(async c => {
    const i = await instrument(c, id, true);
    if (!["GRANT", "BUDGET_LOAN"].includes(i.kind)) throw badRequest("debt.aid_lines_kind");
    for (const l of x.lines!) if (!(await c.query("SELECT 1 FROM budget_lines WHERE id = $1", [l])).rows[0]) throw badRequest("debt.unknown_budget_line", { line: l });
    await c.query("DELETE FROM debt_instrument_lines WHERE instrument_id = $1", [id]);
    for (const l of x.lines!) await c.query("INSERT INTO debt_instrument_lines (instrument_id, budget_line_id) VALUES ($1,$2)", [id, l]);
    await audit(c, { actor: u.username, action: "debt.aid_lines", entity: "debt_instrument", entityId: id, data: { lines: x.lines } });
    return { ok: true };
  });
}

export async function addMemoItem(u: AuthUser, x: any) {
  mustOfficer(u);
  if (!text(x?.donor, 2) || !["IN_KIND", "DIRECT_PAYMENT", "TECHNICAL_ASSISTANCE"].includes(x.kind) || !isDate(x.valueDate) || !text(x.description, 5) || !isCur(x.currency) || !pos(x.amount))
    throw badRequest("debt.invalid_memo_item");
  return tx(async c => {
    const rate = x.sypRate != null ? num(x.sypRate) : await sypRate(c, x.currency, x.valueDate);
    if (x.instrumentId && (await instrument(c, Number(x.instrumentId))).kind !== "GRANT") throw badRequest("debt.memo_grant_only");
    const r = (await c.query(
      `INSERT INTO debt_aid_memo (instrument_id, donor, kind, value_date, description, ministry_id, currency, amount, amount_syp, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [x.instrumentId ?? null, x.donor.trim(), x.kind, x.valueDate, x.description.trim(), x.ministryId ?? null, x.currency, num(x.amount), r2(num(x.amount) * rate), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "debt.aid_memo", entity: "debt_aid_memo", entityId: r.id, data: { donor: x.donor, kind: x.kind, amount: num(x.amount), currency: x.currency } });
    return { id: r.id };
  });
}
export async function listMemoItems(u: AuthUser) {
  mustView(u);
  return (await db().query(`SELECT m.*, m.amount::float8 AS amount, m.amount_syp::float8 AS amount_syp, m.value_date::text AS value_date, i.borrower_no FROM debt_aid_memo m
                              LEFT JOIN debt_instruments i ON i.id = m.instrument_id ORDER BY m.value_date DESC, m.id DESC`)).rows;
}

export async function reportAidAssets(u: AuthUser, x: any) {
  mustOfficer(u);
  if (!x?.instrumentId || !text(x.ministryId, 2) || !isDate(x.asOf) || !(num(x.valueSyp) >= 0)) throw badRequest("debt.invalid_asset_report");
  return tx(async c => {
    const i = await instrument(c, Number(x.instrumentId));
    if (!["GRANT", "BUDGET_LOAN"].includes(i.kind)) throw badRequest("debt.aid_lines_kind");
    const r = (await c.query("INSERT INTO debt_aid_asset_reports (instrument_id, ministry_id, as_of, value_syp, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [i.id, x.ministryId, x.asOf, num(x.valueSyp), x.note ?? null, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "debt.aid_asset_report", entity: "debt_instrument", entityId: i.id, data: { ministry: x.ministryId, asOf: x.asOf, value: num(x.valueSyp) } });
    return { id: r.id };
  });
}

/* ---------------- special accounts (sub-accounts of the TSA) ---------------- */

export async function openSpecialAccount(u: AuthUser, x: any) {
  mustOfficer(u);
  if (!/^SY-CBS-[A-Z0-9-]{4,20}$/.test(String(x?.id ?? ""))) throw badRequest("debt.invalid_account_id");
  if (!text(x.nameEn, 3) || !text(x.nameAr, 3) || !text(x.nameFr, 3) || !isCur(x.currency)) throw badRequest("debt.invalid_account");
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM bank_accounts WHERE id = $1", [x.id])).rows[0]) throw conflict("debt.account_exists");
    await c.query("INSERT INTO bank_accounts (id, kind, name_en, name_ar, name_fr, currency) VALUES ($1,'TSA_SUB',$2,$3,$4,$5)", [x.id, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.currency]);
    if (x.trancheId) await c.query("UPDATE debt_tranches SET special_account = $2 WHERE id = $1", [x.trancheId, x.id]);
    await audit(c, { actor: u.username, action: "debt.special_account_open", entity: "bank_account", entityId: x.id, data: { currency: x.currency, trancheId: x.trancheId } });
    return { id: x.id };
  });
}
/** Movements of the special accounts of loans and grants, from the ledger. */
export async function specialAccounts(u: AuthUser) {
  mustView(u);
  return (await db().query(
    `SELECT b.id, b.name_en, b.name_ar, b.name_fr, b.currency,
            COALESCE(SUM(l.debit), 0)::float8 AS inflows, COALESCE(SUM(l.credit), 0)::float8 AS outflows, COALESCE(SUM(l.debit - l.credit), 0)::float8 AS balance,
            (SELECT string_agg(DISTINCT i.borrower_no, ', ') FROM debt_tranches t JOIN debt_instruments i ON i.id = t.instrument_id WHERE t.special_account = b.id) AS instruments
       FROM bank_accounts b LEFT JOIN ledger_entries l ON l.account = 'BANK:' || b.id
      WHERE b.id IN (SELECT special_account FROM debt_tranches WHERE special_account IS NOT NULL) OR (b.kind = 'TSA_SUB' AND b.id LIKE 'SY-CBS-SA-%')
      GROUP BY b.id ORDER BY b.id`)).rows;
}

/* ---------------- import (spreadsheets and the external debt management system) ---------------- */

const IMPORT_COLS = ["borrower_no", "lender_no", "kind", "lender_code", "borrower_name", "beneficiary", "signed_on", "effective_on", "currency", "amount", "purpose", "tranche_no",
  "commitment", "interest_model", "interest_rate", "day_count", "repayment_method", "first_repayment", "instalments", "frequency_months", "principal_line", "interest_line", "fees_line", "receipt_class"];
/** One line per tranche; lines with the same borrower number form one agreement. Agreements arrive as drafts to validate. */
export function parseImport(text: string) {
  const rows = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const head = (rows.shift() ?? "").toLowerCase().split(",").map(s => s.trim());
  if (IMPORT_COLS.some((k, n) => head[n] !== k)) throw badRequest("debt.bad_file_columns", { expected: IMPORT_COLS.join(",") });
  const by = new Map<string, any>();
  for (const line of rows) {
    const v = Object.fromEntries(IMPORT_COLS.map((k, n) => [k, (line.split(",")[n] ?? "").trim()]));
    const a = by.get(v.borrower_no) ?? { borrowerNo: v.borrower_no, lenderNo: v.lender_no || null, kind: v.kind, lenderCode: v.lender_code || null, borrowerName: v.borrower_name,
      beneficiary: v.beneficiary || null, signedOn: v.signed_on, effectiveOn: v.effective_on || null, currency: v.currency, amount: num(v.amount), purpose: v.purpose,
      principalLine: v.principal_line || null, interestLine: v.interest_line || null, feesLine: v.fees_line || null, receiptClass: v.receipt_class || null, tranches: [] };
    a.tranches.push({ trancheNo: v.tranche_no, commitment: num(v.commitment), interestModel: v.interest_model || undefined, interestRate: num(v.interest_rate || 0),
      dayCount: v.day_count || undefined, repaymentMethod: v.repayment_method || undefined, firstRepayment: v.first_repayment || undefined, instalments: v.instalments ? Number(v.instalments) : undefined,
      frequencyMonths: v.frequency_months ? Number(v.frequency_months) : undefined });
    by.set(v.borrower_no, a);
  }
  return [...by.values()];
}
export async function importInstruments(u: AuthUser, x: { text?: string }) {
  mustOfficer(u);
  const list = parseImport(x?.text ?? "");
  if (!list.length) throw badRequest("debt.empty_file");
  return tx(async c => {
    const out: any[] = [];
    for (const a of list) {
      try { out.push(await createInstrument(u, a, { c, source: "IMPORT" })); }
      catch (e: any) { throw badRequest("debt.import_failed", { borrowerNo: a.borrowerNo, error: e?.code ?? e?.message }); }
    }
    return { imported: out.length, instruments: out };
  });
}

/**
 * The external debt management system (e.g. DMFAS at the Ministry or the Central Bank), online
 * (one agreement) or in a batch (several): new agreements arrive as drafts to validate;
 * an agreement already received is updated – its drawdown plan and the obligations it sends
 * become a new revision, and payments already recorded here are never changed.
 */
export async function inboundFromDms(clientId: string, body: any) {
  const items = Array.isArray(body?.instruments) ? body.instruments : body?.instrument ? [body.instrument] : [];
  if (!items.length) throw badRequest("debt.empty_batch");
  return tx(async c => {
    const out: any[] = [];
    const sys: AuthUser = { id: 0, username: `api:${clientId}`, role: "DEBT_OFFICER", orgId: "MOF" } as any;
    for (const a of items) {
      if (!text(a?.externalRef, 2)) throw badRequest("debt.external_ref_required");
      const prev = (await c.query("SELECT id, status FROM debt_instruments WHERE source = 'DMFAS' AND external_ref = $1", [a.externalRef])).rows[0];
      if (!prev) {
        const r = await createInstrument(sys, a, { c, source: "DMFAS", actor: `api:${clientId}` });
        out.push({ externalRef: a.externalRef, id: r.id, action: "CREATED" });
        continue;
      }
      if (prev.status === "CANCELLED" || prev.status === "CLOSED") { out.push({ externalRef: a.externalRef, id: prev.id, action: "IGNORED_CLOSED" }); continue; }
      let action = "UNCHANGED";
      if (Array.isArray(a.drawdowns) && a.drawdowns.length) {
        const ts = (await c.query("SELECT id, tranche_no FROM debt_tranches WHERE instrument_id = $1", [prev.id])).rows;
        const plan = ts.map((t: any) => ({ trancheId: t.id, rows: a.drawdowns.filter((d: any) => String(d.trancheNo) === t.tranche_no).map((d: any) => ({ date: d.date, amount: num(d.amount) })) })).filter((p: any) => p.rows.length);
        if (plan.length) { await saveDrawdownsIn(c, `api:${clientId}`, prev.id, plan, "Drawdown plan received from the debt management system", "DMFAS"); action = "UPDATED"; }
      }
      if (Array.isArray(a.obligations) && a.obligations.length && prev.status === "VALIDATED") {
        const rev = await nextRevision(c, prev.id, "SERVICE", "Schedule received from the debt management system", "DMFAS", `api:${clientId}`);
        for (const o of a.obligations) {
          const t = (await c.query("SELECT id FROM debt_tranches WHERE instrument_id = $1 AND tranche_no = $2", [prev.id, String(o.trancheNo)])).rows[0];
          if (!t || !isDate(o.dueDate)) throw badRequest("debt.invalid_obligation", { externalRef: a.externalRef });
          const kept = (await c.query(
            `SELECT 1 FROM debt_obligations x WHERE x.tranche_id = $1 AND x.side = 'BORROWING' AND x.current AND x.due_date = $2
               AND (x.invoice_no IS NOT NULL OR EXISTS (SELECT 1 FROM debt_payments p WHERE p.obligation_id = x.id) OR EXISTS (SELECT 1 FROM debt_payment_requests r WHERE r.obligation_id = x.id AND r.status NOT IN ('DECLINED','CANCELLED','REJECTED')))`, [t.id, o.dueDate])).rows[0];
          if (kept) continue;
          await c.query("UPDATE debt_obligations SET current = FALSE WHERE tranche_id = $1 AND side = 'BORROWING' AND current AND due_date = $2", [t.id, o.dueDate]);
          await c.query(`INSERT INTO debt_obligations (tranche_id, side, revision_id, due_date, principal, interest, fees, created_by, repayment_currency, rate_payment_tranche, calc_note)
                         VALUES ($1,'BORROWING',$2,$3,$4,$5,$6,$7,NULL,1,'from the debt management system')`, [t.id, rev.id, o.dueDate, num(o.principal ?? 0), num(o.interest ?? 0), num(o.fees ?? 0), `api:${clientId}`]);
        }
        action = "UPDATED";
      }
      await audit(c, { actor: `api:${clientId}`, action: "debt.dms_update", entity: "debt_instrument", entityId: prev.id, data: { externalRef: a.externalRef, action } });
      out.push({ externalRef: a.externalRef, id: prev.id, action });
    }
    return { received: out.length, results: out };
  });
}

/* ---------------- borrowing ceilings and macro figures ---------------- */

/** Annual borrowing ceilings of the budget law, set by the Budget Directorate. */
export async function listCeilings(u: AuthUser) {
  mustView(u);
  return (await db().query("SELECT year, category, amount_syp::float8 AS amount_syp, law_ref, set_by, set_at FROM debt_ceilings ORDER BY year DESC, category")).rows;
}
export async function setCeiling(u: AuthUser, x: any) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  const year = Number(x?.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("debt.invalid_year");
  if (!["EXTERNAL", "DOMESTIC", "GUARANTEES"].includes(x.category) || !(num(x.amountSyp) >= 0) || !text(x.lawRef, 3)) throw badRequest("debt.invalid_ceiling");
  return tx(async c => {
    await c.query(`INSERT INTO debt_ceilings (year, category, amount_syp, law_ref, set_by) VALUES ($1,$2,$3,$4,$5)
                   ON CONFLICT (year, category) DO UPDATE SET amount_syp = EXCLUDED.amount_syp, law_ref = EXCLUDED.law_ref, set_by = EXCLUDED.set_by, set_at = now()`, [year, x.category, num(x.amountSyp), x.lawRef.trim(), u.username]);
    await audit(c, { actor: u.username, action: "debt.ceiling_set", entity: "debt_ceiling", entityId: `${year}-${x.category}`, data: { amount: num(x.amountSyp), lawRef: x.lawRef } });
    return { ok: true };
  });
}
/** GDP, exports, revenue and reserves of a year (actual or projected), with their source. */
export async function listMacro(u: AuthUser) {
  mustView(u);
  return (await db().query("SELECT year, gdp::float8 AS gdp, exports::float8 AS exports, revenue::float8 AS revenue, reserves::float8 AS reserves, source, set_by, set_at FROM debt_macro ORDER BY year")).rows;
}
export async function setMacro(u: AuthUser, x: any) {
  if (![OFFICER, "BUDGET_DIRECTOR"].includes(u.role)) throw forbidden();
  const year = Number(x?.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("debt.invalid_year");
  if (!(num(x.gdp) > 0) || !(num(x.exports) >= 0) || !(num(x.revenue) >= 0) || !(num(x.reserves) >= 0) || !text(x.source, 5)) throw badRequest("debt.invalid_macro");
  return tx(async c => {
    await c.query(`INSERT INTO debt_macro (year, gdp, exports, revenue, reserves, source, set_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
                   ON CONFLICT (year) DO UPDATE SET gdp = EXCLUDED.gdp, exports = EXCLUDED.exports, revenue = EXCLUDED.revenue, reserves = EXCLUDED.reserves, source = EXCLUDED.source, set_by = EXCLUDED.set_by, set_at = now()`,
      [year, num(x.gdp), num(x.exports), num(x.revenue), num(x.reserves), x.source.trim(), u.username]);
    await audit(c, { actor: u.username, action: "debt.macro_set", entity: "debt_macro", entityId: year, data: { source: x.source } });
    return { ok: true };
  });
}
/** Current obligations, for the debt service screen. */
export async function listObligations(u: AuthUser, query: URLSearchParams) {
  mustView(u);
  const from = query.get("from") ?? "1900-01-01", to = query.get("to") ?? "2999-12-31";
  if (!isDate(from) || !isDate(to)) throw badRequest("debt.invalid_range");
  const side = query.get("side");
  // government=1: the government's own debt only (not the guaranteed beneficiaries' loans)
  const kinds = query.get("government") === "1" ? ["BUDGET_LOAN", "ON_LENDING", "SECURITY"] : ["BUDGET_LOAN", "ON_LENDING", "SECURITY", "GUARANTEE", "GOVERNMENT_LOAN"];
  const rows = await obligationsOf(db(), null, "AND o.due_date BETWEEN $1 AND $2 AND ($3::text IS NULL OR o.side = $3) AND i.kind = ANY($4::text[])", [from, to, side || null, kinds]);
  return query.get("open") === "1" ? rows.filter((o: any) => o.balance > 0) : rows;
}

/** Reference lists for the debt screens: ministries and the Ministry of Finance budget lines. */
export async function reference(u: AuthUser) {
  mustView(u);
  const c = db();
  return {
    ministries: (await c.query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE kind = 'MINISTRY' ORDER BY id")).rows,
    lines: (await c.query("SELECT id, economic, name_en, name_ar, name_fr, currency, year FROM budget_lines WHERE ministry_id = 'MOF' AND year = $1 ORDER BY id", [new Date().getUTCFullYear()])).rows,
    budgetLines: (await c.query("SELECT id, name_en, name_ar, name_fr, currency FROM budget_lines WHERE year = $1 ORDER BY id", [new Date().getUTCFullYear()])).rows,
  };
}
