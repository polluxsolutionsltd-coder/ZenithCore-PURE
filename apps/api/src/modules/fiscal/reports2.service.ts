/**
 * Stage 8 (FP 7.2) – funds, commitments, vendor and contract reports.
 *
 *   warrant_listing          a Treasury warrant, sub-warrant or sub-sub-warrant with its lines (or the year's list)
 *   funds_movement           per spending unit and line: allocations by type and commitments before the month, in it
 *                            and year to date; and the commitment summary (allocation, commitments, outstanding, balance)
 *   period_commitments       per spending unit and line, for a period: year-to-date allocation, commitments in the
 *                            period, balance – and the allocation by each sub-warrant
 *   outstanding_summary      commitments, payments and outstanding by line, with sub-totals by programme and institution
 *                            and the total for the region
 *   payables_summary         per spending unit: planned, accepted and outstanding commitments by line
 *   funds_position           progressive allocation by type, commitments and funds balance by line
 *   subwarrant_distribution  a sub-warrant's lines, further allocated by sub-sub-warrants, and the balance
 *   warrant_distribution     a Treasury warrant's lines, further allocated by sub-warrants, and the balance
 *   vendor_listing           vendors by number range: name, address and details
 *   vendor_history           vendors by number range: commitments, contracts, invoices and payments
 *   contracted_funds         "yearly" contracts by budget organisation in registration order: the funds they require
 *   contract_summary         contracts executed by each spending unit
 *   plan_balance             per spending unit: the financial plan's free balance by line, with the contracts
 *                            reserved and the sub-warrants issued
 */
import { Db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden, notFound } from "../../lib/http.js";
import * as F from "./facts.js";
import type { Report, Row, Col } from "./reports.service.js";

const money = F.money;
const T = (key: string, type: Col["type"] = "money"): Col => ({ key, type });
type P = Record<string, string | undefined>;

async function scope(c: Db, u: AuthUser) {
  const { scopeOf } = await import("./reports.service.js");
  return scopeOf(c, u);
}
const yearOf = (p: P) => { const y = Number(p.year ?? new Date().getFullYear()); if (!Number.isInteger(y) || y < 2000 || y > 2100) throw badRequest("fiscal.invalid_month"); return y; };

/** The spending unit a report is for: the user's own, or the one asked for within the user's ministry. */
async function unitParam(c: Db, u: AuthUser, p: P) {
  const sc = await scope(c, u);
  const unit = sc.unit ?? p.unit;
  if (!unit) throw badRequest("fiscal.unit_required");
  const o = (await c.query("SELECT id, parent_id, name_en, name_ar, name_fr, governorate FROM orgs WHERE id = $1", [unit])).rows[0];
  if (!o) throw badRequest("fiscal.unit_required");
  if (sc.ministry && o.parent_id !== sc.ministry) throw forbidden();
  return o;
}
async function linesOfUnit(c: Db, unit: string, year: number) {
  return (await c.query(
    `SELECT b.id, b.economic, b.programme, b.fund, b.functional, b.allotment::float8 AS allotment, b.released::float8 AS released, b.name_en, b.name_ar, b.name_fr
       FROM budget_lines b WHERE b.spending_unit_id = $1 AND b.year = $2 ORDER BY b.programme, b.economic`, [unit, year])).rows;
}
const nm = (r: any) => ({ name_en: r.name_en, name_ar: r.name_ar, name_fr: r.name_fr });
const total = (rows: Row[], keys: string[], extra: Row = {}): Row => ({ _kind: "total", ...extra, ...Object.fromEntries(keys.map(k => [k, money(rows.filter(r => !r._kind).reduce((s, r) => s + Number(r[k] ?? 0), 0))])) });

export async function funds(c: Db, u: AuthUser, report: string, p: P): Promise<Report> {
  switch (report) {
    case "warrant_listing": return warrantListing(c, u, p);
    case "funds_movement": return fundsMovement(c, u, p);
    case "period_commitments": return periodCommitments(c, u, p);
    case "outstanding_summary": return outstandingSummary(c, u, p);
    case "payables_summary": return payablesSummary(c, u, p);
    case "funds_position": return fundsPosition(c, u, p);
    case "subwarrant_distribution": return subwarrantDistribution(c, u, p);
    case "warrant_distribution": return warrantDistribution(c, u, p);
    case "vendor_listing": return vendorListing(c, p);
    case "vendor_history": return vendorHistory(c, u, p);
    case "contracted_funds": return contractedFunds(c, u, p);
    case "contract_summary": return contractSummary(c, u, p);
    case "plan_balance": return planBalance(c, u, p);
  }
  throw badRequest("fiscal.unknown_report");
}

