/**
 * Remote biometric enrolment (FP 8.2.1).
 *
 * Fingerprints and faces are captured at enrolment stations (third-party devices and ABIS); what
 * can be done remotely is everything around the capture:
 *  - the official books an appointment at the nearest station from the portal (or HR books it
 *    for them), and HR confirms the date and time;
 *  - a new recruit is booked at the MoAD station as soon as the hire is approved;
 *  - the appointment closes by itself when the ABIS reports the enrolment;
 *  - Ministry of Finance HR validates the enrolments collected at start-up (the identity matches
 *    the record, the capture quality is enough, no open duplicate case) before they are relied on.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { biometricRule } from "./biometrics.service.js";

const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const today = () => new Date().toISOString().slice(0, 10);
const scopeOf = (u: AuthUser) => ["HR_OFFICER", "MINISTRY_APPROVER"].includes(u.role) && u.orgId !== "MOF" ? u.orgId : null;
const mofHr = (u: AuthUser) => u.role === "HR_OFFICER" && u.orgId === "MOF";
/** The station that enrols new recruits (MoAD). */
export const RECRUITMENT_STATION = "ST-DAM-MOAD-01";

async function stationOk(c: Db, id: string) {
  if (!(await c.query("SELECT 1 FROM biometric_stations WHERE id = $1 AND active", [id])).rows[0]) throw badRequest("biometric.unknown_station");
}
async function create(c: Db, actor: string, employeeNo: string, channel: string, x: { stationId: string; preferredOn: string; phone?: string; note?: string }) {
  await stationOk(c, x.stationId);
  if (!isDate(x.preferredOn) || x.preferredOn < today()) throw badRequest("biometric.invalid_date");
  if (x.phone && !/^[+0-9 -]{6,20}$/.test(x.phone)) throw badRequest("hr.invalid_value", { field: "phone" });
  if ((await c.query("SELECT 1 FROM bio_appointments WHERE employee_no = $1 AND status IN ('REQUESTED','SCHEDULED')", [employeeNo])).rows[0]) throw conflict("biometric.appointment_open");
  const ref = `BA-${today().slice(0, 4)}-${String((await c.query("SELECT nextval('bio_appointment_seq') AS n")).rows[0].n).padStart(5, "0")}`;
  const r = (await c.query(`INSERT INTO bio_appointments (ref, employee_no, channel, station_id, preferred_on, phone, note, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [ref, employeeNo, channel, x.stationId, x.preferredOn, x.phone?.trim() || null, x.note?.trim() || null, actor])).rows[0];
  await audit(c, { actor, action: "biometric.appointment_requested", entity: "employee", entityId: employeeNo, data: { ref, station: x.stationId, channel, preferredOn: x.preferredOn } });
  const m = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  await notify(c, { role: "HR_OFFICER", orgId: m?.ministry_id ?? "MOF", key: "biometric.appointment_requested", params: { ref, employee: employeeNo } });
  return { id: r.id, ref, status: "REQUESTED" };
}

/** A hire approved: the recruit is booked at the MoAD station (called inside the hire's transaction). */
export async function bookRecruit(c: Db, actor: string, employeeNo: string) {
  if (!(await c.query("SELECT 1 FROM biometric_stations WHERE id = $1 AND active", [RECRUITMENT_STATION])).rows[0]) return null;
  if ((await c.query("SELECT 1 FROM bio_appointments WHERE employee_no = $1 AND status IN ('REQUESTED','SCHEDULED')", [employeeNo])).rows[0]) return null;
  const on = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
  return create(c, actor, employeeNo, "RECRUITMENT", { stationId: RECRUITMENT_STATION, preferredOn: on, note: "New recruit – enrolment at the MoAD before the first pay" });
}
/** The ABIS reported an enrolment: the open appointment is done. */
export async function closeOnEnrolment(c: Db, employeeNo: string) {
  await c.query("UPDATE bio_appointments SET status = 'DONE', handled_by = 'ABIS' WHERE employee_no = $1 AND status IN ('REQUESTED','SCHEDULED')", [employeeNo]);
}

/* ---------------- the official, in the portal ---------------- */

async function self(c: Db, u: AuthUser) {
  if (u.role !== "EMPLOYEE") throw forbidden();
  const e = (await c.query("SELECT e.* FROM users u JOIN payroll_employees e ON e.employee_no = u.employee_no WHERE u.id = $1", [u.id])).rows[0];
  if (!e) throw forbidden("portal.no_record");
  return e;
}
export async function myEnrolment(u: AuthUser) {
  const c = db(), e = await self(c, u);
  const [en, ver, appt, stations, rule] = await Promise.all([
    c.query("SELECT enrolment_ref, station_id, source, modalities, quality, captured_at, status, validated_at FROM biometric_enrolments WHERE employee_no = $1 ORDER BY captured_at DESC LIMIT 3", [e.employee_no]),
    c.query("SELECT verification_ref, purpose, result, verified_at, station_id FROM biometric_verifications WHERE employee_no = $1 ORDER BY verified_at DESC LIMIT 1", [e.employee_no]),
    c.query("SELECT id, ref, station_id, preferred_on::text AS preferred_on, status, scheduled_at, note, channel FROM bio_appointments WHERE employee_no = $1 ORDER BY id DESC LIMIT 5", [e.employee_no]),
    c.query("SELECT id, name, location, org_id FROM biometric_stations WHERE active ORDER BY org_id = $1 DESC, id", [e.ministry_id]),
    biometricRule(c),
  ]);
  return { enrolled: e.biometric_enrolled, enrolments: en.rows, lastVerification: ver.rows[0] ?? null, appointments: appt.rows, stations: stations.rows,
    proofOfLifeMonths: rule.proofOfLifeMonths };
}
export async function bookOwn(u: AuthUser, x: { stationId: string; preferredOn: string; phone?: string }) {
  return tx(async c => { const e = await self(c, u); return create(c, u.username, e.employee_no, "PORTAL", x); });
}
export async function cancelOwn(u: AuthUser, id: number) {
  return tx(async c => {
    const e = await self(c, u);
    const a = (await c.query("SELECT * FROM bio_appointments WHERE id = $1 AND employee_no = $2 FOR UPDATE", [id, e.employee_no])).rows[0];
    if (!a) throw notFound();
    if (!["REQUESTED", "SCHEDULED"].includes(a.status)) throw conflict("biometric.appointment_closed");
    await c.query("UPDATE bio_appointments SET status = 'CANCELLED', handled_by = $2 WHERE id = $1", [id, u.username]);
    await audit(c, { actor: u.username, action: "biometric.appointment_cancelled", entity: "employee", entityId: e.employee_no, data: { ref: a.ref } });
    return { status: "CANCELLED" };
  });
}

/* ---------------- HR ---------------- */

export async function appointments(u: AuthUser, status?: string) {
  if (!["HR_OFFICER", "ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  const m = scopeOf(u);
  return (await db().query(
    `SELECT a.id, a.ref, a.employee_no, a.channel, a.station_id, a.preferred_on::text AS preferred_on, a.phone, a.status, a.scheduled_at, a.note, a.requested_by, a.requested_at,
            e.full_name_ar, e.full_name_en, e.ministry_id, s.name AS station_name, s.location
       FROM bio_appointments a JOIN payroll_employees e ON e.employee_no = a.employee_no JOIN biometric_stations s ON s.id = a.station_id
      WHERE ($1::text IS NULL OR e.ministry_id = $1) AND ($2::text IS NULL OR a.status = $2) ORDER BY (a.status IN ('REQUESTED','SCHEDULED')) DESC, a.preferred_on, a.id LIMIT 300`, [m, status ?? null])).rows;
}
export async function bookFor(u: AuthUser, x: { employeeNo: string; stationId: string; preferredOn: string; phone?: string; note?: string }) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  return tx(async c => {
    const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1 AND active", [x?.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    const m = scopeOf(u);
    if (m && e.ministry_id !== m) throw forbidden();
    return create(c, u.username, x.employeeNo, "HR", x);
  });
}
export async function schedule(u: AuthUser, id: number, x: { at: string; note?: string }) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  if (typeof x?.at !== "string" || isNaN(Date.parse(x.at)) || Date.parse(x.at) < Date.now()) throw badRequest("biometric.invalid_date");
  return tx(async c => {
    const a = (await c.query("SELECT a.*, e.ministry_id FROM bio_appointments a JOIN payroll_employees e ON e.employee_no = a.employee_no WHERE a.id = $1 FOR UPDATE OF a", [id])).rows[0];
    if (!a) throw notFound();
    const m = scopeOf(u);
    if (m && a.ministry_id !== m) throw forbidden();
    if (!["REQUESTED", "SCHEDULED"].includes(a.status)) throw conflict("biometric.appointment_closed");
    await c.query("UPDATE bio_appointments SET status = 'SCHEDULED', scheduled_at = $2, note = COALESCE($3, note), handled_by = $4 WHERE id = $1", [id, x.at, x.note?.trim() || null, u.username]);
    await audit(c, { actor: u.username, action: "biometric.appointment_scheduled", entity: "employee", entityId: a.employee_no, data: { ref: a.ref, at: x.at } });
    const owner = (await c.query("SELECT id FROM users WHERE employee_no = $1 AND active", [a.employee_no])).rows[0];
    if (owner) await notify(c, { userId: owner.id, key: "biometric.appointment_scheduled", params: { ref: a.ref, at: x.at.slice(0, 16).replace("T", " ") } });
    return { status: "SCHEDULED" };
  });
}
export async function cancel(u: AuthUser, id: number) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  return tx(async c => {
    const a = (await c.query("SELECT a.*, e.ministry_id FROM bio_appointments a JOIN payroll_employees e ON e.employee_no = a.employee_no WHERE a.id = $1 FOR UPDATE OF a", [id])).rows[0];
    if (!a) throw notFound();
    const m = scopeOf(u);
    if (m && a.ministry_id !== m) throw forbidden();
    if (!["REQUESTED", "SCHEDULED"].includes(a.status)) throw conflict("biometric.appointment_closed");
    await c.query("UPDATE bio_appointments SET status = 'CANCELLED', handled_by = $2 WHERE id = $1", [id, u.username]);
    await audit(c, { actor: u.username, action: "biometric.appointment_cancelled", entity: "employee", entityId: a.employee_no, data: { ref: a.ref } });
    return { status: "CANCELLED" };
  });
}

/** Enrolments still to validate, with the checks HR looks at. */
export async function startup(u: AuthUser) {
  if (!["HR_OFFICER", "ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  const rule = await biometricRule(db());
  const rows = (await db().query(
    `SELECT b.id, b.enrolment_ref, b.employee_no, b.station_id, b.source, b.modalities, b.quality, b.captured_at, b.status,
            e.full_name_ar, e.full_name_en, e.ministry_id, e.national_id,
            m.status AS moad_status, m.ministry_id AS moad_ministry,
            EXISTS (SELECT 1 FROM biometric_cases k WHERE k.employee_no = b.employee_no AND k.status = 'OPEN') AS open_case
       FROM biometric_enrolments b JOIN payroll_employees e ON e.employee_no = b.employee_no
       LEFT JOIN moad_registry m ON m.national_id = e.national_id
      WHERE b.status = 'ENROLLED' AND b.validated_at IS NULL AND ($1::text IS NULL OR e.ministry_id = $1) ORDER BY b.captured_at LIMIT 500`, [scopeOf(u)])).rows;
  return {
    minQuality: rule.minQuality,
    rows: rows.map((r: any) => {
      const issues = [] as string[];
      if (r.source !== "ABIS") issues.push(r.source === "MANUAL" ? "manual" : "legacy");
      if (r.quality != null && r.quality < rule.minQuality + 10) issues.push("low_quality");
      if (r.open_case) issues.push("open_case");
      if (!r.moad_status) issues.push("not_in_moad");
      else if (r.moad_status !== "ACTIVE" || r.moad_ministry !== r.ministry_id) issues.push("moad_mismatch");
      return { ...r, issues };
    }),
  };
}
/** MoF HR validates start-up enrolments (with a note); those with an open duplicate case cannot be. */
export async function validateStartup(u: AuthUser, x: { ids: number[]; note: string }) {
  if (!mofHr(u)) throw forbidden();
  if (!Array.isArray(x?.ids) || !x.ids.length || x.ids.length > 500 || !x.ids.every(Number.isInteger)) throw badRequest("biometric.invalid_selection");
  if (typeof x.note !== "string" || x.note.trim().length < 10) throw badRequest("biometric.reason_required");
  return tx(async c => {
    const rows = (await c.query(`SELECT b.id, b.employee_no, EXISTS (SELECT 1 FROM biometric_cases k WHERE k.employee_no = b.employee_no AND k.status = 'OPEN') AS open_case
                                   FROM biometric_enrolments b WHERE b.id = ANY($1) AND b.status = 'ENROLLED' AND b.validated_at IS NULL FOR UPDATE OF b`, [x.ids])).rows;
    const blocked = rows.filter((r: any) => r.open_case).map((r: any) => r.employee_no);
    if (blocked.length) throw conflict("biometric.open_case_blocks", { employees: blocked });
    if (rows.length !== x.ids.length) throw conflict("biometric.not_validatable");
    await c.query("UPDATE biometric_enrolments SET validated_by = $2, validated_at = now(), validation_note = $3 WHERE id = ANY($1)", [x.ids, u.username, x.note.trim()]);
    await audit(c, { actor: u.username, action: "biometric.startup_validated", entity: "biometric_enrolment", entityId: x.ids.join(","), data: { count: rows.length, note: x.note.trim() } });
    return { validated: rows.length };
  });
}
