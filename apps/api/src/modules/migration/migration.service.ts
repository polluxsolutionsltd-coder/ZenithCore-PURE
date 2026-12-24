/**
 * Data migration from the legacy systems.
 *
 *  - Eight kinds, loaded in dependency order: organisations, chart of accounts, budget,
 *    suppliers, employees, fixed assets, stock, opening balances.
 *  - Files in CSV or Excel (.xlsx, first sheet). A template with the columns and an
 *    example row is downloadable for each kind.
 *  - A dry run validates every row and reports each problem with its line, field and value;
 *    nothing changes. Amounts in old Syrian pounds can be converted on load, with control
 *    totals (Decree 293/2025 rule).
 *  - A commit is all-or-nothing and recorded as a batch: the file's hash (the same file
 *    is not loaded twice), the state of every row before the load, the control totals and a
 *    reconciliation of the file against the database after the load.
 *  - The latest batch of a kind can be rolled back, with a reason, while nothing has come
 *    to depend on what it loaded (a supplier with a commitment, an asset already depreciated,
 *    an opening balance in a closed period...).
 */
import { ensureMainStore } from "../assets/stores.service.js";
import { createHash } from "node:crypto";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { excelDate, isXlsx, readXlsx } from "../../lib/xlsx.js";
import { audit } from "../audit/audit.service.js";
import { fromOldPounds, redenomination } from "../currency/currency.service.js";
import { parseCsv, SPECS as LEGACY } from "../loaders/loaders.service.js";
import { classOf, syncChart } from "../ledger/ledger.service.js";
import { ibanValid } from "../documents/documents.service.js";
import { assetRule, insertAsset } from "../assets/assets.service.js";

type Row = Record<string, string>;
type Err = (field: string, code: string, value?: string) => void;
interface Ctx {
  c: Db; actor: AuthUser; asOf?: string;
  orgs: Map<string, { kind: string; governorate: string | null }>;
  rtoGovernorates: Set<string>;
  accounts: Set<string>; banks: Set<string>;
  classes: Map<string, any>;
  ibans: Map<string, string>; taxIds: Set<string>;
  assetRefs: Set<string>; items: Set<string>;
  lines: Set<string>;
}
interface Kind {
  order: number;
  columns: string[];          // required
  optional?: string[];
  money: string[];            // converted from old pounds when asked
  dates?: string[];           // Excel serial dates converted
  key: (r: Row, line: number) => string;
  table?: { name: string; pk: string; cols: string[]; upsert: string; derived?: (r: Row) => Row };
  check: (r: Row, err: Err, ctx: Ctx) => void;
  fileCheck?: (rows: Row[], err: (code: string, params?: any) => void, ctx: Ctx) => void;
  write?: (c: Db, r: Row, ctx: Ctx, batchId: number) => Promise<any>; // custom writers return the "before" state (null = new)
  rollback?: (c: Db, keys: { key: string; before: any }[], batchId: number) => Promise<void>;
  reconcile: (c: Db, rows: Row[], batchId: number) => Promise<{ check: string; expected: number; actual: number }[]>;
  example: Row;
}

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const isAmount = (v: string) => /^\d+(\.\d{1,2})?$/.test(v);
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const arabic = (s: string) => /[؀-ۿ]/.test(s ?? "");
const sum = (rows: Row[], f: string) => money(rows.reduce((s, r) => s + (Number(r[f]) || 0), 0));
const MEMO = /^(FA|ACD):|^NET:FIXED-ASSETS$/;

