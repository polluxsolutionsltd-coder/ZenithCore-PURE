/**
 * GRP module 1 – Budget preparation.
 *
 *   Budget Directorate (MoF)      Ministry budget office
 *   ─────────────────────────     ──────────────────────
 *   1. issue call + ceilings  ──► 2. draft lines (within the ceiling)
 *                                 3. submit
 *   4. review: set approved   ◄──
 *      amounts, approve (signed)
 *      or return with reason  ──► (back to 2)
 *   5. enact: approved lines become the year's budget lines for execution
 *
 * Legal basis is the pack's `budget_preparation` reference; calendars and
 * ceiling policy are the Ministry's, so the call carries them as data.
 *
 * Three-year budget (MTEF): a call with outer-year ceilings covers the budget year and
 * the two following years. The Budget Directorate sets the fiscal framework (revenue and
 * expenditure ceiling for each year) and has it approved; ministries' ceilings must fit
 * within it. Ministries propose every line for all three years; the review approves each
 * year; enactment appropriates the first year and keeps the other two as forward
 * estimates, which become the baseline of the next year's round.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { unknownCodes } from "../budget/codes.service.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { unmappedCodes, loadMaps, functionOf } from "../gfs/gfs.service.js";
import { gfsCode, cofogCode } from "../gfs/gfs-codes.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isMoney = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const currentYear = () => new Date().getFullYear();

/** Budget line id for an enacted line: year-unit-economic[-fund], e.g. 2027-0203-01-2221. */
export const enactedLineId = (year: number, unitId: string, economic: string, fund: string) =>
  `${year}-${unitId.replace(/^SU-/, "")}-${economic}${fund === "01" ? "" : "-" + fund}`;

/* ---------------- 1. Budget call ---------------- */

