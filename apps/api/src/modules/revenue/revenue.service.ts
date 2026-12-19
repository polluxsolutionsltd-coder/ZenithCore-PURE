/**
 * Revenue management (FP 3): collections from every source, posting, daily sharing between
 * central and governorate budgets, refunds, corrections, plans and reference data.
 *
 * Accounts (revenue control accounts, kept in the ledger):
 *   CASH_CONTROL      the collection account at the Central Bank (Dr on collection)
 *   SHARED_RECEIPTS   collected and awaiting sharing (Cr on collection, Dr when shared)
 *   SHARED_REFUNDS    refunds awaiting sharing
 *   INTER_SETTLEMENT  amounts owed to each governorate (GOV:<gov>:<code>)
 *   TSA_REGIONAL      revenue deposited directly in the TSA (foreign currency advices)
 *   INCORRECT         payment orders sent to a wrong account – never revenue
 */
import crypto from "node:crypto";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { getRule } from "../rules/rules.service.js";
import { fxRate } from "../currency/currency.service.js";

export const OFFICERS = ["REVENUE_OFFICER", "ADMIN"];
export const VIEWERS = ["REVENUE_OFFICER", "TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "ACCOUNTANT"];
const r2 = (n: number) => Math.round(n * 100) / 100;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const today = () => new Date().toISOString().slice(0, 10);
const money = (n: any) => typeof n === "number" ? n : Number(String(n ?? "").replace(/,/g, ""));

/** Ledger account of a revenue control account. */
export async function acct(c: Db, code: string): Promise<string> {
  const r = (await c.query("SELECT account FROM revenue_control_accounts WHERE code = $1", [code])).rows[0];
  if (!r) throw conflict("revenue.control_account_missing", { code });
  return r.account;
}
async function post(c: Db, journal: string, lines: { account: string; debit?: number; credit?: number }[], source: string, ref: string, memo: string) {
  const d = r2(lines.reduce((s, l) => s + (l.debit ?? 0), 0)), k = r2(lines.reduce((s, l) => s + (l.credit ?? 0), 0));
  if (d !== k) throw new Error(`unbalanced revenue journal ${journal}: ${d} / ${k}`);
  for (const l of lines) {
    if (l.debit && r2(l.debit) !== 0) await c.query("INSERT INTO ledger_entries (journal, account, debit, source, source_ref, memo) VALUES ($1,$2,$3,$4,$5,$6)", [journal, l.account, r2(l.debit), source, ref, memo]);
    if (l.credit && r2(l.credit) !== 0) await c.query("INSERT INTO ledger_entries (journal, account, credit, source, source_ref, memo) VALUES ($1,$2,$3,$4,$5,$6)", [journal, l.account, r2(l.credit), source, ref, memo]);
  }
}
async function codeOf(c: Db, code: string) {
  const r = (await c.query("SELECT * FROM revenue_codes WHERE code = $1 AND active", [code])).rows[0];
  if (!r) throw badRequest("revenue.unknown_code", { code });
  return r;
}
async function unclassifiedCode(c: Db) {
  const r = (await c.query("SELECT code FROM revenue_codes WHERE unclassified LIMIT 1")).rows[0];
  if (!r) throw conflict("revenue.no_unclassified_code");
  return r.code as string;
}
const initialStatus = (code: any) => code.unclassified ? "PENDING" : code.sharing === "MANUAL" ? "MANUAL" : "PENDING";

/* ---------------- electronic payment orders ---------------- */

interface PO { poNumber: string; bankRef: string; valueDate: string; payerName: string; payerTin?: string; payerBank: string; payerAccount: string;
  recipientBank: string; recipientAccount: string; revenueCode: string; governorate: string; taxOffice?: string; amount: number }

const PO_COLS = ["po_number", "bank_ref", "value_date", "payer_name", "payer_tin", "payer_bank", "payer_account", "recipient_bank", "recipient_account", "revenue_code", "governorate", "tax_office", "amount"];

/** The bank file: a header line `#BANK,<bank>,<date>,<records>,<total>`, the column names, then one payment order per line. */
export function parsePoFile(text: string) {
  const lines = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const head = lines.shift()?.split(",") ?? [];
  if (head[0] !== "#BANK" || head.length !== 5) throw badRequest("revenue.bad_file_header");
  const cols = (lines.shift() ?? "").split(",").map(s => s.trim().toLowerCase());
  if (PO_COLS.some((c, i) => cols[i] !== c)) throw badRequest("revenue.bad_file_columns", { expected: PO_COLS.join(",") });
  const orders: PO[] = lines.map(l => {
    const v = l.split(",").map(s => s.trim());
    return { poNumber: v[0], bankRef: v[1], valueDate: v[2], payerName: v[3], payerTin: v[4] || undefined, payerBank: v[5], payerAccount: v[6], recipientBank: v[7],
      recipientAccount: v[8], revenueCode: v[9], governorate: v[10], taxOffice: v[11] || undefined, amount: money(v[12]) };
  });
  return { bankCode: head[1], fileDate: head[2], records: Number(head[3]), total: money(head[4]), orders };
}

/**
 * Imports a day's payment orders from a bank (file uploaded by the treasury = DIRECT, or sent
 * by the payment system through the partner API = PAYMENT_SYSTEM). The whole file is refused
 * if its control totals do not match, a line is invalid, a payment order was already imported,
 * or the same file was imported before.
 */
export async function importPaymentOrders(actor: string, input: { bankCode: string; fileDate: string; records: number; total: number; orders: PO[]; fileName?: string; raw: string },
                                          source: "DIRECT" | "PAYMENT_SYSTEM", correlationId?: string) {
  const i = input;
  if (!Array.isArray(i.orders) || !i.orders.length) throw badRequest("revenue.empty_file");
  if (!isDate(i.fileDate)) throw badRequest("revenue.bad_file_header");
  if (i.orders.length !== i.records || r2(i.orders.reduce((s, o) => s + money(o.amount), 0)) !== r2(i.total)) throw badRequest("revenue.control_totals", { records: i.orders.length, total: r2(i.orders.reduce((s, o) => s + money(o.amount), 0)) });
  return tx(async c => {
    const bank = (await c.query("SELECT code FROM revenue_banks WHERE code = $1 AND active", [i.bankCode])).rows[0];
    if (!bank) throw badRequest("revenue.unknown_bank");
    const sha = crypto.createHash("sha256").update(i.raw).digest("hex");
    if ((await c.query("SELECT ref FROM revenue_po_files WHERE sha256 = $1", [sha])).rows.length) throw conflict("revenue.file_already_imported");
    const govs = new Set((await c.query("SELECT code FROM governorates")).rows.map(r => r.code));
    const offices = new Set((await c.query("SELECT code FROM tax_offices")).rows.map(r => r.code));
    const codes = new Map((await c.query("SELECT code, active FROM revenue_codes")).rows.map(r => [r.code, r.active]));
    const accounts = new Set((await c.query("SELECT id FROM bank_accounts WHERE active AND kind IN ('COLLECTION','TSA_MAIN','TSA_SUB')")).rows.map(r => r.id));
    const unc = await unclassifiedCode(c);
    const errors: any[] = [], seen = new Set<string>();
    i.orders.forEach((o, k) => {
      const row = k + 1, e = (field: string, error: string) => errors.push({ row, field, error });
      if (!/^[A-Za-z0-9-]{3,30}$/.test(o.poNumber ?? "")) e("po_number", "invalid");
      if (seen.has(o.poNumber)) e("po_number", "repeated_in_file"); seen.add(o.poNumber);
      if (!isDate(o.valueDate)) e("value_date", "invalid");
      if (!(o.amount > 0) || Math.round(o.amount * 100) !== o.amount * 100) e("amount", "invalid");
      if (!o.payerName || !o.payerBank || !o.payerAccount || !o.recipientBank || !o.recipientAccount || !o.bankRef) e("payer/recipient", "missing");
      if (!govs.has(o.governorate)) e("governorate", "unknown");
      if (o.taxOffice && !offices.has(o.taxOffice)) e("tax_office", "unknown");
    });
    if (errors.length) throw badRequest("revenue.file_rows_invalid", { errors: errors.slice(0, 50), count: errors.length });
    const dup = (await c.query("SELECT po_number FROM revenue_payment_orders WHERE bank_code = $1 AND po_number = ANY($2)", [bank.code, i.orders.map(o => o.poNumber)])).rows;
    if (dup.length) throw conflict("revenue.payment_order_already_imported", { poNumbers: dup.map(d => d.po_number).slice(0, 20) });
    const n = (await c.query("SELECT nextval('revenue_file_seq') AS n")).rows[0].n;
    const ref = `RPF-${i.fileDate.replace(/-/g, "")}-${bank.code}-${String(n).padStart(4, "0")}`;
    const f = (await c.query(
      `INSERT INTO revenue_po_files (ref, bank_code, source, file_date, file_name, sha256, records, total, imported_by, correlation_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [ref, bank.code, source, i.fileDate, i.fileName ?? null, sha, i.records, r2(i.total), actor, correlationId ?? null])).rows[0];
    const stats = { VALID: 0, UNCLASSIFIED: 0, INCORRECT_RECIPIENT: 0 } as Record<string, number>;
    for (const o of i.orders) {
      const known = codes.get(o.revenueCode) === true;
      const status = !accounts.has(o.recipientAccount) ? "INCORRECT_RECIPIENT" : known ? "VALID" : "UNCLASSIFIED";
      stats[status]++;
      await c.query(
        `INSERT INTO revenue_payment_orders (file_id, po_number, bank_ref, value_date, payer_name, payer_tin, payer_bank, payer_account, recipient_bank, recipient_account, revenue_code, given_code, governorate, tax_office, amount, bank_code, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [f.id, o.poNumber, o.bankRef, o.valueDate, o.payerName, o.payerTin ?? null, o.payerBank, o.payerAccount, o.recipientBank, o.recipientAccount,
         known ? o.revenueCode : unc, o.revenueCode, o.governorate, o.taxOffice ?? null, o.amount, bank.code, status]);
    }
    await audit(c, { actor, action: "revenue.file_import", entity: "revenue_po_file", entityId: f.id, data: { ref, bank: bank.code, source, records: i.records, total: i.total, ...stats, correlationId } });
    return { id: f.id, ref, records: i.records, total: r2(i.total), valid: stats.VALID, unclassified: stats.UNCLASSIFIED, incorrect: stats.INCORRECT_RECIPIENT };
  });
}

export async function uploadPaymentOrders(u: AuthUser, input: { text: string; fileName?: string }) {
  if (!OFFICERS.includes(u.role)) throw forbidden();
  const p = parsePoFile(input?.text);
  return importPaymentOrders(u.username, { ...p, fileName: input.fileName, raw: input.text }, "DIRECT");
}

/** Posts an imported file: Cash Control ← total; Shared Revenue – Receipts (or Incorrect Receipts). Once only. */
export async function postFile(u: AuthUser, id: number) {
  if (!OFFICERS.includes(u.role)) throw forbidden();
  return tx(async c => {
    const f = (await c.query("SELECT * FROM revenue_po_files WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!f) throw notFound();
    if (f.status !== "IMPORTED") throw conflict("revenue.file_already_posted");
    const pos = (await c.query("SELECT p.*, p.amount::float8 AS amount, c.sharing, c.unclassified FROM revenue_payment_orders p JOIN revenue_codes c ON c.code = p.revenue_code WHERE p.file_id = $1 ORDER BY p.id", [id])).rows;
    let revenue = 0, wrong = 0;
    for (const p of pos) {
      const status = p.status === "INCORRECT_RECIPIENT" ? "INCORRECT" : initialStatus(p);
      if (status === "INCORRECT") wrong += p.amount; else revenue += p.amount;
      await c.query(
        `INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, tax_office, bank_code, payer_tin, amount, share_status, created_by)
         VALUES ('PAYMENT_ORDER',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [`${p.bank_code}/${p.po_number}`, p.value_date, p.revenue_code, p.governorate, p.tax_office, p.bank_code, p.payer_tin, p.amount, status, u.username]);
    }
    await post(c, `RPP-${f.ref}`, [
      { account: await acct(c, "CASH_CONTROL"), debit: revenue + wrong },
      { account: await acct(c, "SHARED_RECEIPTS"), credit: revenue },
      { account: await acct(c, "INCORRECT"), credit: wrong },
    ], "revenue_po_file", f.ref, `Payment orders ${f.bank_code} ${new Date(f.file_date).toISOString().slice(0, 10)}`);
    await c.query("UPDATE revenue_po_files SET status = 'POSTED', posted_by = $2, posted_at = now() WHERE id = $1", [id, u.username]);
    await audit(c, { actor: u.username, action: "revenue.file_post", entity: "revenue_po_file", entityId: id, data: { ref: f.ref, revenue: r2(revenue), incorrect: r2(wrong) } });
    return { ok: true, status: "POSTED", revenue: r2(revenue), incorrect: r2(wrong) };
  });
}

export async function listFiles(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT f.id, f.ref, f.bank_code, b.name_en AS bank_en, b.name_ar AS bank_ar, b.name_fr AS bank_fr, f.source, f.file_date::text AS file_date, f.file_name, f.records, f.total::float8 AS total, f.status,
            f.imported_by, f.imported_at, f.posted_by, f.posted_at,
            (SELECT COUNT(*)::int FROM revenue_payment_orders p WHERE p.file_id = f.id AND p.status = 'UNCLASSIFIED') AS unclassified,
            (SELECT COUNT(*)::int FROM revenue_payment_orders p WHERE p.file_id = f.id AND p.status = 'INCORRECT_RECIPIENT') AS incorrect
       FROM revenue_po_files f JOIN revenue_banks b ON b.code = f.bank_code ORDER BY f.id DESC LIMIT 200`)).rows;
}

export async function fileOrders(u: AuthUser, id: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT p.id, p.po_number, p.bank_ref, p.value_date::text AS value_date, p.payer_name, p.payer_tin, p.payer_bank, p.payer_account, p.recipient_bank, p.recipient_account,
            p.revenue_code, p.given_code, p.governorate, p.tax_office, p.amount::float8 AS amount, p.status
       FROM revenue_payment_orders p WHERE p.file_id = $1 ORDER BY p.governorate, p.revenue_code, p.po_number`, [id])).rows;
}

/* ---------------- collector statements ---------------- */

/** A collector statement: validated line by line (collector, code, date), posted to Cash Control. */
export async function enterStatement(u: AuthUser, input: any) {
  if (!OFFICERS.includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (typeof i.statementNo !== "string" || !/^[A-Za-z0-9-]{1,30}$/.test(i.statementNo)) throw badRequest("revenue.statement_no_required");
  if (!isDate(i.statementDate) || i.statementDate > today()) throw badRequest("revenue.invalid_date");
  if (!Array.isArray(i.lines) || !i.lines.length) throw badRequest("revenue.statement_lines_required");
  return tx(async c => {
    const col = (await c.query("SELECT * FROM revenue_collectors WHERE collector_no = $1", [i.collectorNo])).rows[0];
    if (!col || !col.active) throw badRequest("revenue.unknown_collector");
    if (u.role === "REVENUE_OFFICER" && col.office_id !== u.orgId) throw forbidden();
    const lines: any[] = [];
    for (const [k, l] of i.lines.entries()) {
      const code = (await c.query("SELECT * FROM revenue_codes WHERE code = $1 AND active AND NOT unclassified", [l.revenueCode])).rows[0];
      if (!code) throw badRequest("revenue.unknown_code", { line: k + 1 });
      if (!isDate(l.collectedOn) || l.collectedOn > i.statementDate || l.collectedOn < new Date(col.appointed_on).toISOString().slice(0, 10)) throw badRequest("revenue.invalid_date", { line: k + 1 });
      const amount = money(l.amount);
      if (!(amount > 0) || Math.round(amount * 100) !== amount * 100) throw badRequest("receipt.invalid_amount", { line: k + 1 });
      if (!l.payerName || !l.receiptNo) throw badRequest("revenue.payer_and_receipt_required", { line: k + 1 });
      lines.push({ ...l, amount, code, method: l.method ?? "CASH" });
    }
    if ((await c.query("SELECT 1 FROM collector_statements WHERE collector_no = $1 AND statement_no = $2", [col.collector_no, i.statementNo])).rows.length) throw conflict("revenue.statement_exists");
    const total = r2(lines.reduce((s, l) => s + l.amount, 0));
    const n = (await c.query("SELECT nextval('collector_statement_seq') AS n")).rows[0].n;
    const ref = `CS-${String(n).padStart(6, "0")}`;
    const st = (await c.query("INSERT INTO collector_statements (ref, collector_no, statement_no, statement_date, total, entered_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [ref, col.collector_no, i.statementNo, i.statementDate, total, u.username])).rows[0];
    for (const [k, l] of lines.entries()) {
      await c.query("INSERT INTO collector_statement_lines (statement_id, line_no, revenue_code, collected_on, payer_name, payer_tin, receipt_no, amount, method) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [st.id, k + 1, l.code.code, l.collectedOn, l.payerName, l.payerTin ?? null, l.receiptNo, l.amount, l.method]);
      await c.query(
        `INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, collector_no, payer_tin, amount, share_status, created_by) VALUES ('COLLECTOR',$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [`${ref}/${k + 1}`, l.collectedOn, l.code.code, col.governorate, col.collector_no, l.payerTin ?? null, l.amount, initialStatus(l.code), u.username]);
    }
    await post(c, `RCS-${ref}`, [{ account: await acct(c, "CASH_CONTROL"), debit: total }, { account: await acct(c, "SHARED_RECEIPTS"), credit: total }],
      "collector_statement", ref, `Collector ${col.collector_no} statement ${i.statementNo}`);
    await audit(c, { actor: u.username, action: "revenue.collector_statement", entity: "collector_statement", entityId: st.id, data: { ref, collector: col.collector_no, statementNo: i.statementNo, total, lines: lines.length } });
    return { id: st.id, ref, total };
  });
}

/** The bank deposit slip for a statement: the banking check report compares it with the total. */
export async function confirmBanking(u: AuthUser, id: number, input: { amount: number; slip: string }) {
  if (!OFFICERS.includes(u.role)) throw forbidden();
  if (!(typeof input?.amount === "number" && input.amount >= 0) || typeof input.slip !== "string" || input.slip.trim().length < 3) throw badRequest("revenue.slip_required");
  return tx(async c => {
    const r = await c.query("UPDATE collector_statements SET banked_amount = $2, bank_slip = $3 WHERE id = $1 RETURNING ref, total::float8 AS total", [id, input.amount, input.slip.trim()]);
    if (!r.rows.length) throw notFound();
    await audit(c, { actor: u.username, action: "revenue.statement_banked", entity: "collector_statement", entityId: id, data: { ...input, total: r.rows[0].total } });
    return { ok: true, difference: r2(input.amount - r.rows[0].total) };
  });
}

export async function listStatements(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT s.id, s.ref, s.collector_no, k.name AS collector_name, s.statement_no, s.statement_date::text AS statement_date, s.total::float8 AS total, s.banked_amount::float8 AS banked_amount,
            s.bank_slip, s.entered_by, (SELECT COUNT(*)::int FROM collector_statement_lines l WHERE l.statement_id = s.id) AS lines
       FROM collector_statements s JOIN revenue_collectors k ON k.collector_no = s.collector_no ORDER BY s.id DESC LIMIT 200`)).rows;
}

/* ---------------- foreign currency advised by the Central Bank ---------------- */

export async function recordFxAdvice(u: AuthUser, input: any) {
  if (!["TREASURY_HQ", "REVENUE_OFFICER"].includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (typeof i.adviceRef !== "string" || i.adviceRef.trim().length < 4) throw badRequest("revenue.advice_ref_required");
  if (!isDate(i.valueDate) || i.valueDate > today()) throw badRequest("revenue.invalid_date");
  if (!(typeof i.foreignAmount === "number" && i.foreignAmount > 0) || typeof i.currency !== "string" || i.currency === "SYP") throw badRequest("revenue.invalid_fx");
  if (typeof i.payerName !== "string" || i.payerName.trim().length < 3) throw badRequest("receipt.payer_required");
  return tx(async c => {
    const code = await codeOf(c, i.revenueCode);
    if (!(await c.query("SELECT 1 FROM governorates WHERE code = $1", [i.governorate])).rows.length) throw badRequest("revenue.unknown_governorate");
    if ((await c.query("SELECT 1 FROM revenue_fx_advices WHERE advice_ref = $1", [i.adviceRef.trim()])).rows.length) throw conflict("revenue.advice_exists");
    const rate = await fxRate(i.currency, i.valueDate, c);
    const amount = r2(i.foreignAmount * rate);
    await c.query(`INSERT INTO revenue_fx_advices (advice_ref, value_date, currency, foreign_amount, rate, amount, revenue_code, governorate, payer_name, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [i.adviceRef.trim(), i.valueDate, i.currency, i.foreignAmount, rate, amount, code.code, i.governorate, i.payerName.trim(), u.username]);
    await c.query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, amount, share_status, note, created_by) VALUES ('FX_ADVICE',$1,$2,$3,$4,$5,$6,$7,$8)`,
      [i.adviceRef.trim(), i.valueDate, code.code, i.governorate, amount, initialStatus(code), `${i.foreignAmount} ${i.currency} at ${rate}`, u.username]);
    await post(c, `RFX-${i.adviceRef.trim()}`, [{ account: await acct(c, "TSA_REGIONAL"), debit: amount }, { account: await acct(c, "SHARED_RECEIPTS"), credit: amount }],
      "revenue_fx_advice", i.adviceRef.trim(), `${i.foreignAmount} ${i.currency} converted by the Central Bank at ${rate}`);
    await audit(c, { actor: u.username, action: "revenue.fx_advice", entity: "revenue_fx_advice", entityId: i.adviceRef.trim(), data: { ...i, rate, amount } });
    return { ok: true, rate, amount };
  });
}

/* ---------------- daily sharing ---------------- */

/** Share of the governorate for a code on a date: by budget, then the dated REVENUE_SHARING rule (default 0). */
export async function governorateShare(c: Db, code: any, date: string) {
  if (code.budget === "CENTRAL") return 0;
  if (code.budget === "LOCAL") return 1;
  return Number((await getRule("REVENUE_SHARING", [code.code], date, c))?.governorateShare ?? 0);
}

/**
 * The sharing run for everything collected up to a date and not yet shared: central revenue
 * and each governorate's share posted from Shared Revenue – Receipts (refunds from Shared
 * Revenue – Refunds). Unclassified receipts wait for their code, manual codes for a manual split.
 */
export async function runSharing(u: AuthUser, input: { upTo: string }) {
  if (!["TREASURY_HQ", "REVENUE_OFFICER"].includes(u.role)) throw forbidden();
  if (!isDate(input?.upTo) || input.upTo > today()) throw badRequest("revenue.invalid_date");
  return tx(async c => {
    const pending = (await c.query(
      `SELECT e.id, e.source, e.value_date::text AS value_date, e.governorate, e.amount::float8 AS amount, c.code, c.budget, c.sharing, c.unclassified
         FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
        WHERE e.share_status = 'PENDING' AND NOT c.unclassified AND e.value_date <= $1 ORDER BY e.id FOR UPDATE OF e`, [input.upTo])).rows;
    if (!pending.length) return { run: null, entries: 0 };
    const n = (await c.query("SELECT nextval('revenue_sharing_run_seq') AS n")).rows[0].n;
    const run = `RSR-${input.upTo.replace(/-/g, "")}-${String(n).padStart(4, "0")}`;
    const lines = new Map<string, { debit: number; credit: number }>();
    const add = (account: string, debit: number, credit: number) => { const l = lines.get(account) ?? { debit: 0, credit: 0 }; l.debit += debit; l.credit += credit; lines.set(account, l); };
    const receiptsAcct = await acct(c, "SHARED_RECEIPTS"), refundsAcct = await acct(c, "SHARED_REFUNDS");
    let central = 0, local = 0;
    for (const e of pending) {
      const share = e.governorate ? await governorateShare(c, e, e.value_date) : 0;
      const loc = r2(e.amount * share), cen = r2(e.amount - loc);
      central += cen; local += loc;
      const suspense = e.source === "REFUND" ? refundsAcct : receiptsAcct;
      if (e.amount > 0) { add(suspense, e.amount, 0); add(`REV:${e.code}`, 0, cen); if (loc) add(`GOV:${e.governorate}:${e.code}`, 0, loc); }
      else { add(suspense, 0, -e.amount); add(`REV:${e.code}`, -cen, 0); if (loc) add(`GOV:${e.governorate}:${e.code}`, -loc, 0); }
      await c.query("UPDATE revenue_entries SET central = $2, local = $3, share_status = 'SHARED', sharing_run = $4, shared_at = now() WHERE id = $1", [e.id, cen, loc, run]);
    }
    // net each account to one line
    await post(c, run, [...lines.entries()].map(([account, l]) => { const net = r2(l.debit - l.credit); return net > 0 ? { account, debit: net } : { account, credit: -net }; }),
      "revenue_sharing", run, `Revenue sharing up to ${input.upTo}`);
    // files whose payment orders are all shared (or never revenue)
    await c.query(`UPDATE revenue_po_files f SET status = 'SHARED' WHERE f.status = 'POSTED' AND NOT EXISTS (
                     SELECT 1 FROM revenue_entries e JOIN revenue_payment_orders p ON e.source = 'PAYMENT_ORDER' AND e.source_ref = p.bank_code || '/' || p.po_number
                      WHERE p.file_id = f.id AND e.share_status IN ('PENDING','MANUAL'))`);
    await audit(c, { actor: u.username, action: "revenue.sharing_run", entity: "revenue_sharing", entityId: run, data: { upTo: input.upTo, entries: pending.length, central: r2(central), local: r2(local) } });
    return { run, entries: pending.length, central: r2(central), local: r2(local) };
  });
}

/** Codes shared by hand: the officer sets each governorate amount; the rest is central. */
export async function shareManually(u: AuthUser, input: { entries: { id: number; local: number }[] }) {
  if (!["TREASURY_HQ"].includes(u.role)) throw forbidden();
  if (!Array.isArray(input?.entries) || !input.entries.length) throw badRequest("revenue.entries_required");
  return tx(async c => {
    const n = (await c.query("SELECT nextval('revenue_sharing_run_seq') AS n")).rows[0].n;
    const run = `RSM-${String(n).padStart(4, "0")}`;
    const out: any[] = [];
    for (const x of input.entries) {
      const e = (await c.query("SELECT e.*, e.amount::float8 AS amount FROM revenue_entries e WHERE e.id = $1 FOR UPDATE", [x.id])).rows[0];
      if (!e || e.share_status !== "MANUAL") throw conflict("revenue.not_manual", { id: x.id });
      const loc = r2(money(x.local));
      if (!(loc >= 0 && loc <= e.amount) || (!e.governorate && loc > 0)) throw badRequest("revenue.invalid_split", { id: x.id });
      const cen = r2(e.amount - loc);
      await post(c, `${run}-${e.id}`, [{ account: await acct(c, "SHARED_RECEIPTS"), debit: e.amount }, { account: `REV:${e.revenue_code}`, credit: cen }, { account: `GOV:${e.governorate}:${e.revenue_code}`, credit: loc }],
        "revenue_sharing", run, "Revenue shared manually");
      await c.query("UPDATE revenue_entries SET central = $2, local = $3, share_status = 'SHARED', sharing_run = $4, shared_at = now() WHERE id = $1", [e.id, cen, loc, run]);
      out.push({ id: e.id, central: cen, local: loc });
    }
    await audit(c, { actor: u.username, action: "revenue.manual_sharing", entity: "revenue_sharing", entityId: run, data: { entries: out } });
    return { run, entries: out };
  });
}

/* ---------------- corrections ---------------- */

/**
 * Moves an amount to the right revenue code: an unclassified receipt not yet shared is simply
 * classified; anything already shared is reversed on the old code and added on the new one,
 * both through the next sharing run.
 */
export async function reclassify(u: AuthUser, input: { entryId: number; revenueCode: string; reason: string }) {
  if (!OFFICERS.includes(u.role)) throw forbidden();
  if (typeof input?.reason !== "string" || input.reason.trim().length < 10) throw badRequest("revenue.reason_required");
  return tx(async c => {
    const e = (await c.query("SELECT e.*, e.amount::float8 AS amount FROM revenue_entries e WHERE e.id = $1 FOR UPDATE", [input.entryId])).rows[0];
    if (!e || e.amount <= 0 || !["PENDING", "SHARED", "MANUAL"].includes(e.share_status) || e.source === "RECLASSIFICATION") throw conflict("revenue.cannot_reclassify");
    const to = await codeOf(c, input.revenueCode);
    if (to.unclassified || to.code === e.revenue_code) throw badRequest("revenue.invalid_target_code");
    const ref = `${e.source_ref}→${to.code}`;
    if (e.share_status === "SHARED") await c.query(
      `INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, tax_office, bank_code, collector_no, payer_tin, amount, share_status, note, created_by)
       VALUES ('RECLASSIFICATION',$1,$2,$3,$4,$5,$6,$7,$8,$9,'PENDING',$10,$11)`,
      [ref, today(), e.revenue_code, e.governorate, e.tax_office, e.bank_code, e.collector_no, e.payer_tin, -e.amount, input.reason.trim(), u.username]);
    else await c.query("UPDATE revenue_entries SET share_status = 'NONE', note = $2 WHERE id = $1", [e.id, `Reclassified to ${to.code}: ${input.reason.trim()}`]);
    await c.query(
      `INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, tax_office, bank_code, collector_no, payer_tin, amount, share_status, note, created_by)
       VALUES ('RECLASSIFICATION',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [ref, e.share_status === "SHARED" ? today() : e.value_date, to.code, e.governorate, e.tax_office, e.bank_code, e.collector_no, e.payer_tin, e.amount, initialStatus(to), input.reason.trim(), u.username]);
    if (e.source === "PAYMENT_ORDER") await c.query("UPDATE revenue_payment_orders SET revenue_code = $3, status = CASE WHEN status = 'UNCLASSIFIED' THEN 'VALID' ELSE status END WHERE bank_code || '/' || po_number = $1 AND revenue_code = $2", [e.source_ref, e.revenue_code, to.code]);
    await audit(c, { actor: u.username, action: "revenue.reclassify", entity: "revenue_entry", entityId: e.id, data: { from: e.revenue_code, to: to.code, amount: e.amount, reason: input.reason.trim() } });
    return { ok: true, from: e.revenue_code, to: to.code };
  });
}

