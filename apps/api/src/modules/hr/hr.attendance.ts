/**
 * Attendance (FP 8.3.1–8.3.4).
 *
 *  - Clockings come from the biometric terminals through the partner API, from the files of
 *    terminals that are not connected (imported by HR), or – where an office has no terminal –
 *    from the attendance sheet kept by the line manager or HR (each entry with a reason).
 *  - Each working day is: present, justified (approved leave, training, an exit authorisation,
 *    or a status such as secondment or availability), or an unjustified absence. Late arrival and
 *    early departure are counted beyond the grace period; time worked after the end of the day
 *    (or on a weekend or holiday) is overtime. Hours and limits come from the dated ATTENDANCE rule.
 *  - The month's tally gives the deductions for unjustified absences and for lateness above the
 *    monthly tolerance, and the overtime pay. HR validates it; the amounts become approved
 *    variations of the next payroll period, so the official is paid in proportion to attendance.
 *  - Only the ministries listed in the rule are covered (where terminals or sheets are in place).
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { getRule } from "../rules/rules.service.js";
import { leaveRule } from "./hr.service.js";

export interface AttendanceRule {
  ministries: string[]; start: string; end: string; graceMinutes: number; utcOffsetMinutes: number;
  lateToleranceMinutes: number; overtimeMinMinutes: number; overtimeRate: number; overtimeMaxHours: number;
  exitAuthMaxHours: number; holidays: string[];
}
const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const isTime = (s: any) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const isPeriod = (s: any) => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const round2 = (n: number) => Math.round(n * 100) / 100;
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const d10 = (v: any) => v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null;
const today = () => new Date().toISOString().slice(0, 10);
const scopeOf = (u: AuthUser) => ["HR_OFFICER", "MINISTRY_APPROVER"].includes(u.role) && u.orgId !== "MOF" ? u.orgId : null;
const mustHr = (u: AuthUser) => { if (u.role !== "HR_OFFICER") throw forbidden(); };
const mustRead = (u: AuthUser) => { if (!["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"].includes(u.role)) throw forbidden(); };
export const lastDay = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const nextPeriod = (p: string) => { const y = Number(p.slice(0, 4)), m = Number(p.slice(5, 7)); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };

export async function attendanceRule(c: Db = db(), date?: string): Promise<AttendanceRule | null> {
  return (await getRule("ATTENDANCE", [null], date, c)) as AttendanceRule | null;
}
/** The local clock time of a timestamp, as minutes since midnight, and its local day. */
function local(at: Date, offset: number) {
  const t = new Date(at.getTime() + offset * 60_000);
  return { day: t.toISOString().slice(0, 10), min: t.getUTCHours() * 60 + t.getUTCMinutes() };
}
/** A local day and clock time as an instant. */
export function instant(day: string, time: string, offset: number) {
  return new Date(Date.parse(`${day}T${time}:00Z`) - offset * 60_000);
}

export type DayCode = "P" | "A" | "L" | "T" | "S" | "W" | "H" | "F";
export interface Day { day: string; code: DayCode; in?: string; out?: string; late: number; early: number; excused: number; overtime: number; leave?: string; course?: string; status?: string; incomplete?: boolean; manual?: boolean }

/**
 * Day by day for one employee: P present, A unjustified absence, L leave, T training, S a status
 * that is not active service (secondment, availability…), W weekend, H holiday, F not yet come.
 */
