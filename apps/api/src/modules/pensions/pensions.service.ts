/**
 * Civil service pensions (FP 8.26, FP 8.19.6).
 *
 * Cases: HR prepares (retirement, disability, survivor); a pension officer verifies; Treasury
 * HQ authorises and signs – three different people. The calculation follows the dated
 * PENSION rule and is kept with the case. Approval creates the pensioner (provisional or
 * final), and schedules the gratuity.
 * Monthly run: pension officer calculates, Treasury HQ approves; funds checked on the
 * pensions line; proof of life (biometric match or life certificate) within the rule's
 * interval; lump sums paid in their month; overpayments recovered by deduction.
 * Death: pension paid to the end of the month of death, anything later becomes an
 * overpayment to recover; a survivor case may follow.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";
import { signDecision } from "../esign/esign.service.js";
import { lineAvailability } from "../budget/budget.service.js";
import { ibanValid } from "../documents/documents.service.js";
import { round2 } from "../payroll/payroll.engine.js";

const OFFICER = "PENSION_OFFICER";
const VIEWERS = ["PENSION_OFFICER", "HR_OFFICER", "TREASURY_HQ", "AUDITOR", "ADMIN"];
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const isPeriod = (p: any) => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const periodOf = (d: string) => d.slice(0, 7);
const addMonths = (p: string, n: number) => { const d = new Date(`${p}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

export interface PensionRule {
  accrualRate: number; maxReplacement: number; minServiceYears: number; referenceMonths: number;
  gratuityMonthsPerYear: number; gratuityMaxMonths: number; disabilityMinRate: number; survivorShare: number;
  provisionalShare: number; proofOfLifeMonths: number | null; economic: string; minPension: number;
}
export async function pensionRule(c: Db, date?: string): Promise<PensionRule> {
  const r = await getRule("PENSION", [null], date, c);
  if (!r) throw conflict("pension.no_rule");
  return r as PensionRule;
}

/* ---------------- calculation ---------------- */

/** Monthly pension and gratuity from service, reference salary and the rule (kept with the case). */
export function computePension(kind: string, serviceYears: number, referenceSalary: number, rule: PensionRule, deceasedAmount?: number) {
  const steps: string[] = [];
  if (kind === "SURVIVOR") {
    const monthly = round2((deceasedAmount ?? 0) * rule.survivorShare);
    steps.push(`survivor share ${rule.survivorShare} × ${deceasedAmount} = ${monthly}`);
    return { rate: rule.survivorShare, monthly, lumpSum: 0, steps };
  }
  let rate = Math.min(rule.maxReplacement, serviceYears * rule.accrualRate);
  steps.push(`rate = min(${rule.maxReplacement}, ${serviceYears} years × ${rule.accrualRate}) = ${rate.toFixed(4)}`);
  if (kind === "DISABILITY" && rate < rule.disabilityMinRate) { rate = rule.disabilityMinRate; steps.push(`disability: at least ${rule.disabilityMinRate}`); }
  let monthly = round2(rate * referenceSalary);
  steps.push(`pension = ${rate.toFixed(4)} × reference salary ${referenceSalary} = ${monthly}`);
  if (monthly < rule.minPension) { monthly = rule.minPension; steps.push(`raised to the minimum pension ${rule.minPension}`); }
  const months = Math.min(rule.gratuityMaxMonths, serviceYears * rule.gratuityMonthsPerYear);
  const lumpSum = round2(months * referenceSalary);
  steps.push(`gratuity = min(${rule.gratuityMaxMonths}, ${serviceYears} × ${rule.gratuityMonthsPerYear}) = ${months.toFixed(2)} months × ${referenceSalary} = ${lumpSum}`);
  return { rate: round2(rate * 10000) / 10000, monthly, lumpSum, steps };
}

