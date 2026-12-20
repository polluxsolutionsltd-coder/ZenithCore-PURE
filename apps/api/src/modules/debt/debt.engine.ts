/**
 * Debt service calculation (FP 6.1.3, 6.5.2): amounts due on a tranche from its terms.
 *
 * Inputs are the tranche terms, the disbursements (actual, and planned for a forecast),
 * fees with their kind of calculation, and waivers and moratoria. The result is one
 * obligation per due date: principal, interest, fees, and what was waived. Everything is in
 * the tranche currency. Pure functions: no database, so they can be tested and used for
 * "what if" analysis (impact of new borrowing, sensitivity) exactly as for the register.
 *
 * Conventions
 *  - Due dates: the repayment dates (first repayment, then every `frequencyMonths`, for
 *    `instalments` dates), preceded by interest-only dates going back at the same interval
 *    while they fall after the first disbursement (the grace period).
 *  - Interest accrues day by day on the principal outstanding, at the tranche rate (FIXED),
 *    at each disbursement's own rate (DISBURSEMENT_RATE), or at the reference rate at the
 *    start of the period plus the margin (VARIABLE). The on-lent side adds its margin.
 *  - Principal: equal instalments, an annuity (level payments of principal and interest at
 *    the tranche rate) or a single bullet, on the total disbursed (actual and planned).
 *  - Moratoria defer principal (and interest, for MORATORIUM_ALL) to the first due date after
 *    the window; waivers cancel interest or fees falling due in the window.
 */
export type DayCount = "ACT_360" | "ACT_365" | "30_360";
export type Method = "EQUAL_PRINCIPAL" | "ANNUITY" | "BULLET";
export type InterestModel = "FIXED" | "DISBURSEMENT_RATE" | "VARIABLE" | "NONE";

export interface Terms {
  commitment: number;                 // net of additions and cancellations
  paymentType: "PRINCIPAL_AND_INTEREST" | "INTEREST_ONLY";
  interestModel: InterestModel;
  rate: number;                       // % a year (FIXED) or margin (VARIABLE)
  dayCount: DayCount;
  method: Method;
  firstRepayment: string;             // YYYY-MM-DD
  instalments: number;
  frequencyMonths: number;
  effectiveOn?: string | null;
  disbTo?: string | null;             // end of the disbursement period (commitment fee stops)
  margin?: number;                    // added for the on-lent side, % a year
}
export interface Disb { date: string; amount: number; rate?: number | null }
export interface Fee { name: string; charge: string; calculation: "FLAT" | "PCT_OF_COMMITMENT" | "PCT_UNDISBURSED_PA" | "PCT_OUTSTANDING_PA"; rate?: number | null; amount?: number | null }
export interface Relief { kind: "MORATORIUM_PRINCIPAL" | "MORATORIUM_ALL" | "WAIVER_INTEREST" | "WAIVER_FEES"; from: string; to: string }
export interface Due {
  periodFrom: string; periodTo: string; dueDate: string;
  principal: number; interest: number; fees: number; waived: number;
  feeLines: { name: string; amount: number }[]; notes: string[];
}

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const D = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
export function addMonths(date: string, n: number): string {
  const d = D(date), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return iso(d);
}
export const days = (a: string, b: string) => Math.round((D(b).getTime() - D(a).getTime()) / 86_400_000);
export function yearFraction(a: string, b: string, dc: DayCount) {
  if (b <= a) return 0;
  if (dc === "30_360") {
    const x = D(a), y = D(b);
    const d1 = Math.min(30, x.getUTCDate()), d2 = Math.min(30, y.getUTCDate());
    return ((y.getUTCFullYear() - x.getUTCFullYear()) * 360 + (y.getUTCMonth() - x.getUTCMonth()) * 30 + (d2 - d1)) / 360;
  }
  return days(a, b) / (dc === "ACT_365" ? 365 : 360);
}
const inWindow = (d: string, rs: Relief[], kinds: Relief["kind"][]) => rs.some(r => kinds.includes(r.kind) && d >= r.from && d <= r.to);

/** The due dates: interest-only dates during the grace period, then the repayment dates. */
export function dueDates(t: Terms, firstDisb: string | null): { date: string; repayment: boolean }[] {
  const out: { date: string; repayment: boolean }[] = [];
  const start = firstDisb ?? t.effectiveOn ?? null;
  if (start) {
    const grace: string[] = [];
    for (let k = 1; k < 200; k++) { const d = addMonths(t.firstRepayment, -k * t.frequencyMonths); if (d <= start) break; grace.unshift(d); }
    for (const d of grace) out.push({ date: d, repayment: false });
  }
  for (let k = 0; k < t.instalments; k++) out.push({ date: addMonths(t.firstRepayment, k * t.frequencyMonths), repayment: true });
  return out;
}

