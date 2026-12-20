// Browser rehearsal – FMIS debt and aid management (fresh seed).
// A second debt officer validates a loan recorded by a colleague (Arabic). The first officer
// prepares the payment of the euro loan's billed instalment (English); Treasury HQ authorises it
// and sends it to the Central Bank, which settles it (French). The officer records a
// disbursement on the water loan (English). The budget director reads the indicators and
// simulates a new loan (English).
// Usage: node scripts/e2e-fmis-debt.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-debt";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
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
const ok = async () => { await page.getByRole("status").first().waitFor(); };

// 1. Validation by a second officer (Arabic)
await login("debt.head", "ar");
await go("/debt");
await page.getByTestId("debt-overview").waitFor();
await shot("overview-ar");
await page.getByRole("tab", { name: "السجل" }).click();
await page.getByTestId("debt-instruments").locator("tr", { hasText: "LN-RDF-0107" }).click();
await page.getByTestId("debt-instrument").getByRole("button", { name: "مصادقة" }).click();
await ok();
await page.getByTestId("debt-obligations").waitFor();
await shot("loan-validated-ar");

// 2. The DMD prepares the payment of the billed instalment (English)
await login("debt.mof", "en");
await go("/debt");
await page.getByRole("tab", { name: "Debt service" }).click();
await page.getByTestId("debt-obligations").locator("tr", { hasText: "ECA-INV-2027-0119" }).click();
await page.getByTestId("obligation-actions").getByRole("button", { name: "Prepare the payment request" }).click();
await ok();
await page.getByTestId("debt-requests").locator("tr", { hasText: "For authorisation" }).first().waitFor();
await shot("payment-request-prepared-en");

// 3. Treasury HQ authorises and sends it to the Central Bank (French)
await login("treasury.hq", "fr");
await go("/debt");
await page.getByRole("tab", { name: "Service de la dette" }).click();
const row = page.getByTestId("debt-requests").locator("tr", { hasText: "LN-ECA-0102" }).first();
await row.getByRole("button", { name: "Autoriser et signer" }).click();
await ok();
await page.getByTestId("debt-requests").locator("tr", { hasText: "LN-ECA-0102" }).first().getByRole("button", { name: "Envoyer à la Banque centrale" }).click();
await page.getByRole("status").filter({ hasText: "réglé par la Banque centrale" }).waitFor();
await page.getByTestId("debt-requests").locator("tr", { hasText: "LN-ECA-0102" }).first().locator(".chip.ok", { hasText: "Réglé" }).waitFor();
await shot("payment-settled-fr");

// 4. A disbursement on the water loan (English)
await login("debt.mof", "en");
await go("/debt");
await page.getByRole("tab", { name: "Register" }).click();
await page.getByTestId("debt-instruments").locator("tr", { hasText: "LN-RDF-0101" }).click();
const tr = page.getByTestId("tranche-A");
await tr.getByTestId("record-disbursement").getByRole("spinbutton", { name: "Amount", exact: true }).fill("2000000");
await tr.getByRole("button", { name: "Record the disbursement" }).click();
await page.getByRole("status").filter({ hasText: "Disbursement" }).waitFor();
await shot("disbursement-recorded-en");

// 5. Indicators and a new loan simulated (English)
await login("budget.mof", "en");
await go("/debt");
await page.getByRole("tab", { name: "Analysis" }).click();
await page.getByTestId("debt-indicators").waitFor();
await page.getByTestId("new-borrowing").getByRole("button", { name: "Simulate" }).click();
await page.getByTestId("new-borrowing-result").waitFor();
await shot("analysis-new-borrowing-en");

if (errors.length) throw new Error("page errors: " + errors.join(" | "));
await browser.close();
console.log(`FMIS debt rehearsal passed – ${n} screenshots in ${OUT}/`);
