/**
 * IN 1.1.16: masking of personal and payroll data whenever production data is copied to a training,
 * testing or development database, and the audited access review of the backups.
 *
 * Masking replaces, in place on the COPY, every personal identifier – names, national numbers, dates and
 * places of birth, addresses, telephone numbers, e-mail addresses, mobile wallets, bank accounts and IBANs,
 * supplier tax numbers – with consistent pseudonyms: the same national number becomes the same masked
 * number in every table, so registry matching and payroll tests still work; masked IBANs keep valid check
 * digits. Amounts are kept (they are no longer linked to a person). The copy's audit, change and access
 * trails are emptied (they hold production's personal values; the database refuses this on production).
 * A verification then looks for any
 * original value left behind (a sample of values taken before masking) and for unmasked patterns, and the
 * run is recorded. It refuses to run on a database marked as production.
 *
 * Run: DATABASE_URL=<the copy> npm run mask -- --confirm <database name>
 */
import crypto from "node:crypto";
import { db, Db, tx } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { signDecision, verifyDecision } from "../esign/esign.service.js";
import { audit } from "../audit/audit.service.js";

type Col = { col: string; how: "name_en" | "name_ar" | "nid" | "date" | "text" | "phone" | "email" | "iban" | "account" | "null" };
/** What is masked: table → columns. The key column used for consistent names is the national number when there is one. */
export const PLAN: Record<string, { key?: string; cols: Col[] }> = {
  payroll_employees: { key: "national_id", cols: [{ col: "full_name_en", how: "name_en" }, { col: "full_name_ar", how: "name_ar" }, { col: "national_id", how: "nid" }, { col: "birth_date", how: "date" },
    { col: "birth_place", how: "text" }, { col: "address", how: "text" }, { col: "phone", how: "phone" }, { col: "email", how: "email" }, { col: "mobile_wallet", how: "phone" }, { col: "account_no", how: "account" }] },
  moad_registry: { key: "national_id", cols: [{ col: "full_name_en", how: "name_en" }, { col: "full_name_ar", how: "name_ar" }, { col: "national_id", how: "nid" }] },
  hr_candidates: { key: "national_id", cols: [{ col: "full_name_en", how: "name_en" }, { col: "full_name_ar", how: "name_ar" }, { col: "national_id", how: "nid" }, { col: "birth_date", how: "date" }, { col: "phone", how: "phone" }, { col: "email", how: "email" }] },
  pensioners: { key: "national_id", cols: [{ col: "name", how: "name_en" }, { col: "national_id", how: "nid" }, { col: "account_no", how: "account" }] },
  pension_cases: { key: "beneficiary_national_id", cols: [{ col: "beneficiary_name", how: "name_en" }, { col: "beneficiary_national_id", how: "nid" }, { col: "account_no", how: "account" }] },
  revenue_collectors: { key: "national_id", cols: [{ col: "name", how: "name_en" }, { col: "national_id", how: "nid" }] },
  taxpayers: { cols: [{ col: "name", how: "name_en" }] },
  suppliers: { cols: [{ col: "tax_id", how: "nid" }, { col: "iban", how: "iban" }, { col: "address", how: "text" }, { col: "mobile", how: "phone" }] },
  users: { cols: [{ col: "full_name_en", how: "name_en" }, { col: "full_name_ar", how: "name_ar" }, { col: "email", how: "null" }, { col: "mobile", how: "null" }] },
  fee_documents: { cols: [{ col: "holder_name", how: "name_en" }, { col: "phone", how: "phone" }, { col: "email", how: "email" }] },
  bio_appointments: { cols: [{ col: "phone", how: "phone" }] },
  payroll_transfers: { cols: [{ col: "beneficiary_iban", how: "iban" }] },
  pension_transfers: { cols: [{ col: "beneficiary_iban", how: "iban" }] },
  payment_orders: { cols: [{ col: "beneficiary_iban", how: "iban" }] },
  documents: { cols: [{ col: "supplier_iban", how: "iban" }] },
};

const FUNCS = [`
CREATE OR REPLACE FUNCTION pg_temp.zc_h(salt text, v text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT md5(salt || '|' || coalesce(v, '')) $$`, `
CREATE OR REPLACE FUNCTION pg_temp.zc_digits(h text, n int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT substr(string_agg(lpad((('x' || substr(h || h, i * 2 + 1, 2))::bit(8)::int % 10)::text, 1, '0'), ''), 1, n) FROM generate_series(0, n - 1) i $$`, `
CREATE OR REPLACE FUNCTION pg_temp.zc_iban(bban text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s text := bban || '2834' || '00'; r int := 0; i int;
BEGIN
  FOR i IN 1..length(s) LOOP r := (r * 10 + substr(s, i, 1)::int) % 97; END LOOP;
  RETURN 'SY' || lpad((98 - r)::text, 2, '0') || bban;
END $$`];