export async function createCall(u: AuthUser, input: { year: number; title: string; deadline: string; ceilings: { ministryId: string; amount: number }[]; outerCeilings?: { ministryId: string; y2: number; y3: number }[] }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  const year = Number(input.year);
  if (!Number.isInteger(year) || year <= currentYear() || year > currentYear() + 3) throw badRequest("budgetprep.invalid_year");
  if (!input.title?.trim()) throw badRequest("budgetprep.title_required");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.deadline ?? "")) throw badRequest("budgetprep.invalid_deadline");
  if (!Array.isArray(input.ceilings) || !input.ceilings.length) throw badRequest("budgetprep.ceilings_required");
  // a three-year call has a ceiling for each ministry in each of the two outer years
  const outer = input.outerCeilings ?? [];
  const mtef = outer.length > 0;
  if (mtef) for (const ce of input.ceilings) {
    const o = outer.find(x => x.ministryId === ce.ministryId);
    if (!o) throw badRequest("budgetprep.outer_ceiling_required", { ministry: ce.ministryId });
    if (!isMoney(o.y2) || !isMoney(o.y3)) throw badRequest("budgetprep.invalid_amount");
  }
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM budget_calls WHERE year = $1", [year])).rows[0]) throw conflict("budgetprep.call_exists", { year });
    const call = (await c.query("INSERT INTO budget_calls (year, title, deadline, created_by, mtef) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [year, input.title.trim(), input.deadline, u.id, mtef])).rows[0];
    if (mtef) {
      await c.query("INSERT INTO mtef_framework (call_id) VALUES ($1)", [call.id]);
      for (const o of outer) {
        if (!input.ceilings.some(ce => ce.ministryId === o.ministryId)) throw badRequest("budgetprep.unknown_ministry", { ministry: o.ministryId });
        await c.query("INSERT INTO mtef_ceilings (call_id, ministry_id, year, amount) VALUES ($1,$2,$3,$4), ($1,$2,$5,$6)", [call.id, o.ministryId, year + 1, money(o.y2), year + 2, money(o.y3)]);
      }
    }
    const seen = new Set<string>();
    for (const ce of input.ceilings) {
      const m = (await c.query("SELECT id FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [ce.ministryId])).rows[0];
      if (!m) throw badRequest("budgetprep.unknown_ministry", { ministry: ce.ministryId });
      if (seen.has(ce.ministryId)) throw badRequest("budgetprep.duplicate_ceiling", { ministry: ce.ministryId });
      if (!isMoney(ce.amount)) throw badRequest("budgetprep.invalid_amount");
      seen.add(ce.ministryId);
      await c.query("INSERT INTO budget_ceilings (call_id, ministry_id, amount) VALUES ($1,$2,$3)", [call.id, ce.ministryId, money(ce.amount)]);
      await c.query("INSERT INTO budget_submissions (call_id, ministry_id) VALUES ($1,$2)", [call.id, ce.ministryId]);
      await notify(c, { role: "MINISTRY_APPROVER", orgId: ce.ministryId, key: "budgetprep.call_issued", params: { year: String(year), deadline: input.deadline } });
    }
    await audit(c, { actor: u.username, action: "budgetprep.call", entity: "budget_call", entityId: call.id, data: { year, deadline: input.deadline, ceilings: input.ceilings, outerCeilings: mtef ? outer : undefined } });
    return { id: call.id, year, mtef };
  });
}

export async function listCalls(u: AuthUser) {
  if (!["BUDGET_DIRECTOR", "MINISTRY_APPROVER", "ADMIN", "AUDITOR", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const calls = (await db().query("SELECT id, year, title, deadline::text AS deadline, status, enacted_at, enactment_ref, mtef FROM budget_calls ORDER BY year DESC")).rows;
  const out: any[] = [];
  for (const call of calls) out.push({ ...call, ministries: await summary(db(), call.id, u), framework: call.mtef ? await framework(db(), call.id) : null });
  return out;
}

/** Ceiling, proposed and approved totals per ministry (a ministry sees its own row only). */
async function summary(c: Db, callId: number, u: AuthUser) {
  const own = u.role === "MINISTRY_APPROVER";
  return (await c.query(
    `SELECT s.id AS submission_id, s.ministry_id, o.name_en, o.name_ar, o.name_fr, s.status, s.late, s.version, s.submitted_at, s.decided_at, s.decision_reason,
            ce.amount::float8 AS ceiling,
            COALESCE((SELECT SUM(amount) FROM budget_submission_lines l WHERE l.submission_id = s.id), 0)::float8 AS proposed,
            (SELECT SUM(approved_amount) FROM budget_submission_lines l WHERE l.submission_id = s.id)::float8 AS approved,
            (SELECT count(*) FROM budget_submission_lines l WHERE l.submission_id = s.id)::int AS lines,
            (SELECT amount::float8 FROM mtef_ceilings m WHERE m.call_id = s.call_id AND m.ministry_id = s.ministry_id AND m.year = bc.year + 1) AS ceiling_y2,
            (SELECT amount::float8 FROM mtef_ceilings m WHERE m.call_id = s.call_id AND m.ministry_id = s.ministry_id AND m.year = bc.year + 2) AS ceiling_y3,
            (SELECT SUM(amount_y2) FROM budget_submission_lines l WHERE l.submission_id = s.id)::float8 AS proposed_y2,
            (SELECT SUM(amount_y3) FROM budget_submission_lines l WHERE l.submission_id = s.id)::float8 AS proposed_y3,
            (SELECT SUM(approved_y2) FROM budget_submission_lines l WHERE l.submission_id = s.id)::float8 AS approved_y2,
            (SELECT SUM(approved_y3) FROM budget_submission_lines l WHERE l.submission_id = s.id)::float8 AS approved_y3
       FROM budget_submissions s JOIN budget_calls bc ON bc.id = s.call_id JOIN budget_ceilings ce ON ce.call_id = s.call_id AND ce.ministry_id = s.ministry_id
       JOIN orgs o ON o.id = s.ministry_id
      WHERE s.call_id = $1 ${own ? "AND s.ministry_id = $2" : ""} ORDER BY s.ministry_id`, own ? [callId, u.orgId] : [callId])).rows;
}

/* ---------------- 2–3. Ministry submission ---------------- */

async function loadSubmission(c: Db, id: number, lock = false) {
  const s = (await c.query(`SELECT s.*, ce.amount::float8 AS ceiling, bc.year, bc.deadline::text AS deadline, bc.status AS call_status, bc.mtef,
             (SELECT amount::float8 FROM mtef_ceilings m WHERE m.call_id = s.call_id AND m.ministry_id = s.ministry_id AND m.year = bc.year + 1) AS ceiling_y2,
             (SELECT amount::float8 FROM mtef_ceilings m WHERE m.call_id = s.call_id AND m.ministry_id = s.ministry_id AND m.year = bc.year + 2) AS ceiling_y3,
             (SELECT status FROM mtef_framework f WHERE f.call_id = s.call_id) AS framework_status,
             (SELECT json_build_object('name_en', o.name_en, 'name_ar', o.name_ar, 'name_fr', o.name_fr) FROM orgs o WHERE o.id = s.ministry_id) AS ministry
      FROM budget_submissions s JOIN budget_ceilings ce ON ce.call_id = s.call_id AND ce.ministry_id = s.ministry_id
      JOIN budget_calls bc ON bc.id = s.call_id WHERE s.id = $1 ${lock ? "FOR UPDATE OF s" : ""}`, [id])).rows[0];
  if (!s) throw notFound();
  return s;
}

const canSee = (u: AuthUser, s: any) => ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ"].includes(u.role) || (u.role === "MINISTRY_APPROVER" && u.orgId === s.ministry_id);

export async function getSubmission(u: AuthUser, id: number) {
  const s = await loadSubmission(db(), id);
  if (!canSee(u, s)) throw forbidden();
  const lines = (await db().query(
    `SELECT l.id, l.spending_unit_id, l.fund, l.economic, l.functional, l.programme, l.name_en, l.name_ar, l.name_fr, l.justification,
            l.amount::float8 AS amount, l.approved_amount::float8 AS approved_amount,
            l.amount_y2::float8 AS amount_y2, l.amount_y3::float8 AS amount_y3, l.approved_y2::float8 AS approved_y2, l.approved_y3::float8 AS approved_y3,
            (SELECT f.amount::float8 FROM forward_estimates f WHERE f.year = $3 AND f.spending_unit_id = l.spending_unit_id AND f.economic = l.economic AND f.fund = l.fund
              ORDER BY f.source_call_id DESC LIMIT 1) AS baseline,
            (SELECT json_build_object('name_en', o.name_en, 'name_ar', o.name_ar, 'name_fr', o.name_fr) FROM orgs o WHERE o.id = l.spending_unit_id) AS unit,
            (SELECT b.allotment::float8 FROM budget_lines b WHERE b.year = $2 AND b.spending_unit_id = l.spending_unit_id AND b.economic = l.economic AND b.fund = l.fund LIMIT 1) AS current_allotment,
            (SELECT COALESCE(json_agg(json_build_object('itemCode', x.item_code, 'quantity', x.quantity::float8, 'unitPrice', x.unit_price::float8, 'amount', x.amount::float8) ORDER BY x.item_code), '[]'::json)
               FROM budget_costings x WHERE x.submission_id = l.submission_id AND x.spending_unit_id = l.spending_unit_id AND x.economic = l.economic AND x.fund = l.fund) AS costing
       FROM budget_submission_lines l WHERE l.submission_id = $1 ORDER BY l.spending_unit_id, l.economic`, [id, s.year - 1, s.year])).rows;
  const proposed = money(lines.reduce((t: number, l: any) => t + l.amount, 0));
  const sum = (k: string) => money(lines.reduce((t: number, l: any) => t + Number(l[k] ?? 0), 0));
  const baselineLines = Number((await db().query("SELECT count(*) AS n FROM forward_estimates WHERE year = $1 AND ministry_id = $2", [s.year, s.ministry_id])).rows[0].n);
  let signatureValid: boolean | null = null;
  if (s.signature) {
    const p = JSON.parse(s.signed_payload);
    signatureValid = (await verifyDecision(db(), s.decided_by, s.signed_payload, s.signature)) && p.approvedTotal === approvedTotal(lines).toFixed(2) && p.version === s.version;
  }
  const { signature, signed_payload, ...rest } = s;
  const editable = u.role === "MINISTRY_APPROVER" && ["DRAFT", "RETURNED"].includes(s.status) && s.call_status === "OPEN";
  const reviewable = u.role === "BUDGET_DIRECTOR" && s.status === "SUBMITTED";
  const outer = s.mtef ? {
    proposed_y2: sum("amount_y2"), proposed_y3: sum("amount_y3"),
    headroom_y2: money(s.ceiling_y2 - sum("amount_y2")), headroom_y3: money(s.ceiling_y3 - sum("amount_y3")),
  } : {};
  return { ...rest, lines, proposed, headroom: money(s.ceiling - proposed), ...outer, baselineLines, signed: !!signature, signatureValid, editable, reviewable };
}

const approvedTotal = (lines: any[]) => money(lines.reduce((t, l) => t + Number(l.approved_amount ?? 0), 0));

type LineInput = { spendingUnitId: string; fund?: string; economic: string; functional: string; programme: string; nameEn: string; nameAr: string; nameFr: string; amount: number; amountY2?: number; amountY3?: number; justification: string };
const isOuter = (n: any) => Number.isFinite(Number(n)) && Number(n) >= 0 && Math.round(Number(n) * 100) === Number(n) * 100;

/** Replaces the draft's lines (the ministry edits the whole set, then submits). */
export async function saveLines(u: AuthUser, id: number, lines: LineInput[]) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!Array.isArray(lines)) throw badRequest("budgetprep.lines_required");
  return tx(async c => {
    const s = await loadSubmission(c, id, true);
    if (s.ministry_id !== u.orgId) throw forbidden();
    if (s.call_status !== "OPEN" || !["DRAFT", "RETURNED"].includes(s.status)) throw conflict("budgetprep.not_editable");
    const errors: { row: number; field: string; code: string }[] = [];
    const units = new Set((await c.query("SELECT id FROM orgs WHERE parent_id = $1 AND kind = 'SPENDING_UNIT'", [s.ministry_id])).rows.map((r: any) => r.id));
    lines.forEach((l, i) => {
      const row = i + 1;
      if (!units.has(l.spendingUnitId)) errors.push({ row, field: "spendingUnitId", code: "budgetprep.unit_not_in_ministry" });
      if (!/^\d{4}$/.test(l.economic ?? "")) errors.push({ row, field: "economic", code: "budgetprep.invalid_economic" });
      if (!/^\d{4}$/.test(l.functional ?? "")) errors.push({ row, field: "functional", code: "budgetprep.invalid_functional" });
      if (!l.programme?.trim()) errors.push({ row, field: "programme", code: "budgetprep.programme_required" });
      if (!l.nameEn?.trim() || !l.nameAr?.trim() || !l.nameFr?.trim()) errors.push({ row, field: "name", code: "budgetprep.names_required" });
      if (!isMoney(l.amount)) errors.push({ row, field: "amount", code: "budgetprep.invalid_amount" });
      if ((l.justification ?? "").trim().length < 10) errors.push({ row, field: "justification", code: "budgetprep.justification_required" });
      if (s.mtef && !isOuter(l.amountY2)) errors.push({ row, field: "amountY2", code: "budgetprep.invalid_amount" });
      if (s.mtef && !isOuter(l.amountY3)) errors.push({ row, field: "amountY3", code: "budgetprep.invalid_amount" });
    });
    // every line must be classifiable for GFS and COFOG reporting
    const gaps = await unmappedCodes(c, lines.filter(l => /^\d{4}$/.test(l.economic ?? "") && /^\d{4}$/.test(l.functional ?? "")), `${s.year}-01-01`);
    lines.forEach((l, i) => {
      if (gaps.economic.includes(l.economic)) errors.push({ row: i + 1, field: "economic", code: "budgetprep.unmapped_economic" });
      if (gaps.functional.includes(l.functional)) errors.push({ row: i + 1, field: "functional", code: "budgetprep.unmapped_functional" });
    });
    // codes must be active in the classification register (FP 1.1.5)
    (await unknownCodes(c, lines)).forEach((bad, i) => bad.forEach(sg => {
      if (!errors.some(e => e.row === i + 1 && e.field === sg.toLowerCase())) errors.push({ row: i + 1, field: sg.toLowerCase(), code: "budgetprep.code_not_in_register" });
    }));
    // the activity financed, if given, must be an activity of the line's programme (FP 1.2.1)
    for (const [i, l] of lines.entries()) if ((l as any).activityId) {
      const ok = (await c.query(
        `WITH RECURSIVE up AS (SELECT id, parent_id, kind, code, ministry_id FROM plan_elements WHERE id = $1 AND kind = 'ACTIVITY' AND active
                               UNION ALL SELECT p.id, p.parent_id, p.kind, p.code, p.ministry_id FROM plan_elements p JOIN up ON p.id = up.parent_id)
         SELECT 1 FROM up WHERE kind = 'PROGRAMME' AND code = $2`, [(l as any).activityId, l.programme?.trim()])).rows.length;
      if (!ok) errors.push({ row: i + 1, field: "activityId", code: "budgetprep.activity_not_in_programme" });
    }
    // a line costed from the Item Master (FP 4.1.1): its amount is the items' quantities at their indicative prices
    const costed = new Map<number, { code: string; quantity: number; price: number; amount: number }[]>();
    for (const [i, l] of lines.entries()) {
      const items = (l as any).costing;
      if (!Array.isArray(items) || !items.length) continue;
      const rows: { code: string; quantity: number; price: number; amount: number }[] = [];
      for (const it of items) {
        const m = (await c.query("SELECT indicative_price::float8 AS price FROM item_master WHERE code = $1 AND active", [String(it?.itemCode ?? "")])).rows[0];
        const q = Number(it?.quantity);
        if (!m || !(q > 0) || rows.some(r => r.code === it.itemCode)) { errors.push({ row: i + 1, field: "costing", code: "budgetprep.invalid_costing" }); continue; }
        rows.push({ code: it.itemCode, quantity: q, price: m.price, amount: money(q * m.price) });
      }
      const total = money(rows.reduce((t, r) => t + r.amount, 0));
      if (rows.length && money(l.amount) !== total) errors.push({ row: i + 1, field: "amount", code: "budgetprep.costing_total" });
      costed.set(i, rows);
    }
    const keys = lines.map(l => `${l.spendingUnitId}|${l.economic}|${l.fund ?? "01"}`);
    keys.forEach((k, i) => { if (keys.indexOf(k) !== i) errors.push({ row: i + 1, field: "economic", code: "budgetprep.duplicate_line" }); });
    if (errors.length) throw badRequest("budgetprep.invalid_lines", { errors });
    await c.query("DELETE FROM budget_submission_lines WHERE submission_id = $1", [id]);
    await c.query("DELETE FROM budget_costings WHERE submission_id = $1", [id]);
    for (const [i, l] of lines.entries()) {
      await c.query(`INSERT INTO budget_submission_lines (submission_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, amount, justification, amount_y2, amount_y3, activity_id)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [id, l.spendingUnitId, l.fund ?? "01", l.economic, l.functional, l.programme.trim(), l.nameEn.trim(), l.nameAr.trim(), l.nameFr.trim(), money(l.amount), l.justification.trim(),
         s.mtef ? money(l.amountY2!) : null, s.mtef ? money(l.amountY3!) : null, (l as any).activityId ?? null]);
      for (const r of costed.get(i) ?? []) {
        await c.query("INSERT INTO budget_costings (submission_id, spending_unit_id, economic, fund, item_code, quantity, unit_price, amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [id, l.spendingUnitId, l.economic, l.fund ?? "01", r.code, r.quantity, r.price, r.amount]);
      }
    }
    const total = money(lines.reduce((t, l) => t + Number(l.amount), 0));
    await audit(c, { actor: u.username, action: "budgetprep.save", entity: "budget_submission", entityId: id, data: { lines: lines.length, total } });
    return { lines: lines.length, proposed: total, headroom: money(s.ceiling - total) };
  });
}

export async function submit(u: AuthUser, id: number) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  return tx(async c => {
    const s = await loadSubmission(c, id, true);
    if (s.ministry_id !== u.orgId) throw forbidden();
    if (s.call_status !== "OPEN" || !["DRAFT", "RETURNED"].includes(s.status)) throw conflict("budgetprep.not_editable");
    const t = (await c.query("SELECT count(*)::int AS n, COALESCE(SUM(amount),0)::float8 AS total FROM budget_submission_lines WHERE submission_id = $1", [id])).rows[0];
    if (!t.n) throw badRequest("budgetprep.no_lines");
    if (t.total > s.ceiling) throw badRequest("budgetprep.over_ceiling", { total: t.total, ceiling: s.ceiling, over: money(t.total - s.ceiling) });
    if (s.mtef) {
      if (s.framework_status !== "APPROVED") throw conflict("budgetprep.framework_not_approved");
      const o = (await c.query("SELECT COALESCE(SUM(amount_y2),0)::float8 AS y2, COALESCE(SUM(amount_y3),0)::float8 AS y3 FROM budget_submission_lines WHERE submission_id = $1", [id])).rows[0];
      for (const [total, ceiling, year] of [[o.y2, s.ceiling_y2, s.year + 1], [o.y3, s.ceiling_y3, s.year + 2]])
        if (total > ceiling) throw badRequest("budgetprep.over_ceiling_year", { year, total, ceiling, over: money(total - ceiling) });
    }
    const late = new Date().toISOString().slice(0, 10) > s.deadline;
    await c.query("UPDATE budget_submissions SET status = 'SUBMITTED', submitted_by = $2, submitted_at = now(), late = $3, decision_reason = NULL WHERE id = $1", [id, u.id, late]);
    await audit(c, { actor: u.username, action: "budgetprep.submit", entity: "budget_submission", entityId: id, data: { total: t.total, ceiling: s.ceiling, version: s.version, late } });
    await notify(c, { role: "BUDGET_DIRECTOR", key: "budgetprep.submitted", params: { year: String(s.year), ministry: s.ministry_id } });
    return { status: "SUBMITTED", late };
  });
}

/* ---------------- 4. Review ---------------- */

/** approved: line id → approved amount (absent = as proposed). Returning needs a reason. */
export async function decide(u: AuthUser, id: number, input: { decision: "approve" | "return"; reason?: string; approved?: Record<string, number>; approvedY2?: Record<string, number>; approvedY3?: Record<string, number> }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  if (!["approve", "return"].includes(input.decision)) throw badRequest("budgetprep.invalid_decision");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const s = await loadSubmission(c, id, true);
    if (s.status !== "SUBMITTED") throw conflict("budgetprep.not_submitted");
    if (s.submitted_by === u.id) throw forbidden("document.segregation_of_duties");
    if (input.decision === "return") {
      if (reason.length < 10) throw badRequest("budgetprep.reason_required");
      await c.query("UPDATE budget_submissions SET status = 'RETURNED', decided_by = $2, decided_at = now(), decision_reason = $3, version = version + 1, signature = NULL, signed_payload = NULL WHERE id = $1", [id, u.id, reason]);
      await c.query("UPDATE budget_submission_lines SET approved_amount = NULL, approved_y2 = NULL, approved_y3 = NULL WHERE submission_id = $1", [id]);
      await audit(c, { actor: u.username, action: "budgetprep.return", entity: "budget_submission", entityId: id, data: { reason } });
      await notify(c, { role: "MINISTRY_APPROVER", orgId: s.ministry_id, key: "budgetprep.returned", params: { year: String(s.year) } });
      return { status: "RETURNED" };
    }
    const lines = (await c.query("SELECT id, amount::float8 AS amount, amount_y2::float8 AS amount_y2, amount_y3::float8 AS amount_y3 FROM budget_submission_lines WHERE submission_id = $1 ORDER BY id", [id])).rows;
    const approved = input.approved ?? {};
    for (const k of Object.keys(approved)) if (!lines.some((l: any) => String(l.id) === k)) throw badRequest("budgetprep.unknown_line", { line: k });
    const changes: any[] = [];
    for (const l of lines) {
      const v = approved[String(l.id)] === undefined ? l.amount : Number(approved[String(l.id)]);
      if (!Number.isFinite(v) || v < 0 || Math.round(v * 100) !== v * 100) throw badRequest("budgetprep.invalid_amount");
      if (v !== l.amount) changes.push({ line: l.id, proposed: l.amount, approved: v });
      l.approved_amount = v;
      await c.query("UPDATE budget_submission_lines SET approved_amount = $2 WHERE id = $1", [l.id, v]);
    }
    // the outer years, for a three-year call
    const outerTotals = [0, 0];
    if (s.mtef) for (const [k, src, field, i] of [["approved_y2", input.approvedY2 ?? {}, "amount_y2", 0], ["approved_y3", input.approvedY3 ?? {}, "amount_y3", 1]] as const) {
      for (const key of Object.keys(src)) if (!lines.some((l: any) => String(l.id) === key)) throw badRequest("budgetprep.unknown_line", { line: key });
      for (const l of lines) {
        const v = src[String(l.id)] === undefined ? Number(l[field] ?? 0) : Number(src[String(l.id)]);
        if (!isOuter(v)) throw badRequest("budgetprep.invalid_amount");
        if (v !== Number(l[field] ?? 0)) changes.push({ line: l.id, year: s.year + i + 1, proposed: l[field], approved: v });
        outerTotals[i] += v;
        await c.query(`UPDATE budget_submission_lines SET ${k} = $2 WHERE id = $1`, [l.id, v]);
      }
    }
    if (changes.length && reason.length < 10) throw badRequest("budgetprep.reason_required");
    const total = approvedTotal(lines);
    if (total > s.ceiling) throw badRequest("budgetprep.over_ceiling", { total, ceiling: s.ceiling, over: money(total - s.ceiling) });
    if (s.mtef) for (const [t, ceiling, year] of [[outerTotals[0], s.ceiling_y2, s.year + 1], [outerTotals[1], s.ceiling_y3, s.year + 2]])
      if (money(t) > ceiling) throw badRequest("budgetprep.over_ceiling_year", { year, total: money(t), ceiling, over: money(t - ceiling) });
    const sig = await signDecision(c, u.id, { type: "budget_submission", submissionId: id, year: s.year, ministry: s.ministry_id, version: s.version, approvedTotal: total.toFixed(2),
      ...(s.mtef ? { approvedY2: money(outerTotals[0]).toFixed(2), approvedY3: money(outerTotals[1]).toFixed(2) } : {}) });
    await c.query("UPDATE budget_submissions SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "budgetprep.approve", entity: "budget_submission", entityId: id, data: { total, changes, signature: sig.fingerprint } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: s.ministry_id, key: "budgetprep.approved", params: { year: String(s.year) } });
    return { status: "APPROVED", approvedTotal: total, changes: changes.length };
  });
}

/* ---------------- 5. Enactment ---------------- */

/**
 * Enactment: the approved requests become the year's budget lines – or, when a version is named
 * (FP 1.4.3), the lines of that frozen parliamentary or final version, as voted.
 */
export async function enact(u: AuthUser, callId: number, input: { enactmentRef: string; versionId?: number }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  const ref = (input.enactmentRef ?? "").trim();
  if (ref.length < 3) throw badRequest("budgetprep.enactment_ref_required");
  return tx(async c => {
    const call = (await c.query("SELECT * FROM budget_calls WHERE id = $1 FOR UPDATE", [callId])).rows[0];
    if (!call) throw notFound();
    if (call.status !== "OPEN") throw conflict("budgetprep.already_enacted");
    let version: any = null;
    if (input.versionId) {
      version = (await c.query("SELECT * FROM budget_versions WHERE id = $1 AND call_id = $2", [input.versionId, callId])).rows[0];
      if (!version) throw badRequest("version.unknown_source");
      if (version.status !== "FROZEN" || !["PARLIAMENTARY", "FINAL"].includes(version.kind)) throw conflict("version.not_enactable");
    } else {
      const pending = (await c.query("SELECT ministry_id, status FROM budget_submissions WHERE call_id = $1 AND status <> 'APPROVED' ORDER BY ministry_id", [callId])).rows;
      if (pending.length) throw conflict("budgetprep.submissions_pending", { pending: pending.map((p: any) => `${p.ministry_id} (${p.status})`).join(", ") });
    }
    const lines = version
      ? (await c.query(`SELECT l.*, l.amount AS approved_amount, l.amount_y2 AS approved_y2, l.amount_y3 AS approved_y3 FROM budget_version_lines l
                         WHERE l.version_id = $1 AND l.amount > 0 ORDER BY l.spending_unit_id, l.economic`, [version.id])).rows
      : (await c.query(
      `SELECT l.*, s.ministry_id FROM budget_submission_lines l JOIN budget_submissions s ON s.id = l.submission_id
        WHERE s.call_id = $1 AND l.approved_amount > 0 ORDER BY l.spending_unit_id, l.economic`, [callId])).rows;
    let total = 0;
    for (const l of lines) {
      const id = enactedLineId(call.year, l.spending_unit_id, l.economic, l.fund);
      // enacted lines start under release control with nothing released: warrants release them by quarter
      await c.query(`INSERT INTO budget_lines (id, year, ministry_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, released, warranted, activity_id)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,0,0,$13)`,
        [id, call.year, l.ministry_id, l.spending_unit_id, l.fund, l.economic, l.functional, l.programme, l.name_en, l.name_ar, l.name_fr, l.approved_amount, l.activity_id ?? null]);
      total += Number(l.approved_amount);
    }
    // the outer years of a three-year budget are kept as forward estimates, next year's baseline
    let estimates = 0;
    if (call.mtef) {
      const outer = version ? lines : (await c.query(
        `SELECT l.*, s.ministry_id FROM budget_submission_lines l JOIN budget_submissions s ON s.id = l.submission_id WHERE s.call_id = $1`, [callId])).rows;
      for (const l of outer) for (const [yr, amt] of [[call.year + 1, l.approved_y2], [call.year + 2, l.approved_y3]]) {
        if (amt === null || amt === undefined) continue;
        await c.query(`INSERT INTO forward_estimates (source_call_id, year, ministry_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, amount)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [callId, yr, l.ministry_id, l.spending_unit_id, l.fund, l.economic, l.functional, l.programme, l.name_en, l.name_ar, l.name_fr, amt]);
        estimates++;
      }
    }
    total = money(total);
    const sig = await signDecision(c, u.id, { type: "budget_enactment", callId, year: call.year, enactmentRef: ref, lines: lines.length, total: total.toFixed(2) });
    await c.query("UPDATE budget_calls SET status = 'ENACTED', enacted_by = $2, enacted_at = now(), enactment_ref = $3, signature = $4, signed_payload = $5, enacted_version_id = $6 WHERE id = $1",
      [callId, u.id, ref, sig.signature, sig.payload, version?.id ?? null]);
    await audit(c, { actor: u.username, action: "budgetprep.enact", entity: "budget_call", entityId: callId, data: { year: call.year, enactmentRef: ref, lines: lines.length, total, signature: sig.fingerprint } });
    await notify(c, { role: "MINISTRY_APPROVER", key: "budgetprep.enacted", params: { year: String(call.year) } });
    return { status: "ENACTED", year: call.year, lines: lines.length, total, forwardEstimates: estimates };
  });
}

