/**
 * GRP 8 – HR, stage 1 (FP 8.1, 8.4.1, 8.7.1, 8.20.2–8.20.9, 8.21.8, 8.21.16, 8.23.8–8.23.10):
 *  - the organisation of the State: units from institution down to unit, with location and
 *    whether they are HR managerial entities;
 *  - jobs: families, the standard job sheet (job description), category and grade range,
 *    bridges between jobs (job mapping), skills each job needs; the skills repository;
 *  - positions with job, unit, category, location, funding and occupancy history;
 *  - the full staff record with managers and every change kept; skills held and experience;
 *  - staff documents (scanned pages or an EDM address) – every view and print logged, and
 *    the printed copy carries who printed it and when;
 *  - workforce dashboard and the forecast of jobs and skills; employee and position listings.
 *
 * The structure (units, jobs, skills repository) is kept by Ministry of Finance HR; a
 * ministry's HR keeps its own staff records.
 */
import crypto from "node:crypto";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";
import { A4, PdfDoc } from "../../lib/pdf/pdf.js";
import { shapeLine, measure } from "../../lib/pdf/text.js";

export const READERS = ["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"];
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const text = (s: any, min = 2) => typeof s === "string" && s.trim().length >= min;
const code = (s: any) => typeof s === "string" && /^[A-Z0-9_-]{2,20}$/.test(s);
export const scopeOf = (u: AuthUser) => (u.role === "HR_OFFICER" && u.orgId === "MOF") || ["ADMIN", "AUDITOR"].includes(u.role) ? null : u.orgId;
const mustRead = (u: AuthUser) => { if (!READERS.includes(u.role)) throw forbidden(); };
const mustMofHr = (u: AuthUser) => { if (!(u.role === "HR_OFFICER" && u.orgId === "MOF")) throw forbidden("hr.structure_is_mof"); };
const mustHr = (u: AuthUser) => { if (u.role !== "HR_OFFICER") throw forbidden(); };
const names = (x: any) => { if (!text(x?.nameEn) || !text(x?.nameAr) || !text(x?.nameFr)) throw badRequest("hr.names_required"); };

export async function retirementAge(c: Db = db()) { return Number((await getRule("RETIREMENT", [null], undefined, c))?.age ?? 60); }

/* ---------------- organisational units ---------------- */

const LEVELS = ["INSTITUTION", "AUTHORITY", "MINISTRY", "DIRECTORATE", "DEPARTMENT", "SECTION", "UNIT"];
export async function listUnits(u: AuthUser) {
  mustRead(u);
  return (await db().query(
    `SELECT u.*, (SELECT COUNT(*)::int FROM hr_positions p WHERE p.hr_unit = u.id AND p.active) AS positions,
            (SELECT COUNT(*)::int FROM hr_positions p JOIN payroll_employees e ON e.position_id = p.id AND e.active WHERE p.hr_unit = u.id) AS staff
       FROM hr_units u ORDER BY u.id`)).rows;
}
export async function saveUnit(u: AuthUser, x: any) {
  mustMofHr(u);
  if (!/^[A-Z0-9-]{3,30}$/.test(x?.id ?? "")) throw badRequest("hr.invalid_unit_id");
  if (!LEVELS.includes(x.level)) throw badRequest("hr.invalid_level");
  names(x);
  return tx(async c => {
    if (x.parentId) {
      const p = (await c.query("SELECT level FROM hr_units WHERE id = $1", [x.parentId])).rows[0];
      if (!p) throw badRequest("hr.unknown_unit");
      if (LEVELS.indexOf(p.level) >= LEVELS.indexOf(x.level)) throw badRequest("hr.level_below_parent");
      // no cycles: the parent is not below this unit
      const below = (await c.query(`WITH RECURSIVE d AS (SELECT id FROM hr_units WHERE id = $1 UNION ALL SELECT u.id FROM hr_units u JOIN d ON u.parent_id = d.id) SELECT 1 FROM d WHERE id = $2`, [x.id, x.parentId])).rows[0];
      if (below) throw badRequest("hr.unit_cycle");
    }
    if (x.governorate && !(await c.query("SELECT 1 FROM governorates WHERE code = $1", [x.governorate])).rows[0]) throw badRequest("hr.unknown_governorate");
    const before = (await c.query("SELECT id FROM hr_units WHERE id = $1", [x.id])).rows[0];
    await c.query(
      `INSERT INTO hr_units (id, parent_id, level, org_id, name_en, name_ar, name_fr, governorate, location, address, hr_entity, active, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE($12,TRUE),$13)
       ON CONFLICT (id) DO UPDATE SET parent_id = EXCLUDED.parent_id, level = EXCLUDED.level, org_id = EXCLUDED.org_id, name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar,
         name_fr = EXCLUDED.name_fr, governorate = EXCLUDED.governorate, location = EXCLUDED.location, address = EXCLUDED.address, hr_entity = EXCLUDED.hr_entity, active = EXCLUDED.active`,
      [x.id, x.parentId ?? null, x.level, x.orgId ?? null, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.governorate ?? null, x.location ?? null, x.address ?? null, !!x.hrEntity, x.active ?? null, u.username]);
    await audit(c, { actor: u.username, action: before ? "hr.unit_change" : "hr.unit_create", entity: "hr_unit", entityId: x.id, data: { level: x.level, parent: x.parentId } });
    return { id: x.id };
  });
}

/* ---------------- jobs, job mapping and skills ---------------- */

export async function listFamilies(u: AuthUser) { mustRead(u); return (await db().query("SELECT * FROM hr_job_families ORDER BY code")).rows; }
export async function saveFamily(u: AuthUser, x: any) {
  mustMofHr(u);
  if (!code(x?.code)) throw badRequest("hr.invalid_code");
  names(x);
  return tx(async c => {
    await c.query(`INSERT INTO hr_job_families (code, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO UPDATE SET name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr`,
      [x.code, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim()]);
    await audit(c, { actor: u.username, action: "hr.family_save", entity: "hr_job_family", entityId: x.code, data: {} });
    return { code: x.code };
  });
}