function expr(t: string, c: Col, key: string | undefined) {
  const k = key ? `coalesce(${key}::text, ${c.col}::text)` : `${c.col}::text`;
  const h = `pg_temp.zc_h($1, ${k})`;
  switch (c.how) {
    case "name_en": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE 'Person ' || upper(substr(${h}, 1, 6)) END`;
    case "name_ar": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE 'شخص ' || upper(substr(${h}, 1, 6)) END`;
    case "nid": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE '9' || pg_temp.zc_digits(pg_temp.zc_h($1, ${c.col}::text), greatest(length(${c.col}::text), 6) - 1) END`;
    case "date": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE make_date(extract(year FROM ${c.col})::int, 1 + (('x' || substr(${h}, 1, 2))::bit(8)::int % 12), 1 + (('x' || substr(${h}, 3, 2))::bit(8)::int % 28)) END`;
    case "text": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE 'Masked ' || substr(pg_temp.zc_h($1, ${c.col}::text), 1, 8) END`;
    case "phone": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE '+963 9' || pg_temp.zc_digits(pg_temp.zc_h($1, ${c.col}::text), 8) END`;
    case "email": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE 'masked.' || substr(pg_temp.zc_h($1, ${c.col}::text), 1, 10) || '@example.invalid' END`;
    case "account": return `CASE WHEN ${c.col} IS NULL THEN NULL ELSE pg_temp.zc_digits(pg_temp.zc_h($1, ${c.col}::text), greatest(length(${c.col}::text), 8)) END`;
    case "iban": return `CASE WHEN ${c.col} IS NULL OR ${c.col} = '' THEN ${c.col} ELSE pg_temp.zc_iban(pg_temp.zc_digits(pg_temp.zc_h($1, ${c.col}::text), 23)) END`;
    case "null": return "NULL";
  }
}

async function exists(c: Db, t: string, col: string) {
  return !!(await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2", [t, col])).rows[0];
}
export async function isProduction(c: Db = db()) {
  if (process.env.NODE_ENV === "production" || process.env.ZC_ENVIRONMENT === "production") return true;
  const r = (await c.query("SELECT value FROM system_state WHERE key = 'environment'")).rows[0];
  return r?.value === "production";
}

/** Masks the database this process is connected to. Refuses production; needs the database's name as confirmation. */
export async function maskDatabase(o: { confirm: string; runBy: string }) {
  const c = db();
  const dbName = (await c.query("SELECT current_database() AS d")).rows[0].d;
  if (await isProduction(c)) throw badRequest("masking.refused_production");
  if (o.confirm !== dbName) throw badRequest("masking.confirm_database", { database: dbName });
  const salt = crypto.randomBytes(16).toString("hex"); // never stored: the masking cannot be reversed
  // a sample of the original values, kept only in memory, to prove afterwards that none is left
  const sample: Record<string, string[]> = {};
  for (const [t, p] of Object.entries(PLAN)) for (const col of p.cols) {
    if (col.how === "null" || col.how === "date" || !(await exists(c, t, col.col))) continue;
    sample[`${t}.${col.col}`] = (await c.query(`SELECT ${col.col}::text AS v FROM ${t} WHERE ${col.col} IS NOT NULL AND ${col.col}::text <> '' ORDER BY random() LIMIT 50`)).rows.map((r: any) => r.v);
  }
  const tables: Record<string, number> = {};
  await tx(async t => {
    for (const f of FUNCS) await t.query(f);
    // the masking is itself recorded, not each masked value
    await t.query("SELECT set_config('zc.masking', 'on', true)");
    // the trails of production hold the personal values: the copy starts with empty trails
    await t.query("TRUNCATE audit_log, data_changes, access_log");
    for (const [name, p] of Object.entries(PLAN)) {
      const cols: Col[] = [];
      for (const col of p.cols) if (await exists(t, name, col.col)) cols.push(col);
      if (!cols.length) continue;
      const key = p.key && cols.some(x => x.col === p.key) ? p.key : undefined;
      const r = await t.query(`UPDATE ${name} SET ${cols.map(x => `${x.col} = ${expr(name, x, key)}`).join(", ")}`, [salt]);
      tables[name] = (r as any).rowCount ?? 0;
    }
  });
  const v = await verifyMasking(sample);
  const run = await tx(async t => {
    const r = (await t.query("INSERT INTO masking_runs (run_by, target, tables, verified, findings) VALUES ($1,$2,$3,$4,$5) RETURNING id, run_at",
      [o.runBy, dbName, JSON.stringify(tables), v.ok, JSON.stringify(v.findings)])).rows[0];
    await audit(t, { actor: o.runBy, action: "masking.run", entity: "database", entityId: dbName, data: { tables, verified: v.ok, findings: v.findings.length } });
    return r;
  });
  return { id: run.id, database: dbName, tables, verified: v.ok, findings: v.findings };
}

/** Looks for original values (from a sample) and for unmasked patterns. */
export async function verifyMasking(sample: Record<string, string[]> = {}) {
  const c = db();
  const findings: { check: string; table: string; column: string; count: number }[] = [];
  for (const [k, vals] of Object.entries(sample)) {
    if (!vals.length) continue;
    const [t, col] = k.split(".");
    const n = Number((await c.query(`SELECT COUNT(*)::int AS n FROM ${t} WHERE ${col}::text = ANY($1)`, [vals])).rows[0].n);
    if (n) findings.push({ check: "original_value_left", table: t, column: col, count: n });
  }
  for (const [t, p] of Object.entries(PLAN)) for (const col of p.cols) {
    if (!(await exists(c, t, col.col))) continue;
    const pattern = { name_en: `${col.col} IS NOT NULL AND ${col.col} NOT LIKE 'Person %'`, name_ar: `${col.col} IS NOT NULL AND ${col.col} NOT LIKE 'شخص %'`,
      email: `${col.col} IS NOT NULL AND ${col.col} NOT LIKE '%@example.invalid'`, text: `${col.col} IS NOT NULL AND ${col.col} NOT LIKE 'Masked %'`, null: `${col.col} IS NOT NULL` }[col.how as string];
    if (!pattern) continue;
    const n = Number((await c.query(`SELECT COUNT(*)::int AS n FROM ${t} WHERE ${pattern}`)).rows[0].n);
    if (n) findings.push({ check: "unmasked_pattern", table: t, column: col.col, count: n });
  }
  return { ok: findings.length === 0, findings };
}

/** For the security screen: the masking runs recorded in this database, and a check of its state now. */
export async function maskingStatus(u: AuthUser) {
  if (!["ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  const production = await isProduction();
  return { production, runs: (await db().query("SELECT * FROM masking_runs ORDER BY id DESC LIMIT 50")).rows,
    // on production nothing is expected to be masked; elsewhere the check shows whether the copy is clean
    check: production ? null : await verifyMasking(), plan: Object.fromEntries(Object.entries(PLAN).map(([t, p]) => [t, p.cols.map(x => x.col)])) };
}

/* ---------------- access reviews (backups; user accounts) ---------------- */

const REVIEW_EVERY_DAYS: Record<string, number> = { BACKUP: 90, USERS: 90 };
/** Who can reach the backups: recorded by the operators (storage accounts, key custodians), reviewed and signed. */
export async function listReviews(u: AuthUser) {
  if (!["ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  const rows = (await db().query(
    `SELECT r.id, r.scope, r.period, u.username AS reviewer, r.accounts, r.findings, r.next_due, r.signature, r.signed_payload, r.created_at
       FROM access_reviews r JOIN users u ON u.id = r.reviewer_id ORDER BY r.id DESC LIMIT 100`)).rows;
  const c = db();
  const out: any[] = [];
  for (const r of rows) {
    const reviewer = (await c.query("SELECT reviewer_id FROM access_reviews WHERE id = $1", [r.id])).rows[0].reviewer_id as number;
    out.push({ ...r, signatureValid: await verifyDecision(c, reviewer, r.signed_payload, r.signature) });
  }
  const due = Object.keys(REVIEW_EVERY_DAYS).map(scope => {
    const last = rows.find((r: any) => r.scope === scope);
    return { scope, lastPeriod: last?.period ?? null, nextDue: last?.next_due ?? new Date().toISOString().slice(0, 10), overdue: !last || new Date(last.next_due) < new Date() };
  });
  return { reviews: out, due };
}
export async function signReview(u: AuthUser, b: { scope?: string; period?: string; accounts?: { account: string; access: string; decision: string; note?: string }[]; findings?: string }) {
  if (u.role !== "AUDITOR" && u.role !== "ADMIN") throw forbidden();
  const scope = String(b?.scope ?? "");
  if (!REVIEW_EVERY_DAYS[scope]) throw badRequest("review.bad_scope");
  const period = String(b?.period ?? "");
  if (!/^\d{4}-(Q[1-4]|\d{2})$/.test(period)) throw badRequest("review.bad_period");
  const accounts = (b?.accounts ?? []).map(a => ({ account: String(a.account ?? "").trim(), access: String(a.access ?? "").trim(), decision: String(a.decision ?? ""), note: a.note ? String(a.note) : undefined }));
  if (!accounts.length || accounts.some(a => !a.account || !a.access || !["KEEP", "REVOKE"].includes(a.decision))) throw badRequest("review.accounts_required");
  const next = new Date(Date.now() + REVIEW_EVERY_DAYS[scope] * 86400e3).toISOString().slice(0, 10);
  return tx(async c => {
    const s = await signDecision(c, u.id, { type: "access_review", scope, period, accounts, findings: b?.findings ?? null, nextDue: next });
    const r = (await c.query("INSERT INTO access_reviews (scope, period, reviewer_id, accounts, findings, next_due, signature, signed_payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, next_due",
      [scope, period, u.id, JSON.stringify(accounts), b?.findings ?? null, next, s.signature, s.payload])).rows[0];
    await audit(c, { actor: u.username, action: "review.signed", entity: "access_review", entityId: r.id, data: { scope, period, revoke: accounts.filter(a => a.decision === "REVOKE").length } });
    return { id: r.id, nextDue: r.next_due, fingerprint: s.fingerprint };
  });
}
