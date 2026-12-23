/**
 * FMIS 1 – General ledger and chart of accounts.
 *
 *  - Chart of accounts: every posting key the system uses has a class and names in
 *    three languages. Keys come from the budget (EXP:<economic>), the TSA structure
 *    (BANK:<account>), revenue codes (REV:<code>), revenue sharing (GOV:<gov>:<code>)
 *    and accounts the Ministry adds for manual entries (advances, suspense ...).
 *  - Journal vouchers: an accountant prepares a balanced voucher; Treasury HQ approves
 *    (signed) and it posts; a posted voucher is corrected only by a reversing voucher.
 *  - Trial balance for any date range, and an account's entries.
 *  - Period close: a past month closes when it balances and has no pending voucher;
 *    nothing can then be posted into it.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { closedReason, periodsOf, Period } from "../accounting/calendar.service.js";
import { getRule } from "../rules/rules.service.js";
import { gfsCode } from "../gfs/gfs-codes.js";

export const CLASSES = ["ASSET", "LIABILITY", "NET_ASSETS", "REVENUE", "EXPENSE"] as const;
type Class = typeof CLASSES[number];
const READERS = ["ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));

/** Class of a posting key by its prefix (the chart may also list keys explicitly). */
export function classOf(key: string): Class | null {
  const p = key.split(":")[0];
  return ({ EXP: "EXPENSE", BANK: "ASSET", CC: "ASSET", ADV: "ASSET", REC: "ASSET", FA: "ASSET", ACD: "ASSET", REV: "REVENUE", GOV: "LIABILITY", PAY: "LIABILITY", DEP: "LIABILITY", DEBT: "LIABILITY", RES: "LIABILITY", LOAN: "ASSET", NET: "NET_ASSETS" } as Record<string, Class>)[p] ?? null;
}

/**
 * Adds to the chart every key the system can post to and the chart does not list yet:
 * economic codes of the budget, bank accounts, revenue codes, governorate shares, and
 * any key already used in the ledger. Names come from the source records.
 */
export async function syncChart(c: Db) {
  await c.query(`
    INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr, manual)
    SELECT DISTINCT ON (k.code) k.code, k.class, k.en, k.ar, k.fr, TRUE FROM (
      SELECT 'EXP:' || economic AS code, 'EXPENSE' AS class, name_en AS en, name_ar AS ar, name_fr AS fr, 1 AS pri FROM budget_lines
      UNION ALL SELECT 'BANK:' || id, 'ASSET', name_en, name_ar, name_fr, 1 FROM bank_accounts
      UNION ALL SELECT 'REV:' || code, 'REVENUE', name_en, name_ar, name_fr, 1 FROM revenue_codes
      UNION ALL SELECT DISTINCT l.account, 'LIABILITY', 'Due to governorate ' || split_part(l.account, ':', 2) || ' – ' || r.name_en,
             'مستحق للمحافظة ' || split_part(l.account, ':', 2) || ' – ' || r.name_ar, 'Dû au gouvernorat ' || split_part(l.account, ':', 2) || ' – ' || r.name_fr, 1
        FROM ledger_entries l JOIN revenue_codes r ON r.code = split_part(l.account, ':', 3) WHERE l.account LIKE 'GOV:%'
      UNION ALL SELECT 'DEBT:' || borrower_no, 'LIABILITY', 'Loan ' || borrower_no || ' – ' || purpose, 'قرض ' || borrower_no || ' – ' || purpose, 'Emprunt ' || borrower_no || ' – ' || purpose, 1
        FROM debt_instruments WHERE kind IN ('BUDGET_LOAN','ON_LENDING','SECURITY')
      UNION ALL SELECT 'LOAN:' || borrower_no, 'ASSET', 'Loan to ' || COALESCE(beneficiary, borrower_name) || ' (' || borrower_no || ')', 'قرض إلى ' || COALESCE(beneficiary, borrower_name) || ' (' || borrower_no || ')',
             'Prêt à ' || COALESCE(beneficiary, borrower_name) || ' (' || borrower_no || ')', 1 FROM debt_instruments WHERE kind IN ('ON_LENDING','GOVERNMENT_LOAN','GUARANTEE')
    ) k WHERE NOT EXISTS (SELECT 1 FROM gl_accounts g WHERE g.code = k.code) ORDER BY k.code, k.pri
    ON CONFLICT (code) DO NOTHING`);
  // any other key already posted (classified by prefix; named by its key until someone names it)
  const rest = (await c.query("SELECT DISTINCT account FROM ledger_entries WHERE account NOT IN (SELECT code FROM gl_accounts)")).rows;
  for (const r of rest) {
    const cls = classOf(r.account);
    if (cls) await c.query("INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr) VALUES ($1,$2,$1,$1,$1) ON CONFLICT DO NOTHING", [r.account, cls]);
  }
}