/** Moves collections from one tax office to another (analysis only: no effect on accounts or shares). */
export async function transferOffice(u: AuthUser, input: { entryId: number; taxOffice: string; reason: string }) {
  if (!OFFICERS.includes(u.role)) throw forbidden();
  if (typeof input?.reason !== "string" || input.reason.trim().length < 10) throw badRequest("revenue.reason_required");
  return tx(async c => {
    const e = (await c.query("SELECT e.*, e.amount::float8 AS amount FROM revenue_entries e WHERE e.id = $1 FOR UPDATE", [input.entryId])).rows[0];
    if (!e || e.amount <= 0 || e.share_status === "INCORRECT") throw conflict("revenue.cannot_transfer");
    if (!(await c.query("SELECT 1 FROM tax_offices WHERE code = $1 AND active", [input.taxOffice])).rows.length || input.taxOffice === e.tax_office) throw badRequest("revenue.invalid_tax_office");
    const ref = `${e.source_ref}⇢${input.taxOffice}`;
    for (const [office, amount] of [[e.tax_office, -e.amount], [input.taxOffice, e.amount]] as const)
      await c.query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, tax_office, amount, share_status, note, created_by) VALUES ('OFFICE_TRANSFER',$1,$2,$3,$4,$5,$6,'NONE',$7,$8)`,
        [ref, today(), e.revenue_code, e.governorate, office, amount, input.reason.trim(), u.username]);
    await audit(c, { actor: u.username, action: "revenue.office_transfer", entity: "revenue_entry", entityId: e.id, data: { from: e.tax_office, to: input.taxOffice, amount: e.amount, reason: input.reason.trim() } });
    return { ok: true };
  });
}

/* ---------------- refunds ---------------- */

export async function requestRefund(u: AuthUser, input: any) {
  if (!OFFICERS.includes(u.role)) throw forbidden();
  const i = input ?? {};
  const amount = money(i.amount);
  if (!(amount > 0) || Math.round(amount * 100) !== amount * 100) throw badRequest("receipt.invalid_amount");
  if (typeof i.reason !== "string" || i.reason.trim().length < 10) throw badRequest("revenue.reason_required");
  if (typeof i.payerName !== "string" || i.payerName.trim().length < 3) throw badRequest("receipt.payer_required");
  return tx(async c => {
    const code = await codeOf(c, i.revenueCode);
    if (!(await c.query("SELECT 1 FROM governorates WHERE code = $1", [i.governorate])).rows.length) throw badRequest("revenue.unknown_governorate");
    // the original collection must exist and cover the refund
    const orig = (await c.query(
      `SELECT COALESCE(SUM(amount),0)::float8 AS paid FROM revenue_entries WHERE source_ref = $1 OR source_ref LIKE $1 || '/%'`, [String(i.originalRef ?? "")])).rows[0];
    const refunded = (await c.query("SELECT COALESCE(SUM(amount),0)::float8 AS n FROM revenue_refunds WHERE original_ref = $1 AND status IN ('REQUESTED','APPROVED')", [String(i.originalRef ?? "")])).rows[0].n;
    if (!(orig.paid > 0)) throw badRequest("revenue.original_not_found");
    if (r2(refunded + amount) > orig.paid) throw badRequest("revenue.refund_exceeds_original", { left: r2(orig.paid - refunded) });
    const n = (await c.query("SELECT nextval('revenue_refund_seq') AS n")).rows[0].n;
    const ref = `RF-${String(n).padStart(6, "0")}`;
    const r = (await c.query(`INSERT INTO revenue_refunds (ref, revenue_code, governorate, payer_name, payer_tin, amount, original_ref, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [ref, code.code, i.governorate, i.payerName.trim(), i.payerTin || null, amount, i.originalRef, i.reason.trim(), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "revenue.refund_request", entity: "revenue_refund", entityId: r.id, data: { ref, ...i } });
    await notify(c, { role: "TREASURY_HQ", key: "revenue.refund_to_approve", params: { ref } });
    return { id: r.id, ref };
  });
}

