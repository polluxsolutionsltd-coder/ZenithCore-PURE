/**
 * GS 1.6.1: the internal service desk – incidents and service requests from SIFMIS users.
 *
 *  - Logging: any signed-in user raises an incident or request on a module and category, with impact
 *    and urgency; before it is logged, the knowledge base suggests articles that may answer it.
 *  - Priority: from impact × urgency (P1 … P4), the ITIL matrix.
 *  - Routing: the Ministry's routing rules (SERVICE_DESK rule) send it to a support group by module and
 *    category; a member takes it, or the group lead assigns it.
 *  - Service levels: response and resolution targets by priority (SERVICE_DESK rule); due times are set
 *    at logging. A worker reminds the assignee before the resolution target and escalates to the group
 *    lead, then to the administrators, when a target is missed.
 *  - Tracking: every status change and note is kept; the requester follows the ticket and is notified.
 */
import { db, Db, tx } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";

export type SdRule = {
  targets: Record<"P1" | "P2" | "P3" | "P4", { respondMinutes: number; resolveHours: number }>;
  routes: { module: string; category?: string; group: string }[];
  defaultGroup: string;
  remindAtShare: number; // remind when this share of the resolution time has gone
};
export const SD_DEFAULT: SdRule = {
  targets: { P1: { respondMinutes: 15, resolveHours: 4 }, P2: { respondMinutes: 30, resolveHours: 8 }, P3: { respondMinutes: 240, resolveHours: 24 }, P4: { respondMinutes: 480, resolveHours: 72 } },
  routes: [], defaultGroup: "SD-L1", remindAtShare: 0.75,
};
const LEVEL = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
/** Impact × urgency → priority. */
export function priorityOf(impact: keyof typeof LEVEL, urgency: keyof typeof LEVEL) {
  return (["P1", "P2", "P3", "P4", "P4"] as const)[LEVEL[impact] + LEVEL[urgency]];
}
const STATUSES = ["NEW", "ASSIGNED", "IN_PROGRESS", "WAITING", "RESOLVED", "CLOSED"];
const AGENT_ROLES = ["ADMIN", "HELPDESK"];

async function rule(c: Db = db()): Promise<SdRule> { return { ...SD_DEFAULT, ...((await getRule("SERVICE_DESK", [], undefined, c)) ?? {}) }; }
async function groupsOf(c: Db, username: string) {
  return (await c.query("SELECT code, lead FROM sd_groups WHERE $1 = ANY(members) OR lead = $1", [username])).rows as { code: string; lead: string }[];
}
async function isAgent(c: Db, u: AuthUser, group?: string) {
  if (AGENT_ROLES.includes(u.role)) return true;
  const g = await groupsOf(c, u.username);
  return group ? g.some(x => x.code === group) : g.length > 0;
}

