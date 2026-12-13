/**
 * GRP 4 – Fixed assets (first version).
 *
 *  - Asset classes come from the FIXED_ASSETS rule: which economic codes are capital
 *    spending of the class, its useful life, and the capitalisation threshold.
 *  - Capitalisation: a settled payment on a capital line is offered to the ministry's
 *    stores officer, who registers the asset(s) it bought (cost up to what was paid,
 *    each at or above the threshold). Assets from the legacy register are entered with
 *    their accumulated depreciation.
 *  - Depreciation: straight line, monthly. The accountant runs it for an ended month that
 *    is still open in the ledger; assets behind catch up. The run is signed.
 *  - Disposal: the stores officer requests it; the ministry approves (signed).
 *  - Ledger: cost and depreciation go to memorandum accounts FA:<class> (cost),
 *    ACD:<class> (accumulated depreciation) and NET:FIXED-ASSETS, which balance among
 *    themselves: the cash-basis statements are unaffected and the register is in the ledger.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";

export type AssetClass = { code: string; economic: string[]; lifeYears: number; name: { en: string; ar: string; fr: string } };
export type AssetRule = { threshold: number; classes: AssetClass[] };
export const MEMO_ACCOUNTS_SQL = "(account LIKE 'FA:%' OR account LIKE 'ACD:%' OR account = 'NET:FIXED-ASSETS')";

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isMoney = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const isPeriod = (p: any) => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const monthIndex = (p: string) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7)) - 1;
const addMonths = (p: string, n: number) => { const i = monthIndex(p) + n; return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`; };
const lastDay = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const asDate = (d: any) => d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
const READERS = ["STORES_OFFICER", "MINISTRY_APPROVER", "ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN"];
const ministryScope = (u: AuthUser) => ["STORES_OFFICER", "MINISTRY_APPROVER"].includes(u.role) ? u.orgId : null;

export async function assetRule(c: Db = db()): Promise<AssetRule> {
  return (await getRule("FIXED_ASSETS", [], undefined, c)) ?? { threshold: 0, classes: [] };
}
const classFor = (rule: AssetRule, economic: string) => rule.classes.find(k => k.economic.includes(economic));

/** Creates the memorandum accounts of a class, named from the rule. */
async function ensureAccounts(c: Db, k: AssetClass) {
  const rows: [string, string, string, string][] = [
    [`FA:${k.code}`, `Fixed assets – ${k.name.en}`, `الأصول الثابتة – ${k.name.ar}`, `Immobilisations – ${k.name.fr}`],
    [`ACD:${k.code}`, `Accumulated depreciation – ${k.name.en}`, `مجمع الإهلاك – ${k.name.ar}`, `Amortissements cumulés – ${k.name.fr}`],
  ];
  for (const [code, en, ar, fr] of rows) await c.query("INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr, manual) VALUES ($1,'ASSET',$2,$3,$4,FALSE) ON CONFLICT (code) DO NOTHING", [code, en, ar, fr]);
  await c.query(`INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr, manual) VALUES ('NET:FIXED-ASSETS','NET_ASSETS','Net assets invested in fixed assets (memorandum)','صافي الأصول المستثمرة في الأصول الثابتة (حساب نظامي)','Actif net investi en immobilisations (pour mémoire)',FALSE) ON CONFLICT (code) DO NOTHING`);
}

async function post(c: Db, journal: string, ref: string, valueDate: string, memo: string, lines: [string, number, number][]) {
  for (const [account, debit, credit] of lines) {
    if (debit === 0 && credit === 0) continue;
    await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'asset',$5,$6,$7)",
      [journal, account, money(debit), money(credit), ref, memo, valueDate]);
  }
}

async function periodClosed(c: Db, period: string) {
  return (await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [period])).rows.length > 0;
}

async function nextTag(c: Db) {
  const n = (await c.query("SELECT nextval('asset_tag_seq') AS n")).rows[0].n;
  return `FA-${today().slice(0, 4)}-${String(n).padStart(6, "0")}`;
}