/** Ministries a call can set ceilings for, with this year's allotment as a reference. */
export async function ministries(u: AuthUser) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  return (await db().query(
    `SELECT o.id, o.name_en, o.name_ar, o.name_fr, COALESCE((SELECT SUM(allotment) FROM budget_lines b WHERE b.ministry_id = o.id AND b.year = $1 AND b.currency = 'SYP'), 0)::float8 AS current_total
       FROM orgs o WHERE o.kind = 'MINISTRY' ORDER BY o.id`, [currentYear()])).rows;
}

/** Spending units of the user's ministry, for drafting lines. */
export async function units(u: AuthUser) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  return (await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE parent_id = $1 AND kind = 'SPENDING_UNIT' ORDER BY id", [u.orgId])).rows;
}

/* ---------------- Three-year budget: fiscal framework ---------------- */

async function framework(c: Db, callId: number) {
  const f = (await c.query(
    `SELECT f.status, f.note, f.approved_at, f.approval_ref, f.signature IS NOT NULL AS signed, f.signed_payload, f.signature, f.approved_by,
            (SELECT full_name_en FROM users WHERE id = f.approved_by) AS approved_by_en, (SELECT full_name_ar FROM users WHERE id = f.approved_by) AS approved_by_ar
       FROM mtef_framework f WHERE f.call_id = $1`, [callId])).rows[0];
  if (!f) return null;
  const years = (await c.query(
    `SELECT y.year, y.revenue::float8 AS revenue, y.expenditure::float8 AS expenditure, y.gdp::float8 AS gdp, y.inflation::float8 AS inflation, y.exchange_rate::float8 AS exchange_rate,
            (CASE WHEN y.year = bc.year THEN (SELECT SUM(amount) FROM budget_ceilings WHERE call_id = y.call_id)
                  ELSE (SELECT SUM(amount) FROM mtef_ceilings WHERE call_id = y.call_id AND year = y.year) END)::float8 AS ceilings
       FROM mtef_framework_years y JOIN budget_calls bc ON bc.id = y.call_id WHERE y.call_id = $1 ORDER BY y.year`, [callId])).rows
    .map((y: any) => ({ ...y, balance: money(y.revenue - y.expenditure), balancePctGdp: y.gdp ? Math.round((y.revenue - y.expenditure) / y.gdp * 1000) / 10 : null, unallocated: money(y.expenditure - (y.ceilings ?? 0)) }));
  let signatureValid: boolean | null = null;
  if (f.signature) signatureValid = await verifyDecision(c, f.approved_by, f.signed_payload, f.signature);
  const { signature, signed_payload, approved_by, ...rest } = f;
  return { ...rest, years, signatureValid };
}