async function referenceSalary(c: Db, employeeNo: string, months: number) {
  const rows = (await c.query(
    `SELECT l.basic::float8 AS basic FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id AND r.status = 'APPROVED'
      WHERE l.employee_no = $1 AND l.included AND l.basic IS NOT NULL ORDER BY r.period DESC LIMIT $2`, [employeeNo, months])).rows;
  if (rows.length) return { amount: round2(rows.reduce((s, r) => s + r.basic, 0) / rows.length), basis: `average basic salary of the last ${rows.length} approved payroll month(s)` };
  const e = (await c.query("SELECT monthly_gross::float8 AS g FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  return { amount: round2(e.g), basis: "current basic salary (no approved payroll month in the system)" };
}

/* ---------------- cases ---------------- */

function payDetails(i: any) {
  if (!["BANK", "WALLET", "CASH"].includes(i.payMethod)) throw badRequest("payroll.invalid_pay_method");
  if (i.payMethod === "CASH" && !(typeof i.disbursementCentre === "string" && i.disbursementCentre.trim().length >= 3)) throw badRequest("payroll.centre_required");
  if (i.payMethod === "BANK" && !ibanValid(i.accountNo ?? "")) throw badRequest("document.invalid_iban");
  if (i.payMethod === "WALLET" && !/^[0-9]{8,15}$/.test(i.accountNo ?? "")) throw badRequest("payroll.invalid_wallet");
  return { method: i.payMethod, channel: i.payMethod === "CASH" ? null : i.payChannel, account: i.payMethod === "CASH" ? null : i.accountNo, centre: i.payMethod === "CASH" ? i.disbursementCentre.trim() : null };
}

/** HR prepares a case; the calculation is shown before anyone decides. */
export async function prepareCase(u: AuthUser, input: any) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  const i = input ?? {};
  if (!["RETIREMENT", "DISABILITY", "SURVIVOR"].includes(i.kind)) throw badRequest("pension.invalid_kind");
  if (!isDate(i.effectiveDate) || !i.effectiveDate.endsWith("-01")) throw badRequest("pension.effective_first_of_month");
  const pay = payDetails(i);
  return tx(async c => {
    if (pay.channel) {
      const ch = (await c.query("SELECT kind FROM payroll_channels WHERE code = $1 AND active", [pay.channel])).rows[0];
      if (!ch || ch.kind !== pay.method) throw badRequest("payroll.invalid_channel");
    }
    const rule = await pensionRule(c, i.effectiveDate);
    let employeeNo: string, name: string, nid: string, years = 0, ref = { amount: 0, basis: "" }, deceased: any = null, prior = 0;
    if (i.kind === "SURVIVOR") {
      deceased = (await c.query("SELECT p.*, (SELECT amount::float8 FROM pension_amounts a WHERE a.pensioner_id = p.id ORDER BY from_period DESC LIMIT 1) AS amount FROM pensioners p WHERE p.pension_no = $1", [i.deceasedPensionNo])).rows[0];
      if (!deceased || deceased.status !== "DECEASED") throw badRequest("pension.not_deceased");
      if (![i.beneficiaryName, i.relationship].every((s: any) => typeof s === "string" && s.trim().length >= 3) || !/^\d{11}$/.test(i.beneficiaryNationalId ?? "")) throw badRequest("pension.beneficiary_required");
      employeeNo = deceased.employee_no; name = i.beneficiaryName.trim(); nid = i.beneficiaryNationalId;
      const dc = (await c.query("SELECT service_years::float8 AS y, reference_salary::float8 AS r FROM pension_cases WHERE id = $1", [deceased.case_id])).rows[0];
      years = dc.y; ref = { amount: dc.r, basis: "deceased pensioner's case" };
      if (i.effectiveDate < `${addMonths(periodOf(new Date(deceased.death_date).toISOString()), 1)}-01`) throw badRequest("pension.survivor_starts_after_death");
    } else {
      const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = $1", [i.employeeNo])).rows[0];
      if (!e) throw badRequest("pension.unknown_employee");
      if (u.orgId !== "MOF" && u.orgId !== e.ministry_id) throw forbidden();
      employeeNo = e.employee_no; name = e.full_name_ar; nid = e.national_id;
      const start = i.serviceStart ?? (e.hire_date ? new Date(e.hire_date).toISOString().slice(0, 10) : null);
      if (!isDate(start)) throw badRequest("pension.service_start_required");
      prior = Number(i.priorServiceYears ?? 0);
      if (!(prior >= 0 && prior <= 40)) throw badRequest("pension.invalid_prior_service");
      years = round2((Date.parse(i.effectiveDate) - Date.parse(start)) / (365.25 * 86400_000) + prior);
      if (i.kind === "RETIREMENT" && years < rule.minServiceYears) throw badRequest("pension.too_little_service", { years, min: rule.minServiceYears });
      if (e.exit_date && i.effectiveDate < new Date(e.exit_date).toISOString().slice(0, 10)) throw badRequest("pension.before_exit");
      if ((await c.query("SELECT 1 FROM pensioners WHERE employee_no = $1 AND kind <> 'SURVIVOR' AND status IN ('ACTIVE','SUSPENDED')", [employeeNo])).rows.length) throw conflict("pension.already_pensioner");
      ref = await referenceSalary(c, employeeNo, rule.referenceMonths);
    }
    if ((await c.query("SELECT ref FROM pension_cases WHERE employee_no = $1 AND kind = $2 AND status IN ('PREPARED','VERIFIED')", [employeeNo, i.kind])).rows.length) throw conflict("pension.case_open");
    const calc = computePension(i.kind, years, ref.amount, rule, deceased?.amount);
    const n = (await c.query("SELECT nextval('pension_case_seq') AS n")).rows[0].n;
    const caseRef = `PC-${String(n).padStart(6, "0")}`;
    const calculation = { rule, serviceYears: years, priorServiceYears: prior, reference: ref, ...calc };
    const r = (await c.query(
      `INSERT INTO pension_cases (ref, kind, employee_no, deceased_pensioner_id, beneficiary_name, beneficiary_national_id, relationship, effective_date, provisional, service_years, prior_service_years,
                                  reference_salary, monthly_amount, lump_sum, calculation, pay_method, pay_channel, account_no, disbursement_centre, prepared_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
      [caseRef, i.kind, employeeNo, deceased?.id ?? null, name, nid, i.relationship ?? null, i.effectiveDate, !!i.provisional, years, prior, ref.amount, calc.monthly, calc.lumpSum,
       JSON.stringify(calculation), pay.method, pay.channel, pay.account, pay.centre, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "pension.case_prepare", entity: "pension_case", entityId: r.id, data: { ref: caseRef, kind: i.kind, employeeNo, monthly: calc.monthly, lumpSum: calc.lumpSum } });
    await notify(c, { role: OFFICER, key: "pension.to_verify", params: { ref: caseRef } });
    return { id: r.id, ref: caseRef, monthly: calc.monthly, lumpSum: calc.lumpSum, serviceYears: years, referenceSalary: ref.amount, steps: calc.steps };
  });
}

/** Pension officer verifies (or rejects); never the preparer. */
export async function verifyCase(u: AuthUser, id: number, input: { decision: "verify" | "reject"; reason?: string }) {
  if (u.role !== OFFICER) throw forbidden();
  return decide(u, id, input, "PREPARED", "VERIFIED", c => notify(c, { role: "TREASURY_HQ", key: "pension.to_approve", params: {} }));
}

/** Treasury HQ authorises: the employee's exit must be approved; creates the pensioner and signs. */
export async function approveCase(u: AuthUser, id: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  return decide(u, id, input, "VERIFIED", "APPROVED");
}

async function decide(u: AuthUser, id: number, input: any, from: string, to: string, after?: (c: Db) => Promise<any>) {
  const ok = input?.decision === "verify" || input?.decision === "approve", reject = input?.decision === "reject";
  if (!ok && !reject) throw badRequest("request.invalid_decision");
  if (reject && (!input.reason || input.reason.trim().length < 10)) throw badRequest("document.reason_required");
  return tx(async c => {
    const k = (await c.query("SELECT * FROM pension_cases WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!k) throw notFound();
    if (k.status !== from) throw conflict("pension.wrong_status", { status: k.status });
    if ([k.prepared_by, k.verified_by].includes(u.username)) throw forbidden("document.segregation_of_duties");
    if (reject) {
      await c.query("UPDATE pension_cases SET status = 'REJECTED', rejected_by = $2, rejection_reason = $3 WHERE id = $1", [id, u.username, input.reason.trim()]);
      await audit(c, { actor: u.username, action: "pension.case_reject", entity: "pension_case", entityId: id, data: { ref: k.ref, reason: input.reason.trim() } });
      return { status: "REJECTED" };
    }
    if (to === "VERIFIED") {
      await c.query("UPDATE pension_cases SET status = 'VERIFIED', verified_by = $2, verified_at = now() WHERE id = $1", [id, u.username]);
      await audit(c, { actor: u.username, action: "pension.case_verify", entity: "pension_case", entityId: id, data: { ref: k.ref } });
      await after?.(c);
      return { status: "VERIFIED" };
    }
    if (k.kind !== "SURVIVOR") {
      const e = (await c.query("SELECT active, exit_date FROM payroll_employees WHERE employee_no = $1", [k.employee_no])).rows[0];
      if (e.active) throw conflict("pension.exit_not_approved");
    }
    const rule = await pensionRule(c, new Date(k.effective_date).toISOString().slice(0, 10));
    const start = new Date(k.effective_date).toISOString().slice(0, 7);
    const n = (await c.query("SELECT nextval('pensioner_seq') AS n")).rows[0].n;
    const pensionNo = `PEN-${String(n).padStart(6, "0")}`;
    const p = (await c.query(
      `INSERT INTO pensioners (pension_no, case_id, kind, employee_no, name, national_id, start_period, provisional, pay_method, pay_channel, account_no, disbursement_centre)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [pensionNo, id, k.kind, k.employee_no, k.beneficiary_name, k.beneficiary_national_id, start, k.provisional, k.pay_method, k.pay_channel, k.account_no, k.disbursement_centre])).rows[0];
    const first = k.provisional ? round2(Number(k.monthly_amount) * rule.provisionalShare) : Number(k.monthly_amount);
    await c.query("INSERT INTO pension_amounts (pensioner_id, from_period, amount, reason, created_by) VALUES ($1,$2,$3,$4,$5)",
      [p.id, start, first, k.provisional ? `Provisional pension (${rule.provisionalShare * 100}% of the calculated amount)` : "Pension awarded", u.username]);
    if (!k.provisional && Number(k.lump_sum) > 0) await addLumpSum(c, p.id, "GRATUITY", Number(k.lump_sum), start, `Gratuity – case ${k.ref}`, u.username);
    const sig = await signDecision(c, u.id, { type: "pension_case", caseId: id, ref: k.ref, pensionNo, monthly: first, lumpSum: k.provisional ? 0 : Number(k.lump_sum), start });
    await c.query("UPDATE pension_cases SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1", [id, u.username]);
    await audit(c, { actor: u.username, action: "pension.case_approve", entity: "pension_case", entityId: id, data: { ref: k.ref, pensionNo, monthly: first, provisional: k.provisional, signature: sig.fingerprint } });
    return { status: "APPROVED", pensionNo, monthly: first };
  });
}

async function addLumpSum(c: Db, pensionerId: number, kind: string, amount: number, period: string, note: string, by: string) {
  const n = (await c.query("SELECT nextval('pension_lump_seq') AS n")).rows[0].n;
  await c.query("INSERT INTO pension_lump_sums (ref, pensioner_id, kind, amount, period, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [`PL-${String(n).padStart(6, "0")}`, pensionerId, kind, round2(amount), period, note, by]);
}

/**
 * Finalises a provisional pension: the full amount from the next month not yet paid, the
 * difference for every month already paid as arrears, and the gratuity.
 */
export async function finalise(u: AuthUser, pensionNo: string, input: { reason: string }) {
  if (u.role !== OFFICER) throw forbidden();
  if (!input?.reason || input.reason.trim().length < 10) throw badRequest("pension.reason_required");
  return tx(async c => {
    const p = (await c.query("SELECT * FROM pensioners WHERE pension_no = $1 FOR UPDATE", [pensionNo])).rows[0];
    if (!p) throw notFound();
    if (!p.provisional) throw conflict("pension.not_provisional");
    const k = (await c.query("SELECT * FROM pension_cases WHERE id = $1", [p.case_id])).rows[0];
    const final = Number(k.monthly_amount);
    const lastPaid = (await c.query("SELECT max(r.period) AS p FROM pension_runs r WHERE r.status = 'APPROVED'")).rows[0].p as string | null;
    const from = lastPaid && lastPaid >= p.start_period ? addMonths(lastPaid, 1) : p.start_period;
    const paid = (await c.query(
      `SELECT l.pension::float8 AS pension FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id AND r.status = 'APPROVED' WHERE l.pensioner_id = $1 AND l.included`, [p.id])).rows;
    const arrears = round2(paid.reduce((s, l) => s + (final - l.pension), 0));
    await c.query(`INSERT INTO pension_amounts (pensioner_id, from_period, amount, reason, created_by) VALUES ($1,$2,$3,$4,$5)
                   ON CONFLICT (pensioner_id, from_period) DO UPDATE SET amount = EXCLUDED.amount, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by`,
      [p.id, from, final, `Final pension: ${input.reason.trim()}`, u.username]);
    if (arrears > 0) await addLumpSum(c, p.id, "ARREARS", arrears, from, `Arrears for ${paid.length} month(s) paid provisionally`, u.username);
    if (Number(k.lump_sum) > 0) await addLumpSum(c, p.id, "GRATUITY", Number(k.lump_sum), from, `Gratuity – case ${k.ref}`, u.username);
    await c.query("UPDATE pensioners SET provisional = FALSE WHERE id = $1", [p.id]);
    await audit(c, { actor: u.username, action: "pension.finalise", entity: "pensioner", entityId: pensionNo, data: { final, from, arrears, months: paid.length, reason: input.reason.trim() } });
    return { ok: true, final, from, arrears };
  });
}

/** Records a death: paid to the end of the month of death; later payments become an overpayment. */
export async function recordDeath(u: AuthUser, pensionNo: string, input: { deathDate: string; certificate: string }) {
  if (u.role !== OFFICER) throw forbidden();
  if (!isDate(input?.deathDate) || Date.parse(input.deathDate) > Date.now()) throw badRequest("pension.invalid_death_date");
  if (typeof input.certificate !== "string" || input.certificate.trim().length < 4) throw badRequest("pension.certificate_required");
  return tx(async c => {
    const p = (await c.query("SELECT * FROM pensioners WHERE pension_no = $1 FOR UPDATE", [pensionNo])).rows[0];
    if (!p) throw notFound();
    if (!["ACTIVE", "SUSPENDED"].includes(p.status)) throw conflict("pension.not_active");
    const month = periodOf(input.deathDate);
    await c.query("UPDATE pensioners SET status = 'DECEASED', death_date = $2, end_period = $3, status_reason = $4 WHERE id = $1", [p.id, input.deathDate, month, `Death certificate ${input.certificate.trim()}`]);
    const after = (await c.query(
      `SELECT r.period, l.net::float8 AS net FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id AND r.status = 'APPROVED'
        WHERE l.pensioner_id = $1 AND l.included AND r.period > $2 ORDER BY r.period`, [p.id, month])).rows;
    let overpayment: string | null = null;
    const total = round2(after.reduce((s, r) => s + r.net, 0));
    if (total > 0) overpayment = await openOverpayment(c, p.id, "PAID_AFTER_DEATH", total, null,
      `Paid for ${after.map(r => r.period).join(", ")} after the death on ${input.deathDate}`, u.username);
    // lump sums not yet paid are cancelled with the pension
    await c.query("DELETE FROM pension_lump_sums WHERE pensioner_id = $1 AND run_id IS NULL AND period > $2", [p.id, month]);
    await audit(c, { actor: u.username, action: "pension.death", entity: "pensioner", entityId: pensionNo, data: { deathDate: input.deathDate, certificate: input.certificate.trim(), overpayment, months: after.length } });
    return { ok: true, overpayment, overpaid: total };
  });
}

async function openOverpayment(c: Db, pensionerId: number, reason: string, amount: number, monthly: number | null, note: string, by: string) {
  const n = (await c.query("SELECT nextval('pension_overpayment_seq') AS n")).rows[0].n;
  const ref = `PO-${String(n).padStart(6, "0")}`;
  await c.query("INSERT INTO pension_overpayments (ref, pensioner_id, reason, amount, monthly_recovery, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [ref, pensionerId, reason, amount, monthly, note, by]);
  const j = `POV-${ref}`;
  await c.query("INSERT INTO ledger_entries (journal, account, debit, source, source_ref, memo) VALUES ($1,'REC:PENSION_OVERPAYMENTS',$2,'pension_overpayment',$3,$4)", [j, amount, ref, note]);
  const rule = await pensionRule(c);
  await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,$2,$3,'pension_overpayment',$4,$5)", [j, `EXP:${rule.economic}`, amount, ref, note]);
  return ref;
}

/** An overpayment found otherwise (calculation error…), recovered by monthly deduction. */
export async function createOverpayment(u: AuthUser, pensionNo: string, input: any) {
  if (u.role !== OFFICER) throw forbidden();
  const i = input ?? {};
  if (!["CALCULATION_ERROR", "OTHER"].includes(i.reason)) throw badRequest("pension.invalid_reason");
  if (!(typeof i.amount === "number" && i.amount > 0) || !(typeof i.monthlyRecovery === "number" && i.monthlyRecovery > 0)) throw badRequest("pension.invalid_amount");
  if (typeof i.note !== "string" || i.note.trim().length < 10) throw badRequest("pension.reason_required");
  return tx(async c => {
    const p = (await c.query("SELECT id, status FROM pensioners WHERE pension_no = $1", [pensionNo])).rows[0];
    if (!p) throw notFound();
    const ref = await openOverpayment(c, p.id, i.reason, round2(i.amount), round2(i.monthlyRecovery), i.note.trim(), u.username);
    await audit(c, { actor: u.username, action: "pension.overpayment", entity: "pensioner", entityId: pensionNo, data: { ref, ...i } });
    return { ref };
  });
}

async function closeIfRecovered(c: Db, id: number) {
  await c.query(`UPDATE pension_overpayments o SET status = 'RECOVERED', closed_at = now(), closed_by = 'system'
                  WHERE o.id = $1 AND o.status = 'OPEN' AND (SELECT COALESCE(SUM(amount),0) FROM pension_recoveries WHERE overpayment_id = o.id) >= o.amount`, [id]);
}

/** Money paid back (by the estate, the bank…): credited to the overpayment. */
export async function recordRefund(u: AuthUser, ref: string, input: { amount: number; reference: string }) {
  if (![OFFICER, "TREASURY_HQ"].includes(u.role)) throw forbidden();
  if (!(typeof input?.amount === "number" && input.amount > 0) || typeof input.reference !== "string" || input.reference.trim().length < 4) throw badRequest("pension.invalid_amount");
  return tx(async c => {
    const o = (await c.query(`SELECT o.*, o.amount - COALESCE((SELECT SUM(amount) FROM pension_recoveries r WHERE r.overpayment_id = o.id),0) AS left
                                FROM pension_overpayments o WHERE o.ref = $1 FOR UPDATE`, [ref])).rows[0];
    if (!o) throw notFound();
    if (o.status !== "OPEN") throw conflict("pension.overpayment_closed");
    if (input.amount > Number(o.left)) throw badRequest("pension.more_than_owed", { left: Number(o.left) });
    await c.query("INSERT INTO pension_recoveries (overpayment_id, source, amount, reference, recorded_by) VALUES ($1,'REFUND',$2,$3,$4)", [o.id, input.amount, input.reference.trim(), u.username]);
    const tsa = (await getRule("TSA_DEBIT_ACCOUNT", [null], undefined, c))?.account ?? "SY-CBS-TSA-0001";
    const j = `POR-${ref}-${Date.now()}`;
    await c.query("INSERT INTO ledger_entries (journal, account, debit, source, source_ref, memo) VALUES ($1,$2,$3,'pension_refund',$4,$5)", [j, `BANK:${tsa}`, input.amount, ref, input.reference.trim()]);
    await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,'REC:PENSION_OVERPAYMENTS',$2,'pension_refund',$3,$4)", [j, input.amount, ref, input.reference.trim()]);
    await closeIfRecovered(c, o.id);
    await audit(c, { actor: u.username, action: "pension.refund", entity: "pension_overpayment", entityId: o.id, data: { ref, ...input } });
    return { ok: true };
  });
}

/** Treasury HQ writes off what cannot be recovered, with the reason. */
export async function writeOff(u: AuthUser, ref: string, input: { reason: string }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  if (!input?.reason || input.reason.trim().length < 15) throw badRequest("pension.reason_required");
  return tx(async c => {
    const o = (await c.query(`SELECT o.*, o.amount - COALESCE((SELECT SUM(amount) FROM pension_recoveries r WHERE r.overpayment_id = o.id),0) AS left
                                FROM pension_overpayments o WHERE o.ref = $1 FOR UPDATE`, [ref])).rows[0];
    if (!o) throw notFound();
    if (o.status !== "OPEN") throw conflict("pension.overpayment_closed");
    if (o.created_by === u.username) throw forbidden("document.segregation_of_duties");
    const rule = await pensionRule(c);
    const j = `POW-${ref}`;
    await c.query("INSERT INTO ledger_entries (journal, account, debit, source, source_ref, memo) VALUES ($1,$2,$3,'pension_write_off',$4,$5)", [j, `EXP:${rule.economic}`, o.left, ref, input.reason.trim()]);
    await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,'REC:PENSION_OVERPAYMENTS',$2,'pension_write_off',$3,$4)", [j, o.left, ref, input.reason.trim()]);
    await c.query("UPDATE pension_overpayments SET status = 'WRITTEN_OFF', closed_by = $2, closed_at = now() WHERE id = $1", [o.id, u.username]);
    await audit(c, { actor: u.username, action: "pension.write_off", entity: "pension_overpayment", entityId: o.id, data: { ref, amount: Number(o.left), reason: input.reason.trim() } });
    return { ok: true };
  });
}