export async function listJobs(u: AuthUser) {
  mustRead(u);
  return (await db().query(
    `SELECT j.*, f.name_en AS family_en, f.name_ar AS family_ar, f.name_fr AS family_fr,
            (SELECT COUNT(*)::int FROM hr_positions p WHERE p.job_code = j.code AND p.active) AS positions,
            (SELECT COUNT(*)::int FROM hr_positions p JOIN payroll_employees e ON e.position_id = p.id AND e.active WHERE p.job_code = j.code) AS occupied
       FROM hr_jobs j JOIN hr_job_families f ON f.code = j.family ORDER BY j.family, j.code`)).rows;
}
export async function getJob(u: AuthUser, jobCode: string) {
  mustRead(u);
  const c = db();
  const j = (await c.query("SELECT j.*, f.name_en AS family_en, f.name_ar AS family_ar, f.name_fr AS family_fr FROM hr_jobs j JOIN hr_job_families f ON f.code = j.family WHERE j.code = $1", [jobCode])).rows[0];
  if (!j) throw notFound();
  const skills = (await c.query(
    `SELECT s.code, s.category, s.name_en, s.name_ar, s.name_fr, js.level,
            (SELECT COUNT(*)::int FROM hr_employee_skills es JOIN payroll_employees e ON e.employee_no = es.employee_no AND e.active
               JOIN hr_positions p ON p.id = e.position_id WHERE p.job_code = $1 AND es.skill = s.code AND es.level >= js.level) AS holders
       FROM hr_job_skills js JOIN hr_skills s ON s.code = js.skill WHERE js.job = $1 ORDER BY s.category, s.code`, [jobCode])).rows;
  const bridges = (await c.query(
    `SELECT b.from_job, b.to_job, b.condition, fj.title_en AS from_en, fj.title_ar AS from_ar, fj.title_fr AS from_fr, tj.title_en AS to_en, tj.title_ar AS to_ar, tj.title_fr AS to_fr
       FROM hr_job_bridges b JOIN hr_jobs fj ON fj.code = b.from_job JOIN hr_jobs tj ON tj.code = b.to_job WHERE b.from_job = $1 OR b.to_job = $1`, [jobCode])).rows;
  const positions = (await c.query(
    `SELECT p.id, p.ministry_id, p.hr_unit, p.grade, p.funded, e.employee_no, e.full_name_ar, e.full_name_en FROM hr_positions p LEFT JOIN payroll_employees e ON e.position_id = p.id AND e.active
      WHERE p.job_code = $1 AND p.active ORDER BY p.id`, [jobCode])).rows;
  return { job: j, skills, bridges, positions };
}
export async function saveJob(u: AuthUser, x: any) {
  mustMofHr(u);
  if (!code(x?.code)) throw badRequest("hr.invalid_code");
  if (!text(x.titleEn) || !text(x.titleAr) || !text(x.titleFr)) throw badRequest("hr.titles_required");
  if (!["A", "B", "C", "D", "E"].includes(x.category)) throw badRequest("hr.invalid_category");
  if (!text(x.mission, 10) || !text(x.activities, 10)) throw badRequest("hr.job_sheet_required");
  for (const s of x.skills ?? []) if (!code(s.skill) || !(Number(s.level) >= 1 && Number(s.level) <= 4)) throw badRequest("hr.invalid_skill");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM hr_job_families WHERE code = $1", [x.family])).rows[0]) throw badRequest("hr.unknown_family");
    for (const g of [x.gradeMin, x.gradeMax]) if (g && !(await c.query("SELECT 1 FROM hr_grades WHERE code = $1", [g])).rows[0]) throw badRequest("hr.unknown_grade");
    const before = (await c.query("SELECT code FROM hr_jobs WHERE code = $1", [x.code])).rows[0];
    await c.query(
      `INSERT INTO hr_jobs (code, family, title_en, title_ar, title_fr, category, grade_min, grade_max, mission, activities, conditions, qualifications, key_job, active, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,COALESCE($14,TRUE),$15)
       ON CONFLICT (code) DO UPDATE SET family = EXCLUDED.family, title_en = EXCLUDED.title_en, title_ar = EXCLUDED.title_ar, title_fr = EXCLUDED.title_fr, category = EXCLUDED.category,
         grade_min = EXCLUDED.grade_min, grade_max = EXCLUDED.grade_max, mission = EXCLUDED.mission, activities = EXCLUDED.activities, conditions = EXCLUDED.conditions,
         qualifications = EXCLUDED.qualifications, key_job = EXCLUDED.key_job, active = EXCLUDED.active, updated_at = now()`,
      [x.code, x.family, x.titleEn.trim(), x.titleAr.trim(), x.titleFr.trim(), x.category, x.gradeMin ?? null, x.gradeMax ?? null, x.mission.trim(), x.activities.trim(),
       x.conditions ?? null, x.qualifications ?? null, !!x.keyJob, x.active ?? null, u.username]);
    if (Array.isArray(x.skills)) {
      await c.query("DELETE FROM hr_job_skills WHERE job = $1", [x.code]);
      for (const s of x.skills) {
        if (!(await c.query("SELECT 1 FROM hr_skills WHERE code = $1", [s.skill])).rows[0]) throw badRequest("hr.unknown_skill", { skill: s.skill });
        await c.query("INSERT INTO hr_job_skills (job, skill, level) VALUES ($1,$2,$3)", [x.code, s.skill, Number(s.level)]);
      }
    }
    await audit(c, { actor: u.username, action: before ? "hr.job_change" : "hr.job_create", entity: "hr_job", entityId: x.code, data: { family: x.family, skills: x.skills?.length } });
    return { code: x.code };
  });
}
export async function saveBridge(u: AuthUser, x: any) {
  mustMofHr(u);
  if (!code(x?.fromJob) || !code(x.toJob) || x.fromJob === x.toJob || !text(x.condition, 5)) throw badRequest("hr.invalid_bridge");
  return tx(async c => {
    for (const j of [x.fromJob, x.toJob]) if (!(await c.query("SELECT 1 FROM hr_jobs WHERE code = $1", [j])).rows[0]) throw badRequest("hr.unknown_job", { job: j });
    await c.query("INSERT INTO hr_job_bridges (from_job, to_job, condition) VALUES ($1,$2,$3) ON CONFLICT (from_job, to_job) DO UPDATE SET condition = EXCLUDED.condition", [x.fromJob, x.toJob, x.condition.trim()]);
    await audit(c, { actor: u.username, action: "hr.bridge_save", entity: "hr_job", entityId: x.fromJob, data: { to: x.toJob } });
    return { ok: true };
  });
}

const SKILL_CATS = ["TECHNICAL", "MANAGERIAL", "BEHAVIOURAL", "LANGUAGE", "DIGITAL"];
export async function listSkills(u: AuthUser) {
  mustRead(u);
  return (await db().query(
    `SELECT s.*, (SELECT COUNT(*)::int FROM hr_employee_skills es JOIN payroll_employees e ON e.employee_no = es.employee_no AND e.active WHERE es.skill = s.code) AS holders,
            (SELECT COUNT(*)::int FROM hr_job_skills js WHERE js.skill = s.code) AS jobs FROM hr_skills s ORDER BY s.category, s.code`)).rows;
}
export async function saveSkill(u: AuthUser, x: any) {
  mustMofHr(u);
  if (!code(x?.code) || !SKILL_CATS.includes(x.category)) throw badRequest("hr.invalid_skill");
  names(x);
  return tx(async c => {
    await c.query(`INSERT INTO hr_skills (code, category, name_en, name_ar, name_fr, description) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (code) DO UPDATE SET category = EXCLUDED.category, name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr, description = EXCLUDED.description`,
      [x.code, x.category, x.nameEn.trim(), x.nameAr.trim(), x.nameFr.trim(), x.description ?? null]);
    await audit(c, { actor: u.username, action: "hr.skill_save", entity: "hr_skill", entityId: x.code, data: { category: x.category } });
    return { code: x.code };
  });
}

/** Staff holding a skill at a level or above (skills as a search criterion). */
export async function searchBySkill(u: AuthUser, q: URLSearchParams) {
  mustRead(u);
  const skills = (q.get("skills") ?? "").split(",").map(s => s.trim()).filter(Boolean);
  if (!skills.length || skills.some(s => !code(s))) throw badRequest("hr.invalid_skill");
  const level = Number(q.get("level") ?? 1), m = scopeOf(u);
  return (await db().query(
    `SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.ministry_id, e.position_id, e.grade, p.job_code,
            json_agg(json_build_object('skill', es.skill, 'level', es.level) ORDER BY es.skill) AS skills
       FROM payroll_employees e JOIN hr_employee_skills es ON es.employee_no = e.employee_no AND es.skill = ANY($1::text[]) AND es.level >= $2
       LEFT JOIN hr_positions p ON p.id = e.position_id
      WHERE e.active ${m ? "AND e.ministry_id = $4" : ""} GROUP BY e.employee_no, p.job_code HAVING COUNT(*) = $3 ORDER BY e.employee_no`, m ? [skills, level, skills.length, m] : [skills, level, skills.length])).rows;
}

