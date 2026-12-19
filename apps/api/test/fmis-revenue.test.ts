/**
 * FMIS revenue management: payment-order files (checks, posting once, unclassified and
 * incorrect orders), the daily sharing run, collector statements, foreign-currency advices,
 * refunds (four eyes), reclassification, plans, taxpayers and the reports.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { parsePoFile } from "../src/modules/revenue/revenue.service.js";
import { tinValid } from "../src/modules/revenue/revenue.setup.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => app.stop());

const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const today = new Date().toISOString().slice(0, 10);
const Y = Number(today.slice(0, 4));
const HEAD = "po_number,bank_ref,value_date,payer_name,payer_tin,payer_bank,payer_account,recipient_bank,recipient_account,revenue_code,governorate,tax_office,amount";
const file = (bank: string, rows: string[][], over: Partial<{ records: number; total: number }> = {}) =>
  [`#BANK,${bank},${today},${over.records ?? rows.length},${over.total ?? rows.reduce((s, r) => s + Number(r[12]), 0)}`, HEAD, ...rows.map(r => r.join(","))].join("\n");
const row = (po: string, code: string, gov: string, amount: number, account = "SY-CBS-COL-0001") => [po, `FT-${po}`, today, "Payer " + po, "", "REB", "SY-REB-001", "CBS", account, code, gov, "TX-DAM-01", String(amount)];
const bal = async (account: string) => Number((await q("SELECT COALESCE(SUM(debit - credit),0)::float8 AS n FROM ledger_entries WHERE account = $1", [account]))[0].n);

test("parsing and checking a bank file: header, columns, control totals; TIN check digit", () => {
  const p = parsePoFile(file("REB", [row("A1", "1201", "DAM", 100)]));
  assert.equal(p.orders[0].amount, 100);
  assert.throws(() => parsePoFile("nonsense"), /bad_file_header/);
  assert.throws(() => parsePoFile(`#BANK,REB,${today},1,100\nwrong,columns\nx`), /bad_file_columns/);
  assert.equal(tinValid("1000010000"), false);
});

test("a payment-order file is checked, imported once, posted once; unknown codes and wrong accounts are kept apart", async () => {
  const rev = await app.as("cashier.damascus");
  assert.equal((await rev.post("/api/revenue/files", { text: file("REB", [row("R-1", "1201", "DAM", 1000)], { total: 999 }) })).body.error, "revenue.control_totals");
  assert.equal((await rev.post("/api/revenue/files", { text: file("REB", [row("R-1", "1201", "XXX", 1000)]) })).body.error, "revenue.file_rows_invalid");
  const text = file("REB", [row("R-1", "1201", "DAM", 1_000_000), row("R-2", "1401", "ALE", 400_000), row("R-3", "1777", "DAM", 50_000), row("R-4", "1201", "DAM", 70_000, "SY-OTHER-0001")]);
  const imp = await rev.post("/api/revenue/files", { text, fileName: "REB.csv" });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  assert.deepEqual([imp.body.valid, imp.body.unclassified, imp.body.incorrect], [2, 1, 1]);
  assert.equal((await rev.post("/api/revenue/files", { text })).body.error, "revenue.file_already_imported");
  const again = file("REB", [row("R-1", "1201", "DAM", 1_000_000)]);
  assert.equal((await rev.post("/api/revenue/files", { text: again })).body.error, "revenue.payment_order_already_imported");
  const shared0 = await bal("DEP:SHARED_RECEIPTS"), wrong0 = await bal("DEP:INCORRECT_RECEIPTS");
  const p = await rev.post(`/api/revenue/files/${imp.body.id}/post`);
  assert.deepEqual([p.body.revenue, p.body.incorrect], [1_450_000, 70_000]);
  assert.equal((await rev.post(`/api/revenue/files/${imp.body.id}/post`)).body.error, "revenue.file_already_posted", "never posted twice");
  assert.equal(await bal("DEP:SHARED_RECEIPTS") - shared0, -1_450_000);
  assert.equal(await bal("DEP:INCORRECT_RECEIPTS") - wrong0, -70_000);
  const unc = (await rev.get(`/api/revenue/reports/unclassified?from=${today}&to=${today}`)).body;
  assert.ok(unc.some((r: any) => r.given_code === "1777" && r.tax_office === "TX-DAM-01"), "listed for referral to the tax office");
  const inc = (await rev.get(`/api/revenue/reports/incorrect_orders?from=${today}&to=${today}`)).body;
  assert.ok(inc.some((r: any) => r.recipient_account === "SY-OTHER-0001"));
});

test("the sharing run splits central and governorate shares at the dated rates; unclassified waits until classified", async () => {
  const rev = await app.as("cashier.damascus"), hq = await app.as("treasury.hq");
  const pend = (await rev.get("/api/revenue/pending")).body;
  const unc = pend.find((e: any) => e.unclassified && e.given_code === "1777");
  const run = (await hq.post("/api/revenue/sharing", { upTo: today })).body;
  assert.ok(run.entries > 0 && run.run, JSON.stringify(run));
  const shared = await q("SELECT e.revenue_code, e.governorate, e.amount::float8 AS amount, e.central::float8 AS central, e.local::float8 AS local FROM revenue_entries e WHERE e.source_ref IN ('REB/R-1','REB/R-2')");
  const r1 = shared.find(s => s.revenue_code === "1201"), r2 = shared.find(s => s.revenue_code === "1401");
  assert.deepEqual([r1.central, r1.local], [800_000, 200_000], "income tax: 20% to the governorate (sample rule)");
  assert.deepEqual([r2.central, r2.local], [200_000, 200_000], "fees: 50%");
  assert.equal((await q("SELECT share_status FROM revenue_entries WHERE id = $1", [unc.id]))[0].share_status, "PENDING", "waits for its code");
  assert.equal((await rev.post("/api/revenue/reclassify", { entryId: unc.id, revenueCode: "1401", reason: "Tax office confirms: building permit fee" })).status, 200);
  const r2run = (await hq.post("/api/revenue/sharing", { upTo: today })).body;
  assert.equal(r2run.entries, 1);
  assert.equal((await rev.get(`/api/revenue/reports/reclassifications?date=${today}`)).body.length, 1);
  const j = await q("SELECT SUM(debit)::float8 AS d, SUM(credit)::float8 AS c FROM ledger_entries WHERE journal = $1", [run.run]);
  assert.equal(j[0].d, j[0].c, "balanced");
  const ws = (await rev.get(`/api/revenue/reports/sharing_worksheet?date=${today}`)).body;
  assert.ok(ws.some((w: any) => w.revenue_code === "1201" && w.governorate === "DAM" && w.governorate_rate === 0.2));
});

test("the seeded bank file: posted, the manual code shared by hand by Treasury", async () => {
  const rev = await app.as("cashier.damascus"), hq = await app.as("treasury.hq");
  const f = (await rev.get("/api/revenue/files")).body.find((x: any) => x.ref.endsWith("-CBOS-0000"));
  assert.equal(f.status, "IMPORTED");
  assert.equal((await rev.post(`/api/revenue/files/${f.id}/post`)).status, 200);
  await hq.post("/api/revenue/sharing", { upTo: today });
  const man = (await rev.get("/api/revenue/pending")).body.find((e: any) => e.share_status === "MANUAL");
  assert.equal(man.revenue_code, "1501");
  assert.equal((await rev.post("/api/revenue/sharing/manual", { entries: [{ id: man.id, local: 2_000_000 }] })).status, 403);
  assert.equal((await hq.post("/api/revenue/sharing/manual", { entries: [{ id: man.id, local: 3_000_000 }] })).body.error, "revenue.invalid_split");
  const ok = (await hq.post("/api/revenue/sharing/manual", { entries: [{ id: man.id, local: 2_000_000 }] })).body;
  assert.deepEqual([ok.entries[0].central, ok.entries[0].local], [400_000, 2_000_000]);
});

test("collector statements are checked line by line; banking is confirmed against the deposit slip", async () => {
  const rev = await app.as("cashier.damascus");
  const base = { collectorNo: "COL-DAM-001", statementNo: "S-101", statementDate: today };
  assert.equal((await rev.post("/api/revenue/statements", { ...base, collectorNo: "COL-XXX" , lines: [{ revenueCode: "1401", collectedOn: today, payerName: "A", receiptNo: "1", amount: 10 }] })).body.error, "revenue.unknown_collector");
  assert.equal((await rev.post("/api/revenue/statements", { ...base, lines: [{ revenueCode: "9999", collectedOn: today, payerName: "A", receiptNo: "1", amount: 10 }] })).body.error, "revenue.unknown_code");
  assert.equal((await rev.post("/api/revenue/statements", { ...base, collectorNo: "COL-ALE-001", lines: [{ revenueCode: "1401", collectedOn: today, payerName: "A", receiptNo: "1", amount: 10 }] })).status, 403, "another office's collector");
  const s = await rev.post("/api/revenue/statements", { ...base, lines: [
    { revenueCode: "1401", collectedOn: today, payerName: "Ahmad", receiptNo: "R-55001", amount: 15_000 },
    { revenueCode: "1201", collectedOn: today, payerName: "Lina", receiptNo: "R-55002", amount: 85_000 }] });
  assert.equal(s.body.total, 100_000, JSON.stringify(s.body));
  assert.equal((await rev.post("/api/revenue/statements", { ...base, lines: [{ revenueCode: "1401", collectedOn: today, payerName: "A", receiptNo: "1", amount: 10 }] })).body.error, "revenue.statement_exists");
  assert.equal((await rev.post(`/api/revenue/statements/${s.body.id}/banked`, { amount: 99_000, slip: "DS-7781" })).body.difference, -1_000);
  const chk = (await rev.get(`/api/revenue/reports/banking_check?from=${today}&to=${today}`)).body.find((r: any) => r.ref === s.body.ref);
  assert.equal(chk.difference, -1_000);
});

test("foreign currency advised by the Central Bank is converted at the day's rate", async () => {
  const hq = await app.as("treasury.hq");
  const r = await hq.post("/api/revenue/fx-advices", { adviceRef: "CBS-FX-0091", valueDate: today, currency: "USD", foreignAmount: 1000, revenueCode: "1101", governorate: "DAM", payerName: "Port of Lattakia shipping agent" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.amount, Math.round(1000 * r.body.rate * 100) / 100);
  assert.equal((await hq.post("/api/revenue/fx-advices", { adviceRef: "CBS-FX-0091", valueDate: today, currency: "USD", foreignAmount: 1000, revenueCode: "1101", governorate: "DAM", payerName: "Again" })).body.error, "revenue.advice_exists");
});

test("a refund needs a second person, cannot exceed what was paid, and is deducted from the shares", async () => {
  const rev = await app.as("cashier.damascus"), hq = await app.as("treasury.hq");
  assert.equal((await rev.post("/api/revenue/refunds", { revenueCode: "1201", governorate: "DAM", payerName: "Payer R-1", originalRef: "REB/R-1", amount: 2_000_000, reason: "Tax paid twice for the same quarter" })).body.error, "revenue.refund_exceeds_original");
  const f = await rev.post("/api/revenue/refunds", { revenueCode: "1201", governorate: "DAM", payerName: "Payer R-1", originalRef: "REB/R-1", amount: 100_000, reason: "Tax paid twice for the same quarter" });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  assert.equal((await rev.post(`/api/revenue/refunds/${f.body.id}/decision`, { decision: "approve" })).status, 403);
  assert.equal((await hq.post(`/api/revenue/refunds/${f.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  await hq.post("/api/revenue/sharing", { upTo: today });
  const e = (await q("SELECT central::float8 AS c, local::float8 AS l FROM revenue_entries WHERE source = 'REFUND' AND source_ref = $1", [f.body.ref]))[0];
  assert.deepEqual([e.c, e.l], [-80_000, -20_000]);
  const loc = (await rev.get(`/api/revenue/reports/local_shares?date=${today}`)).body.find((r: any) => r.governorate === "DAM" && r.revenue_code === "1201");
  assert.equal(loc.deductions, -20_000);
});

test("plans: even spread, revision keeps past months, history kept; plan against actual", async () => {
  const bud = await app.as("budget.mof");
  assert.equal((await (await app.as("cashier.damascus")).post("/api/revenue/plans", { year: Y, revenueCode: "1201", annual: 10, reason: "test" })).status, 403);
  const p = (await bud.post("/api/revenue/plans", { year: Y + 1, revenueCode: "1201", governorate: "HMS", annual: 1_200_000, reason: "Budget law" })).body;
  assert.deepEqual(p.months, Array(12).fill(100_000));
  const r = (await bud.post("/api/revenue/plans", { year: Y + 1, revenueCode: "1201", governorate: "HMS", annual: 2_400_000, reason: "Supplementary budget" })).body;
  assert.equal(r.version, 2);
  assert.equal(r.months.reduce((s: number, m: number) => s + m, 0), 2_400_000);
  assert.equal((await bud.post("/api/revenue/plans", { year: Y + 1, revenueCode: "1201", governorate: "HMS", annual: 100, months: [1, 2], reason: "Wrong months on purpose" })).body.error, "revenue.months_must_add_up");
  assert.equal((await bud.get(`/api/revenue/plans/history?year=${Y + 1}&code=1201&governorate=HMS`)).body.length, 2);
  const pva = (await bud.get(`/api/revenue/reports/plan_vs_actual?month=${today.slice(0, 7)}`)).body.find((r: any) => r.revenue_code === "1201");
  assert.ok(pva.annual_plan > 0 && pva.month_actual > 0);
  const imp = (await bud.post("/api/revenue/plans/import", { year: Y + 1, text: "revenue_code,governorate,annual\n1401,HMS,600000\n9999,,5", reason: "From the tax inspectorate" })).body;
  assert.deepEqual([imp.imported, imp.errors.length], [1, 1]);
});

test("taxpayers: a TIN with a check digit, payments and arrears at TIN level", async () => {
  const rev = await app.as("cashier.damascus");
  const t = await rev.post("/api/revenue/taxpayers", { class: "COMPANY", name: "شركة الفرات للإسمنت", identityNo: "CR-DEZ-11020", taxOffice: "TX-DAM-01" });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.ok(tinValid(t.body.tin));
  assert.equal((await rev.post("/api/revenue/taxpayers", { class: "COMPANY", name: "Again", identityNo: "CR-DEZ-11020", taxOffice: "TX-DAM-01" })).body.error, "revenue.taxpayer_exists");
  assert.equal((await rev.post(`/api/revenue/taxpayers/${t.body.tin}/assessments`, { revenueCode: "1201", period: `${Y - 1}`, amount: 500_000, dueDate: `${Y}-01-31` })).status, 200);
  await rev.post("/api/receipts", { revenueCode: "1201", payerName: "شركة الفرات للإسمنت", payerTin: t.body.tin, amount: 200_000, method: "BANK_TRANSFER" });
  const acc = (await rev.get(`/api/revenue/taxpayers/${t.body.tin}`)).body;
  assert.deepEqual([acc.byCode[0].assessed, acc.byCode[0].paid, acc.arrears], [500_000, 200_000, 300_000]);
  assert.equal((await rev.post("/api/receipts", { revenueCode: "1201", payerName: "Someone Else", payerTin: "1234567890", amount: 10, method: "CASH" })).body.error, "revenue.unknown_tin");
});

test("payment system interface, reference data rules, year-end check and the report catalogue", async () => {
  const { DEMO_PAYSYS_KEY } = await import("../src/db/seed.js");
  const body = { bankCode: "INDB", fileDate: today, records: 1, total: 300_000, orders: [{ poNumber: "IB-1", bankRef: "IB-REF-1", valueDate: today, payerName: "Payer", payerBank: "INDB", payerAccount: "SY-INDB-1",
    recipientBank: "CBS", recipientAccount: "SY-CBS-COL-0001", revenueCode: "1201", governorate: "ALE", amount: 300_000 }] };
  const r = await fetch(`${app.base}/api/v1/revenue/payment-orders`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": DEMO_PAYSYS_KEY, "idempotency-key": "paysys-file-0000000001" }, body: JSON.stringify(body) });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal((await q("SELECT source FROM revenue_po_files WHERE bank_code = 'INDB'"))[0].source, "PAYMENT_SYSTEM");
  const hq = await app.as("treasury.hq");
  assert.equal((await hq.post("/api/revenue/banks/INDB/delete")).body.error, "revenue.bank_in_use");
  assert.equal((await hq.post("/api/revenue/banks/PCB/delete")).status, 200);
  const rev = await app.as("cashier.damascus");
  assert.equal((await rev.post("/api/revenue/collectors/COL-DAM-002/remove", { endedOn: today })).body.deleted, true, "never used");
  assert.equal((await rev.post("/api/revenue/collectors/COL-DAM-001/remove", { endedOn: today })).body.deleted, false, "kept, with its statements");
  const ye = (await rev.get(`/api/revenue/year-end/${Y}`)).body;
  assert.equal(ye.complete, false);
  assert.ok(ye.checks.filesNotPosted >= 1);
  const list = (await rev.get("/api/revenue/reports")).body;
  assert.ok(list.length >= 30);
  for (const k of list) assert.equal((await rev.get(`/api/revenue/reports/${k.key}?date=${today}`)).status, 200, k.key);
  const csv = await fetch(`${app.base}/api/revenue/reports/daily_by_code?date=${today}&format=csv`, { headers: { authorization: `Bearer ${(await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "cashier.damascus", password: "pw" }) })).json()).token}` } });
  assert.match(await csv.text(), /^revenue_code,/);
  const ctl = (await rev.get("/api/revenue/control-accounts")).body;
  assert.ok(ctl.find((a: any) => a.code === "INTER_SETTLEMENT").balance < 0, "owed to governorates");
});