/** Treasury HQ approves (never the requester): posted to Shared Revenue – Refunds, deducted in the next sharing run. */
export async function decideRefund(u: AuthUser, id: number, input: { decision: "approve" | "reject"; reason?: string }) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  if (!["approve", "reject"].includes(input?.decision)) throw badRequest("request.invalid_decision");
  return tx(async c => {
    const f = (await c.query("SELECT *, amount::float8 AS amount FROM revenue_refunds WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!f) throw notFound();
    if (f.status !== "REQUESTED") throw conflict("revenue.refund_decided");
    if (f.requested_by === u.username) throw forbidden("document.segregation_of_duties");
    if (input.decision === "reject") {
      if (!input.reason || input.reason.trim().length < 10) throw badRequest("document.reason_required");
      await c.query("UPDATE revenue_refunds SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.username, input.reason.trim()]);
      await audit(c, { actor: u.username, action: "revenue.refund_reject", entity: "revenue_refund", entityId: id, data: { ref: f.ref, reason: input.reason.trim() } });
      return { status: "REJECTED" };
    }
    await c.query("UPDATE revenue_refunds SET status = 'APPROVED', decided_by = $2, decided_at = now() WHERE id = $1", [id, u.username]);
    await c.query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, payer_tin, amount, share_status, note, created_by) VALUES ('REFUND',$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [f.ref, today(), f.revenue_code, f.governorate, f.payer_tin, -f.amount, "PENDING", f.reason, u.username]);
    await post(c, `RRF-${f.ref}`, [{ account: await acct(c, "SHARED_REFUNDS"), debit: f.amount }, { account: await acct(c, "CASH_CONTROL"), credit: f.amount }],
      "revenue_refund", f.ref, `Refund to ${f.payer_name}`);
    await audit(c, { actor: u.username, action: "revenue.refund_approve", entity: "revenue_refund", entityId: id, data: { ref: f.ref, amount: f.amount } });
    return { status: "APPROVED" };
  });
}

export async function listRefunds(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT f.id, f.ref, f.revenue_code, f.governorate, f.payer_name, f.payer_tin, f.amount::float8 AS amount, f.original_ref, f.reason, f.status, f.requested_by, f.requested_at,
            f.decided_by, f.decision_reason FROM revenue_refunds f ORDER BY (f.status = 'REQUESTED') DESC, f.id DESC LIMIT 200`)).rows;
}

/** Collections waiting: unclassified (by tax office, for referral), manual codes, and anything not yet shared. */
export async function pending(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT e.id, e.source, e.source_ref, e.value_date::text AS value_date, e.revenue_code, c.name_en, c.name_ar, c.name_fr, c.unclassified, e.governorate, e.tax_office, e.bank_code, e.collector_no,
            e.amount::float8 AS amount, e.share_status, p.given_code, p.payer_name
       FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code
       LEFT JOIN revenue_payment_orders p ON e.source = 'PAYMENT_ORDER' AND p.bank_code || '/' || p.po_number = e.source_ref
      WHERE e.share_status IN ('PENDING','MANUAL') ORDER BY c.unclassified DESC, e.share_status, e.value_date, e.id LIMIT 1000`)).rows;
}

