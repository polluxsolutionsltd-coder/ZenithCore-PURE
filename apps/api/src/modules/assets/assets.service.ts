/**
 * Fixed assets (FP 9; GRP 4).
 *
 *  - Asset classes come from the FIXED_ASSETS rule: the economic codes that are capital spending of the
 *    class, its useful life, its depreciation method (straight line, or reducing balance at an annual
 *    rate) and the capitalisation threshold.
 *  - The record (FP 9.1): tag, class, description, quantity and unit, model and serial number, location,
 *    governorate and custodian, condition; purchase order and line, invoice and line, supplier (filled
 *    from the payment that bought the asset); cost, acquisition, life, depreciation; last valuation;
 *    transfer date and the organisation it came from; disposal date, proceeds, expenses, to whom;
 *    insurance carrier, policy, insured value and period (FP 9.3).
 *  - Capitalisation: a settled payment on a capital line is offered to the ministry's stores officer, who
 *    registers the asset(s) it bought (cost up to what was paid, each at or above the threshold). Assets
 *    from the legacy register come in with their accumulated depreciation. Templates (FP 9.5.3) pre-fill
 *    a new asset. Memorandum assets (FP 9.5.4) are in the register for enquiry and reports only: no
 *    depreciation, no ledger entries.
 *  - Depreciation (FP 9.2): monthly runs by the accountant (signed) for an ended month still open in the
 *    ledger; assets behind catch up. Straight line spreads what is left to depreciate over the remaining
 *    months; reducing balance charges the annual rate on the net book value each month and writes off the
 *    rest at the end of the life.
 *  - Transactions (FP 9.5.7, 9.5.8): disposal (whole or part), retirement and reinstatement (whole or
 *    part), transfer to another ministry (whole or part), merging two assets, revaluation, reclassification
 *    and depreciation adjustment, and the reversal of a disposal or transfer. Each is requested (stores
 *    officer; the accountant for revaluation, reclassification and adjustments) and approved by the
 *    ministry (electronically signed); only then does it change the register and the ledger.
 *  - Ledger: cost and depreciation go to memorandum accounts FA:<class> (gross), ACD:<class> (accumulated
 *    depreciation) and NET:FIXED-ASSETS, which balance among themselves: the cash-basis statements are
 *    unaffected and the register is in the ledger.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { getRule } from "../rules/rules.service.js";

export type AssetClass = { code: string; economic: string[]; lifeYears: number; method?: "SL" | "RB"; rate?: number; name: { en: string; ar: string; fr: string } };
export type AssetRule = { threshold: number; classes: AssetClass[] };
export const MEMO_ACCOUNTS_SQL = "(account LIKE 'FA:%' OR account LIKE 'ACD:%' OR account = 'NET:FIXED-ASSETS')";

export const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isMoney = (n: any) => Number.isFinite(Number(n)) && Number(n) > 0 && Math.round(Number(n) * 100) === Number(n) * 100;
const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const isPeriod = (p: any) => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const monthIndex = (p: string) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7)) - 1;
const addMonths = (p: string, n: number) => { const i = monthIndex(p) + n; return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`; };
const lastDay = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const asDate = (d: any) => d instanceof Date ? d.toISOString().slice(0, 10) : d === null || d === undefined ? null : String(d).slice(0, 10);
const qty3 = (n: any) => Math.round(Number(n) * 1000) / 1000;
export const READERS = ["STORES_OFFICER", "MINISTRY_APPROVER", "ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN"];
export const ministryScope = (u: AuthUser) => ["STORES_OFFICER", "MINISTRY_APPROVER"].includes(u.role) ? u.orgId : null;
const text = (v: any, max = 200) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
const CONDITIONS = ["GOOD", "FAIR", "POOR", "UNSERVICEABLE"];

export async function assetRule(c: Db = db()): Promise<AssetRule> {
  return (await getRule("FIXED_ASSETS", [], undefined, c)) ?? { threshold: 0, classes: [] };
}
const classFor = (rule: AssetRule, economic: string) => rule.classes.find(k => k.economic.includes(economic));

/** Creates the memorandum accounts of a class, named from the rule. */
async function ensureAccounts(c: Db, k: AssetClass | { code: string; name?: any }) {
  const n = (k as any).name ?? { en: k.code, ar: k.code, fr: k.code };
  const rows: [string, string, string, string][] = [
    [`FA:${k.code}`, `Fixed assets – ${n.en}`, `الأصول الثابتة – ${n.ar}`, `Immobilisations – ${n.fr}`],
    [`ACD:${k.code}`, `Accumulated depreciation – ${n.en}`, `مجمع الإهلاك – ${n.ar}`, `Amortissements cumulés – ${n.fr}`],
  ];
  for (const [code, en, ar, fr] of rows) await c.query("INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr, manual) VALUES ($1,'ASSET',$2,$3,$4,FALSE) ON CONFLICT (code) DO NOTHING", [code, en, ar, fr]);
  await c.query(`INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr, manual) VALUES ('NET:FIXED-ASSETS','NET_ASSETS','Net assets invested in fixed assets (memorandum)','صافي الأصول المستثمرة في الأصول الثابتة (حساب نظامي)','Actif net investi en immobilisations (pour mémoire)',FALSE) ON CONFLICT (code) DO NOTHING`);
}

