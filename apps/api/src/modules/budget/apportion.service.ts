/**
 * FP 1.4.1 / 1.4.2 – monthly apportionment of the budget, and its revision.
 *
 *  - Each line's allotment is apportioned over the twelve months: by default one twelfth a month
 *    (the cents left over in December); the ministry can set its own figures, which must add up to
 *    the allotment.
 *  - Revision of apportionments (redistribution): a ministry moves allotment between its spending
 *    units within one classification (fund, economic, programme), so the classification's total is
 *    unchanged; the Budget Directorate approves.
 *  - Supplementary budget: the Budget Directorate records the changes of a supplementary budget
 *    law line by line, with the law's reference; another officer of the Directorate approves.
 *  - Nothing can be taken from a line beyond what is free: allotment less what is reserved
 *    (requests, commitments, payroll) and what agencies hold under sub-sub-warrants. If a line falls
 *    below what was warranted or released to it, those amounts come down with it.
 * Budget transfers between classifications are virements (virements.service).
 */
import { db, tx, type Db } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { lineAvailability } from "./budget.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const cents = (n: number) => Math.round(n * 100);
const thisYear = () => new Date().getFullYear();

/** One twelfth a month, in cents, the remainder in December. */
export function equalMonths(allotment: number): number[] {
  const total = cents(allotment), each = Math.floor(total / 12);
  return Array.from({ length: 12 }, (_, i) => (i < 11 ? each : total - each * 11) / 100);
}

/** The twelve monthly amounts of a line: as set by the ministry, or one twelfth each. */
export async function apportionment(c: Db, lineId: string): Promise<number[]> {
  const b = (await c.query("SELECT allotment::float8 AS allotment FROM budget_lines WHERE id = $1", [lineId])).rows[0];
  if (!b) throw notFound("budget.line_not_found");
  const set = (await c.query("SELECT month, amount::float8 AS amount FROM budget_line_months WHERE budget_line_id = $1 ORDER BY month", [lineId])).rows;
  if (set.length !== 12) return equalMonths(b.allotment);
  return set.map((r: any) => r.amount);
}

export async function listApportionment(u: AuthUser, f: { ministryId?: string; year?: number }) {
  const year = f.year ?? thisYear();
  const m = u.role === "MINISTRY_APPROVER" ? u.orgId : f.ministryId ?? null;
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  if (!["BUDGET_DIRECTOR", "TREASURY_HQ", "ADMIN", "AUDITOR", "MINISTRY_APPROVER", "SPENDING_UNIT"].includes(u.role)) throw forbidden();
  const lines = (await db().query(
    `SELECT b.id, b.ministry_id, b.spending_unit_id, b.fund, b.economic, b.programme, b.name_en, b.name_ar, b.name_fr, b.allotment::float8 AS allotment,
            (SELECT count(*) FROM budget_line_months x WHERE x.budget_line_id = b.id) = 12 AS custom
       FROM budget_lines b WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) AND ($3::text IS NULL OR b.spending_unit_id = $3)
      ORDER BY b.ministry_id, b.programme, b.economic, b.spending_unit_id`, [year, m, unit])).rows;
  const out: any[] = [];
  for (const l of lines) out.push({ ...l, months: await apportionment(db(), l.id), editable: u.role === "MINISTRY_APPROVER" && l.ministry_id === u.orgId || u.role === "BUDGET_DIRECTOR" });
  return out;
}

/** The ministry (or the Budget Directorate) sets a line's monthly figures; they must add up to the allotment. */
export async function setMonths(u: AuthUser, lineId: string, months: number[]) {
  if (!["MINISTRY_APPROVER", "BUDGET_DIRECTOR"].includes(u.role)) throw forbidden();
  if (!Array.isArray(months) || months.length !== 12 || months.some(m => !(Number(m) >= 0) || cents(Number(m)) !== Number(m) * 100)) throw badRequest("apportion.invalid_months");
  return tx(async c => {
    const b = (await c.query("SELECT * FROM budget_lines WHERE id = $1 FOR UPDATE", [lineId])).rows[0];
    if (!b) throw notFound();
    if (u.role === "MINISTRY_APPROVER" && b.ministry_id !== u.orgId) throw forbidden();
    const total = months.reduce((t, m) => t + cents(Number(m)), 0);
    if (total !== cents(Number(b.allotment))) throw badRequest("apportion.total_mismatch", { total: total / 100, allotment: Number(b.allotment) });
    const before = await apportionment(c, lineId);
    await writeMonths(c, lineId, months.map(Number), u.username);
    await audit(c, { actor: u.username, action: "apportion.set", entity: "budget_line", entityId: lineId, data: { before, after: months.map(Number) } });
    return { lineId, months: months.map(Number) };
  });
}
async function writeMonths(c: Db, lineId: string, months: number[], by: string) {
  for (const [i, m] of months.entries())
    await c.query(`INSERT INTO budget_line_months (budget_line_id, month, amount, updated_by) VALUES ($1,$2,$3,$4)
                   ON CONFLICT (budget_line_id, month) DO UPDATE SET amount = $3, updated_by = $4, updated_at = now()`, [lineId, i + 1, money(m), by]);
}

