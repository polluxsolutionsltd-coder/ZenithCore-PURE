/**
 * FP 1.4.1 / 1.4.3 – budget versions (scenarios). Any number of versions per budget call: draft,
 * executive (the Government's proposal), negotiated, parliamentary (as amended and voted by the
 * People's Assembly), final, or any other named scenario. A version is a full set of lines taken
 * from the ministries' requests (as approved by the Budget Directorate) or copied from another
 * version; while open its amounts can be changed, each change with a reason kept in its history;
 * frozen, it can no longer change. Two versions can be compared line by line. The budget is
 * enacted from a frozen parliamentary or final version.
 */
import { db, tx } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

export const VERSION_KINDS = ["DRAFT", "EXECUTIVE", "NEGOTIATED", "PARLIAMENTARY", "FINAL", "OTHER"] as const;
const READERS = ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const okAmount = (n: any) => Number.isFinite(Number(n)) && Number(n) >= 0 && Math.round(Number(n) * 100) === Number(n) * 100;

export async function createVersion(u: AuthUser, callId: number, x: { kind?: string; label?: string; fromVersionId?: number | null; legalRef?: string; note?: string }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  if (!VERSION_KINDS.includes(x.kind as any)) throw badRequest("version.invalid_kind");
  const label = (x.label ?? "").trim();
  if (label.length < 3) throw badRequest("version.label_required");
  return tx(async c => {
    const call = (await c.query("SELECT * FROM budget_calls WHERE id = $1 FOR UPDATE", [callId])).rows[0];
    if (!call) throw notFound();
    const number = Number((await c.query("SELECT COALESCE(MAX(number), 0) + 1 AS n FROM budget_versions WHERE call_id = $1", [callId])).rows[0].n);
    let from: any = null;
    if (x.fromVersionId) {
      from = (await c.query("SELECT * FROM budget_versions WHERE id = $1 AND call_id = $2", [x.fromVersionId, callId])).rows[0];
      if (!from) throw badRequest("version.unknown_source");
    }
    const v = (await c.query(`INSERT INTO budget_versions (call_id, number, kind, label, parent_id, legal_ref, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [callId, number, x.kind, label, from?.id ?? null, x.legalRef?.trim() || null, x.note?.trim() || null, u.username])).rows[0];
    const n = from
      ? (await c.query(`INSERT INTO budget_version_lines (version_id, ministry_id, spending_unit_id, fund, economic, functional, programme, activity_id, name_en, name_ar, name_fr, amount, amount_y2, amount_y3)
                        SELECT $1, ministry_id, spending_unit_id, fund, economic, functional, programme, activity_id, name_en, name_ar, name_fr, amount, amount_y2, amount_y3
                          FROM budget_version_lines WHERE version_id = $2`, [v.id, from.id])).rowCount
      : (await c.query(`INSERT INTO budget_version_lines (version_id, ministry_id, spending_unit_id, fund, economic, functional, programme, activity_id, name_en, name_ar, name_fr, amount, amount_y2, amount_y3)
                        SELECT $1, s.ministry_id, l.spending_unit_id, l.fund, l.economic, l.functional, l.programme, l.activity_id, l.name_en, l.name_ar, l.name_fr,
                               COALESCE(l.approved_amount, l.amount), COALESCE(l.approved_y2, l.amount_y2), COALESCE(l.approved_y3, l.amount_y3)
                          FROM budget_submission_lines l JOIN budget_submissions s ON s.id = l.submission_id WHERE s.call_id = $2`, [v.id, callId])).rowCount;
    if (!n) throw conflict("version.no_lines");
    await audit(c, { actor: u.username, action: "version.created", entity: "budget_version", entityId: v.id, data: { callId, number, kind: x.kind, label, from: from?.number ?? "requests", lines: n } });
    return { id: v.id, number, kind: x.kind, lines: n };
  });
}

export async function listVersions(u: AuthUser, callId: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const own = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  return (await db().query(
    `SELECT v.*, p.number AS parent_number, (SELECT count(*)::int FROM budget_version_lines l WHERE l.version_id = v.id AND ($2::text IS NULL OR l.ministry_id = $2)) AS lines,
            (SELECT COALESCE(SUM(amount),0)::float8 FROM budget_version_lines l WHERE l.version_id = v.id AND ($2::text IS NULL OR l.ministry_id = $2)) AS total,
            (SELECT count(*)::int FROM budget_version_changes h WHERE h.version_id = v.id) AS changes,
            (c.enacted_version_id = v.id) AS enacted
       FROM budget_versions v JOIN budget_calls c ON c.id = v.call_id LEFT JOIN budget_versions p ON p.id = v.parent_id WHERE v.call_id = $1 ORDER BY v.number`, [callId, own])).rows;
}

export async function getVersion(u: AuthUser, id: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const v = (await db().query("SELECT v.*, c.year, c.status AS call_status, (c.enacted_version_id = v.id) AS enacted FROM budget_versions v JOIN budget_calls c ON c.id = v.call_id WHERE v.id = $1", [id])).rows[0];
  if (!v) throw notFound();
  const own = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  const lines = (await db().query(
    `SELECT l.*, l.amount::float8 AS amount, l.amount_y2::float8 AS amount_y2, l.amount_y3::float8 AS amount_y3
       FROM budget_version_lines l WHERE l.version_id = $1 AND ($2::text IS NULL OR l.ministry_id = $2) ORDER BY l.ministry_id, l.programme, l.spending_unit_id, l.economic`, [id, own])).rows;
  const history = (await db().query(
    `SELECT h.*, h.old_value::float8 AS old_value, h.new_value::float8 AS new_value, l.spending_unit_id, l.economic, l.ministry_id
       FROM budget_version_changes h JOIN budget_version_lines l ON l.id = h.line_id WHERE h.version_id = $1 AND ($2::text IS NULL OR l.ministry_id = $2) ORDER BY h.id`, [id, own])).rows;
  const byMinistry: Record<string, number> = {};
  for (const l of lines) byMinistry[l.ministry_id] = money((byMinistry[l.ministry_id] ?? 0) + l.amount);
  return { ...v, lines, history, byMinistry, total: money(lines.reduce((s: number, l: any) => s + l.amount, 0)), editable: u.role === "BUDGET_DIRECTOR" && v.status === "OPEN" };
}

/** Changes amounts of an open version; each change needs a reason (e.g. the Assembly's amendment number). */
export async function changeLines(u: AuthUser, id: number, changes: { lineId: number; field?: string; value: number; reason: string }[]) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  if (!Array.isArray(changes) || !changes.length) throw badRequest("version.changes_required");
  return tx(async c => {
    const v = (await c.query("SELECT * FROM budget_versions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!v) throw notFound();
    if (v.status !== "OPEN") throw conflict("version.frozen");
    const errors: { row: number; code: string }[] = [];
    for (const [i, ch] of changes.entries()) {
      const field = ch.field ?? "amount";
      if (!["amount", "amount_y2", "amount_y3"].includes(field)) { errors.push({ row: i + 1, code: "version.invalid_field" }); continue; }
      if (!okAmount(ch.value)) { errors.push({ row: i + 1, code: "version.invalid_amount" }); continue; }
      if ((ch.reason ?? "").trim().length < 10) { errors.push({ row: i + 1, code: "version.reason_required" }); continue; }
      const l = (await c.query(`SELECT id, ${field}::float8 AS v FROM budget_version_lines WHERE id = $1 AND version_id = $2 FOR UPDATE`, [ch.lineId, id])).rows[0];
      if (!l) { errors.push({ row: i + 1, code: "version.unknown_line" }); continue; }
      if (l.v === money(ch.value)) continue;
      await c.query(`UPDATE budget_version_lines SET ${field} = $2 WHERE id = $1`, [ch.lineId, money(ch.value)]);
      await c.query("INSERT INTO budget_version_changes (version_id, line_id, field, old_value, new_value, reason, changed_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [id, ch.lineId, field, l.v, money(ch.value), ch.reason.trim(), u.username]);
    }
    if (errors.length) throw badRequest("version.invalid_changes", { errors });
    await audit(c, { actor: u.username, action: "version.changed", entity: "budget_version", entityId: id, data: { changes: changes.length } });
    return { id, changes: changes.length };
  });
}

/** Freezes a version for good; a parliamentary or final version needs the law or decision reference. */
export async function freezeVersion(u: AuthUser, id: number, x: { legalRef?: string }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  return tx(async c => {
    const v = (await c.query("SELECT * FROM budget_versions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!v) throw notFound();
    if (v.status !== "OPEN") throw conflict("version.frozen");
    const legal = (x.legalRef ?? v.legal_ref ?? "").trim();
    if (["PARLIAMENTARY", "FINAL"].includes(v.kind) && legal.length < 3) throw badRequest("version.legal_ref_required");
    await c.query("UPDATE budget_versions SET status = 'FROZEN', legal_ref = $2, frozen_by = $3, frozen_at = now() WHERE id = $1", [id, legal || null, u.username]);
    const total = Number((await c.query("SELECT COALESCE(SUM(amount),0)::float8 AS t FROM budget_version_lines WHERE version_id = $1", [id])).rows[0].t);
    await audit(c, { actor: u.username, action: "version.frozen", entity: "budget_version", entityId: id, data: { legalRef: legal, total } });
    return { id, status: "FROZEN", total };
  });
}

/** Line-by-line comparison of two versions of the same call (added, removed, changed). */
export async function compareVersions(u: AuthUser, a: number, b: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const va = await getVersion(u, a), vb = await getVersion(u, b);
  if (va.call_id !== vb.call_id) throw badRequest("version.different_calls");
  const key = (l: any) => `${l.spending_unit_id}|${l.economic}|${l.fund}`;
  const ma = new Map(va.lines.map((l: any) => [key(l), l])), mb = new Map(vb.lines.map((l: any) => [key(l), l]));
  const rows: any[] = [];
  for (const k of new Set([...ma.keys(), ...mb.keys()])) {
    const x: any = ma.get(k), y: any = mb.get(k);
    const from = x?.amount ?? 0, to = y?.amount ?? 0;
    if (from === to && x && y) continue;
    const l = y ?? x;
    rows.push({ ministry_id: l.ministry_id, spending_unit_id: l.spending_unit_id, economic: l.economic, fund: l.fund, programme: l.programme, name_en: l.name_en, name_ar: l.name_ar, name_fr: l.name_fr,
      from, to, difference: money(to - from), status: !x ? "ADDED" : !y ? "REMOVED" : "CHANGED" });
  }
  return { a: { id: va.id, number: va.number, label: va.label, total: va.total }, b: { id: vb.id, number: vb.number, label: vb.label, total: vb.total },
    difference: money(vb.total - va.total), rows };
}
