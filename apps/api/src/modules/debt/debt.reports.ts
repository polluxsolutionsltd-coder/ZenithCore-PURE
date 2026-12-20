/**
 * Debt and aid reports and analysis (FP 6.6.1, 6.2.1, 6.3.1, 6.5.2; FP 5.3.1).
 *
 * Stock: principal disbursed less principal paid or written off (rescheduled amounts stay
 * owed), in the tranche currency, valued in SYP at the current FX_RATE rule. Future debt
 * service: the current obligations still to pay (calculated from the terms and the drawdown
 * plan, or the lender's bill). Ratios use the macro figures recorded for the year (GDP,
 * exports, revenue, reserves); where a year has none the ratio is not shown. Thresholds and
 * strategy targets come from the dated DEBT rule (sample values until set by the Ministry).
 * Every report is available on screen and as CSV.
 */
import { db, Db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { schedule, presentValue, grantElement, averageTimeToMaturity, addMonths, Terms } from "./debt.engine.js";
import { r2, today, isDate, num, mustView, debtRule, sypRate, DIRECT_DEBT, dstr, VIEWERS } from "./debt.common.js";
import { obligationsOf, currentDrawdowns, calculate } from "./debt.register.js";

const q = async (sql: string, vals: any[] = []) => (await db().query(sql, vals)).rows;
const yearOf = (y: any) => { const n = Number(y ?? new Date().getUTCFullYear()); if (!Number.isInteger(n) || n < 2000 || n > 2100) throw badRequest("debt.invalid_year"); return n; };
const pct = (a: number, b: number | null | undefined) => b ? Math.round(a / b * 10000) / 100 : null;

/** Rates for every currency in the register (SYP per unit, today's rule). */
async function rates(c: Db, date = today()) {
  const curs = (await c.query("SELECT DISTINCT currency FROM debt_tranches UNION SELECT DISTINCT currency FROM debt_instruments UNION SELECT DISTINCT currency FROM debt_aid_memo")).rows.map((r: any) => r.currency);
  const out: Record<string, number> = { SYP: 1 };
  for (const cur of curs) { try { out[cur] = await sypRate(c, cur, date); } catch { out[cur] = NaN; } }
  return out;
}

/** Every tranche of a validated agreement with its outstanding principal (government side or loans given). */
export async function positions(c: Db = db(), asOf = today()) {
  const rows = (await c.query(
    `SELECT t.id AS tranche_id, t.tranche_no, t.currency, t.interest_model, t.interest_rate::float8 AS interest_rate, t.frequency_months, t.first_repayment::text AS first_repayment,
            i.id AS instrument_id, i.borrower_no, i.kind, i.residency, i.term, i.lender_code, l.name AS lender_name, l.kind AS lender_kind, i.beneficiary, i.guaranteed_share::float8 AS guaranteed_share,
            i.call_probability::float8 AS call_probability, i.signed_on::text AS signed_on, i.status,
            COALESCE((SELECT SUM(d.amount_outstanding) FROM debt_disbursements d WHERE d.tranche_id = t.id AND d.status <> 'REVERSED' AND d.value_date <= $1
                        AND d.side = CASE WHEN i.kind = 'GOVERNMENT_LOAN' THEN 'LENDING' ELSE 'BORROWING' END), 0)::float8 AS disbursed,
            COALESCE((SELECT SUM(p.principal) FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id WHERE o.tranche_id = t.id AND p.type <> 'RESCHEDULED' AND p.value_date <= $1
                        AND o.side = CASE WHEN i.kind = 'GOVERNMENT_LOAN' THEN 'LENDING' ELSE 'BORROWING' END), 0)::float8 AS repaid,
            t.commitment + COALESCE((SELECT SUM(CASE WHEN x.kind = 'ADDITION' THEN x.amount ELSE -x.amount END) FROM debt_tranche_changes x WHERE x.tranche_id = t.id AND x.kind IN ('ADDITION','CANCELLATION')), 0) AS commitment
       FROM debt_tranches t JOIN debt_instruments i ON i.id = t.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code
      WHERE i.status IN ('VALIDATED','CLOSED') AND i.signed_on <= $1`, [asOf])).rows;
  const fx = await rates(c);
  return rows.map((r: any) => {
    const outstanding = r2(r.disbursed - r.repaid), commitment = Number(r.commitment);
    const rate = fx[r.currency];
    return { ...r, commitment, outstanding, undisbursed: r.kind === "GUARANTEE" ? 0 : r2(Math.max(0, commitment - r.disbursed)), rate,
      outstanding_syp: r2(outstanding * rate), undisbursed_syp: r2(Math.max(0, commitment - r.disbursed) * rate),
      exposure_syp: r.kind === "GUARANTEE" ? r2(outstanding * (r.guaranteed_share ?? 1) * rate) : 0 };
  });
}

/** Future service of the government's own debt (or of another side), from the current obligations. */
async function futureService(c: Db, from: string, to: string, kinds = DIRECT_DEBT, side = "BORROWING") {
  const fx = await rates(c);
  return (await obligationsOf(c, null, "AND o.due_date >= $1 AND o.due_date <= $2 AND o.side = $3 AND i.kind = ANY($4::text[]) AND i.status = 'VALIDATED'", [from, to, side, kinds]))
    .filter((o: any) => o.balance > 0)
    .map((o: any) => {
      const p = r2(Math.max(0, (o.billed_principal ?? o.principal) - o.paid_principal)), i = r2(Math.max(0, (o.billed_interest ?? o.interest) - o.paid_interest)), f = r2(Math.max(0, (o.billed_fees ?? o.fees) - o.paid_fees));
      const rate = fx[o.currency];
      return { ...o, p, i, f, p_syp: r2(p * rate), i_syp: r2(i * rate), f_syp: r2(f * rate), total_syp: r2((p + i + f) * rate) };
    });
}
async function residencyOf(c: Db) {
  return new Map((await c.query("SELECT id, residency, lender_code FROM debt_instruments")).rows.map((r: any) => [r.id, r]));
}
async function macro(c: Db, year: number) {
  const m = (await c.query("SELECT gdp::float8 AS gdp, exports::float8 AS exports, revenue::float8 AS revenue, reserves::float8 AS reserves, source FROM debt_macro WHERE year = $1", [year])).rows[0];
  return m ?? null;
}

/** Future service of the debt already disbursed (no planned drawdowns): the basis of present value and maturity indicators. */
async function disbursedService(c: Db, asOf: string) {
  const fx = await rates(c);
  const out: { date: string; p: number; i: number; tranche_id: number }[] = [];
  for (const t of (await c.query(
    `SELECT t.*, i.kind, i.effective_on, i.signed_on, i.guaranteed_share FROM debt_tranches t JOIN debt_instruments i ON i.id = t.instrument_id
      WHERE i.status = 'VALIDATED' AND i.kind = ANY($1::text[]) AND t.status <> 'CANCELLED'`, [DIRECT_DEBT])).rows) {
    for (const d of await calculate(c, t, t, "BORROWING", false)) {
      if (d.dueDate <= asOf) continue;
      out.push({ date: d.dueDate, p: r2(d.principal * fx[t.currency]), i: r2((d.interest + d.fees) * fx[t.currency]), tranche_id: t.id });
    }
  }
  return out;
}

/** The debt indicators for a year (end of year, or today for the current year). */
export async function indicators(c: Db, year: number) {
  const asOf = year === new Date().getUTCFullYear() ? today() : `${year}-12-31`;
  const pos = (await positions(c, asOf)).filter(p => DIRECT_DEBT.includes(p.kind));
  const total = r2(pos.reduce((s, p) => s + p.outstanding_syp, 0));
  const ext = r2(pos.filter(p => p.residency === "EXTERNAL").reduce((s, p) => s + p.outstanding_syp, 0));
  const fx = r2(pos.filter(p => p.currency !== "SYP").reduce((s, p) => s + p.outstanding_syp, 0));
  const variable = r2(pos.filter(p => p.interest_model === "VARIABLE").reduce((s, p) => s + p.outstanding_syp, 0));
  const shortTerm = r2(pos.filter(p => p.term === "SHORT").reduce((s, p) => s + p.outstanding_syp, 0));
  const inYear = await futureService(c, `${year}-01-01`, `${year}-12-31`);
  const paidInYear = (await c.query(
    `SELECT COALESCE(SUM(p.amount_syp), 0)::float8 AS paid, COALESCE(SUM(p.amount_syp * CASE WHEN p.principal + p.interest + p.fees > 0 THEN (p.interest + p.fees) / (p.principal + p.interest + p.fees) ELSE 0 END), 0)::float8 AS interest
       FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
      WHERE p.type = 'PAID' AND o.side = 'BORROWING' AND i.kind = ANY($2::text[]) AND p.value_date BETWEEN $1::date AND ($1::date + interval '1 year' - interval '1 day')`, [`${year}-01-01`, DIRECT_DEBT])).rows[0];
  const service = r2(paidInYear.paid + inYear.filter(o => o.due_date >= asOf).reduce((s, o) => s + o.total_syp, 0));
  const interest = r2(paidInYear.interest + inYear.filter(o => o.due_date >= asOf).reduce((s, o) => s + o.i_syp + o.f_syp, 0));
  const rule = await debtRule(c);
  // present value and maturities: the debt already disbursed only
  const dis = await disbursedService(c, asOf);
  const pv = presentValue(dis.map(o => ({ date: o.date, amount: o.p + o.i })), rule.discountRate, asOf);
  const atm = averageTimeToMaturity(dis.map(o => ({ date: o.date, amount: o.p })), asOf);
  const maturing1y = r2(dis.filter(o => o.date <= addMonths(asOf, 12)).reduce((s, o) => s + o.p, 0));
  // average time to refixing: variable-rate principal refixes at its next interest date
  const varIds = new Set(pos.filter(p => p.interest_model === "VARIABLE").map(p => p.tranche_id));
  const atr = averageTimeToMaturity(dis.map(o => ({ date: varIds.has(o.tranche_id) ? addMonths(asOf, 6) : o.date, amount: o.p })), asOf);
  const m = await macro(c, year);
  const res = await residencyOf(c);
  const extService = r2(inYear.filter(o => (res.get(o.instrument_id) as any)?.residency === "EXTERNAL").reduce((s, o) => s + o.total_syp, 0));
  return {
    year, asOf, stock: total, external: ext, domestic: r2(total - ext), presentValue: pv, serviceInYear: service, interestInYear: interest,
    macro: m, thresholds: rule.thresholds, strategy: rule.strategy,
    ratios: {
      debtToGdp: m ? pct(total, m.gdp) : null, pvDebtToGdp: m ? pct(pv, m.gdp) : null, externalDebtToExports: m ? pct(ext, m.exports) : null,
      debtServiceToRevenue: m ? pct(service, m.revenue) : null, interestToRevenue: m ? pct(interest, m.revenue) : null,
      fxShare: pct(fx, total), variableShare: pct(variable, total), shortTermShare: pct(shortTerm, total), maturingIn1Year: pct(maturing1y, total),
      atmYears: atm, atrYears: atr, reservesToShortTermExternal: m ? pct(m.reserves, r2(maturing1y + pos.filter(p => p.term === "SHORT" && p.residency === "EXTERNAL").reduce((s, p) => s + p.outstanding_syp, 0))) : null,
    },
    externalServiceInYear: extService,
  };
}

/** Debt service and stock by year, until the last maturity. */
export async function longForecast(c: Db, from = today()) {
  const fut = await futureService(c, from, addMonths(from, 50 * 12));
  const pos = (await positions(c, from)).filter(p => DIRECT_DEBT.includes(p.kind));
  let stock = r2(pos.reduce((s, p) => s + p.outstanding_syp, 0));
  const plan = await plannedInflows(c, Number(from.slice(0, 4)), 50);
  const years = [...new Set([...fut.map(o => Number(o.due_date.slice(0, 4))), ...plan.map(p => p.year)])].sort();
  return years.map(y => {
    const f = fut.filter(o => Number(o.due_date.slice(0, 4)) === y);
    const drawn = r2(plan.filter(p => p.year === y && p.kind !== "GRANT" && DIRECT_DEBT.includes(p.kind)).reduce((s, p) => s + p.syp, 0));
    const principal = r2(f.reduce((s, o) => s + o.p_syp, 0)), interest = r2(f.reduce((s, o) => s + o.i_syp, 0)), fees = r2(f.reduce((s, o) => s + o.f_syp, 0));
    stock = r2(stock + drawn - principal);
    return { year: y, disbursements: drawn, principal, interest, fees, service: r2(principal + interest + fees), closing_stock: stock };
  });
}
/** Planned disbursements (drawdown plan in force) from today, valued at today's rates. */
async function plannedInflows(c: Db, fromYear: number, years: number) {
  const fx = await rates(c);
  const out: { year: number; month: number; kind: string; residency: string; syp: number; instrument: string; currency: string; amount: number }[] = [];
  for (const i of (await c.query("SELECT id, kind, residency, borrower_no FROM debt_instruments WHERE status = 'VALIDATED'")).rows) {
    for (const d of await currentDrawdowns(c, i.id)) {
      const date = String(d.due_date).slice(0, 10);
      if (date < today() || Number(date.slice(0, 4)) < fromYear || Number(date.slice(0, 4)) >= fromYear + years) continue;
      const t = (await c.query("SELECT currency FROM debt_tranches WHERE id = $1", [d.tranche_id])).rows[0];
      out.push({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), kind: i.kind, residency: i.residency, syp: r2(d.amount * fx[t.currency]), instrument: i.borrower_no, currency: t.currency, amount: d.amount });
    }
  }
  return out;
}

