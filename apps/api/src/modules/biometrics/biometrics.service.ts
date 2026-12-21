/**
 * Biometric enrolment and proof of life (FP 8.2.1).
 *
 * The biometric identification system (ABIS) does the capture and matching; ZenithCore
 * keeps the results and acts on them. It never receives fingerprints or face images.
 *  - Enrolment: the identity is checked against the payroll record (national ID); low-quality
 *    captures are refused; a re-enrolment supersedes the previous one. A match with another
 *    enrolled employee opens a duplicate case and holds the enrolment until HR decides.
 *  - Verification: a proof-of-life (or payday) check at a station, matched or not.
 *  - Cases: Ministry of Finance HR clears them (different people) or confirms them (the record
 *    is a duplicate or ghost worker; it stays out of payroll until HR ends it).
 *  - Payroll: the dated BIOMETRIC rule decides from when enrolment, and how recent a proof of
 *    life, are needed to be paid.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";

const MODALITIES = ["FINGER", "FACE", "IRIS"];
const VIEWERS = ["HR_OFFICER", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"];
const isTime = (s: any) => typeof s === "string" && !isNaN(Date.parse(s));
const refOk = (s: any) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{5,63}$/.test(s);

export interface BiometricRule { requiredForPay: boolean; proofOfLifeMonths: number | null; minQuality: number; allowManual: boolean }

/** BIOMETRIC rule in force on a date (defaults: not yet required, quality 40, no manual records). */
export async function biometricRule(c: Db, date?: string): Promise<BiometricRule> {
  const r = await getRule("BIOMETRIC", [null], date, c);
  return { requiredForPay: !!r?.requiredForPay, proofOfLifeMonths: r?.proofOfLifeMonths ?? null, minQuality: r?.minQuality ?? 40, allowManual: !!r?.allowManual };
}

async function syncEmployee(c: Db, employeeNo: string) {
  const e = (await c.query(
    "SELECT enrolment_ref, captured_at FROM biometric_enrolments WHERE employee_no = $1 AND status = 'ENROLLED' ORDER BY captured_at DESC LIMIT 1", [employeeNo])).rows[0];
  await c.query("UPDATE payroll_employees SET biometric_enrolled = $2, biometric_ref = $3, biometric_at = $4 WHERE employee_no = $1",
    [employeeNo, !!e, e?.enrolment_ref ?? null, e?.captured_at ?? null]);
}

