/**
 * FP 1.5 – funds allocation in three tiers, and the funds control register.
 *
 *  1. Treasury warrants (releases.service): the Treasury warrants funds to a ministry, line by
 *     line, within the appropriation (budget_lines.warranted).
 *  2. Sub-warrants: the ministry passes funds on to its spending units, within what the Treasury
 *     has warranted for each classification (fund, economic, programme) – so it can share a
 *     classification's warrant among its units. What a unit may spend is budget_lines.released.
 *  3. Sub-sub-warrants: a spending unit allocates part of what it was released to a subordinate
 *     agency. Commitments and payment requests drawn in the agency's name use that allocation; the
 *     unit's own spending cannot touch it.
 *
 * Every tier can be withdrawn in full or in part, within what is unspent at that tier. An OFFSET moves
 * funds between classifications of the same recipient in one approval: its lines are signed and net to
 * zero; a negative line is checked like a withdrawal and a positive one like an issue. The reports analyse
 * allocations by these types: authorized (issues), recovered (withdrawals) and offset. Each
 * sub-warrant is prepared by one person and approved by another of the issuing body, signed.
 * Whether a ministry works in two tiers (Treasury warrant straight to the unit, as before) or
 * three is a dated rule, FUNDS_RELEASE_TIERS, so it can be switched ministry by ministry.
 */
import { db, tx, type Db } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";
import { lineAvailability } from "./budget.service.js";
import { apportionment } from "./apportion.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isMoney = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const thisYear = () => new Date().getFullYear();

export async function tiersOf(c: Db, ministryId: string): Promise<2 | 3> {
  const r = await getRule("FUNDS_RELEASE_TIERS", [ministryId], undefined, c);
  return r?.tiers === 3 ? 3 : 2;
}

/** A classification within a ministry: what is warranted, sub-warranted and pending, over all its units' lines. */
export async function classificationPosition(c: Db, line: { ministry_id: string; year: number; fund: string; economic: string; programme: string }, excludeSub = -1) {
  const r = (await c.query(
    `WITH k AS (SELECT id, warranted, released FROM budget_lines WHERE ministry_id = $1 AND year = $2 AND fund = $3 AND economic = $4 AND programme = $5)
     SELECT COALESCE(SUM(warranted), 0)::float8 AS warranted, COALESCE(SUM(released), 0)::float8 AS released,
            COALESCE((SELECT SUM(x.amount) FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id
                       WHERE x.budget_line_id IN (SELECT id FROM k) AND s.tier = 2 AND s.kind = 'ISSUE' AND s.status = 'SUBMITTED' AND s.id <> $6), 0)::float8 AS pending_sub
       FROM k`, [line.ministry_id, line.year, line.fund, line.economic, line.programme, excludeSub])).rows[0];
  return { warranted: money(r.warranted), released: money(r.released), pendingSub: money(r.pending_sub), open: money(r.warranted - r.released - r.pending_sub) };
}
const keyOf = (l: any) => `${l.fund}|${l.economic}|${l.programme}`;

/** Amounts in sub-warrants of a tier awaiting approval on a line (issues or withdrawals). */
async function pendingOn(c: Db, lineId: string, tier: number, kind: string, recipient: string | null, exclude = -1) {
  return Number((await c.query(
    `SELECT COALESCE(SUM(x.amount), 0)::float8 AS n FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id
      WHERE x.budget_line_id = $1 AND s.tier = $2 AND s.kind = $3 AND s.status = 'SUBMITTED' AND s.id <> $5 AND ($4::text IS NULL OR s.recipient_id = $4)`,
    [lineId, tier, kind, recipient, exclude])).rows[0].n);
}

type Line = { lineId: string; amount: number };