export async function dayMap(c: Db, employeeNo: string, from: string, to: string, rule?: AttendanceRule | null): Promise<Day[]> {
  rule = rule ?? await attendanceRule(c, from);
  const lr = await leaveRule(c, from);
  const weekend = lr?.weekend ?? [5, 6];
  const off = rule?.utcOffsetMinutes ?? 180;
  const e = (await c.query("SELECT employee_no, status_code, status_since::text AS status_since, hire_date::text AS hire_date, exit_date::text AS exit_date FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  if (!e) throw notFound();
  const allLeave = (await c.query("SELECT kind, from_date::text AS f, to_date::text AS t, hours::float8 AS hours FROM leave_requests WHERE employee_no = $1 AND status = 'APPROVED' AND from_date <= $3 AND to_date >= $2", [employeeNo, from, to])).rows;
  // hourly leave and the nursing hour excuse part of a day; other leave covers whole days
  const leaves = allLeave.filter((l: any) => !["HOURLY", "NURSING"].includes(l.kind));
  const partial = allLeave.filter((l: any) => ["HOURLY", "NURSING"].includes(l.kind));
  const courses = (await c.query(`SELECT c.code, c.starts_on::text AS f, c.ends_on::text AS t FROM hr_enrolments n JOIN hr_courses c ON c.id = n.course_id
                                   WHERE n.employee_no = $1 AND n.status IN ('REGISTERED','COMPLETED','FAILED') AND c.starts_on <= $3 AND c.ends_on >= $2`, [employeeNo, from, to])).rows;
  const exits = (await c.query(`SELECT details FROM hr_requests WHERE employee_no = $1 AND kind = 'EXIT_AUTH' AND status IN ('APPROVED','DONE') AND details->>'date' BETWEEN $2 AND $3`, [employeeNo, from, to])).rows;
  const clk = (await c.query(`SELECT clocked_at, direction, source FROM att_clockings WHERE employee_no = $1 AND clocked_at >= $2 AND clocked_at < $3 ORDER BY clocked_at`,
    [employeeNo, instant(from, "00:00", off), new Date(instant(to, "00:00", off).getTime() + 864e5)])).rows;
  const byDay = new Map<string, { min: number; dir: string | null; manual: boolean }[]>();
  for (const k of clk) { const l = local(new Date(k.clocked_at), off); (byDay.get(l.day) ?? byDay.set(l.day, []).get(l.day)!).push({ min: l.min, dir: k.direction, manual: k.source === "MANUAL" }); }
  const start = rule ? mins(rule.start) : 480, end = rule ? mins(rule.end) : 930, grace = rule?.graceMinutes ?? 0;
  const out: Day[] = [], now = today();
  for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z"); t += 864e5) {
    const day = new Date(t).toISOString().slice(0, 10);
    const ks = byDay.get(day) ?? [];
    const off_day = weekend.includes(new Date(t).getUTCDay()) ? "W" : rule?.holidays?.includes(day) ? "H" : null;
    const d: Day = { day, code: "A", late: 0, early: 0, excused: 0, overtime: 0 };
    if (ks.length) {
      const ins = ks.filter(k => k.dir !== "OUT"), outs = ks.filter(k => k.dir !== "IN");
      const first = (ins[0] ?? ks[0]).min, last = outs.length ? outs[outs.length - 1].min : null;
      d.in = hhmm(first); d.out = last !== null && (ks.length > 1 || outs.length) ? hhmm(last) : undefined;
      d.incomplete = !d.out; d.manual = ks.some(k => k.manual);
    }
    if ((e.hire_date && day < e.hire_date) || (e.exit_date && day > e.exit_date)) { d.code = "F"; out.push(d); continue; }
    if (off_day) {
      d.code = off_day;
      if (d.in && d.out) d.overtime = Math.max(0, mins(d.out) - mins(d.in));
      out.push(d); continue;
    }
    const lv = leaves.find((l: any) => l.f <= day && l.t >= day);
    const co = courses.find((x: any) => x.f <= day && x.t >= day);
    const st = e.status_code && e.status_code !== "ACTIVE" && (!e.status_since || e.status_since <= day) ? e.status_code : null;
    if (lv) { d.code = "L"; d.leave = lv.kind; }
    else if (co) { d.code = "T"; d.course = co.code; }
    else if (st) { d.code = "S"; d.status = st; }
    else if (d.in) {
      d.code = "P";
      const ex = exits.filter((x: any) => x.details.date === day).reduce((s: number, x: any) => s + Math.max(0, mins(x.details.to) - mins(x.details.from)), 0)
        + partial.filter((l: any) => l.f <= day && l.t >= day).reduce((s: number, l: any) => s + Math.round(Number(l.hours ?? 0) * 60), 0);
      const lateRaw = Math.max(0, mins(d.in) - start), earlyRaw = d.out ? Math.max(0, end - mins(d.out)) : 0;
      d.late = lateRaw > grace ? lateRaw : 0; d.early = earlyRaw > grace ? earlyRaw : 0;
      d.excused = Math.min(ex, d.late + d.early);
      if (d.out) { const ot = mins(d.out) - end; if (ot >= (rule?.overtimeMinMinutes ?? 30)) d.overtime = Math.floor(ot / 30) * 30; }
    } else if (day >= now) d.code = "F";
    out.push(d);
  }
  return out;
}

/** The month's tally for one employee, with its pay effect. */
export async function tallyOne(c: Db, e: any, period: string, rule: AttendanceRule) {
  const from = `${period}-01`, to = lastDay(period);
  const days = await dayMap(c, e.employee_no, from, to, rule);
  const work = days.filter(d => !["W", "H"].includes(d.code));
  const present = work.filter(d => d.code === "P").length;
  const justified = work.filter(d => ["L", "T", "S"].includes(d.code)).length;
  const absent = work.filter(d => d.code === "A").length;
  const late = days.reduce((s, d) => s + d.late + d.early - d.excused, 0);
  const otMin = Math.min(days.reduce((s, d) => s + d.overtime, 0), rule.overtimeMaxHours * 60);
  const basic = Number(e.monthly_gross ?? 0), daily = work.length ? basic / work.length : 0, dayMinutes = mins(rule.end) - mins(rule.start);
  const noData = !days.some(d => d.in);
  return {
    employee_no: e.employee_no, period, working_days: work.length, present_days: present, justified_days: justified, absent_days: absent,
    late_minutes: late, overtime_hours: round2(otMin / 60),
    absence_deduction: round2(absent * daily),
    late_deduction: round2(Math.max(0, late - rule.lateToleranceMinutes) * daily / dayMinutes),
    overtime_pay: round2(otMin / 60 * (daily / (dayMinutes / 60)) * rule.overtimeRate),
    days, noData,
  };
}

async function staffOf(c: Db, u: AuthUser, rule: AttendanceRule, ministry?: string | null) {
  const m = scopeOf(u) ?? ministry ?? null;
  return (await c.query(`SELECT employee_no, full_name_ar, full_name_en, ministry_id, monthly_gross FROM payroll_employees
                          WHERE active AND ministry_id = ANY($1) AND ($2::text IS NULL OR ministry_id = $2) ORDER BY employee_no`, [rule.ministries, m])).rows;
}

/** Computes (or recomputes) the tally of a month for the staff in scope; validated months are kept. */
export async function computeMonth(u: AuthUser, x: { period: string; ministryId?: string }) {
  mustHr(u);
  if (!isPeriod(x?.period)) throw badRequest("att.invalid_period");
  if (`${x.period}-01` > today()) throw badRequest("att.future_period");
  return tx(async c => {
    const rule = await attendanceRule(c, `${x.period}-01`);
    if (!rule) throw badRequest("att.no_rule");
    let n = 0;
    for (const e of await staffOf(c, u, rule, x.ministryId)) {
      const ex = (await c.query("SELECT status FROM att_months WHERE employee_no = $1 AND period = $2", [e.employee_no, x.period])).rows[0];
      if (ex?.status === "VALIDATED") continue;
      const t = await tallyOne(c, e, x.period, rule);
      await c.query(`INSERT INTO att_months (employee_no, period, working_days, present_days, justified_days, absent_days, late_minutes, overtime_hours, absence_deduction, late_deduction, overtime_pay, days)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
                     ON CONFLICT (employee_no, period) DO UPDATE SET working_days = EXCLUDED.working_days, present_days = EXCLUDED.present_days, justified_days = EXCLUDED.justified_days,
                       absent_days = EXCLUDED.absent_days, late_minutes = EXCLUDED.late_minutes, overtime_hours = EXCLUDED.overtime_hours, absence_deduction = EXCLUDED.absence_deduction,
                       late_deduction = EXCLUDED.late_deduction, overtime_pay = EXCLUDED.overtime_pay, days = EXCLUDED.days, computed_at = now()`,
        [e.employee_no, x.period, t.working_days, t.present_days, t.justified_days, t.absent_days, t.late_minutes, t.overtime_hours, t.absence_deduction, t.late_deduction, t.overtime_pay,
         JSON.stringify({ noData: t.noData, days: t.days })]);
      n++;
    }
    await audit(c, { actor: u.username, action: "att.month_computed", entity: "period", entityId: x.period, data: { employees: n } });
    return { computed: n };
  });
}

export async function months(u: AuthUser, q: { period?: string; ministryId?: string }) {
  mustRead(u);
  const period = isPeriod(q.period) ? q.period! : today().slice(0, 7);
  const m = scopeOf(u) ?? q.ministryId ?? null;
  const rule = await attendanceRule(db(), `${period}-01`);
  const rows = (await db().query(
    `SELECT a.employee_no, a.period, a.working_days, a.present_days, a.justified_days, a.absent_days, a.late_minutes, a.overtime_hours::float8 AS overtime_hours,
            a.absence_deduction::float8 AS absence_deduction, a.late_deduction::float8 AS late_deduction, a.overtime_pay::float8 AS overtime_pay, a.status,
            (a.days->>'noData')::boolean AS no_data, a.computed_at, a.validated_by, a.variations, e.full_name_ar, e.full_name_en, e.ministry_id
       FROM att_months a JOIN payroll_employees e ON e.employee_no = a.employee_no WHERE a.period = $1 AND ($2::text IS NULL OR e.ministry_id = $2) ORDER BY a.employee_no`, [period, m])).rows;
  return { period, rule, covered: rule?.ministries ?? [], payPeriod: nextPeriod(period), rows };
}

/** The days of one employee's month (for HR, the line manager and the official). */
export async function monthDays(c: Db, employeeNo: string, period: string) {
  if (!isPeriod(period)) throw badRequest("att.invalid_period");
  const rule = await attendanceRule(c, `${period}-01`);
  if (!rule) return { period, covered: false, days: [] };
  const e = (await c.query("SELECT employee_no, ministry_id, monthly_gross FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  if (!e) throw notFound();
  if (!rule.ministries.includes(e.ministry_id)) return { period, covered: false, days: [] };
  const saved = (await c.query("SELECT status, validated_at FROM att_months WHERE employee_no = $1 AND period = $2", [employeeNo, period])).rows[0];
  const t = await tallyOne(c, e, period, rule);
  return { covered: true, ...t, status: saved?.status ?? null, rule: { start: rule.start, end: rule.end, graceMinutes: rule.graceMinutes } };
}
export async function employeeMonth(u: AuthUser, employeeNo: string, period: string) {
  mustRead(u);
  const e = (await db().query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [employeeNo])).rows[0];
  if (!e) throw notFound();
  const m = scopeOf(u);
  if (m && e.ministry_id !== m) throw forbidden();
  return monthDays(db(), employeeNo, period);
}

/**
 * HR validates the month: each deduction and the overtime pay become approved variations of the
 * next payroll period. Staff with no clocking at all are left out unless named (to be checked).
 */
export async function validateMonth(u: AuthUser, x: { period: string; employees?: string[] }) {
  mustHr(u);
  if (!isPeriod(x?.period)) throw badRequest("att.invalid_period");
  if (lastDay(x.period) >= today()) throw badRequest("att.month_not_over");
  return tx(async c => {
    const m = scopeOf(u);
    const rows = (await c.query(
      `SELECT a.*, (a.days->>'noData')::boolean AS no_data FROM att_months a JOIN payroll_employees e ON e.employee_no = a.employee_no
        WHERE a.period = $1 AND a.status = 'DRAFT' AND ($2::text IS NULL OR e.ministry_id = $2) FOR UPDATE OF a`, [x.period, m])).rows
      .filter((r: any) => x.employees?.length ? x.employees.includes(r.employee_no) : !r.no_data);
    if (!rows.length) throw conflict("att.nothing_to_validate");
    const pay = nextPeriod(x.period);
    let vars = 0;
    for (const r of rows) {
      const refs: string[] = [];
      for (const [el, amount, why] of [["ATT_ABSENCE", r.absence_deduction, `${r.absent_days} day(s) of unjustified absence`], ["ATT_LATE", r.late_deduction, `${r.late_minutes} minute(s) late or early`],
        ["ATT_OVERTIME", r.overtime_pay, `${r.overtime_hours} hour(s) of overtime`]] as [string, any, string][]) {
        if (!(Number(amount) > 0)) continue;
        const ref = `ATT-${x.period}-${r.employee_no}-${el.slice(4)}`;
        await c.query(`INSERT INTO payroll_variations (ref, period, employee_no, element, amount, reason, created_by, status, decided_by, decided_at, decision_reason)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,'APPROVED',$7,now(),$8)`, [ref, pay, r.employee_no, el, amount, `Attendance ${x.period}: ${why}`, u.username, `Attendance validated for ${x.period}`]);
        refs.push(ref); vars++;
      }
      await c.query("UPDATE att_months SET status = 'VALIDATED', validated_by = $3, validated_at = now(), variations = $4 WHERE employee_no = $1 AND period = $2", [r.employee_no, x.period, u.username, refs]);
    }
    await audit(c, { actor: u.username, action: "att.month_validated", entity: "period", entityId: x.period, data: { employees: rows.length, variations: vars, payPeriod: pay } });
    return { validated: rows.length, variations: vars, payPeriod: pay };
  });
}

/* ---------------- clockings ---------------- */

/** Clockings from the terminals (partner API): idempotent per clocking reference. */
export async function ingestClockings(clientId: string, correlationId: string, body: any) {
  const b = body ?? {};
  if (!Array.isArray(b.clockings) || !b.clockings.length || b.clockings.length > 500) throw badRequest("att.invalid_batch");
  return tx(async c => {
    const st = (await c.query("SELECT id FROM biometric_stations WHERE id = $1 AND active", [b.stationId])).rows[0];
    if (!st) throw badRequest("biometric.unknown_station");
    let added = 0, duplicates = 0; const rejected: any[] = [];
    for (const [i, k] of b.clockings.entries()) {
      if (typeof k?.ref !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{3,63}$/.test(k.ref) || typeof k.at !== "string" || isNaN(Date.parse(k.at)) || Date.parse(k.at) > Date.now() + 5 * 60_000
        || (k.direction != null && !["IN", "OUT"].includes(k.direction))) { rejected.push({ i, reason: "invalid" }); continue; }
      if (!(await c.query("SELECT 1 FROM payroll_employees WHERE employee_no = $1", [k.employeeNo])).rows[0]) { rejected.push({ i, ref: k.ref, reason: "unknown_employee" }); continue; }
      const r = await c.query(`INSERT INTO att_clockings (ref, employee_no, station_id, clocked_at, direction, source, recorded_by) VALUES ($1,$2,$3,$4,$5,'TERMINAL',$6) ON CONFLICT (ref) DO NOTHING RETURNING id`,
        [k.ref, k.employeeNo, st.id, k.at, k.direction ?? null, clientId]);
      if (r.rows.length) added++; else duplicates++;
    }
    await audit(c, { actor: clientId, action: "att.clockings_received", entity: "station", entityId: st.id, data: { added, duplicates, rejected: rejected.length, correlationId } });
    return { status: 200, body: { added, duplicates, rejected }, businessRef: `${st.id}:${correlationId}` };
  });
}

/** A file of clockings from a terminal that is not connected (rows already read from the CSV). */
export async function importClockings(u: AuthUser, x: { batch: string; stationId?: string; rows: { employeeNo: string; at: string; direction?: string }[] }) {
  mustHr(u);
  if (typeof x?.batch !== "string" || !/^[A-Za-z0-9._-]{3,40}$/.test(x.batch)) throw badRequest("att.invalid_batch");
  if (!Array.isArray(x.rows) || !x.rows.length || x.rows.length > 5000) throw badRequest("att.invalid_batch");
  return tx(async c => {
    if (x.stationId && !(await c.query("SELECT 1 FROM biometric_stations WHERE id = $1", [x.stationId])).rows[0]) throw badRequest("biometric.unknown_station");
    if ((await c.query("SELECT 1 FROM att_clockings WHERE batch = $1 LIMIT 1", [x.batch])).rows[0]) throw conflict("att.batch_loaded");
    const m = scopeOf(u), errors: any[] = [];
    const ok: any[] = [];
    for (const [i, r] of x.rows.entries()) {
      const e = (await c.query("SELECT ministry_id FROM payroll_employees WHERE employee_no = $1", [r?.employeeNo])).rows[0];
      if (!e) { errors.push({ row: i + 1, error: "unknown_employee" }); continue; }
      if (m && e.ministry_id !== m) { errors.push({ row: i + 1, error: "other_ministry" }); continue; }
      if (typeof r.at !== "string" || isNaN(Date.parse(r.at)) || Date.parse(r.at) > Date.now()) { errors.push({ row: i + 1, error: "invalid_time" }); continue; }
      if (r.direction && !["IN", "OUT"].includes(r.direction)) { errors.push({ row: i + 1, error: "invalid_direction" }); continue; }
      ok.push([i, r]);
    }
    if (errors.length) return { loaded: 0, errors };   // all or nothing: the file is corrected and loaded again
    for (const [i, r] of ok) await c.query(`INSERT INTO att_clockings (ref, employee_no, station_id, clocked_at, direction, source, batch, recorded_by) VALUES ($1,$2,$3,$4,$5,'IMPORT',$6,$7)`,
      [`IMP-${x.batch}-${i + 1}`, r.employeeNo, x.stationId ?? null, r.at, r.direction ?? null, x.batch, u.username]);
    await audit(c, { actor: u.username, action: "att.clockings_imported", entity: "batch", entityId: x.batch, data: { rows: ok.length } });
    return { loaded: ok.length, errors: [] };
  });
}

/** The attendance sheet where there is no terminal: arrival and departure of a day, with a reason. */
export async function recordSheet(c: Db, actor: string, e: { employee_no: string }, x: { day: string; in: string; out?: string; reason: string }) {
  if (!isDate(x?.day) || x.day > today() || !isTime(x.in) || (x.out && (!isTime(x.out) || x.out <= x.in))) throw badRequest("att.invalid_sheet");
  if (typeof x.reason !== "string" || x.reason.trim().length < 5) throw badRequest("hr.reason_required");
  const rule = await attendanceRule(c, x.day);
  const off = rule?.utcOffsetMinutes ?? 180;
  if ((await c.query("SELECT 1 FROM att_months WHERE employee_no = $1 AND period = $2 AND status = 'VALIDATED'", [e.employee_no, x.day.slice(0, 7)])).rows[0]) throw conflict("att.month_validated");
  const base = `MAN-${e.employee_no}-${x.day}`;
  if ((await c.query("SELECT 1 FROM att_clockings WHERE ref = $1", [`${base}-IN`])).rows[0]) throw conflict("att.sheet_exists");
  await c.query(`INSERT INTO att_clockings (ref, employee_no, clocked_at, direction, source, reason, recorded_by) VALUES ($1,$2,$3,'IN','MANUAL',$4,$5)`, [`${base}-IN`, e.employee_no, instant(x.day, x.in, off), x.reason.trim(), actor]);
  if (x.out) await c.query(`INSERT INTO att_clockings (ref, employee_no, clocked_at, direction, source, reason, recorded_by) VALUES ($1,$2,$3,'OUT','MANUAL',$4,$5)`, [`${base}-OUT`, e.employee_no, instant(x.day, x.out, off), x.reason.trim(), actor]);
  await audit(c, { actor, action: "att.sheet_entry", entity: "employee", entityId: e.employee_no, data: { day: x.day, in: x.in, out: x.out ?? null, reason: x.reason.trim() } });
  return { ok: true };
}
export async function manualClocking(u: AuthUser, x: { employeeNo: string; day: string; in: string; out?: string; reason: string }) {
  mustHr(u);
  return tx(async c => {
    const e = (await c.query("SELECT employee_no, ministry_id FROM payroll_employees WHERE employee_no = $1 AND active", [x?.employeeNo])).rows[0];
    if (!e) throw badRequest("hr.unknown_employee");
    const m = scopeOf(u);
    if (m && e.ministry_id !== m) throw forbidden();
    return recordSheet(c, u.username, e, x);
  });
}

export async function clockings(u: AuthUser, q: { employeeNo?: string; period?: string }) {
  mustRead(u);
  const m = scopeOf(u), period = isPeriod(q.period) ? q.period! : today().slice(0, 7);
  return (await db().query(
    `SELECT k.ref, k.employee_no, k.station_id, k.clocked_at, k.direction, k.source, k.batch, k.reason, k.recorded_by, e.full_name_ar, e.full_name_en
       FROM att_clockings k JOIN payroll_employees e ON e.employee_no = k.employee_no
      WHERE to_char(k.clocked_at, 'YYYY-MM') = $1 AND ($2::text IS NULL OR e.ministry_id = $2) AND ($3::text IS NULL OR k.employee_no = $3)
      ORDER BY k.clocked_at DESC LIMIT 300`, [period, m, q.employeeNo ?? null])).rows;
}

export { d10 };