/** Posts lines given as signed amounts (positive = debit). */
async function post(c: Db, journal: string, ref: string, valueDate: string, memo: string, lines: [string, number, number][]) {
  for (const [account, debit, credit] of lines) {
    const net = money(debit - credit);
    if (net === 0) continue;
    await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'asset',$5,$6,$7)",
      [journal, account, net > 0 ? net : 0, net < 0 ? -net : 0, ref, memo, valueDate]);
  }
}

async function periodClosed(c: Db, period: string) {
  return (await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [period])).rows.length > 0;
}

async function nextTag(c: Db) {
  const n = (await c.query("SELECT nextval('asset_tag_seq') AS n")).rows[0].n;
  return `FA-${today().slice(0, 4)}-${String(n).padStart(6, "0")}`;
}

/** Gross carrying amount, accumulated depreciation and quantity of an asset now. */
export async function valuesOf(c: Db, id: number) {
  const r = (await c.query("SELECT gross::float8 AS gross, accumulated::float8 AS acc, qty::float8 AS qty FROM asset_values WHERE id = $1", [id])).rows[0];
  return { gross: money(r.gross), acc: money(r.acc), qty: qty3(r.qty), nbv: money(r.gross - r.acc) };
}

export type NewAsset = {
  class: AssetClass; description: string; ministryId: string; unitId: string | null; location: string; custodian?: string | null;
  cost: number; acquiredOn: string; openingDepreciation: number; depreciatedTo: string; source: "PAYMENT" | "LEGACY" | "MANUAL"; documentId?: number | null; valueDate?: string;
  quantity?: number; unit?: string; model?: string | null; serialNo?: string | null; condition?: string; governorate?: string | null;
  poRef?: string | null; poLine?: number | null; invoiceRef?: string | null; invoiceLine?: number | null; supplierId?: number | null; supplierName?: string | null;
  lifeYears?: number; method?: "SL" | "RB"; rbRate?: number | null; insurer?: string | null; policyNo?: string | null; insuredValue?: number | null; insuredFrom?: string | null; insuredTo?: string | null;
  memorandum?: boolean; templateCode?: string | null;
};

/** Inserts an asset and posts its cost (and any accumulated depreciation brought in), unless it is a memorandum asset. */
export async function insertAsset(c: Db, by: { id: number; username: string }, a: NewAsset) {
  const memo = !!a.memorandum;
  if (!memo) await ensureAccounts(c, a.class);
  const tag = await nextTag(c);
  const method = a.method ?? a.class.method ?? "SL";
  const rate = method === "RB" ? Number(a.rbRate ?? a.class.rate ?? 0) || null : null;
  if (method === "RB" && !(rate && rate > 0 && rate <= 100)) throw badRequest("asset.rate_required");
  const gov = a.governorate ?? (await c.query("SELECT COALESCE((SELECT governorate FROM orgs WHERE id = $1), (SELECT governorate FROM orgs WHERE id = $2)) AS g", [a.unitId, a.ministryId])).rows[0].g;
  const r = (await c.query(
    `INSERT INTO assets (tag, class, description, ministry_id, unit_id, location, custodian, cost, acquired_on, life_years, opening_depreciation, depreciated_to, source, document_id, created_by,
                         quantity, unit, model, serial_no, condition, governorate, po_ref, po_line, invoice_ref, invoice_line, supplier_id, supplier_name, method, rb_rate,
                         insurer, policy_no, insured_value, insured_from, insured_to, memorandum, template_code)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36) RETURNING id`,
    [tag, a.class.code, a.description, a.ministryId, a.unitId, a.location, a.custodian ?? null, money(a.cost), a.acquiredOn, a.lifeYears ?? a.class.lifeYears, money(a.openingDepreciation), a.depreciatedTo,
      a.source, a.documentId ?? null, by.id, a.quantity ?? 1, a.unit ?? "EA", a.model ?? null, a.serialNo ?? null, a.condition ?? "GOOD", gov ?? null,
      a.poRef ?? null, a.poLine ?? null, a.invoiceRef ?? null, a.invoiceLine ?? null, a.supplierId ?? null, a.supplierName ?? null, method, rate,
      a.insurer ?? null, a.policyNo ?? null, a.insuredValue ?? null, a.insuredFrom ?? null, a.insuredTo ?? null, memo, a.templateCode ?? null])).rows[0];
  const vd = a.valueDate ?? today();
  if (!memo) await post(c, `FA-${tag}`, tag, vd, `${a.source === "LEGACY" ? "Asset brought from the legacy register" : "Asset capitalised"}: ${a.description}`,
    [[`FA:${a.class.code}`, a.cost, 0], ["NET:FIXED-ASSETS", 0, a.cost], ["NET:FIXED-ASSETS", a.openingDepreciation, 0], [`ACD:${a.class.code}`, 0, a.openingDepreciation]]);
  await audit(c, { actor: by.username, action: "asset.register", entity: "asset", entityId: r.id,
    data: { tag, class: a.class.code, cost: money(a.cost), source: a.source, documentId: a.documentId ?? undefined, openingDepreciation: a.openingDepreciation || undefined, memorandum: memo || undefined } });
  return { id: r.id, tag };
}

