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
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isMoney = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const currentYear = () => new Date().getFullYear();

/** Budget line id for an enacted line: year-unit-economic[-fund], e.g. 2027-0203-01-2221. */
export const enactedLineId = (year: number, unitId: string, economic: string, fund: string) =>
  `${year}-${unitId.replace(/^SU-/, "")}-${economic}${fund === "01" ? "" : "-" + fund}`;

/* ---------------- 1. Budget call ---------------- */

export async function createCall(u: AuthUser, input: { year: number; title: string; deadline: string; ceilings: { ministryId: string; amount: number }[] }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  const year = Number(input.year);
  if (!Number.isInteger(year) || year <= currentYear() || year > currentYear() + 3) throw badRequest("budgetprep.invalid_year");
  if (!input.title?.trim()) throw badRequest("budgetprep.title_required");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.deadline ?? "")) throw badRequest("budgetprep.invalid_deadline");
  if (!Array.isArray(input.ceilings) || !input.ceilings.length) throw badRequest("budgetprep.ceilings_required");
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM budget_calls WHERE year = $1", [year])).rows[0]) throw conflict("budgetprep.call_exists", { year });
    const call = (await c.query("INSERT INTO budget_calls (year, title, deadline, created_by) VALUES ($1,$2,$3,$4) RETURNING id",
      [year, input.title.trim(), input.deadline, u.id])).rows[0];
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
    await audit(c, { actor: u.username, action: "budgetprep.call", entity: "budget_call", entityId: call.id, data: { year, deadline: input.deadline, ceilings: input.ceilings } });
    return { id: call.id, year };
  });
}

export async function listCalls(u: AuthUser) {
  if (!["BUDGET_DIRECTOR", "MINISTRY_APPROVER", "ADMIN", "AUDITOR", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const calls = (await db().query("SELECT id, year, title, deadline::text AS deadline, status, enacted_at, enactment_ref FROM budget_calls ORDER BY year DESC")).rows;
  const out: any[] = [];
  for (const call of calls) out.push({ ...call, ministries: await summary(db(), call.id, u) });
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
            (SELECT count(*) FROM budget_submission_lines l WHERE l.submission_id = s.id)::int AS lines
       FROM budget_submissions s JOIN budget_ceilings ce ON ce.call_id = s.call_id AND ce.ministry_id = s.ministry_id
       JOIN orgs o ON o.id = s.ministry_id
      WHERE s.call_id = $1 ${own ? "AND s.ministry_id = $2" : ""} ORDER BY s.ministry_id`, own ? [callId, u.orgId] : [callId])).rows;
}

/* ---------------- 2–3. Ministry submission ---------------- */

async function loadSubmission(c: Db, id: number, lock = false) {
  const s = (await c.query(`SELECT s.*, ce.amount::float8 AS ceiling, bc.year, bc.deadline::text AS deadline, bc.status AS call_status,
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
            (SELECT json_build_object('name_en', o.name_en, 'name_ar', o.name_ar, 'name_fr', o.name_fr) FROM orgs o WHERE o.id = l.spending_unit_id) AS unit,
            (SELECT b.allotment::float8 FROM budget_lines b WHERE b.year = $2 AND b.spending_unit_id = l.spending_unit_id AND b.economic = l.economic AND b.fund = l.fund LIMIT 1) AS current_allotment
       FROM budget_submission_lines l WHERE l.submission_id = $1 ORDER BY l.spending_unit_id, l.economic`, [id, s.year - 1])).rows;
  const proposed = money(lines.reduce((t: number, l: any) => t + l.amount, 0));
  let signatureValid: boolean | null = null;
  if (s.signature) {
    const p = JSON.parse(s.signed_payload);
    signatureValid = (await verifyDecision(db(), s.decided_by, s.signed_payload, s.signature)) && p.approvedTotal === approvedTotal(lines).toFixed(2) && p.version === s.version;
  }
  const { signature, signed_payload, ...rest } = s;
  const editable = u.role === "MINISTRY_APPROVER" && ["DRAFT", "RETURNED"].includes(s.status) && s.call_status === "OPEN";
  const reviewable = u.role === "BUDGET_DIRECTOR" && s.status === "SUBMITTED";
  return { ...rest, lines, proposed, headroom: money(s.ceiling - proposed), signed: !!signature, signatureValid, editable, reviewable };
}

const approvedTotal = (lines: any[]) => money(lines.reduce((t, l) => t + Number(l.approved_amount ?? 0), 0));

type LineInput = { spendingUnitId: string; fund?: string; economic: string; functional: string; programme: string; nameEn: string; nameAr: string; nameFr: string; amount: number; justification: string };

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
    });
    const keys = lines.map(l => `${l.spendingUnitId}|${l.economic}|${l.fund ?? "01"}`);
    keys.forEach((k, i) => { if (keys.indexOf(k) !== i) errors.push({ row: i + 1, field: "economic", code: "budgetprep.duplicate_line" }); });
    if (errors.length) throw badRequest("budgetprep.invalid_lines", { errors });
    await c.query("DELETE FROM budget_submission_lines WHERE submission_id = $1", [id]);
    for (const l of lines) {
      await c.query(`INSERT INTO budget_submission_lines (submission_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, amount, justification)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, l.spendingUnitId, l.fund ?? "01", l.economic, l.functional, l.programme.trim(), l.nameEn.trim(), l.nameAr.trim(), l.nameFr.trim(), money(l.amount), l.justification.trim()]);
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
    const late = new Date().toISOString().slice(0, 10) > s.deadline;
    await c.query("UPDATE budget_submissions SET status = 'SUBMITTED', submitted_by = $2, submitted_at = now(), late = $3, decision_reason = NULL WHERE id = $1", [id, u.id, late]);
    await audit(c, { actor: u.username, action: "budgetprep.submit", entity: "budget_submission", entityId: id, data: { total: t.total, ceiling: s.ceiling, version: s.version, late } });
    await notify(c, { role: "BUDGET_DIRECTOR", key: "budgetprep.submitted", params: { year: String(s.year), ministry: s.ministry_id } });
    return { status: "SUBMITTED", late };
  });
}

