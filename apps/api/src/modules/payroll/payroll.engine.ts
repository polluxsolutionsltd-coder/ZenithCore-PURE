/**
 * Payroll calculation for one employee and one period – no database, so it can be
 * tested on its own and run for hundreds of thousands of staff in one pass.
 *
 * Order: basic salary → earnings → gross; pensionable pay; deductions (those marked
 * pre-tax reduce taxable pay) → income tax on taxable pay → net; employer contributions.
 *
 * `factor` pro-rates a part month (days worked ÷ days in the month: joining, leaving, end of
 * contract): it scales the basic salary and every fixed amount; percentages follow the
 * scaled pay. One-off variations are paid as entered.
 */
export type Kind = "EARNING" | "DEDUCTION" | "EMPLOYER";
export type Method = "FIXED" | "PCT_BASIC" | "PCT_GROSS" | "PCT_PENSIONABLE" | "PER_EMPLOYEE";

export interface ElementDef {
  code: string; kind: Kind; method: Method; appliesToAll: boolean;
  taxable: boolean; pensionable: boolean; preTax: boolean; economic: string | null;
  amount: number | null; rate: number | null; cap: number | null; // the rate in force for the period
}
export interface Assignment { element: string; amount: number | null; rate: number | null; totalLimit: number | null; recovered: number }
export interface Variation { id: number; element: string; amount: number }
export interface TaxRule { exemption: number; brackets: { upTo: number | null; rate: number }[] }
export interface Item { element: string; kind: Kind; amount: number; variationId?: number }
export interface Pay { items: Item[]; basic: number; gross: number; taxable: number; tax: number; deductions: number; net: number; employer: number }

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Monthly income tax on taxable pay: progressive brackets above the exemption. */
export function incomeTax(taxable: number, rule: TaxRule | null): number {
  if (!rule) return 0;
  let rest = Math.max(0, taxable - rule.exemption), tax = 0, floor = 0;
  for (const b of rule.brackets) {
    if (rest <= 0) break;
    const width = b.upTo === null ? rest : Math.min(rest, b.upTo - floor);
    tax += width * b.rate;
    rest -= width;
    if (b.upTo !== null) floor = b.upTo;
  }
  return round2(tax);
}

export function computePay(fullBasic: number, defs: Map<string, ElementDef>, assigned: Assignment[], variations: Variation[], taxRule: TaxRule | null, factor = 1): Pay {
  const f = Math.min(1, Math.max(0, factor));
  const basic = round2(fullBasic * f);
  const mine = new Map<string, Assignment>();
  for (const a of assigned) if (defs.has(a.element)) mine.set(a.element, a);
  const applicable = [...defs.values()].filter(d => d.appliesToAll || mine.has(d.code));
  const items = new Map<string, Item>();
  const add = (d: ElementDef, amount: number, variationId?: number) => {
    amount = round2(amount);
    if (amount <= 0) return;
    const k = `${d.kind}:${d.code}`, prev = items.get(k);
    if (prev) { prev.amount = round2(prev.amount + amount); if (variationId) prev.variationId = variationId; }
    else items.set(k, { element: d.code, kind: d.kind, amount, ...(variationId ? { variationId } : {}) });
  };
  const base = { basic, gross: basic, pensionable: basic };
  const amountOf = (d: ElementDef) => {
    const a = mine.get(d.code);
    const rate = a?.rate ?? d.rate, fixed = a?.amount ?? d.amount;
    const f2 = d.kind === "DEDUCTION" && a?.totalLimit ? 1 : f; // a loan instalment is recovered in full
    let v = 0;
    switch (d.method) {
      case "FIXED": v = (fixed ?? 0) * f2; break;
      case "PER_EMPLOYEE": v = (a?.amount ?? 0) * f2; break;
      case "PCT_BASIC": v = base.basic * (rate ?? 0); break;
      case "PCT_GROSS": v = base.gross * (rate ?? 0); break;
      case "PCT_PENSIONABLE": v = base.pensionable * (rate ?? 0); break;
    }
    if (d.cap !== null && v > d.cap) v = d.cap;
    if (a?.totalLimit) v = Math.min(v, Math.max(0, a.totalLimit - a.recovered));
    return v;
  };
  const varsOf = (kind: Kind) => variations.filter(v => defs.get(v.element)?.kind === kind);

  // earnings
  for (const d of applicable.filter(d => d.kind === "EARNING")) add(d, amountOf(d));
  for (const v of varsOf("EARNING")) add(defs.get(v.element)!, v.amount, v.id);
  let gross = basic, taxable = basic, pensionable = basic;
  for (const it of items.values()) {
    const d = defs.get(it.element)!;
    gross += it.amount;
    if (d.taxable) taxable += it.amount;
    if (d.pensionable) pensionable += it.amount;
  }
  base.gross = round2(gross); base.pensionable = round2(pensionable);

  // deductions, then tax on what is left taxable
  for (const d of applicable.filter(d => d.kind === "DEDUCTION")) add(d, amountOf(d));
  for (const v of varsOf("DEDUCTION")) add(defs.get(v.element)!, v.amount, v.id);
  let deductions = 0;
  for (const it of items.values()) if (it.kind === "DEDUCTION") {
    deductions += it.amount;
    if (defs.get(it.element)!.preTax) taxable -= it.amount;
  }
  taxable = round2(Math.max(0, taxable));
  const tax = incomeTax(taxable, taxRule);

  // employer contributions
  for (const d of applicable.filter(d => d.kind === "EMPLOYER")) add(d, amountOf(d));
  for (const v of varsOf("EMPLOYER")) add(defs.get(v.element)!, v.amount, v.id);
  let employer = 0;
  for (const it of items.values()) if (it.kind === "EMPLOYER") employer += it.amount;

  const list: Item[] = [{ element: "BASIC", kind: "EARNING", amount: round2(basic) }, ...items.values()];
  if (tax > 0) list.push({ element: "TAX", kind: "DEDUCTION", amount: tax });
  deductions = round2(deductions);
  return { items: list, basic: round2(basic), gross: base.gross, taxable, tax, deductions, net: round2(base.gross - tax - deductions), employer: round2(employer) };
}
