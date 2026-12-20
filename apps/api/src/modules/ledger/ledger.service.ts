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

export const CLASSES = ["ASSET", "LIABILITY", "NET_ASSETS", "REVENUE", "EXPENSE"] as const;
type Class = typeof CLASSES[number];
const READERS = ["ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN"];
const money = (n: any) => Math.round(Number(n) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const periodOf = (d: string) => d.slice(0, 7);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));

/** Class of a posting key by its prefix (the chart may also list keys explicitly). */
export function classOf(key: string): Class | null {
  const p = key.split(":")[0];
  return ({ EXP: "EXPENSE", BANK: "ASSET", ADV: "ASSET", REC: "ASSET", FA: "ASSET", ACD: "ASSET", REV: "REVENUE", GOV: "LIABILITY", PAY: "LIABILITY", DEP: "LIABILITY", DEBT: "LIABILITY", LOAN: "ASSET", NET: "NET_ASSETS" } as Record<string, Class>)[p] ?? null;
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
    `SELECT g.code, g.class, g.name_en, g.name_ar, g.name_fr, g.manual, g.active,
            COALESCE((SELECT SUM(debit - credit) FROM ledger_entries l WHERE l.account = g.code), 0)::float8 AS balance
       FROM gl_accounts g ORDER BY array_position(ARRAY['ASSET','LIABILITY','NET_ASSETS','REVENUE','EXPENSE'], g.class), g.code`)).rows;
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

async function closedPeriods(c: Db): Promise<Set<string>> {
  return new Set((await c.query("SELECT period FROM gl_periods")).rows.map((r: any) => r.period));
}

export async function listPeriods(u: AuthUser) {
  if (!READERS.includes(u.role)) throw forbidden();
  const first = (await db().query("SELECT min(value_date)::text AS d FROM ledger_entries")).rows[0].d ?? today();
  const closed = new Map((await db().query("SELECT period, closed_at, debits::float8 AS debits, u.username AS closed_by FROM gl_periods p JOIN users u ON u.id = p.closed_by")).rows.map((r: any) => [r.period, r]));
  const out: any[] = [];
  const d = new Date(periodOf(first) + "-01T00:00:00Z"), end = periodOf(today());
  for (;;) {
    const p = d.toISOString().slice(0, 7);
    const t = (await db().query("SELECT COALESCE(SUM(debit),0)::float8 AS debits, COALESCE(SUM(credit),0)::float8 AS credits, count(*)::int AS entries FROM ledger_entries WHERE to_char(value_date,'YYYY-MM') = $1", [p])).rows[0];
    const pending = (await db().query("SELECT count(*)::int AS n FROM journal_vouchers WHERE status = 'SUBMITTED' AND to_char(value_date,'YYYY-MM') = $1", [p])).rows[0].n;
    out.push({ period: p, status: closed.has(p) ? "CLOSED" : "OPEN", current: p === end, ...t, pendingVouchers: pending, closed: closed.get(p) ?? null });
    if (p >= end) break;
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out.reverse();
}

export async function closePeriod(u: AuthUser, period: string) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  if (!/^\d{4}-\d{2}$/.test(period ?? "")) throw badRequest("ledger.invalid_period");
  if (period >= periodOf(today())) throw badRequest("ledger.period_not_ended");
  return tx(async c => {
    await c.query("LOCK TABLE gl_periods IN EXCLUSIVE MODE");
    const closed = await closedPeriods(c);
    if (closed.has(period)) throw conflict("ledger.period_closed", { period });
    const earlier = (await c.query("SELECT DISTINCT to_char(value_date,'YYYY-MM') AS p FROM ledger_entries WHERE to_char(value_date,'YYYY-MM') < $1 ORDER BY 1", [period])).rows
      .map((r: any) => r.p).filter((p: string) => !closed.has(p));
    if (earlier.length) throw conflict("ledger.earlier_period_open", { period: earlier[0] });
    const pending = (await c.query("SELECT ref FROM journal_vouchers WHERE status = 'SUBMITTED' AND to_char(value_date,'YYYY-MM') = $1", [period])).rows;
    if (pending.length) throw conflict("ledger.pending_vouchers", { refs: pending.map((r: any) => r.ref).join(", ") });
    const t = (await c.query("SELECT COALESCE(SUM(debit),0)::float8 AS d, COALESCE(SUM(credit),0)::float8 AS c FROM ledger_entries WHERE to_char(value_date,'YYYY-MM') = $1", [period])).rows[0];
    if (money(t.d) !== money(t.c)) throw conflict("ledger.period_unbalanced", { debits: t.d, credits: t.c });
    const sig = await signDecision(c, u.id, { type: "period_close", period, debits: money(t.d).toFixed(2), credits: money(t.c).toFixed(2) });
    await c.query("INSERT INTO gl_periods (period, closed_by, debits, credits, signature, signed_payload) VALUES ($1,$2,$3,$4,$5,$6)", [period, u.id, money(t.d), money(t.c), sig.signature, sig.payload]);
    await audit(c, { actor: u.username, action: "ledger.period_close", entity: "gl_period", entityId: period, data: { debits: t.d, credits: t.c, signature: sig.fingerprint } });
    return { period, status: "CLOSED", debits: money(t.d), credits: money(t.c) };
  });
}

