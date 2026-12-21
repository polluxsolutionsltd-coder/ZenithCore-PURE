// Browser rehearsal – GRP 6 payroll engine (fresh seed, CBS sandbox running).
// MoF HR looks at the pay elements and their sample rates (English); Health HR enters a
// variation and the ministry approves it (Arabic); HR calculates the month's run and opens a
// payslip element by element; Treasury approves (French): the run posts and the transfers
// appear; Treasury sends the Commercial Bank of Syria transfer to the Central Bank and it settles.
// Usage: node scripts/e2e-grp-payroll.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-payroll";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const PERIOD = new Date().toISOString().slice(0, 7);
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

// 1. Pay elements and their dated (sample) rates
await login("hr.mof", "en");
await go("/payroll");
await page.getByRole("tab", { name: "Pay elements" }).click();
await page.waitForSelector("text=Cost-of-living allowance");
await shot("pay-elements-en");

// 2. A variation entered by Health HR, approved by the ministry
await login("hr.health", "en");
await go("/payroll");
await page.getByRole("tab", { name: "Variations", exact: true }).click();
const form = page.getByTestId("new-variation");
await form.getByRole("textbox", { name: "Employee", exact: true }).fill("EMP-00003");
await form.getByLabel("Month").fill(PERIOD);
await form.getByRole("combobox", { name: "Element", exact: true }).selectOption("FAMILY");
await form.getByRole("textbox", { name: "Amount", exact: true }).fill("40000");
await form.getByRole("textbox", { name: "Reason", exact: true }).fill("Arrears: birth of a third child last month");
await form.getByRole("button", { name: "Enter variation" }).click();
await page.waitForSelector("text=Awaiting approval");
await login("min.health", "ar");
await go("/payroll");
await page.getByRole("tab", { name: "التعديلات" }).click();
await page.getByRole("button", { name: "موافقة", exact: true }).first().click();
await page.waitForSelector(".chip.ok");
await shot("variation-approved-ar");

// 3. The run, and one payslip element by element
await login("hr.mof", "en");
await go("/payroll");
await page.getByRole("button", { name: "Calculate run" }).click();
await page.waitForSelector("[data-testid=payroll-run]");
await page.getByRole("button", { name: "EMP-00003" }).click();
await page.waitForSelector("[data-testid=payslip-detail] >> text=variation");
await shot("run-and-payslip-en");

// 4. Treasury approves: posted, transfers ready; one is sent to the Central Bank and settles
await login("treasury.hq", "fr");
await go("/payroll");
await page.locator("tr.clickable", { hasText: "En attente d’approbation" }).first().click();
await page.getByRole("button", { name: /Approuver/ }).click();
await page.waitForSelector("[data-testid=payroll-transfers]");
const cbos = page.getByTestId("payroll-transfers").locator("tr", { hasText: "Commercial Bank of Syria" });
await cbos.getByRole("button", { name: "Envoyer à la BCS" }).click();
await cbos.locator(".chip.ok", { hasText: "Réglé" }).waitFor();
await shot("transfers-sent-fr");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`GRP payroll rehearsal passed – ${n} screenshots in ${OUT}/`);