type FrameworkYear = { year: number; revenue: number; expenditure: number; gdp?: number | null; inflation?: number | null; exchangeRate?: number | null };

/** The Budget Directorate sets (or revises, until approved) revenue and the expenditure ceiling for the three years. */
export async function setFramework(u: AuthUser, callId: number, input: { years: FrameworkYear[]; note?: string }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  return tx(async c => {
    const call = (await c.query("SELECT * FROM budget_calls WHERE id = $1 FOR UPDATE", [callId])).rows[0];
    if (!call) throw notFound();
    if (!call.mtef) throw badRequest("mtef.not_three_year");
    const f = (await c.query("SELECT status FROM mtef_framework WHERE call_id = $1", [callId])).rows[0];
    if (f.status === "APPROVED") throw conflict("mtef.framework_approved");
    const want = [call.year, call.year + 1, call.year + 2];
    const ys = input.years ?? [];
    if (ys.length !== 3 || !want.every(y => ys.some(x => Number(x.year) === y))) throw badRequest("mtef.three_years_required", { years: want.join(", ") });
    for (const y of ys) {
      if (!(Number(y.revenue) >= 0) || !isMoney(y.expenditure)) throw badRequest("budgetprep.invalid_amount");
      if (y.gdp !== undefined && y.gdp !== null && !(Number(y.gdp) > 0)) throw badRequest("mtef.invalid_gdp");
      if (y.exchangeRate !== undefined && y.exchangeRate !== null && !(Number(y.exchangeRate) > 0)) throw badRequest("mtef.invalid_rate");
    }
    await c.query("DELETE FROM mtef_framework_years WHERE call_id = $1", [callId]);
    for (const y of ys) await c.query("INSERT INTO mtef_framework_years (call_id, year, revenue, expenditure, gdp, inflation, exchange_rate) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [callId, Number(y.year), money(y.revenue), money(y.expenditure), y.gdp ?? null, y.inflation ?? null, y.exchangeRate ?? null]);
    await c.query("UPDATE mtef_framework SET note = $2, updated_by = $3, updated_at = now() WHERE call_id = $1", [callId, input.note?.trim() || null, u.id]);
    await audit(c, { actor: u.username, action: "mtef.framework", entity: "budget_call", entityId: callId, data: { years: ys } });
    return framework(c, callId);
  });
}

/** Approval of the framework (for example by the Council of Ministers), recorded and signed. Ceilings must fit in it. */
export async function approveFramework(u: AuthUser, callId: number, input: { approvalRef: string }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  const ref = (input.approvalRef ?? "").trim();
  if (ref.length < 3) throw badRequest("mtef.approval_ref_required");
  return tx(async c => {
    const call = (await c.query("SELECT * FROM budget_calls WHERE id = $1 FOR UPDATE", [callId])).rows[0];
    if (!call?.mtef) throw notFound();
    const f = await framework(c, callId);
    if (f!.status === "APPROVED") throw conflict("mtef.framework_approved");
    if (f!.years.length !== 3) throw badRequest("mtef.three_years_required", { years: [call.year, call.year + 1, call.year + 2].join(", ") });
    for (const y of f!.years) if ((y.ceilings ?? 0) > y.expenditure) throw badRequest("mtef.ceilings_exceed_framework", { year: y.year, ceilings: y.ceilings, expenditure: y.expenditure });
    const sig = await signDecision(c, u.id, { type: "mtef_framework", callId, years: f!.years.map((y: any) => [y.year, y.revenue.toFixed(2), y.expenditure.toFixed(2)]), approvalRef: ref });
    await c.query("UPDATE mtef_framework SET status = 'APPROVED', approved_by = $2, approved_at = now(), approval_ref = $3, signature = $4, signed_payload = $5 WHERE call_id = $1",
      [callId, u.id, ref, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "mtef.approve", entity: "budget_call", entityId: callId, data: { approvalRef: ref, signature: sig.fingerprint } });
    await notify(c, { role: "MINISTRY_APPROVER", key: "mtef.framework_approved", params: { year: String(call.year) } });
    return framework(c, callId);
  });
}

/* ---------------- Three-year budget: baseline and report ---------------- */

/** Fills an empty draft from the forward estimates the previous three-year budget made for these years. */
export async function prefillFromBaseline(u: AuthUser, id: number) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  return tx(async c => {
    const s = await loadSubmission(c, id, true);
    if (s.ministry_id !== u.orgId) throw forbidden();
    if (s.call_status !== "OPEN" || !["DRAFT", "RETURNED"].includes(s.status)) throw conflict("budgetprep.not_editable");
    if ((await c.query("SELECT 1 FROM budget_submission_lines WHERE submission_id = $1 LIMIT 1", [id])).rows[0]) throw conflict("mtef.draft_not_empty");
    const src = (await c.query("SELECT MAX(source_call_id) AS id FROM forward_estimates WHERE year = $1 AND ministry_id = $2", [s.year, s.ministry_id])).rows[0].id;
    if (!src) throw notFound("mtef.no_baseline");
    const srcYear = (await c.query("SELECT year FROM budget_calls WHERE id = $1", [src])).rows[0].year;
    const est = (await c.query(
      `SELECT a.*, (SELECT b.amount FROM forward_estimates b WHERE b.source_call_id = a.source_call_id AND b.year = a.year + 1 AND b.spending_unit_id = a.spending_unit_id AND b.economic = a.economic AND b.fund = a.fund)::float8 AS next
         FROM forward_estimates a WHERE a.source_call_id = $1 AND a.year = $2 AND a.ministry_id = $3 AND a.amount > 0 ORDER BY a.spending_unit_id, a.economic`, [src, s.year, s.ministry_id])).rows;
    for (const e of est) {
      const y2 = e.next ?? Number(e.amount);
      await c.query(`INSERT INTO budget_submission_lines (submission_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, amount, amount_y2, amount_y3, justification)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [id, e.spending_unit_id, e.fund, e.economic, e.functional, e.programme, e.name_en, e.name_ar, e.name_fr, e.amount, s.mtef ? y2 : null, s.mtef ? y2 : null,
         `Baseline: forward estimate from the ${srcYear} three-year budget`]);
    }
    await audit(c, { actor: u.username, action: "mtef.prefill", entity: "budget_submission", entityId: id, data: { sourceYear: srcYear, lines: est.length } });
    return { lines: est.length, sourceYear: srcYear };
  });
}

/**
 * The three-year picture of a call: by ministry (ceiling, proposed, approved for each year,
 * and the change against what the previous three-year budget had estimated for the budget
 * year), by GFS economic type and by COFOG division (approved where decided, else proposed).
 */
export async function mtefReport(u: AuthUser, callId: number) {
  if (!["BUDGET_DIRECTOR", "MINISTRY_APPROVER", "ADMIN", "AUDITOR", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const c = db();
  const call = (await c.query("SELECT id, year, title, status, mtef FROM budget_calls WHERE id = $1", [callId])).rows[0];
  if (!call) throw notFound();
  const own = u.role === "MINISTRY_APPROVER" ? u.orgId : null;
  const years = [call.year, call.year + 1, call.year + 2];
  const ministries = (await summary(c, callId, u)).map((m: any) => ({ ...m }));
  const prev = (await c.query(
    `SELECT ministry_id, SUM(amount)::float8 AS amount FROM forward_estimates f
      WHERE year = $1 AND source_call_id = (SELECT MAX(source_call_id) FROM forward_estimates g WHERE g.year = $1 AND g.ministry_id = f.ministry_id) GROUP BY ministry_id`, [call.year])).rows;
  for (const m of ministries) {
    const p = prev.find((x: any) => x.ministry_id === m.ministry_id);
    const y1 = m.approved ?? m.proposed;
    m.previous_estimate = p?.amount ?? null;
    m.change_vs_estimate = p ? money(y1 - p.amount) : null;
    m.change_pct = p?.amount ? Math.round((y1 - p.amount) / p.amount * 1000) / 10 : null;
  }
  const lines = (await c.query(
    `SELECT l.economic, l.functional, COALESCE(l.approved_amount, l.amount)::float8 AS y1, COALESCE(l.approved_y2, l.amount_y2, 0)::float8 AS y2, COALESCE(l.approved_y3, l.amount_y3, 0)::float8 AS y3
       FROM budget_submission_lines l JOIN budget_submissions s ON s.id = l.submission_id WHERE s.call_id = $1 ${own ? "AND s.ministry_id = $2" : ""}`, own ? [callId, own] : [callId])).rows;
  const maps = await loadMaps(c, `${call.year}-01-01`);
  const byEcon = new Map<string, number[]>(), byFn = new Map<string, number[]>();
  const bump = (m: Map<string, number[]>, k: string, v: number[]) => { const x = m.get(k) ?? [0, 0, 0]; v.forEach((n, i) => x[i] += n); m.set(k, x); };
  for (const l of lines) {
    const g = maps.EXPENSE.get(l.economic);
    bump(byEcon, g ? g.slice(0, g.startsWith("31") ? 3 : 2) : "?", [l.y1, l.y2, l.y3]);
    const f = functionOf(maps, l.functional);
    bump(byFn, f ? f.slice(0, 2) : "?", [l.y1, l.y2, l.y3]);
  }
  const named = (m: Map<string, number[]>, ref: (k: string) => any) => [...m.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([code, v]) => { const r = ref(code); return { code, en: r?.en ?? null, ar: r?.ar ?? null, fr: r?.fr ?? null, values: v.map(money) }; });
  return {
    call, years, ministries, framework: call.mtef ? await framework(c, callId) : null,
    economic: named(byEcon, gfsCode), functional: named(byFn, cofogCode),
  };
}