/* ---------------- positions ---------------- */

export async function updatePosition(u: AuthUser, id: string, x: any) {
  mustMofHr(u);
  return tx(async c => {
    const p = (await c.query("SELECT * FROM hr_positions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!p) throw notFound();
    if (x.jobCode && !(await c.query("SELECT 1 FROM hr_jobs WHERE code = $1", [x.jobCode])).rows[0]) throw badRequest("hr.unknown_job", { job: x.jobCode });
    if (x.hrUnit && !(await c.query("SELECT 1 FROM hr_units WHERE id = $1", [x.hrUnit])).rows[0]) throw badRequest("hr.unknown_unit");
    if (x.category && !["A", "B", "C", "D", "E"].includes(x.category)) throw badRequest("hr.invalid_category");
    if (x.funded === false && (await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active", [id])).rows[0]) throw conflict("hr.position_filled", { position: id });
    if (!p.active) throw conflict("hr.position_abolished", { position: id });
    if (x.grade && !(await c.query("SELECT 1 FROM hr_grades WHERE code = $1", [x.grade])).rows[0]) throw badRequest("hr.unknown_grade");
    for (const k of ["titleEn", "titleAr", "titleFr"]) if (x[k] !== undefined && !text(x[k])) throw badRequest("hr.titles_required");
    await c.query(`UPDATE hr_positions SET job_code = COALESCE($2, job_code), hr_unit = COALESCE($3, hr_unit), category = COALESCE($4, category), funded = COALESCE($5, funded),
                          governorate = COALESCE($6, governorate), grade = COALESCE($7, grade), title_en = COALESCE($8, title_en), title_ar = COALESCE($9, title_ar), title_fr = COALESCE($10, title_fr)
                    WHERE id = $1`, [id, x.jobCode ?? null, x.hrUnit ?? null, x.category ?? null, typeof x.funded === "boolean" ? x.funded : null, x.governorate ?? null,
                                     x.grade ?? null, x.titleEn?.trim() ?? null, x.titleAr?.trim() ?? null, x.titleFr?.trim() ?? null]);
    await audit(c, { actor: u.username, action: "hr.position_change", entity: "hr_position", entityId: id, data: x });
    return { ok: true };
  });
}
/** Abolishes a vacant position (FP 8.6.1); its history is kept. */
export async function abolishPosition(u: AuthUser, id: string, x: { reason?: string }) {
  mustMofHr(u);
  if (!text(x?.reason, 10)) throw badRequest("hr.reason_required");
  return tx(async c => {
    const p = (await c.query("SELECT * FROM hr_positions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!p) throw notFound();
    if (!p.active) throw conflict("hr.position_abolished", { position: id });
    if ((await c.query("SELECT 1 FROM payroll_employees WHERE position_id = $1 AND active", [id])).rows[0]) throw conflict("hr.position_filled", { position: id });
    await c.query("UPDATE hr_positions SET active = FALSE, abolished_on = CURRENT_DATE, abolished_reason = $2 WHERE id = $1", [id, x.reason!.trim()]);
    await audit(c, { actor: u.username, action: "hr.position_abolish", entity: "hr_position", entityId: id, data: { reason: x.reason } });
    return { ok: true };
  });
}

/** Manpower ceilings: positions each ministry may hold in a year, and where it stands. */
export async function ceilings(u: AuthUser, year?: number) {
  mustRead(u);
  const y = Number.isInteger(year) ? year! : new Date().getUTCFullYear(), m = scopeOf(u);
  return (await db().query(
    `SELECT o.id AS ministry_id, o.name_en, o.name_ar, o.name_fr, c.ceiling, c.reference, c.set_by,
            (SELECT COUNT(*)::int FROM hr_positions p WHERE p.ministry_id = o.id AND p.active) AS positions,
            (SELECT COUNT(*)::int FROM hr_positions p JOIN payroll_employees e ON e.position_id = p.id AND e.active WHERE p.ministry_id = o.id AND p.active) AS occupied
       FROM orgs o LEFT JOIN hr_manpower_ceilings c ON c.ministry_id = o.id AND c.year = $1
      WHERE o.kind = 'MINISTRY' ${m ? "AND o.id = $2" : ""} ORDER BY o.id`, m ? [y, m] : [y])).rows;
}
export async function setCeiling(u: AuthUser, x: { ministryId: string; year: number; ceiling: number; reference?: string }) {
  mustMofHr(u);
  if (!Number.isInteger(x?.year) || !Number.isInteger(x.ceiling) || x.ceiling < 0) throw badRequest("hr.invalid_ceiling");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [x.ministryId])).rows[0]) throw badRequest("hr.unknown_ministry");
    await c.query(`INSERT INTO hr_manpower_ceilings (ministry_id, year, ceiling, reference, set_by) VALUES ($1,$2,$3,$4,$5)
                   ON CONFLICT (ministry_id, year) DO UPDATE SET ceiling = EXCLUDED.ceiling, reference = EXCLUDED.reference, set_by = EXCLUDED.set_by, set_at = now()`,
      [x.ministryId, x.year, x.ceiling, x.reference ?? null, u.username]);
    await audit(c, { actor: u.username, action: "hr.ceiling_set", entity: "org", entityId: x.ministryId, data: x });
    return { ok: true };
  });
}

export async function positionHistory(u: AuthUser, id: string) {
  mustRead(u);
  return (await db().query(
    `SELECT o.employee_no, e.full_name_ar, e.full_name_en, o.start_date::text AS start_date, o.end_date::text AS end_date, o.action_ref
       FROM hr_position_occupancy o JOIN payroll_employees e ON e.employee_no = o.employee_no WHERE o.position_id = $1 ORDER BY o.start_date DESC`, [id])).rows;
}

/** Positions listing (FP 8.21.16) with the data of FP 8.1.2: for one or several institutions and jobs, occupied and vacant. */
export async function positionsListing(u: AuthUser, q: URLSearchParams) {
  mustRead(u);
  const m = scopeOf(u);
  const ministries = (q.get("ministries") ?? "").split(",").filter(Boolean), jobs = (q.get("jobs") ?? "").split(",").filter(Boolean), status = q.get("status");
  const rows = (await db().query(
    `SELECT p.id AS position_no, p.ministry_id, o.name_en AS ministry_en, o.name_ar AS ministry_ar, o.name_fr AS ministry_fr, p.hr_unit, hu.name_en AS unit_en, hu.name_ar AS unit_ar, hu.name_fr AS unit_fr,
            hu.level AS unit_level, COALESCE(p.governorate, hu.governorate) AS location, j.family, p.job_code, COALESCE(p.category, j.category) AS category, p.title_en, p.title_ar, p.title_fr, p.grade,
            e.employee_no AS occupant, e.full_name_ar, e.full_name_en, p.created_at::date::text AS created_on, p.funded,
            CASE WHEN e.employee_no IS NOT NULL THEN 'OCCUPIED' WHEN NOT p.funded THEN 'UNFUNDED' ELSE 'VACANT' END AS status,
            (SELECT o2.start_date::text FROM hr_position_occupancy o2 WHERE o2.position_id = p.id AND o2.end_date IS NULL ORDER BY o2.start_date DESC LIMIT 1) AS occupied_since
       FROM hr_positions p JOIN orgs o ON o.id = p.ministry_id LEFT JOIN hr_units hu ON hu.id = p.hr_unit LEFT JOIN hr_jobs j ON j.code = p.job_code
       LEFT JOIN payroll_employees e ON e.position_id = p.id AND e.active
      WHERE p.active AND ($1::text IS NULL OR p.ministry_id = $1) AND (cardinality($2::text[]) = 0 OR p.ministry_id = ANY($2::text[])) AND (cardinality($3::text[]) = 0 OR p.job_code = ANY($3::text[]))
      ORDER BY p.ministry_id, p.hr_unit NULLS LAST, p.id`, [m, ministries, jobs])).rows;
  return status ? rows.filter((r: any) => r.status === status) : rows;
}

/* ---------------- the staff record ---------------- */

const FIELDS: Record<string, { col: string; check?: (v: any) => boolean }> = {
  fullNameAr: { col: "full_name_ar", check: v => text(v) }, fullNameEn: { col: "full_name_en", check: v => text(v) },
  birthDate: { col: "birth_date", check: isDate }, birthPlace: { col: "birth_place" }, nationality: { col: "nationality" },
  gender: { col: "gender", check: v => ["F", "M"].includes(v) }, maritalStatus: { col: "marital_status", check: v => ["SINGLE", "MARRIED", "DIVORCED", "WIDOWED"].includes(v) },
  children: { col: "children", check: v => Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) < 30 },
  education: { col: "education", check: v => ["PRIMARY", "SECONDARY", "VOCATIONAL", "BACHELOR", "MASTER", "DOCTORATE"].includes(v) }, qualification: { col: "qualification" },
  address: { col: "address" }, governorate: { col: "governorate", check: v => /^[A-Z]{3}$/.test(v) }, phone: { col: "phone", check: v => /^[+0-9 -]{6,20}$/.test(v) },
  email: { col: "email", check: v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) }, taxpayerNo: { col: "taxpayer_no" }, civilServiceNo: { col: "civil_service_no" },
  employmentType: { col: "employment_type", check: v => ["TENURED", "NON_TENURED", "CONTRACT", "INTERN"].includes(v) }, contractEnd: { col: "contract_end", check: isDate },
  statusCode: { col: "status_code" }, lineManager: { col: "line_manager" }, operationalManager: { col: "operational_manager" },
  nationalId: { col: "national_id", check: v => /^[0-9]{11}$/.test(v) }, hireDate: { col: "hire_date", check: isDate }, tenuredOn: { col: "tenured_on", check: isDate },
  university: { col: "university" }, graduationYear: { col: "graduation_year", check: v => Number.isInteger(Number(v)) && Number(v) >= 1940 && Number(v) <= 2100 },
  gradeAverage: { col: "grade_average", check: v => Number(v) >= 0 && Number(v) <= 100 }, disability: { col: "disability" }, housing: { col: "housing" },
  mobileWallet: { col: "mobile_wallet", check: v => /^[A-Za-z0-9+ -]{6,30}$/.test(v) },
};
export const RECORD_FIELDS = Object.keys(FIELDS);