/** Next year's forecasts for the budget (what sendProposals sends). */
export async function budgetForecast(year: number) {
  const c = db();
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const svc = await futureService(c, from, to);
  const lines = new Map((await c.query("SELECT i.id, pl.economic AS pe, il.economic AS ie, fl.economic AS fe FROM debt_instruments i LEFT JOIN budget_lines pl ON pl.id = i.principal_line LEFT JOIN budget_lines il ON il.id = i.interest_line LEFT JOIN budget_lines fl ON fl.id = i.fees_line")).rows.map((r: any) => [r.id, r]));
  const group = new Map<string, { kind: string; economic: string | null; amount: number; basis: string }>();
  const add = (kind: string, economic: string | null, amount: number, basis: string) => {
    if (!(amount > 0)) return;
    const k = `${kind}|${economic}`, g = group.get(k) ?? { kind, economic, amount: 0, basis };
    g.amount = r2(g.amount + amount); group.set(k, g);
  };
  for (const o of svc) {
    const l: any = lines.get(o.instrument_id) ?? {};
    add("PRINCIPAL", l.pe ?? null, o.p_syp, "Principal due on the government's loans, from the current schedules");
    add("INTEREST", l.ie ?? null, o.i_syp, "Interest due on the government's loans, from the current schedules");
    add("FEES", l.fe ?? l.ie ?? null, o.f_syp, "Commitment and other fees due, from the current schedules");
  }
  for (const g of await guaranteeForecast(c, year)) add("GUARANTEE_CALLS", g.economic, g.expected_calls_syp, "Guaranteed debt service due in the year × probability of a call");
  const plan = await plannedInflows(c, year, 1);
  add("AID_INFLOW", null, r2(plan.filter(p => p.kind === "GRANT").reduce((s, p) => s + p.syp, 0)), "Grant tranches in the drawdown plans in force");
  add("LOAN_INFLOW", null, r2(plan.filter(p => DIRECT_DEBT.includes(p.kind)).reduce((s, p) => s + p.syp, 0)), "Loan disbursements in the drawdown plans in force");
  const ol = await onlendingForecast(c, year);
  add("ONLENDING_OUT", null, ol.out_syp, "Planned disbursements of on-lent loans and loans given");
  add("ONLENDING_IN", null, ol.in_syp, "Instalments due from on-lent loans and loans given");
  return [...group.values()];
}

