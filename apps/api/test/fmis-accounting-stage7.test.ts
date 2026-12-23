/**
 * Stage 7 – accounting core (GS 1.1, 1.2, 1.4): calendars and the adjustment period, chart maintenance and
 * roll-up, regional batches, the daily close and daily trial balance, the balance of budget execution, and
 * fiscal years (two open, closing to the State Consolidated Fund, archive / purge / restore).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const Y = new Date().getFullYear();
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const today = new Date().toISOString().slice(0, 10);

test("accounting calendar: periods by quarter, week or the user's own, consecutive, with an open-ended adjustment period", async () => {
  const hq = await app.as("treasury.hq"), gl = await app.as("gl.mof");
  const q = await gl.post("/api/accounting/calendar/preview", { year: Y + 1, frequency: "QUARTER" });
  assert.deepEqual([q.body.valid, q.body.periods.length, q.body.periods[3].end, q.body.adjustment.end], [true, 4, `${Y + 1}-12-31`, null]);
  const w = await gl.post("/api/accounting/calendar/preview", { year: Y + 1, frequency: "WEEK" });
  assert.equal(w.body.periods.length, 53);
  const bad = await gl.post("/api/accounting/calendar/preview", { year: Y + 1, frequency: "CUSTOM", periods: [
    { name: "H1", start: `${Y + 1}-01-01`, end: `${Y + 1}-06-29` }, { name: "Q3", start: `${Y + 1}-07-01`, end: `${Y + 1}-09-30` },
    { name: "Q4", start: `${Y + 1}-09-30`, end: `${Y + 1}-12-30` }] });
  assert.deepEqual(bad.body.errors.map((e: any) => `${e.row}:${e.code}`), ["2:calendar.gap", "3:calendar.overlap", "3:calendar.last_end"]);
  assert.equal((await gl.post("/api/accounting/calendar", { year: Y + 1, frequency: "QUARTER" })).status, 403);
  const ok = await hq.post("/api/accounting/calendar", { year: Y + 1, frequency: "CUSTOM", periods: [
    { name: "H1", start: `${Y + 1}-01-01`, end: `${Y + 1}-06-30` }, { name: "Q3", start: `${Y + 1}-07-01`, end: `${Y + 1}-09-30` }, { name: "Q4", start: `${Y + 1}-10-01`, end: `${Y + 1}-12-31` }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const cal = (await gl.get(`/api/accounting/calendar?year=${Y + 1}`)).body;
  assert.deepEqual(cal.periods.map((p: any) => `${p.key}:${p.start}:${p.end}`), [`${Y + 1}-P01:${Y + 1}-01-01:${Y + 1}-06-30`, `${Y + 1}-P02:${Y + 1}-07-01:${Y + 1}-09-30`, `${Y + 1}-P03:${Y + 1}-10-01:${Y + 1}-12-31`, `${Y + 1}-ADJ:${Y + 2}-01-01:null`]);
  assert.equal(cal.confirmed, true);
  // this year runs on calendar months until another calendar is confirmed
  const cur = (await gl.get(`/api/accounting/calendar?year=${Y}`)).body;
  assert.deepEqual([cur.confirmed, cur.periods.length, cur.periods[11].key], [false, 13, `${Y}-12`]);
});

test("chart of accounts: changed and deleted by authorised levels only; retired accounts; roll-up to summary levels", async () => {
  const gl = await app.as("gl.mof"), hq = await app.as("treasury.hq"), admin = await app.as("admin");
  assert.equal((await hq.post("/api/ledger/accounts/ADV%3ASTAFF", { nameEn: "Advances to staff" })).body.error, "ledger.chart_restricted");
  const u = await gl.post("/api/ledger/accounts/ADV%3ASTAFF", { nameEn: "Advances to staff" });
  assert.equal(u.body.name_en, "Advances to staff");
  assert.equal((await gl.post("/api/ledger/accounts", { code: "ADV:TRAVEL", class: "ASSET", nameEn: "Travel advances", nameAr: "سلف السفر", nameFr: "Avances de voyage" })).status, 200);
  assert.equal((await admin.post("/api/ledger/accounts/ADV%3ATRAVEL/delete")).body.deleted, true);
  assert.equal((await gl.post("/api/ledger/accounts/BANK%3ASY-CBS-TSA-0001/delete")).body.error, "ledger.account_in_use");
  assert.equal((await gl.post("/api/ledger/accounts/EXP%3A2231/delete")).body.error, "ledger.account_derived");
  // retired from this year on: no voucher may use it
  assert.equal((await gl.post("/api/ledger/accounts/REC%3ASUSPENSE", { retiredFrom: Y })).body.retired_from, Y);
  const v = await gl.post("/api/ledger/vouchers", { valueDate: today, description: "Clear suspense items", lines: [{ account: "ADV:STAFF", debit: 10 }, { account: "REC:SUSPENSE", credit: 10 }] });
  assert.deepEqual(v.body.details.errors, [{ row: 2, code: "ledger.account_retired" }]);
  await gl.post("/api/ledger/accounts/REC%3ASUSPENSE", { retiredFrom: null });
  // posting-level codes roll up
  const { db } = await import("../src/db/index.js");
  await db().query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, value_date) VALUES ('T','EXP:2221',300,0,'test','T',$1),('T','EXP:2231',200,0,'test','T',$1),('T','BANK:SY-CBS-TSA-0001',0,500,'test','T',$1)", [today]);
  const tb2 = (await gl.get(`/api/ledger/trial-balance?from=${today}&level=2`)).body;
  const e22 = tb2.rows.find((r: any) => r.code === "EXP:22");
  assert.deepEqual([e22.debits, e22.accounts, e22.name_en], [500, 2, "Use of goods and services"]);
  assert.equal(tb2.balanced, true);
  assert.ok(tb2.rows.find((r: any) => r.code === "BANK"));
  await db().query("DELETE FROM ledger_entries WHERE journal = 'T'");
});

test("regional batches: control totals, counts and hashes checked; posted to the central and local ledgers; warrants report", async () => {
  const rto = await app.as("rto.damascus"), hq = await app.as("treasury.hq");
  const d = addDays(today, -1);
  const csv = (await rto.get(`/api/accounting/regional/sample?date=${d}&batchNo=T-001`)).body.csv;
  assert.match(csv, /^H,DAM,T-001,/);
  // tampered: one amount changed, so totals and hashes fail
  const bad = await rto.post("/api/accounting/regional/batches", { csv: csv.replace(",2400000.00,0.00,", ",2500000.00,0.00,") });
  assert.equal(bad.body.status, "REJECTED");
  const codes = bad.body.errors.map((e: any) => `${e.section}:${e.code}`);
  for (const c of ["CENTRAL:regional.debit_total_mismatch", "CENTRAL:regional.section_hash_mismatch"]) assert.ok(codes.includes(c), codes.join(" "));
  const good = await rto.post("/api/accounting/regional/batches", { csv });     // the rejected batch is sent again under its number
  assert.deepEqual([good.body.status, good.body.errors], ["VALID", []]);
  assert.equal((await rto.post("/api/accounting/regional/batches", { csv })).body.error, "regional.duplicate_batch");
  const ale = await (await app.as("rto.damascus")).get("/api/accounting/regional/batches");
  assert.ok(ale.body.every((b: any) => b.governorate === "DAM"));
  assert.equal((await rto.post(`/api/accounting/regional/batches/${good.body.id}/post`)).status, 403);
  const p = await hq.post(`/api/accounting/regional/batches/${good.body.id}/post`);
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.deepEqual([p.body.central.debits, p.body.central.credits, p.body.local.debits, p.body.local.credits], [9_400_000, 9_400_000, 730_000, 730_000]);
  const b = (await hq.get(`/api/accounting/regional/batches/${good.body.id}`)).body;
  assert.equal(b.status, "POSTED");
  const local = (await rto.get(`/api/accounting/regional/local-ledger?to=${d}`)).body;
  assert.deepEqual(local.rows.find((r: any) => r.account === "CC:DAM").closing, 110_000);
  // a batch whose commitments exceed the year-to-date warrants is reported at the end of posting
  const csv2 = (await rto.get(`/api/accounting/regional/sample?date=${d}&batchNo=T-002`)).body.csv as string;
  const { seal, toCsv } = await import("../src/modules/accounting/regional.service.js");
  const lines = csv2.trim().split("\n").filter(l => l.startsWith("R,"));
  const rec = (s: string) => lines.filter(l => l.startsWith(`R,${s},`)).map(l => { const x = l.split(","); return { date: x[2], code: x[3], debit: Number(x[4]), credit: Number(x[5]), ytdCommitments: x[6] ? Number(x[6]) : null, ytdWarrants: x[7] ? Number(x[7]) : null, docRef: x[8] }; });
  const central = rec("CENTRAL").map(r => r.code === "2231" ? { ...r, ytdCommitments: 999_000_000_000 } : r);
  const sealed = seal({ governorate: "DAM", batchNo: "T-002", postingDate: d, sections: { CENTRAL: central, LOCAL: rec("LOCAL") } });
  const r2 = await rto.post("/api/accounting/regional/batches", { csv: toCsv(sealed) });
  assert.equal(r2.body.status, "VALID", JSON.stringify(r2.body.errors));
  const p2 = (await hq.post(`/api/accounting/regional/batches/${r2.body.id}/post`)).body;
  assert.ok(p2.exceptions.some((e: any) => e.account === "EXP:2231" && e.check === "COMMITMENTS"), JSON.stringify(p2.exceptions));
});

test("daily close: the daily trial balance with the TSA position; closed days refuse postings; reproduced unchanged", async () => {
  const hq = await app.as("treasury.hq"), gl = await app.as("gl.mof");
  const d = addDays(today, -1);
  const tb = (await gl.get(`/api/accounting/daily-trial-balance?date=${d}`)).body;
  assert.equal(tb.balanced, true);
  const cc = tb.cashControl.accounts.find((a: any) => a.code === "CC:DAM");
  assert.equal(cc.balance, 6_600_000, "two sample batches: 2 × (6,350,000 − 3,050,000)");
  assert.ok(tb.cashControl.accounts.some((a: any) => a.code === "BANK:SY-CBS-TSA-0001"));
  const pending = await gl.post("/api/ledger/vouchers", { valueDate: d, description: "Accrual for yesterday", lines: [{ account: "ADV:STAFF", debit: 5 }, { account: "REC:SUSPENSE", credit: 5 }] });
  assert.equal((await hq.post("/api/accounting/days/close", { through: d })).body.error, "daily.pending_vouchers");
  await hq.post(`/api/ledger/vouchers/${pending.body.id}/decision`, { decision: "reject", reason: "Date it today instead" });
  assert.equal((await hq.post("/api/accounting/days/close", { through: today })).body.error, "daily.day_not_ended");
  assert.equal((await gl.post("/api/accounting/days/close", { through: d })).status, 403);
  const close = await hq.post("/api/accounting/days/close", { through: d, cbsBalance: tb.cashControl.tsaBalance - 1_000 });
  assert.equal(close.status, 200, JSON.stringify(close.body));
  assert.equal(close.body.closed.at(-1).difference, 1_000);
  const late = await gl.post("/api/ledger/vouchers", { valueDate: d, description: "Backdated into a closed day", lines: [{ account: "ADV:STAFF", debit: 5 }, { account: "REC:SUSPENSE", credit: 5 }] });
  assert.equal(late.body.error, "ledger.day_closed");
  const { db } = await import("../src/db/index.js");
  await assert.rejects(db().query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, value_date) VALUES ('T','ADV:STAFF',1,0,'test','T',$1)", [d]), /ledger.day_closed/);
  const again = (await gl.get(`/api/accounting/daily-trial-balance?date=${d}`)).body;
  assert.deepEqual([again.closed.unchanged, again.cashControl.difference], [true, 1_000]);
  const days = (await gl.get("/api/accounting/days")).body;
  assert.equal(days.lastClosed, d);
});

test("balance of budget execution for the month, with the extra-balance accounts apart", async () => {
  const gl = await app.as("gl.mof"), hq = await app.as("treasury.hq");
  const v = await gl.post("/api/ledger/vouchers", { valueDate: today, description: "Guarantee deposit received from a contractor", lines: [{ account: "BANK:SY-CBS-TSA-0001", debit: 5_000_000 }, { account: "DEP:GOV-DEPOSITS", credit: 5_000_000 }] });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  await hq.post(`/api/ledger/vouchers/${v.body.id}/decision`, { decision: "post" });
  const be = (await gl.get(`/api/accounting/budget-execution?month=${today.slice(0, 7)}`)).body;
  const dep = be.rows.find((r: any) => r.code === "DEP:GOV-DEPOSITS");
  assert.deepEqual([dep.section, dep.credits >= 5_000_000], ["EXTRA", true]);
  assert.equal(be.rows.find((r: any) => r.code === "BANK:SY-CBS-TSA-0001").section, "BALANCE");
  assert.equal(be.totals.all.closing, 0);
});

test("fiscal years: two open, adjustment period, close to the State Consolidated Fund, carry forward, purge and restore", async () => {
  const { db } = await import("../src/db/index.js");
  const q = (sql: string, v: any[] = []) => db().query(sql, v);
  const OLD = Y - 3;
  const put = (dt: string, acc: string, dr: number, cr: number) => q("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, value_date) VALUES ('T',$1,$2,$3,'test','T',$4)", [acc, dr, cr, dt]);
  await put(`${OLD}-02-10`, "BANK:SY-CBS-COL-0001", 2_000, 0); await put(`${OLD}-02-10`, "REV:1401", 0, 2_000);
  await put(`${OLD}-02-11`, "REV:1401", 150, 0); await put(`${OLD}-02-11`, "BANK:SY-CBS-COL-0001", 0, 150);   // a refund
  await put(`${OLD}-05-20`, "EXP:2221", 700, 0); await put(`${OLD}-05-20`, "BANK:SY-CBS-TSA-0001", 0, 700);
  const hq = await app.as("treasury.hq"), gl = await app.as("gl.mof");
  // an adjustment after the year ended, posted in its adjustment period, value-dated 31 December
  const adj = await gl.post("/api/ledger/vouchers", { adjustment: true, year: OLD, description: "Year-end accrual adjustment", lines: [{ account: "ADV:STAFF", debit: 40 }, { account: "REC:SUSPENSE", credit: 40 }] });
  assert.deepEqual([adj.body.adjustment, adj.body.valueDate], [true, `${OLD}-12-31`]);
  assert.equal((await gl.post("/api/ledger/vouchers", { adjustment: true, year: Y, description: "Too early for an adjustment", lines: [{ account: "ADV:STAFF", debit: 1 }, { account: "REC:SUSPENSE", credit: 1 }] })).body.error, "ledger.adjustment_year_not_ended");
  await hq.post(`/api/ledger/vouchers/${adj.body.id}/decision`, { decision: "post" });
  assert.equal((await q("SELECT gl_period FROM ledger_entries WHERE journal = $1 LIMIT 1", [adj.body.ref])).rows[0].gl_period, `${OLD}-ADJ`);
  for (const p of ["02", "05", "12"]) await hq.post(`/api/ledger/periods/${OLD}-${p}/close`);
  // December is closed but the adjustment period stays open beside the new year until the year is closed
  const adj2 = await gl.post("/api/ledger/vouchers", { adjustment: true, year: OLD, description: "Second adjustment after December closed", lines: [{ account: "ADV:STAFF", debit: 2 }, { account: "REC:SUSPENSE", credit: 2 }] });
  assert.equal(adj2.status, 200, JSON.stringify(adj2.body));
  await hq.post(`/api/ledger/vouchers/${adj2.body.id}/decision`, { decision: "post" });
  const yrs = (await hq.get("/api/accounting/years")).body;
  assert.deepEqual(yrs.find((y: any) => y.year === OLD).status, "OPEN");
  assert.equal(yrs.find((y: any) => y.year === OLD).former, true);
  // prepare next year's accounts
  const prep = await hq.post(`/api/accounting/years/${Y + 1}/prepare`, { retire: ["REC:SUSPENSE"] });
  assert.deepEqual([prep.body.status, prep.body.retired], ["PREPARED", ["REC:SUSPENSE"]]);

  const ye = (await hq.get(`/api/year-end/${OLD}`)).body;
  assert.deepEqual(ye.items.filter((i: any) => !i.ok).map((i: any) => i.key), [], JSON.stringify(ye.items));
  const r = await hq.post(`/api/year-end/${OLD}/close`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.revenue, r.body.expenditure], [1_850, 700]);
  const scf = (await q("SELECT debit::float8 AS d, credit::float8 AS c FROM ledger_entries WHERE journal = $1 AND account = 'NET:ACCUMULATED' ORDER BY id", [`YE-${OLD}`])).rows;
  assert.deepEqual(scf.map((x: any) => [x.d, x.c]), [[0, 1_850], [700, 0]], "revenue to the credit and expenditure to the debit of the Fund");
  const months = (await gl.get(`/api/accounting/years/${OLD}/revenue-months`)).body.rows;
  assert.deepEqual(months.map((m: any) => [m.code, m.month, m.collected, m.refunded]), [["1401", 2, 2_000, 150]]);
  const ob = (await gl.get(`/api/accounting/years/${OLD + 1}/opening-balances`)).body;
  assert.equal(ob.total, 0);
  assert.ok(ob.rows.some((x: any) => x.account === "NET:ACCUMULATED"));
  assert.equal((await q("SELECT 1 FROM gl_periods WHERE period = $1", [`${OLD}-ADJ`])).rows.length, 1, "the adjustment period closed with the year");
  // locked: nothing posts, nothing changes
  assert.equal((await gl.post("/api/ledger/vouchers", { adjustment: true, year: OLD, description: "After the year is closed", lines: [{ account: "ADV:STAFF", debit: 1 }, { account: "REC:SUSPENSE", credit: 1 }] })).body.error, "ledger.year_closed");
  await assert.rejects(q("UPDATE ledger_entries SET memo = 'x' WHERE value_date = $1", [`${OLD}-05-20`]), /ledger.year_closed/);
  // purge: summarised, archived, balances unchanged; then restored
  const before = (await gl.get(`/api/ledger/trial-balance?from=${OLD}-01-01&to=${OLD}-12-31`)).body;
  const pg = await hq.post(`/api/accounting/years/${OLD}/purge`);
  assert.equal(pg.status, 200, JSON.stringify(pg.body));
  assert.equal(pg.body.rows, 10);
  const mid = (await gl.get(`/api/ledger/trial-balance?from=${OLD}-01-01&to=${OLD}-12-31`)).body;
  assert.deepEqual(mid.rows.map((x: any) => [x.code, x.debits, x.credits]), before.rows.map((x: any) => [x.code, x.debits, x.credits]));
  assert.equal((await q("SELECT count(*)::int AS n FROM ledger_entries WHERE source = 'test' AND extract(year FROM value_date) = $1", [OLD])).rows[0].n, 0);
  assert.equal((await hq.post(`/api/accounting/years/${OLD}/purge`)).body.error, "years.already_purged");
  const rs = await hq.post(`/api/accounting/years/${OLD}/restore`);
  assert.deepEqual([rs.body.status, rs.body.rows], ["RESTORED", 10]);
  assert.equal((await q("SELECT count(*)::int AS n FROM ledger_entries WHERE source = 'test' AND extract(year FROM value_date) = $1", [OLD])).rows[0].n, 6);
  assert.equal((await q("SELECT count(*)::int AS n FROM ledger_entries WHERE source = 'purge_summary'")).rows[0].n, 0);
});