/**
 * The data groups of the staff record (RFP 3.10.2): G1 organisational and functional, G2 personal,
 * educational and service, G3 official and sovereign. G4 – transfers between ministries – is the
 * cross-ministry transfer action (prepared centrally, approved by central administration).
 */
export const DATA_GROUP: Record<string, "G1" | "G2" | "G3"> = {
  statusCode: "G1", lineManager: "G1", operationalManager: "G1",
  maritalStatus: "G2", children: "G2", education: "G2", qualification: "G2", university: "G2", graduationYear: "G2", gradeAverage: "G2", disability: "G2", housing: "G2",
  address: "G2", governorate: "G2", phone: "G2", email: "G2", mobileWallet: "G2",
  fullNameAr: "G3", fullNameEn: "G3", birthDate: "G3", birthPlace: "G3", nationality: "G3", gender: "G3", nationalId: "G3", civilServiceNo: "G3", taxpayerNo: "G3",
  employmentType: "G3", contractEnd: "G3", hireDate: "G3", tenuredOn: "G3",
};
/** Who amends each group directly, who requests and who approves, and who is informed. */
export const GROUP_RIGHTS: Record<string, { amend: string[]; request: string[]; approve: string | null; inform: string[] }> = {
  G1: { amend: ["P2"], request: [], approve: null, inform: ["P1", "P3"] },
  G2: { amend: ["P4"], request: [], approve: null, inform: ["P1", "P2", "P3"] },
  G3: { amend: [], request: ["P4"], approve: "P1", inform: ["P2", "P3"] },
  G4: { amend: [], request: ["P2"], approve: "P1", inform: ["P3", "P4"] },
};
/**
 * The party a user acts as for an employee: P1 central administration (named users), P2 central HR
 * records (Ministry of Finance HR), P3 audit, P4 the employer (the ministry's HR; MoF HR for its own staff).
 */
export async function partyOf(c: Db, u: AuthUser, employeeMinistry?: string | null): Promise<string | null> {
  const named = (await c.query("SELECT hr_authority FROM users WHERE id = $1", [u.id])).rows[0]?.hr_authority;
  if (named) return named;
  if (u.role === "AUDITOR") return "P3";
  if (u.role !== "HR_OFFICER") return null;
  if (u.orgId === "MOF") return employeeMinistry === "MOF" ? "P4" : "P2";
  return "P4";
}
function groupsOf(ch: Record<string, any>) { return [...new Set(Object.keys(ch).map(k => DATA_GROUP[k] ?? "G2"))]; }
async function informParties(c: Db, parties: string[], ministry: string, key: string, params: Record<string, any>) {
  for (const p of parties) {
    if (p === "P3") await notify(c, { role: "AUDITOR", key, params });
    else if (p === "P2") await notify(c, { role: "HR_OFFICER", orgId: "MOF", key, params });
    else if (p === "P4") await notify(c, { role: "HR_OFFICER", orgId: ministry, key, params });
    else if (p === "P1") for (const r of (await c.query("SELECT id FROM users WHERE hr_authority = 'P1' AND active")).rows) await notify(c, { userId: r.id, key, params });
  }
}

/**
 * Changes to a staff record by HR, with a reason; each field's old and new value is kept. Only
 * the party that amends a group directly may change it (G1 central HR, G2 the employer); a G3
 * (sovereign) change must be requested and approved by central administration.
 */
export async function updateRecord(u: AuthUser, no: string, x: { changes?: Record<string, any>; reason?: string }) {
  mustHr(u);
  checkChanges(x?.changes, x?.reason);
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [no])).rows[0];
    if (!e) throw notFound();
    const m = scopeOf(u);
    if (m && e.ministry_id !== m) throw forbidden();
    const party = await partyOf(c, u, e.ministry_id);
    for (const g of groupsOf(x.changes!)) {
      const r = GROUP_RIGHTS[g];
      if (r.amend.includes(party ?? "")) continue;
      if (r.request.includes(party ?? "")) throw conflict("hr.change_needs_request", { group: g, fields: Object.keys(x.changes!).filter(k => DATA_GROUP[k] === g) });
      throw forbidden("hr.group_not_yours");
    }
    const out = await applyRecordChanges(c, u.username, no, x.changes!, x.reason!);
    for (const g of groupsOf(x.changes!)) await informParties(c, GROUP_RIGHTS[g].inform, e.ministry_id, "hr.record_changed", { employee: no, group: g, by: u.username });
    return { ...out, groups: groupsOf(x.changes!) };
  });
}