async function guaranteeForecast(c: Db, year: number) {
  const fx = await rates(c);
  const g = (await obligationsOf(c, null, "AND o.side = 'BORROWING' AND i.kind = 'GUARANTEE' AND i.status = 'VALIDATED' AND o.due_date BETWEEN $1 AND $2", [`${year}-01-01`, `${year}-12-31`])).filter((o: any) => o.balance > 0);
  const out = new Map<number, any>();
  for (const o of g) {
    const i = (await c.query("SELECT i.borrower_no, i.beneficiary, i.guaranteed_share::float8 AS share, i.call_probability::float8 AS prob, b.economic FROM debt_instruments i LEFT JOIN budget_lines b ON b.id = i.principal_line WHERE i.id = $1", [o.instrument_id])).rows[0];
    const r = out.get(o.instrument_id) ?? { borrower_no: i.borrower_no, beneficiary: i.beneficiary, economic: i.economic, guaranteed_service_syp: 0, probability: i.prob ?? 0, expected_calls_syp: 0 };
    const v = r2(o.balance * (i.share ?? 1) * fx[o.currency]);
    r.guaranteed_service_syp = r2(r.guaranteed_service_syp + v);
    r.expected_calls_syp = r2(r.expected_calls_syp + v * (i.prob ?? 0));
    out.set(o.instrument_id, r);
  }
  return [...out.values()];
}
async function onlendingForecast(c: Db, year: number) {
  const plan = (await plannedInflows(c, year, 1)).filter(p => p.kind === "GOVERNMENT_LOAN");
  const inflow = await futureService(c, `${year}-01-01`, `${year}-12-31`, ["ON_LENDING", "GOVERNMENT_LOAN"], "LENDING");
  return { year, out_syp: r2(plan.reduce((s, p) => s + p.syp, 0)), in_syp: r2(inflow.reduce((s, o) => s + o.total_syp, 0)),
    rows: [...plan.map(p => ({ direction: "OUT", instrument: p.instrument, month: p.month, syp: p.syp })), ...inflow.map((o: any) => ({ direction: "IN", instrument: o.borrower_no, month: Number(o.due_date.slice(5, 7)), syp: o.total_syp }))] };
}

/* ---------------- the report list ---------------- */

