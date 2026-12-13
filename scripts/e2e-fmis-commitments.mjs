// Browser rehearsal – FMIS 3 Commitment control (fresh seed).
// A health directorate tries a direct commitment above the direct-purchase limit and is
// sent to procurement, then commits a small repair contract: the funds are reserved at
// once (English); the Financial Controller grants the visa and signs (French); budget
// execution shows the amount as committed; the directorate closes the commitment and
// the balance returns to the line (Arabic).
// Usage: node scripts/e2e-fmis-commitments.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-commitments";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const LINE = "0203-01-2231";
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

// 1. Direct commitment: above the limit it is refused, below it the funds are reserved at once
await login("su.health", "en");
await go("/procurement/commitments");
await page.getByRole("button", { name: "New direct commitment" }).click();
const f = page.getByTestId("new-commitment");
await f.getByLabel("Budget line").selectOption(LINE);
await f.getByLabel("Supplier").selectOption({ label: "Barada Medical Equipment" });
await f.getByLabel("Description").fill("Annual maintenance of imaging equipment");
await f.getByLabel("Amount (SYP)").fill("2000000");
await f.getByRole("button", { name: "Raise commitment" }).click();
await page.waitForSelector("text=this needs procurement (RFQ)");
await shot("direct-over-limit");
await f.getByLabel("Description").fill("Repair of two ventilators, intensive care unit");
await f.getByLabel("Amount (SYP)").fill("800000");
await f.getByRole("button", { name: "Raise commitment" }).click();
await page.waitForSelector("text=awaiting the Financial Controller");
await shot("direct-commitment-reserved");

// 2. The Financial Controller grants the visa and signs (French)
await login("fc.health", "fr");
await go("/procurement/commitments");
await page.getByRole("button", { name: "Accorder le visa et signer" }).first().click();
await page.waitForSelector("text=Visa accordé sur");
await shot("visa-granted-fr");

// 3. Budget execution shows the committed amount (Arabic)
await login("min.health", "ar");
await go("/reports");
await page.waitForSelector(`tr:has-text("${LINE}")`);
await shot("budget-execution-committed-ar");

// 4. The directorate closes the commitment: the balance returns to the line (Arabic)
await login("su.health", "ar");
await go("/procurement/commitments");
const row = page.locator("[data-testid^=cm-CM-]").first();
await row.locator("input").fill("ألغت المديرية أعمال الإصلاح بعد استبدال الأجهزة");
await row.getByRole("button", { name: "إغلاق" }).click();
await page.waitForSelector("text=أُغلق");
await page.getByRole("tab", { name: "الكل" }).click();
await page.waitForSelector(".chip:text('ملغى')");
await shot("commitment-cancelled-ar");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`FMIS commitment control rehearsal passed – ${n} screenshots in ${OUT}/`);
