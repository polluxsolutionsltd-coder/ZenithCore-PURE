// Browser rehearsal – FMIS revenue management (fresh seed).
// The Damascus revenue officer opens today's Commercial Bank of Syria file – one order with an
// unknown code, one sent to a wrong account – and posts it (Arabic); gives the unclassified
// receipt its code and runs the sharing (English). Treasury HQ shares the municipal fees by hand
// and approves a refund (French). The budget director compares plan and actual (English).
// Usage: node scripts/e2e-fmis-revenue.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-revenue";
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

// 1. The bank file: checked lines, then posted (Arabic)
await login("cashier.damascus", "ar");
await go("/revenue");
await page.getByTestId("revenue-files").locator("tr.clickable").first().click();
await page.getByTestId("revenue-file").locator(".chip.bad", { hasText: "حساب خاطئ" }).waitFor();
await shot("bank-file-checked-ar");
await page.getByTestId("revenue-file").getByRole("button", { name: "قيد الملف" }).click();
await page.getByRole("status").waitFor();
await shot("bank-file-posted-ar");

// 2. Classify the unknown code, run the sharing (English)
await login("cashier.damascus", "en");
await go("/revenue");
await page.getByRole("tab", { name: "Sharing" }).click();
const unc = page.getByTestId("pending").locator("tr", { hasText: "sent as 1199" });
await unc.getByRole("combobox", { name: "Revenue code" }).selectOption("1401");
await unc.getByRole("textbox", { name: "Reason" }).fill("Tax office confirms: restaurant licence fee");
await unc.getByRole("button", { name: "Classify" }).click();
await page.getByTestId("pending").locator("tr", { hasText: "sent as 1199" }).waitFor({ state: "detached" });
await page.getByRole("button", { name: "Run sharing" }).click();
await page.getByTestId("sharing-result").waitFor();
await shot("sharing-run-en");

// 3. Treasury HQ: municipal fees shared by hand; a refund approved (French)
await api("cashier.damascus", "POST", "/api/revenue/refunds", { revenueCode: "1201", governorate: "DAM", payerName: "سامر العلي", originalRef: "CBOS/CB-PO-24002", amount: 250000, reason: "Paid twice for the same quarter" });
await login("treasury.hq", "fr");
await go("/revenue");
await page.getByRole("tab", { name: "Répartition" }).click();
const man = page.getByTestId("pending").locator("tr", { hasText: "1501" });
await man.getByRole("textbox", { name: "Part du gouvernorat" }).fill("2000000");
await man.getByRole("button", { name: "Répartir" }).click();
await page.getByTestId("pending").locator("tr", { hasText: "1501" }).waitFor({ state: "detached" });
await page.getByRole("tab", { name: "Remboursements" }).click();
await page.getByTestId("refunds").getByRole("button", { name: "Approuver" }).first().click();
await page.getByTestId("refunds").locator(".chip.ok", { hasText: "Approuvé" }).waitFor();
await shot("refund-approved-fr");

// 4. Plan and actual (English)
await login("budget.mof", "en");
await go("/revenue");
await page.getByRole("tab", { name: "Reports" }).click();
await page.getByRole("combobox", { name: "Report" }).selectOption("plan_vs_actual");
await page.getByTestId("revenue-report").locator("tbody tr").first().waitFor();
await shot("plan-vs-actual-en");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`FMIS revenue rehearsal passed – ${n} screenshots in ${OUT}/`);
