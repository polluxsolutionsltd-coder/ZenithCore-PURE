/**
 * Leave by the rules of the Syrian civil service as set out in the RFP (section 3.10.6), held in
 * the dated LEAVE rule so they can be adjusted without changing the software:
 *
 *  - Hourly leave: at most 2 hours a day; asking for more turns it into a day of administrative
 *    leave; every 7 hours taken count as one day of administrative leave.
 *  - Administrative (annual) leave: days a year by years of service (15 / 21 / 26 / 30), and 30
 *    from the age of 50; renewed each 1 January.
 *  - Unpaid leave: at most 1,800 days over a whole career.
 *  - Marriage (7 days) and Hajj (30 days, or 7 for the Christian pilgrimage): once only.
 *  - Bereavement: 5 days, for a father, mother, brother, sister, spouse, son or daughter.
 *  - Sick leave: up to 200 days a year, at most 180 in a row. Maternity leave as set by policy;
 *    extended maternity leave (30 days, unpaid) straight after it. Nursing hour: one hour a day
 *    until the child is one year old.
 *  - The document each kind needs (marriage, death or birth certificate, medical report, Hajj
 *    document) is recorded with the request.
 *  - Approval chain by kind and length: administrative leave 1–3 days line manager; 4–7 days line
 *    manager and deputy minister; over 7 days line manager, assistant minister and minister.
 *    Marriage, bereavement, sick and maternity: the line manager gives an opinion and the assistant
 *    minister decides. Extended maternity and Hajj: deputy minister. Nursing hour: the line manager
 *    is informed. Other leave: 1 day line manager; 2–3 days assistant minister; more, the minister.
 *  - Each step has a time limit; overdue steps are flagged. A ministry approver signs the steps of
 *    their title (minister, deputy or assistant minister); where the ministry has no one with that
 *    title, the minister signs as acting, and it is recorded so.
 *  - A line manager without a portal account: the ministry's HR records their decision from the
 *    signed paper form. An official without a line manager: the step is skipped, and recorded so.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";

export type StepName = "LINE_MANAGER" | "LINE_MANAGER_OPINION" | "INFORM_LINE_MANAGER" | "DEPUTY_MINISTER" | "ASSISTANT_MINISTER" | "MINISTER";
export interface KindRule {
  basis: "year" | "career" | "once" | "event" | "hours" | "child";
  days?: number | Record<string, number>;   // a number, or by variant (e.g. Hajj: { HAJJ: 30, CHRISTIAN: 7 })
  maxConsecutive?: number;
  calendar?: boolean;                        // counted in calendar days (otherwise working days)
  document?: string;                         // the supporting document needed
  relations?: string[];                      // bereavement: whose death
  afterKind?: string;                        // extended maternity: straight after maternity
  gender?: "F" | "M";
}
export interface LeaveRule {
  weekend: number[]; unpaid: string[]; unusedAlertDays?: number;
  entitlements?: Record<string, number>;     // the simple form (other country packs)
  kinds?: Record<string, KindRule>;
  adminDays?: { minYears: number; days: number }[]; adminDaysAge?: number; adminDaysAtAge?: number;
  hourly?: { maxHoursPerDay: number; hoursPerDay: number };
  approval?: Record<string, { upTo: number | null; steps: StepName[] }[]>;
  stepDays?: number;
}
const MINISTERIAL: StepName[] = ["DEPUTY_MINISTER", "ASSISTANT_MINISTER", "MINISTER"];
const MANAGER_STEPS: StepName[] = ["LINE_MANAGER", "LINE_MANAGER_OPINION", "INFORM_LINE_MANAGER"];
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const today = () => new Date().toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;
const ministryScope = (u: AuthUser) => (u.role === "HR_OFFICER" && u.orgId === "MOF") || ["ADMIN", "AUDITOR"].includes(u.role) ? null : u.orgId;

export async function leaveRule(c: Db = db(), date?: string) { return (await getRule("LEAVE", [], date, c)) as LeaveRule | null; }

/** The kinds of the rule, from the full form or the simple one (days a year per kind). */
export function kindsOf(rule: LeaveRule): Record<string, KindRule> {
  if (rule.kinds) return rule.kinds;
  return Object.fromEntries(Object.entries(rule.entitlements ?? {}).map(([k, d]) => [k, { basis: "year" as const, days: d }]));
}
export function workingDays(from: string, to: string, weekend: number[]) {
  let n = 0;
  for (let d = Date.parse(from + "T00:00:00Z"); d <= Date.parse(to + "T00:00:00Z"); d += 864e5) if (!weekend.includes(new Date(d).getUTCDay())) n++;
  return n;
}
const calendarDays = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
const yearsBetween = (a: string, b: string) => { const x = new Date(a), y = new Date(b); let n = y.getUTCFullYear() - x.getUTCFullYear(); if (y.getUTCMonth() < x.getUTCMonth() || (y.getUTCMonth() === x.getUTCMonth() && y.getUTCDate() < x.getUTCDate())) n--; return n; };
const d10 = (v: any) => v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null;