/** Ministries an asset can be transferred to. */
export async function ministries(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE kind = 'MINISTRY' ORDER BY id")).rows;
}

/* ---------------- templates (FP 9.5.3) ---------------- */

export async function listTemplates(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  return (await db().query("SELECT * FROM asset_templates ORDER BY code")).rows;
}
export async function saveTemplate(u: AuthUser, b: any) {
  if (!["STORES_OFFICER", "ACCOUNTANT", "ADMIN"].includes(u.role)) throw forbidden();
  const code = String(b?.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,30}$/.test(code)) throw badRequest("asset.template_code");
  const rule = await assetRule();
  if (!rule.classes.some(k => k.code === b?.class)) throw badRequest("asset.unknown_class");
  for (const k of ["nameEn", "nameAr", "description"]) if (!text(b?.[k])) throw badRequest("asset.fields_required");
  const method = b?.method === "RB" ? "RB" : "SL";
  const rate = method === "RB" ? Number(b?.rbRate) : null;
  if (method === "RB" && !(rate! > 0 && rate! <= 100)) throw badRequest("asset.rate_required");
  const life = b?.lifeYears ? Number(b.lifeYears) : null;
  if (life !== null && !(Number.isInteger(life) && life > 0 && life <= 100)) throw badRequest("asset.invalid_life");
  return tx(async c => {
    const r = (await c.query(
      `INSERT INTO asset_templates (code, name_en, name_ar, name_fr, class, description, unit, life_years, method, rb_rate, model, insurer, memorandum, active, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (code) DO UPDATE SET name_en=$2, name_ar=$3, name_fr=$4, class=$5, description=$6, unit=$7, life_years=$8, method=$9, rb_rate=$10, model=$11, insurer=$12, memorandum=$13, active=$14, updated_by=$15, updated_at=now()
       RETURNING *`,
      [code, text(b.nameEn), text(b.nameAr), text(b.nameFr) ?? text(b.nameEn), b.class, text(b.description), text(b.unit, 20) ?? "EA", life, method, rate, text(b.model), text(b.insurer), !!b.memorandum, b.active !== false, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "asset.template_saved", entity: "asset_template", entityId: code });
    return r;
  });
}
async function template(c: Db, code: any) {
  if (!code) return null;
  const t = (await c.query("SELECT * FROM asset_templates WHERE code = $1 AND active", [code])).rows[0];
  if (!t) throw badRequest("asset.unknown_template");
  return t;
}

/* ---------------- capitalisation and registration ---------------- */

/** Settled payments on capital lines with cost not yet registered as assets, with their order and invoice. */
export async function candidates(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const rule = await assetRule();
  const economics = rule.classes.flatMap(k => k.economic);
  if (!economics.length) return [];
  const m = ministryScope(u);
  const rows = (await db().query(
    `SELECT d.id AS document_id, d.ref, d.description, d.supplier_name, d.ministry_id, d.spending_unit_id, b.economic, b.id AS line,
            SUM(p.amount * COALESCE(p.fx_rate, 1))::float8 AS paid, max(p.settled_at) AS settled_at,
            COALESCE((SELECT SUM(a.cost) FROM assets a WHERE a.document_id = d.id), 0)::float8 AS registered,
            i.ref AS invoice_sys_ref, i.invoice_no, i.supplier_id, jsonb_array_length(COALESCE(i.lines, '[]'::jsonb)) AS invoice_lines, po.ref AS po_ref
       FROM documents d JOIN budget_lines b ON b.id = d.budget_line_id JOIN payment_orders p ON p.document_id = d.id AND p.status = 'SETTLED'
       LEFT JOIN LATERAL (SELECT * FROM invoices x WHERE x.document_id = d.id ORDER BY x.id LIMIT 1) i ON TRUE
       LEFT JOIN purchase_orders po ON po.id = i.purchase_order_id
      WHERE b.economic = ANY($1) ${m ? "AND d.ministry_id = $2" : ""}
      GROUP BY d.id, b.economic, b.id, i.ref, i.invoice_no, i.supplier_id, i.lines, po.ref ORDER BY d.id`, m ? [economics, m] : [economics])).rows;
  return rows.map((r: any) => ({ ...r, invoice_ref: r.invoice_no ?? r.invoice_sys_ref ?? null, settled_on: asDate(r.settled_at), class: classFor(rule, r.economic)?.code, remaining: money(r.paid - r.registered) }))
    .filter((r: any) => r.remaining > 0);
}