/** Checks one sub-warrant's lines against what is open at its tier; returns the errors, row by row. */
async function check(c: Db, sw: { tier: number; kind: string; issuer: string; recipient: string }, lines: Line[], exclude = -1) {
  const errors: { row: number; code: string; open?: number }[] = [];
  const perKey = new Map<string, { line: any; amount: number; rows: number[] }>();
  const seen = new Set<string>();
  for (const [i, l] of lines.entries()) {
    const row = i + 1;
    const b = (await c.query("SELECT * FROM budget_lines WHERE id = $1 FOR UPDATE", [l.lineId])).rows[0];
    const owner = sw.tier === 2 ? sw.recipient : sw.issuer;
    if (!b || b.spending_unit_id !== owner) { errors.push({ row, code: "funds.line_not_of_unit" }); continue; }
    if (b.year !== thisYear()) { errors.push({ row, code: "release.line_not_this_year" }); continue; }
    if (b.released === null) { errors.push({ row, code: "release.line_not_controlled" }); continue; }
    if (seen.has(l.lineId)) { errors.push({ row, code: "release.duplicate_line" }); continue; }
    seen.add(l.lineId);
    const signed = Number(l.amount);
    if (!isMoney(sw.kind === "OFFSET" ? Math.abs(signed) : signed)) { errors.push({ row, code: "release.invalid_amount" }); continue; }
    const amount = Math.abs(signed);
    const kind = sw.kind === "OFFSET" ? (signed < 0 ? "WITHDRAWAL" : "ISSUE") : sw.kind;
    if (sw.tier === 2 && sw.kind === "OFFSET") {   // net per classification: a move within one classification needs no warrant room
      const k = perKey.get(keyOf(b)) ?? { line: b, amount: 0, rows: [] };
      k.amount += signed; k.rows.push(row); perKey.set(keyOf(b), k);
    }
    if (sw.tier === 2 && kind === "ISSUE") {
      if (Number(b.released) + amount + await pendingOn(c, b.id, 2, "ISSUE", null, exclude) > Number(b.allotment)) { errors.push({ row, code: "release.over_allotment", open: money(Number(b.allotment) - Number(b.released)) }); continue; }
      if (sw.kind !== "OFFSET") {
        const k = perKey.get(keyOf(b)) ?? { line: b, amount: 0, rows: [] };
        k.amount += amount; k.rows.push(row); perKey.set(keyOf(b), k);
      }
    } else if (sw.tier === 2) { // withdrawal from a unit: what it has not reserved nor passed on
      const a = await lineAvailability(c, b.id);
      const open = money(Math.min(Number(b.released), a.available) - await pendingOn(c, b.id, 2, "WITHDRAWAL", null, exclude));
      if (amount > open) errors.push({ row, code: "release.over_unspent", open });
    } else if (kind === "ISSUE") { // to an agency: from what the unit itself has free
      const a = await lineAvailability(c, b.id);
      const open = money(a.available - await pendingOn(c, b.id, 3, "ISSUE", null, exclude));
      if (amount > open) errors.push({ row, code: "funds.over_available", open });
    } else { // withdrawal from an agency: what it has not used
      const a = await lineAvailability(c, b.id, undefined, sw.recipient);
      const open = money((a.agencyUnspent ?? 0) - await pendingOn(c, b.id, 3, "WITHDRAWAL", sw.recipient, exclude));
      if (amount > open) errors.push({ row, code: "release.over_unspent", open: Math.max(0, open) });
    }
  }
  // tier 2 issues: within what the Treasury warranted for each classification, net of other pending sub-warrants
  for (const k of perKey.values()) {
    if (k.amount <= 0) continue;
    const p = await classificationPosition(c, k.line, exclude);
    if (k.amount > p.open) for (const row of k.rows) errors.push({ row, code: "funds.over_warrant", open: p.open });
  }
  if (sw.kind === "OFFSET") {
    const net = money(lines.reduce((t, l) => t + Number(l.amount || 0), 0));
    if (net !== 0) errors.push({ row: 0, code: "funds.offset_not_balanced", open: net });
    if (!lines.some(l => Number(l.amount) < 0) || !lines.some(l => Number(l.amount) > 0)) errors.push({ row: 0, code: "funds.offset_two_sides" });
  }
  return errors;
}