export async function listAccounts(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  await syncChart(db());
  return (await db().query(
    `SELECT g.code, g.class, g.name_en, g.name_ar, g.name_fr, g.manual, g.active, g.retired_from,
            EXISTS (SELECT 1 FROM ledger_entries l WHERE l.account = g.code) OR EXISTS (SELECT 1 FROM journal_voucher_lines j WHERE j.account = g.code) AS used,
            COALESCE((SELECT SUM(debit - credit) FROM ledger_entries l WHERE l.account = g.code), 0)::float8 AS balance
       FROM gl_accounts g ORDER BY array_position(ARRAY['ASSET','LIABILITY','NET_ASSETS','REVENUE','EXPENSE'], g.class), g.code`)).rows
    .map((r: any) => ({ ...r, summary: [1, 2, 3].map(l => summaryOf(r.code, l)).filter((x, i, a) => x !== r.code && a.indexOf(x) === i) }));
}

/* ---------------- Chart maintenance (GS 1.1.2) ---------------- */

/** Who may change the chart: the roles and organisations in rule COA_MAINTAINERS (default: accountants and administrators of the Ministry). */
async function canMaintain(c: Db, u: AuthUser) {
  const r = (await getRule("COA_MAINTAINERS", [], today(), c)) ?? { roles: ["ACCOUNTANT", "ADMIN"], orgs: ["MOF", "TRE-HQ"] };
  if (!(r.roles ?? []).includes(u.role) || ((r.orgs ?? []).length && !(r.orgs as string[]).includes(u.orgId))) throw forbidden("ledger.chart_restricted");
}

export async function updateAccount(u: AuthUser, code: string, input: { nameEn?: string; nameAr?: string; nameFr?: string; active?: boolean; manual?: boolean; retiredFrom?: number | null }) {
  return tx(async c => {
    await canMaintain(c, u);
    const acc = (await c.query("SELECT * FROM gl_accounts WHERE code = $1 FOR UPDATE", [code])).rows[0];
    if (!acc) throw notFound("ledger.unknown_account");
    const names = ["nameEn", "nameAr", "nameFr"] as const;
    for (const k of names) if (k in input && !String(input[k] ?? "").trim()) throw badRequest("ledger.names_required");
    if ("retiredFrom" in input && input.retiredFrom !== null && !(Number.isInteger(input.retiredFrom) && input.retiredFrom! >= new Date().getFullYear())) throw badRequest("ledger.invalid_retire_year");
    const next = {
      name_en: input.nameEn?.trim() ?? acc.name_en, name_ar: input.nameAr?.trim() ?? acc.name_ar, name_fr: input.nameFr?.trim() ?? acc.name_fr,
      active: typeof input.active === "boolean" ? input.active : acc.active, manual: typeof input.manual === "boolean" ? input.manual : acc.manual,
      retired_from: "retiredFrom" in input ? input.retiredFrom : acc.retired_from,
    };
    await c.query("UPDATE gl_accounts SET name_en=$2, name_ar=$3, name_fr=$4, active=$5, manual=$6, retired_from=$7, updated_by=$8, updated_at=now() WHERE code = $1",
      [code, next.name_en, next.name_ar, next.name_fr, next.active, next.manual, next.retired_from, u.id]);
    const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== acc[k]).map(([k, v]) => [k, { from: acc[k], to: v }]));
    await audit(c, { actor: u.username, action: "ledger.account_update", entity: "gl_account", entityId: code, data: changed });
    return { code, ...next };
  });
}