type Item = { description: string; location: string; custodian?: string; cost: number; quantity?: number; unit?: string; model?: string; serialNo?: string; condition?: string;
  poLine?: number; invoiceLine?: number; template?: string; insurer?: string; policyNo?: string; insuredValue?: number; insuredFrom?: string; insuredTo?: string };

function checkDetails(it: any, err: (code: string) => void) {
  if (it.quantity !== undefined && it.quantity !== null && it.quantity !== "" && !(Number(it.quantity) > 0)) err("asset.invalid_quantity");
  if (it.condition && !CONDITIONS.includes(it.condition)) err("asset.invalid_condition");
  for (const k of ["poLine", "invoiceLine"]) if (it[k] !== undefined && it[k] !== null && it[k] !== "" && !(Number.isInteger(Number(it[k])) && Number(it[k]) > 0)) err("asset.invalid_line");
  if (it.insuredValue !== undefined && it.insuredValue !== null && it.insuredValue !== "" && !(Number(it.insuredValue) >= 0)) err("asset.invalid_insurance");
  if ((it.insuredFrom && !isDate(it.insuredFrom)) || (it.insuredTo && !isDate(it.insuredTo)) || (it.insuredFrom && it.insuredTo && it.insuredTo < it.insuredFrom)) err("asset.invalid_insurance");
}
const details = (it: any) => ({
  quantity: it.quantity ? Number(it.quantity) : 1, unit: text(it.unit, 20) ?? undefined, model: text(it.model), serialNo: text(it.serialNo, 80), condition: it.condition || "GOOD",
  insurer: text(it.insurer), policyNo: text(it.policyNo, 80), insuredValue: it.insuredValue === undefined || it.insuredValue === "" || it.insuredValue === null ? null : money(it.insuredValue),
  insuredFrom: it.insuredFrom || null, insuredTo: it.insuredTo || null,
});

export async function capitalise(u: AuthUser, input: { documentId: number; items: Item[] }) {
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
      const err = (code: string) => errors.push({ row: i + 1, code });
      if (!it.description || it.description.trim().length < 3 || !it.location || it.location.trim().length < 2) err("asset.fields_required");
      else if (!isMoney(it.cost)) err("asset.invalid_cost");
      else if (Number(it.cost) < rule.threshold) err("asset.below_threshold");
      checkDetails(it, err);
      if (it.invoiceLine && cand.invoice_lines && Number(it.invoiceLine) > cand.invoice_lines) err("asset.invalid_line");
      if (it.template) { const t = await template(c, it.template); if (t.class !== k.code) err("asset.template_class"); }
      total += Number(it.cost) || 0;
    }
    if (errors.length) throw badRequest("asset.invalid_items", { errors, threshold: rule.threshold });
    const registered = (await c.query("SELECT COALESCE(SUM(cost),0)::float8 AS s FROM assets WHERE document_id = $1", [cand.document_id])).rows[0].s;
    const remaining = money(cand.paid - registered);
    if (money(total) > remaining) throw conflict("asset.over_paid", { remaining, total: money(total) });
    const supplier = cand.supplier_id ?? (await c.query("SELECT id FROM suppliers WHERE lower(name) = lower($1) LIMIT 1", [cand.supplier_name])).rows[0]?.id ?? null;
    const out: { id: number; tag: string }[] = [];
    for (const it of input.items) {
      const t = await template(c, it.template);
      out.push(await insertAsset(c, u, {
        class: k, description: it.description.trim(), ministryId: cand.ministry_id, unitId: cand.spending_unit_id, location: it.location.trim(), custodian: it.custodian?.trim() || null,
        cost: Number(it.cost), acquiredOn: cand.settled_on, openingDepreciation: 0, depreciatedTo: cand.settled_on.slice(0, 7), source: "PAYMENT", documentId: cand.document_id,
        ...details({ unit: t?.unit, model: t?.model, insurer: t?.insurer, ...it }), lifeYears: t?.life_years ?? undefined, method: t?.method, rbRate: t?.rb_rate,
        poRef: cand.po_ref, poLine: it.poLine ? Number(it.poLine) : null, invoiceRef: cand.invoice_ref, invoiceLine: it.invoiceLine ? Number(it.invoiceLine) : null,
        supplierId: supplier, supplierName: cand.supplier_name, templateCode: t?.code ?? null,
      }));
    }
    return { assets: out, remaining: money(remaining - total) };
  });
}

/**
 * An asset registered directly: from the legacy register (with its accumulated depreciation to the end of a
 * past month), or a memorandum asset (FP 9.5.4) kept for enquiry and reporting only.
 */