/** Inbound from the ABIS: an enrolment result. */
export async function ingestEnrolment(clientId: string, correlationId: string, body: any) {
  const b = body ?? {};
  if (!refOk(b.enrolmentRef)) throw badRequest("biometric.invalid_ref");
  if (!Array.isArray(b.modalities) || !b.modalities.length || !b.modalities.every((m: any) => MODALITIES.includes(m))) throw badRequest("biometric.invalid_modalities");
  if (!Number.isInteger(b.quality) || b.quality < 0 || b.quality > 100) throw badRequest("biometric.invalid_quality");
  if (!isTime(b.capturedAt) || Date.parse(b.capturedAt) > Date.now() + 5 * 60_000) throw badRequest("biometric.invalid_time");
  const matches = b.matches ?? [];
  if (!Array.isArray(matches) || !matches.every((m: any) => typeof m?.employeeNo === "string" && typeof m.score === "number" && m.score > 0 && m.score <= 1)) throw badRequest("biometric.invalid_matches");
  return tx(async c => {
    const st = (await c.query("SELECT id FROM biometric_stations WHERE id = $1 AND active", [b.stationId])).rows[0];
    if (!st) throw badRequest("biometric.unknown_station");
    const emp = (await c.query("SELECT employee_no, national_id FROM payroll_employees WHERE employee_no = $1 FOR UPDATE", [b.employeeNo])).rows[0];
    if (!emp) throw badRequest("biometric.unknown_employee");
    if (emp.national_id !== b.nationalId) throw badRequest("biometric.identity_mismatch");
    if ((await c.query("SELECT 1 FROM biometric_enrolments WHERE enrolment_ref = $1", [b.enrolmentRef])).rows.length) throw conflict("biometric.duplicate_ref");
    const rule = await biometricRule(c);
    if (b.quality < rule.minQuality) throw badRequest("biometric.low_quality", { minQuality: rule.minQuality });
    const others = matches.filter((m: any) => m.employeeNo !== b.employeeNo);
    for (const m of others) if (!(await c.query("SELECT 1 FROM payroll_employees WHERE employee_no = $1", [m.employeeNo])).rows.length) throw badRequest("biometric.unknown_match");
    const status = others.length ? "DUPLICATE_SUSPECTED" : "ENROLLED";
    if (status === "ENROLLED") await c.query("UPDATE biometric_enrolments SET status = 'SUPERSEDED' WHERE employee_no = $1 AND status = 'ENROLLED'", [b.employeeNo]);
    const en = (await c.query(
      `INSERT INTO biometric_enrolments (enrolment_ref, employee_no, station_id, source, modalities, quality, captured_at, status, correlation_id, recorded_by)
       VALUES ($1,$2,$3,'ABIS',$4,$5,$6,$7,$8,$9) RETURNING id`,
      [b.enrolmentRef, b.employeeNo, st.id, b.modalities, b.quality, b.capturedAt, status, correlationId, clientId])).rows[0];
    const cases: string[] = [];
    for (const m of others) {
      const ref = `BC-${String((await c.query("SELECT nextval('biometric_case_seq') AS n")).rows[0].n).padStart(6, "0")}`;
      await c.query("INSERT INTO biometric_cases (ref, enrolment_id, employee_no, matched_employee_no, score) VALUES ($1,$2,$3,$4,$5)", [ref, en.id, b.employeeNo, m.employeeNo, m.score]);
      cases.push(ref);
    }
    await syncEmployee(c, b.employeeNo);
    if (status === "ENROLLED") await c.query("UPDATE bio_appointments SET status = 'DONE', handled_by = 'ABIS' WHERE employee_no = $1 AND status IN ('REQUESTED','SCHEDULED')", [b.employeeNo]);
    await audit(c, { actor: clientId, action: `biometric.enrolment.${status.toLowerCase()}`, entity: "employee", entityId: b.employeeNo,
      data: { enrolmentRef: b.enrolmentRef, station: st.id, modalities: b.modalities, quality: b.quality, cases, correlationId } });
    if (cases.length) await notify(c, { role: "HR_OFFICER", orgId: "MOF", key: "biometric.case_opened", params: { employee: b.employeeNo, n: cases.length } });
    return { status: 200, body: { enrolmentRef: b.enrolmentRef, employeeNo: b.employeeNo, status, cases }, businessRef: b.enrolmentRef };
  });
}

