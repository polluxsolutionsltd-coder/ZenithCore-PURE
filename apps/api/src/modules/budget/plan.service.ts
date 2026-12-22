/**
 * FP 1.2.1 – multi-year planning dimensions: National Development Plan pillars, medium-term
 * sector strategy themes, programmes (whose codes are the programme segment of the budget
 * lines), projects, components and activities, and the key performance indicators of each, with
 * yearly targets and actuals. Budget requests can be tied to the activity they finance, so the
 * three-year budget can be read by pillar, theme, programme, project or activity.
 */
import { db, tx, type Db } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

export const KINDS = ["PILLAR", "THEME", "PROGRAMME", "PROJECT", "COMPONENT", "ACTIVITY"] as const;
type Kind = typeof KINDS[number];
/** The kind each kind hangs from. */
const PARENT: Record<Kind, Kind | null> = { PILLAR: null, THEME: "PILLAR", PROGRAMME: "THEME", PROJECT: "PROGRAMME", COMPONENT: "PROJECT", ACTIVITY: "COMPONENT" };
const NATIONAL = ["BUDGET_DIRECTOR", "ADMIN"];
const READERS = [...NATIONAL, "MINISTRY_APPROVER", "TREASURY_HQ", "AUDITOR", "FIN_CONTROLLER"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;

/** Who may change an element: MoF budget for the national levels; a ministry for its own programmes and below. */
function mayEdit(u: AuthUser, kind: Kind, ministryId: string | null) {
  if (NATIONAL.includes(u.role)) return true;
  return u.role === "MINISTRY_APPROVER" && !["PILLAR", "THEME", "PROGRAMME"].includes(kind) && ministryId === u.orgId;
}

export async function listElements(u: AuthUser, year?: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const y = year ?? new Date().getFullYear();
  const own = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  const els = (await db().query(
    `SELECT e.*, o.name_en AS ministry_en, o.name_ar AS ministry_ar, o.name_fr AS ministry_fr FROM plan_elements e LEFT JOIN orgs o ON o.id = e.ministry_id
      WHERE ($1::text IS NULL OR e.ministry_id IS NULL OR e.ministry_id = $1) ORDER BY array_position(ARRAY['PILLAR','THEME','PROGRAMME','PROJECT','COMPONENT','ACTIVITY'], e.kind), e.code`, [own])).rows;
  const kpis = (await db().query(
    `SELECT k.*, k.baseline::float8 AS baseline, v.target::float8 AS target, v.actual::float8 AS actual, v.note
       FROM plan_kpis k LEFT JOIN plan_kpi_values v ON v.kpi_id = k.id AND v.year = $1 ORDER BY k.code`, [y])).rows;
  return els.map(e => ({ ...e, kpis: kpis.filter(k => k.element_id === e.id), editable: mayEdit(u, e.kind, e.ministry_id) }));
}

type ElementInput = { kind?: string; code?: string; parentId?: number | null; ministryId?: string | null; nameEn?: string; nameAr?: string; nameFr?: string;
  objectiveEn?: string; objectiveAr?: string; objectiveFr?: string; startYear?: number; endYear?: number; active?: boolean };

async function checkParent(c: Db, kind: Kind, parentId: number | null | undefined, ministryId: string | null) {
  const want = PARENT[kind];
  if (!want) { if (parentId) throw badRequest("plan.no_parent_for_pillar"); return; }
  if (!parentId) throw badRequest("plan.parent_required", { kind: want });
  const p = (await c.query("SELECT kind, ministry_id FROM plan_elements WHERE id = $1", [parentId])).rows[0];
  if (!p || p.kind !== want) throw badRequest("plan.parent_wrong_kind", { kind: want });
  if (p.ministry_id && ministryId && p.ministry_id !== ministryId) throw badRequest("plan.parent_other_ministry");
}

export async function saveElement(u: AuthUser, id: number | null, x: ElementInput) {
  return tx(async c => {
    const old = id ? (await c.query("SELECT * FROM plan_elements WHERE id = $1 FOR UPDATE", [id])).rows[0] : null;
    if (id && !old) throw notFound();
    const kind = (old?.kind ?? x.kind) as Kind;
    if (!KINDS.includes(kind)) throw badRequest("plan.invalid_kind");
    const ministryId = ["PILLAR", "THEME"].includes(kind) ? null : (x.ministryId ?? old?.ministry_id ?? (u.role === "MINISTRY_APPROVER" ? u.orgId : null));
    if (!["PILLAR", "THEME"].includes(kind) && !ministryId) throw badRequest("plan.ministry_required");
    if (!mayEdit(u, kind, ministryId)) throw forbidden();
    const code = String(x.code ?? old?.code ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9.-]{1,20}$/.test(code)) throw badRequest("plan.invalid_code");
    const en = (x.nameEn ?? old?.name_en ?? "").trim(), ar = (x.nameAr ?? old?.name_ar ?? "").trim(), fr = (x.nameFr ?? old?.name_fr ?? "").trim();
    if (!en || !ar || !fr) throw badRequest("plan.names_required");
    const start = Number(x.startYear ?? old?.start_year), end = Number(x.endYear ?? old?.end_year);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || end - start > 15) throw badRequest("plan.invalid_years");
    const parentId = x.parentId === undefined ? old?.parent_id ?? null : x.parentId;
    await checkParent(c, kind, parentId, ministryId);
    if (!old && (await c.query("SELECT 1 FROM plan_elements WHERE kind = $1 AND code = $2", [kind, code])).rows.length) throw conflict("plan.code_exists");
    const vals = [kind, code, parentId, ministryId, en, ar, fr, x.objectiveEn ?? old?.objective_en ?? null, x.objectiveAr ?? old?.objective_ar ?? null, x.objectiveFr ?? old?.objective_fr ?? null,
      start, end, x.active ?? old?.active ?? true, u.username];
    let rid = id;
    if (old) await c.query(`UPDATE plan_elements SET kind=$1, code=$2, parent_id=$3, ministry_id=$4, name_en=$5, name_ar=$6, name_fr=$7, objective_en=$8, objective_ar=$9, objective_fr=$10,
                              start_year=$11, end_year=$12, active=$13, updated_by=$14, updated_at=now() WHERE id = $15`, [...vals, id]);
    else rid = (await c.query(`INSERT INTO plan_elements (kind, code, parent_id, ministry_id, name_en, name_ar, name_fr, objective_en, objective_ar, objective_fr, start_year, end_year, active, updated_by)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, vals)).rows[0].id;
    await audit(c, { actor: u.username, action: old ? "plan.updated" : "plan.created", entity: "plan_element", entityId: rid!, data: { kind, code, parentId, ministryId } });
    return { id: rid, kind, code };
  });
}

/** A KPI of a programme (or any element), with its targets and actuals by year. */
export async function saveKpi(u: AuthUser, x: { id?: number; elementId?: number; code?: string; nameEn?: string; nameAr?: string; nameFr?: string; unit?: string; baseline?: number | null; baselineYear?: number | null }) {
  return tx(async c => {
    const el = (await c.query("SELECT * FROM plan_elements WHERE id = $1", [x.elementId])).rows[0];
    if (!el) throw badRequest("plan.unknown_element");
    if (!mayEdit(u, el.kind, el.ministry_id) && !(u.role === "MINISTRY_APPROVER" && el.ministry_id === u.orgId)) throw forbidden();
    const code = String(x.code ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9.-]{2,30}$/.test(code)) throw badRequest("plan.invalid_code");
    if (!x.nameEn?.trim() || !x.nameAr?.trim() || !x.nameFr?.trim() || !x.unit?.trim()) throw badRequest("plan.names_required");
    const vals = [x.elementId, code, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.unit.trim(), x.baseline ?? null, x.baselineYear ?? null];
    const id = x.id
      ? (await c.query("UPDATE plan_kpis SET element_id=$1, code=$2, name_en=$3, name_ar=$4, name_fr=$5, unit=$6, baseline=$7, baseline_year=$8 WHERE id = $9 RETURNING id", [...vals, x.id])).rows[0]?.id
      : (await c.query("INSERT INTO plan_kpis (element_id, code, name_en, name_ar, name_fr, unit, baseline, baseline_year) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", vals)).rows[0].id;
    if (!id) throw notFound();
    await audit(c, { actor: u.username, action: "plan.kpi_saved", entity: "plan_kpi", entityId: id, data: { code, element: x.elementId } });
    return { id, code };
  });
}

/** Target (set when planning) and actual (reported after the year) of a KPI for a year. */
export async function setKpiValue(u: AuthUser, kpiId: number, x: { year?: number; target?: number | null; actual?: number | null; note?: string }) {
  return tx(async c => {
    const k = (await c.query("SELECT k.*, e.kind, e.ministry_id FROM plan_kpis k JOIN plan_elements e ON e.id = k.element_id WHERE k.id = $1", [kpiId])).rows[0];
    if (!k) throw notFound();
    if (!NATIONAL.includes(u.role) && !(u.role === "MINISTRY_APPROVER" && k.ministry_id === u.orgId)) throw forbidden();
    const year = Number(x.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("plan.invalid_years");
    for (const v of [x.target, x.actual]) if (v !== undefined && v !== null && !Number.isFinite(Number(v))) throw badRequest("plan.invalid_value");
    const old = (await c.query("SELECT target::float8 AS target, actual::float8 AS actual FROM plan_kpi_values WHERE kpi_id = $1 AND year = $2", [kpiId, year])).rows[0];
    const target = x.target === undefined ? old?.target ?? null : x.target, actual = x.actual === undefined ? old?.actual ?? null : x.actual;
    await c.query(`INSERT INTO plan_kpi_values (kpi_id, year, target, actual, note, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (kpi_id, year) DO UPDATE SET target = $3, actual = $4, note = $5, updated_by = $6, updated_at = now()`,
      [kpiId, year, target, actual, x.note ?? null, u.username]);
    await audit(c, { actor: u.username, action: "plan.kpi_value", entity: "plan_kpi", entityId: kpiId, data: { year, before: old ?? null, after: { target, actual } } });
    return { kpiId, year, target, actual };
  });
}

export async function setMission(u: AuthUser, orgId: string, x: { year?: number; missionEn?: string; missionAr?: string; missionFr?: string }) {
  if (!NATIONAL.includes(u.role) && !(u.role === "MINISTRY_APPROVER" && u.orgId === orgId)) throw forbidden();
  const year = Number(x.year);
  if (!Number.isInteger(year)) throw badRequest("plan.invalid_years");
  if (!x.missionEn?.trim() || !x.missionAr?.trim() || !x.missionFr?.trim()) throw badRequest("plan.names_required");
  return tx(async c => {
    await c.query(`INSERT INTO org_missions (org_id, year, mission_en, mission_ar, mission_fr, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (org_id, year) DO UPDATE SET mission_en = $3, mission_ar = $4, mission_fr = $5, updated_by = $6`,
      [orgId, year, x.missionEn!.trim(), x.missionAr!.trim(), x.missionFr!.trim(), u.username]);
    await audit(c, { actor: u.username, action: "plan.mission", entity: "org", entityId: orgId, data: { year } });
    return { orgId, year };
  });
}

/**
 * The three-year budget by planning dimension: the lines of a budget call (requested, or of a
 * version) summed up the tree – activity, component, project, programme, theme, pillar. Lines not
 * tied to an activity count under their programme (by programme code).
 */
export async function multiYear(u: AuthUser, callId: number, versionId?: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const call = (await db().query("SELECT id, year FROM budget_calls WHERE id = $1", [callId])).rows[0];
  if (!call) throw notFound();
  const own = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  const lines = versionId
    ? (await db().query(`SELECT ministry_id, programme, activity_id, amount::float8 AS y1, COALESCE(amount_y2,0)::float8 AS y2, COALESCE(amount_y3,0)::float8 AS y3
                           FROM budget_version_lines WHERE version_id = $1 AND ($2::text IS NULL OR ministry_id = $2)`, [versionId, own])).rows
    : (await db().query(`SELECT s.ministry_id, l.programme, l.activity_id, COALESCE(l.approved_amount, l.amount)::float8 AS y1,
                                COALESCE(l.approved_y2, l.amount_y2, 0)::float8 AS y2, COALESCE(l.approved_y3, l.amount_y3, 0)::float8 AS y3
                           FROM budget_submission_lines l JOIN budget_submissions s ON s.id = l.submission_id WHERE s.call_id = $1 AND ($2::text IS NULL OR s.ministry_id = $2)`, [callId, own])).rows;
  const els = (await db().query("SELECT id, kind, code, parent_id, ministry_id, name_en, name_ar, name_fr FROM plan_elements")).rows;
  const byId = new Map(els.map(e => [e.id, { ...e, y1: 0, y2: 0, y3: 0 }]));
  const programme = (ministry: string, code: string) => els.find(e => e.kind === "PROGRAMME" && e.code === code && (!e.ministry_id || e.ministry_id === ministry));
  let unplanned = { y1: 0, y2: 0, y3: 0 };
  for (const l of lines) {
    let at: any = l.activity_id ? byId.get(l.activity_id) : null;
    if (!at) { const p = programme(l.ministry_id, l.programme); at = p ? byId.get(p.id) : null; }
    if (!at) { unplanned = { y1: unplanned.y1 + l.y1, y2: unplanned.y2 + l.y2, y3: unplanned.y3 + l.y3 }; continue; }
    for (let e: any = at; e; e = e.parent_id ? byId.get(e.parent_id) : null) { e.y1 += l.y1; e.y2 += l.y2; e.y3 += l.y3; }
  }
  const out = [...byId.values()].filter(e => e.y1 || e.y2 || e.y3).map(e => ({ ...e, y1: money(e.y1), y2: money(e.y2), y3: money(e.y3) }));
  return { year: call.year, years: [call.year, call.year + 1, call.year + 2], elements: out, unplanned: { y1: money(unplanned.y1), y2: money(unplanned.y2), y3: money(unplanned.y3) } };
}