type P = Record<string, any>;
export const REPORTS: Record<string, { title: string; needs: string[]; run: (p: P) => Promise<any[]> }> = {
  portfolio: { title: "Agreements: comprehensive information on loans, guarantees, on-lending, loans given and grants", needs: [], run: async () => {
    const pos = await positions();
    const by = new Map<number, any>();
    for (const p of pos) {
      const r = by.get(p.instrument_id) ?? { borrower_no: p.borrower_no, kind: p.kind, lender: p.lender_name, beneficiary: p.beneficiary, residency: p.residency, term: p.term, signed_on: p.signed_on,
        status: p.status, currencies: new Set<string>(), commitment_syp: 0, disbursed_syp: 0, outstanding_syp: 0, undisbursed_syp: 0, exposure_syp: 0 };
      r.currencies.add(p.currency);
      r.commitment_syp = r2(r.commitment_syp + p.commitment * p.rate); r.disbursed_syp = r2(r.disbursed_syp + p.disbursed * p.rate);
      r.outstanding_syp = r2(r.outstanding_syp + p.outstanding_syp); r.undisbursed_syp = r2(r.undisbursed_syp + p.undisbursed_syp); r.exposure_syp = r2(r.exposure_syp + p.exposure_syp);
      by.set(p.instrument_id, r);
    }
    return [...by.values()].map(r => ({ ...r, currencies: [...r.currencies].join(" ") }));
  } },
  stock: { title: "Debt stock by currency, lender or other characteristic", needs: ["group"], run: async p => {
    const key = ({ currency: "currency", lender: "lender_name", lender_kind: "lender_kind", kind: "kind", term: "term", interest: "interest_model", residency: "residency" } as P)[p.group ?? "currency"];
    if (!key) throw badRequest("debt.invalid_group");
    const pos = (await positions(db(), p.date && isDate(p.date) ? p.date : today())).filter(x => DIRECT_DEBT.includes(x.kind));
    const by = new Map<string, any>();
    for (const x of pos) {
      const k = String(x[key] ?? "—");
      const r = by.get(k) ?? { group: k, tranches: 0, outstanding: key === "currency" ? 0 : null, outstanding_syp: 0, undisbursed_syp: 0 };
      r.tranches++; if (key === "currency") r.outstanding = r2(r.outstanding + x.outstanding);
      r.outstanding_syp = r2(r.outstanding_syp + x.outstanding_syp); r.undisbursed_syp = r2(r.undisbursed_syp + x.undisbursed_syp);
      by.set(k, r);
    }
    const total = [...by.values()].reduce((s, r) => s + r.outstanding_syp, 0);
    return [...by.values()].sort((a, b) => b.outstanding_syp - a.outstanding_syp).map(r => ({ ...r, share_pct: pct(r.outstanding_syp, total) }));
  } },
  disbursements: { title: "Disbursements", needs: ["range"], run: p => q(
    `SELECT d.ref, d.value_date::text AS value_date, i.borrower_no, i.kind, t.tranche_no, d.side, d.currency, d.amount::float8 AS amount, d.amount_outstanding::float8 AS principal,
            d.rate_domestic::float8 AS rate_domestic, d.amount_syp::float8 AS amount_syp, d.direct_payment, d.special_account, d.record_type, d.status, d.request_no, d.receiver,
            (d.bank_line_id IS NOT NULL) AS on_bank_statement
       FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
      WHERE d.value_date BETWEEN $1 AND $2 ORDER BY d.value_date, d.id`, [p.from, p.to]) },
  payments_due: { title: "Payments due", needs: ["range"], run: async p => (await obligationsOf(db(), null, "AND o.due_date BETWEEN $1 AND $2", [p.from, p.to]))
    .filter((o: any) => o.balance > 0 && o.kind !== "GRANT")
    .map((o: any) => ({ due_date: o.due_date, borrower_no: o.borrower_no, kind: o.kind, side: o.side, tranche_no: o.tranche_no, currency: o.currency, principal: o.billed_principal ?? o.principal,
      interest: o.billed_interest ?? o.interest, fees: o.billed_fees ?? o.fees, paid: o.done, balance: o.balance, invoice_no: o.invoice_no, status: o.status, open_request: o.open_request })) },
  payments_made: { title: "Payments made", needs: ["range"], run: p => q(
    `SELECT p.ref, p.value_date::text AS value_date, i.borrower_no, i.kind, o.side, t.tranche_no, o.due_date::text AS due_date, p.type, p.currency, p.amount::float8 AS amount,
            p.principal::float8 AS principal, p.interest::float8 AS interest, p.fees::float8 AS fees, p.amount_syp::float8 AS amount_syp, p.po_no, p.po_date::text AS po_date, p.bank_account, p.note
       FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
      WHERE p.value_date BETWEEN $1 AND $2 ORDER BY p.value_date, p.id`, [p.from, p.to]) },
  debt_service: { title: "Debt service by year (principal, interest, fees), external and domestic", needs: ["years"], run: async p => {
    const n = Math.min(40, Math.max(1, Number(p.years ?? 10))), y0 = new Date().getUTCFullYear();
    const fut = await futureService(db(), today(), `${y0 + n - 1}-12-31`);
    const res = await residencyOf(db());
    const out: any[] = [];
    for (let y = y0; y < y0 + n; y++) {
      const f = fut.filter(o => Number(o.due_date.slice(0, 4)) === y);
      const ext = f.filter(o => (res.get(o.instrument_id) as any)?.residency === "EXTERNAL");
      const sum = (a: any[], k: string) => r2(a.reduce((s, o) => s + o[k], 0));
      out.push({ year: y, principal: sum(f, "p_syp"), interest: sum(f, "i_syp"), fees: sum(f, "f_syp"), total: sum(f, "total_syp"), external: sum(ext, "total_syp"), domestic: r2(sum(f, "total_syp") - sum(ext, "total_syp")) });
    }
    return out;
  } },
  ceilings: { title: "Annual borrowing ceilings and their use", needs: ["year"], run: async p => {
    const y = yearOf(p.year);
    const ceil = await q("SELECT category, amount_syp::float8 AS ceiling, law_ref FROM debt_ceilings WHERE year = $1", [y]);
    const used = await q(
      `SELECT CASE WHEN kind = 'GUARANTEE' THEN 'GUARANTEES' ELSE residency END AS category, SUM(amount_syp)::float8 AS signed, COUNT(*)::int AS agreements
         FROM debt_instruments WHERE status IN ('VALIDATED','CLOSED') AND kind IN ('BUDGET_LOAN','ON_LENDING','SECURITY','GUARANTEE') AND EXTRACT(YEAR FROM signed_on) = $1 GROUP BY 1`, [y]);
    return ["EXTERNAL", "DOMESTIC", "GUARANTEES"].map(cat => {
      const c0 = ceil.find((r: any) => r.category === cat), u = used.find((r: any) => r.category === cat);
      return { category: cat, ceiling: c0?.ceiling ?? null, law_ref: c0?.law_ref ?? null, signed: u?.signed ?? 0, agreements: u?.agreements ?? 0, remaining: c0 ? r2(c0.ceiling - (u?.signed ?? 0)) : null, used_pct: c0 ? pct(u?.signed ?? 0, c0.ceiling) : null };
    });
  } },
  bop: { title: "Balance of payments: external debt and grant flows of the government", needs: ["year"], run: async p => {
    const y = yearOf(p.year), from = `${y}-01-01`, to = `${y}-12-31`;
    const flows = (await q(
      `SELECT i.kind, SUM(d.amount_syp)::float8 AS syp FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
        WHERE i.residency = 'EXTERNAL' AND d.side = 'BORROWING' AND d.status <> 'REVERSED' AND d.record_type = 'ACTUAL' AND d.value_date BETWEEN $1 AND $2 GROUP BY i.kind`, [from, to]));
    const paid = (await q(
      `SELECT SUM(p.amount_syp * p.principal / NULLIF(p.principal + p.interest + p.fees, 0))::float8 AS principal, SUM(p.amount_syp * (p.interest + p.fees) / NULLIF(p.principal + p.interest + p.fees, 0))::float8 AS interest
         FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
        WHERE i.residency = 'EXTERNAL' AND p.type = 'PAID' AND o.side = 'BORROWING' AND i.kind <> 'GUARANTEE' AND p.value_date BETWEEN $1 AND $2`, [from, to]))[0];
    const inkind = (await q("SELECT COALESCE(SUM(amount_syp),0)::float8 AS syp FROM debt_aid_memo WHERE value_date BETWEEN $1 AND $2", [from, to]))[0].syp;
    const loans = r2(flows.filter((f: any) => f.kind !== "GRANT" && f.kind !== "GUARANTEE").reduce((s: number, f: any) => s + f.syp, 0));
    const grants = r2(flows.filter((f: any) => f.kind === "GRANT").reduce((s: number, f: any) => s + f.syp, 0));
    return [
      { account: "Financial account – loan disbursements to the government (liabilities incurred)", flow: "credit", syp: loans },
      { account: "Financial account – principal repaid by the government (liabilities reduced)", flow: "debit", syp: r2(paid?.principal ?? 0) },
      { account: "Primary income – interest and fees paid on external debt", flow: "debit", syp: r2(paid?.interest ?? 0) },
      { account: "Secondary / capital account – grants received in cash", flow: "credit", syp: grants },
      { account: "Grants in kind and paid directly by donors (memorandum)", flow: "credit", syp: r2(inkind) },
      { account: "Net external debt flow of the government", flow: "net", syp: r2(loans - (paid?.principal ?? 0)) },
    ];
  } },
  concessionality: { title: "Concessionality: present value and grant element of each loan", needs: [], run: async () => {
    const c = db(), rule = await debtRule(c), out: any[] = [];
    for (const i of (await c.query("SELECT * FROM debt_instruments WHERE status IN ('VALIDATED','CLOSED') AND kind IN ('BUDGET_LOAN','ON_LENDING','SECURITY','GOVERNMENT_LOAN')")).rows) {
      let face = 0; const flows: { date: string; amount: number }[] = [];
      for (const t of (await c.query("SELECT * FROM debt_tranches WHERE instrument_id = $1", [i.id])).rows) {
        const side = i.kind === "GOVERNMENT_LOAN" ? "LENDING" : "BORROWING";
        // as signed: the whole commitment disbursed as planned (remainder at effectiveness)
        const plan = (await currentDrawdowns(c, i.id)).filter((d: any) => d.tranche_id === t.id).map((d: any) => ({ date: String(d.due_date).slice(0, 10), amount: d.amount }));
        const actual = (await c.query("SELECT value_date::text AS date, amount_outstanding::float8 AS amount FROM debt_disbursements WHERE tranche_id = $1 AND status <> 'REVERSED' AND side = $2", [t.id, side])).rows;
        const com = Number(t.commitment); const known = [...actual, ...plan.filter((p: any) => p.date >= today())];
        const rest = r2(com - known.reduce((s: number, d: any) => s + d.amount, 0));
        const disb = rest > 0 ? [...known, { date: dstr(i.effective_on) ?? dstr(i.signed_on)!, amount: rest }] : known;
        face += com;
        if (!t.first_repayment || !t.instalments) continue;
        const terms: Terms = { commitment: com, paymentType: t.payment_type, interestModel: t.interest_model, rate: Number(t.interest_rate), dayCount: t.day_count, method: t.repayment_method,
          firstRepayment: dstr(t.first_repayment)!, instalments: t.instalments, frequencyMonths: t.frequency_months, effectiveOn: dstr(i.effective_on) ?? dstr(i.signed_on), disbTo: dstr(t.disb_to) };
        const fees = (await c.query("SELECT name, charge, calculation, rate::float8 AS rate, amount::float8 AS amount FROM debt_fees WHERE tranche_id = $1 AND side = 'BORROWING'", [t.id])).rows;
        for (const d of schedule(terms, disb.map((d: any) => ({ date: String(d.date).slice(0, 10), amount: d.amount })), fees, [])) flows.push({ date: d.dueDate, amount: d.principal + d.interest + d.fees });
        // flows before the first disbursement are discounted to the signing date
      }
      const signed = dstr(i.signed_on)!;
      const pv = presentValue(flows, rule.discountRate, signed);
      const ge = grantElement(face, flows, rule.discountRate, signed);
      out.push({ borrower_no: i.borrower_no, kind: i.kind, currency: i.currency, face_value: r2(face), present_value: pv, grant_element_pct: Math.round(ge * 10000) / 100, discount_rate_pct: rule.discountRate, concessional: ge >= 0.35 });
    }
    return out;
  } },
  indicators: { title: "Debt indicators and ratios against the thresholds", needs: ["year"], run: async p => {
    const x = await indicators(db(), yearOf(p.year));
    const th = x.thresholds as any, st = x.strategy as any;
    const row = (indicator: string, value: number | null, limit: number | null, kind: "max" | "min" = "max") => ({ indicator, value, limit, within: value == null || limit == null ? null : kind === "max" ? value <= limit : value >= limit });
    return [
      row("Debt / GDP (%)", x.ratios.debtToGdp, th.debtToGdp), row("Present value of debt / GDP (%)", x.ratios.pvDebtToGdp, th.pvDebtToGdp),
      row("External debt / exports (%)", x.ratios.externalDebtToExports, th.externalDebtToExports), row("Debt service / revenue (%)", x.ratios.debtServiceToRevenue, th.debtServiceToRevenue),
      row("Interest / revenue (%)", x.ratios.interestToRevenue, th.interestToRevenue), row("Foreign-currency debt (% of total)", x.ratios.fxShare, st.maxFxShare * 100),
      row("Variable-rate debt (% of total)", x.ratios.variableShare, st.maxVariableShare * 100), row("Short-term debt (% of total)", x.ratios.shortTermShare, st.maxShortTermShare * 100),
      row("Principal maturing within a year (% of total)", x.ratios.maturingIn1Year, st.maxMaturingIn1Year * 100), row("Average time to maturity (years)", x.ratios.atmYears, st.minAtmYears, "min"),
      row("Average time to refixing (years)", x.ratios.atrYears, null), row("Reserves / short-term external debt and principal due within a year (%)", x.ratios.reservesToShortTermExternal, 100, "min"),
      { indicator: "Debt stock (SYP)", value: x.stock, limit: null, within: null }, { indicator: "Present value of debt (SYP)", value: x.presentValue, limit: null, within: null },
      { indicator: "Debt service in the year (SYP)", value: x.serviceInYear, limit: null, within: null },
    ];
  } },
  dsa: { title: "Debt sustainability: projected stock and service against GDP and revenue", needs: ["years"], run: async p => {
    const c = db(), n = Math.min(30, Math.max(1, Number(p.years ?? 10))), rule = await debtRule(c);
    const fc = await longForecast(c);
    const y0 = new Date().getUTCFullYear();
    const out: any[] = [];
    let stock = (await indicators(c, y0)).stock;
    for (let y = y0; y < y0 + n; y++) {
      const f = fc.find(r => r.year === y);
      if (f) stock = f.closing_stock;
      const m = await macro(c, y);
      out.push({ year: y, closing_stock_syp: stock, service_syp: f?.service ?? 0, gdp: m?.gdp ?? null, revenue: m?.revenue ?? null,
        debt_to_gdp_pct: m ? pct(stock, m.gdp) : null, service_to_revenue_pct: m ? pct(f?.service ?? 0, m.revenue) : null,
        threshold_debt_to_gdp: rule.thresholds.debtToGdp, threshold_service_to_revenue: rule.thresholds.debtServiceToRevenue,
        breach: m ? (pct(stock, m.gdp)! > rule.thresholds.debtToGdp || pct(f?.service ?? 0, m.revenue)! > rule.thresholds.debtServiceToRevenue) : null });
    }
    return out;
  } },
  strategy: { title: "Borrowing strategy: the portfolio against the strategy targets", needs: [], run: async () => {
    const x = await indicators(db(), new Date().getUTCFullYear()), s = x.strategy as any;
    return [
      { target: "Foreign-currency debt at most (%)", target_value: s.maxFxShare * 100, actual: x.ratios.fxShare },
      { target: "Variable-rate debt at most (%)", target_value: s.maxVariableShare * 100, actual: x.ratios.variableShare },
      { target: "Short-term debt at most (%)", target_value: s.maxShortTermShare * 100, actual: x.ratios.shortTermShare },
      { target: "Principal maturing within a year at most (%)", target_value: s.maxMaturingIn1Year * 100, actual: x.ratios.maturingIn1Year },
      { target: "Average time to maturity at least (years)", target_value: s.minAtmYears, actual: x.ratios.atmYears },
    ].map(r => ({ ...r, met: r.actual == null ? null : r.target.includes("at least") ? r.actual >= r.target_value : r.actual <= r.target_value }));
  } },
  reserves_risk: { title: "Reserves and exchange risk: foreign-currency debt by currency against reserves", needs: [], run: async () => {
    const c = db(), y = new Date().getUTCFullYear();
    const pos = (await positions(c)).filter(p => DIRECT_DEBT.includes(p.kind) && p.currency !== "SYP");
    const svc = (await futureService(c, today(), addMonths(today(), 12))).filter(o => o.currency !== "SYP");
    const m = await macro(c, y);
    const by = new Map<string, any>();
    for (const p of pos) { const r = by.get(p.currency) ?? { currency: p.currency, outstanding: 0, outstanding_syp: 0, service_12m_syp: 0, rate: p.rate }; r.outstanding = r2(r.outstanding + p.outstanding); r.outstanding_syp = r2(r.outstanding_syp + p.outstanding_syp); by.set(p.currency, r); }
    for (const o of svc) { const r = by.get(o.currency) ?? { currency: o.currency, outstanding: 0, outstanding_syp: 0, service_12m_syp: 0, rate: 0 }; r.service_12m_syp = r2(r.service_12m_syp + o.total_syp); by.set(o.currency, r); }
    const rows = [...by.values()].map(r => ({ ...r, loss_if_10pct_depreciation_syp: r2(r.outstanding_syp * 0.1) }));
    const tot12 = r2(rows.reduce((s, r) => s + r.service_12m_syp, 0));
    rows.push({ currency: "ALL", outstanding: null, outstanding_syp: r2(rows.reduce((s, r) => s + r.outstanding_syp, 0)), service_12m_syp: tot12, rate: null,
      loss_if_10pct_depreciation_syp: r2(rows.reduce((s, r) => s + r.loss_if_10pct_depreciation_syp, 0)), reserves_syp: m?.reserves ?? null, reserves_cover_12m: m && tot12 ? Math.round(m.reserves / tot12 * 100) / 100 : null } as any);
    return rows;
  } },
  external_summary: { title: "External debt: summary by type of lender and currency", needs: [], run: async () => {
    const pos = (await positions()).filter(p => p.residency === "EXTERNAL" && DIRECT_DEBT.includes(p.kind));
    const svc = (await futureService(db(), `${new Date().getUTCFullYear()}-01-01`, `${new Date().getUTCFullYear()}-12-31`)).filter(o => pos.some(p => p.instrument_id === o.instrument_id));
    const by = new Map<string, any>();
    for (const p of pos) { const k = `${p.lender_kind}|${p.currency}`; const r = by.get(k) ?? { lender_kind: p.lender_kind, currency: p.currency, lenders: new Set(), outstanding: 0, outstanding_syp: 0, undisbursed_syp: 0, service_this_year_syp: 0 };
      r.lenders.add(p.lender_name); r.outstanding = r2(r.outstanding + p.outstanding); r.outstanding_syp = r2(r.outstanding_syp + p.outstanding_syp); r.undisbursed_syp = r2(r.undisbursed_syp + p.undisbursed_syp); by.set(k, r); }
    for (const o of svc) { const p = pos.find(x => x.tranche_id === o.tranche_id); if (!p) continue; const r = by.get(`${p.lender_kind}|${p.currency}`); r.service_this_year_syp = r2(r.service_this_year_syp + o.total_syp); }
    return [...by.values()].map(r => ({ ...r, lenders: [...r.lenders].join(", ") }));
  } },
  transactions: { title: "Transaction details: disbursements and payments", needs: ["range"], run: async p => [
    ...(await REPORTS.disbursements.run(p)).map((r: any) => ({ date: r.value_date, type: "DISBURSEMENT", ref: r.ref, borrower_no: r.borrower_no, tranche_no: r.tranche_no, side: r.side, currency: r.currency, amount: r.amount, principal: r.principal, interest: 0, fees: 0, amount_syp: r.amount_syp, status: r.status })),
    ...(await REPORTS.payments_made.run(p)).map((r: any) => ({ date: r.value_date, type: `PAYMENT_${r.type}`, ref: r.ref, borrower_no: r.borrower_no, tranche_no: r.tranche_no, side: r.side, currency: r.currency, amount: r.amount, principal: r.principal, interest: r.interest, fees: r.fees, amount_syp: r.amount_syp, status: r.po_no })),
  ].sort((a, b) => a.date.localeCompare(b.date)) },
  billing: { title: "Billing: the lender's bills against the calculation", needs: ["range"], run: async p => (await obligationsOf(db(), null, "AND o.due_date BETWEEN $1 AND $2 AND o.side = 'BORROWING'", [p.from, p.to]))
    .map((o: any) => ({ due_date: o.due_date, borrower_no: o.borrower_no, tranche_no: o.tranche_no, currency: o.currency, calculated: r2(o.principal + o.interest + o.fees), invoice_no: o.invoice_no,
      invoice_date: o.invoice_date, billing_source: o.billing_source, billed: o.invoice_no ? r2((o.billed_principal ?? 0) + (o.billed_interest ?? 0) + (o.billed_fees ?? 0)) : null,
      difference: o.invoice_no ? r2((o.billed_principal ?? 0) + (o.billed_interest ?? 0) + (o.billed_fees ?? 0) - (o.principal + o.interest + o.fees)) : null, note: o.calc_note })) },
  forecast_short: { title: "Short-term forecast: the next twelve months, month by month", needs: [], run: async () => {
    const c = db(), from = today(), to = addMonths(from, 12);
    const svc = await futureService(c, from, to);
    const inflow = (await plannedInflows(c, Number(from.slice(0, 4)), 2));
    const lend = await futureService(c, from, to, ["ON_LENDING", "GOVERNMENT_LOAN"], "LENDING");
    const out: any[] = [];
    for (let k = 0; k < 12; k++) {
      const m = addMonths(from, k).slice(0, 7);
      const s = svc.filter(o => o.due_date.slice(0, 7) === m), inf = inflow.filter(p => `${p.year}-${String(p.month).padStart(2, "0")}` === m);
      out.push({ month: m, principal: r2(s.reduce((a, o) => a + o.p_syp, 0)), interest_and_fees: r2(s.reduce((a, o) => a + o.i_syp + o.f_syp, 0)),
        loan_receipts: r2(inf.filter(p => DIRECT_DEBT.includes(p.kind)).reduce((a, p) => a + p.syp, 0)), grant_receipts: r2(inf.filter(p => p.kind === "GRANT").reduce((a, p) => a + p.syp, 0)),
        due_from_loanees: r2(lend.filter(o => o.due_date.slice(0, 7) === m).reduce((a, o) => a + o.total_syp, 0)) });
    }
    return out;
  } },
  forecast_long: { title: "Long-term forecast: debt service and stock by year to the last maturity", needs: [], run: () => longForecast(db()) },
  aid_status: { title: "Status of aid: committed, disbursed, allotted to budget lines and spent", needs: [], run: async () => {
    const c = db(), out: any[] = [], fx = await rates(c);
    for (const i of (await c.query("SELECT i.*, l.name AS donor FROM debt_instruments i LEFT JOIN debt_lenders l ON l.code = i.lender_code WHERE i.status IN ('VALIDATED','CLOSED') AND (i.kind = 'GRANT' OR EXISTS (SELECT 1 FROM debt_instrument_lines x WHERE x.instrument_id = i.id))")).rows) {
      const d = (await c.query("SELECT COALESCE(SUM(d.amount_outstanding),0)::float8 AS n FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id WHERE t.instrument_id = $1 AND d.status <> 'REVERSED' AND d.side = 'BORROWING'", [i.id])).rows[0].n;
      const lines = (await c.query(
        `SELECT b.id, b.currency, b.allotment::float8 AS allotment,
                COALESCE((SELECT SUM(CASE WHEN l.fc_currency IS NOT NULL THEN l.fc_amount ELSE l.debit - l.credit END) FROM ledger_entries l WHERE l.budget_line_id = b.id AND l.account LIKE 'EXP:%'), 0)::float8 AS spent
           FROM debt_instrument_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.instrument_id = $1`, [i.id])).rows;
      const allotted = r2(lines.reduce((s: number, l: any) => s + l.allotment * (fx[l.currency] ?? 1), 0)), spent = r2(lines.reduce((s: number, l: any) => s + l.spent * (fx[l.currency] ?? 1), 0));
      out.push({ agreement: i.borrower_no, kind: i.kind, donor: i.donor, currency: i.currency, committed: Number(i.amount), disbursed: r2(d), undisbursed: r2(Number(i.amount) - d),
        disbursed_pct: pct(d, Number(i.amount)), lines: lines.map((l: any) => l.id).join(", "), allotted_syp: allotted, spent_syp: spent, unspent_syp: r2(allotted - spent) });
    }
    return out;
  } },
  aid_consolidated: { title: "Consolidated aid received: grants in cash and memorandum items", needs: ["year"], run: async p => {
    const y = yearOf(p.year);
    const cash = await q(
      `SELECT COALESCE(l.name, i.lender_code) AS donor, 'CASH' AS kind, i.borrower_no AS agreement, d.currency, SUM(d.amount)::float8 AS amount, SUM(d.amount_syp)::float8 AS amount_syp
         FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code
        WHERE i.kind = 'GRANT' AND d.status <> 'REVERSED' AND NOT d.direct_payment AND EXTRACT(YEAR FROM d.value_date) = $1 GROUP BY 1, 2, 3, 4`, [y]);
    const direct = await q(
      `SELECT COALESCE(l.name, i.lender_code) AS donor, 'DIRECT_PAYMENT' AS kind, i.borrower_no AS agreement, d.currency, SUM(d.amount)::float8 AS amount, SUM(d.amount_syp)::float8 AS amount_syp
         FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code
        WHERE i.kind = 'GRANT' AND d.status <> 'REVERSED' AND d.direct_payment AND EXTRACT(YEAR FROM d.value_date) = $1 GROUP BY 1, 2, 3, 4`, [y]);
    const memo = await q(`SELECT m.donor, m.kind, i.borrower_no AS agreement, m.currency, SUM(m.amount)::float8 AS amount, SUM(m.amount_syp)::float8 AS amount_syp FROM debt_aid_memo m LEFT JOIN debt_instruments i ON i.id = m.instrument_id
                           WHERE EXTRACT(YEAR FROM m.value_date) = $1 GROUP BY 1, 2, 3, 4`, [y]);
    return [...cash, ...direct, ...memo].sort((a: any, b: any) => String(a.donor).localeCompare(String(b.donor)));
  } },
  aid_forecast: { title: "Annual forecast of aid inflows from the agreements", needs: ["year"], run: async p => {
    const y = yearOf(p.year);
    return (await plannedInflows(db(), y, 1)).filter(x => x.kind === "GRANT" || x.residency === "EXTERNAL").map(x => ({ month: x.month, agreement: x.instrument, kind: x.kind, currency: x.currency, amount: x.amount, amount_syp: x.syp }))
      .sort((a, b) => a.month - b.month);
  } },
  onlending_forecast: { title: "Annual forecast of on-lending: disbursements to borrowers and their repayments", needs: ["year"], run: async p => (await onlendingForecast(db(), yearOf(p.year))).rows },
  guarantees: { title: "Guarantees: contingent liabilities", needs: [], run: async () => (await positions()).filter(p => p.kind === "GUARANTEE").map(p => ({
    agreement: p.borrower_no, beneficiary: p.beneficiary, lender: p.lender_name, currency: p.currency, beneficiary_outstanding: p.outstanding, guaranteed_share: p.guaranteed_share,
    exposure: r2(p.outstanding * (p.guaranteed_share ?? 1)), exposure_syp: p.exposure_syp, call_probability: p.call_probability, status: p.status })) },
  guarantee_forecast: { title: "Annual forecast of calls on guarantees", needs: ["year"], run: p => guaranteeForecast(db(), yearOf(p.year)) },
  arrears: { title: "Arrears registered", needs: [], run: () => q(
    `SELECT a.as_of::text AS as_of, i.borrower_no, i.kind, o.side, o.due_date::text AS due_date, a.days_overdue, a.principal::float8 AS principal, a.interest::float8 AS interest, a.fees::float8 AS fees, a.amount_syp::float8 AS amount_syp, a.registered_by
       FROM debt_arrears a JOIN debt_obligations o ON o.id = a.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id ORDER BY a.as_of DESC, o.due_date`) },
  receivables: { title: "Receivables: expected disbursements, instalments invoiced, recoveries", needs: [], run: () => q(
    `SELECT r.kind, r.status, r.due_date::text AS due_date, i.borrower_no, COALESCE(i.beneficiary, l.name) AS counterparty, o.invoice_no, r.currency, r.amount::float8 AS amount, r.received::float8 AS received, (r.amount - r.received)::float8 AS open
       FROM debt_receivables r JOIN debt_instruments i ON i.id = r.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code LEFT JOIN debt_obligations o ON o.id = r.obligation_id
      WHERE r.status <> 'SUPERSEDED' ORDER BY r.due_date`) },
  loans_given_reconciliation: { title: "Loans given: invoices, repayments in the loan accounts and in the ledger", needs: [], run: () => q(
    `SELECT i.borrower_no, i.beneficiary, i.kind,
            COALESCE((SELECT SUM(o.billed_principal + o.billed_interest + o.billed_fees) FROM debt_obligations o JOIN debt_tranches t ON t.id = o.tranche_id WHERE t.instrument_id = i.id AND o.side = 'LENDING' AND o.invoice_no IS NOT NULL AND o.current), 0)::float8 AS invoiced,
            COALESCE((SELECT SUM(p.principal + p.interest + p.fees) FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id WHERE t.instrument_id = i.id AND o.side = 'LENDING' AND p.type = 'PAID'), 0)::float8 AS repaid_in_register,
            COALESCE((SELECT SUM(p.amount_syp) FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id WHERE t.instrument_id = i.id AND o.side = 'LENDING' AND p.type = 'PAID'), 0)::float8 AS repaid_syp,
            COALESCE((SELECT SUM(l.debit) FROM ledger_entries l WHERE l.source = 'debt_repayment' AND l.journal IN (SELECT p.journal FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id WHERE t.instrument_id = i.id) AND l.account LIKE 'BANK:%'), 0)::float8 AS received_in_ledger_syp,
            (SELECT COUNT(*)::int FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id WHERE t.instrument_id = i.id AND o.side = 'LENDING' AND p.type = 'PAID' AND p.bank_line_id IS NULL) AS not_on_bank_statement,
            COALESCE((SELECT SUM(l.debit - l.credit) FROM ledger_entries l WHERE l.account = 'LOAN:' || i.borrower_no), 0)::float8 AS loan_account_balance_syp
       FROM debt_instruments i WHERE i.kind IN ('GOVERNMENT_LOAN','ON_LENDING') AND i.status IN ('VALIDATED','CLOSED') ORDER BY i.borrower_no`) },
  aid_assets: { title: "Assets acquired with aid: reported by the beneficiary against the fixed asset register", needs: [], run: () => q(
    `SELECT i.borrower_no AS agreement, r.ministry_id, r.as_of::text AS as_of, r.value_syp::float8 AS reported_syp,
            COALESCE((SELECT SUM(a.cost) FROM assets a JOIN documents d ON d.id = a.document_id WHERE d.budget_line_id IN (SELECT budget_line_id FROM debt_instrument_lines WHERE instrument_id = i.id)
                        AND d.ministry_id = r.ministry_id AND a.acquired_on <= r.as_of), 0)::float8 AS in_asset_register_syp,
            r.note
       FROM debt_aid_asset_reports r JOIN debt_instruments i ON i.id = r.instrument_id ORDER BY r.as_of DESC`) },
  cash_forecast: { title: "Cash management: loan and grant receipts and debt service of the fiscal year, by month (FP 5.3.1)", needs: ["year"], run: async p => {
    const c = db(), y = yearOf(p.year);
    const svc = await futureService(c, `${y}-01-01`, `${y}-12-31`);
    const inf = await plannedInflows(c, y, 1);
    const done = await q(`SELECT EXTRACT(MONTH FROM p.value_date)::int AS m, SUM(p.amount_syp)::float8 AS syp FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id
                           WHERE p.type = 'PAID' AND o.side = 'BORROWING' AND p.request_id IS NOT NULL AND EXTRACT(YEAR FROM p.value_date) = $1 GROUP BY 1`, [y]);
    const recv = await q(`SELECT EXTRACT(MONTH FROM d.value_date)::int AS m, SUM(d.amount_syp)::float8 AS syp FROM debt_disbursements d WHERE d.side = 'BORROWING' AND d.status <> 'REVERSED' AND NOT d.direct_payment AND d.record_type = 'ACTUAL' AND EXTRACT(YEAR FROM d.value_date) = $1 GROUP BY 1`, [y]);
    return Array.from({ length: 12 }, (_, k) => {
      const m = k + 1, mm = `${y}-${String(m).padStart(2, "0")}`;
      const s = svc.filter(o => o.due_date.slice(0, 7) === mm);
      return { month: mm, receipts_planned: r2(inf.filter(x => x.month === m).reduce((a, x) => a + x.syp, 0)), receipts_actual: recv.find((r: any) => r.m === m)?.syp ?? 0,
        principal_due: r2(s.reduce((a, o) => a + o.p_syp, 0)), interest_and_fees_due: r2(s.reduce((a, o) => a + o.i_syp + o.f_syp, 0)), debt_service_paid: done.find((r: any) => r.m === m)?.syp ?? 0 };
    });
  } },
  revisions: { title: "Schedule revisions (drawdown plans and service schedules)", needs: [], run: () => q(
    `SELECT i.borrower_no, r.kind, r.rev_no, r.reason, r.source, r.created_by, r.created_at FROM debt_revisions r JOIN debt_instruments i ON i.id = r.instrument_id ORDER BY r.created_at DESC LIMIT 500`) },
};