async function parties(c: Db, u: AuthUser, tier: number, recipientId: string) {
  const r = (await c.query("SELECT id, kind, parent_id FROM orgs WHERE id = $1", [recipientId])).rows[0];
  if (!r) throw badRequest("funds.unknown_recipient");
  if (tier === 2) {
    if (u.role !== "MINISTRY_APPROVER") throw forbidden();
    if (r.kind !== "SPENDING_UNIT" || r.parent_id !== u.orgId) throw badRequest("funds.recipient_not_under_issuer");
    if ((await tiersOf(c, u.orgId)) !== 3) throw conflict("funds.two_tiers");
  } else {
    if (u.role !== "SPENDING_UNIT") throw forbidden();
    if (r.parent_id !== u.orgId) throw badRequest("funds.recipient_not_under_issuer");
  }
  return { issuer: u.orgId, recipient: recipientId };
}

async function insertSubWarrant(c: Db, u: AuthUser, x: { tier: number; kind: string; month: number; issuer: string; recipient: string; note?: string | null; batch?: string | null }, lines: Line[]) {
  const seq = (await c.query("SELECT nextval('sub_warrant_seq') AS n")).rows[0].n;
  const ref = `${x.tier === 2 ? "SW" : "SSW"}${x.kind === "WITHDRAWAL" ? "W" : x.kind === "OFFSET" ? "O" : ""}-${thisYear()}-${String(x.month).padStart(2, "0")}-${String(seq).padStart(5, "0")}`;
  const s = (await c.query(
    `INSERT INTO sub_warrants (ref, tier, kind, year, month, issuer_id, recipient_id, note, batch_ref, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [ref, x.tier, x.kind, thisYear(), x.month, x.issuer, x.recipient, x.note ?? null, x.batch ?? null, u.id])).rows[0];
  for (const l of lines) await c.query("INSERT INTO sub_warrant_lines (sub_warrant_id, budget_line_id, amount) VALUES ($1,$2,$3)", [s.id, l.lineId, money(l.amount)]);
  const total = money(lines.reduce((t, l) => t + Number(l.amount), 0));
  await audit(c, { actor: u.username, action: `funds.${x.tier === 2 ? "sub" : "subsub"}_${x.kind === "WITHDRAWAL" ? "withdrawal" : x.kind === "OFFSET" ? "offset" : "warrant"}_submit`, entity: "sub_warrant", entityId: s.id,
    data: { ref, tier: x.tier, kind: x.kind, issuer: x.issuer, recipient: x.recipient, month: x.month, total, lines: lines.length, batch: x.batch } });
  return { id: s.id, ref, total };
}

/** One sub-warrant (tier 2) or sub-sub-warrant (tier 3), an issue or a withdrawal, for approval. */
export async function createSubWarrant(u: AuthUser, x: { tier?: number; kind?: string; month?: number; recipientId?: string; note?: string; lines?: Line[] }) {
  const tier = Number(x.tier), kind = x.kind ?? "ISSUE", month = Number(x.month ?? new Date().getMonth() + 1);
  if (![2, 3].includes(tier)) throw badRequest("funds.invalid_tier");
  if (!["ISSUE", "WITHDRAWAL", "OFFSET"].includes(kind)) throw badRequest("release.invalid_kind");
  if (!Number.isInteger(month) || month < 1 || month > 12) throw badRequest("funds.invalid_month");
  if (!Array.isArray(x.lines) || !x.lines.length) throw badRequest("release.lines_required");
  if (kind !== "ISSUE" && (x.note ?? "").trim().length < 10) throw badRequest("release.reason_required");
  return tx(async c => {
    const p = await parties(c, u, tier, String(x.recipientId));
    const errors = await check(c, { tier, kind, ...p }, x.lines!);
    if (errors.length) throw badRequest("release.invalid_lines", { errors });
    const out = await insertSubWarrant(c, u, { tier, kind, month, ...p, note: x.note?.trim() || null }, x.lines!);
    await notify(c, tier === 2 ? { role: "MINISTRY_APPROVER", orgId: p.issuer, key: "funds.awaiting", params: { ref: out.ref } } : { role: "SPENDING_UNIT", orgId: p.issuer, key: "funds.awaiting", params: { ref: out.ref } });
    return { ...out, status: "SUBMITTED" };
  });
}

/** Approved by another person of the issuing body; re-checked, then it takes effect and is signed. */
export async function decideSubWarrant(u: AuthUser, id: number, x: { decision?: string; reason?: string }) {
  if (!["approve", "reject"].includes(x.decision ?? "")) throw badRequest("release.invalid_decision");
  const reason = (x.reason ?? "").trim();
  return tx(async c => {
    const s = (await c.query("SELECT * FROM sub_warrants WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!s) throw notFound();
    if ((s.tier === 2 && u.role !== "MINISTRY_APPROVER") || (s.tier === 3 && u.role !== "SPENDING_UNIT") || u.orgId !== s.issuer_id) throw forbidden();
    if (s.status !== "SUBMITTED") throw conflict("release.already_decided");
    if (s.created_by === u.id) throw forbidden("document.segregation_of_duties");
    if (x.decision === "reject") {
      if (reason.length < 10) throw badRequest("release.reason_required");
      await c.query("UPDATE sub_warrants SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.id, reason]);
      await audit(c, { actor: u.username, action: "funds.sub_warrant_reject", entity: "sub_warrant", entityId: id, data: { ref: s.ref, reason } });
      await notify(c, { userId: s.created_by, key: "funds.rejected", params: { ref: s.ref } });
      return { status: "REJECTED" };
    }
    const lines = (await c.query("SELECT budget_line_id AS \"lineId\", amount::float8 AS amount FROM sub_warrant_lines WHERE sub_warrant_id = $1 ORDER BY budget_line_id", [id])).rows;
    const errors = await check(c, { tier: s.tier, kind: s.kind, issuer: s.issuer_id, recipient: s.recipient_id }, lines, id);
    if (errors.length) throw conflict("release.invalid_lines", { errors });
    if (s.tier === 2) for (const l of lines)
      await c.query("UPDATE budget_lines SET released = released + $2 WHERE id = $1", [l.lineId, s.kind === "WITHDRAWAL" ? -l.amount : l.amount]);   // offsets are signed
    const total = money(lines.reduce((t: number, l: any) => t + l.amount, 0));
    const sig = await signDecision(c, u.id, { type: "sub_warrant", subWarrantId: id, ref: s.ref, tier: s.tier, kind: s.kind, recipient: s.recipient_id, total: total.toFixed(2),
      lines: lines.map((l: any) => `${l.lineId}:${l.amount.toFixed(2)}`).join("|") });
    await c.query("UPDATE sub_warrants SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "funds.sub_warrant_approve", entity: "sub_warrant", entityId: id, data: { ref: s.ref, total, signature: sig.fingerprint } });
    await notify(c, { role: "SPENDING_UNIT", orgId: s.tier === 2 ? s.recipient_id : s.issuer_id, key: "funds.approved", params: { ref: s.ref } });
    return { status: "APPROVED", total };
  });
}

export async function listSubWarrants(u: AuthUser, f: { tier?: number; status?: string } = {}) {
  const scope = ["TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"].includes(u.role) ? null
    : u.role === "MINISTRY_APPROVER" ? u.orgId : u.role === "SPENDING_UNIT" ? u.orgId : undefined;
  if (scope === undefined) throw forbidden();
  const rows = (await db().query(
    `SELECT s.*, i.name_en AS issuer_en, i.name_ar AS issuer_ar, i.name_fr AS issuer_fr, r.name_en AS recipient_en, r.name_ar AS recipient_ar, r.name_fr AS recipient_fr,
            cu.username AS created_by_name, du.username AS decided_by_name,
            (SELECT json_agg(json_build_object('line', x.budget_line_id, 'amount', x.amount::float8, 'economic', b.economic, 'programme', b.programme, 'fund', b.fund,
                     'name_en', b.name_en, 'name_ar', b.name_ar, 'name_fr', b.name_fr) ORDER BY b.programme, b.economic)
               FROM sub_warrant_lines x JOIN budget_lines b ON b.id = x.budget_line_id WHERE x.sub_warrant_id = s.id) AS lines
       FROM sub_warrants s JOIN orgs i ON i.id = s.issuer_id JOIN orgs r ON r.id = s.recipient_id JOIN users cu ON cu.id = s.created_by LEFT JOIN users du ON du.id = s.decided_by
      WHERE ($1::text IS NULL OR s.issuer_id = $1 OR s.recipient_id = $1 OR i.parent_id = $1) AND ($2::int IS NULL OR s.tier = $2) AND ($3::text IS NULL OR s.status = $3)
      ORDER BY s.id DESC LIMIT 500`, [scope, f.tier ?? null, f.status ?? null])).rows;
  return rows.map(({ signature, signed_payload, ...r }) => ({ ...r, signed: !!signature, total: money((r.lines ?? []).reduce((t: number, l: any) => t + (r.kind === "OFFSET" ? Math.max(l.amount, 0) : l.amount), 0)),
    actions: r.status === "SUBMITTED" && u.orgId === r.issuer_id && r.created_by !== u.id && ((r.tier === 2 && u.role === "MINISTRY_APPROVER") || (r.tier === 3 && u.role === "SPENDING_UNIT")) ? ["approve", "reject"] : [] }));
}

/* ---------------- FP 1.5.5: expenditure forecasts and the preparation of sub-warrants ---------------- */

/** A spending unit's forecast of its spending by line and month (the funds it will need). */
export async function setForecast(u: AuthUser, lineId: string, months: number[]) {
  if (u.role !== "SPENDING_UNIT") throw forbidden();
  if (!Array.isArray(months) || months.length !== 12 || months.some(m => !(Number(m) >= 0) || Math.round(Number(m) * 100) !== Number(m) * 100)) throw badRequest("funds.invalid_forecast");
  return tx(async c => {
    const b = (await c.query("SELECT * FROM budget_lines WHERE id = $1", [lineId])).rows[0];
    if (!b || b.spending_unit_id !== u.orgId) throw forbidden();
    for (const [i, m] of months.entries())
      await c.query(`INSERT INTO expenditure_forecasts (budget_line_id, month, amount, updated_by) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (budget_line_id, month) DO UPDATE SET amount = $3, updated_by = $4, updated_at = now()`, [lineId, i + 1, money(m), u.username]);
    const total = money(months.reduce((t, m) => t + Number(m), 0));
    await audit(c, { actor: u.username, action: "funds.forecast", entity: "budget_line", entityId: lineId, data: { total } });
    return { lineId, total, overAllotment: total > Number(b.allotment) };
  });
}

export interface Adjustment { by: "percent" | "amount"; value: number; fund?: string; programme?: string; economic?: string; spendingUnitId?: string }
const matches = (r: any, a: Adjustment) => (!a.fund || r.fund === a.fund) && (!a.programme || r.programme === a.programme)
  && (!a.economic || String(r.economic).startsWith(a.economic)) && (!a.spendingUnitId || r.spending_unit_id === a.spendingUnitId);

/**
 * Applies the session's adjustments in order: a percentage of the requirement, or an amount, on the
 * lines selected by fund, programme, economic code (or its first digits) and unit. Never below 0.
 */
export function applyAdjustments<T extends { requirement: number }>(rows: T[], adjustments: Adjustment[]): (T & { adjusted: number })[] {
  const out = rows.map(r => ({ ...r, adjusted: r.requirement }));
  for (const a of adjustments) {
    if (!["percent", "amount"].includes(a.by) || !Number.isFinite(Number(a.value))) throw badRequest("funds.invalid_adjustment");
    for (const r of out) if (matches(r, a)) r.adjusted = money(Math.max(0, a.by === "percent" ? r.adjusted * (1 + Number(a.value) / 100) : r.adjusted + Number(a.value)));
  }
  return out;
}

/**
 * The funds requirement of the ministry's units for a month: each line's forecast (or, without
 * one, its monthly apportionment), after the adjustments, set against what is open under the
 * Treasury warrant for its classification.
 */
export async function prepare(u: AuthUser, x: { month?: number; adjustments?: Adjustment[]; spendingUnits?: string[] }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  const month = Number(x.month);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw badRequest("funds.invalid_month");
  const c = db();
  if ((await tiersOf(c, u.orgId)) !== 3) throw conflict("funds.two_tiers");
  const lines = (await c.query(
    `SELECT b.*, b.allotment::float8 AS allotment, b.released::float8 AS released, o.name_en AS unit_en, o.name_ar AS unit_ar, o.name_fr AS unit_fr,
            f.amount::float8 AS forecast
       FROM budget_lines b JOIN orgs o ON o.id = b.spending_unit_id LEFT JOIN expenditure_forecasts f ON f.budget_line_id = b.id AND f.month = $3
      WHERE b.ministry_id = $1 AND b.year = $2 AND b.released IS NOT NULL ORDER BY b.programme, b.spending_unit_id, b.economic`, [u.orgId, thisYear(), month])).rows;
  const rows: any[] = [];
  for (const b of lines) {
    if (x.spendingUnits?.length && !x.spendingUnits.includes(b.spending_unit_id)) continue;
    const apportioned = (await apportionment(c, b.id))[month - 1];
    const requirement = money(b.forecast ?? apportioned);
    rows.push({ line: b.id, spending_unit_id: b.spending_unit_id, unit_en: b.unit_en, unit_ar: b.unit_ar, unit_fr: b.unit_fr, fund: b.fund, programme: b.programme, economic: b.economic,
      name_en: b.name_en, name_ar: b.name_ar, name_fr: b.name_fr, allotment: b.allotment, released: b.released, source: b.forecast !== null ? "FORECAST" : "APPORTIONMENT",
      requirement, room: money(b.allotment - b.released) });
  }
  const adjusted = applyAdjustments(rows, x.adjustments ?? []).map(r => ({ ...r, adjusted: Math.min(r.adjusted, r.room) }));
  // set against the open warrant of each classification
  const keys = new Map<string, any>();
  for (const r of adjusted) {
    const k = `${r.fund}|${r.economic}|${r.programme}`;
    if (!keys.has(k)) keys.set(k, { fund: r.fund, economic: r.economic, programme: r.programme, ...(await classificationPosition(c, { ministry_id: u.orgId, year: thisYear(), fund: r.fund, economic: r.economic, programme: r.programme })), needed: 0 });
    keys.get(k).needed = money(keys.get(k).needed + r.adjusted);
  }
  const classifications = [...keys.values()].map(k => ({ ...k, within: k.needed <= k.open }));
  return { month, rows: adjusted, classifications, total: money(adjusted.reduce((t, r) => t + r.adjusted, 0)), withinWarrant: classifications.every(k => k.within) };
}

/** Issues the prepared sub-warrants: one per spending unit, all its lines, in programme and economic order. */
export async function issueBatch(u: AuthUser, x: { month?: number; adjustments?: Adjustment[]; spendingUnits?: string[]; note?: string }) {
  const p = await prepare(u, x);
  if (!p.withinWarrant) throw conflict("funds.over_warrant", { classifications: p.classifications.filter(k => !k.within) });
  const byUnit = new Map<string, Line[]>();
  for (const r of p.rows) if (r.adjusted > 0) byUnit.set(r.spending_unit_id, [...(byUnit.get(r.spending_unit_id) ?? []), { lineId: r.line, amount: r.adjusted }]);
  if (!byUnit.size) throw badRequest("funds.nothing_required");
  return tx(async c => {
    const batch = `SWB-${thisYear()}-${String(p.month).padStart(2, "0")}-${Date.now().toString(36).toUpperCase()}`;
    const out: any[] = [];
    for (const [unit, lines] of byUnit) {
      const errors = await check(c, { tier: 2, kind: "ISSUE", issuer: u.orgId, recipient: unit }, lines);
      if (errors.length) throw conflict("release.invalid_lines", { unit, errors });
      out.push({ unit, ...(await insertSubWarrant(c, u, { tier: 2, kind: "ISSUE", month: p.month, issuer: u.orgId, recipient: unit, note: x.note?.trim() || null, batch }, lines)) });
    }
    await audit(c, { actor: u.username, action: "funds.batch_prepared", entity: "sub_warrant_batch", entityId: batch, data: { month: p.month, adjustments: x.adjustments ?? [], subWarrants: out.map(o => o.ref), total: p.total } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: u.orgId, key: "funds.awaiting", params: { ref: batch } });
    return { batch, subWarrants: out };
  });
}

/* ---------------- FP 1.5.2: the funds control register ---------------- */

/**
 * For each line and classification: appropriation, Treasury warrants (net of withdrawals),
 * sub-warrants to the unit, sub-sub-warrants to agencies, commitments, payment requests and
 * payments, and what is available at each tier.
 */
export async function register(u: AuthUser, f: { ministryId?: string; year?: number } = {}) {
  const year = f.year ?? thisYear();
  const m = u.role === "MINISTRY_APPROVER" ? u.orgId : f.ministryId ?? null;
  const unit = u.role === "SPENDING_UNIT" ? u.orgId : null;
  if (!["TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "MINISTRY_APPROVER", "SPENDING_UNIT", "FIN_CONTROLLER"].includes(u.role)) throw forbidden();
  const rows = (await db().query(
    `SELECT b.id AS line, b.ministry_id, b.spending_unit_id, b.fund, b.economic, b.programme, b.name_en, b.name_ar, b.name_fr, b.currency,
            b.allotment::float8 AS allotment, b.warranted::float8 AS warranted, b.released::float8 AS released,
            COALESCE((SELECT SUM(CASE WHEN s.kind = 'WITHDRAWAL' THEN -x.amount ELSE x.amount END) FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id
                       WHERE x.budget_line_id = b.id AND s.tier = 3 AND s.status = 'APPROVED'), 0)::float8 AS to_agencies,
            COALESCE((SELECT SUM(k.amount - commitment_consumed(k.id)) FROM commitments k WHERE k.budget_line_id = b.id AND k.status IN ('PENDING_VISA','ACTIVE')), 0)::float8 AS committed,
            COALESCE(t.in_approval, 0)::float8 + COALESCE(t.authorised, 0)::float8 AS requested, COALESCE(t.paid, 0)::float8 AS paid,
            line_reserved(b.id)::float8 AS reserved, line_allocated_unspent(b.id)::float8 AS held
       FROM budget_lines b LEFT JOIN budget_line_totals t ON t.budget_line_id = b.id
      WHERE b.year = $1 AND ($2::text IS NULL OR b.ministry_id = $2) AND ($3::text IS NULL OR b.spending_unit_id = $3)
      ORDER BY b.ministry_id, b.programme, b.economic, b.spending_unit_id`, [year, m, unit])).rows;
  const tiers = new Map<string, number>();
  for (const r of rows) if (!tiers.has(r.ministry_id)) tiers.set(r.ministry_id, await tiersOf(db(), r.ministry_id));
  const lines = rows.map(r => {
    const controlled = r.released !== null;
    const ceiling = controlled ? Math.min(r.released, r.allotment) : r.allotment;
    return { ...r, tiers: tiers.get(r.ministry_id), controlled,
      unwarranted: controlled ? money(r.allotment - (r.warranted ?? 0)) : null,
      available: money(ceiling - r.reserved - r.held), agencyUnspent: money(r.held) };
  });
  const classes = new Map<string, any>();
  for (const l of lines) {
    const k = `${l.ministry_id}|${l.fund}|${l.economic}|${l.programme}`;
    const c = classes.get(k) ?? { ministry_id: l.ministry_id, fund: l.fund, economic: l.economic, programme: l.programme, allotment: 0, warranted: 0, released: 0, to_agencies: 0, committed: 0, requested: 0, paid: 0, available: 0, units: 0 };
    for (const f of ["allotment", "warranted", "released", "to_agencies", "committed", "requested", "paid", "available"]) c[f] = money(c[f] + Number(l[f] ?? 0));
    c.units++; c.controlled = c.controlled || l.controlled;
    classes.set(k, c);
  }
  // lines not under release control spend against the appropriation: no warrant figures to show
  return { year, lines, classifications: [...classes.values()].map(c => c.controlled ? { ...c, warrantNotSubWarranted: money(c.warranted - c.released) }
    : { ...c, warranted: null, released: null, warrantNotSubWarranted: null }) };
}

/** Who the user may issue to: a ministry's spending units (tier 2), or a unit's agencies (tier 3). */
export async function recipients(u: AuthUser) {
  if (!["MINISTRY_APPROVER", "SPENDING_UNIT"].includes(u.role)) throw forbidden();
  const tier = u.role === "MINISTRY_APPROVER" ? 2 : 3;
  if (tier === 2 && (await tiersOf(db(), u.orgId)) !== 3) return { tier, tiers: 2, orgs: [] };
  const orgs = (await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE parent_id = $1 AND kind = 'SPENDING_UNIT' ORDER BY id", [u.orgId])).rows;
  return { tier, tiers: tier === 2 ? 3 : null, orgs };
}
