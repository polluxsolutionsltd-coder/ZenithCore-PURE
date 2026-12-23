/**
 * Stage 7 (GS 1.2.1–1.2.5) – aggregated accounting data from the treasury systems in the regions.
 *
 * Where a governorate treasury does not yet transact in the central system, its own system sends a batch
 * for each day: the day's budgetary receipts and payments, receipts and payments of funds from chargeable
 * services, deposit accounts and postings to procedural control accounts, aggregated by budget
 * classification or account number, in two sections – CENTRAL (the central budget) and LOCAL (the
 * governorate's local budget).
 *
 *   record   posting date, classification or account, total debits and total credits for the day,
 *            year-to-date commitments, supporting document reference (and, for local budgets, the
 *            year-to-date warrants the region holds)
 *   control  per section: debit total, credit total, record count, SHA-256 of the records
 *   batch    SHA-256 over the header and both section hashes
 *
 * On receipt every check is made and the batch is VALID or REJECTED with its errors row by row. A valid
 * batch is posted by Treasury HQ: the CENTRAL section to the central ledger, the LOCAL section to the
 * governorate's local ledger. At the end of posting a report lists the expenditure accounts whose running
 * balance, or whose year-to-date commitments, exceed the year-to-date warrants. The batch control record
 * keeps the status, the date posted and the debits and credits posted to central and to local accounts.
 */
import crypto from "node:crypto";
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { parseCsv } from "../loaders/loaders.service.js";
import { syncChart } from "../ledger/ledger.service.js";
import { closedReason, today } from "./calendar.service.js";

const SECTIONS = ["CENTRAL", "LOCAL"] as const;
type Section = typeof SECTIONS[number];
type Rec = { date: string; code: string; debit: number; credit: number; ytdCommitments?: number | null; ytdWarrants?: number | null; docRef?: string };
type SectionIn = { control: { debits: number; credits: number; count: number; hash: string }; records: Rec[] };
type BatchIn = { governorate: string; batchNo: string; postingDate: string; hash: string; sections: Partial<Record<Section, SectionIn>> };
type Err = { section?: Section | null; line?: number; code: string; params?: any };

const money = (n: any) => Math.round(Number(n) * 100) / 100;
const f2 = (n: any) => money(n).toFixed(2);
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const sha = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const READERS = ["TREASURY_HQ", "ACCOUNTANT", "AUDITOR", "ADMIN", "REGIONAL_TREASURY"];

/** The canonical text of a section's records, one line each: date|code|debit|credit|ytdCommitments|ytdWarrants|docRef. */
export function sectionText(records: Rec[]) {
  return records.map(r => [r.date, r.code, f2(r.debit), f2(r.credit), r.ytdCommitments == null ? "" : f2(r.ytdCommitments), r.ytdWarrants == null ? "" : f2(r.ytdWarrants), r.docRef ?? ""].join("|")).join("\n");
}
export const sectionHash = (records: Rec[]) => sha(sectionText(records));
export const batchHash = (b: { governorate: string; batchNo: string; postingDate: string }, central: string, local: string) => sha([b.governorate, b.batchNo, b.postingDate, central, local].join("|"));

/** Seals a batch: control totals and hashes computed from its records (used by the sample and by tests). */
export function seal(b: { governorate: string; batchNo: string; postingDate: string; sections: Partial<Record<Section, Rec[]>> }): BatchIn {
  const sections: Partial<Record<Section, SectionIn>> = {};
  for (const s of SECTIONS) {
    const records = b.sections[s] ?? [];
    sections[s] = { records, control: { debits: money(records.reduce((x, r) => x + r.debit, 0)), credits: money(records.reduce((x, r) => x + r.credit, 0)), count: records.length, hash: sectionHash(records) } };
  }
  return { governorate: b.governorate, batchNo: b.batchNo, postingDate: b.postingDate, sections, hash: batchHash(b, sections.CENTRAL!.control.hash, sections.LOCAL!.control.hash) };
}

/** A batch as CSV: H,governorate,batchNo,date,hash · C,section,debits,credits,count,hash · R,section,date,code,debit,credit,ytdCommitments,ytdWarrants,docRef */
export function toCsv(b: BatchIn) {
  const lines = [`H,${b.governorate},${b.batchNo},${b.postingDate},${b.hash}`];
  for (const s of SECTIONS) {
    const x = b.sections[s]!;
    lines.push(`C,${s},${f2(x.control.debits)},${f2(x.control.credits)},${x.control.count},${x.control.hash}`);
    for (const r of x.records) lines.push(["R", s, r.date, r.code, f2(r.debit), f2(r.credit), r.ytdCommitments == null ? "" : f2(r.ytdCommitments), r.ytdWarrants == null ? "" : f2(r.ytdWarrants), r.docRef ?? ""].join(","));
  }
  return lines.join("\n") + "\n";
}

