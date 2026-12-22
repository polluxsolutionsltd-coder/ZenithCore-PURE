// Browser rehearsal – stage 5 of the remaining build: expenditure and accounts payable (FP 4), fresh seed.
//  1. A supplier lodges an invoice on the claims portal (Arabic); the spending unit registers it and the
//     advance is recovered (French); a dearer invoice needs a commitment increase, approved by the ministry.
//  2. Treasury HQ reverses an authorisation before payment (English); prints cheques and the usage report;
//     a cash authorisation is prepared by the regional treasury and sent by HQ.
//  3. Payments to a vendor are frozen (password asked again) and unfrozen by a super user.
//  4. Last year's incomplete contract is registered again on this year's budget.
//  5. Vendor enquiry and history; payment data; year end: orders marked, last year's invoices archived.
//  6. The Item Master with price variance (Arabic).
// Usage: node scripts/e2e-fmis-expenditure-stage5.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-expenditure-stage5";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${user} ${method} ${path} → ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
let n = 0;
const shot = async name => page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: true });
async function login(user, lang) {
  await page.goto(BASE + "/#/inbox");
  await page.evaluate(l => { localStorage.removeItem("zc.token"); localStorage.removeItem("zc.mustChange"); localStorage.setItem("zc.lang", l); }, lang);
  await page.reload();
  await page.locator("input[autocomplete=username]").fill(user);
  await page.locator("input[type=password]").fill(PW);
  await page.locator("form button.btn.primary").click();
  await page.waitForSelector("header.top");
}
const go = async hash => { await page.goto(BASE + "/#" + hash); await page.reload(); await page.waitForSelector("main h1"); };
const tab = async name => { await page.getByRole("tab", { name, exact: true }).click(); };

const YEAR = new Date().getFullYear();
const today = new Date().toISOString().slice(0, 10);
async function toAuthorised(id, amount) {
  await api("su.health", "POST", `/api/documents/${id}/submit`);
  await api("min.health", "POST", `/api/documents/${id}/actions/approve`);
  if (amount >= 500_000) await api("fc.health", "POST", `/api/documents/${id}/actions/grant_visa`);
  await api("rto.damascus", "POST", `/api/documents/${id}/actions/approve`);
  return api("treasury.hq", "POST", `/api/documents/${id}/actions/authorise`);
}

// 0. A purchase order with a 20% advance, the advance paid out (API)
const req = await api("su.health", "POST", "/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 1, description: "SAMPLE: gloves and water for the clinics", advancePercent: 20,
  items: [{ itemCode: "42132203", description: "Examination gloves (box of 100)", quantity: 10, unitPrice: 30_000 }, { itemCode: "50202301", description: "Bottled drinking water (1.5 l)", quantity: 50, unitPrice: 3_000 }] });
const lpo = req.purchaseOrder.ref;
const adv = (await api("su.health", "GET", "/api/requisitions")).find(r => r.ref === req.ref);
must(adv.advance_ref, "advance not raised");
const advRow = (await api("su.health", "GET", "/api/documents")).find(d => d.ref === adv.advance_ref);
await toAuthorised(advRow.id, 90_000);

// 1. The supplier lodges an invoice on the portal (Arabic)
await login("sup.alsham", "ar");
await go("/supplier");
await page.getByTestId("portal-orders").waitFor();
const inv = page.getByTestId("invoice-form");
await inv.locator("select").first().selectOption(lpo);
await inv.locator("input").nth(0).fill("ASM-7001");
await inv.getByRole("combobox").nth(1).selectOption("Examination gloves (box of 100)");
await inv.locator("tbody input").nth(0).fill("6");
await inv.locator("tbody input").nth(1).fill("30000");
await shot("portal-lodge-ar");
await inv.locator("button.btn.primary").click();
await page.getByTestId("portal-claims").waitFor();
await page.getByTestId("portal-claims").getByText("ASM-7001").waitFor();
await shot("portal-claims-ar");

