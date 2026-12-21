// Browser rehearsal – FMIS revenue, stage 1 of the remaining build (fresh seed).
// The Damascus revenue officer takes a professional-practice licence fee on an official receipt
// and issues the licence, emailed and sent by SMS (Arabic); a citizen checks it on the public
// portal (French); the administrator closes last year after the completeness check (English);
// Treasury HQ reads the districts and their listing (Arabic).
// Usage: node scripts/e2e-fmis-revenue-stage1.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-revenue-stage1";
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
const Y = new Date().getUTCFullYear();

// 1. The fee is paid on an official receipt; the licence is issued, emailed and sent by SMS (Arabic)
const rc = await api("cashier.damascus", "POST", "/api/receipts", { revenueCode: "1401", payerName: "د. رنا حداد", payerId: "01020304050", amount: 50000, method: "BANK_TRANSFER" });
await login("cashier.damascus", "ar");
await go("/revenue");
await page.getByRole("tab", { name: "الشهادات والتراخيص" }).click();
const f = page.getByTestId("issue-document");
await f.getByLabel("الخدمة").selectOption("FS-PRACTICE");
await f.getByLabel("الإيصال").fill(rc.ref);
await f.getByLabel("صاحب العلاقة").fill("د. رنا حداد");
await f.getByLabel("البريد الإلكتروني", { exact: true }).fill("rana@example.sy");
await f.getByLabel("الهاتف").fill("+963 944 555 666");
await f.getByLabel("بريد إلكتروني", { exact: true }).check();
await f.getByLabel("رسالة قصيرة", { exact: true }).check();
await f.getByRole("button", { name: "إصدار", exact: true }).click();
await ok();
const msg = await page.getByRole("status").first().innerText();
const ref = msg.match(/LIC-\d{4}-\d{6}/)[0], code = msg.match(/[0-9A-F]{10}/)[0];
await page.getByTestId("fee-documents").getByText(ref).waitFor();
await shot("licence-issued-ar");

// 2. A citizen checks the licence on the public portal (French)
await page.goto(BASE + "/#/public");
await page.evaluate(() => localStorage.setItem("zc.lang", "fr"));
await page.reload();
const box = page.locator("section[aria-labelledby=rc-h]");
await box.getByLabel("N° de quittance, de certificat ou de licence").fill(ref);
await box.getByLabel("Code de vérification").fill(code);
await box.getByRole("button", { name: "Vérifier", exact: true }).click();
await page.getByTestId("document-verified").waitFor();
await shot("licence-verified-fr");

// 3. The administrator closes last year after the completeness check (English)
await login("admin", "en");
await go("/revenue");
await page.getByRole("tab", { name: "Revenue years" }).click();
await page.getByTestId("year-check").waitFor();
await page.getByLabel("What was checked before closing").fill("All postings for the year are complete and checked (sample)");
await page.getByRole("button", { name: `Close ${Y - 1}` }).click();
await ok();
await page.getByTestId(`year-${Y - 1}`).getByText("Closed – read only").waitFor();
await shot("year-closed-en");

// 4. Treasury HQ reads the districts and their listing (Arabic)
await login("treasury.hq", "ar");
await go("/revenue");
await page.getByRole("tab", { name: "البيانات المرجعية" }).click();
await page.getByTestId("districts").waitFor();
await page.getByRole("tab", { name: "التقارير" }).click();
await page.getByLabel("التقرير").selectOption("districts");
await page.getByTestId("revenue-report").waitFor();
await shot("districts-ar");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`FMIS revenue stage 1 rehearsal passed: ${n} screenshots in ${OUT}`);