export async function setStatus(u: AuthUser, pensionNo: string, input: { status: "ACTIVE" | "SUSPENDED"; reason: string }) {
  if (u.role !== OFFICER) throw forbidden();
  if (!["ACTIVE", "SUSPENDED"].includes(input?.status) || !input.reason || input.reason.trim().length < 10) throw badRequest("pension.reason_required");
  return tx(async c => {
    const p = (await c.query("SELECT * FROM pensioners WHERE pension_no = $1 FOR UPDATE", [pensionNo])).rows[0];
    if (!p) throw notFound();
    if (!["ACTIVE", "SUSPENDED"].includes(p.status)) throw conflict("pension.not_active");
    await c.query("UPDATE pensioners SET status = $2, status_reason = $3 WHERE id = $1", [p.id, input.status, input.reason.trim()]);
    await audit(c, { actor: u.username, action: input.status === "SUSPENDED" ? "pension.suspend" : "pension.reinstate", entity: "pensioner", entityId: pensionNo, data: { reason: input.reason.trim() } });
    return { ok: true };
  });
}

/** A paper life certificate (survivors, or a pensioner who cannot attend a biometric station). */
export async function lifeCertificate(u: AuthUser, pensionNo: string, input: { date: string; reference: string }) {
  if (u.role !== OFFICER) throw forbidden();
  if (!isDate(input?.date) || Date.parse(input.date) > Date.now() || typeof input.reference !== "string" || input.reference.trim().length < 4) throw badRequest("pension.invalid_certificate");
  return tx(async c => {
    const r = await c.query("UPDATE pensioners SET life_certified_on = GREATEST(COALESCE(life_certified_on, $2::date), $2::date) WHERE pension_no = $1 AND status IN ('ACTIVE','SUSPENDED') RETURNING id", [pensionNo, input.date]);
    if (!r.rows.length) throw notFound();
    await audit(c, { actor: u.username, action: "pension.life_certificate", entity: "pensioner", entityId: pensionNo, data: input });
    return { ok: true };
  });
}