// the unit registers it: the advance is recovered in proportion (French)
await login("su.health", "fr");
await go("/payables/invoices");
await page.getByTestId("inv-ASM-7001").getByRole("button", { name: "Enregistrer", exact: true }).click();
await page.locator(".note.ok").waitFor();
await shot("invoice-registered-fr");
const i1 = (await api("su.health", "GET", "/api/invoices")).find(i => i.invoice_no === "ASM-7001");
must(i1.advance_offset === 36_000 && i1.net === 144_000, `offset ${i1.advance_offset} net ${i1.net}`);
// a dearer second invoice: the commitment is increased first, approved by the ministry
const second = { orderRef: lpo, invoiceNo: "ASM-7002", invoiceDate: today, dueDate: today, paymentMethod: "CHEQUE",
  lines: [{ description: "Examination gloves (box of 100)", quantity: 4, unitPrice: 30_000 }, { description: "Bottled drinking water (1.5 l)", quantity: 50, unitPrice: 3_800 }] };
const over = await fetch(`${BASE}/api/invoices`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens["su.health"]}` }, body: JSON.stringify(second) }).then(r => r.json());
must(over.error === "invoice.exceeds_commitment", "dearer invoice not stopped");
const k = (await api("su.health", "GET", "/api/commitments?status=open")).find(c => c.ref === req.commitment.ref);
await api("su.health", "POST", "/api/commitment-increases", { commitmentId: k.id, amount: over.details.excess, invoiceNo: "ASM-7002", reason: "SAMPLE: water price rose since the order" });
await login("min.health", "en");
await go("/payables/increases");
await page.getByTestId("increases").waitFor();
await shot("increase-to-approve");
await page.getByTestId("increases").getByRole("button", { name: /Approve/ }).first().click();
await page.locator(".note.ok").waitFor();
const i2 = await api("su.health", "POST", "/api/invoices", second);
must(i2.advanceOffset === 54_000, `second offset ${i2.advanceOffset}`);

// 2. Treasury HQ reverses an authorisation before payment (English)
const a1 = await toAuthorised(i1.document_id, 144_000);
must(a1.status === "AUTHORISED", "not authorised");
await login("treasury.hq", "en");
await go(`/documents/${i1.document_id}`);
await page.getByRole("button", { name: "Reverse the authorisation" }).first().click();
await page.getByTestId("po-cancel").locator("textarea").fill("SAMPLE: the supplier asked to correct the invoice date");
await shot("reverse-authorisation");
await page.getByTestId("po-cancel").locator("button.btn.danger").click();
await page.waitForTimeout(600);
must((await api("treasury.hq", "GET", `/api/documents/${i1.document_id}`)).status === "AWAITING_HQ", "not reversed");
await api("treasury.hq", "POST", `/api/documents/${i1.document_id}/actions/authorise`);

// cheques printed in sequence, with the usage report
const a2 = await toAuthorised(i2.document.id, 256_000);
must(a2.paymentOrder.method === "CHEQUE", "not a cheque order");
await go("/payables/cheques");
await page.getByTestId("awaiting-cheques").waitFor();
await page.getByTestId("awaiting-cheques").getByRole("checkbox").first().check();
await page.getByTestId("print-cheques").locator("input").nth(1).fill("TRE-HQ cheque printer 1");
await page.getByTestId("print-cheques").locator("button.btn.primary").click();
await page.locator(".note.ok").waitFor();
await shot("cheques-printed");
const batch = (await api("treasury.hq", "GET", "/api/cheques?status=ISSUED"))[0];
must(batch.cheque_no === 700001, `cheque ${batch.cheque_no}`);
const pdf = async (user, path) => { const r = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${tokens[user]}` } }); must(r.ok, `${path} → ${r.status}`); const b = Buffer.from(await r.arrayBuffer()); must(b.subarray(0, 8).toString() === "%PDF-1.4", "not PDF/A-1"); return b; };
fs.writeFileSync(`${OUT}/cheque-usage-en.pdf`, await pdf("treasury.hq", `/api/print/cheque-usage/1?lang=en`));

