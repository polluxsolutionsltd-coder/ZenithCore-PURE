// Browser rehearsal – GRP 4 Fixed assets and stores (fresh seed; needs the CBS sandbox).
// Setup through the API: a capital payment for patient monitors is authorised and settled.
// The stores officer sees the register brought from the legacy system (Arabic) and
// registers the monitors bought with the payment (English); the accountant runs last
// month's depreciation and signs (French); a written-off ambulance is disposed with the
// ministry's approval (English); the stores officer submits an issue of insulin to a directorate (Arabic).
// Usage: node scripts/e2e-grp-assets.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-assets";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });

// setup: a settled payment on the medical equipment line
const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${user} ${path}: ${JSON.stringify(j)}`);
  return j;
}
const doc = await api("su.health", "POST", "/api/documents", { budgetLineId: "0203-01-3121", supplierName: "Al-Sham Medical Supplies", supplierIban: "SY600010000000123456789012", description: "Patient monitors and a defibrillator for the ICU", amount: 4800000 });
await api("su.health", "POST", `/api/documents/${doc.id}/submit`, {});
await api("min.health", "POST", `/api/documents/${doc.id}/actions/approve`, {});
await api("fc.health", "POST", `/api/documents/${doc.id}/actions/grant_visa`, {});
await api("rto.damascus", "POST", `/api/documents/${doc.id}/actions/approve`, {});
const auth = await api("treasury.hq", "POST", `/api/documents/${doc.id}/actions/authorise`, {});
const sent = await api("treasury.hq", "POST", `/api/payment-orders/${auth.paymentOrder.id}/send`, {});
if (sent.status !== "SETTLED") throw new Error("payment not settled: " + sent.status);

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

// 1. The register brought from the legacy system (Arabic)
await login("stores.health", "ar");
await page.waitForSelector("[data-testid=assets] tbody tr");
await shot("asset-register-ar");

// 2. Register the monitors bought with the settled payment (English)
await login("stores.health", "en");
await go("/assets/capitalise");
await page.getByRole("button", { name: "Register assets" }).click();
const f = page.getByTestId("capitalise-form");
await f.getByTestId("item-0").getByLabel("Description").fill("Patient monitor ×2");
await f.getByTestId("item-0").getByLabel("Location").fill("Al-Mouwasat Hospital, ICU");
await f.getByTestId("item-0").getByLabel("Custodian").fill("Head nurse, ICU");
await f.getByTestId("item-0").getByLabel("Cost").fill("3000000");
await f.getByRole("button", { name: "Add another asset" }).click();
await f.getByTestId("item-1").getByLabel("Description").fill("Defibrillator");
await f.getByTestId("item-1").getByLabel("Location").fill("Al-Mouwasat Hospital, emergency");
await f.getByTestId("item-1").getByLabel("Cost").fill("1800000");
await shot("capitalise-payment");
await f.getByRole("button", { name: "Register", exact: true }).click();
await page.waitForSelector("text=2 assets registered");
await go("/assets/register");
await page.waitForSelector("text=From payment request");
await shot("register-after-capitalisation");

// 3. The accountant runs last month's depreciation and signs (French)
await login("gl.mof", "fr");
await go("/assets/depreciation");
await page.getByRole("button", { name: /Calculer l’amortissement/ }).click();
await page.waitForSelector("[data-testid=runs] .chip.ok");
await shot("depreciation-run-fr");

// 4. Disposal of the ambulance: requested by stores, approved by the ministry (English)
await login("stores.health", "en");
await go("/assets/register");
const amb = page.locator("[data-testid^=fa-]", { hasText: "Ambulance" });
await amb.getByPlaceholder("Note").fill("Written off after a road accident");
await amb.getByPlaceholder("Proceeds").fill("400000");
await amb.getByRole("button", { name: "Request disposal" }).click();
await page.waitForSelector("text=sent to the ministry");
await login("min.health", "en");
await go("/assets/register");
await page.locator("[data-testid^=fa-]", { hasText: "Ambulance" }).getByRole("button", { name: "Approve disposal and sign" }).click();
await page.waitForSelector("text=disposed.");
await shot("disposal-approved");

// 5. Stores: an issue voucher for insulin to the directorate, submitted into the stores workflow (Arabic)
await login("stores.health", "ar");
await go("/assets/stores/new");
const m = page.getByTestId("store-new");
await m.getByRole("tab", { name: "صرف مواد" }).click();
await m.getByLabel("الوحدة الإنفاقية").selectOption("SU-0203-01");
await m.getByLabel("ملاحظة").fill("Endocrinology ward");
await m.getByLabel("المادة 1").selectOption(await m.getByLabel("المادة 1").locator("option", { hasText: "MED-INS-10" }).getAttribute("value"));
await m.getByLabel("الكمية 1").fill("100");
await m.getByRole("button", { name: "إنشاء وتقديم" }).click();
await page.waitForSelector("[data-testid=store-doc]");
await page.getByTestId("store-doc").getByText("مقدَّم").first().waitFor();
await shot("stores-issue-ar");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`GRP assets and stores rehearsal passed – ${n} screenshots in ${OUT}/`);
