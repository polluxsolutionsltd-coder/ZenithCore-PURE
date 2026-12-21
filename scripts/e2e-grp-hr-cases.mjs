// Browser rehearsal – GRP HR separations and movements (fresh seed).
// Health HR opens a secondment to a parastatal (Arabic); MoF HR reviews it within its deadline
// (English); the minister's office approves and signs it, then prints the certificate (French).
// MoF HR reads the retirements coming up with the provisional statement and notices (English).
// Usage: node scripts/e2e-grp-hr-cases.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-hr-cases";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const today = new Date().toISOString().slice(0, 10);
const inAYear = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);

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

// 1. Health HR opens a secondment (Arabic)
await login("hr.health", "ar");
await go("/hr");
await page.getByRole("tab", { name: "إنهاء الخدمة والحركات" }).click();
const form = page.getByTestId("new-case");
await form.getByRole("combobox", { name: "النوع" }).selectOption("SECONDMENT");
await form.getByRole("textbox", { name: "الرقم الذاتي" }).fill("EMP-00017");
await form.getByLabel("تاريخ النفاذ").fill(today);
await form.getByLabel("تاريخ الانتهاء").fill(inAYear);
await form.getByRole("textbox", { name: "الجهة المنتدب إليها" }).fill("الهيئة السورية للصناعات الدوائية (مثال)");
await form.getByRole("textbox", { name: "السبب والمراجع" }).fill("ندب لمدة سنة بناءً على طلب الهيئة، كتاب رقم 45 (مثال)");
await form.getByRole("button", { name: "إرسال الملف" }).click();
await page.getByRole("status").first().waitFor();
const card = page.locator("article", { hasText: "EMP-00017" }).first();
await card.waitFor();
await shot("case-submitted-ar");

// 2. MoF HR reviews it (English)
await login("hr.mof", "en");
await go("/hr");
await page.getByRole("tab", { name: "Separations and movements" }).click();
await page.locator("article", { hasText: "EMP-00017" }).first().getByRole("button", { name: "Mark as reviewed" }).click();
await page.locator("article", { hasText: "EMP-00017" }).first().getByText("Reviewed").first().waitFor();

// 3. The minister's office approves and signs (French)
await login("min.health", "fr");
await go("/hr");
await page.getByRole("tab", { name: "Départs et mouvements" }).click();
const c3 = page.locator("article", { hasText: "EMP-00017" }).first();
await c3.getByRole("button", { name: "Approuver et signer" }).click();
await c3.getByText("Approuvé", { exact: true }).waitFor();
await c3.getByRole("button", { name: "Attestation" }).waitFor();
await shot("case-approved-fr");

// 4. Retirements coming up (English)
await login("hr.mof", "en");
await go("/hr");
await page.getByRole("tab", { name: "Retirements and leavers" }).click();
await page.getByTestId("retirements").waitFor();
await page.getByTestId("leavers").waitFor();
await shot("retirements-en");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`GRP HR cases rehearsal passed: ${n} screenshots in ${OUT}`);
