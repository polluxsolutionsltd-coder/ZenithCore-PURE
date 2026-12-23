/**
 * Stage 7 (GS 1.1.1, 1.1.2) – accounting calendars and periods.
 *
 *  - A fiscal year's calendar is defined by month, quarter, week or user-defined periods: each has a
 *    number, a name, a start date and an end date. The first starts on 1 January, the last ends on
 *    31 December, and each starts the day after the previous one ends – no day left out or counted twice.
 *  - On confirmation the system adds an adjustment period after the last one, with no end date, for
 *    adjustments posted after the accounts of the year have been closed. Entries posted in it are
 *    value-dated the last day of the year they adjust, so the year's statements include them; it closes
 *    with the year.
 *  - A year whose calendar is not confirmed runs on calendar months (keys 2026-01 ... 2026-12), with an
 *    implicit adjustment period.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

export type Period = { key: string; no: number; name: string; start: string; end: string | null; adjustment: boolean };
type Freq = "MONTH" | "QUARTER" | "WEEK" | "CUSTOM";
const FREQS: Freq[] = ["MONTH", "QUARTER", "WEEK", "CUSTOM"];
const READERS = ["ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN", "BUDGET_DIRECTOR"];
export const today = () => new Date().toISOString().slice(0, 10);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function adjustmentOf(year: number): Period {
  return { key: `${year}-ADJ`, no: 999, name: "ADJ", start: `${year + 1}-01-01`, end: null, adjustment: true };
}

/** Periods generated for a frequency (custom periods are given by the user). */
export function generate(year: number, frequency: Freq): Omit<Period, "key">[] {
  const out: Omit<Period, "key">[] = [];
  if (frequency === "MONTH") for (let m = 1; m <= 12; m++) {
    const end = addDays(m === 12 ? `${year + 1}-01-01` : `${year}-${pad(m + 1)}-01`, -1);
    out.push({ no: m, name: `M${pad(m)}`, start: `${year}-${pad(m)}-01`, end, adjustment: false });
  } else if (frequency === "QUARTER") for (let q = 1; q <= 4; q++) {
    const sm = (q - 1) * 3 + 1;
    out.push({ no: q, name: `Q${q}`, start: `${year}-${pad(sm)}-01`, end: addDays(q === 4 ? `${year + 1}-01-01` : `${year}-${pad(sm + 3)}-01`, -1), adjustment: false });
  } else if (frequency === "WEEK") {
    let s = `${year}-01-01`, n = 1;
    while (s <= `${year}-12-31`) {
      const e = addDays(s, 6) > `${year}-12-31` ? `${year}-12-31` : addDays(s, 6);
      out.push({ no: n, name: `W${pad(n)}`, start: s, end: e, adjustment: false });
      s = addDays(e, 1); n++;
    }
  }
  return out;
}

const keyOf = (year: number, frequency: Freq, no: number) => frequency === "MONTH" ? `${year}-${pad(no)}` : `${year}-P${pad(no)}`;

/** Checks a set of periods for a year; returns the errors row by row. */
export function validate(year: number, periods: { name?: string; start?: string; end?: string }[]) {
  const errors: { row: number; code: string; params?: any }[] = [];
  if (!Array.isArray(periods) || !periods.length) return [{ row: 0, code: "calendar.periods_required" }];
  if (periods.length > 400) return [{ row: 0, code: "calendar.too_many_periods" }];
  periods.forEach((p, i) => {
    const row = i + 1;
    if (!String(p.name ?? "").trim()) errors.push({ row, code: "calendar.name_required" });
    if (!isDate(p.start) || !isDate(p.end)) { errors.push({ row, code: "calendar.invalid_date" }); return; }
    if (p.end! < p.start!) errors.push({ row, code: "calendar.end_before_start" });
    if (i === 0 && p.start !== `${year}-01-01`) errors.push({ row, code: "calendar.first_start", params: { date: `${year}-01-01` } });
    if (i > 0 && isDate(periods[i - 1].end)) {
      const expected = addDays(periods[i - 1].end!, 1);
      if (p.start! > expected) errors.push({ row, code: "calendar.gap", params: { from: expected, to: addDays(p.start!, -1) } });
      if (p.start! < expected) errors.push({ row, code: "calendar.overlap", params: { date: p.start } });
    }
    if (i === periods.length - 1 && p.end !== `${year}-12-31`) errors.push({ row, code: "calendar.last_end", params: { date: `${year}-12-31` } });
  });
  return errors;
}

