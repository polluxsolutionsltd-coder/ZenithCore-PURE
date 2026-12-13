// Browser rehearsal – FMIS 2 Allotment release and cash plan (fresh seed).
// Ministry of Health sees its capital line 40% released (Arabic); the Budget Directorate
// prepares a warrant, first above what is left to release, then corrected (English);
// Treasury HQ approves and signs it (French); the ministry enters its cash plan (Arabic).
// Usage: node scripts/e2e-fmis-releases.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-releases";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const LINE = "0203-01-3121";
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

// 1. The ministry sees what is released to it
await login("min.health", "ar");
await go("/releases");
await page.waitForSelector("[data-testid=position] tbody tr");
await shot("release-position-ar");

// 2. The Budget Directorate prepares a warrant: too much first, then within what is left
await login("budget.mof", "en");
await go("/releases");
const f = page.getByTestId("new-warrant");
await f.locator("select").first().selectOption("MIN-0203");
await f.getByLabel(`Release now ${LINE}`).fill("20000000");
await f.getByRole("button", { name: "Submit to Treasury HQ" }).click();
await page.waitForSelector("text=more than the");
await shot("warrant-over-allotment");
await f.getByLabel(`Release now ${LINE}`).fill("3600000");
await f.locator("input").nth(0).fill("Capital release for the quarter: CT scanner tender");
await f.getByRole("button", { name: "Submit to Treasury HQ" }).click();
await page.waitForSelector("text=submitted to Treasury HQ");
await shot("warrant-submitted");

// 3. Treasury HQ approves and signs (French)
await login("treasury.hq", "fr");
await go("/releases");
await page.getByRole("button", { name: "Approuver et signer" }).first().click();
await page.waitForSelector(".chip.ok:text('Signature valide')");
await shot("warrant-approved-signed-fr");

// 4. The ministry enters its monthly cash plan and sees it against releases (Arabic)
await login("min.health", "ar");
await go("/releases");
await page.getByRole("tab", { name: "خطة السيولة" }).click();
await page.getByRole("button", { name: "إدخال الخطة الشهرية" }).click();
const inputs = page.locator("[data-testid=cash-MIN-0203] input");
for (let i = 0; i < 12; i++) await inputs.nth(i).fill(String(1500000 + i * 150000));
await page.getByRole("button", { name: "حفظ" }).click();
await page.waitForSelector("[data-testid=cash-MIN-0203] .cashbars");
await shot("cash-plan-ar");
await page.getByRole("tab", { name: "وضع الإطلاق" }).click();
await page.waitForSelector("[data-testid=position]");
await shot("release-position-after-ar");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`FMIS allotment release rehearsal passed – ${n} screenshots in ${OUT}/`);