/** Days of administrative leave an employee is entitled to in a year (service and age on 1 January). */
export function adminEntitlement(rule: LeaveRule, e: { hire_date?: any; birth_date?: any }, year: number) {
  const k = kindsOf(rule).ANNUAL;
  if (!rule.adminDays?.length) return typeof k?.days === "number" ? k.days : 0;
  const jan1 = `${year}-01-01`, hire = d10(e.hire_date), birth = d10(e.birth_date);
  const service = hire ? Math.max(0, yearsBetween(hire, jan1)) : 0;
  let days = 0;
  for (const b of [...rule.adminDays].sort((a, b) => a.minYears - b.minYears)) if (service >= b.minYears) days = b.days;
  if (birth && rule.adminDaysAge && yearsBetween(birth, jan1) >= rule.adminDaysAge) days = Math.max(days, rule.adminDaysAtAge ?? days);
  return days;
}

/** Balance of each kind for an employee: entitled, used (approved and pending), remaining. */
export async function leaveBalance(c: Db, no: string, year = new Date().getFullYear()) {
  const rule = await leaveRule(c);
  if (!rule) return [];
  const e = (await c.query("SELECT employee_no, hire_date, birth_date, gender FROM payroll_employees WHERE employee_no = $1", [no])).rows[0] ?? {};
  const rows = (await c.query(
    `SELECT kind, status, days, hours, EXTRACT(YEAR FROM from_date)::int AS y FROM leave_requests WHERE employee_no = $1 AND status IN ('APPROVED','SUBMITTED')`, [no])).rows;
  const hoursPerDay = rule.hourly?.hoursPerDay ?? 7;
  const out: any[] = [];
  for (const [kind, k] of Object.entries(kindsOf(rule))) {
    const mine = rows.filter((r: any) => r.kind === kind);
    const inYear = mine.filter((r: any) => r.y === year);
    const sum = (rs: any[], f: (r: any) => number) => rs.reduce((s, r) => s + f(r), 0);
    let entitled: number | null = null, used = 0, pending = 0;
    if (kind === "ANNUAL") {
      entitled = adminEntitlement(rule, e, year);
      const hourly = rows.filter((r: any) => r.kind === "HOURLY" && r.y === year);
      used = sum(inYear, r => r.days) + sum(hourly, r => Number(r.hours ?? 0)) / hoursPerDay;
      pending = sum(inYear.filter((r: any) => r.status === "SUBMITTED"), r => r.days) + sum(hourly.filter((r: any) => r.status === "SUBMITTED"), r => Number(r.hours ?? 0)) / hoursPerDay;
    } else if (k.basis === "hours") {
      entitled = null; used = sum(inYear, r => Number(r.hours ?? 0)); pending = sum(inYear.filter((r: any) => r.status === "SUBMITTED"), r => Number(r.hours ?? 0));
    } else if (k.basis === "career") {
      entitled = Number(k.days ?? 0); used = sum(mine, r => r.days); pending = sum(mine.filter((r: any) => r.status === "SUBMITTED"), r => r.days);
    } else if (k.basis === "once") {
      entitled = typeof k.days === "number" ? k.days : Math.max(...Object.values(k.days ?? { x: 0 }));
      used = sum(mine, r => r.days); pending = sum(mine.filter((r: any) => r.status === "SUBMITTED"), r => r.days);
      if (mine.length) entitled = used;            // taken once: nothing more
    } else if (k.basis === "event" || k.basis === "child") {
      entitled = typeof k.days === "number" ? k.days : null; used = sum(inYear, r => r.days); pending = sum(inYear.filter((r: any) => r.status === "SUBMITTED"), r => r.days);
    } else {
      entitled = typeof k.days === "number" ? k.days : 0; used = sum(inYear, r => r.days); pending = sum(inYear.filter((r: any) => r.status === "SUBMITTED"), r => r.days);
    }
    const remaining = entitled === null ? null : r2(entitled - (k.basis === "event" || k.basis === "child" ? 0 : used));
    out.push({ kind, basis: k.basis, entitled, used: r2(used), pending: r2(pending), remaining, unpaid: rule.unpaid.includes(kind), document: k.document ?? null, calendar: !!k.calendar,
               ...(kind === "HOURLY" ? { maxHoursPerDay: rule.hourly?.maxHoursPerDay ?? 2 } : {}) });
  }
  return out;
}