/* ---------------- monthly run ---------------- */

export async function calculateRun(u: AuthUser, input: { period: string }) {
  if (u.role !== OFFICER) throw forbidden();
  if (!isPeriod(input?.period)) throw badRequest("payroll.invalid_period");
  const period = input.period, first = `${period}-01`;
  return tx(async c => {
    const cal = (await c.query("SELECT status FROM payroll_calendar WHERE period = $1", [period])).rows[0];
    if (cal?.status === "CLOSED") throw conflict("payroll.period_closed");
    const prev = (await c.query("SELECT * FROM pension_runs WHERE period = $1 FOR UPDATE", [period])).rows[0];
    if (prev?.status === "APPROVED") throw conflict("payroll.already_approved");
    if (prev) await c.query("DELETE FROM pension_runs WHERE id = $1", [prev.id]);
    const rule = await pensionRule(c, first);
    const line = (await c.query("SELECT id FROM budget_lines WHERE economic = $1 AND year = $2 ORDER BY id LIMIT 1", [rule.economic, Number(period.slice(0, 4))])).rows[0]?.id ?? null;
    const ps = (await c.query(
      `SELECT p.*, (SELECT amount::float8 FROM pension_amounts a WHERE a.pensioner_id = p.id AND a.from_period <= $1 ORDER BY from_period DESC LIMIT 1) AS amount,
              GREATEST(p.life_certified_on,
                (SELECT max(verified_at)::date FROM biometric_verifications v WHERE p.kind <> 'SURVIVOR' AND v.employee_no = p.employee_no AND v.result = 'MATCH'),
                (SELECT max(captured_at)::date FROM biometric_enrolments e WHERE p.kind <> 'SURVIVOR' AND e.employee_no = p.employee_no AND e.status = 'ENROLLED')) AS last_seen
         FROM pensioners p WHERE p.start_period <= $1 AND (p.end_period IS NULL OR p.end_period >= $1) ORDER BY p.pension_no`, [period])).rows;
    const lumps = new Map<number, number>();
    for (const l of (await c.query("SELECT pensioner_id, SUM(amount)::float8 AS a FROM pension_lump_sums WHERE run_id IS NULL AND period <= $1 GROUP BY 1", [period])).rows) lumps.set(l.pensioner_id, l.a);
    const overs = new Map<number, { id: number; left: number; monthly: number }[]>();
    for (const o of (await c.query(
      `SELECT o.id, o.pensioner_id, o.monthly_recovery::float8 AS monthly, (o.amount - COALESCE((SELECT SUM(amount) FROM pension_recoveries r WHERE r.overpayment_id = o.id),0))::float8 AS left
         FROM pension_overpayments o WHERE o.status = 'OPEN' AND o.monthly_recovery IS NOT NULL ORDER BY o.id`)).rows) {
      const l = overs.get(o.pensioner_id) ?? []; l.push(o); overs.set(o.pensioner_id, l);
    }
    const cutoff = rule.proofOfLifeMonths ? addMonths(period, -rule.proofOfLifeMonths) : null;
    const lines = ps.map(p => {
      const pension = round2(p.amount ?? 0), lump = round2(lumps.get(p.id) ?? 0);
      let room = pension + lump, recovery = 0;
      for (const o of overs.get(p.id) ?? []) { const take = Math.min(o.monthly, o.left, room); recovery += take; room -= take; }
      recovery = round2(recovery);
      const lastSeen = p.last_seen ? new Date(p.last_seen).toISOString().slice(0, 7) : null;
      const exclusion = p.status === "SUSPENDED" ? "SUSPENDED" : p.status === "ENDED" ? "ENDED"
        : cutoff && (!lastSeen || lastSeen < cutoff) ? "PROOF_OF_LIFE_DUE"
        : !line ? "NO_BUDGET_LINE"
        : p.pay_method !== "CASH" && (!p.pay_channel || !p.account_no) ? "NO_PAY_ACCOUNT" : null;
      return { id: p.id, pension, lump, recovery, net: round2(pension + lump - recovery), exclusion: exclusion as string | null };
    });
    let fundsCheck: any = null;
    if (line) {
      const required = round2(lines.filter(l => !l.exclusion).reduce((s, l) => s + l.pension + l.lump, 0));
      const available = (await lineAvailability(c, line)).available;
      fundsCheck = { line, required, available, ok: required <= available };
      if (!fundsCheck.ok) for (const l of lines) if (!l.exclusion) l.exclusion = "INSUFFICIENT_FUNDS";
    }
    const inc = lines.filter(l => !l.exclusion);
    const sum = (f: (l: typeof lines[number]) => number) => round2(inc.reduce((s, l) => s + f(l), 0));
    const totals = { totalPension: sum(l => l.pension), totalLumpSums: sum(l => l.lump), totalRecovered: sum(l => l.recovery), totalNet: sum(l => l.net) };
    const run = (await c.query(
      `INSERT INTO pension_runs (period, status, pensioners, excluded, total_pension, total_lump_sums, total_recovered, total_net, budget_line_id, funds_check, created_by)
       VALUES ($1,'CALCULATED',$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [period, inc.length, lines.length - inc.length, totals.totalPension, totals.totalLumpSums, totals.totalRecovered, totals.totalNet, line, fundsCheck ? JSON.stringify(fundsCheck) : null, u.username])).rows[0];
    if (lines.length) await c.query(
      `INSERT INTO pension_run_lines (run_id, pensioner_id, pension, lump_sums, recovery, net, included, exclusion)
       SELECT $1, * FROM unnest($2::int[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::boolean[], $8::text[])`,
      [run.id, lines.map(l => l.id), lines.map(l => l.pension), lines.map(l => l.lump), lines.map(l => l.recovery), lines.map(l => l.net), lines.map(l => !l.exclusion), lines.map(l => l.exclusion)]);
    await audit(c, { actor: u.username, action: "pension.run_calculate", entity: "pension_run", entityId: run.id, data: { period, pensioners: inc.length, excluded: lines.length - inc.length, ...totals } });
    return { id: run.id, pensioners: inc.length, excluded: lines.length - inc.length, ...totals, fundsCheck };
  });
}

export async function approveRun(u: AuthUser, id: number) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  return tx(async c => {
    const r = (await c.query("SELECT * FROM pension_runs WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (r.status !== "CALCULATED") throw conflict("payroll.already_approved");
    if (r.created_by === u.username) throw forbidden("document.segregation_of_duties");
    const rule = await pensionRule(c, `${r.period}-01`);
    const gross = round2(Number(r.total_pension) + Number(r.total_lump_sums));
    if (r.budget_line_id && gross > 0) {
      await c.query("SELECT id FROM budget_lines WHERE id = $1 FOR UPDATE", [r.budget_line_id]);
      const a = await lineAvailability(c, r.budget_line_id);
      if (gross > a.available) throw conflict("payroll.funds_changed", { line: r.budget_line_id, required: gross, available: a.available });
    }
    const journal = `PEN-${r.period}`, memo = `Pensions ${r.period}`;
    await c.query("UPDATE pension_runs SET status = 'APPROVED', approved_by = $2, approved_at = now(), journal = $3 WHERE id = $1", [id, u.username, journal]);
    if (gross > 0) {
      await c.query("INSERT INTO ledger_entries (journal, account, budget_line_id, debit, source, source_ref, memo) VALUES ($1,$2,$3,$4,'pension_run',$5,$6)", [journal, `EXP:${rule.economic}`, r.budget_line_id, gross, String(id), memo]);
      await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,'PAY:NET_PENSIONS',$2,'pension_run',$3,$4)", [journal, r.total_net, String(id), memo]);
      if (Number(r.total_recovered) > 0) await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,'REC:PENSION_OVERPAYMENTS',$2,'pension_run',$3,$4)", [journal, r.total_recovered, String(id), "Overpayments recovered by deduction"]);
    }
    // lump sums paid, recoveries booked against the overpayments
    await c.query(`UPDATE pension_lump_sums s SET run_id = $1 FROM pension_run_lines l WHERE l.run_id = $1 AND l.included AND l.pensioner_id = s.pensioner_id AND s.run_id IS NULL AND s.period <= $2`, [id, r.period]);
    for (const l of (await c.query("SELECT pensioner_id, recovery::float8 AS recovery FROM pension_run_lines WHERE run_id = $1 AND included AND recovery > 0", [id])).rows) {
      let left = l.recovery;
      for (const o of (await c.query(
        `SELECT o.id, o.monthly_recovery::float8 AS monthly, (o.amount - COALESCE((SELECT SUM(amount) FROM pension_recoveries r WHERE r.overpayment_id = o.id),0))::float8 AS rest
           FROM pension_overpayments o WHERE o.pensioner_id = $1 AND o.status = 'OPEN' AND o.monthly_recovery IS NOT NULL ORDER BY o.id`, [l.pensioner_id])).rows) {
        const take = round2(Math.min(o.monthly, o.rest, left));
        if (take <= 0) continue;
        await c.query("INSERT INTO pension_recoveries (overpayment_id, source, amount, run_id, recorded_by) VALUES ($1,'DEDUCTION',$2,$3,$4)", [o.id, take, id, u.username]);
        await closeIfRecovered(c, o.id);
        left = round2(left - take);
      }
    }
    // transfers: per bank or wallet, and cash for the paymasters
    const out: any[] = [];
    for (const n of (await c.query(
      `SELECT CASE WHEN p.pay_method = 'CASH' THEN 'CASH' ELSE p.pay_channel END AS channel, p.pay_method, SUM(l.net)::float8 AS amount, COUNT(*)::int AS n
         FROM pension_run_lines l JOIN pensioners p ON p.id = l.pensioner_id WHERE l.run_id = $1 AND l.included AND l.net > 0 GROUP BY 1, 2 ORDER BY 2, 1`, [id])).rows) {
      const ch = n.pay_method === "CASH" ? null : (await c.query("SELECT * FROM payroll_channels WHERE code = $1", [n.channel])).rows[0];
      const ref = `PNT-${r.period.replace("-", "")}-${String((await c.query("SELECT nextval('pension_transfer_seq') AS n")).rows[0].n).padStart(6, "0")}`;
      out.push((await c.query(
        `INSERT INTO pension_transfers (ref, run_id, kind, channel, beneficiary_name, beneficiary_iban, amount, employees) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, ref, kind, channel, amount::float8 AS amount, employees`,
        [ref, id, n.pay_method === "CASH" ? "CASH" : "NET_PAY", n.channel, ch ? ch.name_en : "Paymasters – disbursement centres", ch?.settlement_iban ?? null, round2(n.amount), n.n])).rows[0]);
    }
    const sig = await signDecision(c, u.id, { type: "pension_run", runId: id, period: r.period, total: Number(r.total_net), journal });
    await audit(c, { actor: u.username, action: "pension.run_approve", entity: "pension_run", entityId: id, data: { period: r.period, total: Number(r.total_net), journal, transfers: out.length, signature: sig.fingerprint } });
    return { ok: true, journal, transfers: out };
  });
}

/* ---------------- reading ---------------- */

export async function listCases(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT k.id, k.ref, k.kind, k.employee_no, k.beneficiary_name, k.effective_date::text AS effective_date, k.provisional, k.service_years::float8 AS service_years,
            k.reference_salary::float8 AS reference_salary, k.monthly_amount::float8 AS monthly_amount, k.lump_sum::float8 AS lump_sum, k.calculation, k.status,
            k.prepared_by, k.verified_by, k.approved_by, k.rejected_by, k.rejection_reason, e.active AS still_employed, e.exit_date::text AS exit_date, e.exit_kind
       FROM pension_cases k JOIN payroll_employees e ON e.employee_no = k.employee_no ORDER BY (k.status IN ('PREPARED','VERIFIED')) DESC, k.id DESC LIMIT 300`)).rows;
}

export async function listPensioners(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT p.id, p.pension_no, p.kind, p.employee_no, p.name, p.national_id, p.start_period, p.end_period, p.provisional, p.status, p.status_reason, p.death_date::text AS death_date,
            p.pay_method, p.pay_channel, p.account_no, p.disbursement_centre, p.life_certified_on::text AS life_certified_on,
            (SELECT amount::float8 FROM pension_amounts a WHERE a.pensioner_id = p.id ORDER BY from_period DESC LIMIT 1) AS amount,
            GREATEST(p.life_certified_on,
              (SELECT max(verified_at)::date FROM biometric_verifications v WHERE p.kind <> 'SURVIVOR' AND v.employee_no = p.employee_no AND v.result = 'MATCH'),
              (SELECT max(captured_at)::date FROM biometric_enrolments e WHERE p.kind <> 'SURVIVOR' AND e.employee_no = p.employee_no AND e.status = 'ENROLLED'))::text AS last_seen,
            (SELECT COALESCE(SUM(o.amount - COALESCE((SELECT SUM(r.amount) FROM pension_recoveries r WHERE r.overpayment_id = o.id),0)),0)::float8
               FROM pension_overpayments o WHERE o.pensioner_id = p.id AND o.status = 'OPEN') AS owed
       FROM pensioners p ORDER BY p.pension_no LIMIT 2000`)).rows;
}

export async function pensionerDetail(u: AuthUser, pensionNo: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const p = (await listPensioners(u)).find(x => x.pension_no === pensionNo);
  if (!p) throw notFound();
  const q = (sql: string) => db().query(sql, [p.id]).then(r => r.rows);
  return {
    ...p,
    amounts: await q("SELECT from_period, amount::float8 AS amount, reason, created_by FROM pension_amounts WHERE pensioner_id = $1 ORDER BY from_period"),
    lumpSums: await q("SELECT s.ref, s.kind, s.amount::float8 AS amount, s.period, s.note, r.period AS paid_in FROM pension_lump_sums s LEFT JOIN pension_runs r ON r.id = s.run_id WHERE s.pensioner_id = $1 ORDER BY s.id"),
    overpayments: await q(`SELECT o.ref, o.reason, o.amount::float8 AS amount, o.monthly_recovery::float8 AS monthly_recovery, o.note, o.status,
                                  COALESCE((SELECT SUM(amount) FROM pension_recoveries r WHERE r.overpayment_id = o.id),0)::float8 AS recovered FROM pension_overpayments o WHERE o.pensioner_id = $1 ORDER BY o.id`),
    payments: await q(`SELECT r.period, l.pension::float8 AS pension, l.lump_sums::float8 AS lump_sums, l.recovery::float8 AS recovery, l.net::float8 AS net, l.included, l.exclusion
                         FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id AND r.status = 'APPROVED' WHERE l.pensioner_id = $1 ORDER BY r.period DESC LIMIT 60`),
  };
}

export async function listRuns(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT id, period, status, pensioners, excluded, total_pension::float8 AS total_pension, total_lump_sums::float8 AS total_lump_sums, total_recovered::float8 AS total_recovered,
            total_net::float8 AS total_net, budget_line_id, funds_check, journal, created_by, approved_by FROM pension_runs ORDER BY period DESC LIMIT 60`)).rows;
}

export async function getRun(u: AuthUser, id: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const run = (await listRuns(u)).find(r => r.id === id);
  if (!run) throw notFound();
  const lines = (await db().query(
    `SELECT p.pension_no, p.name, p.kind, p.pay_method, l.pension::float8 AS pension, l.lump_sums::float8 AS lump_sums, l.recovery::float8 AS recovery, l.net::float8 AS net, l.included, l.exclusion
       FROM pension_run_lines l JOIN pensioners p ON p.id = l.pensioner_id WHERE l.run_id = $1 ORDER BY l.included, p.pension_no LIMIT 1000`, [id])).rows;
  const transfers = (await db().query(
    `SELECT t.id, t.ref, t.kind, t.channel, t.beneficiary_name, t.beneficiary_iban, t.amount::float8 AS amount, t.employees, t.status, t.cbs_reason FROM pension_transfers t WHERE t.run_id = $1 ORDER BY t.id`, [id])).rows;
  return { ...run, lines, transfers };
}

/**
 * Pension liability forecast for budget planning: today's pensions carried forward, plus the
 * staff reaching retirement age (from their birth date) at their estimated pension, year by year.
 * An estimate – the method is returned with the figures.
 */
export async function forecast(u: AuthUser, years = 5) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const n = Math.min(Math.max(1, years || 5), 10);
  const rule = await pensionRule(db());
  const retirementAge = 60;
  const current = Number((await db().query(
    `SELECT COALESCE(SUM((SELECT amount FROM pension_amounts a WHERE a.pensioner_id = p.id ORDER BY from_period DESC LIMIT 1)),0)::float8 AS m FROM pensioners p WHERE p.status = 'ACTIVE'`)).rows[0].m);
  const staff = (await db().query(
    `SELECT employee_no, birth_date, hire_date, monthly_gross::float8 AS basic FROM payroll_employees WHERE active AND birth_date IS NOT NULL`)).rows;
  const y0 = new Date().getUTCFullYear();
  const out: any[] = [];
  let added = 0, lumps = 0;
  for (let k = 1; k <= n; k++) {
    const y = y0 + k;
    added = 0; lumps = 0;
    let newRetirees = 0;
    for (const e of staff) {
      const retire = new Date(e.birth_date).getUTCFullYear() + retirementAge;
      if (retire > y) continue;
      const service = e.hire_date ? retire - new Date(e.hire_date).getUTCFullYear() : 0;
      const p = computePension("RETIREMENT", service, e.basic, rule);
      added += p.monthly * 12 * (retire === y ? 0.5 : 1); // mid-year average in the year of retirement
      if (retire === y) { lumps += p.lumpSum; newRetirees++; }
    }
    out.push({ year: y, existing: round2(current * 12), newPensions: round2(added), gratuities: round2(lumps), total: round2(current * 12 + added + lumps), newRetirees });
  }
  return { method: `Current monthly pensions × 12, plus staff reaching age ${retirementAge} (birth dates held) at the pension the PENSION rule gives them, half a year in the year they retire, and their gratuities. No mortality, indexation or salary growth assumed. Staff without a birth date: ${(await db().query("SELECT COUNT(*)::int AS n FROM payroll_employees WHERE active AND birth_date IS NULL")).rows[0].n}.`, years: out };
}

