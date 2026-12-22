/**
 * FP 1.1.2 / 1.1.5 – the register of budget classification codes (BC-CoA), by segment: fund,
 * economic, functional and programme. Descriptions in Arabic, English and French can be changed
 * (every change kept in the audit trail with the old and new text). A code can be deleted only
 * when nothing refers to it – no budget line of any year (so no warrant, sub-warrant, commitment,
 * payment or posting), no budget request, version or forward estimate; otherwise it can only be
 * deactivated, which stops its use in new budget requests.
 */
import { db, tx, type Db } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

export const SEGMENTS = ["FUND", "ECONOMIC", "FUNCTIONAL", "PROGRAMME"] as const;
export type Segment = typeof SEGMENTS[number];
const COLUMN: Record<Segment, string> = { FUND: "fund", ECONOMIC: "economic", FUNCTIONAL: "functional", PROGRAMME: "programme" };
const EDITORS = ["BUDGET_DIRECTOR", "ADMIN"];
const READERS = [...EDITORS, "TREASURY_HQ", "MINISTRY_APPROVER", "ACCOUNTANT", "AUDITOR", "FIN_CONTROLLER", "SPENDING_UNIT"];

const seg = (s: any): Segment => { if (!SEGMENTS.includes(s)) throw badRequest("bc.invalid_segment"); return s; };

/** Where a code is used: the reasons it cannot be deleted. */
export async function usage(c: Db, segment: Segment, code: string) {
  const col = COLUMN[segment];
  const n = async (sql: string) => Number((await c.query(sql, [code])).rows[0].n);
  const lines = await n(`SELECT count(*) AS n FROM budget_lines WHERE ${col} = $1`);
  const out = {
    budgetLines: lines,
    warrants: await n(`SELECT count(DISTINCT wl.warrant_id) AS n FROM warrant_lines wl JOIN budget_lines b ON b.id = wl.budget_line_id WHERE b.${col} = $1`),
    subWarrants: await n(`SELECT count(DISTINCT x.sub_warrant_id) AS n FROM sub_warrant_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE b.${col} = $1`),
    commitments: await n(`SELECT count(*) AS n FROM commitments k JOIN budget_lines b ON b.id = k.budget_line_id WHERE b.${col} = $1`),
    payments: await n(`SELECT count(*) AS n FROM documents d JOIN budget_lines b ON b.id = d.budget_line_id WHERE b.${col} = $1`),
    requests: await n(`SELECT count(*) AS n FROM budget_submission_lines WHERE ${col} = $1`),
    versions: await n(`SELECT count(*) AS n FROM budget_version_lines WHERE ${col} = $1`),
    estimates: await n(`SELECT count(*) AS n FROM forward_estimates WHERE ${col} = $1`),
    children: Number((await c.query("SELECT count(*) AS n FROM bc_codes WHERE segment = $1 AND parent_code = $2", [segment, code])).rows[0].n),
  };
  return { ...out, inUse: Object.values(out).some(v => v > 0) };
}

export async function listCodes(u: AuthUser, segment?: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  const rows = (await db().query(
    `SELECT c.*, (SELECT count(*)::int FROM budget_lines b WHERE (c.segment = 'FUND' AND b.fund = c.code) OR (c.segment = 'ECONOMIC' AND b.economic = c.code)
              OR (c.segment = 'FUNCTIONAL' AND b.functional = c.code) OR (c.segment = 'PROGRAMME' AND b.programme = c.code)) AS lines
       FROM bc_codes c ${segment ? "WHERE c.segment = $1" : ""} ORDER BY c.segment, c.code`, segment ? [seg(segment)] : [])).rows;
  return rows.map(r => ({ ...r, editable: EDITORS.includes(u.role) }));
}

type CodeInput = { segment?: string; code?: string; parentCode?: string | null; nameEn?: string; nameAr?: string; nameFr?: string };
function names(x: CodeInput) {
  const en = x.nameEn?.trim() ?? "", ar = x.nameAr?.trim() ?? "", fr = x.nameFr?.trim() ?? "";
  if (!en || !ar || !fr) throw badRequest("bc.names_required");
  return { en, ar, fr };
}