export async function registerLegacy(u: AuthUser, input: Item & { class?: string; acquiredOn: string; accumulated?: number; accumulatedTo?: string; memorandum?: boolean;
  poRef?: string; invoiceRef?: string; supplierName?: string; lifeYears?: number; method?: "SL" | "RB"; rbRate?: number }) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  const t = await template(db(), input.template);
  const rule = await assetRule();
  const k = rule.classes.find(x => x.code === (input.class || t?.class));
  if (!k) throw badRequest("asset.unknown_class");
  const memo = !!(input.memorandum ?? t?.memorandum);
  const description = (input.description || t?.description || "").trim();
  if (description.length < 3 || !input.location || input.location.trim().length < 2) throw badRequest("asset.fields_required");
  if (!isMoney(input.cost)) throw badRequest("asset.invalid_cost");
  if (!isDate(input.acquiredOn) || input.acquiredOn > today()) throw badRequest("asset.invalid_date");
  checkDetails(input, code => { throw badRequest(code); });
  const accumulated = memo ? 0 : money(input.accumulated ?? 0);
  if (!(accumulated >= 0) || accumulated > Number(input.cost)) throw badRequest("asset.invalid_accumulated");
  const to = memo ? input.acquiredOn.slice(0, 7) : input.accumulatedTo ?? addMonths(thisMonth(), -1);
  if (!memo && (!isPeriod(to) || to >= thisMonth() || to < input.acquiredOn.slice(0, 7))) throw badRequest("asset.invalid_accumulated_to");
  const life = input.lifeYears ? Number(input.lifeYears) : t?.life_years ?? undefined;
  if (life !== undefined && !(Number.isInteger(life) && life > 0 && life <= 100)) throw badRequest("asset.invalid_life");
  return tx(async c => insertAsset(c, u, {
    class: k, description, ministryId: u.orgId, unitId: null, location: input.location.trim(), custodian: input.custodian?.trim() || null,
    cost: Number(input.cost), acquiredOn: input.acquiredOn, openingDepreciation: accumulated, depreciatedTo: to, source: memo ? "MANUAL" : "LEGACY",
    ...details({ unit: t?.unit, model: t?.model, insurer: t?.insurer, ...input }), lifeYears: life, method: input.method ?? t?.method, rbRate: input.rbRate ?? t?.rb_rate,
    poRef: text(input.poRef, 60), poLine: input.poLine ? Number(input.poLine) : null, invoiceRef: text(input.invoiceRef, 60), invoiceLine: input.invoiceLine ? Number(input.invoiceLine) : null,
    supplierName: text(input.supplierName), memorandum: memo, templateCode: t?.code ?? null,
  }));
}