/* ---------------- warrants ---------------- */

async function warrantListing(c: Db, u: AuthUser, p: P): Promise<Report> {
  const year = yearOf(p), sc = await scope(c, u), ref = (p.ref ?? "").trim();
  const level = ["warrant", "sub", "subsub"].includes(p.level ?? "") ? p.level! : "warrant";
  if (!ref) {
    const rows = level === "warrant"
      ? (await c.query(`SELECT w.ref, w.kind, w.status, w.quarter AS period, w.decided_at::date::text AS date, o.name_en, o.name_ar, o.name_fr, (SELECT SUM(amount) FROM warrant_lines WHERE warrant_id = w.id)::float8 AS amount
                          FROM warrants w JOIN orgs o ON o.id = w.ministry_id WHERE w.year = $1 AND ($2::text IS NULL OR w.ministry_id = $2) ORDER BY w.ref`, [year, sc.ministry])).rows
      : (await c.query(`SELECT s.ref, s.kind, s.status, s.month AS period, s.decided_at::date::text AS date, r.name_en, r.name_ar, r.name_fr,
                               (SELECT SUM(CASE WHEN s.kind = 'OFFSET' THEN GREATEST(amount, 0) ELSE amount END) FROM sub_warrant_lines WHERE sub_warrant_id = s.id)::float8 AS amount
                          FROM sub_warrants s JOIN orgs r ON r.id = s.recipient_id JOIN orgs i ON i.id = s.issuer_id
                         WHERE s.year = $1 AND s.tier = $2 AND ($3::text IS NULL OR i.id = $3 OR i.parent_id = $3) AND ($4::text IS NULL OR s.issuer_id = $4 OR s.recipient_id = $4) ORDER BY s.ref`,
                        [year, level === "sub" ? 2 : 3, sc.ministry, sc.unit])).rows;
    return { report: "warrant_listing", params: { year, level }, sections: [{ key: `list_${level}`, columns: [T("ref", "code"), T("kind", "text"), T("status", "text"), T("period", "num"), T("date", "date"), T("name", "text"), T("amount")],
      rows: [...rows.map((r: any) => ({ ...r, amount: money(r.amount ?? 0) })), total(rows, ["amount"])] }] };
  }
  const w = level === "warrant"
    ? (await c.query("SELECT w.*, w.decided_at::date::text AS date, o.name_en, o.name_ar, o.name_fr, o.id AS org FROM warrants w JOIN orgs o ON o.id = w.ministry_id WHERE w.ref = $1", [ref])).rows[0]
    : (await c.query("SELECT s.*, s.decided_at::date::text AS date, r.name_en, r.name_ar, r.name_fr, i.parent_id AS issuer_parent FROM sub_warrants s JOIN orgs r ON r.id = s.recipient_id JOIN orgs i ON i.id = s.issuer_id WHERE s.ref = $1", [ref])).rows[0];
  if (!w) throw notFound("fiscal.unknown_ref");
  if (sc.ministry && ![w.ministry_id, w.issuer_id, w.issuer_parent].includes(sc.ministry)) throw forbidden();
  if (sc.unit && ![w.issuer_id, w.recipient_id].includes(sc.unit)) throw forbidden();
  const lines = (await c.query(
    `SELECT b.id AS code, b.economic, b.programme, b.fund, b.name_en, b.name_ar, b.name_fr, x.amount::float8 AS amount, su.name_en AS unit_en
       FROM ${level === "warrant" ? "warrant_lines x" : "sub_warrant_lines x"} JOIN budget_lines b ON b.id = x.budget_line_id JOIN orgs su ON su.id = b.spending_unit_id
      WHERE x.${level === "warrant" ? "warrant_id" : "sub_warrant_id"} = $1 ORDER BY b.programme, b.economic`, [w.id])).rows;
  return { report: "warrant_listing", params: { year, level, ref, kind: w.kind, status: w.status, date: w.date, to: { name_en: w.name_en, name_ar: w.name_ar, name_fr: w.name_fr } },
    sections: [{ key: `detail_${level}`, columns: [T("code", "code"), T("programme", "code"), T("economic", "code"), T("name", "text"), T("amount")],
      rows: [...lines.map((l: any) => ({ ...l, amount: money(l.amount) })), total(lines, ["amount"])] }] };
}

/* ---------------- funds and commitments ---------------- */