/** Principal to repay on each repayment date, before caps and moratoria. */
export function principalPlan(t: Terms, total: number): number[] {
  const n = t.instalments;
  if (t.paymentType === "INTEREST_ONLY" || total <= 0) return Array(n).fill(0);
  if (t.method === "BULLET") return Array.from({ length: n }, (_, i) => (i === n - 1 ? r2(total) : 0));
  if (t.method === "ANNUITY" && t.rate > 0) {
    const r = t.rate / 100 * t.frequencyMonths / 12;
    const pay = total * r / (1 - Math.pow(1 + r, -n));
    const out: number[] = []; let o = total;
    for (let i = 0; i < n; i++) { const p = i === n - 1 ? o : pay - o * r; out.push(r2(p)); o -= r2(p); }
    return out;
  }
  const each = r2(total / n), out = Array(n).fill(each);
  out[n - 1] = r2(total - each * (n - 1));
  return out;
}

/**
 * The schedule of a tranche (one side). `baseRate(date)` gives the reference rate of a
 * variable-rate tranche at a date (% a year).
 */
export function schedule(t: Terms, disbs: Disb[], fees: Fee[], reliefs: Relief[], baseRate?: (date: string) => number): Due[] {
  if (!t.firstRepayment || !t.instalments) return [];
  const ds = [...disbs].filter(d => d.amount > 0).sort((a, b) => a.date.localeCompare(b.date));
  const total = r2(ds.reduce((s, d) => s + d.amount, 0));
  const grid = dueDates(t, ds[0]?.date ?? null);
  const plan = principalPlan(t, total);
  const margin = t.margin ?? 0;
  // layers of principal outstanding (one per disbursement, for its own rate)
  const layers: { amount: number; rate: number }[] = [];
  let next = 0, disbursed = 0;
  const out: Due[] = [];
  let carryPrincipal = 0, carryInterest = 0;
  let prev = [ds[0]?.date, t.effectiveOn].filter(Boolean).sort()[0] ?? grid[0]?.date;
  // one-off charges at effectiveness
  const effective = t.effectiveOn ?? ds[0]?.date ?? grid[0]?.date;
  const once = fees.filter(f => f.calculation === "FLAT" || f.calculation === "PCT_OF_COMMITMENT");
  if (once.length && effective) {
    const lines = once.map(f => ({ name: f.name, amount: r2(f.calculation === "FLAT" ? Number(f.amount ?? 0) : t.commitment * Number(f.rate ?? 0) / 100) })).filter(l => l.amount > 0);
    const waived = inWindow(effective, reliefs, ["WAIVER_FEES"]);
    const sum = r2(lines.reduce((s, l) => s + l.amount, 0));
    if (sum > 0) out.push({ periodFrom: effective, periodTo: effective, dueDate: effective, principal: 0, interest: 0, fees: waived ? 0 : sum, waived: waived ? sum : 0,
      feeLines: waived ? [] : lines, notes: [waived ? "initial charges waived" : "initial charges at effectiveness"] });
  }
  let rep = 0;
  for (const g of grid) {
    const from = prev, to = g.date;
    const notes: string[] = [];
    // accrue interest and outstanding-based fees day-segment by day-segment
    let interest = 0, outFees: Record<string, number> = {}, undisbFees: Record<string, number> = {};
    let cursor = from;
    const rateNow = t.interestModel === "VARIABLE" ? (baseRate?.(from) ?? 0) + t.rate + margin : t.rate + margin;
    const accrue = (a: string, b: string) => {
      const yf = yearFraction(a, b, t.dayCount);
      if (yf <= 0) return;
      const outstanding = layers.reduce((s, l) => s + l.amount, 0);
      if (t.interestModel !== "NONE") {
        interest += t.interestModel === "DISBURSEMENT_RATE"
          ? layers.reduce((s, l) => s + l.amount * (l.rate + margin) / 100 * yf, 0)
          : outstanding * rateNow / 100 * yf;
      }
      for (const f of fees) {
        if (f.calculation === "PCT_OUTSTANDING_PA") outFees[f.name] = (outFees[f.name] ?? 0) + outstanding * Number(f.rate ?? 0) / 100 * yf;
        if (f.calculation === "PCT_UNDISBURSED_PA") {
          const end = t.disbTo && b > t.disbTo ? t.disbTo : b;
          if (end > a) undisbFees[f.name] = (undisbFees[f.name] ?? 0) + Math.max(0, t.commitment - disbursed) * Number(f.rate ?? 0) / 100 * yearFraction(a, end, t.dayCount);
        }
      }
    };
    while (next < ds.length && ds[next].date < to) {
      accrue(cursor, ds[next].date);
      cursor = ds[next].date;
      layers.push({ amount: ds[next].amount, rate: Number(ds[next].rate ?? t.rate) });
      disbursed += ds[next].amount;
      next++;
    }
    accrue(cursor, to);
    // principal due on a repayment date (capped at what is outstanding), moratoria deferring it
    let principal = 0;
    if (g.repayment) {
      principal = plan[rep++] + carryPrincipal; carryPrincipal = 0;
      const outstanding = r2(layers.reduce((s, l) => s + l.amount, 0));
      if (principal > outstanding) { carryPrincipal = r2(principal - outstanding); principal = outstanding; }
      if (rep === plan.length && carryPrincipal > 0) { notes.push(`${carryPrincipal} not yet disbursed – not scheduled`); carryPrincipal = 0; }
    }
    interest = r2(interest);
    if (inWindow(to, reliefs, ["MORATORIUM_PRINCIPAL", "MORATORIUM_ALL"]) && principal > 0) { carryPrincipal = r2(carryPrincipal + principal); notes.push(`principal ${principal} deferred (moratorium)`); principal = 0; }
    if (inWindow(to, reliefs, ["MORATORIUM_ALL"]) && interest > 0) { carryInterest = r2(carryInterest + interest); notes.push(`interest ${interest} deferred (moratorium)`); interest = 0; }
    else if (carryInterest > 0) { interest = r2(interest + carryInterest); notes.push(`includes deferred interest ${carryInterest}`); carryInterest = 0; }
    let waived = 0;
    if (inWindow(to, reliefs, ["WAIVER_INTEREST"]) && interest > 0) { waived += interest; notes.push(`interest ${interest} waived`); interest = 0; }
    let feeLines = [...Object.entries(outFees), ...Object.entries(undisbFees)].map(([name, a]) => ({ name, amount: r2(a) })).filter(l => l.amount > 0);
    if (inWindow(to, reliefs, ["WAIVER_FEES"]) && feeLines.length) { const w = r2(feeLines.reduce((s, l) => s + l.amount, 0)); waived += w; notes.push(`fees ${w} waived`); feeLines = []; }
    const feesTotal = r2(feeLines.reduce((s, l) => s + l.amount, 0));
    // repay layers pro rata
    if (principal > 0) {
      const outstanding = layers.reduce((s, l) => s + l.amount, 0);
      for (const l of layers) l.amount = l.amount - principal * (l.amount / outstanding);
    }
    if (principal > 0 || interest > 0 || feesTotal > 0 || waived > 0 || notes.length)
      out.push({ periodFrom: from, periodTo: to, dueDate: to, principal: r2(principal), interest, fees: feesTotal, waived: r2(waived), feeLines, notes });
    prev = to;
  }
  return out;
}

/** Present value of future flows at an annual discount rate (%), from a date. */
export function presentValue(flows: { date: string; amount: number }[], discountRate: number, asOf: string) {
  return r2(flows.reduce((s, f) => s + f.amount / Math.pow(1 + discountRate / 100, Math.max(0, days(asOf, f.date)) / 365), 0));
}

/** Grant element of a loan: (face value − present value of its debt service) / face value. */
export function grantElement(face: number, service: { date: string; amount: number }[], discountRate: number, asOf: string) {
  if (face <= 0) return 0;
  return Math.round((face - presentValue(service, discountRate, asOf)) / face * 10000) / 10000;
}

/** Average time to maturity (years) of principal falling due after a date. */
export function averageTimeToMaturity(principal: { date: string; amount: number }[], asOf: string) {
  const f = principal.filter(p => p.date > asOf && p.amount > 0);
  const tot = f.reduce((s, p) => s + p.amount, 0);
  return tot ? Math.round(f.reduce((s, p) => s + p.amount * days(asOf, p.date) / 365, 0) / tot * 100) / 100 : 0;
}
