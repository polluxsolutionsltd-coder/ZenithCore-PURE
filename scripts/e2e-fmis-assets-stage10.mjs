// Browser rehearsal – stage 10 of the remaining build: fixed assets (FP 9).
//  1. Stores registers ten hospital beds from a template, with quantity, model and insurance; opens the full record (English).
//  2. Stores requests the transfer of two beds to the Ministry of Education (English).
//  3. The ministry approves and signs; the two beds become their own record in the other ministry (Arabic).
//  4. The accountant requests a revaluation of the ambulance; the ministry approves; the revaluation report (English).
//  5. Reports: assets by location with the map by governorate; movements; insurance (French).
//  6. Stores reverses the transfer; the beds are whole again. Templates (English).
// Usage: node scripts/e2e-fmis-assets-stage10.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-assets-stage10";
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
const TODAY = new Date().toISOString().slice(0, 10);

// 1. Register from a template (English)
await login("stores.health", "en");
await go("/assets/register");
await page.getByRole("button", { name: "Add an asset from the legacy register" }).click();
const form = page.getByTestId("legacy-asset");
await form.getByTestId("legacy-template").selectOption("HOSP-BED");
await form.getByLabel("Location").fill("Al-Mouwasat Hospital, ward 3");
await form.getByLabel("Cost", { exact: true }).fill("10000000");
await form.getByLabel("Acquired").fill("2024-01-15");
await form.locator("summary").click();
await form.getByLabel("Quantity").fill("10");
await form.getByLabel("Model").fill("Electric bed (SAMPLE)");
await form.getByLabel("Insurance carrier").fill("Syrian Insurance Company (SAMPLE)");
await form.getByLabel("Insured value").fill("9000000");
await shot("register-from-template-en");
await form.getByRole("button", { name: "Register", exact: true }).click();
await page.getByRole("status").filter({ hasText: /FA-/ }).waitFor();
const beds = (await api("stores.health", "GET", "/api/assets")).find(a => a.description === "Hospital bed, electric");
must(beds && beds.qty === 10, "ten beds registered");
await page.getByRole("button", { name: `Details ${beds.tag}` }).click();
await page.getByTestId("asset-detail").waitFor();
await page.getByTestId("asset-detail").getByText("Electric bed (SAMPLE)").waitFor();
await shot("asset-record-en");

// 2. Request the transfer of two beds (English)
await page.getByTestId("fa-txn").click();
await page.getByTestId("txn-kind").selectOption("TRANSFER");
await page.getByTestId("txn-qty").fill("2");
await page.getByTestId("txn-to").selectOption("MIN-0410");
await page.getByTestId("txn-reason").fill("Two beds lent to the school health programme in Aleppo");
await shot("transfer-request-en");
await page.getByTestId("txn-request").click();
await page.getByTestId("asset-detail").getByRole("status").waitFor();
const t = (await api("stores.health", "GET", "/api/assets/transactions?status=REQUESTED")).find(x => x.tag === beds.tag);
must(t && t.kind === "TRANSFER", "transfer requested");

// 3. The ministry approves and signs (Arabic)
await login("min.health", "ar");
await go("/assets/transactions");
await page.getByTestId(`txn-${t.ref}`).waitFor();
await shot("transfer-awaiting-ar");
await page.getByTestId(`txn-${t.ref}`).getByTestId("txn-approve").click();
await page.getByRole("status").filter({ hasText: t.ref }).waitFor();
const after = await api("stores.health", "GET", `/api/assets/${beds.id}`);
must(after.qty === 8 && after.parts.length === 1, `beds split (${after.qty})`);
const part = await api("admin", "GET", `/api/assets/${after.parts[0].id}`);
must(part.ministry_id === "MIN-0410" && part.transferred_from === "MIN-0203", "part in the other ministry");
await shot("transfer-approved-ar");

// 4. Revaluation (English)
const ambulance = (await api("gl.mof", "GET", "/api/assets")).find(a => a.description === "Ambulance, 4x4");
await login("gl.mof", "en");
await go("/assets/register");
await page.getByRole("button", { name: `Details ${ambulance.tag}` }).click();
await page.getByTestId("fa-txn").click();
await page.getByTestId("txn-kind").selectOption("REVALUE");
await page.getByTestId("txn-value").fill("8000000");
await page.getByTestId("txn-reason").fill("Market valuation by the ministry's committee");
await page.getByTestId("txn-request").click();
await page.getByTestId("asset-detail").getByRole("status").waitFor();
const rv = (await api("gl.mof", "GET", "/api/assets/transactions?status=REQUESTED")).find(x => x.tag === ambulance.tag);
await api("min.health", "POST", `/api/assets/transactions/${rv.id}/decision`, { decision: "approve" });
await go("/assets/reports");
await page.getByTestId("fa-report").selectOption("revaluation");
await page.getByTestId("fa-report-rows").getByText(ambulance.tag).waitFor();
await shot("revaluation-report-en");

// 5. Reports (French)
await login("stores.health", "fr");
await go("/assets/reports");
await page.getByTestId("asset-map").getByRole("button", { name: /DAM/ }).click();
await page.getByTestId("asset-map").locator("dl").waitFor();
await shot("by-location-map-fr");
await page.getByTestId("fa-report").selectOption("movements");
await page.getByTestId("fa-groups").getByText("Transfert").waitFor();
await shot("movements-fr");
await page.getByTestId("fa-report").selectOption("insurance");
await page.getByTestId("fa-groups").getByText("Assuré", { exact: true }).waitFor();
await shot("insurance-fr");

// 6. Reverse the transfer; templates (English)
const rev = await api("stores.health", "POST", `/api/assets/${beds.id}/transactions`, { kind: "REVERSAL", transactionId: t.id, reason: "The programme returned the two beds" });
await api("min.health", "POST", `/api/assets/transactions/${rev.id}/decision`, { decision: "approve" });
must((await api("stores.health", "GET", `/api/assets/${beds.id}`)).qty === 10, "beds whole again");
await login("stores.health", "en");
await go("/assets/register");
await page.getByRole("button", { name: `Details ${beds.tag}` }).click();
await page.getByTestId("asset-history").getByText("Reversal").waitFor();
await shot("history-with-reversal-en");
await go("/assets/templates");
await page.getByTestId("fa-templates").locator("tbody tr").first().waitFor();
must((await page.getByTestId("fa-templates").innerText()).includes("AMBULANCE"), "templates listed");
await shot("templates-en");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`Fixed assets stage 10 rehearsal passed: ${n} screenshots in ${OUT}`);