/** Inbound from the ABIS: a verification (proof of life). */
export async function ingestVerification(clientId: string, correlationId: string, body: any) {
  const b = body ?? {};
  if (!refOk(b.verificationRef)) throw badRequest("biometric.invalid_ref");
  if (!["PROOF_OF_LIFE", "PAYDAY"].includes(b.purpose) || !["MATCH", "NO_MATCH"].includes(b.result)) throw badRequest("biometric.invalid_verification");
  if (b.score !== undefined && !(typeof b.score === "number" && b.score >= 0 && b.score <= 1)) throw badRequest("biometric.invalid_verification");
  if (!isTime(b.verifiedAt) || Date.parse(b.verifiedAt) > Date.now() + 5 * 60_000) throw badRequest("biometric.invalid_time");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM biometric_stations WHERE id = $1 AND active", [b.stationId])).rows.length) throw badRequest("biometric.unknown_station");
    const emp = (await c.query("SELECT employee_no, biometric_enrolled FROM payroll_employees WHERE employee_no = $1", [b.employeeNo])).rows[0];
    if (!emp) throw badRequest("biometric.unknown_employee");
    if (!emp.biometric_enrolled) throw conflict("biometric.not_enrolled");
    if ((await c.query("SELECT 1 FROM biometric_verifications WHERE verification_ref = $1", [b.verificationRef])).rows.length) throw conflict("biometric.duplicate_ref");
    await c.query(
      `INSERT INTO biometric_verifications (verification_ref, employee_no, station_id, purpose, result, score, verified_at, correlation_id, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [b.verificationRef, b.employeeNo, b.stationId, b.purpose, b.result, b.score ?? null, b.verifiedAt, correlationId, clientId]);
    await audit(c, { actor: clientId, action: `biometric.verification.${b.result.toLowerCase()}`, entity: "employee", entityId: b.employeeNo,
      data: { verificationRef: b.verificationRef, station: b.stationId, purpose: b.purpose, correlationId } });
    if (b.result === "NO_MATCH") await notify(c, { role: "HR_OFFICER", orgId: "MOF", key: "biometric.no_match", params: { employee: b.employeeNo } });
    return { status: 200, body: { verificationRef: b.verificationRef, employeeNo: b.employeeNo, result: b.result }, businessRef: b.verificationRef };
  });
}

/** Ministry of Finance HR decides a duplicate case; a reason is always kept. */
export async function decideCase(u: AuthUser, id: number, input: { decision: "clear" | "confirm"; reason: string }) {
  if (!(u.role === "HR_OFFICER" && u.orgId === "MOF")) throw forbidden();
  if (!["clear", "confirm"].includes(input?.decision)) throw badRequest("request.invalid_decision");
  if (typeof input.reason !== "string" || input.reason.trim().length < 15) throw badRequest("biometric.reason_required");
  return tx(async c => {
    const k = (await c.query("SELECT * FROM biometric_cases WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!k) throw notFound();
    if (k.status !== "OPEN") throw conflict("biometric.case_decided");
    const status = input.decision === "clear" ? "CLEARED" : "CONFIRMED";
    await c.query("UPDATE biometric_cases SET status = $2, decided_by = $3, decided_at = now(), decision_reason = $4 WHERE id = $1", [id, status, u.username, input.reason.trim()]);
    // the enrolment waits for every case it opened
    const open = Number((await c.query("SELECT COUNT(*)::int AS n FROM biometric_cases WHERE enrolment_id = $1 AND status = 'OPEN'", [k.enrolment_id])).rows[0].n);
    const confirmed = Number((await c.query("SELECT COUNT(*)::int AS n FROM biometric_cases WHERE enrolment_id = $1 AND status = 'CONFIRMED'", [k.enrolment_id])).rows[0].n);
    if (confirmed) await c.query("UPDATE biometric_enrolments SET status = 'DUPLICATE_CONFIRMED' WHERE id = $1", [k.enrolment_id]);
    else if (!open) {
      await c.query("UPDATE biometric_enrolments SET status = 'SUPERSEDED' WHERE employee_no = $1 AND status = 'ENROLLED'", [k.employee_no]);
      await c.query("UPDATE biometric_enrolments SET status = 'ENROLLED' WHERE id = $1", [k.enrolment_id]);
    }
    await syncEmployee(c, k.employee_no);
    await audit(c, { actor: u.username, action: `biometric.case.${input.decision}`, entity: "biometric_case", entityId: id,
      data: { ref: k.ref, employee: k.employee_no, matched: k.matched_employee_no, reason: input.reason.trim() } });
    if (confirmed) await notify(c, { role: "HR_OFFICER", orgId: "MOF", key: "biometric.case_confirmed", params: { ref: k.ref, employee: k.employee_no } });
    return { ok: true, status };
  });
}

/**
 * A manual record, only while the BIOMETRIC rule allows it (e.g. a station that cannot reach
 * the ABIS). It has had no duplicate check, and is shown as such.
 */
export async function recordManual(u: AuthUser, employeeNo: string, input: { deviceRef: string; reason?: string }) {
  if (u.role !== "HR_OFFICER") throw forbidden();
  if (!input?.deviceRef || !/^[A-Za-z0-9-]{4,40}$/.test(input.deviceRef)) throw badRequest("payroll.device_ref_required");
  return tx(async c => {
    const rule = await biometricRule(c);
    if (!rule.allowManual) throw conflict("biometric.manual_not_allowed");
    const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = $1 FOR UPDATE", [employeeNo])).rows[0];
    if (!e) throw notFound();
    if (e.biometric_enrolled) throw conflict("payroll.already_enrolled");
    if ((input.reason ?? "").trim().length < 10) throw badRequest("biometric.reason_required");
    await c.query(`INSERT INTO biometric_enrolments (enrolment_ref, employee_no, source, captured_at, status, recorded_by, note) VALUES ($1,$2,'MANUAL',now(),'ENROLLED',$3,$4)`,
      [`MANUAL-${employeeNo}-${Date.now()}`, employeeNo, u.username, `${input.deviceRef}: ${input.reason!.trim()}`]);
    await syncEmployee(c, employeeNo);
    await audit(c, { actor: u.username, action: "payroll.biometric_enrolled", entity: "employee", entityId: employeeNo, data: { deviceRef: input.deviceRef, manual: true, reason: input.reason } });
    return { ok: true };
  });
}

/** Which employees of a ministry may not be paid for a period, and why (used by the payroll run). */
export async function payHolds(c: Db, ministryId: string, period: string): Promise<Map<string, string>> {
  const first = `${period}-01`;
  const rule = await biometricRule(c, first);
  const holds = new Map<string, string>();
  for (const r of (await c.query(
    `SELECT DISTINCT e.employee_no, e.status FROM biometric_enrolments e JOIN payroll_employees p ON p.employee_no = e.employee_no
      WHERE p.ministry_id = $1 AND e.status IN ('DUPLICATE_SUSPECTED','DUPLICATE_CONFIRMED')`, [ministryId])).rows)
    if (!holds.has(r.employee_no) || r.status === "DUPLICATE_CONFIRMED") holds.set(r.employee_no, r.status === "DUPLICATE_CONFIRMED" ? "DUPLICATE_CONFIRMED" : "DUPLICATE_SUSPECTED");
  if (!rule.requiredForPay) return holds;
  const rows = (await c.query(
    `SELECT p.employee_no, p.biometric_enrolled,
            GREATEST((SELECT max(captured_at) FROM biometric_enrolments e WHERE e.employee_no = p.employee_no AND e.status = 'ENROLLED'),
                     (SELECT max(verified_at) FROM biometric_verifications v WHERE v.employee_no = p.employee_no AND v.result = 'MATCH')) AS last_seen
       FROM payroll_employees p WHERE p.ministry_id = $1 AND p.active`, [ministryId])).rows;
  const cutoff = rule.proofOfLifeMonths ? new Date(`${first}T00:00:00Z`) : null;
  if (cutoff) cutoff.setUTCMonth(cutoff.getUTCMonth() - rule.proofOfLifeMonths!);
  for (const r of rows) {
    if (holds.has(r.employee_no)) continue;
    if (!r.biometric_enrolled) holds.set(r.employee_no, "NO_BIOMETRIC");
    else if (cutoff && (!r.last_seen || new Date(r.last_seen) < cutoff)) holds.set(r.employee_no, "PROOF_OF_LIFE_DUE");
  }
  return holds;
}

/* ---------------- reading and administration ---------------- */

export async function overview(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const rule = await biometricRule(db());
  const s = (await db().query(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE biometric_enrolled)::int AS enrolled,
            (SELECT COUNT(*)::int FROM biometric_cases WHERE status = 'OPEN') AS open_cases,
            (SELECT COUNT(*)::int FROM biometric_cases WHERE status = 'CONFIRMED') AS confirmed,
            (SELECT COUNT(*)::int FROM biometric_verifications WHERE result = 'NO_MATCH' AND verified_at > now() - interval '30 days') AS no_match_30d
       FROM payroll_employees WHERE active`)).rows[0];
  let proofDue = 0;
  if (rule.proofOfLifeMonths) proofDue = Number((await db().query(
    `SELECT COUNT(*)::int AS n FROM payroll_employees p WHERE p.active AND p.biometric_enrolled AND
       GREATEST((SELECT max(captured_at) FROM biometric_enrolments e WHERE e.employee_no = p.employee_no AND e.status = 'ENROLLED'),
                (SELECT max(verified_at) FROM biometric_verifications v WHERE v.employee_no = p.employee_no AND v.result = 'MATCH')) < now() - make_interval(months => $1)`,
    [rule.proofOfLifeMonths])).rows[0].n);
  return { ...s, proof_of_life_due: proofDue, rule };
}

