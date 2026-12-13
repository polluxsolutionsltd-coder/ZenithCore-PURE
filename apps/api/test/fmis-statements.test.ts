/**
 * FMIS 4 – Financial statements and year-end close: the cash receipts and payments
 * statement reconciles with the bank accounts; budget versus actual by line with open
 * commitments; notes; a year closes only after it has ended and its checklist is clear,
 * carrying open commitments forward or letting them lapse, closing revenue and
 * expenditure into the accumulated surplus or deficit (signed).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
let cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

const Y = new Date().getFullYear();
const OLD = Y - 3;

test("the cash statement reconciles opening cash, receipts, payments and closing cash", async () => {
  const gl = await app.as("gl.mof");
  const before = (await gl.get("/api/statements/cash")).body;
  assert.equal(before.reconciles, true, JSON.stringify(before.totals));
  assert.equal(before.totals.opening, 1_285_000_000, "legacy opening balances count as opening cash");
  // pay a request and see it in payments and in cash
  const su = await app.as("su.health");
  const d = await su.post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Antibiotics, quarterly order", amount: 300_000 });
  await su.post(`/api/documents/${d.body.id}/submit`);
  await (await app.as("min.health")).post(`/api/documents/${d.body.id}/actions/approve`);
  await (await app.as("rto.damascus")).post(`/api/documents/${d.body.id}/actions/approve`);
  const a = await (await app.as("treasury.hq")).post(`/api/documents/${d.body.id}/actions/authorise`);
  await (await app.as("treasury.hq")).post(`/api/payment-orders/${a.body.paymentOrder.id}/send`);
  const after = (await gl.get("/api/statements/cash")).body;
  assert.equal(after.totals.payments, before.totals.payments + 300_000);
  assert.equal(after.totals.closing, before.totals.closing - 300_000);
  assert.equal(after.reconciles, true);
  assert.ok(after.payments.some((p: any) => p.account === "EXP:2221"));
  assert.equal(after.other.some((o: any) => o.account.startsWith("FA:") || o.account === "NET:FIXED-ASSETS"), false, "memorandum asset accounts stay out");
  assert.equal((await su.get("/api/statements/cash")).status, 403);
});

test("budget versus actual by line, in the line's currency, with open commitments", async () => {
  const su = await app.as("su.health");
  const s = (await su.get("/api/suppliers")).body[0];
  const k = await su.post("/api/commitments", { budgetLineId: "0203-01-2231", supplierId: s.id, description: "Service contract for sterilisers", amount: 450_000 });
  assert.equal(k.body.status, "ACTIVE");
  const st = (await (await app.as("auditor.cofc")).get("/api/statements/budget")).body;
  const l2221 = st.rows.find((r: any) => r.line === "0203-01-2221"), l2231 = st.rows.find((r: any) => r.line === "0203-01-2231");
  assert.deepEqual([l2221.original, l2221.final, l2221.actual, l2221.difference], [6_000_000, 6_000_000, 300_000, 5_700_000]);
  assert.equal(l2231.committed, 450_000);
  assert.equal(st.rows.find((r: any) => r.line === "0203-01-2224").currency, "USD");
  assert.equal(st.foreignLines, 1);
  const n = (await (await app.as("auditor.cofc")).get("/api/statements/notes")).body;
  assert.deepEqual(n.commitments.map((x: any) => [x.ministry_id, x.n, x.outstanding]), [["MIN-0203", 1, 450_000]]);
  assert.deepEqual(n.assets.map((x: any) => x.class), ["BUILDINGS", "MED_EQUIP", "VEHICLES"]);
});

test("the current year cannot be closed before it ends", async () => {
  const hq = await app.as("treasury.hq");
  const ye = (await hq.get(`/api/year-end/${Y}`)).body;
  assert.deepEqual([ye.ready, ye.items[0].key, ye.items[0].ok], [false, "ye.year_ended", false]);
  assert.equal(ye.commitments[0].outcome, "lapse", "no budget line for next year yet");
  const r = await hq.post(`/api/year-end/${Y}/close`);
  assert.equal(r.body.error, "ye.not_ready");
  assert.equal((await (await app.as("gl.mof")).post(`/api/year-end/${Y}/close`)).status, 403);
});

test("a past year closes: periods first, then commitments carried forward or lapsed, revenue and expenditure closed (signed)", async () => {
  const { db } = await import("../src/db/index.js");
  const q = (sql: string, v: any[] = []) => db().query(sql, v);
  // a past year with its budget, a line for the following year, two commitments and some cash movements
  for (const [yr, id] of [[OLD, `${OLD}-0203-01-2221`], [OLD + 1, `${OLD + 1}-0203-01-2221`]] as const) {
    await q(`INSERT INTO budget_lines (id, year, ministry_id, spending_unit_id, fund, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment)
             VALUES ($1,$2,'MIN-0203','SU-0203-01','01','2221','0731','P07','Medicines','أدوية','Médicaments',1000000,1000000)`, [id, yr]);
  }
  const by = (await q("SELECT id FROM users WHERE username = 'su.health'")).rows[0].id;
  const sup = (await q("SELECT id FROM suppliers ORDER BY id LIMIT 1")).rows[0].id;
  await q(`INSERT INTO commitments (ref, year, budget_line_id, spending_unit_id, ministry_id, supplier_id, description, amount, currency, status, created_by)
           VALUES ('CM-OLD-1',$1,$2,'SU-0203-01','MIN-0203',$3,'Framework order for vaccines',250000,'SYP','ACTIVE',$4),
                  ('CM-OLD-2',$1,$2,'SU-0203-01','MIN-0203',$3,'Order never visaed',90000,'SYP','PENDING_VISA',$4)`, [OLD, `${OLD}-0203-01-2221`, sup, by]);
  const put = (d: string, acc: string, dr: number, cr: number, line: string | null = null) =>
    q("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, value_date, budget_line_id) VALUES ('T',$1,$2,$3,'test','T',$4,$5)", [acc, dr, cr, d, line]);
  await put(`${OLD}-03-10`, "BANK:SY-CBS-COL-0001", 1_000, 0); await put(`${OLD}-03-10`, "REV:1401", 0, 1_000);
  await put(`${OLD}-07-20`, "EXP:2221", 600, 0, `${OLD}-0203-01-2221`); await put(`${OLD}-07-20`, "BANK:SY-CBS-TSA-0001", 0, 600);

  const hq = await app.as("treasury.hq");
  let ye = (await hq.get(`/api/year-end/${OLD}`)).body;
  assert.deepEqual(ye.items.filter((i: any) => !i.ok).map((i: any) => i.key), ["ye.periods_closed"]);
  assert.equal(ye.items.find((i: any) => i.key === "ye.periods_closed").params.periods, `${OLD}-03, ${OLD}-07`);
  assert.deepEqual(ye.commitments.map((k: any) => `${k.ref}:${k.outcome}`), ["CM-OLD-1:carry", "CM-OLD-2:lapse"]);
  assert.equal((await hq.post(`/api/year-end/${OLD}/close`)).body.error, "ye.not_ready");
  assert.equal((await hq.post(`/api/ledger/periods/${OLD}-03/close`)).body.status, "CLOSED");
  assert.equal((await hq.post(`/api/ledger/periods/${OLD}-07/close`)).body.status, "CLOSED");

  const r = await hq.post(`/api/year-end/${OLD}/close`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.revenue, r.body.expenditure, r.body.surplus, r.body.carried, r.body.lapsed], [1_000, 600, 400, 1, 1]);
  assert.equal((await hq.post(`/api/year-end/${OLD}/close`)).body.error, "ye.already_closed");

  const ks = (await q("SELECT ref, status, year, amount::float8 AS amount, carried_from FROM commitments WHERE ref LIKE 'CM-OLD-%' OR carried_from IS NOT NULL ORDER BY id")).rows;
  assert.deepEqual(ks.map((k: any) => `${k.ref.startsWith("CM-OLD") ? k.ref : "new"}:${k.status}:${k.year}:${k.amount}`),
    ["CM-OLD-1:CLOSED:" + OLD + ":250000", "CM-OLD-2:CANCELLED:" + OLD + ":90000", `new:ACTIVE:${OLD + 1}:250000`]);

  const gl = await app.as("gl.mof");
  const tb = (await gl.get(`/api/ledger/trial-balance?from=${OLD}-01-01&to=${OLD}-12-31`)).body;
  assert.equal(tb.balanced, true);
  assert.deepEqual(tb.rows.filter((x: any) => x.code === "REV:1401" || x.code === "EXP:2221").map((x: any) => x.closing), [0, 0], "revenue and expenditure closed");
  const cash = (await gl.get(`/api/statements/cash?year=${OLD}`)).body;
  assert.deepEqual([cash.totals.receipts, cash.totals.payments, cash.reconciles, cash.close.signatureValid], [1_000, 600, true, true], "the statement still shows the year's flows");
  const next = (await hq.get(`/api/year-end/${OLD + 1}`)).body;
  assert.equal(next.items.find((i: any) => i.key === "ye.previous_closed").ok, true);
});