/** Deletes an account nothing has been posted to and that no source record implies; otherwise it can only be made inactive or retired. */
export async function deleteAccount(u: AuthUser, code: string) {
  return tx(async c => {
    await canMaintain(c, u);
    const acc = (await c.query("SELECT * FROM gl_accounts WHERE code = $1 FOR UPDATE", [code])).rows[0];
    if (!acc) throw notFound("ledger.unknown_account");
    const used = (await c.query("SELECT (SELECT count(*) FROM ledger_entries WHERE account = $1) + (SELECT count(*) FROM journal_voucher_lines WHERE account = $1) + (SELECT count(*) FROM local_ledger_entries WHERE account = $1) AS n", [code])).rows[0];
    if (Number(used.n) > 0) throw conflict("ledger.account_in_use", { code });
    await c.query("DELETE FROM gl_accounts WHERE code = $1", [code]);
    await syncChart(c);
    if ((await c.query("SELECT 1 FROM gl_accounts WHERE code = $1", [code])).rows[0]) throw conflict("ledger.account_derived", { code });
    await audit(c, { actor: u.username, action: "ledger.account_delete", entity: "gl_account", entityId: code, data: { class: acc.class, name: acc.name_en } });
    return { code, deleted: true };
  });
}

/* ---------------- Roll-up to summary levels ---------------- */

const GROUPS: Record<string, [string, string, string]> = {
  BANK: ["Cash at bank (TSA and other accounts)", "النقد في المصارف (حساب الخزينة الموحد وغيره)", "Trésorerie en banque (CUT et autres comptes)"],
  CC: ["Cash control accounts of the regions", "حسابات مراقبة النقد في المحافظات", "Comptes de contrôle de trésorerie des régions"],
  ADV: ["Advances", "السلف", "Avances"], REC: ["Receivables and suspense", "الذمم المدينة والحسابات المعلقة", "Créances et comptes d’attente"],
  FA: ["Fixed assets", "الأصول الثابتة", "Immobilisations"], ACD: ["Accumulated depreciation", "مجمع الاستهلاك", "Amortissements cumulés"],
  LOAN: ["Loans granted (repayable credits)", "القروض الممنوحة (الائتمانات المستردة)", "Prêts accordés (crédits remboursables)"],
  GOV: ["Due to governorates", "مستحقات المحافظات", "Dû aux gouvernorats"], PAY: ["Payables and withholdings", "الدائنون والاقتطاعات", "Dettes et retenues"],
  DEP: ["Deposits to the Government", "الأمانات لدى الحكومة", "Dépôts auprès de l’État"], DEBT: ["Loans received", "القروض المستلمة", "Emprunts reçus"],
  RES: ["Government reserve", "الاحتياطي الحكومي", "Réserve de l’État"], NET: ["Net assets / State Consolidated Fund", "صافي الأصول / الصندوق الموحد للدولة", "Actif net / Fonds consolidé de l’État"],
  EXP: ["Expenditure", "النفقات", "Dépenses"], REV: ["Revenue", "الإيرادات", "Recettes"],
};

/** The summary code of a posting key at a level (1–3): EXP:2221 → EXP:2, EXP:22, EXP:222; other keys roll up to their group. */
export function summaryOf(code: string, level: number) {
  const [p, rest = ""] = code.split(":");
  if ((p === "EXP" || p === "REV") && /^\d+$/.test(rest)) return rest.length <= level ? code : `${p}:${rest.slice(0, level)}`;
  return p;
}
/** Names of the national revenue categories (rule REVENUE_CATEGORIES, first two digits). */
export async function revenueCategoryNames(c: Db): Promise<Record<string, [string, string, string]>> {
  const cats = (await getRule("REVENUE_CATEGORIES", [], today(), c))?.categories ?? {};
  return Object.fromEntries(Object.entries(cats).map(([k, v]: [string, any]) => [k, [v.name_en, v.name_ar, v.name_fr]]));
}

/**
 * Name of a summary code. Expenditure codes follow the GFSM 2014 economic classification; revenue codes follow
 * the national chart, whose categories are named by rule (the national revenue codes are not GFSM codes).
 */
export function summaryName(code: string, revCats: Record<string, [string, string, string]> = {}): [string, string, string] {
  const [p, rest] = code.split(":");
  if (!rest) return GROUPS[p] ?? [p, p, p];
  if (p === "REV" && revCats[rest]) return revCats[rest];
  const g = p === "EXP" ? gfsCode(rest) : null;
  if (g) return [g.en, g.ar, g.fr];
  return [`${(GROUPS[p] ?? [p])[0]} ${rest}`, `${(GROUPS[p] ?? [p, p])[1]} ${rest}`, `${(GROUPS[p] ?? [p, p, p])[2]} ${rest}`];
}