/* ---------------- G3: sovereign data, requested by the employer and approved centrally ---------------- */

export async function requestRecordChange(u: AuthUser, no: string, x: { changes?: Record<string, any>; reason?: string }) {
  mustHr(u);
  checkChanges(x?.changes, x?.reason);
  const groups = groupsOf(x.changes!);
  if (groups.length !== 1 || groups[0] !== "G3") throw badRequest("hr.request_g3_only");
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [no])).rows[0];
    if (!e) throw notFound();
    const m = scopeOf(u);
    if (m && e.ministry_id !== m) throw forbidden();
    const party = await partyOf(c, u, e.ministry_id);
    if (!GROUP_RIGHTS.G3.request.includes(party ?? "")) throw forbidden("hr.group_not_yours");
    if ((await c.query("SELECT 1 FROM hr_record_requests WHERE employee_no = $1 AND status = 'PENDING'", [no])).rows[0]) throw conflict("hr.request_pending");
    const ref = `RR-${new Date().getUTCFullYear()}-${String((await c.query("SELECT nextval('hr_record_request_seq') AS n")).rows[0].n).padStart(5, "0")}`;
    const r = (await c.query(`INSERT INTO hr_record_requests (ref, employee_no, data_group, changes, reason, requested_by, requested_party) VALUES ($1,$2,'G3',$3,$4,$5,$6) RETURNING id`,
      [ref, no, x.changes, x.reason!.trim(), u.username, party])).rows[0];
    await audit(c, { actor: u.username, action: "hr.record_request", entity: "employee", entityId: no, data: { ref, changes: x.changes, reason: x.reason } });
    await informParties(c, ["P1"], e.ministry_id, "hr.record_request", { ref, employee: no });
    return { id: r.id, ref, status: "PENDING" };
  });
}
export async function recordRequests(u: AuthUser, status?: string) {
  mustRead(u);
  const m = scopeOf(u);
  const p1 = (await partyOf(db(), u, null)) === "P1";
  const rows = (await db().query(
    `SELECT r.*, e.full_name_ar, e.full_name_en, e.ministry_id FROM hr_record_requests r JOIN payroll_employees e ON e.employee_no = r.employee_no
      WHERE ($1::text IS NULL OR e.ministry_id = $1) AND ($2::text IS NULL OR r.status = $2) ORDER BY (r.status = 'PENDING') DESC, r.id DESC LIMIT 200`, [m, status ?? null])).rows;
  return rows.map(r => ({ ...r, actions: p1 && r.status === "PENDING" && r.requested_by !== u.username ? ["approve", "reject"] : [] }));
}
/** Central administration (P1) gives the definitive approval of a sovereign-data change. */
export async function decideRecordRequest(u: AuthUser, id: number, x: { decision: string; note?: string }) {
  if (!["approve", "reject"].includes(x?.decision)) throw badRequest("hr.invalid_decision");
  return tx(async c => {
    const r = (await c.query("SELECT r.*, e.ministry_id FROM hr_record_requests r JOIN payroll_employees e ON e.employee_no = r.employee_no WHERE r.id = $1 FOR UPDATE OF r", [id])).rows[0];
    if (!r) throw notFound();
    if ((await partyOf(c, u, r.ministry_id)) !== "P1") throw forbidden("hr.central_approval_only");
    if (r.status !== "PENDING") throw conflict("hr.already_decided");
    if (r.requested_by === u.username) throw forbidden("hr.not_own_request");
    if (x.decision === "reject" && !text(x.note, 10)) throw badRequest("hr.reason_required");
    if (x.decision === "approve") await applyRecordChanges(c, u.username, r.employee_no, r.changes, `${r.ref}: ${r.reason}`);
    await c.query("UPDATE hr_record_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1",
      [id, x.decision === "approve" ? "APPROVED" : "REJECTED", u.username, x.note?.trim() || null]);
    await audit(c, { actor: u.username, action: `hr.record_request_${x.decision}`, entity: "employee", entityId: r.employee_no, data: { ref: r.ref, note: x.note } });
    await informParties(c, ["P4", ...GROUP_RIGHTS.G3.inform], r.ministry_id, x.decision === "approve" ? "hr.record_request_approved" : "hr.record_request_rejected", { ref: r.ref, employee: r.employee_no });
    return { status: x.decision === "approve" ? "APPROVED" : "REJECTED" };
  });
}
export const dataGroups = (u: AuthUser) => { mustRead(u); return { fields: DATA_GROUP, rights: GROUP_RIGHTS }; };

/** Checks the fields and values of a change to a staff record (also used by corrections). */
export function checkChanges(ch: Record<string, any> | undefined, reason: string | undefined) {
  if (!ch || !Object.keys(ch).length) throw badRequest("hr.no_change");
  if (!text(reason, 10)) throw badRequest("hr.reason_required");
  for (const [k, v] of Object.entries(ch)) {
    const f = FIELDS[k];
    if (!f) throw badRequest("hr.unknown_field", { field: k });
    if (v !== null && v !== "" && f.check && !f.check(v)) throw badRequest("hr.invalid_value", { field: k });
  }
}

/** Applies checked changes inside a transaction, keeping each old and new value with the reason. */
export async function applyRecordChanges(c: Db, actor: string, no: string, ch: Record<string, any>, reason: string) {
  checkChanges(ch, reason);
  const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = $1 FOR UPDATE", [no])).rows[0];
  if (!e) throw notFound();
  for (const k of ["lineManager", "operationalManager"]) {
    if (!ch[k]) continue;
    if (ch[k] === no) throw badRequest("hr.self_manager");
    if (!(await c.query("SELECT 1 FROM payroll_employees WHERE employee_no = $1 AND active", [ch[k]])).rows[0]) throw badRequest("hr.unknown_employee");
  }
  if (ch.statusCode && !(await c.query("SELECT 1 FROM hr_status_codes WHERE code = $1", [ch.statusCode])).rows[0]) throw badRequest("hr.unknown_status");
  if (ch.employmentType === "CONTRACT" && !ch.contractEnd && !e.contract_end) throw badRequest("hr.contract_end_required");
  const changed: string[] = [];
  for (const [k, v] of Object.entries(ch)) {
    const col = FIELDS[k].col;
    const old = e[col] instanceof Date ? e[col].toISOString().slice(0, 10) : e[col] == null ? null : String(e[col]);
    const nv = v === "" || v === null ? null : String(v);
    if (old === nv) continue;
    await c.query(`UPDATE payroll_employees SET ${col} = $2 WHERE employee_no = $1`, [no, nv]);
    await c.query("INSERT INTO hr_record_changes (employee_no, field, old_value, new_value, reason, changed_by) VALUES ($1,$2,$3,$4,$5,$6)", [no, k, old, nv, reason.trim(), actor]);
    changed.push(k);
  }
  if (!changed.length) throw badRequest("hr.no_change");
  await audit(c, { actor, action: "hr.record_change", entity: "employee", entityId: no, data: { fields: changed, reason } });
  return { changed };
}