export async function createCode(u: AuthUser, x: CodeInput) {
  if (!EDITORS.includes(u.role)) throw forbidden();
  const segment = seg(x.segment), code = String(x.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{1,12}$/.test(code)) throw badRequest("bc.invalid_code");
  if (segment === "ECONOMIC" && !/^\d{4}$/.test(code)) throw badRequest("bc.invalid_code");
  const n = names(x);
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM bc_codes WHERE segment = $1 AND code = $2", [segment, code])).rows.length) throw conflict("bc.code_exists");
    const parent = x.parentCode ? String(x.parentCode).toUpperCase() : null;
    if (parent && !(await c.query("SELECT 1 FROM bc_codes WHERE segment = $1 AND code = $2", [segment, parent])).rows.length) throw badRequest("bc.unknown_parent");
    await c.query("INSERT INTO bc_codes (segment, code, parent_code, name_en, name_ar, name_fr, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [segment, code, parent, n.en, n.ar, n.fr, u.username]);
    await audit(c, { actor: u.username, action: "bc.created", entity: "bc_code", entityId: `${segment}:${code}`, data: { names: n, parent } });
    return { segment, code };
  });
}

/** Changes the descriptions (not the code itself); the old and new text go to the audit trail. */
export async function updateCode(u: AuthUser, segment: string, code: string, x: CodeInput & { active?: boolean }) {
  if (!EDITORS.includes(u.role)) throw forbidden();
  const s = seg(segment);
  return tx(async c => {
    const old = (await c.query("SELECT * FROM bc_codes WHERE segment = $1 AND code = $2 FOR UPDATE", [s, code])).rows[0];
    if (!old) throw notFound();
    const n = x.nameEn === undefined && x.nameAr === undefined && x.nameFr === undefined ? { en: old.name_en, ar: old.name_ar, fr: old.name_fr } : names(x);
    const active = x.active === undefined ? old.active : !!x.active;
    await c.query("UPDATE bc_codes SET name_en = $3, name_ar = $4, name_fr = $5, active = $6, updated_by = $7, updated_at = now() WHERE segment = $1 AND code = $2",
      [s, code, n.en, n.ar, n.fr, active, u.username]);
    await audit(c, { actor: u.username, action: active === old.active ? "bc.renamed" : active ? "bc.reactivated" : "bc.deactivated", entity: "bc_code", entityId: `${s}:${code}`,
      data: { before: { en: old.name_en, ar: old.name_ar, fr: old.name_fr, active: old.active }, after: { ...n, active } } });
    return { segment: s, code, active };
  });
}

/** Deletes a code nothing refers to; otherwise refuses, saying where it is used. */
export async function deleteCode(u: AuthUser, segment: string, code: string) {
  if (!EDITORS.includes(u.role)) throw forbidden();
  const s = seg(segment);
  return tx(async c => {
    const old = (await c.query("SELECT * FROM bc_codes WHERE segment = $1 AND code = $2 FOR UPDATE", [s, code])).rows[0];
    if (!old) throw notFound();
    const use = await usage(c, s, code);
    if (use.inUse) throw conflict("bc.code_in_use", use);
    await c.query("DELETE FROM bc_codes WHERE segment = $1 AND code = $2", [s, code]);
    await audit(c, { actor: u.username, action: "bc.deleted", entity: "bc_code", entityId: `${s}:${code}`, data: { names: { en: old.name_en, ar: old.name_ar, fr: old.name_fr } } });
    return { deleted: `${s}:${code}` };
  });
}

export async function codeUsage(u: AuthUser, segment: string, code: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  return usage(db(), seg(segment), code);
}

/**
 * Codes a budget request may use: active in the register. A segment with no codes registered
 * is not checked (a country pack that keeps its codes elsewhere).
 */
export async function unknownCodes(c: Db, lines: { fund?: string; economic: string; functional: string; programme: string }[]) {
  const reg = (await c.query("SELECT segment, code, active FROM bc_codes")).rows;
  const has = (s: Segment) => reg.some((r: any) => r.segment === s);
  const ok = (s: Segment, code: string) => reg.some((r: any) => r.segment === s && r.code === code && r.active);
  return lines.map(l => {
    const bad: string[] = [];
    for (const [s, v] of [["FUND", l.fund ?? "01"], ["ECONOMIC", l.economic], ["FUNCTIONAL", l.functional], ["PROGRAMME", l.programme?.trim()]] as [Segment, string][])
      if (has(s) && !ok(s, v)) bad.push(s);
    return bad;
  });
}