async function fundsMovement(c: Db, u: AuthUser, p: P): Promise<Report> {
  const o = await unitParam(c, u, p);
  const year = yearOf(p), month = Number(p.month ?? new Date().getMonth() + 1);
  if (!(month >= 1 && month <= 12)) throw badRequest("fiscal.invalid_month");
  const y0 = `${year}-01-01`, m0 = `${year}-${F.pad2(month)}-01`, mEnd = F.monthEnd(year, month), before = F.addDays(m0, -1);
  const aB = await F.allocations(c, year, y0, before), aM = await F.allocations(c, year, m0, mEnd);
  const cB = await F.commitmentsByLine(c, year, y0, before), cM = await F.commitmentsByLine(c, year, m0, mEnd), cY = await F.commitmentsByLine(c, year, y0, mEnd);
  const lines = await linesOfUnit(c, o.id, year);
  const rows: Row[] = [], summary: Row[] = [];
  for (const l of lines) {
    const b = F.allocOf(aB, l.id), m = F.allocOf(aM, l.id);
    const r = { code: l.id, economic: l.economic, ...nm(l),
      auth_before: b.auth, rec_before: b.rec, off_before: b.off, auth_month: m.auth, rec_month: m.rec, off_month: m.off,
      alloc_ytd: money(b.net + m.net), com_before: cB.get(l.id)?.made ?? 0, com_month: cM.get(l.id)?.made ?? 0, com_ytd: cY.get(l.id)?.made ?? 0 };
    rows.push(r);
    const out = cY.get(l.id)?.outstanding ?? 0;
    summary.push({ code: l.id, economic: l.economic, ...nm(l), alloc_ytd: r.alloc_ytd, com_ytd: r.com_ytd, outstanding: out, balance: money(r.alloc_ytd - r.com_ytd) });
  }
  const k1 = ["auth_before", "rec_before", "off_before", "auth_month", "rec_month", "off_month", "alloc_ytd", "com_before", "com_month", "com_ytd"], k2 = ["alloc_ytd", "com_ytd", "outstanding", "balance"];
  return { report: "funds_movement", params: { year, month, unit: o.id, unitName: nm(o) }, sections: [
    { key: "funds_movement", columns: [T("code", "code"), T("name", "text"), ...k1.map(k => T(k))], rows: [...rows, total(rows, k1)] },
    { key: "commitment_summary", columns: [T("code", "code"), T("name", "text"), ...k2.map(k => T(k))], rows: [...summary, total(summary, k2)] }] };
}

async function periodCommitments(c: Db, u: AuthUser, p: P): Promise<Report> {
  const o = await unitParam(c, u, p);
  const from = F.isDate(p.from) ? p.from! : `${new Date().getFullYear()}-01-01`, to = F.isDate(p.to) ? p.to! : F.today();
  if (from > to || from.slice(0, 4) !== to.slice(0, 4)) throw badRequest("fiscal.invalid_period");
  const year = Number(from.slice(0, 4));
  const alloc = await F.allocations(c, year, `${year}-01-01`, to), com = await F.commitmentsByLine(c, year, from, to), comYtd = await F.commitmentsByLine(c, year, `${year}-01-01`, to);
  const lines = await linesOfUnit(c, o.id, year);
  const rows: Row[] = lines.map((l: any) => {
    const a = F.allocOf(alloc, l.id);
    return { code: l.id, economic: l.economic, ...nm(l), alloc_ytd: a.net, com_period: com.get(l.id)?.made ?? 0, com_ytd: comYtd.get(l.id)?.made ?? 0, balance: money(a.net - (comYtd.get(l.id)?.made ?? 0)) };
  });
  const bySw = (await c.query(
    `SELECT s.ref, s.kind, s.decided_at::date::text AS date, b.id AS code, b.name_en, b.name_ar, b.name_fr, x.amount::float8 AS amount
       FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id JOIN budget_lines b ON b.id = x.budget_line_id
      WHERE s.status = 'APPROVED' AND ((s.tier = 2 AND s.recipient_id = $1) OR (s.tier = 3 AND s.issuer_id = $1)) AND s.decided_at::date <= $2 AND b.year = $3 ORDER BY s.ref, b.id`, [o.id, to, year])).rows
    .map((r: any) => ({ ...r, amount: r.kind === "WITHDRAWAL" ? -r.amount : r.amount }));
  const swRows: Row[] = [];
  for (const ref of [...new Set(bySw.map((r: any) => r.ref))]) {
    const xs = bySw.filter((r: any) => r.ref === ref);
    swRows.push({ _kind: "group", code: ref, kind: xs[0].kind, date: xs[0].date }, ...xs.map(({ ref: _, ...r }: any) => r), { _kind: "subtotal", code: ref, amount: money(xs.reduce((s: number, r: any) => s + r.amount, 0)) });
  }
  const k = ["alloc_ytd", "com_period", "com_ytd", "balance"];
  return { report: "period_commitments", params: { from, to, unit: o.id, unitName: nm(o) }, sections: [
    { key: "period_commitments", columns: [T("code", "code"), T("name", "text"), ...k.map(x => T(x))], rows: [...rows, total(rows, k)] },
    { key: "by_subwarrant", columns: [T("code", "code"), T("name", "text"), T("amount")], rows: swRows }] };
}

