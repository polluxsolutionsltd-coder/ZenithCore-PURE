/**
 * Stage 8 (FP 7.3.3) – built-in analytics: a dataset for each module, with dimensions to slice by and to filter
 * on (slicers) and measures to add up. One query returns the figures for up to two dimensions, the totals, and
 * the values each slicer can take with their names. Ministry and spending-unit users see their own data only.
 */
import { db, Db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { cofogCode } from "../gfs/gfs-codes.js";
import { ECONOMIC_CATEGORIES } from "../cash/reports.service.js";
import * as F from "./facts.js";
import { rateTable, sypSql } from "../currency/currency.service.js";
import { CENTRAL, scopeOf } from "./reports.service.js";

type Dataset = { base: string; dims: Record<string, string>; measures: Record<string, string>; roles: string[]; scope?: { ministry?: string; unit?: string } };

const DATASETS: Record<string, Dataset> = {
  budget: {
    base: `SELECT b.year::text AS year, b.ministry_id AS ministry, b.spending_unit_id AS unit, su.governorate, b.fund, substr(b.economic, 1, 2) AS economic, substr(b.functional, 1, 2) AS function, b.programme, b.currency,
                  {{SYP:b.allotment}} AS allotment, {{SYP:b.original_allotment}} AS original_allotment, {{SYP:COALESCE(b.released, b.allotment)}} AS released,
                  COALESCE((SELECT SUM(k.amount - commitment_consumed(k.id)) FROM commitments k WHERE k.budget_line_id = b.id AND k.status IN ('PENDING_VISA','ACTIVE')), 0) AS outstanding,
                  COALESCE((SELECT SUM(l.debit - l.credit) FROM ledger_entries l WHERE l.budget_line_id = b.id AND l.account LIKE 'EXP:%' AND l.source <> 'year_end'), 0) AS paid
             FROM budget_lines b JOIN orgs su ON su.id = b.spending_unit_id`,
    dims: { year: "year", ministry: "ministry", unit: "unit", governorate: "governorate", fund: "fund", economic: "economic", function: "function", programme: "programme", currency: "currency" },
    measures: { allotment: "SUM(allotment)", original: "SUM(original_allotment)", released: "SUM(released)", outstanding: "SUM(outstanding)", paid: "SUM(paid)", available: "SUM(released - outstanding - paid)" },
    roles: [...CENTRAL, "MINISTRY_APPROVER", "FIN_CONTROLLER", "SPENDING_UNIT"], scope: { ministry: "ministry", unit: "unit" },
  },
  revenue: {
    base: `SELECT extract(year FROM d)::text AS year, to_char(d, 'MM') AS month, code, substr(code, 1, 2) AS category, gov AS governorate, amount, central, local, refund FROM (${F.REVENUE_SQL}) x`,
    dims: { year: "year", month: "month", code: "code", category: "category", governorate: "governorate" },
    measures: { collected: "SUM(amount) FILTER (WHERE amount > 0 AND NOT refund)", refunds: "-SUM(amount) FILTER (WHERE amount < 0 OR refund)", net: "SUM(amount)", central: "SUM(central)", local: "SUM(local)" },
    roles: [...CENTRAL, "REVENUE_OFFICER"],
  },
  expenditure: {
    base: `SELECT extract(year FROM d)::text AS year, to_char(d, 'MM') AS month, substr(economic, 1, 2) AS economic, ministry_id AS ministry, spending_unit_id AS unit, gov AS governorate, substr(functional, 1, 2) AS function, programme, central, local
             FROM (${F.EXPENDITURE_SQL}) x`,
    dims: { year: "year", month: "month", economic: "economic", ministry: "ministry", unit: "unit", governorate: "governorate", function: "function", programme: "programme" },
    measures: { paid: "SUM(central + local)", central: "SUM(central)", local: "SUM(local)" },
    roles: [...CENTRAL, "MINISTRY_APPROVER", "FIN_CONTROLLER", "SPENDING_UNIT"], scope: { ministry: "ministry", unit: "unit" },
  },
  commitments: {
    base: `SELECT k.year::text AS year, to_char(k.created_at, 'MM') AS month, k.ministry_id AS ministry, k.spending_unit_id AS unit, k.status, substr(b.economic, 1, 2) AS economic, s.name AS supplier,
                  k.amount, CASE WHEN k.status IN ('PENDING_VISA','ACTIVE') THEN k.amount - commitment_consumed(k.id) ELSE 0 END AS outstanding
             FROM commitments k JOIN budget_lines b ON b.id = k.budget_line_id LEFT JOIN suppliers s ON s.id = k.supplier_id`,
    dims: { year: "year", month: "month", ministry: "ministry", unit: "unit", status: "status", economic: "economic", supplier: "supplier" },
    measures: { count: "COUNT(*)", amount: "SUM(amount)", outstanding: "SUM(outstanding)" },
    roles: [...CENTRAL, "MINISTRY_APPROVER", "FIN_CONTROLLER", "SPENDING_UNIT", "PROCUREMENT_OFFICER"], scope: { ministry: "ministry", unit: "unit" },
  },
  procurement: {
    base: `SELECT p.year::text AS year, p.ministry_id AS ministry, p.spending_unit_id AS unit, p.method, p.status, p.estimate,
                  (SELECT COUNT(*) FROM bids x WHERE x.procurement_id = p.id) AS bids FROM procurements p`,
    dims: { year: "year", ministry: "ministry", unit: "unit", method: "method", status: "status" },
    measures: { count: "COUNT(*)", estimate: "SUM(estimate)", bids: "SUM(bids)" },
    roles: [...CENTRAL, "MINISTRY_APPROVER", "SPENDING_UNIT", "PROCUREMENT_OFFICER"], scope: { ministry: "ministry", unit: "unit" },
  },
  contracts: {
    base: `SELECT extract(year FROM ct.signed_on)::text AS year, ct.ministry_id AS ministry, ct.spending_unit_id AS unit, ct.status, ct.kind, COALESCE(ct.funding_type, '-') AS funding_type, s.name AS supplier,
                  ct.original_amount + COALESCE((SELECT SUM(v.amount_change) FROM contract_variations v WHERE v.contract_id = ct.id AND v.status = 'APPROVED'), 0) AS value,
                  COALESCE((SELECT SUM(cp.net) FROM contract_payments cp JOIN documents d ON d.id = cp.document_id WHERE cp.contract_id = ct.id
                              AND EXISTS (SELECT 1 FROM payment_orders po WHERE po.document_id = d.id AND po.status = 'SETTLED')), 0) + COALESCE(ct.paid_before, 0) AS paid
             FROM contracts ct JOIN suppliers s ON s.id = ct.supplier_id`,
    dims: { year: "year", ministry: "ministry", unit: "unit", status: "status", kind: "kind", funding_type: "funding_type", supplier: "supplier" },
    measures: { count: "COUNT(*)", value: "SUM(value)", paid: "SUM(paid)", outstanding: "SUM(value - paid)" },
    roles: [...CENTRAL, "MINISTRY_APPROVER", "SPENDING_UNIT", "PROCUREMENT_OFFICER"], scope: { ministry: "ministry", unit: "unit" },
  },
  payroll: {
    base: `SELECT substr(r.period, 1, 4) AS year, r.period, r.ministry_id AS ministry, r.status, r.employees, r.total_gross, r.total_net, r.total_tax, r.total_deductions, r.total_employer FROM payroll_runs r`,
    dims: { year: "year", period: "period", ministry: "ministry", status: "status" },
    measures: { runs: "COUNT(*)", employees: "SUM(employees)", gross: "SUM(total_gross)", net: "SUM(total_net)", tax: "SUM(total_tax)", deductions: "SUM(total_deductions)", employer: "SUM(total_employer)" },
    roles: [...CENTRAL, "HR_OFFICER", "MINISTRY_APPROVER"], scope: { ministry: "ministry" },
  },
  staff: {
    base: `SELECT e.ministry_id AS ministry, e.spending_unit_id AS unit, COALESCE(e.governorate, '-') AS governorate, COALESCE(e.grade, '-') AS grade, COALESCE(e.gender, '-') AS gender,
                  COALESCE(e.employment_type, '-') AS employment_type, CASE WHEN e.active THEN 'ACTIVE' ELSE 'INACTIVE' END AS status, e.monthly_gross, e.monthly_net FROM payroll_employees e WHERE e.archived_at IS NULL`,
    dims: { ministry: "ministry", unit: "unit", governorate: "governorate", grade: "grade", gender: "gender", employment_type: "employment_type", status: "status" },
    measures: { headcount: "COUNT(*)", gross: "SUM(monthly_gross)", net: "SUM(monthly_net)" },
    roles: [...CENTRAL, "HR_OFFICER", "MINISTRY_APPROVER"], scope: { ministry: "ministry", unit: "unit" },
  },
  pensions: {
    base: `SELECT p.kind, p.status, COALESCE(p.pay_method, '-') AS pay_method, substr(p.start_period, 1, 4) AS since FROM pensioners p`,
    dims: { kind: "kind", status: "status", pay_method: "pay_method", since: "since" },
    measures: { pensioners: "COUNT(*)" },
    roles: [...CENTRAL, "PENSION_OFFICER"],
  },
  debt: {
    base: `SELECT i.kind, COALESCE(i.lender_code, '-') AS lender, COALESCE(i.residency, '-') AS residency, i.currency, COALESCE(i.term, '-') AS term, i.status, i.amount_syp,
                  COALESCE((SELECT SUM(d.amount_syp) FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id WHERE t.instrument_id = i.id AND d.record_type = 'ACTUAL'), 0) AS disbursed
             FROM debt_instruments i`,
    dims: { kind: "kind", lender: "lender", residency: "residency", currency: "currency", term: "term", status: "status" },
    measures: { count: "COUNT(*)", committed: "SUM(amount_syp)", disbursed: "SUM(disbursed)" },
    roles: [...CENTRAL, "DEBT_OFFICER"],
  },
  assets: {
    base: `SELECT a.class, a.ministry_id AS ministry, a.unit_id AS unit, a.status, extract(year FROM a.acquired_on)::text AS acquired, a.cost FROM assets a`,
    dims: { class: "class", ministry: "ministry", unit: "unit", status: "status", acquired: "acquired" },
    measures: { count: "COUNT(*)", cost: "SUM(cost)" },
    roles: [...CENTRAL, "STORES_OFFICER", "MINISTRY_APPROVER"], scope: { ministry: "ministry", unit: "unit" },
  },
  cash: {
    base: `SELECT b.year::text AS year, lpad(p.month::text, 2, '0') AS month, b.ministry_id AS ministry, substr(b.economic, 1, 2) AS economic, p.funds, p.cash FROM expenditure_plans p JOIN budget_lines b ON b.id = p.budget_line_id`,
    dims: { year: "year", month: "month", ministry: "ministry", economic: "economic" },
    measures: { funds: "SUM(funds)", cash: "SUM(cash)" },
    roles: [...CENTRAL, "MINISTRY_APPROVER"], scope: { ministry: "ministry" },
  },
};

export function datasets(u: AuthUser) {
  return Object.entries(DATASETS).filter(([, d]) => d.roles.includes(u.role)).map(([k, d]) => ({ key: k, dims: Object.keys(d.dims), measures: Object.keys(d.measures) }));
}

/** Names of dimension values (ministries and units, governorates, codes, categories, functions). */
async function labels(c: Db, dim: string, values: string[]) {
  const out: Record<string, { en: string; ar: string; fr: string }> = {};
  const put = (k: string, en: string, ar: string, fr: string) => { out[k] = { en, ar, fr }; };
  if (["ministry", "unit"].includes(dim)) for (const r of (await c.query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE id = ANY($1::text[])", [values])).rows) put(r.id, r.name_en, r.name_ar, r.name_fr);
  if (dim === "governorate") for (const r of (await c.query("SELECT code, name_en, name_ar, name_fr FROM governorates WHERE code = ANY($1::text[])", [values])).rows) put(r.code, r.name_en, r.name_ar, r.name_fr);
  if (dim === "code") for (const r of (await c.query("SELECT code, name_en, name_ar, name_fr FROM revenue_codes WHERE code = ANY($1::text[])", [values])).rows) put(r.code, r.name_en, r.name_ar, r.name_fr);
  if (dim === "programme") for (const r of (await c.query("SELECT code, name_en, name_ar, name_fr FROM bc_codes WHERE segment = 'PROGRAMME' AND code = ANY($1::text[])", [values])).rows) put(r.code, r.name_en, r.name_ar, r.name_fr);
  if (dim === "fund") for (const r of (await c.query("SELECT code, name_en, name_ar, name_fr FROM bc_codes WHERE segment = 'FUND' AND code = ANY($1::text[])", [values])).rows) put(r.code, r.name_en, r.name_ar, r.name_fr);
  if (dim === "economic") for (const v of values) { const n = ECONOMIC_CATEGORIES[v]; if (n) put(v, ...n); }
  if (dim === "category") { const cats = await F.revenueCategories(c); for (const v of values) if (cats[v]) put(v, cats[v].name_en, cats[v].name_ar, cats[v].name_fr); }
  if (dim === "function") for (const v of values) { const n = cofogCode(v); if (n) put(v, n.en, n.ar, n.fr); }
  return out;
}

export async function analyse(u: AuthUser, key: string, q: { by?: string; by2?: string; measures?: string; filters?: string }) {
  let d = DATASETS[key];
  if (!d) throw badRequest("analytics.unknown_dataset");
  if (!d.roles.includes(u.role)) throw forbidden();
  const by = q.by && d.dims[q.by] ? q.by : Object.keys(d.dims)[0];
  const by2 = q.by2 && d.dims[q.by2] && q.by2 !== by ? q.by2 : null;
  const measures = (q.measures ?? "").split(",").filter(m => d.measures[m]);
  const ms = measures.length ? measures : Object.keys(d.measures);
  let filters: Record<string, string[]> = {};
  try { filters = q.filters ? JSON.parse(q.filters) : {}; } catch { throw badRequest("analytics.invalid_filters"); }
  const c = db(), sc = await scopeOf(c, u);
  const where: string[] = [], vals: any[] = [];
  for (const [k, v] of Object.entries(filters)) {
    if (!d.dims[k] || !Array.isArray(v) || !v.length) continue;
    vals.push(v.map(String)); where.push(`${d.dims[k]}::text = ANY($${vals.length}::text[])`);
  }
  if (sc.ministry) { if (!d.scope?.ministry) throw forbidden(); vals.push(sc.ministry); where.push(`${d.scope.ministry} = $${vals.length}`); }
  if (sc.unit) { if (!d.scope?.unit) throw forbidden(); vals.push(sc.unit); where.push(`${d.scope.unit} = $${vals.length}`); }
  const W = where.length ? `WHERE ${where.join(" AND ")}` : "";
  // amounts in foreign currency are shown in pounds at the rate of the day
  const rates = await rateTable(c);
  d = { ...d, base: d.base.replace(/\{\{SYP:([^}]+)\}\}/g, (_, e) => sypSql(e, "b.currency", rates)) };
  const groups = [by, ...(by2 ? [by2] : [])];
  const rows = (await c.query(
    `SELECT ${groups.map(g => `COALESCE(${d.dims[g]}::text, '-') AS "${g}"`).join(", ")}, ${ms.map(m => `COALESCE(${d.measures[m]}, 0)::float8 AS "${m}"`).join(", ")}
       FROM (${d.base}) x ${W} GROUP BY ${groups.map((_, i) => i + 1).join(", ")} ORDER BY ${groups.map((_, i) => i + 1).join(", ")} LIMIT 2000`, vals)).rows
    .map((r: any) => ({ ...r, ...Object.fromEntries(ms.map(m => [m, F.money(r[m])])) }));
  const totals = Object.fromEntries(ms.map(m => [m, F.money(rows.reduce((s: number, r: any) => s + r[m], 0))]));
  // slicer values: every value each dimension takes within the user's scope (other filters not applied)
  const sv: any[] = [], sw: string[] = [];
  if (sc.ministry) { sv.push(sc.ministry); sw.push(`${d.scope!.ministry} = $${sv.length}`); }
  if (sc.unit) { sv.push(sc.unit); sw.push(`${d.scope!.unit} = $${sv.length}`); }
  const slicers: Record<string, any[]> = {}, names: Record<string, any> = {};
  for (const [k, e] of Object.entries(d.dims)) {
    const vs = (await c.query(`SELECT DISTINCT COALESCE(${e}::text, '-') AS v FROM (${d.base}) x ${sw.length ? `WHERE ${sw.join(" AND ")}` : ""} ORDER BY 1 LIMIT 300`, sv)).rows.map((r: any) => r.v);
    slicers[k] = vs; names[k] = await labels(c, k, vs);
  }
  return { dataset: key, by, by2, measures: ms, filters, rows, totals, slicers, names };
}
