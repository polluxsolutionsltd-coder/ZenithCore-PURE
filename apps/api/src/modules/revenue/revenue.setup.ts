/**
 * Revenue reference data (FP 3.1, 3.2.2): revenue codes, governorates, tax offices, collectors,
 * collecting banks, control accounts, revenue plans (annual and monthly, central and per
 * governorate, revised with history), taxpayers with their TIN and what they owe.
 * Every change is in the audit trail; a record still referenced is deactivated, never deleted.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { VIEWERS } from "./revenue.service.js";

const r2 = (n: number) => Math.round(n * 100) / 100;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
/** numeric[] arrives as an array or as "{1,2}" depending on the driver. */
const nums = (v: any): number[] => Array.isArray(v) ? v.map(Number) : String(v ?? "").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number);
const names = (i: any) => [i.nameEn, i.nameAr, i.nameFr].every((s: any) => typeof s === "string" && s.trim().length >= 2);
const SETUP = ["ADMIN", "TREASURY_HQ"];
const PLANNERS = ["BUDGET_DIRECTOR", "TREASURY_HQ"];

/* ---------------- codes ---------------- */

export async function listCodes(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT c.code, c.name_en, c.name_ar, c.name_fr, c.kind, c.budget, c.sharing, c.active, c.unclassified, c.account_id,
            (SELECT value->>'governorateShare' FROM rules r WHERE r.key = 'REVENUE_SHARING' AND r.scope = c.code AND r.effective_from <= CURRENT_DATE ORDER BY r.effective_from DESC LIMIT 1)::float8 AS governorate_share
       FROM revenue_codes c ORDER BY c.code`)).rows;
}

export async function saveCode(u: AuthUser, input: any) {
  if (!SETUP.includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (!/^\d{4,8}$/.test(i.code ?? "") || !names(i)) throw badRequest("revenue.invalid_code");
  if (!["TAX", "NON_TAX"].includes(i.kind) || !["CENTRAL", "LOCAL", "SHARED"].includes(i.budget) || !["AUTO", "MANUAL"].includes(i.sharing)) throw badRequest("revenue.invalid_code");
  return tx(async c => {
    const prev = (await c.query("SELECT * FROM revenue_codes WHERE code = $1", [i.code])).rows[0];
    if (prev?.unclassified) throw conflict("revenue.unclassified_fixed");
    await c.query(
      `INSERT INTO revenue_codes (code, name_en, name_ar, name_fr, account_id, kind, budget, sharing, active) VALUES ($1,$2,$3,$4,'SY-CBS-COL-0001',$5,$6,$7,$8)
       ON CONFLICT (code) DO UPDATE SET name_en = $2, name_ar = $3, name_fr = $4, kind = $5, budget = $6, sharing = $7, active = $8`,
      [i.code, i.nameEn.trim(), i.nameAr.trim(), i.nameFr.trim(), i.kind, i.budget, i.sharing, i.active !== false]);
    await audit(c, { actor: u.username, action: prev ? "revenue.code_update" : "revenue.code_create", entity: "revenue_code", entityId: i.code, data: { before: prev ?? null, after: i } });
    return { ok: true };
  });
}

/* ---------------- governorates, tax offices ---------------- */

export async function listGovernorates(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT * FROM governorates ORDER BY code")).rows;
}

export async function saveGovernorate(u: AuthUser, input: any) {
  if (!SETUP.includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (!/^[A-Z]{3}$/.test(i.code ?? "") || !names(i)) throw badRequest("revenue.invalid_governorate");
  return tx(async c => {
    await c.query(`INSERT INTO governorates (code, name_en, name_ar, name_fr, entitled, treasury_iban) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (code) DO UPDATE SET name_en = $2, name_ar = $3, name_fr = $4, entitled = $5, treasury_iban = $6`,
      [i.code, i.nameEn.trim(), i.nameAr.trim(), i.nameFr.trim(), i.entitled !== false, i.treasuryIban ?? null]);
    await audit(c, { actor: u.username, action: "revenue.governorate_save", entity: "governorate", entityId: i.code, data: i });
    return { ok: true };
  });
}

/* ---------------- districts (FP 3.4.5) ---------------- */

export async function listDistricts(u: AuthUser, governorate?: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT d.*, g.name_en AS gov_en, g.name_ar AS gov_ar, g.name_fr AS gov_fr,
            (SELECT COUNT(*)::int FROM tax_offices t WHERE t.district = d.code AND t.active) AS tax_offices
       FROM districts d JOIN governorates g ON g.code = d.governorate WHERE ($1::text IS NULL OR d.governorate = $1) ORDER BY d.code`, [governorate ?? null])).rows;
}