export function reportList() { return Object.entries(REPORTS).map(([key, r]) => ({ key, title: r.title, needs: r.needs })); }
export async function runReport(u: AuthUser, key: string, query: URLSearchParams) {
  mustView(u);
  const r = REPORTS[key];
  if (!r) throw badRequest("debt.unknown_report");
  const p: P = Object.fromEntries(query.entries());
  if (r.needs.includes("range")) {
    const y = new Date().getUTCFullYear();
    p.from = p.from ?? `${y}-01-01`; p.to = p.to ?? `${y}-12-31`;
    if (!isDate(p.from) || !isDate(p.to) || p.to < p.from) throw badRequest("debt.invalid_range");
  }
  return r.run(p);
}

/* ---------------- analysis ---------------- */

/** The impact of a new loan: added service by year, stock, and the indicators before and after. */
export async function newBorrowing(u: AuthUser, x: any) {
  mustView(u);
  const amount = num(x?.amount), rate = num(x?.rate ?? 0), years = Number(x?.years ?? 20), grace = Number(x?.graceYears ?? 5), freq = Number(x?.frequencyMonths ?? 6);
  const currency = x?.currency ?? "USD", start = x?.firstDisbursement ?? today();
  if (!(amount > 0) || !(rate >= 0 && rate < 50) || !(years > 0 && years <= 50) || !(grace >= 0 && grace < years) || ![1, 3, 6, 12].includes(freq) || !isDate(start)) throw badRequest("debt.invalid_scenario");
  if (!["EQUAL_PRINCIPAL", "ANNUITY", "BULLET"].includes(x?.method ?? "EQUAL_PRINCIPAL")) throw badRequest("debt.invalid_method");
  const c = db(), rule = await debtRule(c);
  const fx = await sypRate(c, currency);
  const terms: Terms = { commitment: amount, paymentType: "PRINCIPAL_AND_INTEREST", interestModel: "FIXED", rate, dayCount: "30_360", method: x?.method ?? "EQUAL_PRINCIPAL",
    firstRepayment: addMonths(start, grace * 12), instalments: Math.round((years - grace) * 12 / freq), frequencyMonths: freq, effectiveOn: start };
  const sched = schedule(terms, [{ date: start, amount }], [], []);
  const byYear = new Map<number, any>();
  for (const d of sched) { const y = Number(d.dueDate.slice(0, 4)); const r = byYear.get(y) ?? { year: y, principal_syp: 0, interest_syp: 0 }; r.principal_syp = r2(r.principal_syp + d.principal * fx); r.interest_syp = r2(r.interest_syp + d.interest * fx); byYear.set(y, r); }
  const base = await longForecast(c);
  let stockNew = r2(amount * fx);
  const rows = [...new Set([...byYear.keys(), ...base.map(b => b.year)])].sort().slice(0, 30).map(y => {
    const n = byYear.get(y) ?? { principal_syp: 0, interest_syp: 0 }, b = base.find(r => r.year === y);
    stockNew = r2(stockNew - n.principal_syp);
    return { year: y, existing_service: b?.service ?? 0, new_service: r2(n.principal_syp + n.interest_syp), total_service: r2((b?.service ?? 0) + n.principal_syp + n.interest_syp),
      existing_stock: b?.closing_stock ?? null, new_loan_stock: Math.max(0, stockNew) };
  });
  const flows = sched.map(d => ({ date: d.dueDate, amount: d.principal + d.interest }));
  const before = await indicators(c, new Date().getUTCFullYear());
  const after = before.macro ? {
    debtToGdp: pct(before.stock + amount * fx, before.macro.gdp), fxShare: currency === "SYP" ? pct((before.ratios.fxShare ?? 0) / 100 * before.stock, before.stock + amount * fx) : pct((before.ratios.fxShare ?? 0) / 100 * before.stock + amount * fx, before.stock + amount * fx),
  } : null;
  return { scenario: { amount, currency, rate, years, graceYears: grace, method: terms.method }, grantElementPct: Math.round(grantElement(amount, flows, rule.discountRate, start) * 10000) / 100,
    presentValue: presentValue(flows, rule.discountRate, start), rows, before: { debtToGdp: before.ratios.debtToGdp, fxShare: before.ratios.fxShare }, after };
}