/** The Ministry adds an account for manual entries (e.g. staff advances, suspense). */
export async function addAccount(u: AuthUser, input: { code: string; class: Class; nameEn: string; nameAr: string; nameFr: string }) {
  if (!["ACCOUNTANT", "ADMIN"].includes(u.role)) throw forbidden();
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2,5}:[A-Z0-9:_-]{1,40}$/.test(code)) throw badRequest("ledger.invalid_code");
  if (!CLASSES.includes(input.class)) throw badRequest("ledger.invalid_class");
  const implied = classOf(code);
  if (implied && implied !== input.class) throw badRequest("ledger.class_mismatch", { prefix: code.split(":")[0], class: implied });
  if (!input.nameEn?.trim() || !input.nameAr?.trim() || !input.nameFr?.trim()) throw badRequest("ledger.names_required");
  return tx(async c => {
    if ((await c.query("SELECT 1 FROM gl_accounts WHERE code = $1", [code])).rows[0]) throw conflict("ledger.account_exists");
    await c.query("INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5)", [code, input.class, input.nameEn.trim(), input.nameAr.trim(), input.nameFr.trim()]);
    await audit(c, { actor: u.username, action: "ledger.account_add", entity: "gl_account", entityId: code, data: { class: input.class } });
    return { code };
  });
}

/* ---------------- Periods ---------------- */

/** Totals of a period: entries value-dated in it (adjustment periods: entries posted in them). */
async function periodTotals(c: Db, p: Period) {
  return (await c.query(p.adjustment
    ? "SELECT COALESCE(SUM(debit),0)::float8 AS debits, COALESCE(SUM(credit),0)::float8 AS credits, count(*)::int AS entries FROM ledger_entries WHERE gl_period = $1"
    : "SELECT COALESCE(SUM(debit),0)::float8 AS debits, COALESCE(SUM(credit),0)::float8 AS credits, count(*)::int AS entries FROM ledger_entries WHERE value_date BETWEEN $1 AND $2 AND gl_period IS NULL AND source <> 'year_end'",
    p.adjustment ? [p.key] : [p.start, p.end])).rows[0];
}
async function pendingIn(c: Db, p: Period) {
  return (await c.query(p.adjustment
    ? "SELECT ref FROM journal_vouchers WHERE status = 'SUBMITTED' AND adjustment AND extract(year FROM value_date) = $1"
    : "SELECT ref FROM journal_vouchers WHERE status = 'SUBMITTED' AND NOT adjustment AND value_date BETWEEN $1 AND $2",
    p.adjustment ? [Number(p.key.slice(0, 4))] : [p.start, p.end])).rows.map((r: any) => r.ref);
}

/** Periods from the first year with entries to the current one, newest first (calendar periods, or months). */
export async function listPeriods(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db(), t = today();
  const first = Number(((await c.query("SELECT min(value_date)::text AS d FROM ledger_entries")).rows[0].d ?? t).slice(0, 4));
  const closed = new Map((await c.query("SELECT period, closed_at, debits::float8 AS debits, u.username AS closed_by FROM gl_periods p JOIN users u ON u.id = p.closed_by")).rows.map((r: any) => [r.period, r]));
  const yearsClosed = new Set((await c.query("SELECT year FROM gl_years")).rows.map((r: any) => r.year));
  const out: any[] = [];
  for (let y = first; y <= Number(t.slice(0, 4)); y++) {
    const { periods } = await periodsOf(c, y);
    for (const p of periods) {
      if (p.start > t) continue;
      if (p.adjustment && !closed.has(p.key) && yearsClosed.has(y)) continue;
      const tot = await periodTotals(c, p);
      if (p.adjustment && !tot.entries && !closed.has(p.key)) continue;
      out.push({ period: p.key, name: p.name, start: p.start, end: p.end, adjustment: p.adjustment, status: closed.has(p.key) ? "CLOSED" : "OPEN",
        current: !p.adjustment && t >= p.start && t <= p.end!, ...tot, pendingVouchers: (await pendingIn(c, p)).length, closed: closed.get(p.key) ?? null });
    }
  }
  return out.sort((a, b) => (b.adjustment ? `${b.period.slice(0, 4)}-12-31~` : b.start).localeCompare(a.adjustment ? `${a.period.slice(0, 4)}-12-31~` : a.start));
}