/** Monthly, quarterly or annual pension report (FP 8.26.7): totals by kind and channel, cases, overpayments. */
export async function report(u: AuthUser, from: string, to: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  if (!isPeriod(from) || !isPeriod(to) || to < from || monthsBetween(from, to) > 24) throw badRequest("pension.invalid_range");
  const q = (sql: string) => db().query(sql, [from, to]).then(r => r.rows);
  return {
    from, to,
    byMonth: await q(`SELECT r.period, r.pensioners, r.total_pension::float8 AS pension, r.total_lump_sums::float8 AS lump_sums, r.total_recovered::float8 AS recovered, r.total_net::float8 AS net
                        FROM pension_runs r WHERE r.status = 'APPROVED' AND r.period BETWEEN $1 AND $2 ORDER BY r.period`),
    byKind: await q(`SELECT p.kind, COUNT(DISTINCT p.id)::int AS pensioners, SUM(l.pension + l.lump_sums)::float8 AS paid FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id AND r.status = 'APPROVED'
                       JOIN pensioners p ON p.id = l.pensioner_id WHERE l.included AND r.period BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`),
    byChannel: await q(`SELECT COALESCE(t.channel, 'CASH') AS channel, SUM(t.amount)::float8 AS amount, SUM(CASE WHEN t.status IN ('SETTLED','PAID_IN_CASH') THEN t.amount ELSE 0 END)::float8 AS settled
                          FROM pension_transfers t JOIN pension_runs r ON r.id = t.run_id WHERE r.period BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`),
    cases: await q(`SELECT status, COUNT(*)::int AS n FROM pension_cases WHERE to_char(prepared_at, 'YYYY-MM') BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`),
    overpayments: await q(`SELECT reason, status, COUNT(*)::int AS n, SUM(amount)::float8 AS amount FROM pension_overpayments WHERE to_char(created_at, 'YYYY-MM') BETWEEN $1 AND $2 GROUP BY 1, 2 ORDER BY 1, 2`),
  };
}
