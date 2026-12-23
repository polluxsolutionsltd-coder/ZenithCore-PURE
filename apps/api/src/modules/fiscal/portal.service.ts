/**
 * Stage 8 (FP 7.3.1, 7.3.2) – the Budget Transparency Portal's open data, with no sign-in:
 *   open data   approved budget, budget released and payments by any BC-CoA segment (ministry, economic
 *               category, function, programme, fund, governorate) and year; revenue by category, classification,
 *               governorate and month; payments by month – on screen and as CSV, XML or JSON
 *   regions     budget, payments and revenue by governorate, for the map
 *   IATI        externally financed activities (loans and grants from the debt and aid register) as an IATI 2.03
 *               activity file, with their incoming funds
 *   indicators  the results indicators of the project (M&E)
 * Only aggregates are published: no person, payee or account is named.
 */
import { db } from "../../db/index.js";
import { badRequest } from "../../lib/http.js";
import { analyse } from "./analytics.service.js";
import { computeIndicators } from "../indicators/indicators.service.js";

const PUBLIC: Record<string, { dims: string[]; measures: string[] }> = {
  budget: { dims: ["year", "ministry", "economic", "function", "programme", "fund", "governorate"], measures: ["original", "allotment", "released", "paid"] },
  revenue: { dims: ["year", "month", "category", "code", "governorate"], measures: ["collected", "refunds", "net"] },
  expenditure: { dims: ["year", "month", "economic", "ministry", "function", "governorate"], measures: ["paid"] },
};
const ANON = { id: 0, username: "public", role: "TREASURY_HQ", orgId: "PUBLIC", name: "public" } as any;

export async function openData(q: { dataset?: string; by?: string; by2?: string; year?: string; filters?: string }) {
  const ds = q.dataset ?? "budget", spec = PUBLIC[ds];
  if (!spec) throw badRequest("portal.unknown_dataset");
  const by = spec.dims.includes(q.by ?? "") ? q.by! : spec.dims[1];
  const by2 = spec.dims.includes(q.by2 ?? "") && q.by2 !== by ? q.by2 : undefined;
  let filters: Record<string, string[]> = {};
  try { filters = q.filters ? JSON.parse(q.filters) : {}; } catch { throw badRequest("analytics.invalid_filters"); }
  filters = Object.fromEntries(Object.entries(filters).filter(([k]) => spec.dims.includes(k)));
  if (q.year && spec.dims.includes("year")) filters.year = [String(q.year)];
  const x = await analyse(ANON, ds, { by, by2, measures: spec.measures.join(","), filters: JSON.stringify(filters) });
  const slicers = Object.fromEntries(Object.entries(x.slicers).filter(([k]) => spec.dims.includes(k)));
  return { dataset: ds, by, by2: by2 ?? null, measures: x.measures, filters, rows: x.rows, totals: x.totals, slicers, names: x.names, dims: spec.dims,
    updatedAt: new Date().toISOString(), licence: "CC BY 4.0", note: "Demonstration data (SAMPLE)" };
}

export async function regions(y?: string) {
  const year = Number(y ?? new Date().getFullYear());
  const f = JSON.stringify({ year: [String(year)] });
  const b = await analyse(ANON, "budget", { by: "governorate", measures: "allotment,paid", filters: f });
  const r = await analyse(ANON, "revenue", { by: "governorate", measures: "net", filters: f });
  const govs = (await db().query("SELECT code, name_en, name_ar, name_fr FROM governorates ORDER BY code")).rows;
  return { year, regions: govs.map((g: any) => {
    const x = b.rows.find((r: any) => r.governorate === g.code), v = r.rows.find((x: any) => x.governorate === g.code);
    return { ...g, budget: x?.allotment ?? 0, paid: x?.paid ?? 0, revenue: v?.net ?? 0 };
  }), note: "Demonstration data (SAMPLE)" };
}

const esc = (s: any) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** IATI 2.03 activity file of externally financed activities, reported by the Ministry of Finance as recipient. */
export async function iati() {
  const c = db();
  const acts = (await c.query(
    `SELECT i.id, i.borrower_no, i.kind, i.purpose, i.description, i.currency, i.amount::float8 AS amount, i.signed_on::text AS signed_on, i.effective_on::text AS effective_on, i.status,
            l.name AS lender, l.kind AS lender_kind, l.country
       FROM debt_instruments i LEFT JOIN debt_lenders l ON l.code = i.lender_code
      WHERE i.residency = 'EXTERNAL' AND i.kind IN ('BUDGET_LOAN','GRANT') ORDER BY i.borrower_no`)).rows;
  const now = new Date().toISOString().slice(0, 19);
  const out: string[] = [`<?xml version="1.0" encoding="UTF-8"?>`, `<iati-activities version="2.03" generated-datetime="${now}">`];
  for (const a of acts) {
    const tx = (await c.query(
      `SELECT d.value_date::text AS d, d.amount::float8 AS amount, d.currency FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id
        WHERE t.instrument_id = $1 AND d.record_type = 'ACTUAL' AND d.side = 'BORROWING' ORDER BY d.value_date`, [a.id])).rows;
    const status = a.status === "CLOSED" ? 4 : 2;
    out.push(`  <iati-activity last-updated-datetime="${now}" xml:lang="en" default-currency="${esc(a.currency)}">`,
      `    <iati-identifier>SY-MOF-${esc(a.borrower_no)}</iati-identifier>`,
      `    <reporting-org ref="SY-MOF" type="10" secondary-reporter="1"><narrative>Ministry of Finance, Syrian Arab Republic</narrative></reporting-org>`,
      `    <title><narrative>${esc(a.purpose)}</narrative></title>`,
      `    <description type="1"><narrative>${esc(a.description ?? a.purpose)}</narrative></description>`,
      `    <participating-org role="1" type="${a.lender_kind === "MULTILATERAL" ? 40 : a.lender_kind === "BILATERAL" ? 10 : 70}"><narrative>${esc(a.lender)}</narrative></participating-org>`,
      `    <participating-org role="4" type="10" ref="SY-MOF"><narrative>Ministry of Finance</narrative></participating-org>`,
      `    <activity-status code="${status}"/>`,
      ...(a.signed_on ? [`    <activity-date type="2" iso-date="${a.signed_on}"/>`] : []),
      `    <recipient-country code="SY" percentage="100"/>`,
      `    <default-finance-type code="${a.kind === "GRANT" ? 110 : 421}"/>`,
      `    <default-flow-type code="10"/>`,
      `    <default-aid-type code="${a.kind === "GRANT" ? "C01" : "C01"}" vocabulary="1"/>`,
      `    <budget type="1" status="2"><period-start iso-date="${a.effective_on ?? a.signed_on}"/><period-end iso-date="${a.effective_on ?? a.signed_on}"/><value currency="${esc(a.currency)}" value-date="${a.signed_on}">${a.amount.toFixed(2)}</value></budget>`,
      ...tx.map((t: any) => `    <transaction><transaction-type code="1"/><transaction-date iso-date="${t.d}"/><value currency="${esc(t.currency)}" value-date="${t.d}">${Number(t.amount).toFixed(2)}</value><provider-org><narrative>${esc(a.lender)}</narrative></provider-org></transaction>`),
      `  </iati-activity>`);
  }
  out.push(`</iati-activities>`);
  return out.join("\n");
}

export async function publicIndicators() {
  const all = await computeIndicators();
  return all.map((i: any) => ({ id: i.id, key: i.key, value: i.value, target: i.target, unit: i.unit, status: i.status }));
}
