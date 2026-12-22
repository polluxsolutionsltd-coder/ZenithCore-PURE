/**
 * FMIS 2 – Allotment release (warrants) and cash plan.
 *
 *  - The Budget Directorate prepares a warrant for a ministry and a quarter: how much
 *    of each line's allotment is released for spending. Treasury HQ approves it against
 *    the cash position (signed); the released amounts then become spendable.
 *  - Lines with no release control (released = NULL) keep spending against the full
 *    allotment and take no warrants. Lines enter release control when a budget is
 *    enacted through budget preparation (released = 0), or when the country pack marks them.
 *  - Ministries enter a monthly cash plan; the cash plan report sets plan against
 *    releases and actual payments, month by month, in SYP.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { lineAvailability } from "../budget/budget.service.js";
import { classificationPosition, tiersOf } from "../budget/funds.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isMoney = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const thisYear = () => new Date().getFullYear();
const thisQuarter = () => Math.floor(new Date().getMonth() / 3) + 1;
const READERS = ["BUDGET_DIRECTOR", "TREASURY_HQ", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"];

/** What is still pending release on a line: allotment − warranted − amounts in warrants awaiting approval. */
async function releasable(c: Db, lineId: string, excludeWarrant = -1) {
  const r = (await c.query(
    `SELECT b.allotment::float8 AS allotment, COALESCE(b.warranted, 0)::float8 AS released, b.released IS NULL AS uncontrolled,
            COALESCE((SELECT SUM(wl.amount) FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id
                       WHERE wl.budget_line_id = b.id AND w.status = 'SUBMITTED' AND w.kind = 'ISSUE' AND w.id <> $2), 0)::float8 AS pending,
            line_reserved(b.id)::float8 AS reserved
       FROM budget_lines b WHERE b.id = $1`, [lineId, excludeWarrant])).rows[0];
  return { ...r, open: money(r.allotment - r.released - r.pending) };
}

/**
 * What of a Treasury warrant on a line is unspent and can be withdrawn (FP 1.5.4). With two tiers
 * (the warrant goes straight to the spending unit): what the unit has not reserved. With three tiers:
 * what the ministry has not passed on by sub-warrant, for the line's classification.
 */
export async function withdrawable(c: Db, lineId: string, excludeWarrant = -1) {
  const b = (await c.query("SELECT * FROM budget_lines WHERE id = $1", [lineId])).rows[0];
  const pendingOut = Number((await c.query(
    `SELECT COALESCE(SUM(wl.amount), 0) AS n FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id
      WHERE wl.budget_line_id = $1 AND w.status = 'SUBMITTED' AND w.kind = 'WITHDRAWAL' AND w.id <> $2`, [lineId, excludeWarrant])).rows[0].n);
  const warranted = Number(b.warranted ?? 0);
  if ((await tiersOf(c, b.ministry_id)) === 3) {
    const k = await classificationPosition(c, b);
    return money(Math.min(warranted, k.warranted - k.released - k.pendingSub) - pendingOut);
  }
  const a = await lineAvailability(c, lineId);
  return money(Math.min(warranted, a.available) - pendingOut);
}

