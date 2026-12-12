/**
 * FMIS 1 – General ledger: chart of accounts over every posting key, journal
 * vouchers (accountant prepares, Treasury HQ posts, signed; reversal only by a new
 * voucher), trial balance that always balances, and period close.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const month = (back: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };
const tb = async (q = "") => (await (await app.as("treasury.hq")).get(`/api/ledger/trial-balance${q}`)).body;

test("the chart covers every posting key, named from its source, in three languages", async () => {
  const acc = (await (await app.as("gl.mof")).get("/api/ledger/accounts")).body;
  const by = (code: string) => acc.find((a: any) => a.code === code);
  assert.deepEqual([by("EXP:2221").class, by("EXP:2221").name_en], ["EXPENSE", "Medicines and medical supplies"]);
  assert.deepEqual([by("BANK:SY-CBS-TSA-0001").class, by("REV:1401").class, by("ADV:STAFF").class, by("NET:ACCUMULATED").class], ["ASSET", "REVENUE", "ASSET", "NET_ASSETS"]);
  assert.ok(acc.every((a: any) => a.name_ar && a.name_fr));
  assert.equal((await (await app.as("su.health")).get("/api/ledger/accounts")).status, 403);
  const bad = await (await app.as("gl.mof")).post("/api/ledger/accounts", { code: "EXP:9999", class: "ASSET", nameEn: "x", nameAr: "س", nameFr: "x" });
  assert.equal(bad.body.error, "ledger.class_mismatch", "EXP: keys are always expenses");
});

test("system postings land in the ledger and the trial balance balances", async () => {
  const r = await (await app.as("cashier.damascus")).post("/api/receipts", { revenueCode: "1401", payerName: "Barada Trading Co.", amount: 300_000, method: "CASH" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = await tb();
  assert.equal(t.balanced, true);
  assert.equal(t.totals.debits, t.totals.credits);
  const rev = t.rows.find((x: any) => x.code === "REV:1401"), gov = t.rows.find((x: any) => x.code === "GOV:DAM:1401");
  assert.deepEqual([rev.credits, gov.credits, gov.class], [150_000, 150_000, "LIABILITY"]);
  assert.match(gov.name_en, /^Due to governorate DAM/);
});

test("a journal voucher must balance, is posted by Treasury HQ, signed, and corrected only by reversal", async () => {
  const gl = await app.as("gl.mof"), hq = await app.as("treasury.hq");
  const today = new Date().toISOString().slice(0, 10);
  const unbalanced = await gl.post("/api/ledger/vouchers", { valueDate: today, description: "Advance to the vaccination team", lines: [{ account: "ADV:STAFF", debit: 50_000 }, { account: "BANK:SY-CBS-TSA-0001", credit: 40_000 }] });
  assert.deepEqual([unbalanced.body.error, unbalanced.body.details.difference], ["ledger.unbalanced", 10_000]);
  const bad = await gl.post("/api/ledger/vouchers", { valueDate: today, description: "Advance to the vaccination team", lines: [{ account: "ADV:NOPE", debit: 1 }, { account: "BANK:SY-CBS-TSA-0001", debit: 1, credit: 1 }] });
  assert.deepEqual(bad.body.details.errors.map((e: any) => `${e.row}:${e.code}`), ["1:ledger.unknown_account", "2:ledger.one_side"]);
  assert.equal((await hq.post("/api/ledger/vouchers", { valueDate: today, description: "x".repeat(12), lines: [] })).status, 403, "Treasury HQ approves, it does not prepare");

  const v = await gl.post("/api/ledger/vouchers", { valueDate: today, description: "Advance to the vaccination team", lines: [{ account: "ADV:STAFF", debit: 50_000, memo: "Team leader Dr Hala" }, { account: "BANK:SY-CBS-TSA-0001", credit: 50_000 }] });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.match(v.body.ref, /^JV-\d{4}-\d{5}$/);
  assert.equal((await gl.post(`/api/ledger/vouchers/${v.body.id}/decision`, { decision: "post" })).status, 403);
  assert.equal((await hq.post(`/api/ledger/vouchers/${v.body.id}/decision`, { decision: "post" })).body.status, "POSTED");
  const listed = (await hq.get("/api/ledger/vouchers")).body.find((x: any) => x.id === v.body.id);
  assert.deepEqual([listed.status, listed.signed, listed.signatureValid], ["POSTED", true, true]);
  const entries = (await hq.get(`/api/ledger/accounts/ADV%3ASTAFF/entries?from=${today}`)).body;
  assert.deepEqual([entries.entries.length, entries.closing - entries.opening], [1, 50_000]);

  const rev = await gl.post(`/api/ledger/vouchers/${v.body.id}/reverse`, { reason: "Advance paid twice by mistake" });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.equal((await gl.post(`/api/ledger/vouchers/${v.body.id}/reverse`, { reason: "Advance paid twice by mistake" })).body.error, "ledger.already_reversed");
  await hq.post(`/api/ledger/vouchers/${rev.body.id}/decision`, { decision: "post" });
  const after2 = (await hq.get(`/api/ledger/accounts/ADV%3ASTAFF/entries?from=${today}`)).body;
  assert.equal(after2.closing, after2.opening, "the reversal brings the account back");
  assert.equal((await tb()).balanced, true);

  const r2 = await gl.post("/api/ledger/vouchers", { valueDate: today, description: "Clear suspense into staff advances", lines: [{ account: "ADV:STAFF", debit: 1_000 }, { account: "REC:SUSPENSE", credit: 1_000 }] });
  assert.equal((await hq.post(`/api/ledger/vouchers/${r2.body.id}/decision`, { decision: "reject" })).body.error, "ledger.reason_required");
  assert.equal((await hq.post(`/api/ledger/vouchers/${r2.body.id}/decision`, { decision: "reject", reason: "Attach the suspense listing" })).body.status, "REJECTED");
});

test("periods close in order, only when balanced and settled; nothing posts into a closed period", async () => {
  const gl = await app.as("gl.mof"), hq = await app.as("treasury.hq");
  const { db } = await import("../src/db/index.js");
  const p2 = month(2), p1 = month(1);
  const put = (p: string, acc: string, d: number, c: number) => db().query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, value_date) VALUES ('T',$1,$2,$3,'test','T',$4)", [acc, d, c, `${p}-15`]);
  await put(p2, "EXP:2221", 100, 0); await put(p2, "BANK:SY-CBS-TSA-0001", 0, 90);  // unbalanced on purpose
  await put(p1, "EXP:2221", 200, 0); await put(p1, "BANK:SY-CBS-TSA-0001", 0, 200);

  assert.equal((await hq.post(`/api/ledger/periods/${month(0)}/close`)).body.error, "ledger.period_not_ended");
  assert.equal((await gl.post(`/api/ledger/periods/${p1}/close`)).status, 403);
  assert.deepEqual([(await hq.post(`/api/ledger/periods/${p1}/close`)).body.error], ["ledger.earlier_period_open"]);
  const unb = await hq.post(`/api/ledger/periods/${p2}/close`);
  assert.deepEqual([unb.body.error, unb.body.details.debits, unb.body.details.credits], ["ledger.period_unbalanced", 100, 90]);
  await put(p2, "BANK:SY-CBS-TSA-0001", 0, 10);

  const pending = await gl.post("/api/ledger/vouchers", { valueDate: `${p2}-20`, description: "Late accrual for the month", lines: [{ account: "ADV:STAFF", debit: 5 }, { account: "REC:SUSPENSE", credit: 5 }] });
  assert.equal((await hq.post(`/api/ledger/periods/${p2}/close`)).body.error, "ledger.pending_vouchers");
  await hq.post(`/api/ledger/vouchers/${pending.body.id}/decision`, { decision: "post" });

  assert.equal((await hq.post(`/api/ledger/periods/${p2}/close`)).body.status, "CLOSED");
  assert.equal((await hq.post(`/api/ledger/periods/${p1}/close`)).body.status, "CLOSED");
  assert.equal((await hq.post(`/api/ledger/periods/${p1}/close`)).body.error, "ledger.period_closed");
  const late = await gl.post("/api/ledger/vouchers", { valueDate: `${p1}-28`, description: "Backdated correction", lines: [{ account: "ADV:STAFF", debit: 5 }, { account: "REC:SUSPENSE", credit: 5 }] });
  assert.deepEqual([late.body.error, late.body.details.period], ["ledger.period_closed", p1]);
  const periods = (await hq.get("/api/ledger/periods")).body;
  assert.deepEqual(periods.filter((p: any) => [p1, p2].includes(p.period)).map((p: any) => p.status), ["CLOSED", "CLOSED"]);
  assert.equal(periods[0].current, true);
  const t = await tb(`?from=${p2}-01`);
  assert.equal(t.balanced, true);
});