export async function closePeriod(u: AuthUser, period: string) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  if (!/^\d{4}-(\d{2}|P\d{2,3}|ADJ)$/.test(period ?? "")) throw badRequest("ledger.invalid_period");
  return tx(async c => {
    await c.query("LOCK TABLE gl_periods IN EXCLUSIVE MODE");
    const year = Number(period.slice(0, 4));
    const { periods } = await periodsOf(c, year);
    const p = periods.find(x => x.key === period);
    if (!p) throw badRequest("ledger.invalid_period");
    if (p.adjustment ? today() <= `${year}-12-31` : p.end! >= today()) throw badRequest("ledger.period_not_ended");
    if ((await c.query("SELECT 1 FROM gl_periods WHERE period = $1", [period])).rows[0]) throw conflict("ledger.period_closed", { period });
    // every earlier period with entries must be closed first
    const closed = new Set((await c.query("SELECT period FROM gl_periods")).rows.map((r: any) => r.period));
    const firstY = Number(((await c.query("SELECT min(value_date)::text AS d FROM ledger_entries")).rows[0].d ?? today()).slice(0, 4));
    for (let y = firstY; y <= year; y++) {
      for (const q of (await periodsOf(c, y)).periods) {
        const earlier = y < year ? !q.adjustment : (p.adjustment ? !q.adjustment : !q.adjustment && q.start < p.start);
        if (!earlier || closed.has(q.key)) continue;
        if ((await periodTotals(c, q)).entries > 0) throw conflict("ledger.earlier_period_open", { period: q.key });
      }
    }
    const pending = await pendingIn(c, p);
    if (pending.length) throw conflict("ledger.pending_vouchers", { refs: pending.join(", ") });
    const t = await periodTotals(c, p);
    if (money(t.debits) !== money(t.credits)) throw conflict("ledger.period_unbalanced", { debits: t.debits, credits: t.credits });
    return insertPeriodClose(c, u, period, t.debits, t.credits);
  });
}

export async function insertPeriodClose(c: Db, u: AuthUser, period: string, debits: number, credits: number) {
  const sig = await signDecision(c, u.id, { type: "period_close", period, debits: money(debits).toFixed(2), credits: money(credits).toFixed(2) });
  await c.query("INSERT INTO gl_periods (period, closed_by, debits, credits, signature, signed_payload) VALUES ($1,$2,$3,$4,$5,$6)", [period, u.id, money(debits), money(credits), sig.signature, sig.payload]);
  await audit(c, { actor: u.username, action: "ledger.period_close", entity: "gl_period", entityId: period, data: { debits, credits, signature: sig.fingerprint } });
  return { period, status: "CLOSED", debits: money(debits), credits: money(credits) };
}

/* ---------------- Journal vouchers ---------------- */

type VLine = { account: string; debit?: number; credit?: number; memo?: string };

async function checkLines(c: Db, lines: VLine[], year: number) {
  if (!Array.isArray(lines) || lines.length < 2) throw badRequest("ledger.two_lines_needed");
  await syncChart(c);
  const errors: { row: number; code: string }[] = [];
  let d = 0, cr = 0;
  for (const [i, l] of lines.entries()) {
    const debit = Number(l.debit ?? 0), credit = Number(l.credit ?? 0);
    const acc = (await c.query("SELECT manual, active, retired_from FROM gl_accounts WHERE code = $1", [l.account])).rows[0];
    if (!acc) errors.push({ row: i + 1, code: "ledger.unknown_account" });
    else if (!acc.manual || !acc.active) errors.push({ row: i + 1, code: "ledger.account_not_manual" });
    else if (acc.retired_from !== null && year >= acc.retired_from) errors.push({ row: i + 1, code: "ledger.account_retired" });
    const ok = (n: number) => Number.isFinite(n) && n >= 0 && Math.round(n * 100) === n * 100;
    if (!ok(debit) || !ok(credit) || (debit > 0) === (credit > 0)) errors.push({ row: i + 1, code: "ledger.one_side" });
    d += debit; cr += credit;
  }
  if (errors.length) throw badRequest("ledger.invalid_lines", { errors });
  if (money(d) !== money(cr)) throw badRequest("ledger.unbalanced", { debits: money(d), credits: money(cr), difference: money(d - cr) });
  return money(d);
}

