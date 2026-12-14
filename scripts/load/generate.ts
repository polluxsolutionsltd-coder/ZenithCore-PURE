/**
 * National-scale synthetic dataset for load testing (never for demonstrations).
 *
 * Starts from the Syria demonstration seed, then adds, at SCALE=1:
 *   28 ministries with their financial controllers, 14 regional treasury offices,
 *   ~1,370 spending units, ~55,000 budget lines, ~3,000 users,
 *   1,200,000 payment requests over the year to date (about 5,000 per working day),
 *   their approvals, payment orders, ledger postings and notifications,
 *   a hash-chained audit trail of ~4.8 million entries,
 *   and 1,500,000 civil servants on the payroll with their MoAD registry records.
 * Every figure is synthetic. Volumes are assumptions stated in docs/performance.md.
 *
 * Usage: DATABASE_URL=postgresql://…/zenithcore_load SCALE=1 npx tsx scripts/load/generate.ts
 */
import pg from "pg";
import { seed } from "../../apps/api/src/db/seed.js";
import { closeDb } from "../../apps/api/src/db/index.js";
import { entryHash } from "../../apps/api/src/modules/audit/audit.service.js";

const SCALE = Number(process.env.SCALE ?? "1");
const URL = process.env.DATABASE_URL!;
if (!/load/.test(URL) && process.env.LOAD_FORCE !== "1") throw new Error("Refusing: DATABASE_URL must name a load-test database (…load…)");
const n = (x: number) => Math.max(1, Math.round(x * SCALE));
const DOCS = n(1_200_000), EMPLOYEES = n(1_500_000);
const YEAR = new Date().getFullYear();
const GOVS = ["DAM", "RDM", "ALE", "HMS", "HAM", "LAT", "TAR", "IDL", "RAQ", "DEZ", "HAS", "DAR", "SUW", "QUN"];
const t0 = Date.now();
const log = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s] ${s}`);

await seed({ password: process.env.SEED_PASSWORD ?? "Demo@2027" });
await closeDb();
log("demonstration seed loaded");

const c = new pg.Client({ connectionString: URL });
await c.connect();
const q = async (sql: string, vals: any[] = []) => (await c.query(sql, vals));
await q("SET synchronous_commit = off");

/* ---------- organisations ---------- */
const units = SCALE >= 0.5 ? { big: 10, small: 3 } : { big: 2, small: 1 };
const ministries = SCALE >= 0.5 ? 26 : 4;
await q(`INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr)
  SELECT 'RTO-' || g, 'REGIONAL_TREASURY', 'TRE-HQ', g, g || ' Regional Treasury Office', 'مكتب الخزينة ' || g, 'Trésorerie régionale ' || g
    FROM unnest($1::text[]) g WHERE NOT EXISTS (SELECT 1 FROM orgs WHERE id = 'RTO-' || g)`, [GOVS]);
await q(`INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr)
  SELECT 'MIN-L' || lpad(i::text, 2, '0'), 'MINISTRY', NULL, 'DAM', 'Ministry L' || i, 'وزارة ' || i, 'Ministère L' || i FROM generate_series(1, $1) i`, [ministries]);
await q(`INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr)
  SELECT 'FC-' || substr(id, 5), 'CONTROLLER', id, 'DAM', 'Financial Controller – ' || name_en, 'المراقب المالي – ' || name_ar, 'Contrôleur financier – ' || name_fr FROM orgs WHERE id LIKE 'MIN-L%'`);
// spending units: per ministry and governorate; health and education run many more units
await q(`INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr)
  SELECT 'SU-' || substr(m.id, 5) || '-' || g || '-' || lpad(k::text, 2, '0'), 'SPENDING_UNIT', m.id, g,
         m.name_en || ' unit ' || g || ' ' || k, 'وحدة إنفاق ' || g || ' ' || k, 'Unité ' || g || ' ' || k
    FROM orgs m CROSS JOIN unnest($1::text[]) g
    CROSS JOIN LATERAL generate_series(1, CASE WHEN m.id IN ('MIN-0203','MIN-0410') THEN $2::int ELSE $3::int END) k
   WHERE m.kind = 'MINISTRY'`, [GOVS, units.big, units.small]);
const suCount = Number((await q("SELECT count(*) FROM orgs WHERE kind = 'SPENDING_UNIT'")).rows[0].count);
log(`organisations: ${suCount} spending units, 14 regional treasuries`);

/* ---------- budget lines (40 per new unit) ---------- */
await q(`INSERT INTO budget_lines (id, year, ministry_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, allotment)
  SELECT su.id || '-' || e.code || '-P' || p, $1, su.parent_id, su.id, 'GEN', e.code, '07', 'P' || p,
         'Line ' || e.code || ' P' || p, 'بند ' || e.code, 'Ligne ' || e.code, 2000000000
    FROM orgs su CROSS JOIN (VALUES ('2111'),('2211'),('2221'),('2224'),('2231'),('3112'),('3121'),('2111')) e(code)
    CROSS JOIN generate_series(1, 5) p
   WHERE su.kind = 'SPENDING_UNIT' AND su.id LIKE 'SU-%-%-%' AND su.id ~ '^SU-[A-Z0-9]+-[A-Z]{3}-'
  ON CONFLICT DO NOTHING`, [YEAR]);
log(`budget lines: ${(await q("SELECT count(*) FROM budget_lines")).rows[0].count}`);

/* ---------- users (password as in the demonstration) ---------- */
const hash = (await q("SELECT password_hash FROM users WHERE username = 'su.health'")).rows[0].password_hash;
const addUsers = (sql: string) => q(`INSERT INTO users (username, password_hash, full_name_en, full_name_ar, role, org_id, lang, last_login_at) ${sql}`, [hash]);
await addUsers(`SELECT 'su.' || lower(substr(id, 4)) || '.' || k, $1, 'Accountant ' || id, 'محاسب', 'SPENDING_UNIT', id, 'ar', now() FROM orgs, generate_series(1, 2) k WHERE kind = 'SPENDING_UNIT' AND id ~ '^SU-[A-Z0-9]+-[A-Z]{3}-'`);
await addUsers(`SELECT 'min.' || lower(substr(id, 5)) || '.' || k, $1, 'Approver ' || id, 'مدقق', 'MINISTRY_APPROVER', id, 'ar', now() FROM orgs, generate_series(1, 3) k WHERE kind = 'MINISTRY'`);
await addUsers(`SELECT 'fc.' || lower(substr(id, 4)) || '.' || k, $1, 'Controller ' || id, 'مراقب', 'FIN_CONTROLLER', id, 'ar', now() FROM orgs, generate_series(1, 2) k WHERE kind = 'CONTROLLER'`);
await addUsers(`SELECT 'rto.' || lower(substr(id, 5)) || '.' || k, $1, 'Treasury ' || id, 'خزينة', 'REGIONAL_TREASURY', id, 'ar', now() FROM orgs, generate_series(1, 6) k WHERE kind = 'REGIONAL_TREASURY'`);
await addUsers(`SELECT 'hq.' || k, $1, 'Treasury HQ ' || k, 'الخزينة', 'TREASURY_HQ', 'TRE-HQ', 'ar', now() FROM generate_series(1, 20) k`);
log(`users: ${(await q("SELECT count(*) FROM users")).rows[0].count}`);

/* ---------- payment requests over the year to date ---------- */
// numbered lines with their unit, ministry, treasury office and a preparer
await q(`CREATE TEMP TABLE ln AS
  SELECT row_number() OVER (ORDER BY b.id) - 1 AS n, b.id, b.spending_unit_id AS su, b.ministry_id AS min, b.economic,
         (SELECT r.id FROM orgs r WHERE r.kind = 'REGIONAL_TREASURY' AND r.governorate = o.governorate LIMIT 1) AS rto,
         (SELECT u.id FROM users u WHERE u.org_id = b.spending_unit_id AND u.role = 'SPENDING_UNIT' ORDER BY u.id LIMIT 1) AS uid
    FROM budget_lines b JOIN orgs o ON o.id = b.spending_unit_id WHERE b.year = $1`, [YEAR]);
await q("DELETE FROM ln WHERE uid IS NULL OR rto IS NULL");
await q("CREATE TEMP TABLE ln2 AS SELECT row_number() OVER (ORDER BY n) - 1 AS n, id, su, min, economic, rto, uid FROM ln");
await q("CREATE UNIQUE INDEX ON ln2 (n)");
const lines = Number((await q("SELECT count(*) FROM ln2")).rows[0].count);
const start = new Date(`${YEAR}-01-02T06:00:00Z`).getTime(), span = Date.now() - 3 * 86_400_000 - start;
// status mix: most authorised and paid; a working day's worth in each approval step; some rejected
const BATCH = 200_000;
for (let from = 1; from <= DOCS; from += BATCH) {
  const to = Math.min(DOCS, from + BATCH - 1);
  await q(`INSERT INTO documents (ref, spending_unit_id, ministry_id, rto_id, budget_line_id, supplier_name, supplier_iban, description, amount, status, visa_required, created_by, created_at, updated_at, version, route)
    SELECT 'LT-' || lpad(g::text, 8, '0'), l.su, l.min, l.rto, l.id, 'Supplier ' || (g % 4000), 'SY' || lpad((g % 4000)::text, 24, '7'), 'Synthetic request ' || g,
           round((50000 + (g::bigint * 7919 % 9950000))::numeric, 2),
           CASE WHEN g % 100 < 4 THEN 'REJECTED' WHEN g > $3::int - $4::int THEN (ARRAY['SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ'])[1 + g % 4] ELSE 'AUTHORISED' END,
           (g % 10 < 3), l.uid,
           to_timestamp(($5::float8 + (g::float8 / $3::int) * $6::float8) / 1000), to_timestamp(($5::float8 + (g::float8 / $3::int) * $6::float8) / 1000) + interval '2 days', 5,
           ARRAY['MINISTRY','VISA','RTO','HQ']
      FROM generate_series($1::int, $2::int) g JOIN ln2 l ON l.n = (g * 2654435761::bigint) % $7::bigint`,
    [from, to, DOCS, n(20_000), start, span, lines]);
  log(`payment requests: ${to.toLocaleString("en")}`);
}
await q(`INSERT INTO approvals (document_id, step, decision, actor_id, amount, created_at)
  SELECT d.id, s.step, s.decision, d.created_by, d.amount, d.created_at + s.lag
    FROM documents d CROSS JOIN (VALUES ('SPENDING_UNIT','SUBMITTED', interval '0'), ('MINISTRY','APPROVED', interval '6 hours'), ('RTO','APPROVED', interval '1 day'), ('HQ','AUTHORISED', interval '2 days')) s(step, decision, lag)
   WHERE d.ref LIKE 'LT-%' AND d.status = 'AUTHORISED'`);
log(`approvals: ${(await q("SELECT count(*) FROM approvals")).rows[0].count}`);
await q(`INSERT INTO payment_orders (ref, document_id, amount, debit_account, via_tsa, beneficiary_name, beneficiary_iban, status, created_at, sent_at, settled_at, end_to_end_id, cbs_status)
  SELECT 'PO-' || d.ref, d.id, d.amount, 'SY-CBS-TSA-0001', TRUE, d.supplier_name, d.supplier_iban, 'SETTLED', d.updated_at, d.updated_at, d.updated_at + interval '3 hours', 'E2E-' || d.id, 'ACSC'
    FROM documents d WHERE d.ref LIKE 'LT-%' AND d.status = 'AUTHORISED'`);
log(`payment orders: ${(await q("SELECT count(*) FROM payment_orders")).rows[0].count}`);
await q(`INSERT INTO ledger_entries (journal, posted_at, account, budget_line_id, debit, credit, source, source_ref, memo, value_date)
  SELECT 'PAY-' || p.ref, p.settled_at, x.account, x.line, x.dr, x.cr, 'payment_order', p.ref, 'Payment settled', p.settled_at::date
    FROM payment_orders p JOIN documents d ON d.id = p.document_id JOIN budget_lines b ON b.id = d.budget_line_id
    CROSS JOIN LATERAL (VALUES ('EXP:' || b.economic, b.id, p.amount, 0::numeric), ('BANK:' || p.debit_account, NULL, 0::numeric, p.amount)) x(account, line, dr, cr)
   WHERE p.ref LIKE 'PO-LT-%'`);
log(`ledger entries: ${(await q("SELECT count(*) FROM ledger_entries")).rows[0].count}`);
await q(`INSERT INTO notifications (recipient_user_id, key, params, document_id, created_at, read_by)
  SELECT d.created_by, 'notify.authorised', jsonb_build_object('ref', d.ref), d.id, d.updated_at, ARRAY[d.created_by]
    FROM documents d WHERE d.ref LIKE 'LT-%' AND d.status = 'AUTHORISED'`);
log(`notifications: ${(await q("SELECT count(*) FROM notifications")).rows[0].count}`);

/* ---------- payroll: civil servants and their registry records ---------- */
// Education ~30 %, Health ~8 %, the rest spread over the other ministries
await q(`CREATE TEMP TABLE mins AS SELECT row_number() OVER (ORDER BY id) - 1 AS n, id FROM orgs WHERE kind = 'MINISTRY' AND id NOT IN ('MIN-0203','MIN-0410')`);
const others = Number((await q("SELECT count(*) FROM mins")).rows[0].count);
await q(`CREATE TEMP TABLE emp AS
  SELECT g, 'SY' || lpad(g::text, 9, '0') AS nid,
         CASE WHEN g % 100 < 30 THEN 'MIN-0410' WHEN g % 100 < 38 THEN 'MIN-0203' ELSE (SELECT id FROM mins WHERE n = g % $2) END AS min,
         (900000 + (g::bigint * 7919) % 2600000)::numeric AS gross
    FROM generate_series(1, $1) g`, [EMPLOYEES, others]);
await q(`INSERT INTO moad_registry (national_id, full_name_ar, position_id, ministry_id, grade, status, correlation_id)
  SELECT nid, 'موظف ' || g, 'POS-' || g, min, 'G' || (1 + g % 5), CASE WHEN g % 200 = 0 THEN 'SUSPENDED' ELSE 'ACTIVE' END, 'load' FROM emp`);
await q(`INSERT INTO payroll_employees (employee_no, national_id, full_name_ar, ministry_id, position_id, monthly_net, monthly_gross, biometric_enrolled)
  SELECT 'E' || lpad(g::text, 8, '0'), nid, 'موظف ' || g, min, 'POS-' || g, gross, gross, (g % 3 = 0) FROM emp`);
log(`payroll: ${(await q("SELECT count(*) FROM payroll_employees")).rows[0].count} employees`);

/* ---------- audit trail: the hash chain continued over the history ---------- */
let prev = (await q("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1")).rows[0].hash as string;

let buf: any[][] = [[], [], [], [], [], [], [], []], total = 0;
const flush = async () => {
  if (!buf[0].length) return;
  await q(`INSERT INTO audit_log (ts, actor, action, entity, entity_id, data, prev_hash, hash)
           SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::text[], $8::text[])`, buf);
  total += buf[0].length; buf = [[], [], [], [], [], [], [], []];
};
const add = async (ts: Date, actor: string, action: string, entityId: string, data: any) => {
  const iso = ts.toISOString(), row = { actor, action, entity: "document", entity_id: entityId, data };
  const h = entryHash(prev, iso, row);
  [iso, actor, action, "document", entityId, JSON.stringify(data), prev, h].forEach((v, i) => buf[i].push(v));
  prev = h;
  if (buf[0].length >= 20_000) await flush();
};
for (let after = 0; ;) {
 const page = (await q(`SELECT d.id, d.ref, d.status, d.amount::text AS amount, d.created_at, d.budget_line_id FROM documents d WHERE d.ref LIKE 'LT-%' AND d.id > $1 ORDER BY d.id LIMIT 50000`, [after])).rows;
 if (!page.length) break;
 after = page[page.length - 1].id;
 for (const d of page) {
  const at = new Date(d.created_at).getTime(), id = String(d.id);
  await add(new Date(at), "loadtest.su", "document.create", id, { ref: d.ref, amount: Number(d.amount), line: d.budget_line_id });
  await add(new Date(at + 60_000), "loadtest.su", "document.submit", id, { ref: d.ref });
  if (d.status === "AUTHORISED") {
    await add(new Date(at + 6 * 3_600_000), "loadtest.min", "document.approve", id, { step: "MINISTRY" });
    await add(new Date(at + 48 * 3_600_000), "loadtest.hq", "document.authorise", id, { step: "HQ" });
  } else if (d.status === "REJECTED") await add(new Date(at + 6 * 3_600_000), "loadtest.min", "document.reject", id, { step: "MINISTRY", reason: "Synthetic rejection" });
 }
}
await flush();
log(`audit trail: ${total.toLocaleString("en")} entries added to the hash chain`);

await q("ANALYZE");
const sizes = (await q("SELECT pg_size_pretty(pg_database_size(current_database())) AS s")).rows[0].s;
log(`done – database size ${sizes}`);
await c.end();