/** Sensitivity of the stock and the next year's service to an interest-rate rise and a depreciation of the pound. */
export async function sensitivity(u: AuthUser, query: URLSearchParams) {
  mustView(u);
  const bp = Number(query.get("rateBp") ?? 200), dep = Number(query.get("fxPct") ?? 20);
  if (!(bp >= 0 && bp <= 2000) || !(dep >= 0 && dep <= 500)) throw badRequest("debt.invalid_scenario");
  const c = db();
  const pos = (await positions(c)).filter(p => DIRECT_DEBT.includes(p.kind));
  const svc = await futureService(c, today(), addMonths(today(), 12));
  const stock = r2(pos.reduce((s, p) => s + p.outstanding_syp, 0)), fxStock = r2(pos.filter(p => p.currency !== "SYP").reduce((s, p) => s + p.outstanding_syp, 0));
  const service = r2(svc.reduce((s, o) => s + o.total_syp, 0)), fxService = r2(svc.filter(o => o.currency !== "SYP").reduce((s, o) => s + o.total_syp, 0));
  const variable = r2(pos.filter(p => p.interest_model === "VARIABLE").reduce((s, p) => s + p.outstanding_syp, 0));
  const extraInterest = r2(variable * bp / 10000);
  const extraFx = r2(fxStock * dep / 100), extraFxService = r2(fxService * dep / 100);
  return { rateShockBp: bp, depreciationPct: dep, rows: [
    { scenario: "Baseline", stock_syp: stock, service_12m_syp: service },
    { scenario: `Interest rates +${bp} bp (variable-rate debt)`, stock_syp: stock, service_12m_syp: r2(service + extraInterest), change_service_syp: extraInterest },
    { scenario: `Pound depreciates ${dep}%`, stock_syp: r2(stock + extraFx), service_12m_syp: r2(service + extraFxService), change_stock_syp: extraFx, change_service_syp: extraFxService },
    { scenario: "Both shocks", stock_syp: r2(stock + extraFx), service_12m_syp: r2(service + extraFxService + extraInterest * (1 + dep / 100)), change_stock_syp: extraFx, change_service_syp: r2(extraFxService + extraInterest * (1 + dep / 100)) },
  ] };
}