async function outstandingSummary(c: Db, u: AuthUser, p: P): Promise<Report> {
  const year = yearOf(p), sc = await scope(c, u);
  const gov = p.governorate || null;
  const lines = (await c.query(
    `SELECT b.id, b.ministry_id, b.programme, b.economic, b.name_en, b.name_ar, b.name_fr, mo.name_en AS m_en, mo.name_ar AS m_ar, mo.name_fr AS m_fr,
            pg.name_en AS p_en, pg.name_ar AS p_ar, pg.name_fr AS p_fr, pg.parent_code
       FROM budget_lines b JOIN orgs mo ON mo.id = b.ministry_id JOIN orgs su ON su.id = b.spending_unit_id LEFT JOIN bc_codes pg ON pg.segment = 'PROGRAMME' AND pg.code = b.programme
      WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) AND ($3::text IS NULL OR b.spending_unit_id = $3) AND ($4::text IS NULL OR su.governorate = $4)
      ORDER BY b.economic`, [year, sc.ministry, sc.unit, gov])).rows;
  const com = (await c.query(
    `SELECT k.budget_line_id AS line, SUM(k.amount)::float8 AS committed, SUM(k.amount - commitment_consumed(k.id)) FILTER (WHERE k.status IN ('PENDING_VISA','ACTIVE'))::float8 AS outstanding
       FROM commitments k JOIN budget_lines b ON b.id = k.budget_line_id WHERE b.year = $1 AND k.status NOT IN ('CANCELLED','REFUSED') GROUP BY 1`, [year])).rows;
  const paid = await F.paidByLine(c, `${year}-01-01`, `${year}-12-31`);
  const rows: Row[] = lines.map((l: any) => {
    const k = com.find((x: any) => x.line === l.id);
    return { code: l.id, economic: l.economic, ...nm(l), l, committed: money(k?.committed ?? 0), paid: paid.get(l.id) ?? 0, outstanding: money(k?.outstanding ?? 0) };
  });
  const { grouped } = await import("./reports.service.js");
  const keys = ["committed", "paid", "outstanding"];
  const levels: any[] = [
    (r: Row) => ({ key: r.l.ministry_id, label: { code: r.l.ministry_id, name_en: r.l.m_en, name_ar: r.l.m_ar, name_fr: r.l.m_fr, level: "institution" } }),
    (r: Row) => ({ key: r.l.parent_code ?? r.l.programme, label: { code: r.l.parent_code ?? r.l.programme, name_en: r.l.p_en, name_ar: r.l.p_ar, name_fr: r.l.p_fr, level: "programme" } }),
  ];
  if (lines.some((l: any) => l.parent_code)) levels.push((r: Row) => ({ key: r.l.programme, label: { code: r.l.programme, name_en: r.l.p_en, name_ar: r.l.p_ar, name_fr: r.l.p_fr, level: "subprogramme" } }));
  const g = grouped(rows, levels, keys).map(({ l, ...r }) => r);
  const last = g[g.length - 1]; if (last?._kind === "total") last.label = gov ? `region:${gov}` : "all";
  return { report: "outstanding_summary", params: { year, governorate: gov }, sections: [{ key: "outstanding_summary", columns: [T("code", "code"), T("name", "text"), ...keys.map(k => T(k))], rows: g }] };
}

async function payablesSummary(c: Db, u: AuthUser, p: P): Promise<Report> {
  const o = await unitParam(c, u, p), year = yearOf(p);
  const lines = await linesOfUnit(c, o.id, year);
  const req = new Map((await c.query(
    `SELECT budget_line_id AS line, SUM(amount)::float8 AS n FROM requisitions WHERE spending_unit_id = $1 AND year = $2 AND status = 'AWAITING_FUNDS' GROUP BY 1`, [o.id, year])).rows.map((r: any) => [r.line, money(r.n)]));
  const com = await F.commitmentsByLine(c, year, `${year}-01-01`, `${year}-12-31`);
  const rows: Row[] = lines.map((l: any) => {
    const k = com.get(l.id);
    return { code: l.id, economic: l.economic, ...nm(l), planned: money((req.get(l.id) ?? 0) + (k?.pending ?? 0)), accepted: k?.accepted ?? 0, outstanding: k?.outstanding ?? 0 };
  });
  const keys = ["planned", "accepted", "outstanding"];
  return { report: "payables_summary", params: { year, unit: o.id, unitName: nm(o) }, sections: [{ key: "payables_summary", columns: [T("code", "code"), T("name", "text"), ...keys.map(k => T(k))], rows: [...rows, total(rows, keys)] }] };
}

