// Browser rehearsal – stage 3 of the remaining build: budget preparation and funds release (FP 1), fresh seed.
//  1. The Budget Directorate tries to delete a classification code in use and is told where it is used;
//     it reads the planning tree with KPIs (English).
//  2. The Treasury warrants funds to the Ministry of Education (three tiers); the ministry prepares the
//     month's sub-warrants from forecasts with session adjustments and issues them (Arabic); the deputy
//     minister approves (French).
//  3. The Aleppo directorate passes part of its funds to a school complex by sub-sub-warrant; a colleague
//     approves; the funds control register shows every tier (English).
//  4. The Budget Book prints as PDF/A (French).
// Usage: node scripts/e2e-fmis-budget-stage3.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-budget-stage3";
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
const tab = async name => { await page.getByRole("tab", { name, exact: true }).click(); };

// 1. Classification register and planning (English)
await login("budget.mof", "en");
await go("/budget");
await page.getByTestId("bc-codes").waitFor();
const row = page.getByTestId("bc-codes").locator("tr", { hasText: "2221" });
await row.getByRole("button", { name: "Delete" }).click();
await page.getByText("This code is in use and cannot be deleted; deactivate it instead.").waitFor();
await shot("code-in-use-en");
await tab("Planning and KPIs");
await page.getByTestId("plan-P07").waitFor();
await shot("planning-tree-en");

// 2. Three tiers: Treasury warrant, then the ministry prepares and issues sub-warrants (Arabic), approved (French)
const Q = Math.floor(new Date().getMonth() / 3) + 1;
const w = await api("budget.mof", "POST", "/api/warrants", { ministryId: "MIN-0410", quarter: Q, note: "Teaching materials for the quarter", lines: [{ lineId: "0410-05-2212", amount: 1_500_000 }, { lineId: "0410-06-2212", amount: 1_000_000 }] });
await api("treasury.hq", "POST", `/api/warrants/${w.id}/decision`, { decision: "approve" });
await login("min.education", "ar");
await go("/budget");
await tab("إعداد الأذونات الفرعية");
await page.getByTestId("requirement").waitFor();
const panel = page.locator(".panel", { hasText: "تعديلات هذه الجلسة" });
const fields = panel.locator("input");
await fields.nth(0).fill("-100");                 // value
await fields.nth(2).fill("2241");                 // economic: no utilities this month
await panel.getByRole("button", { name: "إضافة تعديل" }).click();
await fields.nth(0).fill("-10");
await fields.nth(2).fill("");
await fields.nth(1).fill("P12");                  // programme
await panel.getByRole("button", { name: "إضافة تعديل" }).click();
await page.getByTestId("adjustments").locator("li").nth(1).waitFor();
await page.getByTestId("classifications").locator(".chip.ok").first().waitFor();
await shot("prepare-sub-warrants-ar");
await page.getByRole("button", { name: "إصدار الأذونات الفرعية" }).click();
await page.getByText("صدرت الأذونات الفرعية للموافقة.").waitFor();
await login("dep.education", "fr");
await go("/budget");
await tab("Sous-ordres");
await page.locator("article").first().waitFor();
for (let i = 0; i < 2; i++) {
  const pending = page.locator("article").filter({ has: page.getByRole("button", { name: "Approuver" }) }).first();
  if (!(await pending.count())) break;
  await pending.getByRole("button", { name: "Approuver" }).click();
  await page.getByText("Approuvé.").waitFor();
}
await shot("sub-warrants-approved-fr");
const released = await api("min.education", "GET", "/api/funds-register");
const k = released.classifications.find(c => c.economic === "2212");
must(k.released > 0 && k.released <= k.warranted, `sub-warrants within the warrant: ${JSON.stringify(k)}`);

// 3. Sub-sub-warrant to the school complex (English); the register shows every tier
await login("su.education", "en");
await go("/budget");
await tab("Sub-warrants");
const form = page.getByTestId("new-sub-warrant");
await form.locator("select").nth(1).selectOption("SU-0410-05-01");
await form.getByRole("textbox", { name: "Amount 0410-05-2212" }).fill("50000");
await form.getByRole("button", { name: "Submit for approval" }).click();
await page.getByText("Submitted for approval.").waitFor({ timeout: 5000 }).catch(async () => { await shot("ssw-error"); throw new Error("sub-sub-warrant not submitted"); });
const ssw = (await api("su.education", "GET", "/api/sub-warrants?tier=3"))[0];
await api("su2.education", "POST", `/api/sub-warrants/${ssw.id}/decision`, { decision: "approve" });
await tab("Funds control register");
await page.getByTestId("funds-register").waitFor();
await shot("funds-register-en");

// 4. The Budget Book (French)
await login("budget.mof", "fr");
await go("/budget");
await tab("Livre du budget");
await page.getByTestId("budget-book").waitFor();
await shot("budget-book-fr");
const r = await fetch(`${BASE}/api/budget-book?year=${new Date().getFullYear()}&lang=fr`, { headers: { authorization: `Bearer ${tokens["budget.mof"]}` } });
must(r.ok, "budget book not printed");
const pdf = Buffer.from(await r.arrayBuffer());
must(pdf.subarray(0, 8).toString() === "%PDF-1.4", "not PDF/A-1");
fs.writeFileSync(`${OUT}/budget-book-fr.pdf`, pdf);

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`Budget stage 3 rehearsal passed: ${n} screenshots in ${OUT}`);