/* ---------------- 4. Review ---------------- */

/** approved: line id → approved amount (absent = as proposed). Returning needs a reason. */
export async function decide(u: AuthUser, id: number, input: { decision: "approve" | "return"; reason?: string; approved?: Record<string, number> }) {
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
      await c.query("UPDATE budget_submission_lines SET approved_amount = NULL WHERE submission_id = $1", [id]);
      await audit(c, { actor: u.username, action: "budgetprep.return", entity: "budget_submission", entityId: id, data: { reason } });
      await notify(c, { role: "MINISTRY_APPROVER", orgId: s.ministry_id, key: "budgetprep.returned", params: { year: String(s.year) } });
      return { status: "RETURNED" };
    }
    const lines = (await c.query("SELECT id, amount::float8 AS amount FROM budget_submission_lines WHERE submission_id = $1 ORDER BY id", [id])).rows;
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
    if (changes.length && reason.length < 10) throw badRequest("budgetprep.reason_required");
    const total = approvedTotal(lines);
    if (total > s.ceiling) throw badRequest("budgetprep.over_ceiling", { total, ceiling: s.ceiling, over: money(total - s.ceiling) });
    const sig = await signDecision(c, u.id, { type: "budget_submission", submissionId: id, year: s.year, ministry: s.ministry_id, version: s.version, approvedTotal: total.toFixed(2) });
    await c.query("UPDATE budget_submissions SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "budgetprep.approve", entity: "budget_submission", entityId: id, data: { total, changes, signature: sig.fingerprint } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: s.ministry_id, key: "budgetprep.approved", params: { year: String(s.year) } });
    return { status: "APPROVED", approvedTotal: total, changes: changes.length };
  });
}

/* ---------------- 5. Enactment ---------------- */

export async function enact(u: AuthUser, callId: number, input: { enactmentRef: string }) {
  if (u.role !== "BUDGET_DIRECTOR") throw forbidden();
  const ref = (input.enactmentRef ?? "").trim();
  if (ref.length < 3) throw badRequest("budgetprep.enactment_ref_required");
  return tx(async c => {
    const call = (await c.query("SELECT * FROM budget_calls WHERE id = $1 FOR UPDATE", [callId])).rows[0];
    if (!call) throw notFound();
    if (call.status !== "OPEN") throw conflict("budgetprep.already_enacted");
    const pending = (await c.query("SELECT ministry_id, status FROM budget_submissions WHERE call_id = $1 AND status <> 'APPROVED' ORDER BY ministry_id", [callId])).rows;
    if (pending.length) throw conflict("budgetprep.submissions_pending", { pending: pending.map((p: any) => `${p.ministry_id} (${p.status})`).join(", ") });
    const lines = (await c.query(
      `SELECT l.*, s.ministry_id FROM budget_submission_lines l JOIN budget_submissions s ON s.id = l.submission_id
        WHERE s.call_id = $1 AND l.approved_amount > 0 ORDER BY l.spending_unit_id, l.economic`, [callId])).rows;
    let total = 0;
    for (const l of lines) {
      const id = enactedLineId(call.year, l.spending_unit_id, l.economic, l.fund);
      // enacted lines start under release control with nothing released: warrants release them by quarter
      await c.query(`INSERT INTO budget_lines (id, year, ministry_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, released)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,0)`,
        [id, call.year, l.ministry_id, l.spending_unit_id, l.fund, l.economic, l.functional, l.programme, l.name_en, l.name_ar, l.name_fr, l.approved_amount]);
      total += Number(l.approved_amount);
    }
    total = money(total);
    const sig = await signDecision(c, u.id, { type: "budget_enactment", callId, year: call.year, enactmentRef: ref, lines: lines.length, total: total.toFixed(2) });
    await c.query("UPDATE budget_calls SET status = 'ENACTED', enacted_by = $2, enacted_at = now(), enactment_ref = $3, signature = $4, signed_payload = $5 WHERE id = $1",
      [callId, u.id, ref, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "budgetprep.enact", entity: "budget_call", entityId: callId, data: { year: call.year, enactmentRef: ref, lines: lines.length, total, signature: sig.fingerprint } });
    await notify(c, { role: "MINISTRY_APPROVER", key: "budgetprep.enacted", params: { year: String(call.year) } });
    return { status: "ENACTED", year: call.year, lines: lines.length, total };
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