// cash released through a bank for a remote unit: prepared by the regional treasury, sent by HQ
const s4 = (await api("su.health", "GET", "/api/suppliers")).find(s => s.id === 4);
const cashDoc = await api("su.health", "POST", "/api/documents", { budgetLineId: "0203-01-2231", supplierName: s4.name, supplierIban: s4.iban, description: "SAMPLE: travel allowances, vaccination campaign", amount: 220_000, paymentMethod: "CASH" });
const ca = await toAuthorised(cashDoc.id, 220_000);
const advice = await api("rto.damascus", "POST", "/api/cash-advices", { paymentOrderId: ca.paymentOrder.id, branchCode: "CBOS-DEZ-03", releaseDate: today, collectorName: "SAMPLE Khaled Al-Ali", collectorIdNo: "01020304050", employeeNo: "EMP-00003", purpose: "Travel allowances, vaccination campaign" });
await go("/payables/cash");
await page.getByTestId(`cda-${advice.ref}`).getByRole("button", { name: "Send" }).click();
await page.locator(".note.ok").waitFor();
await shot("cash-advice-sent");
fs.writeFileSync(`${OUT}/cash-advice-ar.pdf`, await pdf("treasury.hq", `/api/print/cash-advice/${advice.id}?lang=ar`));

// 3. Payments to a vendor frozen (password again), unfrozen by a super user
await go("/payables/freezes");
const fz = page.getByTestId("pfreeze-form");
await fz.locator("select").first().selectOption("4");
await fz.locator("input:not([type=checkbox]):not([type=password])").last().fill("SAMPLE: investigation by the inspectorate");
await fz.locator("input[type=password]").fill(PW);
await fz.locator("button.btn.danger").click();
await page.locator(".note.ok").waitFor();
await shot("payments-frozen");
await login("super.support", "en");
await go("/payables/freezes");
const row = page.getByTestId("payment-freezes").locator("tbody tr").first();
await row.locator("input").first().fill("Investigation closed with no finding");
await row.locator("input[type=password]").fill(PW);
await row.getByRole("button", { name: "Unfreeze" }).click();
await page.locator(".note.ok").waitFor();
await shot("payments-unfrozen");

// 4. Last year's incomplete contract registered again on this year's budget
const old = (await api("proc.health", "GET", "/api/contracts?status=open")).find(c => c.ref === `CT-${YEAR - 1}-900001`);
await login("proc.health", "en");
await go(`/contracts/${old.id}`);
await page.getByRole("button", { name: "Register again in this year" }).click();
const rr = page.getByTestId("reregister-form");
await rr.locator("input").nth(1).fill("1000000");
await rr.locator("select").first().selectOption("0203-01-2231");
await shot("reregister");
await rr.locator("button.btn.primary").click();
await page.locator(".note.ok").waitFor();
await shot("reregistered");

// 5. Vendor enquiry, payment data and the year end (English)
await login("treasury.hq", "en");
await go("/payables/vendors");
await page.getByLabel("Search", { exact: true }).fill("AL-SH");
await page.getByTestId("vendor-hits").waitFor();
await page.getByTestId("vendor-hits").getByRole("button", { name: "Vendor history" }).first().click();
await page.getByTestId("vendor-history").waitFor();
await shot("vendor-enquiry");
await go("/payables/analysis");
await page.getByTestId("analysis").waitFor();
await shot("payment-data");
await go("/payables/yearend");
await page.locator("select").first().selectOption(String(YEAR - 1));
await page.getByTestId("ye-actions").getByRole("button", { name: "Mark completed orders" }).click();
await page.locator(".note.ok").waitFor();
await page.getByTestId("ye-actions").getByRole("button", { name: "Move invoices off line" }).click();
await page.getByText(/1 invoices moved off line/).waitFor();
await shot("year-end");
fs.writeFileSync(`${OUT}/year-end-by-vendor.pdf`, await pdf("treasury.hq", `/api/year-end/reports/by_vendor?year=${YEAR}&format=pdf&lang=en`));

// 6. The Item Master and price variance (Arabic)
await login("budget.mof", "ar");
await go("/payables/items");
await page.getByTestId("items").waitFor();
await shot("item-master-ar");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`Expenditure stage 5 rehearsal passed: ${n} screenshots in ${OUT}`);