/** Knowledge-base articles that may answer a question (shown before a ticket is logged). */
export async function searchKb(u: AuthUser, q: { q?: string; module?: string }) {
  const words = String(q.q ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2).slice(0, 8);
  const rows = (await db().query(
    `SELECT id, module, title_en, title_ar, title_fr, body_en, body_ar, body_fr, tags, views, helpful, deflected FROM kb_articles
      WHERE published AND ($1::text IS NULL OR module = $1) ORDER BY helpful DESC, id`, [q.module || null])).rows;
  if (!words.length) return rows.slice(0, 20);
  const score = (a: any) => words.reduce((s, w) => s + (`${a.title_en} ${a.title_ar} ${a.title_fr} ${(a.tags ?? []).join(" ")}`.toLowerCase().includes(w) ? 3 : 0)
    + (`${a.body_en} ${a.body_ar} ${a.body_fr}`.toLowerCase().includes(w) ? 1 : 0), 0);
  return rows.map(a => ({ ...a, score: score(a) })).filter(a => a.score > 0).sort((a, b) => b.score - a.score).slice(0, 8);
}
export async function kbFeedback(u: AuthUser, id: number, kind: string) {
  const col = { view: "views", helpful: "helpful", deflected: "deflected" }[kind];
  if (!col) throw badRequest("sd.bad_feedback");
  const r = await db().query(`UPDATE kb_articles SET ${col} = ${col} + 1 WHERE id = $1 AND published RETURNING id, views, helpful, deflected`, [id]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}
export async function saveKb(u: AuthUser, id: number | null, b: any) {
  if (!(await isAgent(db(), u))) throw forbidden();
  const f = ["module", "title_en", "title_ar", "title_fr", "body_en", "body_ar", "body_fr"].map(k => String(b?.[k] ?? "").trim());
  if (f.some(x => !x)) throw badRequest("sd.kb_incomplete");
  const tags = (Array.isArray(b?.tags) ? b.tags : String(b?.tags ?? "").split(",")).map((t: any) => String(t).trim().toLowerCase()).filter(Boolean);
  return tx(async c => {
    const r = id
      ? (await c.query(`UPDATE kb_articles SET module=$2, title_en=$3, title_ar=$4, title_fr=$5, body_en=$6, body_ar=$7, body_fr=$8, tags=$9, published=$10, updated_by=$11, updated_at=now() WHERE id=$1 RETURNING *`,
        [id, ...f, tags, b?.published !== false, u.username])).rows[0]
      : (await c.query(`INSERT INTO kb_articles (module, title_en, title_ar, title_fr, body_en, body_ar, body_fr, tags, published, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [...f, tags, b?.published !== false, u.username])).rows[0];
    if (!r) throw notFound();
    await audit(c, { actor: u.username, action: id ? "sd.kb_updated" : "sd.kb_created", entity: "kb_article", entityId: r.id });
    return r;
  });
}

export async function createTicket(u: AuthUser, b: { kind?: string; module?: string; category?: string; impact?: string; urgency?: string; subject?: string; description?: string; kbTried?: number[] }) {
  const kind = String(b?.kind ?? "INCIDENT");
  if (!["INCIDENT", "REQUEST"].includes(kind)) throw badRequest("sd.bad_kind");
  const impact = String(b?.impact ?? "MEDIUM") as keyof typeof LEVEL, urgency = String(b?.urgency ?? "MEDIUM") as keyof typeof LEVEL;
  if (!(impact in LEVEL) || !(urgency in LEVEL)) throw badRequest("sd.bad_priority");
  const module = String(b?.module ?? "").trim().toLowerCase(), category = String(b?.category ?? "").trim().toLowerCase() || "other";
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(module)) throw badRequest("sd.bad_module");
  const subject = String(b?.subject ?? "").trim(), description = String(b?.description ?? "").trim();
  if (subject.length < 5 || description.length < 10) throw badRequest("sd.describe_more");
  return tx(async c => {
    const r = await rule(c);
    const priority = priorityOf(impact, urgency);
    const route = r.routes.find(x => x.module === module && x.category === category) ?? r.routes.find(x => x.module === module && !x.category);
    const group = (await c.query("SELECT code, lead FROM sd_groups WHERE code = $1", [route?.group ?? r.defaultGroup])).rows[0]
      ?? (await c.query("SELECT code, lead FROM sd_groups ORDER BY code LIMIT 1")).rows[0];
    if (!group) throw conflict("sd.no_groups");
    const t = r.targets[priority];
    await c.query("SELECT pg_advisory_xact_lock(hashtext('sd:ref'))");
    const year = new Date().getUTCFullYear();
    const n = Number((await c.query("SELECT COUNT(*)::int + 1 AS n FROM sd_tickets WHERE ref LIKE $1", [`SD-${year}-%`])).rows[0].n);
    const ref = `SD-${year}-${String(n).padStart(5, "0")}`;
    const row = (await c.query(
      `INSERT INTO sd_tickets (ref, kind, requester_id, module, category, impact, urgency, priority, subject, description, status, group_code, response_due, resolve_due)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'NEW',$11, now() + ($12 || ' minutes')::interval, now() + ($13 || ' hours')::interval) RETURNING *`,
      [ref, kind, u.id, module, category, impact, urgency, priority, subject, description, group.code, String(t.respondMinutes), String(t.resolveHours)])).rows[0];
    await c.query("INSERT INTO sd_events (ticket_id, actor, kind, status, note) VALUES ($1,$2,'LOGGED','NEW',$3)",
      [row.id, u.username, b?.kbTried?.length ? `Knowledge base articles seen first: ${b.kbTried.join(", ")}` : null]);
    for (const m of (await c.query("SELECT id FROM users WHERE active AND username IN (SELECT unnest(members || ARRAY[lead]) FROM sd_groups WHERE code = $1)", [group.code])).rows)
      await notify(c, { userId: m.id, key: "sd.new_ticket", params: { ref, priority, subject } });
    await audit(c, { actor: u.username, action: "sd.logged", entity: "sd_ticket", entityId: ref, data: { priority, group: group.code } });
    return row;
  });
}

export async function listTickets(u: AuthUser, q: { scope?: string; status?: string; group?: string }) {
  const c = db();
  const agent = await isAgent(c, u);
  const scope = q.scope === "queue" && agent ? "queue" : q.scope === "all" && (agent || u.role === "AUDITOR") ? "all" : "mine";
  const groups = (await groupsOf(c, u.username)).map(g => g.code);
  return (await c.query(
    `SELECT t.id, t.ref, t.kind, t.module, t.category, t.priority, t.subject, t.status, t.group_code, t.assignee, t.response_due, t.resolve_due,
            t.responded_at, t.resolved_at, t.escalation, t.created_at, r.username AS requester,
            (t.resolved_at IS NULL AND t.resolve_due < now()) OR (t.resolved_at > t.resolve_due) AS breached
       FROM sd_tickets t JOIN users r ON r.id = t.requester_id
      WHERE ($1 = 'all' OR ($1 = 'mine' AND (t.requester_id = $2 OR t.assignee = $3)) OR ($1 = 'queue' AND (t.group_code = ANY($4) OR $5::boolean)))
        AND ($6::text IS NULL OR t.status = $6) AND ($7::text IS NULL OR t.group_code = $7)
      ORDER BY (t.status IN ('RESOLVED','CLOSED')), t.priority, t.resolve_due LIMIT 500`,
    [scope, u.id, u.username, groups, AGENT_ROLES.includes(u.role) && scope === "queue", q.status || null, q.group || null])).rows;
}

async function load(c: Db, u: AuthUser, id: number) {
  const t = (await c.query("SELECT t.*, r.username AS requester FROM sd_tickets t JOIN users r ON r.id = t.requester_id WHERE t.id = $1", [id])).rows[0];
  if (!t) throw notFound();
  const agent = await isAgent(c, u, t.group_code);
  if (!agent && t.requester_id !== u.id && t.assignee !== u.username && u.role !== "AUDITOR") throw notFound();
  return { t, agent };
}
export async function getTicket(u: AuthUser, id: number) {
  const c = db();
  const { t, agent } = await load(c, u, id);
  const events = (await c.query(`SELECT ts, actor, kind, status, note FROM sd_events WHERE ticket_id = $1 AND (public OR $2) ORDER BY id`, [id, agent])).rows;
  const members = agent ? (await c.query("SELECT members, lead FROM sd_groups WHERE code = $1", [t.group_code])).rows[0] : null;
  return { ...t, events, canAct: agent, members: members ? [...new Set([...(members.members ?? []), members.lead].filter(Boolean))] : [] };
}

const NEXT: Record<string, string[]> = {
  assign: ["NEW", "ASSIGNED", "IN_PROGRESS", "WAITING"], start: ["NEW", "ASSIGNED", "WAITING"], wait: ["ASSIGNED", "IN_PROGRESS"],
  resolve: ["ASSIGNED", "IN_PROGRESS", "WAITING"], close: ["RESOLVED"], reopen: ["RESOLVED"], comment: STATUSES, transfer: ["NEW", "ASSIGNED", "IN_PROGRESS", "WAITING"],
};
export async function act(u: AuthUser, id: number, b: { action?: string; assignee?: string; note?: string; group?: string; kbArticle?: number; internal?: boolean }) {
  const action = String(b?.action ?? "");
  if (!NEXT[action]) throw badRequest("sd.bad_action");
  return tx(async c => {
    const { t, agent } = await load(c, u, id);
    await c.query("SELECT 1 FROM sd_tickets WHERE id = $1 FOR UPDATE", [id]);
    const requester = t.requester_id === u.id;
    // the requester comments, confirms (close) or reopens; everything else is the support group's
    if (!agent && !(requester && ["comment", "close", "reopen"].includes(action))) throw forbidden();
    if (!NEXT[action].includes(t.status)) throw conflict("sd.wrong_status");
    const note = String(b?.note ?? "").trim() || null;
    let status = t.status, set = "", vals: any[] = [];
    switch (action) {
      case "assign": {
        const who = String(b?.assignee ?? u.username);
        const g = (await c.query("SELECT members, lead FROM sd_groups WHERE code = $1", [t.group_code])).rows[0];
        if (!g || ![...(g.members ?? []), g.lead].includes(who)) throw badRequest("sd.not_in_group");
        status = "ASSIGNED"; set = "assignee = $3, responded_at = COALESCE(responded_at, now())"; vals = [who];
        const a = (await c.query("SELECT id FROM users WHERE username = $1", [who])).rows[0];
        if (a && who !== u.username) await notify(c, { userId: a.id, key: "sd.assigned", params: { ref: t.ref, priority: t.priority } });
        break;
      }
      case "start": status = "IN_PROGRESS"; set = "assignee = COALESCE(assignee, $3), responded_at = COALESCE(responded_at, now())"; vals = [u.username]; break;
      case "wait": status = "WAITING"; break;
      case "resolve":
        if (!note) throw badRequest("sd.resolution_required");
        status = "RESOLVED"; set = "resolved_at = now(), resolution = $3, kb_article = $4, responded_at = COALESCE(responded_at, now())"; vals = [note, b?.kbArticle ?? null];
        await notify(c, { userId: t.requester_id, key: "sd.resolved", params: { ref: t.ref } });
        break;
      case "close": status = "CLOSED"; set = "closed_at = now()"; break;
      case "reopen": status = "IN_PROGRESS"; set = "resolved_at = NULL, resolution = NULL"; break;
      case "transfer": {
        const g = (await c.query("SELECT code FROM sd_groups WHERE code = $1", [b?.group])).rows[0];
        if (!g) throw badRequest("sd.unknown_group");
        status = "NEW"; set = "group_code = $3, assignee = NULL"; vals = [g.code];
        break;
      }
      case "comment": if (!note) throw badRequest("sd.note_required"); break;
    }
    await c.query(`UPDATE sd_tickets SET status = $2${set ? ", " + set : ""} WHERE id = $1`, [id, status, ...vals]);
    await c.query("INSERT INTO sd_events (ticket_id, actor, kind, status, note, public) VALUES ($1,$2,$3,$4,$5,$6)",
      [id, u.username, action.toUpperCase(), status, note, !(agent && b?.internal)]);
    if (action === "comment" && agent && !b?.internal && !requester) await notify(c, { userId: t.requester_id, key: "sd.update", params: { ref: t.ref } });
    await audit(c, { actor: u.username, action: `sd.${action}`, entity: "sd_ticket", entityId: t.ref, data: { status } });
    return { id, ref: t.ref, status };
  });
}

/** Reminders and escalations: run every few minutes. */
export async function slaSweep() {
  const r = await rule();
  let reminded = 0, escalated = 0;
  // resolution target close: remind the assignee once
  for (const t of (await db().query(
    `SELECT t.id, t.ref, t.priority, t.assignee FROM sd_tickets t WHERE t.status IN ('ASSIGNED','IN_PROGRESS') AND t.reminded_at IS NULL AND t.assignee IS NOT NULL
        AND now() >= t.created_at + (t.resolve_due - t.created_at) * $1`, [r.remindAtShare])).rows) {
    await tx(async c => {
      const a = (await c.query("SELECT id FROM users WHERE username = $1", [t.assignee])).rows[0];
      if (a) await notify(c, { userId: a.id, key: "sd.reminder", params: { ref: t.ref, priority: t.priority } });
      await c.query("UPDATE sd_tickets SET reminded_at = now() WHERE id = $1", [t.id]);
      await c.query("INSERT INTO sd_events (ticket_id, actor, kind, note, public) VALUES ($1,'system','REMINDER',NULL,false)", [t.id]);
    });
    reminded++;
  }
  // a missed target escalates: level 1 to the group lead (response or resolution), level 2 to the administrators
  for (const t of (await db().query(
    `SELECT t.id, t.ref, t.priority, t.escalation, g.lead,
            CASE WHEN t.responded_at IS NULL AND t.response_due < now() THEN 'RESPONSE' ELSE 'RESOLUTION' END AS missed
       FROM sd_tickets t JOIN sd_groups g ON g.code = t.group_code
      WHERE t.status NOT IN ('RESOLVED','CLOSED') AND (
            (t.escalation = 0 AND ((t.responded_at IS NULL AND t.response_due < now()) OR t.resolve_due < now()))
         OR (t.escalation = 1 AND t.resolve_due < now() - (t.resolve_due - t.created_at) * 0.5))`)).rows) {
    await tx(async c => {
      const level = t.escalation + 1;
      if (level === 1 && t.lead) {
        const l = (await c.query("SELECT id FROM users WHERE username = $1", [t.lead])).rows[0];
        if (l) await notify(c, { userId: l.id, key: "sd.escalated", params: { ref: t.ref, priority: t.priority, missed: t.missed, level } });
      } else await notify(c, { role: "ADMIN", key: "sd.escalated", params: { ref: t.ref, priority: t.priority, missed: t.missed, level } });
      await c.query("UPDATE sd_tickets SET escalation = $2 WHERE id = $1", [t.id, level]);
      await c.query("INSERT INTO sd_events (ticket_id, actor, kind, note, public) VALUES ($1,'system','ESCALATED',$2,false)", [t.id, `Level ${level}: ${t.missed} target missed`]);
    });
    escalated++;
  }
  return { reminded, escalated };
}
let timer: NodeJS.Timeout | null = null;
export function startServiceDesk(everyMs = 300_000) {
  if (timer) return;
  timer = setInterval(() => { slaSweep().catch(e => console.error("service desk:", e?.message ?? e)); }, everyMs);
  timer.unref?.();
}

export async function dashboard(u: AuthUser) {
  const c = db();
  if (!(await isAgent(c, u)) && u.role !== "AUDITOR") throw forbidden();
  const by = (await c.query(
    `SELECT priority, status, COUNT(*)::int AS n,
            COUNT(*) FILTER (WHERE (resolved_at IS NULL AND resolve_due < now()) OR resolved_at > resolve_due)::int AS breached
       FROM sd_tickets GROUP BY 1,2 ORDER BY 1,2`)).rows;
  const sla = (await c.query(
    `SELECT priority, COUNT(*)::int AS resolved,
            COUNT(*) FILTER (WHERE resolved_at <= resolve_due)::int AS within,
            ROUND(AVG(EXTRACT(epoch FROM responded_at - created_at) / 60)::numeric, 1)::float8 AS avg_response_min,
            ROUND(AVG(EXTRACT(epoch FROM resolved_at - created_at) / 3600)::numeric, 1)::float8 AS avg_resolve_h
       FROM sd_tickets WHERE resolved_at IS NOT NULL GROUP BY 1 ORDER BY 1`)).rows;
  const kb = (await c.query("SELECT COALESCE(SUM(deflected),0)::int AS deflected, COALESCE(SUM(views),0)::int AS views FROM kb_articles")).rows[0];
  return { by, sla, kb, groups: (await c.query("SELECT * FROM sd_groups ORDER BY code")).rows, rule: await rule(c) };
}