export async function record(u: AuthUser, no: string) {
  mustRead(u);
  const c = db();
  const e = (await c.query(
    `SELECT e.*, e.birth_date::text AS birth_date, e.hire_date::text AS hire_date, e.exit_date::text AS exit_date, e.contract_end::text AS contract_end, e.position_since::text AS position_since,
            e.monthly_gross::float8 AS monthly_gross, e.monthly_net::float8 AS monthly_net, p.title_en, p.title_ar, p.title_fr, p.job_code, p.hr_unit, p.category,
            hu.name_en AS unit_en, hu.name_ar AS unit_ar, hu.name_fr AS unit_fr, lm.full_name_ar AS line_manager_ar, lm.full_name_en AS line_manager_en,
            om.full_name_ar AS operational_manager_ar, om.full_name_en AS operational_manager_en, sc.name_en AS status_en, sc.name_ar AS status_ar, sc.name_fr AS status_fr
       FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id LEFT JOIN hr_units hu ON hu.id = p.hr_unit
       LEFT JOIN payroll_employees lm ON lm.employee_no = e.line_manager LEFT JOIN payroll_employees om ON om.employee_no = e.operational_manager
       LEFT JOIN hr_status_codes sc ON sc.code = e.status_code WHERE e.employee_no = $1`, [no])).rows[0];
  if (!e) throw notFound();
  const m = scopeOf(u);
  if (m && e.ministry_id !== m) throw forbidden();
  const age = e.birth_date ? Math.floor((Date.now() - Date.parse(e.birth_date)) / (365.25 * 864e5)) : null;
  const ra = await retirementAge(c);
  const retiresOn = e.birth_date ? `${Number(e.birth_date.slice(0, 4)) + ra}${e.birth_date.slice(4)}` : null;
  const party = await partyOf(c, u, e.ministry_id);
  return {
    employee: { ...e, age, retires_on: retiresOn },
    party, groups: DATA_GROUP,
    amend: Object.entries(GROUP_RIGHTS).filter(([, g]) => g.amend.includes(party ?? "")).map(([k]) => k),
    request: Object.entries(GROUP_RIGHTS).filter(([k, g]) => k === "G3" && g.request.includes(party ?? "")).map(([k]) => k),
    requests: (await c.query("SELECT id, ref, changes, reason, requested_by, status, decided_by, decided_at, decision_note, created_at FROM hr_record_requests WHERE employee_no = $1 ORDER BY id DESC LIMIT 20", [no])).rows,
    changes: (await c.query("SELECT field, old_value, new_value, reason, changed_by, changed_at FROM hr_record_changes WHERE employee_no = $1 ORDER BY changed_at DESC LIMIT 200", [no])).rows,
    skills: (await c.query("SELECT es.skill, es.level, es.source, es.assessed_on::text AS assessed_on, s.name_en, s.name_ar, s.name_fr, s.category FROM hr_employee_skills es JOIN hr_skills s ON s.code = es.skill WHERE es.employee_no = $1 ORDER BY s.category, s.code", [no])).rows,
    experiences: (await c.query("SELECT id, kind, title, organisation, date_from::text AS date_from, date_to::text AS date_to, description, skills FROM hr_experiences WHERE employee_no = $1 ORDER BY date_from DESC", [no])).rows,
    documents: (await c.query(
      `SELECT d.id, d.ref, d.kind, d.title, d.storage, d.edm_address, d.pages, d.uploaded_by, d.uploaded_at,
              (SELECT COUNT(*)::int FROM hr_document_access a WHERE a.document_id = d.id) AS accesses FROM hr_documents d WHERE d.employee_no = $1 ORDER BY d.id DESC`, [no])).rows,
    positions: (await c.query("SELECT position_id, start_date::text AS start_date, end_date::text AS end_date, action_ref FROM hr_position_occupancy WHERE employee_no = $1 ORDER BY start_date DESC", [no])).rows,
    team: (await c.query("SELECT employee_no, full_name_ar, full_name_en, position_id FROM payroll_employees WHERE active AND (line_manager = $1 OR operational_manager = $1) ORDER BY employee_no", [no])).rows,
  };
}

export async function setSkill(u: AuthUser, no: string, x: any) {
  mustHr(u);
  if (!code(x?.skill) || !(Number(x.level) >= 0 && Number(x.level) <= 4) || !["DECLARED", "ASSESSMENT", "TRAINING", "APPRAISAL"].includes(x.source ?? "ASSESSMENT")) throw badRequest("hr.invalid_skill");
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [no])).rows[0];
    if (!e) throw notFound();
    const m = scopeOf(u); if (m && e.ministry_id !== m) throw forbidden();
    if (!(await c.query("SELECT 1 FROM hr_skills WHERE code = $1", [x.skill])).rows[0]) throw badRequest("hr.unknown_skill", { skill: x.skill });
    if (Number(x.level) === 0) await c.query("DELETE FROM hr_employee_skills WHERE employee_no = $1 AND skill = $2", [no, x.skill]);
    else await c.query(`INSERT INTO hr_employee_skills (employee_no, skill, level, source, assessed_on, recorded_by) VALUES ($1,$2,$3,$4,$5,$6)
                        ON CONFLICT (employee_no, skill) DO UPDATE SET level = EXCLUDED.level, source = EXCLUDED.source, assessed_on = EXCLUDED.assessed_on, recorded_by = EXCLUDED.recorded_by`,
      [no, x.skill, Number(x.level), x.source ?? "ASSESSMENT", x.assessedOn ?? new Date().toISOString().slice(0, 10), u.username]);
    await audit(c, { actor: u.username, action: "hr.skill_assess", entity: "employee", entityId: no, data: { skill: x.skill, level: Number(x.level), source: x.source } });
    return { ok: true };
  });
}
export async function addExperience(u: AuthUser, no: string, x: any) {
  mustHr(u);
  const KINDS = ["INTERNAL_PROJECT", "EXTERNAL_PROJECT", "PREVIOUS_EMPLOYMENT", "MISSION", "OTHER"];
  if (!KINDS.includes(x?.kind) || !text(x.title, 3) || !isDate(x.dateFrom) || (x.dateTo && (!isDate(x.dateTo) || x.dateTo < x.dateFrom))) throw badRequest("hr.invalid_experience");
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [no])).rows[0];
    if (!e) throw notFound();
    const m = scopeOf(u); if (m && e.ministry_id !== m) throw forbidden();
    const skills: string[] = Array.isArray(x.skills) ? x.skills : [];
    for (const s of skills) if (!(await c.query("SELECT 1 FROM hr_skills WHERE code = $1", [s])).rows[0]) throw badRequest("hr.unknown_skill", { skill: s });
    const r = (await c.query("INSERT INTO hr_experiences (employee_no, kind, title, organisation, date_from, date_to, description, skills, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
      [no, x.kind, x.title.trim(), x.organisation ?? null, x.dateFrom, x.dateTo ?? null, x.description ?? null, skills, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "hr.experience_add", entity: "employee", entityId: no, data: { kind: x.kind, title: x.title } });
    return { id: r.id };
  });
}
export async function statusCodes(u: AuthUser) { mustRead(u); return (await db().query("SELECT * FROM hr_status_codes ORDER BY code")).rows; }

/* ---------------- staff documents ---------------- */