/* ---------------- Journal vouchers ---------------- */

type VLine = { account: string; debit?: number; credit?: number; memo?: string };

async function checkLines(c: Db, lines: VLine[]) {
  if (!Array.isArray(lines) || lines.length < 2) throw badRequest("ledger.two_lines_needed");
  await syncChart(c);
  const errors: { row: number; code: string }[] = [];
  let d = 0, cr = 0;
  for (const [i, l] of lines.entries()) {
    const debit = Number(l.debit ?? 0), credit = Number(l.credit ?? 0);
    const acc = (await c.query("SELECT manual, active FROM gl_accounts WHERE code = $1", [l.account])).rows[0];
    if (!acc) errors.push({ row: i + 1, code: "ledger.unknown_account" });
    else if (!acc.manual || !acc.active) errors.push({ row: i + 1, code: "ledger.account_not_manual" });
    const ok = (n: number) => Number.isFinite(n) && n >= 0 && Math.round(n * 100) === n * 100;
    if (!ok(debit) || !ok(credit) || (debit > 0) === (credit > 0)) errors.push({ row: i + 1, code: "ledger.one_side" });
    d += debit; cr += credit;
  }
  if (errors.length) throw badRequest("ledger.invalid_lines", { errors });
  if (money(d) !== money(cr)) throw badRequest("ledger.unbalanced", { debits: money(d), credits: money(cr), difference: money(d - cr) });
  return money(d);
}

export async function createVoucher(u: AuthUser, input: { valueDate: string; description: string; lines: VLine[] }) {
  if (u.role !== "ACCOUNTANT") throw forbidden();
  if (!isDate(input.valueDate) || input.valueDate > today()) throw badRequest("ledger.invalid_value_date");
  if ((input.description ?? "").trim().length < 10) throw badRequest("ledger.description_required");
  return tx(async c => {
    if ((await closedPeriods(c)).has(periodOf(input.valueDate))) throw badRequest("ledger.period_closed", { period: periodOf(input.valueDate) });
    const total = await checkLines(c, input.lines);
    return insertVoucher(c, u, input.valueDate, input.description.trim(), input.lines, total, null);
  });
}

async function insertVoucher(c: Db, u: AuthUser, valueDate: string, description: string, lines: VLine[], total: number, reverses: number | null) {
  const seq = (await c.query("SELECT nextval('jv_ref_seq') AS n")).rows[0].n;
  const ref = `JV-${valueDate.slice(0, 4)}-${String(seq).padStart(5, "0")}`;
  const v = (await c.query("INSERT INTO journal_vouchers (ref, value_date, description, created_by, reverses) VALUES ($1,$2,$3,$4,$5) RETURNING id", [ref, valueDate, description, u.id, reverses])).rows[0];
  for (const l of lines) await c.query("INSERT INTO journal_voucher_lines (voucher_id, account, debit, credit, memo) VALUES ($1,$2,$3,$4,$5)",
    [v.id, l.account, money(l.debit ?? 0), money(l.credit ?? 0), l.memo?.trim() || null]);
  await audit(c, { actor: u.username, action: "ledger.voucher_submit", entity: "journal_voucher", entityId: v.id, data: { ref, valueDate, total, lines: lines.length, reverses } });
  await notify(c, { role: "TREASURY_HQ", key: "ledger.voucher_awaiting", params: { ref } });
  return { id: v.id, ref, status: "SUBMITTED", total };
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
    if ((await closedPeriods(c)).has(periodOf(valueDate))) throw badRequest("ledger.period_closed", { period: periodOf(valueDate) });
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
    if ((await closedPeriods(c)).has(periodOf(v.vd))) throw conflict("ledger.period_closed", { period: periodOf(v.vd) });
    const lines = (await c.query("SELECT account, debit::float8 AS debit, credit::float8 AS credit, memo FROM journal_voucher_lines WHERE voucher_id = $1 ORDER BY id", [id])).rows;
    const total = money(lines.reduce((s: number, l: any) => s + l.debit, 0));
    for (const l of lines) await c.query(
      "INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'journal_voucher',$1,$5,$6)",
      [v.ref, l.account, l.debit, l.credit, l.memo ?? v.description, v.vd]);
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
    `SELECT v.id, v.ref, v.value_date::text AS value_date, v.description, v.status, v.reverses, v.created_at, v.decided_at, v.decision_reason,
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
export async function trialBalance(u: AuthUser, from?: string, to?: string) {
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
  return { from: f, to: t, rows, totals, balanced: totals.debits === totals.credits && totals.opening === 0 && totals.closing === 0 };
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