async function fundsPosition(c: Db, u: AuthUser, p: P): Promise<Report> {
  const year = yearOf(p), sc = await scope(c, u);
  const asOf = F.isDate(p.date) ? p.date! : F.today();
  const unit = sc.unit ?? (p.unit || null), ministry = sc.ministry ?? (p.ministry || null);
  const lines = (await c.query(
    `SELECT b.id, b.economic, b.spending_unit_id, b.name_en, b.name_ar, b.name_fr, su.name_en AS u_en, su.name_ar AS u_ar, su.name_fr AS u_fr
       FROM budget_lines b JOIN orgs su ON su.id = b.spending_unit_id WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) AND ($3::text IS NULL OR b.spending_unit_id = $3)
      ORDER BY b.spending_unit_id, b.economic`, [year, ministry, unit])).rows;
  const alloc = await F.allocations(c, year, `${year}-01-01`, asOf), com = await F.commitmentsByLine(c, year, `${year}-01-01`, asOf);
  const rows: Row[] = lines.map((l: any) => {
    const a = F.allocOf(alloc, l.id), k = com.get(l.id)?.made ?? 0;
    return { code: l.id, economic: l.economic, ...nm(l), l, authorized: a.auth, recovered: a.rec, offset: a.off, allocation: a.net, committed: k, balance: money(a.net - k) };
  });
  const { grouped } = await import("./reports.service.js");
  const keys = ["authorized", "recovered", "offset", "allocation", "committed", "balance"];
  return { report: "funds_position", params: { year, date: asOf }, sections: [{ key: "funds_position", columns: [T("code", "code"), T("name", "text"), ...keys.map(k => T(k))],
    rows: grouped(rows, [r => ({ key: r.l.spending_unit_id, label: { code: r.l.spending_unit_id, name_en: r.l.u_en, name_ar: r.l.u_ar, name_fr: r.l.u_fr } })], keys).map(({ l, ...r }) => r) }] };
}

async function subwarrantDistribution(c: Db, u: AuthUser, p: P): Promise<Report> {
  const ref = (p.ref ?? "").trim();
  const s = (await c.query("SELECT s.*, i.parent_id AS issuer_parent, r.name_en, r.name_ar, r.name_fr FROM sub_warrants s JOIN orgs i ON i.id = s.issuer_id JOIN orgs r ON r.id = s.recipient_id WHERE s.ref = $1 AND s.tier = 2", [ref])).rows[0];
  if (!s) throw notFound("fiscal.unknown_ref");
  const sc = await scope(c, u);
  if ((sc.ministry && sc.ministry !== s.issuer_id) || (sc.unit && sc.unit !== s.recipient_id)) throw forbidden();
  const lines = (await c.query(
    `SELECT b.id AS code, b.economic, b.name_en, b.name_ar, b.name_fr, x.amount::float8 AS allocated,
            COALESCE((SELECT SUM(CASE WHEN t.kind = 'WITHDRAWAL' THEN -y.amount ELSE y.amount END) FROM sub_warrant_lines y JOIN sub_warrants t ON t.id = y.sub_warrant_id
                       WHERE y.budget_line_id = b.id AND t.tier = 3 AND t.issuer_id = $2 AND t.status = 'APPROVED'), 0)::float8 AS further
       FROM sub_warrant_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.sub_warrant_id = $1 ORDER BY b.economic`, [s.id, s.recipient_id])).rows
    .map((r: any) => ({ ...r, allocated: s.kind === "WITHDRAWAL" ? -r.allocated : r.allocated, balance: money((s.kind === "WITHDRAWAL" ? -r.allocated : r.allocated) - r.further) }));
  const detail = (await c.query(
    `SELECT t.ref, t.kind, a.name_en AS agency_en, a.name_ar AS agency_ar, a.name_fr AS agency_fr, y.budget_line_id AS code, y.amount::float8 AS amount
       FROM sub_warrant_lines y JOIN sub_warrants t ON t.id = y.sub_warrant_id JOIN orgs a ON a.id = t.recipient_id
      WHERE t.tier = 3 AND t.issuer_id = $1 AND t.status = 'APPROVED' AND y.budget_line_id = ANY($2::text[]) ORDER BY t.ref`, [s.recipient_id, lines.map((l: any) => l.code)])).rows;
  const keys = ["allocated", "further", "balance"];
  return { report: "subwarrant_distribution", params: { ref, kind: s.kind, status: s.status, to: nm(s) }, sections: [
    { key: "subwarrant_distribution", columns: [T("code", "code"), T("name", "text"), ...keys.map(k => T(k))], rows: [...lines, total(lines, keys)] },
    { key: "subsub_detail", columns: [T("ref", "code"), T("agency", "text"), T("code", "code"), T("amount")], rows: detail.map((d: any) => ({ ...d, amount: d.kind === "WITHDRAWAL" ? -d.amount : d.amount })) }] };
}