/* ---------------- ad-hoc queries (report writer) ---------------- */

const DATASETS: Record<string, { sql: string; fields: Record<string, string>; measures: Record<string, string>; dates: string }> = {
  instruments: { sql: "debt_instruments i LEFT JOIN debt_lenders l ON l.code = i.lender_code", dates: "i.signed_on",
    fields: { kind: "i.kind", lender: "l.name", lender_kind: "l.kind", residency: "i.residency", term: "i.term", currency: "i.currency", status: "i.status", borrower_no: "i.borrower_no", year_signed: "EXTRACT(YEAR FROM i.signed_on)::int" },
    measures: { count: "COUNT(*)::int", amount_syp: "SUM(i.amount_syp)::float8" } },
  disbursements: { sql: "debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code", dates: "d.value_date",
    fields: { kind: "i.kind", lender: "l.name", residency: "i.residency", currency: "d.currency", side: "d.side", borrower_no: "i.borrower_no", month: "to_char(d.value_date, 'YYYY-MM')", year: "EXTRACT(YEAR FROM d.value_date)::int", direct_payment: "d.direct_payment" },
    measures: { count: "COUNT(*)::int", amount_syp: "SUM(d.amount_syp)::float8", principal: "SUM(d.amount_outstanding)::float8" } },
  obligations: { sql: "debt_obligations o JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code", dates: "o.due_date",
    fields: { kind: "i.kind", lender: "l.name", residency: "i.residency", currency: "t.currency", side: "o.side", borrower_no: "i.borrower_no", month: "to_char(o.due_date, 'YYYY-MM')", year: "EXTRACT(YEAR FROM o.due_date)::int" },
    measures: { count: "COUNT(*)::int", principal: "SUM(o.principal)::float8", interest: "SUM(o.interest)::float8", fees: "SUM(o.fees)::float8" } },
  payments: { sql: "debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id LEFT JOIN debt_lenders l ON l.code = i.lender_code", dates: "p.value_date",
    fields: { kind: "i.kind", lender: "l.name", residency: "i.residency", currency: "p.currency", side: "o.side", type: "p.type", borrower_no: "i.borrower_no", month: "to_char(p.value_date, 'YYYY-MM')", year: "EXTRACT(YEAR FROM p.value_date)::int" },
    measures: { count: "COUNT(*)::int", amount_syp: "SUM(p.amount_syp)::float8", principal: "SUM(p.principal)::float8", interest: "SUM(p.interest)::float8", fees: "SUM(p.fees)::float8" } },
};
export function queryCatalogue() { return Object.fromEntries(Object.entries(DATASETS).map(([k, d]) => [k, { fields: Object.keys(d.fields), measures: Object.keys(d.measures) }])); }
/** A user-defined query: a dataset, grouping fields, measures, filters (equality) and a date range. Only listed fields and measures can be used. */
export async function adHocQuery(u: AuthUser, x: any) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const d = DATASETS[x?.dataset];
  if (!d) throw badRequest("debt.unknown_dataset");
  const group: string[] = Array.isArray(x.groupBy) ? x.groupBy : [], measures: string[] = Array.isArray(x.measures) && x.measures.length ? x.measures : ["count"];
  if (group.some(g => !d.fields[g]) || measures.some(m => !d.measures[m]) || group.length > 4) throw badRequest("debt.invalid_query");
  const vals: any[] = [], where: string[] = [];
  for (const [k, v] of Object.entries(x.filters ?? {})) { if (!d.fields[k]) throw badRequest("debt.invalid_query"); vals.push(v); where.push(`${d.fields[k]}::text = $${vals.length}`); }
  if (x.from) { if (!isDate(x.from)) throw badRequest("debt.invalid_range"); vals.push(x.from); where.push(`${d.dates} >= $${vals.length}`); }
  if (x.to) { if (!isDate(x.to)) throw badRequest("debt.invalid_range"); vals.push(x.to); where.push(`${d.dates} <= $${vals.length}`); }
  const sel = [...group.map(g => `${d.fields[g]} AS ${g}`), ...measures.map(m => `${d.measures[m]} AS ${m}`)].join(", ");
  const sql = `SELECT ${sel} FROM ${d.sql} ${where.length ? "WHERE " + where.join(" AND ") : ""} ${group.length ? "GROUP BY " + group.map((_, n) => n + 1).join(", ") + " ORDER BY " + group.map((_, n) => n + 1).join(", ") : ""} LIMIT 5000`;
  return (await db().query(sql, vals)).rows;
}