/**
 * An accountant prepares a voucher. An adjustment voucher (GS 1.1.2) is posted in the adjustment period of a
 * fiscal year that has ended but is not yet closed; it is value-dated the last day of that year.
 */
export async function createVoucher(u: AuthUser, input: { valueDate?: string; description: string; lines: VLine[]; adjustment?: boolean; year?: number }) {
  if (u.role !== "ACCOUNTANT") throw forbidden();
  const adjustment = input.adjustment === true;
  let valueDate = input.valueDate ?? "";
  if (adjustment) {
    const year = Number(input.year ?? valueDate.slice(0, 4));
    if (!Number.isInteger(year) || today() <= `${year}-12-31`) throw badRequest("ledger.adjustment_year_not_ended");
    valueDate = `${year}-12-31`;
  }
  if (!isDate(valueDate) || valueDate > today()) throw badRequest("ledger.invalid_value_date");
  if ((input.description ?? "").trim().length < 10) throw badRequest("ledger.description_required");
  return tx(async c => {
    const why = await closedReason(c, valueDate, adjustment);
    if (why) throw badRequest(why.code, why.params);
    const total = await checkLines(c, input.lines, Number(valueDate.slice(0, 4)));
    return insertVoucher(c, u, valueDate, input.description.trim(), input.lines, total, null, adjustment);
  });
}