export async function listCases(u: AuthUser, status?: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT k.id, k.ref, k.employee_no, p.full_name_ar, p.ministry_id, p.national_id, k.matched_employee_no, m.full_name_ar AS matched_name, m.ministry_id AS matched_ministry,
            m.national_id AS matched_national_id, k.score::float8 AS score, k.status, k.opened_at, k.decided_by, k.decided_at, k.decision_reason, e.enrolment_ref, e.station_id
       FROM biometric_cases k JOIN payroll_employees p ON p.employee_no = k.employee_no JOIN payroll_employees m ON m.employee_no = k.matched_employee_no
       JOIN biometric_enrolments e ON e.id = k.enrolment_id
      ${status ? "WHERE k.status = $1" : ""} ORDER BY k.status = 'OPEN' DESC, k.id DESC LIMIT 500`, status ? [status] : [])).rows;
}

export async function recentActivity(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `(SELECT 'ENROLMENT' AS kind, e.enrolment_ref AS ref, e.employee_no, p.full_name_ar, e.station_id, e.source, e.status AS outcome, e.quality, e.modalities, e.captured_at AS at, e.correlation_id
        FROM biometric_enrolments e JOIN payroll_employees p ON p.employee_no = e.employee_no ORDER BY e.received_at DESC LIMIT 50)
     UNION ALL
     (SELECT 'VERIFICATION', v.verification_ref, v.employee_no, p.full_name_ar, v.station_id, v.purpose, v.result, NULL, NULL, v.verified_at, v.correlation_id
        FROM biometric_verifications v JOIN payroll_employees p ON p.employee_no = v.employee_no ORDER BY v.received_at DESC LIMIT 50)
     ORDER BY at DESC LIMIT 60`)).rows;
}

export async function employeeBiometrics(u: AuthUser, employeeNo: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const enrolments = (await db().query("SELECT enrolment_ref, station_id, source, modalities, quality, captured_at, status, note FROM biometric_enrolments WHERE employee_no = $1 ORDER BY captured_at DESC", [employeeNo])).rows;
  const verifications = (await db().query("SELECT verification_ref, station_id, purpose, result, score::float8 AS score, verified_at FROM biometric_verifications WHERE employee_no = $1 ORDER BY verified_at DESC LIMIT 50", [employeeNo])).rows;
  return { enrolments, verifications };
}

export async function listStations(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT s.*, (SELECT COUNT(*)::int FROM biometric_enrolments e WHERE e.station_id = s.id) AS enrolments,
            (SELECT max(captured_at) FROM biometric_enrolments e WHERE e.station_id = s.id) AS last_enrolment
       FROM biometric_stations s ORDER BY s.id`)).rows;
}