/** Inserts an asset and posts its cost (and any accumulated depreciation brought in). */
export async function insertAsset(c: Db, by: { id: number; username: string }, a: {
  class: AssetClass; description: string; ministryId: string; unitId: string | null; location: string; custodian?: string | null;
  cost: number; acquiredOn: string; openingDepreciation: number; depreciatedTo: string; source: "PAYMENT" | "LEGACY"; documentId?: number | null; valueDate?: string;
}) {
  await ensureAccounts(c, a.class);
  const tag = await nextTag(c);
  const r = (await c.query(
    `INSERT INTO assets (tag, class, description, ministry_id, unit_id, location, custodian, cost, acquired_on, life_years, opening_depreciation, depreciated_to, source, document_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [tag, a.class.code, a.description, a.ministryId, a.unitId, a.location, a.custodian ?? null, money(a.cost), a.acquiredOn, a.class.lifeYears, money(a.openingDepreciation), a.depreciatedTo, a.source, a.documentId ?? null, by.id])).rows[0];
  const vd = a.valueDate ?? today();
  await post(c, `FA-${tag}`, tag, vd, `${a.source === "LEGACY" ? "Asset brought from the legacy register" : "Asset capitalised"}: ${a.description}`,
    [[`FA:${a.class.code}`, a.cost, 0], ["NET:FIXED-ASSETS", 0, a.cost], ["NET:FIXED-ASSETS", a.openingDepreciation, 0], [`ACD:${a.class.code}`, 0, a.openingDepreciation]]);
  await audit(c, { actor: by.username, action: "asset.register", entity: "asset", entityId: r.id,
    data: { tag, class: a.class.code, cost: money(a.cost), source: a.source, documentId: a.documentId ?? undefined, openingDepreciation: a.openingDepreciation || undefined } });
  return { id: r.id, tag };
}

/** Settled payments on capital lines with cost not yet registered as assets. */
export async function candidates(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const rule = await assetRule();
  const economics = rule.classes.flatMap(k => k.economic);
  if (!economics.length) return [];
  const m = ministryScope(u);
  const rows = (await db().query(
    `SELECT d.id AS document_id, d.ref, d.description, d.supplier_name, d.ministry_id, d.spending_unit_id, b.economic, b.id AS line,
            SUM(p.amount * COALESCE(p.fx_rate, 1))::float8 AS paid, max(p.settled_at) AS settled_at,
            COALESCE((SELECT SUM(a.cost) FROM assets a WHERE a.document_id = d.id), 0)::float8 AS registered
       FROM documents d JOIN budget_lines b ON b.id = d.budget_line_id JOIN payment_orders p ON p.document_id = d.id AND p.status = 'SETTLED'
      WHERE b.economic = ANY($1) ${m ? "AND d.ministry_id = $2" : ""}
      GROUP BY d.id, b.economic, b.id ORDER BY d.id`, m ? [economics, m] : [economics])).rows;
  return rows.map((r: any) => ({ ...r, settled_on: asDate(r.settled_at), class: classFor(rule, r.economic)?.code, remaining: money(r.paid - r.registered) }))
    .filter((r: any) => r.remaining > 0);
}

export async function capitalise(u: AuthUser, input: { documentId: number; items: { description: string; location: string; custodian?: string; cost: number }[] }) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  if (!Array.isArray(input.items) || !input.items.length) throw badRequest("asset.items_required");
  return tx(async c => {
    const cand = (await candidates(u)).find((x: any) => x.document_id === Number(input.documentId));
    if (!cand) throw badRequest("asset.not_capitalisable");
    await c.query("SELECT id FROM documents WHERE id = $1 FOR UPDATE", [cand.document_id]);
    const rule = await assetRule(c);
    const k = classFor(rule, cand.economic)!;
    const errors: { row: number; code: string }[] = [];
    let total = 0;
    for (const [i, it] of input.items.entries()) {
      if (!it.description || it.description.trim().length < 3 || !it.location || it.location.trim().length < 2) errors.push({ row: i + 1, code: "asset.fields_required" });
      else if (!isMoney(it.cost)) errors.push({ row: i + 1, code: "asset.invalid_cost" });
      else if (Number(it.cost) < rule.threshold) errors.push({ row: i + 1, code: "asset.below_threshold" });
      total += Number(it.cost) || 0;
    }
    if (errors.length) throw badRequest("asset.invalid_items", { errors, threshold: rule.threshold });
    const registered = (await c.query("SELECT COALESCE(SUM(cost),0)::float8 AS s FROM assets WHERE document_id = $1", [cand.document_id])).rows[0].s;
    const remaining = money(cand.paid - registered);
    if (money(total) > remaining) throw conflict("asset.over_paid", { remaining, total: money(total) });
    const out: { id: number; tag: string }[] = [];
    for (const it of input.items) out.push(await insertAsset(c, u, {
      class: k, description: it.description.trim(), ministryId: cand.ministry_id, unitId: cand.spending_unit_id, location: it.location.trim(), custodian: it.custodian?.trim() || null,
      cost: Number(it.cost), acquiredOn: cand.settled_on, openingDepreciation: 0, depreciatedTo: cand.settled_on.slice(0, 7), source: "PAYMENT", documentId: cand.document_id,
    }));
    return { assets: out, remaining: money(remaining - total) };
  });
}

/** An asset from the legacy register, with its accumulated depreciation to the end of a past month. */
export async function registerLegacy(u: AuthUser, input: { class: string; description: string; location: string; custodian?: string; cost: number; acquiredOn: string; accumulated?: number; accumulatedTo?: string }) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  const rule = await assetRule();
  const k = rule.classes.find(x => x.code === input.class);
  if (!k) throw badRequest("asset.unknown_class");
  if (!input.description || input.description.trim().length < 3 || !input.location || input.location.trim().length < 2) throw badRequest("asset.fields_required");
  if (!isMoney(input.cost)) throw badRequest("asset.invalid_cost");
  if (!isDate(input.acquiredOn) || input.acquiredOn > today()) throw badRequest("asset.invalid_date");
  const accumulated = money(input.accumulated ?? 0);
  if (!(accumulated >= 0) || accumulated > Number(input.cost)) throw badRequest("asset.invalid_accumulated");
  const to = input.accumulatedTo ?? addMonths(thisMonth(), -1);
  if (!isPeriod(to) || to >= thisMonth() || to < input.acquiredOn.slice(0, 7)) throw badRequest("asset.invalid_accumulated_to");
  return tx(async c => insertAsset(c, u, {
    class: k, description: input.description.trim(), ministryId: u.orgId, unitId: null, location: input.location.trim(), custodian: input.custodian?.trim() || null,
    cost: Number(input.cost), acquiredOn: input.acquiredOn, openingDepreciation: accumulated, depreciatedTo: to, source: "LEGACY",
  }));
}

export async function listAssets(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ministryScope(u);
  const rule = await assetRule();
  const rows = (await db().query(
    `SELECT a.id, a.tag, a.class, a.description, a.ministry_id, a.unit_id, a.location, a.custodian, a.cost::float8 AS cost, a.acquired_on, a.life_years,
            a.depreciated_to, a.source, a.status, a.disposal_reason, a.disposal_proceeds::float8 AS disposal_proceeds, a.disposed_on,
            a.disposal_signature IS NOT NULL AS signed, d.ref AS document_ref, o.name_en, o.name_ar, o.name_fr,
            (a.opening_depreciation + COALESCE((SELECT SUM(l.amount) FROM depreciation_lines l WHERE l.asset_id = a.id), 0))::float8 AS accumulated
       FROM assets a JOIN orgs o ON o.id = a.ministry_id LEFT JOIN documents d ON d.id = a.document_id
      ${m ? "WHERE a.ministry_id = $1" : ""} ORDER BY a.id`, m ? [m] : [])).rows;
  return rows.map((a: any) => {
    const k = rule.classes.find(x => x.code === a.class);
    const actions: string[] = [];
    if (a.status === "ACTIVE" && u.role === "STORES_OFFICER" && u.orgId === a.ministry_id) actions.push("dispose");
    if (a.status === "DISPOSAL_REQUESTED" && u.role === "MINISTRY_APPROVER" && u.orgId === a.ministry_id) actions.push("approve", "reject");
    return { ...a, acquired_on: asDate(a.acquired_on), disposed_on: a.disposed_on ? asDate(a.disposed_on) : null, className: k?.name ?? null,
      nbv: a.status === "DISPOSED" ? 0 : money(a.cost - a.accumulated), monthly: money(a.cost / (a.life_years * 12)), actions };
  });
}

/** Cost, accumulated depreciation and net book value by class (assets not disposed). */
export async function assetSummary(c: Db = db(), asAt?: string) {
  const rule = await assetRule(c);
  const at = asAt ?? today();
  const rows = (await c.query(
    `SELECT a.class, COUNT(*)::int AS n, SUM(a.cost)::float8 AS cost,
            SUM(a.opening_depreciation + COALESCE((SELECT SUM(l.amount) FROM depreciation_lines l WHERE l.asset_id = a.id AND l.period <= to_char($1::date,'YYYY-MM')), 0))::float8 AS accumulated
       FROM assets a WHERE a.acquired_on <= $1 AND (a.disposed_on IS NULL OR a.disposed_on > $1) GROUP BY a.class ORDER BY a.class`, [at])).rows;
  return rows.map((r: any) => ({ ...r, name: rule.classes.find(k => k.code === r.class)?.name ?? null, nbv: money(r.cost - r.accumulated) }));
}

/* ---------------- Depreciation ---------------- */

export async function depreciationRuns(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const rows = (await db().query(
    `SELECT r.period, r.run_at, r.total::float8 AS total, r.assets, r.signature, r.signed_payload, r.run_by, u.username AS run_by_name
       FROM depreciation_runs r JOIN users u ON u.id = r.run_by ORDER BY r.period DESC`)).rows;
  const out: any[] = [];
  for (const r of rows) {
    const p = JSON.parse(r.signed_payload);
    const valid = (await verifyDecision(db(), r.run_by, r.signed_payload, r.signature)) && p.total === r.total.toFixed(2);
    const { signature, signed_payload, run_by, ...rest } = r;
    out.push({ ...rest, signatureValid: valid });
  }
  const last = rows[0]?.period ?? null;
  const next = addMonths(thisMonth(), -1);
  return { runs: out, next: !last || last < next ? next : null };
}

export async function runDepreciation(u: AuthUser, period: string) {
  if (u.role !== "ACCOUNTANT") throw forbidden();
  if (!isPeriod(period)) throw badRequest("ledger.invalid_period");
  if (period >= thisMonth()) throw badRequest("ledger.period_not_ended");
  return tx(async c => {
    await c.query("LOCK TABLE depreciation_runs IN EXCLUSIVE MODE");
    const last = (await c.query("SELECT max(period) AS p FROM depreciation_runs")).rows[0].p;
    if (last && last >= period) throw conflict("asset.already_run", { period: last });
    if (await periodClosed(c, period)) throw conflict("ledger.period_closed", { period });
    const rule = await assetRule(c);
    const due = (await c.query(
      `SELECT a.id, a.tag, a.class, a.cost::float8 AS cost, a.life_years, a.depreciated_to,
              (a.opening_depreciation + COALESCE((SELECT SUM(l.amount) FROM depreciation_lines l WHERE l.asset_id = a.id), 0))::float8 AS accumulated
         FROM assets a WHERE a.status <> 'DISPOSED' AND a.depreciated_to < $1 AND to_char(a.acquired_on,'YYYY-MM') <= $1 ORDER BY a.id FOR UPDATE`, [period])).rows;
    const lines: { id: number; class: string; months: number; amount: number }[] = [];
    for (const a of due) {
      const months = monthIndex(period) - monthIndex(a.depreciated_to);
      const amount = money(Math.min(a.cost / (a.life_years * 12) * months, a.cost - a.accumulated));
      lines.push({ id: a.id, class: a.class, months, amount });
    }
    const total = money(lines.reduce((s, l) => s + l.amount, 0));
    if (!lines.length) throw conflict("asset.nothing_to_depreciate", { period });
    const sig = await signDecision(c, u.id, { type: "depreciation_run", period, total: total.toFixed(2), assets: lines.length });
    await c.query("INSERT INTO depreciation_runs (period, run_by, total, assets, signature, signed_payload) VALUES ($1,$2,$3,$4,$5,$6)", [period, u.id, total, lines.length, sig.signature, sig.payload]);
    const byClass = new Map<string, number>();
    for (const l of lines) {
      await c.query("INSERT INTO depreciation_lines (period, asset_id, months, amount) VALUES ($1,$2,$3,$4)", [period, l.id, l.months, l.amount]);
      await c.query("UPDATE assets SET depreciated_to = $2 WHERE id = $1", [l.id, period]);
      byClass.set(l.class, money((byClass.get(l.class) ?? 0) + l.amount));
    }
    for (const [cls, amount] of byClass) {
      const k = rule.classes.find(x => x.code === cls);
      if (k) await ensureAccounts(c, k);
      await post(c, `DEP-${period}`, `DEP-${period}`, lastDay(period), `Depreciation ${period}`, [["NET:FIXED-ASSETS", amount, 0], [`ACD:${cls}`, 0, amount]]);
    }
    await audit(c, { actor: u.username, action: "asset.depreciation_run", entity: "depreciation_run", entityId: period, data: { total, assets: lines.length, signature: sig.fingerprint } });
    return { period, total, assets: lines.length };
  });
}

/* ---------------- Disposal ---------------- */

export async function requestDisposal(u: AuthUser, id: number, input: { reason?: string; proceeds?: number }) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  const reason = (input.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("asset.reason_required");
  const proceeds = input.proceeds === undefined || input.proceeds === null || (input.proceeds as any) === "" ? 0 : Number(input.proceeds);
  if (!(proceeds >= 0)) throw badRequest("asset.invalid_proceeds");
  return tx(async c => {
    const a = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!a || a.ministry_id !== u.orgId) throw notFound();
    if (a.status !== "ACTIVE") throw conflict("asset.not_active");
    await c.query("UPDATE assets SET status = 'DISPOSAL_REQUESTED', disposal_reason = $2, disposal_proceeds = $3, disposal_requested_by = $4 WHERE id = $1", [id, reason, money(proceeds), u.id]);
    await audit(c, { actor: u.username, action: "asset.disposal_request", entity: "asset", entityId: id, data: { tag: a.tag, reason, proceeds } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: a.ministry_id, key: "asset.disposal_awaiting", params: { tag: a.tag } });
    return { status: "DISPOSAL_REQUESTED" };
  });
}

export async function decideDisposal(u: AuthUser, id: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!["approve", "reject"].includes(input.decision)) throw badRequest("asset.invalid_decision");
  return tx(async c => {
    const a = (await c.query("SELECT *, cost::float8 AS cost_n FROM assets WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!a || a.ministry_id !== u.orgId) throw notFound();
    if (a.status !== "DISPOSAL_REQUESTED") throw conflict("asset.not_requested");
    if (input.decision === "reject") {
      const reason = (input.reason ?? "").trim();
      if (reason.length < 10) throw badRequest("asset.reason_required");
      await c.query("UPDATE assets SET status = 'ACTIVE', disposal_reason = NULL, disposal_proceeds = NULL, disposal_requested_by = NULL WHERE id = $1", [id]);
      await audit(c, { actor: u.username, action: "asset.disposal_reject", entity: "asset", entityId: id, data: { tag: a.tag, reason } });
      await notify(c, { userId: a.disposal_requested_by, key: "asset.disposal_rejected", params: { tag: a.tag } });
      return { status: "ACTIVE" };
    }
    if (await periodClosed(c, thisMonth())) throw conflict("ledger.period_closed", { period: thisMonth() });
    const accumulated = money((await c.query("SELECT ($2::numeric + COALESCE((SELECT SUM(amount) FROM depreciation_lines WHERE asset_id = $1), 0))::float8 AS v", [id, a.opening_depreciation])).rows[0].v);
    const nbv = money(a.cost_n - accumulated);
    const sig = await signDecision(c, u.id, { type: "asset_disposal", assetId: id, tag: a.tag, cost: a.cost_n.toFixed(2), accumulated: accumulated.toFixed(2), proceeds: Number(a.disposal_proceeds).toFixed(2) });
    await c.query("UPDATE assets SET status = 'DISPOSED', disposed_on = $2, disposed_by = $3, disposal_signature = $4, disposal_payload = $5 WHERE id = $1", [id, today(), u.id, sig.signature, sig.payload]);
    await post(c, `FAD-${a.tag}`, a.tag, today(), `Asset disposed: ${a.description}`, [[`ACD:${a.class}`, accumulated, 0], ["NET:FIXED-ASSETS", nbv, 0], [`FA:${a.class}`, 0, a.cost_n]]);
    await audit(c, { actor: u.username, action: "asset.dispose", entity: "asset", entityId: id, data: { tag: a.tag, cost: a.cost_n, accumulated, nbv, proceeds: Number(a.disposal_proceeds), signature: sig.fingerprint } });
    await notify(c, { userId: a.disposal_requested_by, key: "asset.disposed", params: { tag: a.tag } });
    return { status: "DISPOSED", nbv };
  });
}