export async function createWarrant(u: AuthUser, input: { ministryId: string; quarter: number; note?: string; kind?: string; lines: { lineId: string; amount: number }[] }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  const kind = input.kind ?? "ISSUE";
  if (!["ISSUE", "WITHDRAWAL"].includes(kind)) throw badRequest("release.invalid_kind");
  const quarter = Number(input.quarter);
  if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) throw badRequest("release.invalid_quarter");
  if (quarter > Math.min(4, thisQuarter() + 1)) throw badRequest("release.quarter_too_early", { quarter });
  if (!Array.isArray(input.lines) || !input.lines.length) throw badRequest("release.lines_required");
  if (kind === "WITHDRAWAL" && (input.note ?? "").trim().length < 10) throw badRequest("release.reason_required");
  return tx(async c => {
    const errors: { row: number; code: string; open?: number }[] = [];
    const seen = new Set<string>();
    let total = 0;
    for (const [i, l] of input.lines.entries()) {
      const line = (await c.query("SELECT id, ministry_id, year FROM budget_lines WHERE id = $1 FOR UPDATE", [l.lineId])).rows[0];
      if (!line || line.ministry_id !== input.ministryId) { errors.push({ row: i + 1, code: "release.line_not_in_ministry" }); continue; }
      if (line.year !== thisYear()) { errors.push({ row: i + 1, code: "release.line_not_this_year" }); continue; }
      if (seen.has(l.lineId)) { errors.push({ row: i + 1, code: "release.duplicate_line" }); continue; }
      seen.add(l.lineId);
      if (!isMoney(l.amount)) { errors.push({ row: i + 1, code: "release.invalid_amount" }); continue; }
      const r = await releasable(c, l.lineId);
      if (r.uncontrolled) { errors.push({ row: i + 1, code: "release.line_not_controlled" }); continue; }
      if (kind === "ISSUE" && Number(l.amount) > r.open) errors.push({ row: i + 1, code: "release.over_allotment", open: r.open });
      if (kind === "WITHDRAWAL") { const w = await withdrawable(c, l.lineId); if (Number(l.amount) > w) errors.push({ row: i + 1, code: "release.over_unspent", open: w }); }
      total += Number(l.amount);
    }
    if (errors.length) throw badRequest("release.invalid_lines", { errors });
    const seq = (await c.query("SELECT nextval('warrant_ref_seq') AS n")).rows[0].n;
    const ref = `${kind === "WITHDRAWAL" ? "WW" : "WR"}-${thisYear()}-Q${quarter}-${String(seq).padStart(4, "0")}`;
    const w = (await c.query("INSERT INTO warrants (ref, year, quarter, ministry_id, note, created_by, kind) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [ref, thisYear(), quarter, input.ministryId, input.note?.trim() || null, u.id, kind])).rows[0];
    for (const l of input.lines) await c.query("INSERT INTO warrant_lines (warrant_id, budget_line_id, amount) VALUES ($1,$2,$3)", [w.id, l.lineId, money(l.amount)]);
    await audit(c, { actor: u.username, action: kind === "WITHDRAWAL" ? "release.withdrawal_submit" : "release.warrant_submit", entity: "warrant", entityId: w.id, data: { ref, ministry: input.ministryId, quarter, total: money(total), lines: input.lines.length } });
    await notify(c, { role: "TREASURY_HQ", key: "release.awaiting", params: { ref } });
    return { id: w.id, ref, kind, status: "SUBMITTED", total: money(total) };
  });
}

export async function decideWarrant(u: AuthUser, id: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  if (!["approve", "reject"].includes(input.decision)) throw badRequest("release.invalid_decision");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const w = (await c.query("SELECT * FROM warrants WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!w) throw notFound();
    if (w.status !== "SUBMITTED") throw conflict("release.already_decided");
    if (w.created_by === u.id) throw forbidden("document.segregation_of_duties");
    if (input.decision === "reject") {
      if (reason.length < 10) throw badRequest("release.reason_required");
      await c.query("UPDATE warrants SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.id, reason]);
      await audit(c, { actor: u.username, action: "release.warrant_reject", entity: "warrant", entityId: id, data: { ref: w.ref, reason } });
      await notify(c, { userId: w.created_by, key: "release.rejected", params: { ref: w.ref } });
      return { status: "REJECTED" };
    }
    const lines = (await c.query("SELECT budget_line_id, amount::float8 AS amount FROM warrant_lines WHERE warrant_id = $1 ORDER BY id", [id])).rows;
    // with two tiers the warrant reaches the spending unit at once; with three, the ministry passes it on by sub-warrant
    const direct = (await tiersOf(c, w.ministry_id)) === 2;
    const sign = w.kind === "WITHDRAWAL" ? -1 : 1;
    for (const l of lines) {
      await c.query("SELECT 1 FROM budget_lines WHERE id = $1 FOR UPDATE", [l.budget_line_id]);
      if (w.kind === "WITHDRAWAL") {
        const open = await withdrawable(c, l.budget_line_id, id);
        if (l.amount > open) throw conflict("release.over_unspent", { line: l.budget_line_id, open });
      } else {
        const r = await releasable(c, l.budget_line_id, id);
        if (l.amount > r.open) throw conflict("release.over_allotment", { line: l.budget_line_id, open: r.open });
      }
      await c.query(`UPDATE budget_lines SET warranted = COALESCE(warranted, 0) + $2 ${direct ? ", released = released + $2" : ""} WHERE id = $1`, [l.budget_line_id, sign * l.amount]);
    }
    const total = money(lines.reduce((s: number, l: any) => s + l.amount, 0));
    const sig = await signDecision(c, u.id, { type: w.kind === "WITHDRAWAL" ? "warrant_withdrawal" : "warrant", warrantId: id, ref: w.ref, quarter: w.quarter, total: total.toFixed(2),
      lines: lines.map((l: any) => `${l.budget_line_id}:${l.amount.toFixed(2)}`).join("|") });
    await c.query("UPDATE warrants SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "release.warrant_approve", entity: "warrant", entityId: id, data: { ref: w.ref, total, signature: sig.fingerprint } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: w.ministry_id, key: "release.approved", params: { ref: w.ref, quarter: `Q${w.quarter}` } });
    return { status: "APPROVED", total };
  });
}

export async function listWarrants(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const own = u.role === "MINISTRY_APPROVER";
  const rows = (await db().query(
    `SELECT w.id, w.ref, w.year, w.quarter, w.ministry_id, w.note, w.status, w.kind, w.created_at, w.decided_at, w.decision_reason, w.decided_by, w.created_by,
            w.signature, w.signed_payload, o.name_en, o.name_ar, o.name_fr, cu.username AS created_by_name, du.username AS decided_by_name,
            (SELECT json_agg(json_build_object('line', wl.budget_line_id, 'amount', wl.amount::float8, 'name_en', b.name_en, 'name_ar', b.name_ar, 'name_fr', b.name_fr) ORDER BY wl.id)
               FROM warrant_lines wl JOIN budget_lines b ON b.id = wl.budget_line_id WHERE wl.warrant_id = w.id) AS lines
       FROM warrants w JOIN orgs o ON o.id = w.ministry_id JOIN users cu ON cu.id = w.created_by LEFT JOIN users du ON du.id = w.decided_by
      ${own ? "WHERE w.ministry_id = $1" : ""} ORDER BY w.id DESC`, own ? [u.orgId] : [])).rows;
  const out: any[] = [];
  for (const r of rows) {
    const total = money(r.lines.reduce((s: number, l: any) => s + l.amount, 0));
    let signatureValid: boolean | null = null;
    if (r.signature) {
      const p = JSON.parse(r.signed_payload);
      signatureValid = (await verifyDecision(db(), r.decided_by, r.signed_payload, r.signature))
        && p.total === total.toFixed(2) && p.lines === r.lines.map((l: any) => `${l.line}:${l.amount.toFixed(2)}`).join("|");
    }
    const { signature, signed_payload, decided_by, created_by, ...rest } = r;
    out.push({ ...rest, total, signed: !!signature, signatureValid,
      actions: r.status === "SUBMITTED" && u.role === "TREASURY_HQ" && created_by !== u.id ? ["approve", "reject"] : [] });
  }
  return out;
}

/** The ministries whose release position the user may look at (the national roles pick one). */
export async function releaseMinistries(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const own = u.role === "MINISTRY_APPROVER";
  return (await db().query(`SELECT id, name_en, name_ar, name_fr FROM orgs WHERE kind = 'MINISTRY' ${own ? "AND id = $1" : ""} ORDER BY id`, own ? [u.orgId] : [])).rows;
}

/** Release position of every current-year line of a ministry (or all, for MoF and Treasury). */
export async function releasePosition(u: AuthUser, ministryId?: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = u.role === "MINISTRY_APPROVER" ? u.orgId : ministryId;
  // grouped once per source (the same arithmetic as line_reserved), not looked up line by line
  const rows = (await db().query(
    `WITH bl AS (SELECT * FROM budget_lines b WHERE b.year = $1 ${m ? "AND b.ministry_id = $2" : ""}),
          d AS (SELECT d.budget_line_id AS id, SUM(d.amount) AS amt FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id
                 WHERE d.budget_line_id IN (SELECT id FROM bl) AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
                   AND (k.id IS NULL OR k.status NOT IN ('PENDING_VISA','ACTIVE')) GROUP BY d.budget_line_id),
          k AS (SELECT k.budget_line_id AS id, SUM(k.amount) AS amt FROM commitments k
                 WHERE k.budget_line_id IN (SELECT id FROM bl) AND k.status IN ('PENDING_VISA','ACTIVE') GROUP BY k.budget_line_id),
          w AS (SELECT wl.budget_line_id AS id, SUM(wl.amount) AS amt FROM warrant_lines wl JOIN warrants w ON w.id = wl.warrant_id
                 WHERE wl.budget_line_id IN (SELECT id FROM bl) AND w.status = 'SUBMITTED' AND w.kind = 'ISSUE' GROUP BY wl.budget_line_id)
     SELECT b.id, b.ministry_id, b.name_en, b.name_ar, b.name_fr, b.currency, b.allotment::float8 AS allotment, b.released::float8 AS released, b.warranted::float8 AS warranted,
            (COALESCE(d.amt, 0) + COALESCE(k.amt, 0))::float8 AS reserved, COALESCE(w.amt, 0)::float8 AS pending
       FROM bl b LEFT JOIN d ON d.id = b.id LEFT JOIN k ON k.id = b.id LEFT JOIN w ON w.id = b.id ORDER BY b.ministry_id, b.id`,
    m ? [thisYear(), m] : [thisYear()])).rows;
  return rows.map((r: any) => {
    const controlled = r.released !== null;
    return { ...r, controlled, available: money((controlled ? Math.min(r.released, r.allotment) : r.allotment) - r.reserved), releasable: controlled ? money(r.allotment - (r.warranted ?? r.released) - r.pending) : null };
  });
}

/* ---------------- Cash plan ---------------- */

export async function saveCashPlan(u: AuthUser, input: { year?: number; months: number[] }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  const year = Number(input.year ?? thisYear());
  if (year !== thisYear() && year !== thisYear() + 1) throw badRequest("release.invalid_year");
  if (!Array.isArray(input.months) || input.months.length !== 12 || input.months.some(m => !(Number(m) >= 0) || Math.round(Number(m) * 100) !== Number(m) * 100)) throw badRequest("release.invalid_plan");
  return tx(async c => {
    for (const [i, amount] of input.months.entries()) {
      await c.query(`INSERT INTO cash_plans (ministry_id, year, month, amount, updated_by) VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (ministry_id, year, month) DO UPDATE SET amount = EXCLUDED.amount, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [u.orgId, year, i + 1, money(amount), u.id]);
    }
    const total = money(input.months.reduce((s, m) => s + Number(m), 0));
    await audit(c, { actor: u.username, action: "release.cash_plan", entity: "cash_plan", entityId: `${u.orgId}-${year}`, data: { year, total } });
    return { year, total };
  });
}

/** Month by month for a year: planned outflow, releases approved, and payments settled (SYP equivalent). */
export async function cashPlanReport(u: AuthUser, year = thisYear()) {
  if (!READERS.includes(u.role)) throw forbidden();
  const own = u.role === "MINISTRY_APPROVER";
  const ministries = (await db().query(`SELECT id, name_en, name_ar, name_fr FROM orgs WHERE kind = 'MINISTRY' ${own ? "AND id = $1" : ""} ORDER BY id`, own ? [u.orgId] : [])).rows;
  const out: any[] = [];
  for (const m of ministries) {
    const plan = (await db().query("SELECT month, amount::float8 AS amount FROM cash_plans WHERE ministry_id = $1 AND year = $2", [m.id, year])).rows;
    const paid = (await db().query(
      `SELECT EXTRACT(MONTH FROM po.settled_at)::int AS month, SUM(po.amount * COALESCE(po.fx_rate, 1))::float8 AS amount
         FROM payment_orders po JOIN documents d ON d.id = po.document_id
        WHERE d.ministry_id = $1 AND po.status = 'SETTLED' AND EXTRACT(YEAR FROM po.settled_at) = $2 GROUP BY 1`, [m.id, year])).rows;
    const released = (await db().query(
      `SELECT EXTRACT(MONTH FROM w.decided_at)::int AS month, SUM(CASE WHEN w.kind = 'WITHDRAWAL' THEN -wl.amount ELSE wl.amount END)::float8 AS amount FROM warrants w JOIN warrant_lines wl ON wl.warrant_id = w.id
        WHERE w.ministry_id = $1 AND w.status = 'APPROVED' AND w.year = $2 GROUP BY 1`, [m.id, year])).rows;
    const at = (rows: any[], month: number) => rows.find(r => r.month === month)?.amount ?? 0;
    const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, planned: at(plan, i + 1), released: at(released, i + 1), paid: at(paid, i + 1) }));
    const sum = (k: "planned" | "released" | "paid") => money(months.reduce((s, x) => s + x[k], 0));
    out.push({ ...m, hasPlan: plan.length > 0, months, totals: { planned: sum("planned"), released: sum("released"), paid: sum("paid") } });
  }
  return { year, ministries: out };
}