/** Generic reconciliation for a table: rows found by key, and the totals of money columns. */
function tableReconcile(table: string, pk: string, keyOf: (r: Row) => string, totals: [string, string][]) {
  return async (c: Db, rows: Row[]) => {
    const keys = rows.map(keyOf);
    const out = [{ check: "rows", expected: rows.length, actual: Number((await c.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${pk} = ANY($1)`, [keys])).rows[0].n) }];
    for (const [fileCol, dbCol] of totals) out.push({ check: `total:${fileCol}`, expected: sum(rows, fileCol), actual: money((await c.query(`SELECT COALESCE(SUM(${dbCol}),0)::float8 AS s FROM ${table} WHERE ${pk} = ANY($1)`, [keys])).rows[0].s) });
    return out;
  };
}

export const KINDS: Record<string, Kind> = {
  orgs: {
    order: 1, columns: ["id", "kind", "name_en", "name_ar", "name_fr"], optional: ["parent_id", "governorate"], money: [],
    key: r => r.id,
    table: { name: "orgs", pk: "id", cols: ["id", "kind", "parent_id", "governorate", "name_en", "name_ar", "name_fr"],
      upsert: "ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, parent_id = EXCLUDED.parent_id, governorate = EXCLUDED.governorate, name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr" },
    check: (r, err, ctx) => {
      if (!/^[A-Z0-9-]{3,20}$/.test(r.id)) err("id", "load.code_format");
      if (!["MINISTRY", "SPENDING_UNIT", "REGIONAL_TREASURY", "CONTROLLER"].includes(r.kind)) err("kind", "load.org_kind");
      const parent = r.parent_id ? ctx.orgs.get(r.parent_id) : undefined;
      if (r.parent_id && !parent) err("parent_id", "load.unknown_parent");
      if (["SPENDING_UNIT", "CONTROLLER"].includes(r.kind) && parent?.kind !== "MINISTRY") err("parent_id", "load.parent_must_be_ministry");
      if (r.kind === "SPENDING_UNIT" && !(r.governorate && ctx.rtoGovernorates.has(r.governorate))) err("governorate", "load.no_regional_treasury");
      if (r.kind === "REGIONAL_TREASURY" && !r.governorate) err("governorate", "load.governorate_required");
      if (!r.name_en || !arabic(r.name_ar) || !r.name_fr) err("name_ar", "load.names_required");
      // later rows may refer to this one
      ctx.orgs.set(r.id, { kind: r.kind, governorate: r.governorate || null });
      if (r.kind === "REGIONAL_TREASURY" && r.governorate) ctx.rtoGovernorates.add(r.governorate);
    },
    reconcile: tableReconcile("orgs", "id", r => r.id, []),
    example: { id: "SU-0203-07", kind: "SPENDING_UNIT", parent_id: "MIN-0203", governorate: "DAM", name_en: "Hama Health Directorate", name_ar: "مديرية صحة حماة", name_fr: "Direction de la santé de Hama" },
  },

  accounts: {
    order: 2, columns: ["code", "class", "name_en", "name_ar", "name_fr"], optional: ["manual"], money: [],
    key: r => r.code,
    table: { name: "gl_accounts", pk: "code", cols: ["code", "class", "name_en", "name_ar", "name_fr", "manual"],
      derived: r => ({ manual: /^(false|no|0|n)$/i.test(r.manual ?? "") ? "false" : "true" }),
      upsert: "ON CONFLICT (code) DO UPDATE SET class = EXCLUDED.class, name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, name_fr = EXCLUDED.name_fr, manual = EXCLUDED.manual" },
    check: (r, err) => {
      if (!/^[A-Z]{2,5}:[A-Z0-9-]{1,30}$/.test(r.code)) err("code", "load.account_format");
      if (!["ASSET", "LIABILITY", "NET_ASSETS", "REVENUE", "EXPENSE"].includes(r.class)) err("class", "load.account_class");
      else { const k = classOf(r.code); if (k && k !== r.class) err("class", "load.account_class_prefix"); }
      if (MEMO.test(r.code)) err("code", "load.account_reserved");
      if (!r.name_en || !arabic(r.name_ar) || !r.name_fr) err("name_ar", "load.names_required");
    },
    reconcile: tableReconcile("gl_accounts", "code", r => r.code, []),
    example: { code: "ADV:MISSION", class: "ASSET", name_en: "Mission advances", name_ar: "سلف المهمات", name_fr: "Avances de mission", manual: "true" },
  },

  budget: {
    order: 3, columns: [...LEGACY.budget.columns], money: ["allotment"],
    key: r => r.id,
    table: { name: "budget_lines", pk: "id", cols: [...LEGACY.budget.columns, "original_allotment"], derived: r => ({ original_allotment: r.allotment }), upsert: LEGACY.budget.upsert },
    check: (r, err, ctx) => { LEGACY.budget.check(r, err, { orgs: new Map([...ctx.orgs].map(([k, v]) => [k, v.kind])) }); },
    reconcile: tableReconcile("budget_lines", "id", r => r.id, [["allotment", "allotment"]]),
    example: { id: "0203-01-2241", year: String(new Date().getFullYear()), ministry_id: "MIN-0203", spending_unit_id: "SU-0203-01", fund: "01", economic: "2241", functional: "0731", programme: "P07", name_en: "Laboratory consumables", name_ar: "مستهلكات المخابر", name_fr: "Consommables de laboratoire", allotment: "4200000" },
  },

  suppliers: {
    order: 4, columns: ["name", "tax_id", "iban"], money: [],
    key: r => r.tax_id.toUpperCase(),
    check: (r, err, ctx) => {
      r.tax_id = (r.tax_id ?? "").toUpperCase(); r.iban = (r.iban ?? "").replace(/\s+/g, "").toUpperCase();
      if (!r.name || r.name.length < 3) err("name", "load.name_required");
      if (!/^[A-Z0-9-]{5,20}$/.test(r.tax_id)) err("tax_id", "supplier.invalid_tax_id");
      if (!ibanValid(r.iban)) err("iban", "document.invalid_iban");
      const owner = ctx.ibans.get(r.iban);
      if (owner && owner !== r.tax_id) err("iban", "load.iban_in_use");
      ctx.ibans.set(r.iban, r.tax_id);
    },
    write: async (c, r, ctx) => {
      const before = (await c.query("SELECT row_to_json(s) AS j FROM suppliers s WHERE tax_id = $1", [r.tax_id])).rows[0]?.j ?? null;
      if (before) await c.query("UPDATE suppliers SET name = $2, iban = $3 WHERE tax_id = $1", [r.tax_id, r.name, r.iban]);
      else {
        const n = (await c.query("SELECT nextval('supplier_ref_seq') AS n")).rows[0].n;
        await c.query("INSERT INTO suppliers (ref, name, tax_id, iban, created_by) VALUES ($1,$2,$3,$4,$5)", [`SUP-${String(n).padStart(6, "0")}`, r.name, r.tax_id, r.iban, ctx.actor.id]);
      }
      return before;
    },
    reconcile: tableReconcile("suppliers", "tax_id", r => r.tax_id, []),
    example: { name: "Ugarit Medical Trading", tax_id: "TX-0400118", iban: "SY420040000000111000222333" },
  },

  employees: {
    order: 5, columns: [...LEGACY.employees.columns], money: ["monthly_net"],
    key: r => r.employee_no,
    table: { name: "payroll_employees", pk: "employee_no", cols: [...LEGACY.employees.columns, "monthly_gross"], derived: r => ({ monthly_gross: r.monthly_net }), upsert: LEGACY.employees.upsert },
    check: (r, err, ctx) => { LEGACY.employees.check(r, err, { orgs: new Map([...ctx.orgs].map(([k, v]) => [k, v.kind])) }); },
    reconcile: tableReconcile("payroll_employees", "employee_no", r => r.employee_no, [["monthly_net", "monthly_net"]]),
    example: { employee_no: "EMP-00051", national_id: "30000324700", full_name_ar: "سامر الحلبي", ministry_id: "MIN-0203", position_id: "POS-0203-051", monthly_net: "910000" },
  },

  assets: {
    order: 6, columns: ["legacy_ref", "class", "description", "ministry_id", "location", "cost", "acquired_on"], optional: ["custodian", "accumulated", "accumulated_to"],
    money: ["cost", "accumulated"], dates: ["acquired_on"],
    key: r => r.legacy_ref,
    check: (r, err, ctx) => {
      if (!/^[A-Za-z0-9/._-]{2,40}$/.test(r.legacy_ref)) err("legacy_ref", "load.code_format");
      else if (ctx.assetRefs.has(r.legacy_ref)) err("legacy_ref", "load.exists");
      if (!ctx.classes.has(r.class)) err("class", "asset.unknown_class");
      if (ctx.orgs.get(r.ministry_id)?.kind !== "MINISTRY") err("ministry_id", "load.unknown_ministry");
      if (!r.description || r.description.length < 3 || !r.location || r.location.length < 2) err("description", "asset.fields_required");
      if (!isAmount(r.cost) || Number(r.cost) <= 0) err("cost", "load.amount_format");
      if (!isDate(r.acquired_on) || r.acquired_on > today()) err("acquired_on", "load.date_format");
      r.accumulated = r.accumulated || "0";
      if (!isAmount(r.accumulated) || Number(r.accumulated) > Number(r.cost)) err("accumulated", "asset.invalid_accumulated");
      const prev = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
      r.accumulated_to = r.accumulated_to || prev;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.accumulated_to) || r.accumulated_to >= thisMonth() || (isDate(r.acquired_on) && r.accumulated_to < r.acquired_on.slice(0, 7))) err("accumulated_to", "asset.invalid_accumulated_to");
      ctx.assetRefs.add(r.legacy_ref);
    },
    write: async (c, r, ctx) => {
      const a = await insertAsset(c, ctx.actor, {
        class: ctx.classes.get(r.class), description: r.description, ministryId: r.ministry_id, unitId: null, location: r.location, custodian: r.custodian || null,
        cost: Number(r.cost), acquiredOn: r.acquired_on, openingDepreciation: Number(r.accumulated), depreciatedTo: r.accumulated_to, source: "LEGACY",
      });
      await c.query("UPDATE assets SET legacy_ref = $2 WHERE id = $1", [a.id, r.legacy_ref]);
      return null;
    },
    rollback: async (c, keys) => {
      for (const { key } of keys) {
        const a = (await c.query("SELECT id, tag, status, ((SELECT COUNT(*) FROM depreciation_lines l WHERE l.asset_id = a.id) + (SELECT COUNT(*) FROM asset_transactions t WHERE t.asset_id = a.id))::int AS dep FROM assets a WHERE legacy_ref = $1 FOR UPDATE", [key])).rows[0];
        if (!a) continue;
        if (a.dep > 0 || a.status !== "ACTIVE") throw conflict("load.rollback_depreciated", { key });
        const closed = (await c.query("SELECT 1 FROM ledger_entries l JOIN gl_periods p ON p.period = to_char(l.value_date,'YYYY-MM') WHERE l.journal = $1 LIMIT 1", [`FA-${a.tag}`])).rows.length;
        if (closed) throw conflict("load.rollback_period_closed", { key });
        await c.query("DELETE FROM ledger_entries WHERE journal = $1", [`FA-${a.tag}`]);
        await c.query("DELETE FROM assets WHERE id = $1", [a.id]);
      }
    },
    reconcile: async (c, rows) => {
      const keys = rows.map(r => r.legacy_ref);
      const r = (await c.query("SELECT COUNT(*)::int AS n, COALESCE(SUM(cost),0)::float8 AS cost, COALESCE(SUM(opening_depreciation),0)::float8 AS acc FROM assets WHERE legacy_ref = ANY($1)", [keys])).rows[0];
      return [{ check: "rows", expected: rows.length, actual: r.n }, { check: "total:cost", expected: sum(rows, "cost"), actual: money(r.cost) }, { check: "total:accumulated", expected: sum(rows, "accumulated"), actual: money(r.acc) }];
    },
    example: { legacy_ref: "MOH/DAM/0457", class: "MED_EQUIP", description: "Ultrasound scanner", ministry_id: "MIN-0203", location: "Ibn Al-Nafis Hospital", custodian: "Head of radiology", cost: "3000000", acquired_on: "2023-05-10", accumulated: "1000000", accumulated_to: "" },
  },

  stock: {
    order: 7, columns: ["ministry_id", "code", "name", "unit", "qty", "unit_cost"], optional: ["reorder_level"], money: ["unit_cost"],
    key: r => `${r.ministry_id}/${(r.code ?? "").toUpperCase()}`,
    check: (r, err, ctx) => {
      r.code = (r.code ?? "").toUpperCase();
      if (ctx.orgs.get(r.ministry_id)?.kind !== "MINISTRY") err("ministry_id", "load.unknown_ministry");
      if (!/^[A-Z0-9-]{2,20}$/.test(r.code)) err("code", "stock.invalid_code");
      else if (ctx.items.has(`${r.ministry_id}/${r.code}`)) err("code", "load.exists");
      if (!r.name || r.name.length < 3 || !r.unit) err("name", "stock.fields_required");
      if (!isAmount(r.qty)) err("qty", "stock.invalid_qty");
      if (!isAmount(r.unit_cost)) err("unit_cost", "stock.invalid_cost");
      if (r.reorder_level && !isAmount(r.reorder_level)) err("reorder_level", "stock.invalid_qty");
      ctx.items.add(`${r.ministry_id}/${r.code}`);
    },
    write: async (c, r, ctx, batchId) => {
      const it = (await c.query("INSERT INTO stock_items (ministry_id, code, name, unit, reorder_level, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [r.ministry_id, r.code, r.name, r.unit, Number(r.reorder_level || 0), ctx.actor.id])).rows[0];
      if (Number(r.qty) > 0) {
        const n = (await c.query("SELECT nextval('stock_ref_seq') AS n")).rows[0].n;
        const store = await ensureMainStore(c, r.ministry_id);
        await c.query("INSERT INTO stock_moves (ref, item_id, store_id, kind, qty, value, note, created_by) VALUES ($1,$2,$3,'RECEIPT',$4,$5,$6,$7)",
          [`OPN-${today().slice(0, 4)}-${String(n).padStart(6, "0")}`, it.id, store, Number(r.qty), money(Number(r.qty) * Number(r.unit_cost)), `Opening stock, migration batch ${batchId}`, ctx.actor.id]);
      }
      return null;
    },
    rollback: async (c, keys, batchId) => {
      for (const { key } of keys) {
        const [m, code] = key.split("/");
        const it = (await c.query("SELECT id FROM stock_items WHERE ministry_id = $1 AND code = $2 FOR UPDATE", [m, code])).rows[0];
        if (!it) continue;
        const other = (await c.query("SELECT 1 FROM stock_moves WHERE item_id = $1 AND (note IS NULL OR note <> $2) LIMIT 1", [it.id, `Opening stock, migration batch ${batchId}`])).rows.length;
        if (other) throw conflict("load.rollback_stock_moved", { key });
        await c.query("DELETE FROM stock_moves WHERE item_id = $1", [it.id]);
        await c.query("DELETE FROM stock_items WHERE id = $1", [it.id]);
      }
    },
    reconcile: async (c, rows) => {
      const keys = rows.map(r => `${r.ministry_id}/${r.code}`);
      const r = (await c.query(`SELECT COUNT(DISTINCT i.id)::int AS n, COALESCE(SUM(s.qty),0)::float8 AS qty, COALESCE(SUM(s.value),0)::float8 AS value
                                  FROM stock_items i LEFT JOIN stock_moves s ON s.item_id = i.id WHERE i.ministry_id || '/' || i.code = ANY($1)`, [keys])).rows[0];
      return [{ check: "rows", expected: rows.length, actual: r.n }, { check: "total:qty", expected: sum(rows, "qty"), actual: money(r.qty) },
        { check: "total:value", expected: money(rows.reduce((s, x) => s + money(Number(x.qty) * Number(x.unit_cost)), 0)), actual: money(r.value) }];
    },
    example: { ministry_id: "MIN-0203", code: "MED-BND-10", name: "Bandage 10 cm, roll", unit: "roll", qty: "1200", unit_cost: "4500", reorder_level: "300" },
  },

  opening: {
    order: 8, columns: ["account", "debit", "credit"], optional: ["memo"], money: ["debit", "credit"],
    key: (_r, line) => `L${line}`,
    check: (r, err, ctx) => {
      r.debit = r.debit || "0"; r.credit = r.credit || "0";
      const known = ctx.accounts.has(r.account) || (r.account.startsWith("BANK:") && ctx.banks.has(r.account.slice(5)));
      if (!known) err("account", "load.unknown_account");
      else if (MEMO.test(r.account)) err("account", "load.account_reserved");
      if (!isAmount(r.debit) || !isAmount(r.credit) || (Number(r.debit) > 0) === (Number(r.credit) > 0)) err("debit", "load.debit_or_credit");
    },
    fileCheck: (rows, err) => {
      const d = sum(rows, "debit"), c = sum(rows, "credit");
      if (d !== c) err("load.not_balanced", { debit: d, credit: c });
    },
    write: async (c, r, ctx, batchId) => {
      await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'opening_balance',$1,$5,$6)",
        [`OB-B${batchId}`, r.account, money(r.debit), money(r.credit), r.memo || "Opening balance from the legacy system", ctx.asOf]);
      return null;
    },
    rollback: async (c, _keys, batchId) => {
      const closed = (await c.query("SELECT 1 FROM ledger_entries l JOIN gl_periods p ON p.period = to_char(l.value_date,'YYYY-MM') WHERE l.journal = $1 LIMIT 1", [`OB-B${batchId}`])).rows.length;
      if (closed) throw conflict("load.rollback_period_closed", { key: `OB-B${batchId}` });
      await c.query("DELETE FROM ledger_entries WHERE journal = $1", [`OB-B${batchId}`]);
    },
    reconcile: async (c, rows, batchId) => {
      const r = (await c.query("SELECT COUNT(*)::int AS n, COALESCE(SUM(debit),0)::float8 AS d, COALESCE(SUM(credit),0)::float8 AS cr FROM ledger_entries WHERE journal = $1", [`OB-B${batchId}`])).rows[0];
      const all = (await c.query("SELECT COALESCE(SUM(debit),0)::float8 AS d, COALESCE(SUM(credit),0)::float8 AS cr FROM ledger_entries")).rows[0];
      return [{ check: "rows", expected: rows.length, actual: r.n }, { check: "total:debit", expected: sum(rows, "debit"), actual: money(r.d) },
        { check: "total:credit", expected: sum(rows, "credit"), actual: money(r.cr) }, { check: "ledger_balanced", expected: money(all.d), actual: money(all.cr) }];
    },
    example: { account: "BANK:SY-CBS-TSA-0001", debit: "250000000", credit: "0", memo: "Treasury Single Account at 31 December" },
  },
};

export type LoadInput = { file?: string; csv?: string; fileName?: string; commit?: boolean; oldPounds?: boolean; asOf?: string };

function toRows(input: LoadInput): { rows: string[][]; hash: string } {
  if (typeof input.file === "string") {
    const buf = Buffer.from(input.file, "base64");
    if (buf.length > 10_000_000) throw badRequest("load.file_too_large");
    const hash = createHash("sha256").update(buf).digest("hex");
    try { return { rows: isXlsx(buf) ? readXlsx(buf) : parseCsv(buf.toString("utf8")), hash }; } catch { throw badRequest("load.unreadable_file"); }
  }
  if (typeof input.csv === "string") {
    if (input.csv.length > 10_000_000) throw badRequest("load.file_too_large");
    return { rows: parseCsv(input.csv), hash: createHash("sha256").update(input.csv).digest("hex") };
  }
  throw badRequest("load.csv_required");
}

async function context(c: Db, actor: AuthUser, asOf?: string): Promise<Ctx> {
  await syncChart(c);
  const orgs = new Map<string, { kind: string; governorate: string | null }>((await c.query("SELECT id, kind, governorate FROM orgs")).rows.map((o: any) => [o.id, { kind: o.kind, governorate: o.governorate }]));
  const rule = await assetRule(c);
  return {
    c, actor, asOf, orgs,
    rtoGovernorates: new Set([...orgs.values()].filter(o => o.kind === "REGIONAL_TREASURY" && o.governorate).map(o => o.governorate!)),
    accounts: new Set((await c.query("SELECT code FROM gl_accounts")).rows.map((r: any) => r.code)),
    banks: new Set((await c.query("SELECT id FROM bank_accounts")).rows.map((r: any) => r.id)),
    classes: new Map(rule.classes.map(k => [k.code, k])),
    ibans: new Map((await c.query("SELECT iban, tax_id FROM suppliers")).rows.map((r: any) => [r.iban, r.tax_id])),
    taxIds: new Set((await c.query("SELECT tax_id FROM suppliers")).rows.map((r: any) => r.tax_id)),
    assetRefs: new Set((await c.query("SELECT legacy_ref FROM assets WHERE legacy_ref IS NOT NULL")).rows.map((r: any) => r.legacy_ref)),
    items: new Set((await c.query("SELECT ministry_id || '/' || code AS k FROM stock_items")).rows.map((r: any) => r.k)),
    lines: new Set((await c.query("SELECT id FROM budget_lines")).rows.map((r: any) => r.id)),
  };
}

export async function migrate(u: AuthUser, kindName: string, input: LoadInput) {
  if (u.role !== "ADMIN") throw forbidden();
  const kind = KINDS[kindName];
  if (!kind) throw badRequest("load.unknown_kind");
  const { rows: raw, hash } = toRows(input);
  const header = (raw.shift() ?? []).map(h => h.trim().replace(/^﻿/, ""));
  const errors: { line: number; field: string; code: string; value?: string; params?: any }[] = [];
  const missing = kind.columns.filter(col => !header.includes(col));
  if (missing.length) return { kind: kindName, rows: raw.length, valid: 0, errors: missing.map(f => ({ line: 1, field: f, code: "load.missing_column" })), committed: false };
  if (kindName === "opening" && !(input.asOf && isDate(input.asOf) && input.asOf <= today())) throw badRequest("load.as_of_required");

  return tx(async c => {
    if (kindName === "opening" && (await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [input.asOf!.slice(0, 7)])).rows.length) throw conflict("ledger.period_closed", { period: input.asOf!.slice(0, 7) });
    const ctx = await context(c, u, input.asOf);
    const records: { r: Row; line: number; key: string }[] = [];
    const seen = new Set<string>();
    raw.forEach((cells, i) => {
      const line = i + 2;
      const r: Row = Object.fromEntries(header.map((h, k) => [h, (cells[k] ?? "").trim()]));
      for (const d of kind.dates ?? []) if (r[d]) r[d] = excelDate(r[d]);
      const before = errors.length;
      kind.check(r, (field, code, value) => errors.push({ line, field, code, value: value ?? r[field] }), ctx);
      const key = kind.key(r, line);
      if (seen.has(key)) errors.push({ line, field: kind.columns[0], code: "load.duplicate", value: key });
      seen.add(key);
      if (errors.length === before) records.push({ r, line, key });
    });
    const dup = (await c.query("SELECT id, created_at FROM migration_batches WHERE kind = $1 AND file_sha256 = $2 AND status = 'COMMITTED' LIMIT 1", [kindName, hash])).rows[0];
    if (dup) errors.unshift({ line: 0, field: "file", code: "load.already_loaded", params: { batch: dup.id } });

    let conversion: any;
    if (input.oldPounds && kind.money.length) {
      const rd = await redenomination(c);
      if (!rd) throw new Error("REDENOMINATION rule missing");
      const controls = kind.money.map(f => {
        let oldTotal = 0, newTotal = 0;
        for (const { r } of records) { const old = Number(r[f] || 0); const conv = fromOldPounds(old, rd.factor); oldTotal += old; newTotal += conv; r[f] = conv.toFixed(2); }
        const expected = money(oldTotal / rd.factor);
        return { field: f, oldTotal: money(oldTotal), newTotal: money(newTotal), expected, rounding: money(newTotal - expected) };
      });
      conversion = { decree: rd.decree, effectiveDate: rd.effectiveDate, factor: rd.factor, controls };
    }
    kind.fileCheck?.(records.map(x => x.r), (code, params) => errors.push({ line: 0, field: "file", code, params }), ctx);

    const totals = Object.fromEntries(kind.money.map(f => [f, sum(records.map(x => x.r), f)]));
    const preview = records.slice(0, 5).map(x => x.r);
    if (!input.commit || errors.length) return { kind: kindName, rows: raw.length, valid: records.length, errors, committed: false, conversion, totals, preview };

    const b = (await c.query("INSERT INTO migration_batches (kind, file_name, file_sha256, rows, loaded, old_pounds, as_of, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'COMMITTED',$8) RETURNING id",
      [kindName, (input.fileName ?? "").slice(0, 200) || null, hash, raw.length, records.length, !!input.oldPounds, input.asOf ?? null, u.id])).rows[0];
    for (const { r, key } of records) {
      let before: any = null;
      if (kind.write) before = await kind.write(c, r, ctx, b.id);
      else {
        const t = kind.table!;
        before = (await c.query(`SELECT row_to_json(x) AS j FROM ${t.name} x WHERE ${t.pk} = $1`, [key])).rows[0]?.j ?? null;
        const row = { ...r, ...(t.derived?.(r) ?? {}) };
        await c.query(`INSERT INTO ${t.name} (${t.cols.join(", ")}) VALUES (${t.cols.map((_, i) => "$" + (i + 1)).join(", ")}) ${t.upsert}`, t.cols.map(k => row[k] === "" ? null : row[k]));
      }
      await c.query("INSERT INTO migration_rows (batch_id, key, before) VALUES ($1,$2,$3::jsonb)", [b.id, key, before === null ? null : JSON.stringify(before)]);
    }
    const reconciliation = (await kind.reconcile(c, records.map(x => x.r), b.id)).map(x => ({ ...x, ok: Math.abs(x.expected - x.actual) < 0.005 }));
    await c.query("UPDATE migration_batches SET controls = $2::jsonb, reconciliation = $3::jsonb WHERE id = $1", [b.id, JSON.stringify(conversion?.controls ?? totals), JSON.stringify(reconciliation)]);
    await audit(c, { actor: u.username, action: `migration.${kindName}`, entity: "migration_batch", entityId: b.id,
      data: { rows: records.length, file: input.fileName, sha256: hash, oldPounds: input.oldPounds || undefined, asOf: input.asOf, reconciled: reconciliation.every(x => x.ok) } });
    return { kind: kindName, rows: raw.length, valid: records.length, errors, committed: true, batchId: b.id, conversion, totals, reconciliation, preview };
  });
}

export async function rollbackBatch(u: AuthUser, id: number, input: { reason?: string }) {
  if (u.role !== "ADMIN") throw forbidden();
  const reason = (input.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("load.reason_required");
  return tx(async c => {
    const b = (await c.query("SELECT * FROM migration_batches WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!b) throw notFound();
    if (b.status !== "COMMITTED") throw conflict("load.not_committed");
    const later = (await c.query("SELECT id FROM migration_batches WHERE kind = $1 AND status = 'COMMITTED' AND id > $2 LIMIT 1", [b.kind, id])).rows[0];
    if (later) throw conflict("load.rollback_not_latest", { batch: later.id });
    const kind = KINDS[b.kind];
    const keys = (await c.query("SELECT key, before FROM migration_rows WHERE batch_id = $1 ORDER BY seq DESC", [id])).rows;
    try {
      if (kind.rollback) await kind.rollback(c, keys, id);
      else {
        const t = kind.table!;
        for (const { key, before } of keys) { // newest first, so children go before their parents
          if (before === null) await c.query(`DELETE FROM ${t.name} WHERE ${t.pk} = $1`, [key]);
          else {
            const cols = Object.keys(before).filter(k => k !== t.pk);
            await c.query(`UPDATE ${t.name} SET (${cols.join(", ")}) = (SELECT ${cols.join(", ")} FROM jsonb_populate_record(NULL::${t.name}, $2::jsonb)) WHERE ${t.pk} = $1`, [key, JSON.stringify(before)]);
          }
        }
      }
    } catch (e: any) {
      if (e?.status) throw e;
      if (e?.code === "23503") throw conflict("load.rollback_depends");
      throw e;
    }
    await c.query("UPDATE migration_batches SET status = 'ROLLED_BACK', rolled_back_by = $2, rolled_back_at = now(), rollback_reason = $3 WHERE id = $1", [id, u.id, reason]);
    await audit(c, { actor: u.username, action: "migration.rollback", entity: "migration_batch", entityId: id, data: { kind: b.kind, rows: keys.length, reason } });
    return { status: "ROLLED_BACK", rows: keys.length };
  });
}

export async function batches(u: AuthUser) {
  if (!["ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT b.id, b.kind, b.file_name, b.file_sha256, b.rows, b.loaded, b.old_pounds, b.as_of, b.controls, b.reconciliation, b.status, b.created_at,
            b.rolled_back_at, b.rollback_reason, cu.username AS created_by_name, ru.username AS rolled_back_by_name
       FROM migration_batches b JOIN users cu ON cu.id = b.created_by LEFT JOIN users ru ON ru.id = b.rolled_back_by ORDER BY b.id DESC LIMIT 200`)).rows;
}

/** The kinds in load order, with their columns and the latest committed batch of each. */
export async function kinds(u: AuthUser) {
  if (!["ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  const last = new Map((await db().query("SELECT DISTINCT ON (kind) kind, id, loaded, created_at FROM migration_batches WHERE status = 'COMMITTED' ORDER BY kind, id DESC")).rows.map((r: any) => [r.kind, r]));
  return Object.entries(KINDS).sort((a, b) => a[1].order - b[1].order).map(([name, k]) => ({
    kind: name, order: k.order, columns: k.columns, optional: k.optional ?? [], money: k.money, needsAsOf: name === "opening", last: last.get(name) ?? null,
  }));
}

export function template(kindName: string) {
  const k = KINDS[kindName];
  if (!k) throw badRequest("load.unknown_kind");
  const cols = [...k.columns, ...(k.optional ?? [])];
  const q = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  return "﻿" + cols.join(",") + "\r\n" + cols.map(c => q(k.example[c] ?? "")).join(",") + "\r\n";
}
