/**
 * GS 1.5.7: calendar integration – each user subscribes their own calendar (Outlook, Google Calendar,
 * Apple Calendar, Thunderbird) to a private iCalendar feed (RFC 5545) of what concerns them in SIFMIS:
 * public holidays and the payroll calendar, their own leave, the service-desk tickets they must resolve,
 * certificates expiring (administrators). The feed address carries a secret token; the user can replace
 * it at any time, which stops the old address.
 */
import crypto from "node:crypto";
import { db, tx } from "../../db/index.js";
import { AuthUser, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { getRule } from "../rules/rules.service.js";

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
const publicUrl = () => (process.env.PUBLIC_URL ?? "http://localhost:8080").replace(/\/$/, "");

export async function calendarStatus(u: AuthUser) {
  const r = (await db().query("SELECT created_at FROM calendar_feeds WHERE user_id = $1", [u.id])).rows[0];
  return { active: !!r, since: r?.created_at ?? null };
}
/** Creates (or replaces) the user's feed address; the token is shown once. */
export async function newCalendarFeed(u: AuthUser) {
  const token = crypto.randomBytes(24).toString("base64url");
  await tx(async c => {
    await c.query("INSERT INTO calendar_feeds (user_id, token_hash) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET token_hash = $2, created_at = now()", [u.id, hash(token)]);
    await audit(c, { actor: u.username, action: "calendar.feed_issued", entity: "user", entityId: u.id });
  });
  return { url: `${publicUrl()}/api/public/calendar/${token}.ics`, webcal: `${publicUrl().replace(/^https?:/, "webcal:")}/api/public/calendar/${token}.ics` };
}
export async function stopCalendarFeed(u: AuthUser) {
  await tx(async c => {
    await c.query("DELETE FROM calendar_feeds WHERE user_id = $1", [u.id]);
    await audit(c, { actor: u.username, action: "calendar.feed_stopped", entity: "user", entityId: u.id });
  });
  return { active: false };
}

/* ---------------- iCalendar ---------------- */

const esc = (s: string) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const day = (d: string | Date) => (typeof d === "string" ? d : d.toISOString()).slice(0, 10).replace(/-/g, "");
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const nextDay = (d: string) => { const x = new Date(d.slice(0, 10) + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
/** Lines longer than 75 octets are folded (RFC 5545 §3.1). */
function fold(line: string) {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ""; }
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}
type Ev = { uid: string; summary: string; start: string | Date; end?: string | Date; allDay: boolean; description?: string; url?: string; category: string };

export async function calendarFeed(token: string) {
  const c = db();
  const f = (await c.query("SELECT f.user_id, u.username, u.role, u.lang, u.employee_no FROM calendar_feeds f JOIN users u ON u.id = f.user_id WHERE f.token_hash = $1 AND u.active", [hash(token)])).rows[0];
  if (!f) throw notFound();
  const lang = ["ar", "en", "fr"].includes(f.lang) ? f.lang : "ar";
  const L = (en: string, ar: string, fr: string) => (lang === "ar" ? ar : lang === "fr" ? fr : en);
  const ev: Ev[] = [];
  const year = new Date().getUTCFullYear();
  for (const y of [year, year + 1]) {
    const cal = await getRule("FISCAL_CALENDAR", [], `${y}-06-30`, c);
    for (const h of (cal?.holidays ?? []).filter((d: string) => d.startsWith(String(y))))
      ev.push({ uid: `holiday-${h}`, summary: L("Public holiday", "عطلة رسمية", "Jour férié"), start: h, allDay: true, category: "HOLIDAY" });
  }
  for (const p of (await c.query("SELECT period, cutoff_date, pay_date FROM payroll_calendar WHERE pay_date >= current_date - 31 ORDER BY pay_date LIMIT 14")).rows) {
    if (p.cutoff_date) ev.push({ uid: `payroll-cutoff-${p.period}`, summary: L(`Payroll cut-off ${p.period}`, `آخر موعد لتعديلات الرواتب ${p.period}`, `Clôture de la paie ${p.period}`), start: p.cutoff_date, allDay: true, category: "PAYROLL" });
    if (p.pay_date) ev.push({ uid: `payroll-pay-${p.period}`, summary: L(`Pay day ${p.period}`, `يوم صرف الرواتب ${p.period}`, `Jour de paie ${p.period}`), start: p.pay_date, allDay: true, category: "PAYROLL" });
  }
  if (f.employee_no) for (const l of (await c.query(
    "SELECT ref, kind, from_date, to_date, status FROM leave_requests WHERE employee_no = $1 AND status NOT IN ('REJECTED','CANCELLED') AND to_date >= current_date - 60 ORDER BY from_date", [f.employee_no])).rows)
    ev.push({ uid: `leave-${l.ref}`, summary: `${L("Leave", "إجازة", "Congé")} (${l.kind}) – ${l.status}`, start: l.from_date, end: nextDay(day(l.to_date).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")), allDay: true, category: "LEAVE" });
  for (const t of (await c.query(
    "SELECT ref, priority, subject, resolve_due FROM sd_tickets WHERE assignee = $1 AND status NOT IN ('RESOLVED','CLOSED') ORDER BY resolve_due", [f.username])).rows)
    ev.push({ uid: `sd-${t.ref}`, summary: `${t.ref} ${t.priority}: ${t.subject}`, start: new Date(new Date(t.resolve_due).getTime() - 30 * 60_000), end: t.resolve_due, allDay: false,
      description: L("Resolution target", "موعد الحل المستهدف", "Échéance de résolution"), url: `${publicUrl()}/#/servicedesk`, category: "SERVICE_DESK" });
  if (f.role === "ADMIN") for (const x of (await c.query(
    "SELECT id, kind, subject, not_after FROM certificates WHERE status = 'ACTIVE' AND kind <> 'USER_SIGNING' AND not_after < now() + interval '120 days'")).rows)
    ev.push({ uid: `cert-${x.id}`, summary: `${L("Certificate expires", "انتهاء صلاحية شهادة", "Expiration du certificat")}: ${x.kind} ${x.subject}`, start: day(x.not_after).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"), allDay: true, category: "PKI" });

  const now = stamp(new Date());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ZenithCore//SIFMIS//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(`SIFMIS – ${f.username}`)}`, "X-WR-TIMEZONE:Asia/Damascus", "REFRESH-INTERVAL;VALUE=DURATION:PT1H"];
  for (const e of ev) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}@sifmis`, `DTSTAMP:${now}`);
    if (e.allDay) {
      const s = day(e.start);
      lines.push(`DTSTART;VALUE=DATE:${s}`, `DTEND;VALUE=DATE:${e.end ? day(e.end) : day(nextDay(s.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")))}`, "TRANSP:TRANSPARENT");
    } else lines.push(`DTSTART:${stamp(new Date(e.start))}`, `DTEND:${stamp(new Date(e.end ?? e.start))}`);
    lines.push(`SUMMARY:${esc(e.summary)}`, `CATEGORIES:${e.category}`);
    if (e.description) lines.push(`DESCRIPTION:${esc(e.description)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