/** The approval chain for a kind and a length. */
export function chainFor(rule: LeaveRule, kind: string, days: number): StepName[] {
  const bands = rule.approval?.[kind] ?? rule.approval?.OTHER ?? [{ upTo: null, steps: ["LINE_MANAGER", "MINISTER"] as StepName[] }];
  return (bands.find(b => b.upTo === null || days <= b.upTo) ?? bands[bands.length - 1]).steps;
}
function addWorkingDays(from: string, n: number, weekend: number[]) {
  let t = Date.parse(from + "T00:00:00Z"), k = 0;
  while (k < n) { t += 864e5; if (!weekend.includes(new Date(t).getUTCDay())) k++; }
  return new Date(t).toISOString().slice(0, 10);
}

export interface LeaveInput { kind: string; from: string; to?: string; hours?: number; note?: string; document?: { number?: string; issuedOn?: string; issuer?: string }; relation?: string; variant?: string; childBirth?: string }

/**
 * Files a leave request (FP 8.25.3, 8.25.8): by HR, by the official in the portal, or by their
 * line manager. Checks the kind's limits and document, builds the approval chain and starts it.
 */
export async function fileLeave(c: Db, u: AuthUser, e: any, input: LeaveInput, via: "HR" | "SELF" | "MANAGER") {
  const rule = await leaveRule(c, input.from);
  if (!rule) throw badRequest("hr.no_leave_rule");
  const kinds = kindsOf(rule);
  let kind = input.kind;
  const k0 = kinds[kind];
  if (!k0) throw badRequest("hr.unknown_leave_kind");
  const to = input.to ?? input.from;
  if (!isDate(input.from) || !isDate(to) || to < input.from) throw badRequest("hr.invalid_dates");
  if (input.from.slice(0, 4) !== to.slice(0, 4)) throw badRequest("hr.leave_crosses_year");
  let hours: number | null = null, days = 0, converted: string | null = null, note = input.note?.trim() || null;
  const details: any = {};
  // hourly leave: at most the daily maximum; more turns into a day of administrative leave
  if (k0.basis === "hours") {
    if (to !== input.from) throw badRequest("hr.hourly_one_day");
    const h = Number(input.hours);
    if (!(h > 0) || h > (rule.hourly?.hoursPerDay ?? 7)) throw badRequest("hr.invalid_hours", { max: rule.hourly?.hoursPerDay ?? 7 });
    if (h > (rule.hourly?.maxHoursPerDay ?? 2)) { converted = `${h} hours of hourly leave`; kind = "ANNUAL"; }
    else hours = h;
  }
  const k = kinds[kind];
  if (k.document) {
    const d = input.document ?? {};
    if (typeof d.number !== "string" || d.number.trim().length < 2 || !isDate(d.issuedOn) || d.issuedOn! > today()) throw badRequest("hr.document_required", { document: k.document });
    details.document = { type: k.document, number: d.number.trim(), issuedOn: d.issuedOn, issuer: d.issuer?.trim() || null };
  }
  if (k.gender && e.gender && e.gender !== k.gender) throw badRequest("hr.leave_not_applicable");
  if (k.relations) {
    if (!k.relations.includes(input.relation ?? "")) throw badRequest("hr.relation_not_covered");
    details.relation = input.relation;
  }
  if (kind !== "HOURLY" || converted) {
    if (k.basis === "child") {
      if (!isDate(input.childBirth) || input.childBirth! > input.from) throw badRequest("hr.child_birth_required");
      const oneYear = new Date(input.childBirth! + "T00:00:00Z"); oneYear.setUTCFullYear(oneYear.getUTCFullYear() + 1);
      if (to >= oneYear.toISOString().slice(0, 10)) throw badRequest("hr.child_over_one", { until: oneYear.toISOString().slice(0, 10) });
      details.childBirth = input.childBirth; hours = 1;     // one hour a day
    } else if (converted) days = 1;
    else days = k.calendar ? calendarDays(input.from, to) : workingDays(input.from, to, rule.weekend);
    if (k.basis !== "child" && !days) throw badRequest("hr.no_working_days");
  }
  const overlap = (await c.query(`SELECT ref FROM leave_requests WHERE employee_no = $1 AND status IN ('SUBMITTED','APPROVED') AND from_date <= $3 AND to_date >= $2
                                   AND kind NOT IN ('HOURLY','NURSING') AND $4 NOT IN ('HOURLY','NURSING')`, [e.employee_no, input.from, to, kind])).rows[0];
  if (overlap) throw conflict("hr.leave_overlaps", { ref: overlap.ref });
  if (k.maxConsecutive && days > k.maxConsecutive) throw badRequest("hr.leave_too_long", { max: k.maxConsecutive });
  // limits of the kind
  const bal = (await leaveBalance(c, e.employee_no, Number(input.from.slice(0, 4)))).find((b: any) => b.kind === kind)!;
  if (k.basis === "once") {
    if (bal.used > 0) throw conflict("hr.leave_once_only");
    const cap = typeof k.days === "number" ? k.days : (k.days as Record<string, number>)[input.variant ?? ""];
    if (!cap) throw badRequest("hr.variant_required", { variants: Object.keys(k.days as object) });
    if (typeof k.days !== "number") details.variant = input.variant;
    if (days > cap) throw badRequest("hr.leave_exceeds_balance", { days, remaining: cap });
  } else if (k.basis === "event") {
    if (typeof k.days === "number" && days > k.days) throw badRequest("hr.leave_exceeds_balance", { days, remaining: k.days });
  } else if (k.basis !== "hours" && k.basis !== "child" && bal.remaining !== null && days > bal.remaining) {
    throw badRequest("hr.leave_exceeds_balance", { days, remaining: bal.remaining });
  }
  if (k.afterKind) {
    const prev = (await c.query(`SELECT to_date::text AS t FROM leave_requests WHERE employee_no = $1 AND kind = $2 AND status = 'APPROVED' ORDER BY to_date DESC LIMIT 1`, [e.employee_no, k.afterKind])).rows[0];
    const next = prev ? new Date(Date.parse(prev.t + "T00:00:00Z") + 864e5).toISOString().slice(0, 10) : null;
    if (!next || input.from !== next) throw badRequest("hr.leave_must_follow", { kind: k.afterKind, from: next });
  }
  // the chain
  const names = chainFor(rule, kind, days);
  const due = addWorkingDays(today(), rule.stepDays ?? 2, rule.weekend);
  const mgrUser = e.line_manager ? (await c.query("SELECT id, username FROM users WHERE employee_no = $1 AND active", [e.line_manager])).rows[0] : null;
  const steps = names.map((s): any => {
    if (MANAGER_STEPS.includes(s) && !e.line_manager) return { step: s, status: "SKIPPED", note: "no line manager on record" };
    if (s === "INFORM_LINE_MANAGER") return { step: s, status: "DONE", decision: "informed", at: new Date().toISOString() };
    if ((s === "LINE_MANAGER" || s === "LINE_MANAGER_OPINION") && via === "MANAGER")
      return { step: s, status: "DONE", decision: s === "LINE_MANAGER" ? "approve" : "favourable", by: u.username, at: new Date().toISOString(), note: "filed by the line manager" };
    return { step: s, status: "PENDING", due };
  });
  const current = steps.findIndex(s => s.status === "PENDING");
  const status = current < 0 ? "APPROVED" : "SUBMITTED";
  const seq = (await c.query("SELECT nextval('leave_ref_seq') AS n")).rows[0].n;
  const ref = `LV-${input.from.slice(0, 4)}-${String(seq).padStart(5, "0")}`;
  const ms = managerStatus(steps);
  if (converted) note = [note, `Converted from ${converted}`].filter(Boolean).join(" – ");
  const r = (await c.query(
    `INSERT INTO leave_requests (ref, employee_no, kind, from_date, to_date, days, hours, note, created_by, filed_via, manager_status, manager_by, manager_at, steps, current_step, status, document, details, converted_from,
                                 decided_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
    [ref, e.employee_no, kind, input.from, to, days, hours, note, u.id, via, ms, via === "MANAGER" ? u.username : null, via === "MANAGER" ? new Date() : null,
     JSON.stringify(steps), current < 0 ? null : current, status, details.document ?? null, JSON.stringify(details), converted, status === "APPROVED" ? new Date() : null])).rows[0];
  await audit(c, { actor: u.username, action: "hr.leave_request", entity: "leave_request", entityId: r.id, data: { ref, employeeNo: e.employee_no, kind, from: input.from, to, days, hours, via, chain: names, converted } });
  if (steps.some(s => s.step === "INFORM_LINE_MANAGER" && s.status === "DONE") && mgrUser) await notify(c, { userId: mgrUser.id, key: "portal.leave_informed", params: { ref, employee: e.employee_no } });
  if (current >= 0) await notifyStep(c, { ...e, ref, created_by: u.id }, steps[current].step, mgrUser);
  return { id: r.id, ref, days, hours, kind, status, chain: names, currentStep: current < 0 ? null : steps[current].step, withManager: current >= 0 && MANAGER_STEPS.includes(steps[current].step), converted: !!converted };
}

function managerStatus(steps: any[]) {
  const m = steps.find(s => s.step === "LINE_MANAGER" || s.step === "LINE_MANAGER_OPINION");
  if (!m || m.status === "SKIPPED") return null;
  if (m.status === "PENDING") return "PENDING";
  return ["approve", "favourable"].includes(m.decision) ? "ENDORSED" : "REFUSED";
}

async function notifyStep(c: Db, r: any, step: StepName, mgrUser?: any) {
  if (MANAGER_STEPS.includes(step)) {
    const m = mgrUser ?? (r.line_manager ? (await c.query("SELECT id FROM users WHERE employee_no = $1 AND active", [r.line_manager])).rows[0] : null);
    if (m) await notify(c, { userId: m.id, key: "portal.leave_to_endorse", params: { ref: r.ref, employee: r.employee_no } });
    else await notify(c, { role: "HR_OFFICER", orgId: r.ministry_id, key: "hr.leave_manager_on_paper", params: { ref: r.ref } });
  } else await notify(c, { role: "MINISTRY_APPROVER", orgId: r.ministry_id, key: "hr.leave_awaiting", params: { ref: r.ref } });
}

/** Who may decide the current step, for a user: the decisions open to them (and whether as acting). */
async function canDecide(c: Db, u: AuthUser, r: any): Promise<{ decisions: string[]; acting?: string } | null> {
  if (r.status !== "SUBMITTED" || r.current_step === null) return null;
  const step: StepName = r.steps[r.current_step].step;
  const opinion = step === "LINE_MANAGER_OPINION";
  const decisions = opinion ? ["favourable", "unfavourable"] : ["approve", "reject"];
  if (MANAGER_STEPS.includes(step)) {
    if (u.role === "EMPLOYEE") {
      const me = (await c.query("SELECT employee_no FROM users WHERE id = $1", [u.id])).rows[0]?.employee_no;
      return me && me === r.line_manager ? { decisions } : null;
    }
    if (u.role === "HR_OFFICER" && (u.orgId === "MOF" || u.orgId === r.ministry_id)) {
      const has = (await c.query("SELECT 1 FROM users WHERE employee_no = $1 AND active", [r.line_manager])).rows[0];
      return has ? null : { decisions, acting: "recorded from the line manager's signed form" };
    }
    return null;
  }
  if (u.role !== "MINISTRY_APPROVER" || u.orgId !== r.ministry_id) return null;
  const title = (await c.query("SELECT approval_title FROM users WHERE id = $1", [u.id])).rows[0]?.approval_title ?? "MINISTER";
  if (title === step) return { decisions };
  if (title === "MINISTER") {
    const holder = (await c.query("SELECT 1 FROM users WHERE role = 'MINISTRY_APPROVER' AND org_id = $1 AND active AND approval_title = $2", [r.ministry_id, step])).rows[0];
    if (!holder) return { decisions, acting: `acting as ${step.toLowerCase().replace("_", " ")}` };
  }
  return null;
}

/** Decides the current step of a leave request (FP 8.25.9): approve or reject, or the line manager's opinion. */
export async function decideStep(u: AuthUser, id: number, input: { decision: string; reason?: string; note?: string }) {
  const reason = (input.reason ?? input.note ?? "").trim();
  return tx(async c => {
    const r = (await c.query(`SELECT l.*, e.ministry_id, e.line_manager FROM leave_requests l JOIN payroll_employees e ON e.employee_no = l.employee_no WHERE l.id = $1 FOR UPDATE OF l`, [id])).rows[0];
    if (!r) throw notFound();
    if (r.status !== "SUBMITTED") throw conflict("hr.already_decided");
    const can = await canDecide(c, u, r);
    if (!can) {
      const step = r.steps[r.current_step]?.step;
      if (u.role === "MINISTRY_APPROVER" && MANAGER_STEPS.includes(step)) throw conflict("hr.leave_with_manager");
      throw forbidden("hr.not_your_step");
    }
    if (!can.decisions.includes(input.decision)) throw badRequest("hr.invalid_decision");
    const negative = ["reject", "unfavourable"].includes(input.decision);
    if (negative && reason.length < 10) throw badRequest("hr.reason_required");
    const steps = r.steps;
    const s = steps[r.current_step];
    Object.assign(s, { status: "DONE", decision: input.decision, by: u.username, at: new Date().toISOString(), note: reason || undefined, acting: can.acting });
    let status = "SUBMITTED", current: number | null = r.current_step;
    if (input.decision === "reject") { status = "REJECTED"; current = null; }
    else {
      const next = steps.findIndex((x: any, i: number) => i > r.current_step && x.status === "PENDING");
      if (next < 0) { status = "APPROVED"; current = null; }
      else {
        current = next;
        const rule = await leaveRule(c, d10(r.from_date)!);
        steps[next].due = addWorkingDays(today(), rule?.stepDays ?? 2, rule?.weekend ?? [5, 6]);
      }
    }
    const ms = managerStatus(steps);
    await c.query(`UPDATE leave_requests SET steps = $2, current_step = $3, status = $4, manager_status = $5,
                     manager_by = CASE WHEN $6 THEN $7 ELSE manager_by END, manager_at = CASE WHEN $6 THEN now() ELSE manager_at END, manager_note = CASE WHEN $6 THEN $8 ELSE manager_note END,
                     decided_by = CASE WHEN $4 <> 'SUBMITTED' THEN $9::int ELSE decided_by END, decided_at = CASE WHEN $4 <> 'SUBMITTED' THEN now() ELSE decided_at END,
                     decision_reason = CASE WHEN $4 = 'REJECTED' THEN $8 ELSE decision_reason END
                   WHERE id = $1`,
      [id, JSON.stringify(steps), current, status, ms, MANAGER_STEPS.includes(s.step), u.username, reason || null, u.id]);
    await audit(c, { actor: u.username, action: `hr.leave_${input.decision}`, entity: "leave_request", entityId: id, data: { ref: r.ref, step: s.step, reason: reason || undefined, acting: can.acting } });
    if (status === "SUBMITTED") await notifyStep(c, r, steps[current!].step);
    else await notify(c, { userId: r.created_by, key: status === "APPROVED" ? "hr.leave_approved" : "hr.leave_rejected", params: { ref: r.ref } });
    return { status, step: s.step, next: status === "SUBMITTED" ? steps[current!].step : null, acting: can.acting ?? null };
  });
}

const READERS = ["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"];
export async function listLeave(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ministryScope(u);
  const c = db();
  const rows = (await c.query(
    `SELECT l.id, l.ref, l.employee_no, l.kind, l.from_date::text AS from_date, l.to_date::text AS to_date, l.days, l.hours::float8 AS hours, l.note, l.status, l.decision_reason, l.filed_via,
            l.manager_status, l.manager_by, l.manager_note, l.steps, l.current_step, l.document, l.details, l.converted_from,
            e.full_name_ar, e.full_name_en, e.ministry_id, e.line_manager, cu.username AS created_by_name, du.username AS decided_by_name
       FROM leave_requests l JOIN payroll_employees e ON e.employee_no = l.employee_no JOIN users cu ON cu.id = l.created_by LEFT JOIN users du ON du.id = l.decided_by
      ${m ? "WHERE e.ministry_id = $1" : ""} ORDER BY l.id DESC LIMIT 500`, m ? [m] : [])).rows;
  const out: any[] = [];
  for (const r of rows) {
    const can = r.status === "SUBMITTED" ? await canDecide(c, u, r) : null;
    out.push({ ...r, actions: can?.decisions ?? [], acting: can?.acting ?? null, currentStepName: r.current_step === null ? null : r.steps[r.current_step]?.step ?? null });
  }
  return out;
}

/** Leave steps past their time limit, for the alerts (FP 8.25.9). */
export async function overdueSteps(c: Db) {
  return (await c.query(
    `SELECT l.id, l.ref, l.employee_no, e.ministry_id, (l.steps -> l.current_step ->> 'step') AS step, (l.steps -> l.current_step ->> 'due') AS due
       FROM leave_requests l JOIN payroll_employees e ON e.employee_no = l.employee_no
      WHERE l.status = 'SUBMITTED' AND l.current_step IS NOT NULL AND (l.steps -> l.current_step ->> 'due') < $1`, [today()])).rows;
}

/** Employees on approved unpaid leave for the whole of a payroll month (YYYY-MM). */
export async function onUnpaidLeave(c: Db, period: string): Promise<Set<string>> {
  const rule = await leaveRule(c, `${period}-01`);
  if (!rule?.unpaid?.length) return new Set();
  const first = `${period}-01`;
  const last = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const rows = (await c.query("SELECT employee_no FROM leave_requests WHERE status = 'APPROVED' AND kind = ANY($1) AND from_date <= $2 AND to_date >= $3", [rule.unpaid, first, last])).rows;
  return new Set(rows.map((r: any) => r.employee_no));
}

/** The kinds of leave and their limits, for the forms. */
export async function leaveKinds(u: AuthUser) {
  if (![...READERS, "EMPLOYEE"].includes(u.role)) throw forbidden();
  const rule = await leaveRule(db());
  if (!rule) return { kinds: {}, hourly: null, approval: {} };
  return { kinds: kindsOf(rule), hourly: rule.hourly ?? null, approval: rule.approval ?? {} };
}
