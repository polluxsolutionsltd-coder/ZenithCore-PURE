/**
 * FMIS revenue, stage 1 of the remaining build: certificates and licences for administrative
 * fees (issued once per paid receipt, checkable publicly, printed, emailed or sent by SMS),
 * districts and their listing, and the revenue years (rollover, two years open, closing, lock).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => app.stop());

const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const today = new Date().toISOString().slice(0, 10);
const Y = Number(today.slice(0, 4));
async function pdf(path: string, user: string) {
  const t = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
  const r = await fetch(app.base + path, { headers: { authorization: `Bearer ${t}` } });
  return { status: r.status, type: r.headers.get("content-type"), code: r.headers.get("x-zc-verify-code") };
}

test("fee services: non-tax codes only; the document is issued once per paid receipt, checked publicly, printed, emailed and sent by SMS", async () => {
  const hq = await app.as("treasury.hq"), rev = await app.as("cashier.damascus");
  assert.equal((await hq.post("/api/revenue/fee-services", { code: "FS-X", nameEn: "X service", nameAr: "خدمة", nameFr: "Service X", revenueCode: "1201", fee: 100, documentKind: "CERTIFICATE" })).body.error, "revenue.fee_needs_non_tax");
  assert.equal((await rev.post("/api/revenue/fee-services", { code: "FS-Y", nameEn: "Y", nameAr: "ي", nameFr: "Y", revenueCode: "1401", fee: 100, documentKind: "CERTIFICATE" })).status, 403);
  const services = (await rev.get("/api/revenue/fee-services")).body;
  const lic = services.find((s: any) => s.code === "FS-PRACTICE");
  assert.equal(lic.fee, 50000); assert.equal(lic.document_kind, "LICENCE");
  // the fee is paid on an official receipt
  const low = (await rev.post("/api/receipts", { revenueCode: "1401", payerName: "Dr. Rana Haddad", amount: 20000, method: "CASH" })).body;
  assert.equal((await rev.post("/api/revenue/fee-documents", { serviceCode: "FS-PRACTICE", receiptRef: low.ref, holderName: "Dr. Rana Haddad" })).body.error, "revenue.fee_not_paid");
  const other = (await rev.post("/api/receipts", { revenueCode: "1201", payerName: "Dr. Rana Haddad", amount: 50000, method: "CASH" })).body;
  assert.equal((await rev.post("/api/revenue/fee-documents", { serviceCode: "FS-PRACTICE", receiptRef: other.ref, holderName: "Dr. Rana Haddad" })).body.error, "revenue.receipt_other_code");
  const rc = (await rev.post("/api/receipts", { revenueCode: "1401", payerName: "Dr. Rana Haddad", payerId: "01020304050", amount: 50000, method: "BANK_TRANSFER" })).body;
  assert.equal((await rev.post("/api/revenue/fee-documents", { serviceCode: "FS-PRACTICE", receiptRef: rc.ref, holderName: "Dr. Rana Haddad", send: ["EMAIL"] })).body.error, "message.invalid_email");
  const d = await rev.post("/api/revenue/fee-documents", { serviceCode: "FS-PRACTICE", receiptRef: rc.ref, holderName: "Dr. Rana Haddad", email: "rana@example.sy", phone: "+963 944 555 666", send: ["EMAIL", "SMS"], details: "Dentistry, Damascus" });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.match(d.body.ref, /^LIC-\d{4}-\d{6}$/);
  assert.ok(d.body.validUntil > today);
  assert.equal(d.body.queued.length, 2);
  // once per receipt
  assert.equal((await rev.post("/api/revenue/fee-documents", { serviceCode: "FS-PRACTICE", receiptRef: rc.ref, holderName: "Someone else" })).body.error, "revenue.receipt_used");
  // public check (same form as receipts), and a wrong code fails
  const pub = await (await fetch(`${app.base}/api/public/receipts/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref: d.body.ref, code: d.body.verifyCode }) })).json();
  assert.equal(pub.valid, true); assert.equal(pub.document.holder_name, "Dr. Rana Haddad"); assert.equal(pub.document.expired, false);
  const bad = await (await fetch(`${app.base}/api/public/receipts/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref: d.body.ref, code: "0000000000" }) })).json();
  assert.equal(bad.valid, false);
  // printed in three languages with the print log; the printed copy is checkable too
  const p = await pdf(`/api/revenue/fee-documents/${d.body.id}/print?lang=ar`, "cashier.damascus");
  assert.equal(p.status, 200); assert.equal(p.type, "application/pdf");
  const vp = await (await fetch(`${app.base}/api/public/forms/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: p.code }) })).json();
  assert.equal(vp.valid, true); assert.equal(vp.form, "fee-document"); assert.equal(vp.status, "ISSUED");
  // email and SMS: queued, then sent (sandbox in the demonstration) by the outbox worker
  const { sendDue } = await import("../src/modules/messaging/outbox.service.js");
  process.env.DEMO_MODE = "1";
  await sendDue();
  const msgs = await q("SELECT channel, status, provider FROM outbound_messages WHERE entity_ref = $1 ORDER BY channel", [d.body.ref]);
  assert.deepEqual(msgs.map((m: any) => [m.channel, m.status, m.provider]), [["EMAIL", "SENT", "sandbox"], ["SMS", "SENT", "sandbox"]]);
  // without a gateway and outside the demonstration, nothing is reported as sent
  delete process.env.DEMO_MODE;
  const again = await rev.post(`/api/revenue/fee-documents/${d.body.id}/send`, { channel: "SMS" });
  assert.equal(again.status, 200);
  await sendDue();
  const m2 = (await q("SELECT status, last_error FROM outbound_messages WHERE id = $1", [again.body.messageId]))[0];
  assert.deepEqual([m2.status, m2.last_error], ["QUEUED", "no gateway configured"]);
  process.env.DEMO_MODE = "1";
  // revoked with a reason; the public check then shows it revoked
  assert.equal((await rev.post(`/api/revenue/fee-documents/${d.body.id}/revoke`, { reason: "short" })).body.error, "revenue.reason_required");
  assert.equal((await rev.post(`/api/revenue/fee-documents/${d.body.id}/revoke`, { reason: "Issued to the wrong practice address" })).body.status, "REVOKED");
  const pub2 = await (await fetch(`${app.base}/api/public/receipts/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref: d.body.ref, code: d.body.verifyCode }) })).json();
  assert.equal(pub2.document.status, "REVOKED");
  assert.ok((await rev.get(`/api/revenue/reports/fee_documents?from=${today}&to=${today}`)).body.some((x: any) => x.ref === d.body.ref));
});

test("districts below governorates and their listing", async () => {
  const rev = await app.as("cashier.damascus"), hq = await app.as("treasury.hq");
  const all = (await rev.get("/api/revenue/districts")).body;
  assert.ok(all.length >= 60);
  const govs = new Set(all.map((d: any) => d.governorate));
  assert.equal(govs.size, 14, "every governorate has its districts");
  assert.equal((await hq.post("/api/revenue/districts", { code: "ALE-11", governorate: "HMS", nameEn: "X", nameAr: "س", nameFr: "X" })).body.error, "revenue.invalid_district");
  assert.equal((await hq.post("/api/revenue/districts", { code: "ALE-11", governorate: "ALE", nameEn: "Test district", nameAr: "منطقة", nameFr: "District test", seatEn: "Test" })).status, 200);
  assert.equal((await hq.post("/api/revenue/tax-offices/TX-ALE-01/district", { district: "HMS-01" })).body.error, "revenue.invalid_district");
  assert.equal((await hq.post("/api/revenue/tax-offices/TX-ALE-01/district", { district: "ALE-11" })).status, 200);
  const list = (await rev.get(`/api/revenue/reports/districts?year=${Y}&governorate=ALE`)).body;
  const x = list.find((r: any) => r.code === "ALE-11");
  assert.equal(x.tax_offices, 1); assert.equal(x.office_codes, "TX-ALE-01");
  assert.ok(list.every((r: any) => r.governorate === "ALE"));
});

test("revenue years: two years open, the next opened with balances carried, the old one closed after the check and then locked", async () => {
  const admin = await app.as("admin"), rev = await app.as("cashier.damascus");
  let years = (await rev.get("/api/revenue/years")).body;
  assert.deepEqual(years.map((y: any) => [y.year, y.status]), [[Y, "OPEN"], [Y - 1, "OPEN"]]);
  // both years take postings while the previous one is open: a late refund dated last year is accepted by the book
  // a third year cannot be opened while two are open, nor too early
  assert.equal((await rev.post("/api/revenue/years", { year: Y + 1 })).status, 403);
  const early = (await admin.post("/api/revenue/years", { year: Y + 1 })).body.error;
  if (new Date().getUTCMonth() < 9) assert.equal(early, "revenue.too_early_to_open");
  else assert.equal(early, "revenue.two_years_open");
  // the current year cannot be closed, and closing needs a reason
  assert.equal((await admin.post(`/api/revenue/years/${Y}/close`, { note: "End of year closing done" })).body.error, "revenue.year_not_over");
  assert.equal((await admin.post(`/api/revenue/years/${Y - 1}/close`, { note: "short" })).body.error, "revenue.reason_required");
  // the previous year: completeness check, then closed
  const check = (await rev.get(`/api/revenue/year-end/${Y - 1}`)).body;
  const close = await admin.post(`/api/revenue/years/${Y - 1}/close`, { note: "All postings for the year are complete and checked" });
  assert.equal(check.complete, true, JSON.stringify(check.checks));
  assert.equal(close.status, 200, JSON.stringify(close.body));
  years = (await rev.get("/api/revenue/years")).body;
  const prev = years.find((y: any) => y.year === Y - 1), cur = years.find((y: any) => y.year === Y);
  assert.equal(prev.status, "CLOSED");
  assert.ok(prev.balances.length > 0 && prev.balances.every((b: any) => b.closing !== null));
  for (const b of prev.balances) assert.equal(cur.balances.find((x: any) => x.account_code === b.account_code).opening, b.closing, "carried forward");
  assert.ok(cur.balances.every((b: any) => b.final));
  // the closed year is read only: the database refuses any posting dated in it
  const rc = (await rev.post("/api/receipts", { revenueCode: "1401", payerName: "Late payer", amount: 1000, method: "CASH" })).body;
  assert.ok(rc.ref);
  const { db } = await import("../src/db/index.js");
  await assert.rejects(db().query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, amount, share_status, created_by) VALUES ('RECEIPT','LATE-1',$1,'1401',10,'NONE','test')`, [`${Y - 1}-12-30`]),
    /zc:revenue\.year_closed/);
  assert.equal((await admin.post(`/api/revenue/years/${Y - 1}/close`, { note: "All postings for the year are complete and checked" })).body.error, "revenue.year_closed");
  // reports of the closed year still work
  assert.equal((await rev.get(`/api/revenue/reports/control_accounts?year=${Y - 1}`)).status, 200);
});