function fromCsv(text: string): BatchIn {
  const rows = parseCsv(text).filter(r => r.length && r.some(x => x.trim()));
  const h = rows.find(r => r[0] === "H");
  if (!h) throw badRequest("regional.header_missing");
  const b: BatchIn = { governorate: h[1]?.trim(), batchNo: h[2]?.trim(), postingDate: h[3]?.trim(), hash: h[4]?.trim(), sections: {} };
  for (const r of rows) {
    const s = r[1]?.trim() as Section;
    if (r[0] === "C") b.sections[s] = { control: { debits: Number(r[2]), credits: Number(r[3]), count: Number(r[4]), hash: r[5]?.trim() }, records: b.sections[s]?.records ?? [] };
    if (r[0] === "R") {
      b.sections[s] ??= { control: { debits: NaN, credits: NaN, count: NaN, hash: "" }, records: [] };
      b.sections[s]!.records.push({ date: r[2]?.trim(), code: r[3]?.trim(), debit: Number(r[4]), credit: Number(r[5]), ytdCommitments: r[6]?.trim() ? Number(r[6]) : null, ytdWarrants: r[7]?.trim() ? Number(r[7]) : null, docRef: r[8]?.trim() || undefined });
    }
  }
  return b;
}

async function governorateOf(c: Db, u: AuthUser): Promise<string | null> {
  return (await c.query("SELECT governorate FROM orgs WHERE id = $1", [u.orgId])).rows[0]?.governorate ?? null;
}

/** Ledger key of a classification or account number as sent; null when unknown. */
async function accountFor(c: Db, code: string): Promise<string | null> {
  if (code.includes(":")) {
    if ((await c.query("SELECT 1 FROM gl_accounts WHERE code = $1 AND active", [code])).rows[0]) return code;
    return null;
  }
  if (!/^\d{2,8}$/.test(code)) return null;
  if ((await c.query("SELECT 1 FROM revenue_codes WHERE code = $1", [code])).rows[0]) return `REV:${code}`;
  if ((await c.query("SELECT 1 FROM budget_lines WHERE economic = $1 LIMIT 1", [code])).rows[0]) return `EXP:${code}`;
  return null;
}

/** Every check before a batch may be posted (GS 1.2.3, 1.2.5). */
async function check(c: Db, b: BatchIn): Promise<{ errors: Err[]; mapped: Map<string, string | null> }> {
  const errors: Err[] = [];
  const mapped = new Map<string, string | null>();
  if (!(await c.query("SELECT 1 FROM orgs WHERE governorate = $1 LIMIT 1", [b.governorate])).rows[0]) errors.push({ code: "regional.unknown_governorate", params: { governorate: b.governorate } });
  if (!String(b.batchNo ?? "").trim()) errors.push({ code: "regional.batch_no_required" });
  if (!isDate(b.postingDate) || b.postingDate > today()) errors.push({ code: "regional.invalid_posting_date" });
  else {
    const why = await closedReason(c, b.postingDate);
    if (why) errors.push({ code: why.code, params: why.params });
  }
  await syncChart(c);
  for (const s of SECTIONS) {
    const x = b.sections?.[s];
    if (!x) { errors.push({ section: s, code: "regional.section_missing" }); continue; }
    const recs = Array.isArray(x.records) ? x.records : [];
    let d = 0, cr = 0;
    for (const [i, r] of recs.entries()) {
      const line = i + 1, ok = (n: any) => typeof n === "number" && Number.isFinite(n) && n >= 0 && Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
      if (r.date !== b.postingDate) errors.push({ section: s, line, code: "regional.date_mismatch", params: { date: r.date } });
      if (!ok(r.debit) || !ok(r.credit) || (r.debit === 0 && r.credit === 0)) errors.push({ section: s, line, code: "regional.invalid_amounts" });
      if (!r.docRef) errors.push({ section: s, line, code: "regional.doc_ref_required" });
      if (!mapped.has(r.code)) mapped.set(r.code, await accountFor(c, String(r.code ?? "")));
      const acc = mapped.get(r.code);
      if (!acc) errors.push({ section: s, line, code: "regional.unknown_code", params: { code: r.code } });
      else if (acc.startsWith("EXP:") && (r.ytdCommitments == null || !ok(r.ytdCommitments))) errors.push({ section: s, line, code: "regional.ytd_commitments_required" });
      d += Number(r.debit) || 0; cr += Number(r.credit) || 0;
    }
    if (recs.length !== Number(x.control?.count)) errors.push({ section: s, code: "regional.count_mismatch", params: { control: x.control?.count, records: recs.length } });
    if (money(d) !== money(x.control?.debits)) errors.push({ section: s, code: "regional.debit_total_mismatch", params: { control: x.control?.debits, records: money(d) } });
    if (money(cr) !== money(x.control?.credits)) errors.push({ section: s, code: "regional.credit_total_mismatch", params: { control: x.control?.credits, records: money(cr) } });
    if (money(x.control?.debits) !== money(x.control?.credits)) errors.push({ section: s, code: "regional.section_unbalanced", params: { debits: x.control?.debits, credits: x.control?.credits } });
    if (sectionHash(recs) !== x.control?.hash) errors.push({ section: s, code: "regional.section_hash_mismatch" });
  }
  if (b.sections?.CENTRAL && b.sections?.LOCAL && batchHash(b, b.sections.CENTRAL.control?.hash, b.sections.LOCAL.control?.hash) !== b.hash) errors.push({ code: "regional.batch_hash_mismatch" });
  return { errors, mapped };
}