/** The periods of a fiscal year: the confirmed calendar, or calendar months; the adjustment period last. */
export async function periodsOf(c: Db, year: number): Promise<{ frequency: Freq; confirmed: boolean; periods: Period[] }> {
  const cal = (await c.query("SELECT frequency FROM gl_calendars WHERE year = $1", [year])).rows[0];
  if (!cal) return { frequency: "MONTH", confirmed: false, periods: [...generate(year, "MONTH").map(p => ({ ...p, key: keyOf(year, "MONTH", p.no) })), adjustmentOf(year)] };
  const rows = (await c.query("SELECT key, period_no AS no, name, start_date::text AS start, end_date::text AS \"end\", adjustment FROM gl_calendar_periods WHERE year = $1 ORDER BY period_no", [year])).rows;
  return { frequency: cal.frequency, confirmed: true, periods: rows };
}

/** The (non-adjustment) period a value date falls in. */
export async function periodOfDate(c: Db, date: string): Promise<Period> {
  const { periods } = await periodsOf(c, Number(date.slice(0, 4)));
  return periods.find(p => !p.adjustment && date >= p.start && date <= p.end!)!;
}

/** Why nothing may be posted on this value date, or null: year closed, day closed, period closed. */
export async function closedReason(c: Db, date: string, adjustment = false): Promise<{ code: string; params: any } | null> {
  const year = Number(date.slice(0, 4));
  if ((await c.query("SELECT 1 FROM gl_years WHERE year = $1", [year])).rows[0]) return { code: "ledger.year_closed", params: { year } };
  if (adjustment) {
    return (await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [`${year}-ADJ`])).rows[0] ? { code: "ledger.period_closed", params: { period: `${year}-ADJ` } } : null;
  }
  if ((await c.query("SELECT 1 FROM gl_days WHERE day = $1", [date])).rows[0]) return { code: "ledger.day_closed", params: { day: date } };
  const p = await periodOfDate(c, date);
  if ((await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [p.key])).rows[0]) return { code: "ledger.period_closed", params: { period: p.key } };
  return null;
}

/* ---------------- API ---------------- */

export async function getCalendar(u: AuthUser, y?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const year = Number(y ?? new Date().getFullYear());
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("calendar.invalid_year");
  const c = db();
  const cal = await periodsOf(c, year);
  const closed = new Map((await c.query("SELECT period, closed_at FROM gl_periods WHERE period LIKE $1", [`${year}-%`])).rows.map((r: any) => [r.period, r.closed_at]));
  const meta = (await c.query("SELECT g.confirmed_at, u.username AS confirmed_by FROM gl_calendars g JOIN users u ON u.id = g.confirmed_by WHERE g.year = $1", [year])).rows[0] ?? null;
  const out: any[] = [];
  for (const p of cal.periods) {
    const t = (await c.query(
      p.adjustment
        ? "SELECT count(*)::int AS n FROM ledger_entries WHERE gl_period = $1"
        : "SELECT count(*)::int AS n FROM ledger_entries WHERE value_date BETWEEN $1 AND $2 AND gl_period IS NULL", p.adjustment ? [p.key] : [p.start, p.end])).rows[0];
    out.push({ ...p, status: closed.has(p.key) ? "CLOSED" : "OPEN", entries: t.n });
  }
  const editable = !(await c.query("SELECT 1 FROM gl_periods WHERE period LIKE $1 LIMIT 1", [`${year}-%`])).rows[0] && !(await c.query("SELECT 1 FROM gl_years WHERE year = $1", [year])).rows[0];
  return { year, frequency: cal.frequency, confirmed: cal.confirmed, confirmedAt: meta?.confirmed_at ?? null, confirmedBy: meta?.confirmed_by ?? null, editable, periods: out };
}