const DOC_KINDS = ["CIVIL_SERVICE_ID", "EMPLOYMENT_LETTER", "PROMOTION_LETTER", "BIRTH_CERTIFICATE", "DEGREE", "PROFESSIONAL_QUALIFICATION", "NATIONAL_ID", "OTHER"];
const isJpeg = (b: Buffer) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
/** A document kept in the database (scanned pages, JPEG) or as an address in an EDM system. */
export async function addDocument(u: AuthUser, no: string, x: any) {
  mustHr(u);
  if (!DOC_KINDS.includes(x?.kind) || !text(x.title, 3)) throw badRequest("hr.invalid_document");
  const pages: string[] = Array.isArray(x.pages) ? x.pages : [];
  if (!x.edmAddress && !pages.length) throw badRequest("hr.document_pages_required");
  if (x.edmAddress && !/^(https?|edm):\/\/\S{3,}$/.test(x.edmAddress)) throw badRequest("hr.invalid_edm_address");
  if (pages.length > 30) throw badRequest("hr.too_many_pages");
  const bufs = pages.map(p => Buffer.from(String(p).replace(/^data:image\/jpeg;base64,/, ""), "base64"));
  if (bufs.some(b => !isJpeg(b) || b.length > 3_000_000)) throw badRequest("hr.pages_must_be_jpeg");
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [no])).rows[0];
    if (!e) throw notFound();
    const m = scopeOf(u); if (m && e.ministry_id !== m) throw forbidden();
    const ref = `DOC-${String((await c.query("SELECT nextval('hr_document_seq') AS n")).rows[0].n).padStart(6, "0")}`;
    const hash = bufs.length ? crypto.createHash("sha256").update(Buffer.concat(bufs)).digest("hex") : null;
    const d = (await c.query("INSERT INTO hr_documents (ref, employee_no, kind, title, storage, edm_address, pages, sha256, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
      [ref, no, x.kind, x.title.trim(), x.edmAddress ? "EDM" : "DATABASE", x.edmAddress ?? null, bufs.length, hash, u.username])).rows[0];
    for (const [i, b] of bufs.entries()) await c.query("INSERT INTO hr_document_pages (document_id, page_no, jpeg_b64) VALUES ($1,$2,$3)", [d.id, i + 1, b.toString("base64")]);
    await audit(c, { actor: u.username, action: "hr.document_add", entity: "employee", entityId: no, data: { ref, kind: x.kind, pages: bufs.length, sha256: hash, edm: x.edmAddress } });
    return { id: d.id, ref };
  });
}
async function docFor(c: Db, u: AuthUser, id: number) {
  const d = (await c.query("SELECT d.*, e.ministry_id, e.full_name_ar, e.full_name_en FROM hr_documents d JOIN payroll_employees e ON e.employee_no = d.employee_no WHERE d.id = $1", [id])).rows[0];
  if (!d) throw notFound();
  const m = scopeOf(u); if (m && d.ministry_id !== m) throw forbidden();
  return d;
}
async function whoIs(c: Db, u: AuthUser) {
  const r = (await c.query("SELECT full_name_en, full_name_ar FROM users WHERE id = $1", [u.id])).rows[0];
  return r?.full_name_en || r?.full_name_ar || u.username;
}
/** Viewing a document: pages returned for the watermarked viewer; the view is logged. */
export async function viewDocument(u: AuthUser, id: number) {
  mustRead(u);
  return tx(async c => {
    const d = await docFor(c, u, id);
    const name = await whoIs(c, u);
    await c.query("INSERT INTO hr_document_access (document_id, action, username, full_name) VALUES ($1,'VIEW',$2,$3)", [id, u.username, name]);
    await audit(c, { actor: u.username, action: "hr.document_view", entity: "hr_document", entityId: id, data: { ref: d.ref } });
    const pages = (await c.query("SELECT page_no, jpeg_b64 FROM hr_document_pages WHERE document_id = $1 ORDER BY page_no", [id])).rows;
    const access = (await c.query("SELECT action, username, full_name, at FROM hr_document_access WHERE document_id = $1 ORDER BY at DESC LIMIT 100", [id])).rows;
    return { document: { id: d.id, ref: d.ref, kind: d.kind, title: d.title, storage: d.storage, edm_address: d.edm_address, employee_no: d.employee_no, sha256: d.sha256 },
      viewer: { username: u.username, name, at: new Date().toISOString() }, pages: pages.map((p: any) => `data:image/jpeg;base64,${p.jpeg_b64}`), access };
  });
}
/** A printed copy (PDF): every page stamped with who printed it and when, the print logged. */
export async function printDocument(u: AuthUser, id: number) {
  mustRead(u);
  return tx(async c => {
    const d = await docFor(c, u, id);
    if (d.storage !== "DATABASE") throw conflict("hr.document_in_edm");
    const name = await whoIs(c, u);
    const at = new Date();
    const stamp = `${d.ref} · ${d.employee_no} · Printed by ${name} (${u.username}) on ${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
    const doc = new PdfDoc({ title: `${d.ref} ${d.title}`, author: "ZenithCore HR", lang: "en", rtl: false, keywords: d.ref });
    const pages = (await c.query("SELECT jpeg_b64 FROM hr_document_pages WHERE document_id = $1 ORDER BY page_no", [id])).rows;
    pages.forEach((p: any, i: number) => {
      const img = doc.jpeg(Buffer.from(p.jpeg_b64, "base64"));
      const page = doc.addPage();
      const maxW = A4.w - 60, maxH = A4.h - 110, k = Math.min(maxW / img.w, maxH / img.h);
      const w = img.w * k, h = img.h * k;
      page.image(img.name, (A4.w - w) / 2, 50 + (maxH - h) / 2, w, h);
      const line = shapeLine(stamp, { rtl: false });
      const size = Math.min(8, 8 * (A4.w - 60) / Math.max(1, measure(stamp, 8, { rtl: false })));
      page.text(line, 30, A4.h - 30, size, [0.62, 0.11, 0.11]);
      page.text(shapeLine(`${stamp} · page ${i + 1}/${pages.length}`, { rtl: false }), 30, 25, size, [0.62, 0.11, 0.11]);
      page.text(shapeLine(`${u.username} · ${at.toISOString().slice(0, 10)}`, { rtl: false }), 140, 300, 40, [0.62, 0.11, 0.11], undefined, { rotate: 40, alpha: 0.12 });
    });
    await c.query("INSERT INTO hr_document_access (document_id, action, username, full_name) VALUES ($1,'PRINT',$2,$3)", [id, u.username, name]);
    await audit(c, { actor: u.username, action: "hr.document_print", entity: "hr_document", entityId: id, data: { ref: d.ref, pages: pages.length } });
    return { pdf: doc.save(), filename: `${d.ref}.pdf` };
  });
}

/* ---------------- workforce: dashboard and forecast ---------------- */

/** Workforce by category, type of employment, age, gender, education and organisation; positions; retirements to come. */
export async function workforce(u: AuthUser) {
  mustRead(u);
  const c = db(), m = scopeOf(u), ra = await retirementAge(c);
  const where = `e.active ${m ? "AND e.ministry_id = $1" : ""}`, vals = m ? [m] : [];
  const by = async (expr: string) => (await c.query(`SELECT ${expr} AS k, COUNT(*)::int AS n, SUM(e.monthly_gross)::float8 AS gross FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id
                                                      WHERE ${where} GROUP BY 1 ORDER BY 1`, vals)).rows;
  const y = new Date().getUTCFullYear();
  const retirements = (await c.query(
    `SELECT EXTRACT(YEAR FROM e.birth_date)::int + $${vals.length + 1} AS year, COUNT(*)::int AS n FROM payroll_employees e WHERE ${where} AND e.birth_date IS NOT NULL
      AND EXTRACT(YEAR FROM e.birth_date)::int + $${vals.length + 1} BETWEEN $${vals.length + 2} AND $${vals.length + 2} + 9 GROUP BY 1 ORDER BY 1`, [...vals, ra, y])).rows;
  const positions = (await c.query(
    `SELECT p.ministry_id AS k, COUNT(*)::int AS total, COUNT(e.employee_no)::int AS occupied, COUNT(*) FILTER (WHERE e.employee_no IS NULL AND p.funded)::int AS vacant,
            COUNT(*) FILTER (WHERE NOT p.funded)::int AS unfunded FROM hr_positions p LEFT JOIN payroll_employees e ON e.position_id = p.id AND e.active
      WHERE p.active ${m ? "AND p.ministry_id = $1" : ""} GROUP BY 1 ORDER BY 1`, vals)).rows;
  const total = (await c.query(`SELECT COUNT(*)::int AS n, AVG(EXTRACT(YEAR FROM age(e.birth_date)))::float8 AS avg_age FROM payroll_employees e WHERE ${where}`, vals)).rows[0];
  return {
    total: total.n, averageAge: total.avg_age == null ? null : Math.round(total.avg_age * 10) / 10, retirementAge: ra,
    byCategory: await by("COALESCE(p.category, '—')"), byEmployment: await by("e.employment_type"), byGender: await by("COALESCE(e.gender, '—')"),
    byEducation: await by("COALESCE(e.education, '—')"), byMinistry: await by("e.ministry_id"), byStatus: await by("e.status_code"),
    byAge: await by("CASE WHEN e.birth_date IS NULL THEN '—' WHEN age(e.birth_date) < interval '30 years' THEN '<30' WHEN age(e.birth_date) < interval '40 years' THEN '30-39' WHEN age(e.birth_date) < interval '50 years' THEN '40-49' WHEN age(e.birth_date) < interval '55 years' THEN '50-54' ELSE '55+' END"),
    retirements, positions,
  };
}

/**
 * Forecast of jobs and skills over a horizon: for each job, the positions, the staff in them,
 * who retires within the horizon, the staff needed at the end of it (positions − remaining),
 * and for each required skill how many of the remaining staff hold it at the level required.
 */
export async function jobsForecast(u: AuthUser, years = 5) {
  mustRead(u);
  const c = db(), m = scopeOf(u), ra = await retirementAge(c);
  const n = Math.min(15, Math.max(1, Number(years) || 5)), y = new Date().getUTCFullYear();
  const jobs = (await c.query("SELECT code, title_en, title_ar, title_fr, family, key_job FROM hr_jobs WHERE active ORDER BY family, code")).rows;
  const out: any[] = [];
  for (const j of jobs) {
    const staff = (await c.query(
      `SELECT e.employee_no, e.birth_date FROM payroll_employees e JOIN hr_positions p ON p.id = e.position_id WHERE e.active AND p.job_code = $1 ${m ? "AND e.ministry_id = $2" : ""}`, m ? [j.code, m] : [j.code])).rows;
    const positions = Number((await c.query(`SELECT COUNT(*)::int AS n FROM hr_positions WHERE active AND funded AND job_code = $1 ${m ? "AND ministry_id = $2" : ""}`, m ? [j.code, m] : [j.code])).rows[0].n);
    const retiring = staff.filter((s: any) => s.birth_date && new Date(s.birth_date).getUTCFullYear() + ra <= y + n);
    const remaining = staff.filter((s: any) => !retiring.includes(s)).map((s: any) => s.employee_no);
    const skills = (await c.query(
      `SELECT js.skill, js.level, s.name_en, s.name_ar, s.name_fr, (SELECT COUNT(*)::int FROM hr_employee_skills es WHERE es.skill = js.skill AND es.level >= js.level AND es.employee_no = ANY($2::text[])) AS holders
         FROM hr_job_skills js JOIN hr_skills s ON s.code = js.skill WHERE js.job = $1 ORDER BY js.skill`, [j.code, remaining])).rows;
    out.push({ ...j, positions, staff: staff.length, retiring: retiring.length, remaining: remaining.length, needed: Math.max(0, positions - remaining.length),
      skills: skills.map((s: any) => ({ ...s, gap: Math.max(0, remaining.length - s.holders) })) });
  }
  return { horizon: n, toYear: y + n, retirementAge: ra, jobs: out };
}

/* ---------------- employee listing (FP 8.21.8) ---------------- */

const LIST_COLS: Record<string, string> = {
  employee_no: "e.employee_no", full_name_ar: "e.full_name_ar", full_name_en: "e.full_name_en", national_id: "e.national_id", ministry_id: "e.ministry_id",
  designation: "COALESCE(p.title_en, '')", designation_ar: "COALESCE(p.title_ar, '')", designation_fr: "COALESCE(p.title_fr, '')", job_code: "p.job_code", grade: "e.grade", category: "p.category", birth_date: "e.birth_date::text",
  age: "EXTRACT(YEAR FROM age(e.birth_date))::int", gender: "e.gender", education: "e.education", qualification: "e.qualification", address: "e.address", governorate: "e.governorate",
  phone: "e.phone", email: "e.email", hire_date: "e.hire_date::text", employment_type: "e.employment_type", status_code: "e.status_code", monthly_gross: "e.monthly_gross::float8",
  line_manager: "e.line_manager", unit: "p.hr_unit", position_id: "e.position_id",
};
export const LISTING_COLUMNS = Object.keys(LIST_COLS);
/** Employee listing: chosen columns, selected by age, education, organisation, employee number range, salary range… */
export async function employeeListing(u: AuthUser, q: URLSearchParams) {
  mustRead(u);
  const m = scopeOf(u);
  const cols = (q.get("columns") ?? "employee_no,full_name_ar,designation,grade,birth_date,education,address").split(",").filter(Boolean);
  if (!cols.length || cols.some(cn => !LIST_COLS[cn])) throw badRequest("hr.invalid_columns");
  const vals: any[] = [], where = ["e.active"];
  const add = (sql: string, v: any) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  if (m) add("e.ministry_id = ?", m);
  const num = (k: string) => q.get(k) != null && q.get(k) !== "" ? Number(q.get(k)) : null;
  if (q.get("ministry")) add("e.ministry_id = ?", q.get("ministry"));
  if (q.get("unit")) add("p.hr_unit = ?", q.get("unit"));
  if (q.get("education")) add("e.education = ?", q.get("education"));
  if (q.get("employmentType")) add("e.employment_type = ?", q.get("employmentType"));
  if (q.get("gender")) add("e.gender = ?", q.get("gender"));
  if (q.get("grade")) add("e.grade = ?", q.get("grade"));
  if (q.get("job")) add("p.job_code = ?", q.get("job"));
  if (num("ageMin") != null) add("age(e.birth_date) >= make_interval(years => ?::int)", num("ageMin"));
  if (num("ageMax") != null) add("age(e.birth_date) < make_interval(years => ?::int + 1)", num("ageMax"));
  if (num("salaryMin") != null) add("e.monthly_gross >= ?", num("salaryMin"));
  if (num("salaryMax") != null) add("e.monthly_gross <= ?", num("salaryMax"));
  if (q.get("noFrom")) add("e.employee_no >= ?", q.get("noFrom"));
  if (q.get("noTo")) add("e.employee_no <= ?", q.get("noTo"));
  return (await db().query(`SELECT ${cols.map(cn => `${LIST_COLS[cn]} AS ${cn}`).join(", ")} FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id
                             WHERE ${where.join(" AND ")} ORDER BY e.employee_no LIMIT 20000`, vals)).rows;
}