async function warrantDistribution(c: Db, u: AuthUser, p: P): Promise<Report> {
  const ref = (p.ref ?? "").trim();
  const w = (await c.query("SELECT w.*, o.name_en, o.name_ar, o.name_fr FROM warrants w JOIN orgs o ON o.id = w.ministry_id WHERE w.ref = $1", [ref])).rows[0];
  if (!w) throw notFound("fiscal.unknown_ref");
  const sc = await scope(c, u);
  if (sc.unit || (sc.ministry && sc.ministry !== w.ministry_id)) throw forbidden();
  const lines = (await c.query(
    `SELECT b.id AS code, b.economic, b.name_en, b.name_ar, b.name_fr, x.amount::float8 AS warranted,
            COALESCE((SELECT SUM(CASE WHEN t.kind = 'WITHDRAWAL' THEN -y.amount ELSE y.amount END) FROM sub_warrant_lines y JOIN sub_warrants t ON t.id = y.sub_warrant_id
                       WHERE y.budget_line_id = b.id AND t.tier = 2 AND t.status = 'APPROVED'), 0)::float8 AS sub_warranted
       FROM warrant_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.warrant_id = $1 ORDER BY b.economic`, [w.id])).rows
    .map((r: any) => { const wa = w.kind === "WITHDRAWAL" ? -r.warranted : r.warranted; return { ...r, warranted: wa, balance: money(wa - r.sub_warranted) }; });
  const keys = ["warranted", "sub_warranted", "balance"];
  return { report: "warrant_distribution", params: { ref, kind: w.kind, status: w.status, to: nm(w) }, sections: [
    { key: "warrant_distribution", columns: [T("code", "code"), T("name", "text"), ...keys.map(k => T(k))], rows: [...lines, total(lines, keys)] }], notes: ["warrant_distribution_basis"] };
}

/* ---------------- vendors ---------------- */

async function vendorRange(c: Db, p: P) {
  const from = (p.from ?? "").trim(), to = (p.to ?? "").trim();
  return (await c.query(
    `SELECT id, ref, name, short_name, tax_id, registration_no, address, mobile, iban, status FROM suppliers
      WHERE ($1 = '' OR ref >= $1) AND ($2 = '' OR ref <= $2) ORDER BY ref LIMIT 2000`, [from, to])).rows;
}
async function vendorListing(c: Db, p: P): Promise<Report> {
  const rows = await vendorRange(c, p);
  return { report: "vendor_listing", params: { from: p.from ?? "", to: p.to ?? "" }, sections: [{ key: "vendor_listing",
    columns: [T("ref", "code"), T("name", "text"), T("short_name", "text"), T("tax_id", "code"), T("registration_no", "code"), T("address", "text"), T("mobile", "code"), T("iban", "code"), T("status", "text")], rows }] };
}
async function vendorHistory(c: Db, u: AuthUser, p: P): Promise<Report> {
  const vendors = await vendorRange(c, p), sc = await scope(c, u);
  const rows: Row[] = [];
  for (const v of vendors) {
    const tx = (await c.query(
      `SELECT * FROM (
         SELECT k.created_at::date AS date, 'COMMITMENT' AS kind, k.ref, k.description AS detail, k.amount::float8 AS amount, k.ministry_id, k.spending_unit_id FROM commitments k WHERE k.supplier_id = $1
         UNION ALL SELECT ct.signed_on, 'CONTRACT', ct.ref, ct.title, ct.original_amount::float8, ct.ministry_id, ct.spending_unit_id FROM contracts ct WHERE ct.supplier_id = $1
         UNION ALL SELECT i.invoice_date, 'INVOICE', i.ref, i.invoice_no, i.amount::float8, k.ministry_id, i.spending_unit_id FROM invoices i LEFT JOIN commitments k ON k.id = i.commitment_id WHERE i.supplier_id = $1 AND i.status <> 'CANCELLED'
         UNION ALL SELECT p.settled_at::date, 'PAYMENT', p.ref, d.ref, (p.amount * COALESCE(p.fx_rate, 1))::float8, b.ministry_id, b.spending_unit_id
           FROM payment_orders p JOIN documents d ON d.id = p.document_id JOIN budget_lines b ON b.id = d.budget_line_id JOIN commitments k ON k.id = d.commitment_id
          WHERE k.supplier_id = $1 AND p.status = 'SETTLED'
       ) x WHERE ($2::text IS NULL OR ministry_id = $2) AND ($3::text IS NULL OR spending_unit_id = $3) ORDER BY date, kind, ref`, [v.id, sc.ministry, sc.unit])).rows;
    if (!tx.length && (sc.ministry || sc.unit)) continue;
    rows.push({ _kind: "group", code: v.ref, name: v.name });
    for (const t of tx) rows.push({ date: t.date ? String(t.date instanceof Date ? t.date.toISOString() : t.date).slice(0, 10) : "", kind: t.kind, code: t.ref, detail: t.detail, amount: money(t.amount) });
    const sum = (k: string) => money(tx.filter((t: any) => t.kind === k).reduce((s: number, t: any) => s + Number(t.amount), 0));
    rows.push({ _kind: "subtotal", code: v.ref, name: v.name, committed: sum("COMMITMENT"), contracted: sum("CONTRACT"), invoiced: sum("INVOICE"), paid: sum("PAYMENT") });
  }
  return { report: "vendor_history", params: { from: p.from ?? "", to: p.to ?? "" }, sections: [{ key: "vendor_history",
    columns: [T("date", "date"), T("kind", "text"), T("code", "code"), T("detail", "text"), T("amount"), T("committed"), T("contracted"), T("invoiced"), T("paid")], rows }] };
}