export async function saveDistrict(u: AuthUser, input: any) {
  if (!SETUP.includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (!/^[A-Z]{3}-[0-9]{2}$/.test(i.code ?? "") || !names(i) || i.code.slice(0, 3) !== i.governorate) throw badRequest("revenue.invalid_district");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM governorates WHERE code = $1", [i.governorate])).rows[0]) throw badRequest("revenue.invalid_governorate");
    await c.query(`INSERT INTO districts (code, governorate, name_en, name_ar, name_fr, seat_en, seat_ar, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                   ON CONFLICT (code) DO UPDATE SET name_en = $3, name_ar = $4, name_fr = $5, seat_en = $6, seat_ar = $7, active = $8`,
      [i.code, i.governorate, i.nameEn.trim(), i.nameAr.trim(), i.nameFr.trim(), i.seatEn?.trim() || null, i.seatAr?.trim() || null, i.active !== false]);
    await audit(c, { actor: u.username, action: "revenue.district_save", entity: "district", entityId: i.code, data: i });
    return { ok: true };
  });
}

/** Places a tax office in a district of its governorate. */
export async function setOfficeDistrict(u: AuthUser, office: string, input: { district: string | null }) {
  if (!SETUP.includes(u.role)) throw forbidden();
  return tx(async c => {
    const o = (await c.query("SELECT governorate FROM tax_offices WHERE code = $1", [office])).rows[0];
    if (!o) throw notFound();
    if (input?.district) {
      const d = (await c.query("SELECT governorate FROM districts WHERE code = $1 AND active", [input.district])).rows[0];
      if (!d || d.governorate !== o.governorate) throw badRequest("revenue.invalid_district");
    }
    await c.query("UPDATE tax_offices SET district = $2 WHERE code = $1", [office, input?.district ?? null]);
    await audit(c, { actor: u.username, action: "revenue.office_district", entity: "tax_office", entityId: office, data: { district: input?.district ?? null } });
    return { ok: true };
  });
}

export async function listTaxOffices(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT * FROM tax_offices ORDER BY code")).rows;
}

/* ---------------- collectors ---------------- */