/** Year-end: what still keeps the year open (unposted files, unshared or unclassified collections, refunds not decided, statements not banked). */
export async function yearEndCheck(u: AuthUser, year: number) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  if (!Number.isInteger(year)) throw badRequest("revenue.invalid_year");
  const q = async (sql: string) => Number((await db().query(sql, [`${year}-01-01`, `${year}-12-31`])).rows[0].n);
  const checks = {
    filesNotPosted: await q("SELECT COUNT(*)::int AS n FROM revenue_po_files WHERE status = 'IMPORTED' AND file_date BETWEEN $1 AND $2"),
    notShared: await q("SELECT COUNT(*)::int AS n FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code WHERE e.share_status = 'PENDING' AND NOT c.unclassified AND e.value_date BETWEEN $1 AND $2"),
    unclassified: await q("SELECT COUNT(*)::int AS n FROM revenue_entries e JOIN revenue_codes c ON c.code = e.revenue_code WHERE e.share_status = 'PENDING' AND c.unclassified AND e.value_date BETWEEN $1 AND $2"),
    manual: await q("SELECT COUNT(*)::int AS n FROM revenue_entries WHERE share_status = 'MANUAL' AND value_date BETWEEN $1 AND $2"),
    refundsUndecided: await q("SELECT COUNT(*)::int AS n FROM revenue_refunds WHERE status = 'REQUESTED' AND requested_at::date BETWEEN $1 AND $2"),
    statementsNotBanked: await q("SELECT COUNT(*)::int AS n FROM collector_statements WHERE (banked_amount IS NULL OR banked_amount <> total) AND statement_date BETWEEN $1 AND $2"),
  };
  return { year, checks, complete: Object.values(checks).every(v => v === 0) };
}