/** Descriptive details changed by the stores officer (audited; the change trail keeps the values before). */
export async function updateDetails(u: AuthUser, id: number, b: any) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  checkDetails(b, code => { throw badRequest(code); });
  return tx(async c => {
    const a = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!a || a.ministry_id !== u.orgId) throw notFound();
    if (["DISPOSED", "MERGED"].includes(a.status)) throw conflict("asset.not_active");
    const set: Record<string, any> = {};
    const fields: [string, string, (v: any) => any][] = [["location", "location", v => text(v)], ["custodian", "custodian", v => text(v)], ["condition", "condition", v => v],
      ["model", "model", v => text(v)], ["serialNo", "serial_no", v => text(v, 80)], ["unit", "unit", v => text(v, 20) ?? "EA"], ["governorate", "governorate", v => text(v, 10)],
      ["insurer", "insurer", v => text(v)], ["policyNo", "policy_no", v => text(v, 80)], ["insuredValue", "insured_value", v => v === "" || v === null ? null : money(v)],
      ["insuredFrom", "insured_from", v => v || null], ["insuredTo", "insured_to", v => v || null], ["poRef", "po_ref", v => text(v, 60)], ["poLine", "po_line", v => v ? Number(v) : null],
      ["invoiceRef", "invoice_ref", v => text(v, 60)], ["invoiceLine", "invoice_line", v => v ? Number(v) : null], ["supplierName", "supplier_name", v => text(v)]];
    for (const [k, col, f] of fields) if (b && k in b) set[col] = f(b[k]);
    if (set.location !== undefined && (!set.location || set.location.length < 2)) throw badRequest("asset.fields_required");
    if (!Object.keys(set).length) return { id, changed: [] };
    const cols = Object.keys(set);
    await c.query(`UPDATE assets SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...cols.map(k => set[k])]);
    await audit(c, { actor: u.username, action: "asset.details_updated", entity: "asset", entityId: id, data: { tag: a.tag, changed: cols } });
    return { id, changed: cols };
  });
}

/* ---------------- the register ---------------- */

const LIVE = "a.status NOT IN ('DISPOSED','MERGED')";
export const ASSET_ROW = `
  SELECT a.*, a.cost::float8 AS cost, a.opening_depreciation::float8 AS opening_depreciation, a.quantity::float8 AS quantity_initial,
         v.gross::float8 AS gross, v.accumulated::float8 AS accumulated, v.qty::float8 AS qty,
         a.disposal_proceeds::float8 AS disposal_proceeds, a.disposal_expenses::float8 AS disposal_expenses, a.insured_value::float8 AS insured_value,
         a.disposal_signature IS NOT NULL AS signed, d.ref AS document_ref, o.name_en, o.name_ar, o.name_fr, tf.name_en AS from_en, tf.name_ar AS from_ar, tf.name_fr AS from_fr,
         (SELECT row_to_json(t) FROM (SELECT id, ref, kind, params, reason, requested_at FROM asset_transactions x WHERE x.asset_id = a.id AND x.status = 'REQUESTED') t) AS pending
    FROM assets a JOIN asset_values v ON v.id = a.id JOIN orgs o ON o.id = a.ministry_id LEFT JOIN orgs tf ON tf.id = a.transferred_from LEFT JOIN documents d ON d.id = a.document_id`;

export function shape(a: any, rule: AssetRule, u?: AuthUser) {
  const k = rule.classes.find(x => x.code === a.class);
  const actions: string[] = [];
  if (u) {
    const officer = u.role === "STORES_OFFICER" && u.orgId === a.ministry_id;
    if (officer && a.status === "ACTIVE" && !a.pending) actions.push("dispose", "transaction", "edit");
    if (officer && a.status === "RETIRED" && !a.pending) actions.push("transaction", "edit");
    if (u.role === "ACCOUNTANT" && ["ACTIVE", "RETIRED"].includes(a.status) && !a.pending) actions.push("transaction");
    if (a.status === "DISPOSAL_REQUESTED" && u.role === "MINISTRY_APPROVER" && u.orgId === a.ministry_id) actions.push("approve", "reject");
    if (a.pending && u.role === "MINISTRY_APPROVER" && u.orgId === (a.pending.params?.approverOrg ?? a.ministry_id)) actions.push("decide");
  }
  const { disposal_signature, disposal_payload, ...rest } = a;
  const elapsed = monthIndex(a.depreciated_to) - monthIndex(asDate(a.acquired_on)!.slice(0, 7));
  return { ...rest, acquired_on: asDate(a.acquired_on), disposed_on: asDate(a.disposed_on), transfer_date: asDate(a.transfer_date), last_valuation_date: asDate(a.last_valuation_date),
    insured_from: asDate(a.insured_from), insured_to: asDate(a.insured_to), split_on: asDate(a.split_on), closed_on: asDate(a.closed_on),
    className: k?.name ?? null, nbv: ["DISPOSED", "MERGED"].includes(a.status) ? 0 : money(a.gross - a.accumulated),
    remaining_months: Math.max(0, a.life_years * 12 - elapsed),
    monthly: a.memorandum ? 0 : a.method === "RB" ? money((a.gross - a.accumulated) * Number(a.rb_rate) / 1200) : money((a.dep_basis ?? a.cost) / (a.dep_months ?? a.life_years * 12)),
    actions };
}

export async function listAssets(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ministryScope(u);
  const rule = await assetRule();
  const rows = (await db().query(`${ASSET_ROW} ${m ? "WHERE a.ministry_id = $1" : ""} ORDER BY a.id`, m ? [m] : [])).rows;
  return rows.map((a: any) => shape(a, rule, u));
}

export async function getAsset(u: AuthUser, id: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const a = (await db().query(`${ASSET_ROW} WHERE a.id = $1`, [id])).rows[0];
  const m = ministryScope(u);
  if (!a || (m && a.ministry_id !== m && !(await db().query("SELECT 1 FROM asset_transactions WHERE asset_id = $1 AND params->>'approverOrg' = $2", [id, m])).rows[0])) throw notFound();
  const rule = await assetRule();
  const txns = (await db().query(
    `SELECT t.id, t.ref, t.kind, t.status, t.params, t.reason, t.effective_date, t.gross_delta::float8 AS gross_delta, t.acc_delta::float8 AS acc_delta, t.qty_delta::float8 AS qty_delta,
            t.related_asset_id, r.tag AS related_tag, t.reverses_id, t.reversed_by, t.journal, ru.username AS requested_by, t.requested_at, du.username AS decided_by, t.decided_at, t.decision_reason,
            t.signature IS NOT NULL AS signed
       FROM asset_transactions t JOIN users ru ON ru.id = t.requested_by LEFT JOIN users du ON du.id = t.decided_by LEFT JOIN assets r ON r.id = t.related_asset_id
      WHERE t.asset_id = $1 ORDER BY t.id`, [id])).rows.map((t: any) => ({ ...t, effective_date: asDate(t.effective_date) }));
  const dep = (await db().query("SELECT period, months, amount::float8 AS amount FROM depreciation_lines WHERE asset_id = $1 ORDER BY period", [id])).rows;
  const parts = (await db().query("SELECT id, tag, status FROM assets WHERE parent_id = $1 OR merged_into = $1 ORDER BY id", [id])).rows;
  return { ...shape(a, rule, u), transactions: txns, depreciation: dep, parts };
}

/** Gross, accumulated depreciation and net book value by class at a date (assets in the books: not memorandum). */
export async function assetSummary(c: Db = db(), asAt?: string) {
  const rule = await assetRule(c);
  const at = asAt ?? today();
  const rows = (await c.query(
    `SELECT class, COUNT(*)::int AS n, SUM(gross)::float8 AS cost, SUM(acc)::float8 AS accumulated FROM (
       SELECT a.class,
              a.cost + COALESCE((SELECT SUM(t.gross_delta) FROM asset_transactions t WHERE t.asset_id = a.id AND t.status = 'APPROVED' AND t.effective_date <= $1), 0) AS gross,
              a.opening_depreciation + COALESCE((SELECT SUM(l.amount) FROM depreciation_lines l WHERE l.asset_id = a.id AND l.period <= to_char($1::date,'YYYY-MM')), 0)
                + COALESCE((SELECT SUM(t.acc_delta) FROM asset_transactions t WHERE t.asset_id = a.id AND t.status = 'APPROVED' AND t.effective_date <= $1), 0) AS acc
         FROM assets a
        WHERE NOT a.memorandum AND COALESCE(a.split_on, a.acquired_on) <= $1 AND (a.disposed_on IS NULL OR a.disposed_on > $1) AND (a.closed_on IS NULL OR a.closed_on > $1)) x
      WHERE gross > 0 GROUP BY class ORDER BY class`, [at])).rows;
  return rows.map((r: any) => ({ ...r, cost: money(r.cost), accumulated: money(r.accumulated), name: rule.classes.find(k => k.code === r.class)?.name ?? null, nbv: money(r.cost - r.accumulated) }));
}

/* ---------------- depreciation (FP 9.2) ---------------- */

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

/** The charge for an asset over the months after `from` up to `period`. */
export function charge(a: { method: string; rb_rate: any; cost: number; dep_basis: any; dep_months: any; life_years: number; acquired_on: any; depreciated_to: string }, gross: number, acc: number, period: string) {
  const months = monthIndex(period) - monthIndex(a.depreciated_to);
  let nbv = money(gross - acc);
  if (months <= 0 || nbv <= 0) return { months: Math.max(months, 0), amount: 0 };
  if (a.method === "RB") {
    const life = a.life_years * 12;
    let elapsed = monthIndex(a.depreciated_to) - monthIndex(asDate(a.acquired_on)!.slice(0, 7));
    let total = 0;
    for (let i = 0; i < months && nbv > 0; i++) {
      elapsed++;
      const c = elapsed >= life ? nbv : money(nbv * Number(a.rb_rate) / 1200);
      total += c; nbv = money(nbv - c);
    }
    return { months, amount: money(total) };
  }
  const monthly = Number(a.dep_basis ?? a.cost) / Number(a.dep_months ?? a.life_years * 12);
  return { months, amount: money(Math.min(monthly * months, nbv)) };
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
    // memorandum, retired, merged and disposed assets are not depreciated
    const due = (await c.query(
      `SELECT a.id, a.tag, a.class, a.cost::float8 AS cost, a.life_years, a.depreciated_to, a.acquired_on, a.method, a.rb_rate, a.dep_basis, a.dep_months,
              v.gross::float8 AS gross, v.accumulated::float8 AS acc
         FROM assets a JOIN asset_values v ON v.id = a.id
        WHERE a.status IN ('ACTIVE','DISPOSAL_REQUESTED') AND NOT a.memorandum AND a.depreciated_to < $1 AND to_char(a.acquired_on,'YYYY-MM') <= $1 ORDER BY a.id`, [period])).rows;
    await c.query("SELECT id FROM assets WHERE id = ANY($1) FOR UPDATE", [due.map((a: any) => a.id)]);
    const lines: { id: number; class: string; months: number; amount: number }[] = [];
    for (const a of due) {
      const ch = charge(a, a.gross, a.acc, period);
      lines.push({ id: a.id, class: a.class, months: ch.months, amount: ch.amount });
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
      await ensureAccounts(c, k ?? { code: cls });
      await post(c, `DEP-${period}`, `DEP-${period}`, lastDay(period), `Depreciation ${period}`, [["NET:FIXED-ASSETS", amount, 0], [`ACD:${cls}`, 0, amount]]);
    }
    await audit(c, { actor: u.username, action: "asset.depreciation_run", entity: "depreciation_run", entityId: period, data: { total, assets: lines.length, signature: sig.fingerprint } });
    return { period, total, assets: lines.length };
  });
}

/** After a change to the asset's value, what is left to depreciate is spread over the remaining life (straight line). */
export async function resetBasis(c: Db, id: number) {
  const a = (await c.query("SELECT acquired_on, depreciated_to, life_years FROM assets WHERE id = $1", [id])).rows[0];
  const v = await valuesOf(c, id);
  const elapsed = monthIndex(a.depreciated_to) - monthIndex(asDate(a.acquired_on)!.slice(0, 7));
  const remaining = Math.max(1, a.life_years * 12 - elapsed);
  await c.query("UPDATE assets SET dep_basis = $2, dep_months = $3 WHERE id = $1", [id, Math.max(v.nbv, 0), remaining]);
}

/* ---------------- whole disposal ---------------- */

export async function requestDisposal(u: AuthUser, id: number, input: { reason?: string; proceeds?: number; expenses?: number; disposedTo?: string }) {
  if (u.role !== "STORES_OFFICER") throw forbidden();
  const reason = (input.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("asset.reason_required");
  const num = (v: any) => v === undefined || v === null || v === "" ? 0 : Number(v);
  const proceeds = num(input.proceeds), expenses = num(input.expenses);
  if (!(proceeds >= 0)) throw badRequest("asset.invalid_proceeds");
  if (!(expenses >= 0)) throw badRequest("asset.invalid_expenses");
  return tx(async c => {
    const a = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!a || a.ministry_id !== u.orgId) throw notFound();
    if (a.status !== "ACTIVE") throw conflict("asset.not_active");
    if ((await c.query("SELECT 1 FROM asset_transactions WHERE asset_id = $1 AND status = 'REQUESTED'", [id])).rows[0]) throw conflict("asset.request_open");
    await c.query("UPDATE assets SET status = 'DISPOSAL_REQUESTED', disposal_reason = $2, disposal_proceeds = $3, disposal_requested_by = $4, disposal_expenses = $5, disposed_to = $6 WHERE id = $1",
      [id, reason, money(proceeds), u.id, money(expenses), text(input.disposedTo)]);
    await audit(c, { actor: u.username, action: "asset.disposal_request", entity: "asset", entityId: id, data: { tag: a.tag, reason, proceeds, expenses, disposedTo: text(input.disposedTo) } });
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
      await c.query("UPDATE assets SET status = 'ACTIVE', disposal_reason = NULL, disposal_proceeds = NULL, disposal_requested_by = NULL, disposal_expenses = NULL, disposed_to = NULL WHERE id = $1", [id]);
      await audit(c, { actor: u.username, action: "asset.disposal_reject", entity: "asset", entityId: id, data: { tag: a.tag, reason } });
      await notify(c, { userId: a.disposal_requested_by, key: "asset.disposal_rejected", params: { tag: a.tag } });
      return { status: "ACTIVE" };
    }
    if (await periodClosed(c, thisMonth())) throw conflict("ledger.period_closed", { period: thisMonth() });
    const v = await valuesOf(c, id);
    const sig = await signDecision(c, u.id, { type: "asset_disposal", assetId: id, tag: a.tag, cost: v.gross.toFixed(2), accumulated: v.acc.toFixed(2), proceeds: Number(a.disposal_proceeds).toFixed(2) });
    await c.query("UPDATE assets SET status = 'DISPOSED', disposed_on = $2, disposed_by = $3, disposal_signature = $4, disposal_payload = $5 WHERE id = $1", [id, today(), u.id, sig.signature, sig.payload]);
    const journal = `FAD-${a.tag}${(await c.query("SELECT COUNT(*)::int AS n FROM asset_transactions WHERE asset_id = $1 AND kind = 'DISPOSAL'", [id])).rows[0].n || ""}`;
    if (!a.memorandum) await post(c, journal, a.tag, today(), `Asset disposed: ${a.description}`, [[`ACD:${a.class}`, v.acc, 0], ["NET:FIXED-ASSETS", v.nbv, 0], [`FA:${a.class}`, 0, v.gross]]);
    // kept as a transaction, so the disposal can be reversed (FP 9.5.8)
    await c.query(`INSERT INTO asset_transactions (ref, asset_id, kind, status, params, reason, effective_date, journal, requested_by, decided_by, decided_at, signature, signed_payload)
                   VALUES ($1,$2,'DISPOSAL','APPROVED',$3,$4,$5,$6,$7,$8,now(),$9,$10)`,
      [await txnRef(c), id, JSON.stringify({ gross: v.gross, accumulated: v.acc, nbv: v.nbv, proceeds: Number(a.disposal_proceeds), expenses: Number(a.disposal_expenses ?? 0), disposedTo: a.disposed_to, approverOrg: a.ministry_id }),
        a.disposal_reason, today(), a.memorandum ? null : journal, a.disposal_requested_by, u.id, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "asset.dispose", entity: "asset", entityId: id, data: { tag: a.tag, cost: v.gross, accumulated: v.acc, nbv: v.nbv, proceeds: Number(a.disposal_proceeds), signature: sig.fingerprint } });
    await notify(c, { userId: a.disposal_requested_by, key: "asset.disposed", params: { tag: a.tag } });
    return { status: "DISPOSED", nbv: v.nbv };
  });
}

export async function txnRef(c: Db) {
  const n = (await c.query("SELECT nextval('asset_txn_seq') AS n")).rows[0].n;
  return `FAT-${today().slice(0, 4)}-${String(n).padStart(6, "0")}`;
}
export { post as postAssetLines, ensureAccounts, periodClosed, nextTag, today as todayIso, thisMonth };