/* ---------------- contracts ---------------- */

const PAID_SQL = `COALESCE((SELECT SUM(cp.net) FROM contract_payments cp JOIN documents d ON d.id = cp.document_id WHERE cp.contract_id = ct.id
                    AND EXISTS (SELECT 1 FROM payment_orders po WHERE po.document_id = d.id AND po.status = 'SETTLED')), 0) + COALESCE(ct.paid_before, 0)`;
const CURRENT_SQL = `(ct.original_amount + COALESCE((SELECT SUM(v.amount_change) FROM contract_variations v WHERE v.contract_id = ct.id AND v.status = 'APPROVED'), 0))`;

async function contractedFunds(c: Db, u: AuthUser, p: P): Promise<Report> {
  const year = yearOf(p), sc = await scope(c, u);
  const ministry = sc.ministry ?? (p.ministry || null);
  const rows = (await c.query(
    `SELECT ct.ref, ct.title, ct.ministry_id, mo.name_en AS m_en, mo.name_ar AS m_ar, mo.name_fr AS m_fr, s.name AS supplier, ct.start_date::text AS start_date, ct.end_date::text AS end_date,
            COALESCE(ct.total_value, ${CURRENT_SQL})::float8 AS total_value, ${PAID_SQL}::float8 AS paid,
            COALESCE((SELECT amount FROM contract_years y WHERE y.contract_id = ct.id AND y.year = $1), 0)::float8 AS this_year,
            COALESCE((SELECT SUM(amount) FROM contract_years y WHERE y.contract_id = ct.id AND y.year > $1), 0)::float8 AS later_years,
            COALESCE((SELECT k.amount - commitment_consumed(k.id) FROM commitments k WHERE k.id = ct.commitment_id AND k.status IN ('PENDING_VISA','ACTIVE')), 0)::float8 AS reserved
       FROM contracts ct JOIN orgs mo ON mo.id = ct.ministry_id JOIN suppliers s ON s.id = ct.supplier_id
      WHERE ct.funding_type = 'YEARLY' AND ct.status IN ('ACTIVE','COMPLETED') AND ($2::text IS NULL OR ct.ministry_id = $2) AND ($3::text IS NULL OR ct.spending_unit_id = $3)
      ORDER BY ct.ministry_id, ct.ref`, [year, ministry, sc.unit])).rows
    .map((r: any) => ({ ...r, l: r, code: r.ref, name: r.title, requirement: money(Math.max(r.this_year - r.reserved, 0)) }));
  const { grouped } = await import("./reports.service.js");
  const keys = ["total_value", "paid", "this_year", "reserved", "requirement", "later_years"];
  return { report: "contracted_funds", params: { year, ministry }, sections: [{ key: "contracted_funds",
    columns: [T("code", "code"), T("name", "text"), T("supplier", "text"), T("end_date", "date"), ...keys.map(k => T(k))],
    rows: grouped(rows, [r => ({ key: r.l.ministry_id, label: { code: r.l.ministry_id, name_en: r.l.m_en, name_ar: r.l.m_ar, name_fr: r.l.m_fr } })], keys).map(({ l, ...r }) => r) }] };
}