export async function listCollectors(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT k.*, k.appointed_on::text AS appointed_on, k.ended_on::text AS ended_on, o.name_en AS office_en, o.name_ar AS office_ar, o.name_fr AS office_fr,
            (SELECT COUNT(*)::int FROM collector_statements s WHERE s.collector_no = k.collector_no) AS statements
       FROM revenue_collectors k JOIN orgs o ON o.id = k.office_id ORDER BY k.collector_no`)).rows;
}

export async function saveCollector(u: AuthUser, input: any) {
  if (!["REVENUE_OFFICER", "ADMIN", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (!/^[A-Z0-9-]{3,20}$/.test(i.collectorNo ?? "") || typeof i.name !== "string" || i.name.trim().length < 3 || !/^\d{11}$/.test(i.nationalId ?? "") || !isDate(i.appointedOn)) throw badRequest("revenue.invalid_collector");
  return tx(async c => {
    const office = (await c.query("SELECT id, governorate FROM orgs WHERE id = $1 AND kind = 'REGIONAL_TREASURY'", [i.officeId])).rows[0];
    if (!office) throw badRequest("revenue.invalid_collector");
    if (u.role === "REVENUE_OFFICER" && office.id !== u.orgId) throw forbidden();
    const prev = (await c.query("SELECT * FROM revenue_collectors WHERE collector_no = $1", [i.collectorNo])).rows[0];
    await c.query(
      `INSERT INTO revenue_collectors (collector_no, name, national_id, office_id, governorate, appointed_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (collector_no) DO UPDATE SET name = $2, national_id = $3, office_id = $4, governorate = $5, appointed_on = $6, updated_at = now()`,
      [i.collectorNo, i.name.trim(), i.nationalId, office.id, office.governorate, i.appointedOn, u.username]);
    await audit(c, { actor: u.username, action: prev ? "revenue.collector_update" : "revenue.collector_create", entity: "collector", entityId: i.collectorNo, data: { before: prev ?? null, after: i } });
    return { ok: true };
  });
}

/** A collector no longer responsible: deleted if never used, otherwise ended (history kept). */
export async function removeCollector(u: AuthUser, no: string, input: { endedOn: string }) {
  if (!["REVENUE_OFFICER", "ADMIN", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  if (!isDate(input?.endedOn)) throw badRequest("revenue.invalid_date");
  return tx(async c => {
    const k = (await c.query("SELECT * FROM revenue_collectors WHERE collector_no = $1 FOR UPDATE", [no])).rows[0];
    if (!k) throw notFound();
    if (u.role === "REVENUE_OFFICER" && k.office_id !== u.orgId) throw forbidden();
    const used = (await c.query("SELECT 1 FROM collector_statements WHERE collector_no = $1 UNION ALL SELECT 1 FROM revenue_entries WHERE collector_no = $1 LIMIT 1", [no])).rows.length;
    if (used) await c.query("UPDATE revenue_collectors SET active = FALSE, ended_on = $2, updated_at = now() WHERE collector_no = $1", [no, input.endedOn]);
    else await c.query("DELETE FROM revenue_collectors WHERE collector_no = $1", [no]);
    await audit(c, { actor: u.username, action: used ? "revenue.collector_end" : "revenue.collector_delete", entity: "collector", entityId: no, data: input });
    return { ok: true, deleted: !used };
  });
}

/* ---------------- collecting banks ---------------- */

export async function listBanks(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT b.*, (SELECT COUNT(*)::int FROM revenue_po_files f WHERE f.bank_code = b.code) AS files FROM revenue_banks b ORDER BY b.code")).rows;
}

export async function saveBank(u: AuthUser, input: any) {
  if (!SETUP.includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (!/^[A-Z0-9]{2,12}$/.test(i.code ?? "") || !names(i) || typeof i.address !== "string" || i.address.trim().length < 5) throw badRequest("revenue.invalid_bank");
  return tx(async c => {
    const prev = (await c.query("SELECT * FROM revenue_banks WHERE code = $1", [i.code])).rows[0];
    await c.query(`INSERT INTO revenue_banks (code, name_en, name_ar, name_fr, address, created_by) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (code) DO UPDATE SET name_en = $2, name_ar = $3, name_fr = $4, address = $5, active = TRUE, updated_at = now()`,
      [i.code, i.nameEn.trim(), i.nameAr.trim(), i.nameFr.trim(), i.address.trim(), u.username]);
    await audit(c, { actor: u.username, action: prev ? "revenue.bank_update" : "revenue.bank_create", entity: "revenue_bank", entityId: i.code, data: { before: prev ?? null, after: i } });
    return { ok: true };
  });
}

/** Deleted only if no file, payment order or collection refers to it (FP 3.1.9); otherwise refused. */
export async function deleteBank(u: AuthUser, code: string) {
  if (!SETUP.includes(u.role)) throw forbidden();
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM revenue_banks WHERE code = $1", [code])).rows.length) throw notFound();
    const used = (await c.query("SELECT 1 FROM revenue_po_files WHERE bank_code = $1 UNION ALL SELECT 1 FROM revenue_entries WHERE bank_code = $1 LIMIT 1", [code])).rows.length;
    if (used) throw conflict("revenue.bank_in_use");
    await c.query("DELETE FROM revenue_banks WHERE code = $1", [code]);
    await audit(c, { actor: u.username, action: "revenue.bank_delete", entity: "revenue_bank", entityId: code, data: {} });
    return { ok: true };
  });
}

/* ---------------- control accounts ---------------- */

export async function controlAccounts(u: AuthUser, year?: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const y = Number.isInteger(year) ? year! : new Date().getUTCFullYear();
  return (await db().query(
    `SELECT a.code, a.account, a.sub_account, a.name_en, a.name_ar, a.name_fr,
            COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.value_date < $1), 0)::float8 AS opening,
            COALESCE(SUM(l.debit) FILTER (WHERE l.value_date BETWEEN $1 AND $2), 0)::float8 AS debits,
            COALESCE(SUM(l.credit) FILTER (WHERE l.value_date BETWEEN $1 AND $2), 0)::float8 AS credits,
            COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.value_date <= $2), 0)::float8 AS balance
       FROM revenue_control_accounts a LEFT JOIN ledger_entries l ON (a.account LIKE '%:' AND l.account LIKE a.account || '%') OR l.account = a.account
      GROUP BY a.code, a.account, a.sub_account, a.name_en, a.name_ar, a.name_fr ORDER BY a.code`, [`${y}-01-01`, `${y}-12-31`])).rows;
}

/* ---------------- plans ---------------- */

const spread = (annual: number) => { const m = r2(Math.floor(annual / 12 * 100) / 100); const a = Array(12).fill(m); a[11] = r2(annual - m * 11); return a; };

/**
 * Sets the annual plan of a code for the central budget or a governorate: spread evenly over
 * 12 months unless months are given. A revision keeps the months already past and spreads the
 * change over the months left, unless months are given. Every version is kept.
 */
export async function setPlan(u: AuthUser, input: any) {
  if (!PLANNERS.includes(u.role)) throw forbidden();
  const i = input ?? {};
  const year = Number(i.year), annual = Number(i.annual);
  if (!Number.isInteger(year) || !(annual >= 0) || Math.round(annual * 100) !== annual * 100) throw badRequest("revenue.invalid_plan");
  if (typeof i.reason !== "string" || i.reason.trim().length < 5) throw badRequest("revenue.reason_required");
  return tx(async c => {
    const code = (await c.query("SELECT * FROM revenue_codes WHERE code = $1 AND NOT unclassified", [i.revenueCode])).rows[0];
    if (!code) throw badRequest("revenue.unknown_code");
    const gov = i.governorate ?? null;
    if (gov && !(await c.query("SELECT 1 FROM governorates WHERE code = $1", [gov])).rows.length) throw badRequest("revenue.unknown_governorate");
    const prev = (await c.query("SELECT *, months::float8[] AS m FROM revenue_plans WHERE year = $1 AND revenue_code = $2 AND COALESCE(governorate,'-') = COALESCE($3,'-') AND current FOR UPDATE", [year, code.code, gov])).rows[0];
    let months: number[];
    if (Array.isArray(i.months)) {
      months = i.months.map(Number);
      if (months.length !== 12 || months.some(m => !(m >= 0)) || r2(months.reduce((s, m) => s + m, 0)) !== r2(annual)) throw badRequest("revenue.months_must_add_up");
    } else if (!prev) months = spread(annual);
    else {
      // keep the months already past, spread the difference over the months left
      const now = new Date(), cur = now.getUTCFullYear() === year ? now.getUTCMonth() : now.getUTCFullYear() > year ? 12 : 0;
      const kept = nums(prev.m).slice(0, cur), left = 12 - cur;
      if (!left) throw conflict("revenue.plan_year_over");
      const rest = r2(annual - kept.reduce((s: number, m: number) => s + m, 0));
      if (rest < 0) throw badRequest("revenue.plan_below_past_months");
      const each = r2(Math.floor(rest / left * 100) / 100);
      months = [...kept, ...Array(left).fill(each)];
      months[11] = r2(rest - each * (left - 1));
    }
    if (prev) await c.query("UPDATE revenue_plans SET current = FALSE WHERE id = $1", [prev.id]);
    const r = (await c.query(`INSERT INTO revenue_plans (year, revenue_code, governorate, version, annual, months, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, version`,
      [year, code.code, gov, (prev?.version ?? 0) + 1, annual, months, i.reason.trim(), u.username])).rows[0];
    await audit(c, { actor: u.username, action: prev ? "revenue.plan_revise" : "revenue.plan_set", entity: "revenue_plan", entityId: r.id,
      data: { year, code: code.code, governorate: gov, annual, before: prev ? Number(prev.annual) : null, months } });
    return { id: r.id, version: r.version, months };
  });
}

export async function listPlans(u: AuthUser, year: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT p.id, p.year, p.revenue_code, c.name_en, c.name_ar, c.name_fr, p.governorate, p.version, p.annual::float8 AS annual, p.months::float8[] AS months, p.reason, p.created_by, p.created_at,
            (SELECT annual::float8 FROM revenue_plans f WHERE f.year = p.year AND f.revenue_code = p.revenue_code AND COALESCE(f.governorate,'-') = COALESCE(p.governorate,'-') AND f.version = 1) AS initial
       FROM revenue_plans p JOIN revenue_codes c ON c.code = p.revenue_code WHERE p.year = $1 AND p.current ORDER BY p.revenue_code, p.governorate NULLS FIRST`, [year])).rows.map(r => ({ ...r, months: nums(r.months) }));
}