export async function addStation(u: AuthUser, input: any) {
  if (u.role !== "ADMIN") throw forbidden();
  const i = input ?? {};
  if (!/^[A-Z0-9][A-Z0-9-]{3,30}$/.test(i.id ?? "") || typeof i.name !== "string" || i.name.trim().length < 3 || typeof i.location !== "string" || i.location.trim().length < 3) throw badRequest("biometric.invalid_station");
  return tx(async c => {
    if (!(await c.query("SELECT 1 FROM orgs WHERE id = $1", [i.orgId])).rows.length) throw badRequest("biometric.invalid_station");
    if ((await c.query("SELECT 1 FROM biometric_stations WHERE id = $1", [i.id])).rows.length) throw conflict("biometric.station_exists");
    await c.query("INSERT INTO biometric_stations (id, name, org_id, location, created_by) VALUES ($1,$2,$3,$4,$5)", [i.id, i.name.trim(), i.orgId, i.location.trim(), u.username]);
    await audit(c, { actor: u.username, action: "biometric.station.add", entity: "biometric_station", entityId: i.id, data: i });
    return { ok: true };
  });
}

export async function setStationActive(u: AuthUser, id: string, input: { active: boolean }) {
  if (u.role !== "ADMIN") throw forbidden();
  return tx(async c => {
    const r = await c.query("UPDATE biometric_stations SET active = $2 WHERE id = $1 RETURNING id", [id, !!input?.active]);
    if (!r.rows.length) throw notFound();
    await audit(c, { actor: u.username, action: input?.active ? "biometric.station.activate" : "biometric.station.deactivate", entity: "biometric_station", entityId: id, data: {} });
    return { ok: true };
  });
}