async function insertVoucher(c: Db, u: AuthUser, valueDate: string, description: string, lines: VLine[], total: number, reverses: number | null, adjustment = false) {
  const seq = (await c.query("SELECT nextval('jv_ref_seq') AS n")).rows[0].n;
  const ref = `JV-${valueDate.slice(0, 4)}-${String(seq).padStart(5, "0")}`;
  const v = (await c.query("INSERT INTO journal_vouchers (ref, value_date, description, created_by, reverses, adjustment) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [ref, valueDate, description, u.id, reverses, adjustment])).rows[0];
  for (const l of lines) await c.query("INSERT INTO journal_voucher_lines (voucher_id, account, debit, credit, memo) VALUES ($1,$2,$3,$4,$5)",
    [v.id, l.account, money(l.debit ?? 0), money(l.credit ?? 0), l.memo?.trim() || null]);
  await audit(c, { actor: u.username, action: "ledger.voucher_submit", entity: "journal_voucher", entityId: v.id, data: { ref, valueDate, total, lines: lines.length, reverses } });
  await notify(c, { role: "TREASURY_HQ", key: "ledger.voucher_awaiting", params: { ref } });
  return { id: v.id, ref, status: "SUBMITTED", total, adjustment, valueDate };
}

/** A posted voucher is never edited: a reversing voucher (debits and credits swapped) goes through the same approval. */
export async function reverseVoucher(u: AuthUser, id: number, input: { valueDate?: string; reason: string }) {
  if (u.role !== "ACCOUNTANT") throw forbidden();
  const reason = (input.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("ledger.reason_required");
  const valueDate = input.valueDate ?? today();
  if (!isDate(valueDate) || valueDate > today()) throw badRequest("ledger.invalid_value_date");
  return tx(async c => {
    const v = (await c.query("SELECT * FROM journal_vouchers WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!v) throw notFound();
    if (v.status !== "POSTED") throw conflict("ledger.not_posted");
    if ((await c.query("SELECT 1 FROM journal_vouchers WHERE reverses = $1 AND status <> 'REJECTED'", [id])).rows[0]) throw conflict("ledger.already_reversed");
    const why = await closedReason(c, valueDate);
    if (why) throw badRequest(why.code, why.params);
    const lines = (await c.query("SELECT account, debit::float8 AS debit, credit::float8 AS credit FROM journal_voucher_lines WHERE voucher_id = $1 ORDER BY id", [id])).rows
      .map((l: any) => ({ account: l.account, debit: l.credit, credit: l.debit, memo: `Reversal of ${v.ref}` }));
    const total = money(lines.reduce((s: number, l: any) => s + l.debit, 0));
    return insertVoucher(c, u, valueDate, `Reversal of ${v.ref}: ${reason}`, lines, total, id);
  });
}

export async function decideVoucher(u: AuthUser, id: number, input: { decision: "post" | "reject"; reason?: string }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  if (!["post", "reject"].includes(input.decision)) throw badRequest("ledger.invalid_decision");
  const reason = (input.reason ?? "").trim();
  return tx(async c => {
    const v = (await c.query("SELECT *, value_date::text AS vd FROM journal_vouchers WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!v) throw notFound();
    if (v.status !== "SUBMITTED") throw conflict("ledger.already_decided");
    if (v.created_by === u.id) throw forbidden("document.segregation_of_duties");
    if (input.decision === "reject") {
      if (reason.length < 10) throw badRequest("ledger.reason_required");
      await c.query("UPDATE journal_vouchers SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.id, reason]);
      await audit(c, { actor: u.username, action: "ledger.voucher_reject", entity: "journal_voucher", entityId: id, data: { ref: v.ref, reason } });
      await notify(c, { userId: v.created_by, key: "ledger.voucher_rejected", params: { ref: v.ref } });
      return { status: "REJECTED" };
    }
    const why = await closedReason(c, v.vd, v.adjustment);
    if (why) throw conflict(why.code, why.params);
    const lines = (await c.query("SELECT account, debit::float8 AS debit, credit::float8 AS credit, memo FROM journal_voucher_lines WHERE voucher_id = $1 ORDER BY id", [id])).rows;
    const total = money(lines.reduce((s: number, l: any) => s + l.debit, 0));
    for (const l of lines) await c.query(
      "INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date, gl_period) VALUES ($1,$2,$3,$4,'journal_voucher',$1,$5,$6,$7)",
      [v.ref, l.account, l.debit, l.credit, l.memo ?? v.description, v.vd, v.adjustment ? `${v.vd.slice(0, 4)}-ADJ` : null]);
    const sig = await signDecision(c, u.id, { type: "journal_voucher", voucherId: id, ref: v.ref, valueDate: v.vd, total: total.toFixed(2), lines: lines.map((l: any) => `${l.account}:${l.debit.toFixed(2)}:${l.credit.toFixed(2)}`).join("|") });
    await c.query("UPDATE journal_vouchers SET status = 'POSTED', decided_by = $2, decided_at = now(), decision_reason = $3, signature = $4, signed_payload = $5 WHERE id = $1", [id, u.id, reason || null, sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "ledger.voucher_post", entity: "journal_voucher", entityId: id, data: { ref: v.ref, total, signature: sig.fingerprint } });
    await notify(c, { userId: v.created_by, key: "ledger.voucher_posted", params: { ref: v.ref } });
    return { status: "POSTED", total };
  });
}

export async function listVouchers(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const rows = (await db().query(
    `SELECT v.id, v.ref, v.value_date::text AS value_date, v.description, v.status, v.reverses, v.adjustment, v.created_at, v.decided_at, v.decision_reason,
            v.decided_by, v.signature, v.signed_payload, cu.username AS created_by_name, du.username AS decided_by_name, v.created_by,
            (SELECT SUM(debit)::float8 FROM journal_voucher_lines l WHERE l.voucher_id = v.id) AS total,
            (SELECT json_agg(json_build_object('account', l.account, 'debit', l.debit::float8, 'credit', l.credit::float8, 'memo', l.memo,
                     'name_en', g.name_en, 'name_ar', g.name_ar, 'name_fr', g.name_fr) ORDER BY l.id)
               FROM journal_voucher_lines l JOIN gl_accounts g ON g.code = l.account WHERE l.voucher_id = v.id) AS lines,
            (SELECT r.ref FROM journal_vouchers r WHERE r.reverses = v.id AND r.status <> 'REJECTED' LIMIT 1) AS reversed_by
       FROM journal_vouchers v JOIN users cu ON cu.id = v.created_by LEFT JOIN users du ON du.id = v.decided_by ORDER BY v.id DESC`)).rows;
  const out: any[] = [];
  for (const r of rows) {
    let signatureValid: boolean | null = null;
    if (r.signature) {
      const p = JSON.parse(r.signed_payload);
      const now = r.lines.map((l: any) => `${l.account}:${Number(l.debit).toFixed(2)}:${Number(l.credit).toFixed(2)}`).join("|");
      signatureValid = (await verifyDecision(db(), r.decided_by, r.signed_payload, r.signature)) && p.lines === now && p.total === Number(r.total).toFixed(2);
    }
    const { signature, signed_payload, decided_by, created_by, ...rest } = r;
    out.push({ ...rest, signed: !!signature, signatureValid,
      actions: r.status === "SUBMITTED" && u.role === "TREASURY_HQ" && created_by !== u.id ? ["post", "reject"]
        : r.status === "POSTED" && u.role === "ACCOUNTANT" && !r.reversed_by && !r.reverses ? ["reverse"] : [] });
  }
  return out;
}

/* ---------------- Reports ---------------- */

/** Trial balance between two value dates (inclusive): opening, period movements and closing per account. */
export async function trialBalance(u: AuthUser, from?: string, to?: string, level?: any) {
  if (!READERS.includes(u.role)) throw forbidden();
  const t = to && isDate(to) ? to : today();
  const f = from && isDate(from) ? from : `${t.slice(0, 4)}-01-01`;
  if (f > t) throw badRequest("ledger.invalid_range");
  await syncChart(db());
  const rows = (await db().query(
    `SELECT g.code, g.class, g.name_en, g.name_ar, g.name_fr,
            COALESCE(SUM(CASE WHEN l.value_date < $1 THEN l.debit - l.credit END), 0)::float8 AS opening,
            COALESCE(SUM(CASE WHEN l.value_date BETWEEN $1 AND $2 THEN l.debit END), 0)::float8 AS debits,
            COALESCE(SUM(CASE WHEN l.value_date BETWEEN $1 AND $2 THEN l.credit END), 0)::float8 AS credits
       FROM gl_accounts g LEFT JOIN ledger_entries l ON l.account = g.code AND l.value_date <= $2
      GROUP BY g.code HAVING COUNT(l.id) > 0
      ORDER BY array_position(ARRAY['ASSET','LIABILITY','NET_ASSETS','REVENUE','EXPENSE'], g.class), g.code`, [f, t])).rows
    .map((r: any) => ({ ...r, closing: money(r.opening + r.debits - r.credits) }));
  const sum = (k: string) => money(rows.reduce((s: number, r: any) => s + r[k], 0));
  const totals = { opening: sum("opening"), debits: sum("debits"), credits: sum("credits"), closing: sum("closing") };
  const lv = Number(level);
  if ([1, 2, 3].includes(lv)) {
    // entries to posting-level codes roll up to the summary levels (GS 1.1.2)
    const m = new Map<string, any>(), revCats = await revenueCategoryNames(db());
    for (const r of rows) {
      const code = summaryOf(r.code, lv), n = summaryName(code, revCats);
      const x = m.get(code) ?? { code, class: r.class, name_en: n[0], name_ar: n[1], name_fr: n[2], opening: 0, debits: 0, credits: 0, closing: 0, accounts: 0 };
      for (const k of ["opening", "debits", "credits", "closing"]) x[k] = money(x[k] + r[k]);
      x.accounts++; m.set(code, x);
    }
    return { from: f, to: t, level: lv, rows: [...m.values()], totals, balanced: totals.debits === totals.credits && totals.opening === 0 && totals.closing === 0 };
  }
  return { from: f, to: t, level: 0, rows, totals, balanced: totals.debits === totals.credits && totals.opening === 0 && totals.closing === 0 };
}

export async function accountEntries(u: AuthUser, account: string, from?: string, to?: string) {
  if (!READERS.includes(u.role)) throw forbidden();
  const t = to && isDate(to) ? to : today(), f = from && isDate(from) ? from : `${t.slice(0, 4)}-01-01`;
  const acc = (await db().query("SELECT code, class, name_en, name_ar, name_fr FROM gl_accounts WHERE code = $1", [account])).rows[0];
  if (!acc) throw notFound("ledger.unknown_account");
  const opening = (await db().query("SELECT COALESCE(SUM(debit - credit),0)::float8 AS b FROM ledger_entries WHERE account = $1 AND value_date < $2", [account, f])).rows[0].b;
  const entries = (await db().query(
    `SELECT id, value_date::text AS value_date, journal, source, source_ref, memo, debit::float8 AS debit, credit::float8 AS credit
       FROM ledger_entries WHERE account = $1 AND value_date BETWEEN $2 AND $3 ORDER BY value_date, id`, [account, f, t])).rows;
  let bal = opening;
  return { account: acc, from: f, to: t, opening, entries: entries.map((e: any) => ({ ...e, balance: (bal = money(bal + e.debit - e.credit)) })), closing: bal };
}