/** Receives a batch (JSON, or CSV text in `csv`) from a regional treasury system (GS 1.2.1). */
export async function receiveBatch(u: AuthUser, body: any) {
  if (!["REGIONAL_TREASURY", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const b: BatchIn = typeof body?.csv === "string" ? fromCsv(body.csv) : body;
  if (!b || typeof b !== "object" || !b.governorate) throw badRequest("regional.header_missing");
  return tx(async c => {
    if (u.role === "REGIONAL_TREASURY" && (await governorateOf(c, u)) !== b.governorate) throw forbidden("regional.own_governorate_only");
    const prev = (await c.query("SELECT id, status FROM regional_batches WHERE governorate = $1 AND batch_no = $2 FOR UPDATE", [b.governorate, String(b.batchNo ?? "")])).rows[0];
    if (prev && prev.status !== "REJECTED") throw conflict("regional.duplicate_batch", { batchNo: b.batchNo });
    if (prev) await c.query("DELETE FROM regional_batches WHERE id = $1", [prev.id]);   // a rejected batch is sent again under its number
    const { errors, mapped } = await check(c, b);
    const status = errors.length ? "REJECTED" : "VALID";
    const ref = `RB-${b.governorate}-${String(b.postingDate).slice(0, 4)}-${String(b.batchNo).replace(/[^A-Za-z0-9-]/g, "").slice(0, 20)}`;
    const id = (await c.query(
      "INSERT INTO regional_batches (ref, governorate, batch_no, posting_date, hash, status, errors, received_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [ref, b.governorate, b.batchNo, isDate(b.postingDate) ? b.postingDate : today(), String(b.hash ?? ""), status, JSON.stringify(errors), u.id])).rows[0].id;
    for (const s of SECTIONS) {
      const x = b.sections?.[s];
      if (!x) continue;
      await c.query("INSERT INTO regional_batch_sections (batch_id, section, debit_total, credit_total, record_count, hash) VALUES ($1,$2,$3,$4,$5,$6)",
        [id, s, money(x.control?.debits) || 0, money(x.control?.credits) || 0, Number(x.control?.count) || 0, String(x.control?.hash ?? "")]);
      await insertRecords(c, id, s, (x.records ?? []).map((r, i) => ({ ...r, line: i + 1, account: mapped.get(r.code) ?? null })));
    }
    await audit(c, { actor: u.username, action: "regional.batch_receive", entity: "regional_batch", entityId: id, data: { ref, status, errors: errors.length, hash: b.hash } });
    if (status === "VALID") await notify(c, { role: "TREASURY_HQ", key: "regional.batch_received", params: { ref } });
    return { id, ref, status, errors };
  });
}

async function insertRecords(c: Db, id: number, s: Section, recs: (Rec & { line: number; account: string | null })[]) {
  // set-based, in chunks, so a large batch does not hold up online work
  for (let i = 0; i < recs.length; i += 500) {
    const chunk = recs.slice(i, i + 500), vals: any[] = [], ph: string[] = [];
    chunk.forEach((r, j) => {
      const k = j * 11;
      ph.push(`($${k + 1},$${k + 2},$${k + 3},$${k + 4},$${k + 5},$${k + 6},$${k + 7},$${k + 8},$${k + 9},$${k + 10},$${k + 11})`);
      vals.push(id, s, r.line, isDate(r.date) ? r.date : today(), String(r.code ?? ""), r.account, Number.isFinite(r.debit) ? r.debit : 0, Number.isFinite(r.credit) ? r.credit : 0, r.ytdCommitments ?? null, r.ytdWarrants ?? null, r.docRef ?? null);
    });
    await c.query(`INSERT INTO regional_batch_records (batch_id, section, line_no, posting_date, code, account, debit, credit, ytd_commitments, ytd_warrants, doc_ref) VALUES ${ph.join(",")}`, vals);
  }
}

/** Year-to-date warrants (releases; the allotment where releases are not controlled) of an economic code in a governorate. */
async function warrants(c: Db, governorate: string, economic: string, year: number) {
  return Number((await c.query(
    `SELECT COALESCE(SUM(CASE WHEN b.released IS NULL THEN b.allotment ELSE LEAST(b.released, b.allotment) END), 0)::float8 AS w
       FROM budget_lines b JOIN orgs o ON o.id = b.spending_unit_id
      WHERE b.year = $1 AND b.economic = $2 AND o.governorate = $3 AND b.currency = 'SYP'`, [year, economic, governorate])).rows[0].w);
}

/** Posts a valid batch to the central and local ledgers (GS 1.2.4, 1.2.5). Treasury HQ. */
export async function postBatch(u: AuthUser, id: number) {
  if (u.role !== "TREASURY_HQ") throw forbidden();
  return tx(async c => {
    const b = (await c.query("SELECT *, posting_date::text AS pd FROM regional_batches WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!b) throw notFound();
    if (b.status === "POSTED") throw conflict("regional.already_posted", { ref: b.ref });
    if (b.status !== "VALID") throw conflict("regional.batch_rejected", { ref: b.ref });
    const why = await closedReason(c, b.pd);
    if (why) throw conflict(why.code, why.params);
    const recs = (await c.query("SELECT section, line_no, account, debit::float8 AS debit, credit::float8 AS credit, ytd_commitments::float8 AS ytdc, ytd_warrants::float8 AS ytdw, doc_ref FROM regional_batch_records WHERE batch_id = $1 ORDER BY section, line_no", [id])).rows;
    const central = recs.filter((r: any) => r.section === "CENTRAL"), local = recs.filter((r: any) => r.section === "LOCAL");
    for (let i = 0; i < central.length; i += 500) {
      const chunk = central.slice(i, i + 500), vals: any[] = [], ph: string[] = [];
      chunk.forEach((r: any, j: number) => { const k = j * 6; ph.push(`($${k + 1},$${k + 2},$${k + 3},$${k + 4},'regional_batch',$${k + 1},$${k + 5},$${k + 6})`); vals.push(b.ref, r.account, r.debit, r.credit, `${b.governorate} ${r.doc_ref}`, b.pd); });
      await c.query(`INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ${ph.join(",")}`, vals);
    }
    for (let i = 0; i < local.length; i += 500) {
      const chunk = local.slice(i, i + 500), vals: any[] = [], ph: string[] = [];
      chunk.forEach((r: any, j: number) => { const k = j * 7; ph.push(`($${k + 1},$${k + 2},$${k + 3},$${k + 4},$${k + 5},$${k + 6},$${k + 7})`); vals.push(b.governorate, r.account, b.pd, r.debit, r.credit, id, r.doc_ref); });
      await c.query(`INSERT INTO local_ledger_entries (governorate, account, value_date, debit, credit, batch_id, doc_ref) VALUES ${ph.join(",")}`, vals);
    }
    // the report at the end of posting: expenditure accounts over their year-to-date warrants
    const year = Number(b.pd.slice(0, 4)), exceptions: any[] = [];
    for (const r of central.filter((x: any) => x.account?.startsWith("EXP:"))) {
      const economic = r.account.slice(4), w = await warrants(c, b.governorate, economic, year);
      const run = Number((await c.query(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0)::float8 AS b FROM ledger_entries l JOIN regional_batches rb ON rb.ref = l.journal
          WHERE l.source = 'regional_batch' AND rb.governorate = $1 AND l.account = $2 AND extract(year FROM l.value_date) = $3`, [b.governorate, r.account, year])).rows[0].b);
      if (run > w) exceptions.push({ section: "CENTRAL", line: r.line_no, account: r.account, check: "RUNNING_BALANCE", amount: money(run), warrants: money(w), excess: money(run - w) });
      if (r.ytdc != null && r.ytdc > w) exceptions.push({ section: "CENTRAL", line: r.line_no, account: r.account, check: "COMMITMENTS", amount: money(r.ytdc), warrants: money(w), excess: money(r.ytdc - w) });
    }
    for (const r of local.filter((x: any) => x.account?.startsWith("EXP:") && x.ytdw != null)) {
      const run = Number((await c.query("SELECT COALESCE(SUM(debit - credit), 0)::float8 AS b FROM local_ledger_entries WHERE governorate = $1 AND account = $2 AND extract(year FROM value_date) = $3", [b.governorate, r.account, year])).rows[0].b);
      if (run > r.ytdw) exceptions.push({ section: "LOCAL", line: r.line_no, account: r.account, check: "RUNNING_BALANCE", amount: money(run), warrants: money(r.ytdw), excess: money(run - r.ytdw) });
      if (r.ytdc != null && r.ytdc > r.ytdw) exceptions.push({ section: "LOCAL", line: r.line_no, account: r.account, check: "COMMITMENTS", amount: money(r.ytdc), warrants: money(r.ytdw), excess: money(r.ytdc - r.ytdw) });
    }
    const tot = (rs: any[], k: string) => money(rs.reduce((s: number, r: any) => s + r[k], 0));
    const t = { cd: tot(central, "debit"), cc: tot(central, "credit"), ld: tot(local, "debit"), lc: tot(local, "credit") };
    await c.query(`UPDATE regional_batches SET status = 'POSTED', posted_by = $2, posted_at = now(), central_debits = $3, central_credits = $4, local_debits = $5, local_credits = $6, exceptions = $7 WHERE id = $1`,
      [id, u.id, t.cd, t.cc, t.ld, t.lc, JSON.stringify(exceptions)]);
    await audit(c, { actor: u.username, action: "regional.batch_post", entity: "regional_batch", entityId: id, data: { ref: b.ref, ...t, exceptions: exceptions.length } });
    await notify(c, { userId: b.received_by, key: "regional.batch_posted", params: { ref: b.ref, n: exceptions.length } });
    return { id, ref: b.ref, status: "POSTED", central: { debits: t.cd, credits: t.cc }, local: { debits: t.ld, credits: t.lc }, exceptions };
  });
}

export async function listBatches(u: AuthUser, q: { governorate?: string; status?: string }) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const gov = u.role === "REGIONAL_TREASURY" ? await governorateOf(c, u) : q.governorate || null;
  return (await c.query(
    `SELECT b.id, b.ref, b.governorate, b.batch_no, b.posting_date::text AS posting_date, b.status, jsonb_array_length(b.errors) AS errors, b.received_at, ru.username AS received_by,
            b.posted_at, pu.username AS posted_by, b.central_debits::float8 AS central_debits, b.central_credits::float8 AS central_credits,
            b.local_debits::float8 AS local_debits, b.local_credits::float8 AS local_credits, COALESCE(jsonb_array_length(b.exceptions), 0) AS exceptions,
            (SELECT SUM(record_count)::int FROM regional_batch_sections s WHERE s.batch_id = b.id) AS records
       FROM regional_batches b JOIN users ru ON ru.id = b.received_by LEFT JOIN users pu ON pu.id = b.posted_by
      WHERE ($1::text IS NULL OR b.governorate = $1) AND ($2::text IS NULL OR b.status = $2) ORDER BY b.id DESC LIMIT 200`, [gov, q.status || null])).rows;
}

export async function getBatch(u: AuthUser, id: number) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const b = (await c.query("SELECT b.*, b.posting_date::text AS posting_date FROM regional_batches b WHERE b.id = $1", [id])).rows[0];
  if (!b) throw notFound();
  if (u.role === "REGIONAL_TREASURY" && b.governorate !== await governorateOf(c, u)) throw forbidden("regional.own_governorate_only");
  const sections = (await c.query("SELECT section, debit_total::float8 AS debits, credit_total::float8 AS credits, record_count AS count, hash FROM regional_batch_sections WHERE batch_id = $1 ORDER BY section", [id])).rows;
  const records = (await c.query(
    `SELECT r.section, r.line_no, r.posting_date::text AS date, r.code, r.account, r.debit::float8 AS debit, r.credit::float8 AS credit, r.ytd_commitments::float8 AS ytd_commitments,
            r.ytd_warrants::float8 AS ytd_warrants, r.doc_ref, g.name_en, g.name_ar, g.name_fr
       FROM regional_batch_records r LEFT JOIN gl_accounts g ON g.code = r.account WHERE r.batch_id = $1 ORDER BY r.section, r.line_no LIMIT 2000`, [id])).rows;
  const { signature, ...rest } = b;
  return { ...rest, sections, records, actions: b.status === "VALID" && u.role === "TREASURY_HQ" ? ["post"] : [] };
}

/** The local ledger of a governorate (local budget accounts), with balances. */
export async function localLedger(u: AuthUser, q: { governorate?: string; from?: string; to?: string }) {
  if (!READERS.includes(u.role)) throw forbidden();
  const c = db();
  const gov = u.role === "REGIONAL_TREASURY" ? await governorateOf(c, u) : q.governorate;
  if (!gov) throw badRequest("regional.governorate_required");
  const t = isDate(q.to) ? q.to! : today(), f = isDate(q.from) ? q.from! : `${t.slice(0, 4)}-01-01`;
  const rows = (await c.query(
    `SELECT l.account, g.class, g.name_en, g.name_ar, g.name_fr,
            COALESCE(SUM(CASE WHEN l.value_date < $2 THEN l.debit - l.credit END), 0)::float8 AS opening,
            COALESCE(SUM(CASE WHEN l.value_date >= $2 THEN l.debit END), 0)::float8 AS debits,
            COALESCE(SUM(CASE WHEN l.value_date >= $2 THEN l.credit END), 0)::float8 AS credits
       FROM local_ledger_entries l LEFT JOIN gl_accounts g ON g.code = l.account
      WHERE l.governorate = $1 AND l.value_date <= $3 GROUP BY l.account, g.class, g.name_en, g.name_ar, g.name_fr ORDER BY l.account`, [gov, f, t])).rows
    .map((r: any) => ({ ...r, closing: money(r.opening + r.debits - r.credits) }));
  return { governorate: gov, from: f, to: t, rows };
}

/** A SAMPLE batch for the user's governorate and a day, sealed, as CSV – for demonstrations and for suppliers of regional systems. */
export async function sampleBatch(u: AuthUser, q: { date?: string; governorate?: string; batchNo?: string }) {
  if (!["REGIONAL_TREASURY", "TREASURY_HQ"].includes(u.role)) throw forbidden();
  const c = db();
  const gov = u.role === "REGIONAL_TREASURY" ? (await governorateOf(c, u))! : q.governorate || "DAM";
  const date = isDate(q.date) ? q.date! : today();
  const batchNo = q.batchNo || `${date.replace(/-/g, "")}-01`;
  const cc = `CC:${gov}`;
  const central: Rec[] = [
    { date, code: "1401", debit: 0, credit: 4_250_000, docRef: `SAMPLE-RCPT-${gov}-001` },
    { date, code: "1201", debit: 0, credit: 1_800_000, docRef: `SAMPLE-RCPT-${gov}-002` },
    { date, code: "2221", debit: 2_400_000, credit: 0, ytdCommitments: 9_600_000, docRef: `SAMPLE-PV-${gov}-014` },
    { date, code: "2231", debit: 650_000, credit: 0, ytdCommitments: 1_900_000, docRef: `SAMPLE-PV-${gov}-015` },
    { date, code: "DEP:GOV-DEPOSITS", debit: 0, credit: 300_000, docRef: `SAMPLE-DEP-${gov}-003` },
    { date, code: cc, debit: 6_350_000, credit: 3_050_000, docRef: `SAMPLE-DAY-${gov}` },
  ];
  const local: Rec[] = [
    { date, code: "1501", debit: 0, credit: 420_000, docRef: `SAMPLE-LRCPT-${gov}-001` },
    { date, code: "2221", debit: 310_000, credit: 0, ytdCommitments: 900_000, ytdWarrants: 1_200_000, docRef: `SAMPLE-LPV-${gov}-007` },
    { date, code: cc, debit: 420_000, credit: 310_000, docRef: `SAMPLE-LDAY-${gov}` },
  ];
  return toCsv(seal({ governorate: gov, batchNo, postingDate: date, sections: { CENTRAL: central, LOCAL: local } }));
}

