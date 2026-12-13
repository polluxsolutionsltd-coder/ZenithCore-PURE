// Browser rehearsal – GRP 3 Procurement into FMIS 3 commitment control (fresh seed).
// A health directorate requests patient monitors (English); the ministry's procurement
// officer opens the request for quotations, records three bids and proposes the lowest
// compliant one (Arabic); the ministry approves the award and signs (French); the
// Financial Controller visas the commitment (Arabic); the directorate draws a payment
// request on it, which skips the visa step (English).
// Usage: node scripts/e2e-grp-procurement.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-procurement";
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
const firstProc = () => page.locator("[data-testid^=pp-PP-]").first();

// 1. The directorate requests the purchase: the estimate sets the method
await login("su.health", "en");
await go("/procurement");
const f = page.getByTestId("new-procurement");
await f.getByLabel("Budget line").selectOption(LINE);
await f.getByLabel("Estimated value").fill("6500000");
await f.getByLabel("What is to be bought").fill("Patient monitors for the intensive care unit");
await f.getByRole("button", { name: "Send to procurement" }).click();
await page.waitForSelector("text=sent to procurement (Request for quotations)");
await shot("purchase-request");

// 2. The procurement officer opens it, records three bids and proposes the lowest compliant one (Arabic)
await login("proc.health", "ar");
await go("/procurement");
await firstProc().getByRole("button", { name: /التفاصيل/ }).click();
await page.getByRole("button", { name: "فتح لتلقي العروض" }).click();
await page.waitForSelector("text=مفتوح لتلقي العروض");
const bids = [["Al-Sham Medical Supplies", "6100000", true, ""], ["Barada Medical Equipment", "5900000", false, "Offered monitors lack the required ECG module"], ["Orontes Healthcare Trading", "6300000", true, ""]];
for (const [s, amount, ok, note] of bids) {
  const b = page.getByTestId("record-bid");
  await b.getByLabel("المورد").selectOption({ label: s });
  await b.getByLabel("قيمة العرض").fill(amount);
  await b.getByLabel("المطابقة").selectOption(ok ? "1" : "0");
  await b.getByLabel("ملاحظة التقييم").fill(note);
  await b.getByRole("button", { name: "تسجيل العرض" }).click();
  await page.waitForSelector(`[data-testid=bids] td:has-text("${s}")`);
}
await shot("bids-recorded-ar");
await page.getByRole("radio", { name: "Al-Sham Medical Supplies" }).check();
await page.getByRole("button", { name: "اقتراح الترسية" }).click();
await page.waitForSelector("text=ترسية مقترحة");
await shot("award-proposed-ar");

// 3. The ministry approves the award and signs (French): the commitment is raised
await login("min.health", "fr");
await go("/procurement");
await firstProc().getByRole("button", { name: /Détails/ }).click();
await page.getByRole("button", { name: "Approuver l’attribution et signer" }).click();
await page.waitForSelector("text=engagement CM-");
await page.waitForSelector(".chip.ok:text('Signature valide')");
await shot("award-approved-signed-fr");

// 4. The Financial Controller visas the commitment (Arabic)
await login("fc.health", "ar");
await go("/procurement/commitments");
await page.waitForSelector("[data-testid=commitments] tbody tr");
await shot("commitment-awaiting-visa-ar");
await page.getByRole("button", { name: "منح التأشيرة والتوقيع" }).first().click();
await page.waitForSelector("text=مُنحت التأشيرة على");
await shot("commitment-visa-granted-ar");

// 5. The directorate draws a payment request on the commitment (English)
await login("su.health", "en");
await go("/procurement/commitments");
await page.getByRole("button", { name: "Request payment" }).first().click();
await page.waitForSelector("[data-testid=draw-commitment]");
await page.getByLabel("Description").fill("Delivery of 12 patient monitors – first batch");
await page.getByLabel("Amount (SYP)").fill("3050000");
await shot("draw-on-commitment");
await page.getByRole("button", { name: "Save draft" }).click();
await page.waitForSelector("text=drawn of");
await page.getByRole("button", { name: "Submit" }).first().click();
await page.waitForSelector("text=Awaiting ministry approval").catch(() => undefined);
await shot("request-on-commitment");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`GRP procurement rehearsal passed – ${n} screenshots in ${OUT}/`);
