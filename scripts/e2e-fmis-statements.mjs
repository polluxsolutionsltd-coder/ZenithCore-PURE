// Browser rehearsal – FMIS 4 Financial statements and year-end close (fresh seed; needs the CBS sandbox).
// Setup through the API: two revenue receipts and a settled payment.
// Treasury HQ reads the statement of cash receipts and payments, which reconciles with
// the bank accounts (English); the auditor compares budget with actual amounts (Arabic)
// and reads the notes on commitments and fixed assets (French); the year-end checklist
// shows what still stands between the current year and its close (English).
// Usage: node scripts/e2e-fmis-statements.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-statements";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });

// setup through the API: two receipts and a settled payment, so the statements have flows to show
const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${user} ${path}: ${JSON.stringify(j)}`);
  return j;
}
await api("cashier.damascus", "POST", "/api/receipts", { revenueCode: "1401", payerName: "Damascus Trading Co.", amount: 2500000, method: "BANK_TRANSFER" });
await api("cashier.damascus", "POST", "/api/receipts", { revenueCode: "1201", payerName: "Barada Pharmaceuticals", amount: 900000, method: "CHEQUE" });
const doc = await api("su.health", "POST", "/api/documents", { budgetLineId: "0203-01-2221", supplierName: "Al-Sham Medical Supplies", supplierIban: "SY600010000000123456789012", description: "Antibiotics, quarterly order", amount: 1200000 });
await api("su.health", "POST", `/api/documents/${doc.id}/submit`, {});
await api("min.health", "POST", `/api/documents/${doc.id}/actions/approve`, {});
await api("fc.health", "POST", `/api/documents/${doc.id}/actions/grant_visa`, {});
await api("rto.damascus", "POST", `/api/documents/${doc.id}/actions/approve`, {});
const auth = await api("treasury.hq", "POST", `/api/documents/${doc.id}/actions/authorise`, {});
await api("treasury.hq", "POST", `/api/payment-orders/${auth.paymentOrder.id}/send`, {});

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
let n = 0;
const shot = async name => { await page.evaluate(() => window.scrollTo(0, 0)); return page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: true }); };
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

// 1. Cash receipts and payments, reconciled (English)
await login("treasury.hq", "en");
await go("/statements/cash");
await page.waitForSelector("[data-testid=fs-reconciles].ok");
await shot("cash-statement");

// 2. Budget compared with actual amounts (Arabic)
await login("auditor.cofc", "ar");
await go("/statements/budget");
await page.waitForSelector("[data-testid=budget-statement] tbody tr");
await shot("budget-vs-actual-ar");

// 3. Notes: commitments outstanding and fixed assets (French)
await login("auditor.cofc", "fr");
await go("/statements/notes");
await page.waitForSelector("[data-testid=note-assets] tbody tr");
await shot("notes-fr");

// 4. Year-end checklist for the current year (English)
await login("treasury.hq", "en");
await go("/statements/yearend");
await page.waitForSelector("[data-testid=ye-checklist] li");
await shot("year-end-checklist");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`FMIS financial statements rehearsal passed – ${n} screenshots in ${OUT}/`);