export async function planHistory(u: AuthUser, year: number, code: string, governorate?: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT version, annual::float8 AS annual, months::float8[] AS months, reason, created_by, created_at, current FROM revenue_plans
      WHERE year = $1 AND revenue_code = $2 AND COALESCE(governorate,'-') = COALESCE($3,'-') ORDER BY version`, [year, code, governorate ?? null])).rows.map(r => ({ ...r, months: nums(r.months) }));
}

/** Imports plans (Central Treasury or tax inspectorates): `revenue_code,governorate,annual[,m1..m12]` per line; all or nothing. */
export async function importPlans(u: AuthUser, input: { year: number; text: string; reason: string }) {
  if (!PLANNERS.includes(u.role)) throw forbidden();
  const lines = String(input?.text ?? "").split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith("#") && !/^revenue_code/i.test(l));
  if (!lines.length) throw badRequest("revenue.empty_file");
  const rows = lines.map((l, k) => {
    const v = l.split(",").map(s => s.trim());
    const months = v.length >= 15 ? v.slice(3, 15).map(Number) : undefined;
    return { row: k + 1, revenueCode: v[0], governorate: v[1] || null, annual: Number(v[2]), months };
  });
  const results: any[] = [];
  for (const r of rows) {
    try { results.push({ row: r.row, ...(await setPlan(u, { year: input.year, revenueCode: r.revenueCode, governorate: r.governorate, annual: r.annual, months: r.months, reason: input.reason ?? "Imported plan" })) }); }
    catch (e: any) { results.push({ row: r.row, error: e?.body?.error ?? e?.message ?? "error" }); }
  }
  return { imported: results.filter(r => !r.error).length, errors: results.filter(r => r.error) };
}

/* ---------------- taxpayers ---------------- */

/** TIN: 9 digits from the sequence and a check digit (mod 11 weights), so a mistyped TIN is caught. */
export function tinCheckDigit(nine: string) {
  const s = nine.split("").reduce((acc, d, k) => acc + Number(d) * (10 - k), 0);
  return String((11 - (s % 11)) % 11 % 10);
}
export const tinValid = (tin: string) => /^\d{10}$/.test(tin) && tinCheckDigit(tin.slice(0, 9)) === tin[9];

export async function registerTaxpayer(u: AuthUser, input: any) {
  if (!["REVENUE_OFFICER", "ADMIN"].includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (!["INDIVIDUAL", "SOLE_TRADER", "COMPANY", "NGO", "PUBLIC_BODY"].includes(i.class) || typeof i.name !== "string" || i.name.trim().length < 3) throw badRequest("revenue.invalid_taxpayer");
  if (typeof i.identityNo !== "string" || !/^[A-Za-z0-9/-]{5,30}$/.test(i.identityNo) || (i.class === "INDIVIDUAL" && !/^\d{11}$/.test(i.identityNo))) throw badRequest("revenue.invalid_identity");
  return tx(async c => {
    const office = (await c.query("SELECT code, governorate FROM tax_offices WHERE code = $1 AND active", [i.taxOffice])).rows[0];
    if (!office) throw badRequest("revenue.invalid_tax_office");
    const dup = (await c.query("SELECT tin FROM taxpayers WHERE class = $1 AND identity_no = $2", [i.class, i.identityNo])).rows[0];
    if (dup) throw conflict("revenue.taxpayer_exists", { tin: dup.tin });
    const n = String((await c.query("SELECT nextval('tin_seq') AS n")).rows[0].n).padStart(9, "0");
    const tin = n + tinCheckDigit(n);
    await c.query("INSERT INTO taxpayers (tin, class, name, identity_no, governorate, tax_office, registered_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [tin, i.class, i.name.trim(), i.identityNo, office.governorate, office.code, u.username]);
    await audit(c, { actor: u.username, action: "revenue.tin_issue", entity: "taxpayer", entityId: tin, data: { class: i.class, name: i.name.trim(), taxOffice: office.code } });
    return { tin };
  });
}

export async function assess(u: AuthUser, tin: string, input: any) {
  if (!["REVENUE_OFFICER", "ADMIN"].includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (!(typeof i.amount === "number" && i.amount > 0) || !isDate(i.dueDate) || typeof i.period !== "string" || !/^\d{4}(-(Q[1-4]|\d{2}))?$/.test(i.period)) throw badRequest("revenue.invalid_assessment");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM taxpayers WHERE tin = $1", [tin])).rows.length) throw notFound();
    if (!(await c.query("SELECT 1 FROM revenue_codes WHERE code = $1 AND kind = 'TAX' AND active", [i.revenueCode])).rows.length) throw badRequest("revenue.unknown_code");
    if ((await c.query("SELECT 1 FROM tax_assessments WHERE tin = $1 AND revenue_code = $2 AND period = $3", [tin, i.revenueCode, i.period])).rows.length) throw conflict("revenue.assessment_exists");
    const r = (await c.query("INSERT INTO tax_assessments (tin, revenue_code, period, amount, due_date, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [tin, i.revenueCode, i.period, r2(i.amount), i.dueDate, i.reference ?? null, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "revenue.assessment", entity: "taxpayer", entityId: tin, data: i });
    return { id: r.id };
  });
}

/** A taxpayer's account: assessed, paid (every source that carried the TIN, less refunds), and arrears overdue. */
export async function taxpayerAccount(u: AuthUser, tin: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const t = (await db().query("SELECT t.*, o.name_en AS office_en, o.name_ar AS office_ar, o.name_fr AS office_fr FROM taxpayers t JOIN tax_offices o ON o.code = t.tax_office WHERE t.tin = $1", [tin])).rows[0];
  if (!t) throw notFound();
  const byCode = (await db().query(
    `WITH a AS (SELECT revenue_code, SUM(amount) AS assessed, SUM(amount) FILTER (WHERE due_date < CURRENT_DATE) AS due FROM tax_assessments WHERE tin = $1 GROUP BY 1),
          p AS (SELECT revenue_code, SUM(amount) AS paid FROM revenue_entries WHERE payer_tin = $1 AND source IN ('RECEIPT','PAYMENT_ORDER','COLLECTOR','REFUND') AND share_status <> 'INCORRECT' GROUP BY 1)
     SELECT COALESCE(a.revenue_code, p.revenue_code) AS revenue_code, COALESCE(a.assessed,0)::float8 AS assessed, COALESCE(p.paid,0)::float8 AS paid,
            GREATEST(COALESCE(a.due,0) - COALESCE(p.paid,0), 0)::float8 AS arrears
       FROM a FULL JOIN p ON p.revenue_code = a.revenue_code ORDER BY 1`, [tin])).rows;
  const payments = (await db().query(
    `SELECT source, source_ref, value_date::text AS value_date, revenue_code, amount::float8 AS amount FROM revenue_entries WHERE payer_tin = $1 AND share_status <> 'INCORRECT' ORDER BY value_date DESC LIMIT 100`, [tin])).rows;
  const assessments = (await db().query("SELECT revenue_code, period, amount::float8 AS amount, due_date::text AS due_date, reference FROM tax_assessments WHERE tin = $1 ORDER BY due_date DESC", [tin])).rows;
  return { taxpayer: t, byCode, assessments, payments, arrears: r2(byCode.reduce((s, r) => s + r.arrears, 0)) };
}

export async function listTaxpayers(u: AuthUser, q?: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const like = `%${(q ?? "").trim()}%`;
  return (await db().query(`SELECT tin, class, name, identity_no, governorate, tax_office, registered_at FROM taxpayers WHERE tin LIKE $1 OR name ILIKE $1 ORDER BY registered_at DESC LIMIT 200`, [like])).rows;
}