/** The overview at the top of the screen. */
export async function overview(u: AuthUser) {
  mustView(u);
  const c = db();
  const pos = await positions(c);
  const direct = pos.filter(p => DIRECT_DEBT.includes(p.kind));
  const ind = await indicators(c, new Date().getUTCFullYear()).catch(() => null);
  const due30 = (await futureService(c, today(), addMonths(today(), 1))).reduce((s, o) => s + o.total_syp, 0);
  const counts = (await c.query(
    `SELECT (SELECT COUNT(*)::int FROM debt_instruments WHERE status = 'DRAFT') AS to_validate,
            (SELECT COUNT(*)::int FROM debt_payment_requests WHERE status = 'PREPARED') AS to_authorise,
            (SELECT COUNT(*)::int FROM debt_payment_requests WHERE status IN ('AUTHORISED','SEND_FAILED')) AS to_send,
            (SELECT COUNT(*)::int FROM debt_guarantee_calls WHERE status = 'REQUESTED') AS calls_to_verify,
            (SELECT COUNT(*)::int FROM debt_budget_proposals WHERE status = 'SENT') AS proposals_open`)).rows[0];
  const overdue = (await obligationsOf(c, null, "AND o.due_date < $1 AND o.side = 'BORROWING' AND i.kind = ANY($2::text[])", [today(), DIRECT_DEBT])).filter((o: any) => o.balance > 0).length;
  return {
    stock: r2(direct.reduce((s, p) => s + p.outstanding_syp, 0)), external: r2(direct.filter(p => p.residency === "EXTERNAL").reduce((s, p) => s + p.outstanding_syp, 0)),
    undisbursed: r2(pos.filter(p => p.kind !== "GUARANTEE").reduce((s, p) => s + p.undisbursed_syp, 0)), contingent: r2(pos.reduce((s, p) => s + p.exposure_syp, 0)),
    loansGiven: r2(pos.filter(p => p.kind === "GOVERNMENT_LOAN").reduce((s, p) => s + p.outstanding_syp, 0)), dueNext30Days: r2(due30), overdue,
    debtToGdp: ind?.ratios.debtToGdp ?? null, ...counts,
  };
}