function input(year: number, body: any) {
  const frequency = String(body?.frequency ?? "") as Freq;
  if (!FREQS.includes(frequency)) throw badRequest("calendar.invalid_frequency");
  const given = frequency === "CUSTOM" ? (Array.isArray(body?.periods) ? body.periods : []) : generate(year, frequency);
  const periods = given.map((p: any) => ({ name: String(p.name ?? "").trim(), start: p.start, end: p.end }));
  return { frequency, periods, errors: validate(year, periods) };
}

/** Shows the periods a definition would give, with any errors, without saving. */
export async function previewCalendar(u: AuthUser, body: any) {
  if (!["ACCOUNTANT", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const year = Number(body?.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("calendar.invalid_year");
  const x = input(year, body);
  return { year, frequency: x.frequency, periods: x.periods.map((p: any, i: number) => ({ no: i + 1, ...p })), errors: x.errors, valid: !x.errors.length, adjustment: adjustmentOf(year) };
}

/** Confirms the calendar of a year (Treasury HQ); adds the adjustment period. */
export async function confirmCalendar(u: AuthUser, body: any) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  const year = Number(body?.year);
  if (!Number.isInteger(year) || year < new Date().getFullYear() - 1 || year > new Date().getFullYear() + 1) throw badRequest("calendar.invalid_year");
  const x = input(year, body);
  if (x.errors.length) throw badRequest("calendar.invalid", { errors: x.errors });
  return tx(async c => confirmIn(c, u, year, x.frequency, x.periods));
}

export async function confirmIn(c: Db, u: AuthUser, year: number, frequency: Freq, periods: { name: string; start: string; end: string }[]) {
  await c.query("LOCK TABLE gl_calendars IN EXCLUSIVE MODE");
  if ((await c.query("SELECT 1 FROM gl_years WHERE year = $1", [year])).rows[0]) throw conflict("ledger.year_closed", { year });
  const closedP = (await c.query("SELECT period FROM gl_periods WHERE period LIKE $1 ORDER BY 1 LIMIT 1", [`${year}-%`])).rows[0];
  if (closedP) throw conflict("calendar.periods_closed", { period: closedP.period });
  if ((await c.query("SELECT 1 FROM gl_days WHERE extract(year FROM day) = $1 LIMIT 1", [year])).rows[0]) throw conflict("calendar.days_closed", { year });
  await c.query("DELETE FROM gl_calendars WHERE year = $1", [year]);
  await c.query("INSERT INTO gl_calendars (year, frequency, confirmed_by) VALUES ($1,$2,$3)", [year, frequency, u.id]);
  for (const [i, p] of periods.entries())
    await c.query("INSERT INTO gl_calendar_periods (year, period_no, key, name, start_date, end_date) VALUES ($1,$2,$3,$4,$5,$6)", [year, i + 1, keyOf(year, frequency, i + 1), p.name, p.start, p.end]);
  const adj = adjustmentOf(year);
  await c.query("INSERT INTO gl_calendar_periods (year, period_no, key, name, start_date, end_date, adjustment) VALUES ($1,999,$2,$3,$4,NULL,TRUE)", [year, adj.key, adj.name, adj.start]);
  await audit(c, { actor: u.username, action: "ledger.calendar_confirm", entity: "gl_calendar", entityId: String(year), data: { frequency, periods: periods.length } });
  return { year, frequency, periods: periods.length, adjustment: adj.key };
}