async function contractSummary(c: Db, u: AuthUser, p: P): Promise<Report> {
  const sc = await scope(c, u);
  const rows = (await c.query(
    `SELECT ct.spending_unit_id AS code, su.name_en, su.name_ar, su.name_fr, COUNT(*)::int AS contracts,
            COUNT(*) FILTER (WHERE ct.status IN ('COMPLETED','CLOSED'))::int AS executed,
            SUM(${CURRENT_SQL})::float8 AS value, SUM(${PAID_SQL})::float8 AS paid
       FROM contracts ct JOIN orgs su ON su.id = ct.spending_unit_id
      WHERE ct.status NOT IN ('CANCELLED') AND ($1::text IS NULL OR ct.ministry_id = $1) AND ($2::text IS NULL OR ct.spending_unit_id = $2)
      GROUP BY 1, 2, 3, 4 ORDER BY 1`, [sc.ministry, sc.unit])).rows.map((r: any) => ({ ...r, value: money(r.value), paid: money(r.paid), outstanding: money(r.value - r.paid) }));
  const keys = ["contracts", "executed", "value", "paid", "outstanding"];
  return { report: "contract_summary", params: {}, sections: [{ key: "contract_summary", columns: [T("code", "code"), T("name", "text"), T("contracts", "num"), T("executed", "num"), T("value"), T("paid"), T("outstanding")],
    rows: [...rows, total(rows, keys)] }] };
}

async function planBalance(c: Db, u: AuthUser, p: P): Promise<Report> {
  const o = await unitParam(c, u, p), year = yearOf(p);
  const asOf = F.isDate(p.date) ? p.date! : F.today();
  const lines = await linesOfUnit(c, o.id, year);
  const paid = await F.paidByLine(c, `${year}-01-01`, asOf), com = await F.commitmentsByLine(c, year, `${year}-01-01`, asOf), alloc = await F.allocations(c, year, `${year}-01-01`, asOf);
  const contracts = (await c.query(
    `SELECT ct.ref, ct.title, k.budget_line_id AS line, (k.amount - commitment_consumed(k.id))::float8 AS reserved
       FROM contracts ct JOIN commitments k ON k.id = ct.commitment_id WHERE ct.spending_unit_id = $1 AND k.status IN ('PENDING_VISA','ACTIVE') AND k.year = $2 ORDER BY ct.ref`, [o.id, year])).rows;
  const rows: Row[] = lines.map((l: any) => {
    const contracted = money(contracts.filter((x: any) => x.line === l.id).reduce((s: number, x: any) => s + x.reserved, 0));
    const other = money((com.get(l.id)?.outstanding ?? 0) - contracted);
    const pd = paid.get(l.id) ?? 0, a = F.allocOf(alloc, l.id);
    return { code: l.id, economic: l.economic, ...nm(l), plan: money(l.allotment), sub_warrants: a.net, contracted, other_commitments: money(Math.max(other, 0)), paid: pd,
      free_plan: money(l.allotment - contracted - Math.max(other, 0) - pd), free_allocated: money(a.net - contracted - Math.max(other, 0) - pd) };
  });
  const sw = (await c.query(
    `SELECT s.ref, s.kind, s.month, s.decided_at::date::text AS date, x.budget_line_id AS code, x.amount::float8 AS amount FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id
      WHERE s.tier = 2 AND s.recipient_id = $1 AND s.status = 'APPROVED' AND s.year = $2 ORDER BY s.ref`, [o.id, year])).rows.map((r: any) => ({ ...r, amount: r.kind === "WITHDRAWAL" ? -r.amount : r.amount }));
  const keys = ["plan", "sub_warrants", "contracted", "other_commitments", "paid", "free_plan", "free_allocated"];
  return { report: "plan_balance", params: { year, date: asOf, unit: o.id, unitName: nm(o) }, sections: [
    { key: "plan_balance", columns: [T("code", "code"), T("name", "text"), ...keys.map(k => T(k))], rows: [...rows, total(rows, keys)] },
    { key: "plan_contracts", columns: [T("ref", "code"), T("title", "text"), T("line", "code"), T("reserved")], rows: contracts.map((x: any) => ({ ...x, reserved: money(x.reserved) })) },
    { key: "plan_subwarrants", columns: [T("ref", "code"), T("kind", "text"), T("date", "date"), T("code", "code"), T("amount")], rows: sw }] };
}