/**
 * After the allotment changes: a line apportioned by the ministry keeps its past months, and the
 * difference is spread over the months still to come (never below zero); default lines stay one twelfth.
 */
export async function rebalanceMonths(c: Db, lineId: string, by: string) {
  const set = (await c.query("SELECT month, amount::float8 AS amount FROM budget_line_months WHERE budget_line_id = $1 ORDER BY month", [lineId])).rows;
  if (set.length !== 12) return;
  const allotment = Number((await c.query("SELECT allotment FROM budget_lines WHERE id = $1", [lineId])).rows[0].allotment);
  const months = set.map((r: any) => cents(r.amount));
  const from = new Date().getMonth(); // the current month onwards
  let diff = cents(allotment) - months.reduce((t, m) => t + m, 0);
  for (let i = 11; i >= from && diff < 0; i--) { const cut = Math.min(months[i], -diff); months[i] -= cut; diff += cut; }
  if (diff > 0) { const n = 12 - from, each = Math.floor(diff / n); for (let i = from; i < 12; i++) months[i] += i === 11 ? diff - each * (n - 1) : each; }
  if (diff < 0) { for (let i = from - 1; i >= 0 && diff < 0; i--) { const cut = Math.min(months[i], -diff); months[i] -= cut; diff += cut; } }
  await writeMonths(c, lineId, months.map(m => m / 100), by);
}

/* ---------------- revisions: redistribution between units, supplementary budget ---------------- */

type RevLine = { lineId: string; delta: number };

async function checkRevision(c: Db, kind: string, ministryId: string | null, lines: RevLine[], year: number) {
  const errors: { row: number; code: string; open?: number }[] = [];
  const sums = new Map<string, number>();
  const seen = new Set<string>();
  for (const [i, l] of lines.entries()) {
    const row = i + 1;
    const b = (await c.query("SELECT * FROM budget_lines WHERE id = $1 FOR UPDATE", [l.lineId])).rows[0];
    if (!b || b.year !== year || (ministryId && b.ministry_id !== ministryId)) { errors.push({ row, code: "apportion.line_not_allowed" }); continue; }
    if (seen.has(l.lineId)) { errors.push({ row, code: "release.duplicate_line" }); continue; }
    seen.add(l.lineId);
    const d = Number(l.delta);
    if (!Number.isFinite(d) || d === 0 || cents(d) !== d * 100) { errors.push({ row, code: "apportion.invalid_delta" }); continue; }
    if (d < 0) {
      const a = await lineAvailability(c, b.id);
      // free on the line: allotment less what is reserved and what agencies hold
      const free = money(Number(b.allotment) - a.reserved - a.held);
      if (-d > free) errors.push({ row, code: "apportion.over_free", open: free });
    }
    const k = `${b.ministry_id}|${b.fund}|${b.economic}|${b.programme}`;
    sums.set(k, (sums.get(k) ?? 0) + cents(d));
  }
  if (kind === "REDISTRIBUTION") for (const [k, s] of sums) if (s !== 0) errors.push({ row: 0, code: "apportion.classification_total_changes", open: s / 100, ...{ classification: k } } as any);
  return errors;
}

export async function prepareRevision(u: AuthUser, x: { kind?: string; legalRef?: string; reason?: string; lines?: RevLine[]; year?: number }) {
  const kind = x.kind;
  if (kind === "REDISTRIBUTION" ? u.role !== "MINISTRY_APPROVER" : kind === "SUPPLEMENTARY" ? u.role !== "BUDGET_DIRECTOR" : true)
    throw kind && ["REDISTRIBUTION", "SUPPLEMENTARY"].includes(kind) ? forbidden() : badRequest("apportion.invalid_kind");
  const reason = (x.reason ?? "").trim(), legal = (x.legalRef ?? "").trim();
  if (reason.length < 10) throw badRequest("release.reason_required");
  if (kind === "SUPPLEMENTARY" && legal.length < 3) throw badRequest("apportion.legal_ref_required");
  if (!Array.isArray(x.lines) || (kind === "REDISTRIBUTION" ? x.lines.length < 2 : !x.lines.length)) throw badRequest("release.lines_required");
  const year = Number(x.year ?? thisYear());
  const ministry = kind === "REDISTRIBUTION" ? u.orgId : null;
  return tx(async c => {
    const errors = await checkRevision(c, kind!, ministry, x.lines!, year);
    if (errors.length) throw badRequest("apportion.invalid_lines", { errors });
    const seq = (await c.query("SELECT nextval('budget_revision_seq') AS n")).rows[0].n;
    const ref = `${kind === "REDISTRIBUTION" ? "AR" : "SB"}-${year}-${String(seq).padStart(4, "0")}`;
    const r = (await c.query(`INSERT INTO budget_revisions (ref, kind, year, ministry_id, legal_ref, reason, prepared_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [ref, kind, year, ministry, legal || null, reason, u.id])).rows[0];
    for (const l of x.lines!) await c.query("INSERT INTO budget_revision_lines (revision_id, budget_line_id, delta) VALUES ($1,$2,$3)", [r.id, l.lineId, money(l.delta)]);
    const net = money(x.lines!.reduce((t, l) => t + Number(l.delta), 0));
    await audit(c, { actor: u.username, action: "apportion.revision_prepared", entity: "budget_revision", entityId: r.id, data: { ref, kind, legalRef: legal || undefined, lines: x.lines!.length, net } });
    await notify(c, { role: "BUDGET_DIRECTOR", key: "apportion.awaiting", params: { ref } });
    return { id: r.id, ref, kind, status: "SUBMITTED", net };
  });
}

export async function decideRevision(u: AuthUser, id: number, x: { decision?: string; note?: string }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  if (!["approve", "reject"].includes(x.decision ?? "")) throw badRequest("release.invalid_decision");
  const note = (x.note ?? "").trim();
  return tx(async c => {
    const r = (await c.query("SELECT * FROM budget_revisions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (r.status !== "SUBMITTED") throw conflict("release.already_decided");
    if (r.prepared_by === u.id) throw forbidden("document.segregation_of_duties");
    if (x.decision === "reject") {
      if (note.length < 10) throw badRequest("release.reason_required");
      await c.query("UPDATE budget_revisions SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1", [id, u.id, note]);
      await audit(c, { actor: u.username, action: "apportion.revision_rejected", entity: "budget_revision", entityId: id, data: { ref: r.ref, note } });
      await notify(c, { userId: r.prepared_by, key: "apportion.rejected", params: { ref: r.ref } });
      return { status: "REJECTED" };
    }
    const lines = (await c.query(`SELECT budget_line_id AS "lineId", delta::float8 AS delta FROM budget_revision_lines WHERE revision_id = $1`, [id])).rows;
    const errors = await checkRevision(c, r.kind, r.ministry_id, lines, r.year);
    if (errors.length) throw conflict("apportion.invalid_lines", { errors });
    for (const l of lines) {
      // the allotment moves; warranted and released amounts never exceed it
      await c.query(`UPDATE budget_lines SET allotment = allotment + $2,
                       warranted = CASE WHEN warranted IS NULL THEN NULL ELSE LEAST(warranted, allotment + $2) END,
                       released = CASE WHEN released IS NULL THEN NULL ELSE LEAST(released, allotment + $2) END WHERE id = $1`, [l.lineId, l.delta]);
      await rebalanceMonths(c, l.lineId, u.username);
    }
    await c.query("UPDATE budget_revisions SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1", [id, u.id, note || null]);
    await audit(c, { actor: u.username, action: "apportion.revision_approved", entity: "budget_revision", entityId: id,
      data: { ref: r.ref, kind: r.kind, lines: lines.map((l: any) => `${l.lineId}:${l.delta.toFixed(2)}`).join("|") } });
    await notify(c, { userId: r.prepared_by, key: "apportion.approved", params: { ref: r.ref } });
    return { status: "APPROVED", lines: lines.length };
  });
}

export async function listRevisions(u: AuthUser) {
  if (!["BUDGET_DIRECTOR", "TREASURY_HQ", "ADMIN", "AUDITOR", "MINISTRY_APPROVER"].includes(u.role)) throw forbidden();
  const own = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  const rows = (await db().query(
    `SELECT r.*, pu.username AS prepared_by_name, du.username AS decided_by_name,
            (SELECT json_agg(json_build_object('line', x.budget_line_id, 'delta', x.delta::float8, 'unit', b.spending_unit_id, 'economic', b.economic, 'programme', b.programme,
                     'name_en', b.name_en, 'name_ar', b.name_ar, 'name_fr', b.name_fr) ORDER BY b.programme, b.economic)
               FROM budget_revision_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.revision_id = r.id) AS lines
       FROM budget_revisions r JOIN users pu ON pu.id = r.prepared_by LEFT JOIN users du ON du.id = r.decided_by
      WHERE ($1::text IS NULL OR r.ministry_id = $1 OR (r.kind = 'SUPPLEMENTARY' AND EXISTS (SELECT 1 FROM budget_revision_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.revision_id = r.id AND b.ministry_id = $1)))
      ORDER BY r.id DESC LIMIT 300`, [own])).rows;
  return rows.map(r => ({ ...r, net: money((r.lines ?? []).reduce((t: number, l: any) => t + l.delta, 0)),
    actions: r.status === "SUBMITTED" && u.role === "BUDGET_DIRECTOR" && r.prepared_by !== u.id ? ["approve", "reject"] : [] }));
}
