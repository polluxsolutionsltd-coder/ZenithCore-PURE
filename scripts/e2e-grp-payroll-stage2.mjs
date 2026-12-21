// Browser rehearsal – GRP payroll, stage 2 (fresh seed).
// MoF HR checks the data before the month's run and reviews the changes and contract ends
// (English). Health HR enters a variation for a whole spending unit (Arabic); the minister's
// office approves it (French). The month is run and approved; the Treasury reads the change
// from last month (English). The Budget Directorate reads the wage bill and saves a simulation
// (English). MoF HR opens a salary increase session, the Budget Directorate costs it and
// Treasury HQ approves it (Arabic).
// Usage: node scripts/e2e-grp-payroll-stage2.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-payroll-stage2";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const month = new Date().toISOString().slice(0, 7);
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

// 1. Checks before the run (English)
await login("hr.mof", "en");
await go("/payroll");
await page.getByRole("tab", { name: "Checks" }).click();
await page.getByRole("button", { name: "Check the data" }).click();
await page.getByTestId("consistency").waitFor();
await page.getByRole("button", { name: "Changes since the last run" }).click();
await page.getByTestId("changes").waitFor();
await page.getByTestId("contract-ends").waitFor();
await shot("checks-en");

// 2. A variation for a whole spending unit (Arabic), approved by the ministry (French)
await login("hr.health", "ar");
await go("/payroll");
await page.getByRole("tab", { name: "متغيرات جماعية" }).click();
const form = page.getByTestId("new-batch");
await form.getByRole("combobox", { name: "العنصر" }).selectOption("COLA");
await form.getByRole("textbox", { name: "المبلغ" }).fill("10000");
await form.getByRole("textbox", { name: "وحدات الإنفاق" }).fill("SU-0203-01");
await form.getByRole("textbox", { name: "السبب" }).fill("دعم التدفئة الشتوية – قرار رقم 7 (مثال)");
await form.getByRole("button", { name: "إرسال للموافقة" }).click();
await ok();
await page.getByTestId("batches").waitFor();
await shot("group-variation-ar");
await login("min.health", "fr");
await go("/payroll");
await page.getByRole("tab", { name: "Variations collectives" }).click();
await page.getByTestId("batches").getByRole("button", { name: "Approuver" }).first().click();
await page.getByTestId("batches").getByText("Approuvé").first().waitFor();
await shot("group-variation-approved-fr");

// 3. The month is run and approved; the Treasury reads the change from last month (English)
const run = await api("hr.mof", "POST", "/api/payroll/runs", { period: month, ministryId: "MIN-0203" });
await api("treasury.hq", "POST", `/api/payroll/runs/${run.id}/approve`);
await login("treasury.hq", "en");
await go("/payroll");
await page.locator("tr.clickable", { hasText: month }).first().click();
await page.getByTestId("payroll-run").waitFor();
await page.getByTestId("run-variance").locator("summary").click();
await page.getByTestId("run-variance").locator("table").waitFor();
await shot("run-variance-en");

// 4. Wage bill and a saved simulation (English)
await login("budget.mof", "en");
await go("/payroll");
await page.getByRole("tab", { name: "Analysis" }).click();
await page.getByTestId("wage-bill").waitFor();
const sim = page.getByTestId("simulations");
await sim.getByLabel("Name").fill("Five per cent for all, ten more nurses");
await sim.getByLabel("Headcount: category").fill("B");
await sim.getByLabel("Headcount: staff added").fill("10");
await sim.getByRole("button", { name: "Simulate and save" }).click();
await sim.getByTestId("sim-result").waitFor();
await shot("analysis-simulation-en");

// 5. A salary increase session through its workflow (Arabic)
const s = await api("hr.mof", "POST", "/api/payroll/increases", { title: "زيادة غلاء المعيشة (مثال)", effectivePeriod: month, rule: { pct: 0.05, raiseScales: true } });
await api("hr.mof", "POST", `/api/payroll/increases/${s.id}/step`, { step: "SUBMIT" });
await login("budget.mof", "ar");
await go("/payroll");
await page.getByRole("tab", { name: "زيادات الرواتب" }).click();
await page.getByLabel("ملاحظة الخطوة").fill("الكلفة ضمن اعتمادات الباب الأول للسنة (مثال)");
await page.getByTestId(`increase-${s.ref}`).getByRole("button", { name: "تسجيل الكلفة" }).click();
await page.getByTestId(`increase-${s.ref}`).getByText("مقدّرة الكلفة").waitFor();
await login("treasury.hq", "ar");
await go("/payroll");
await page.getByRole("tab", { name: "زيادات الرواتب" }).click();
await page.getByTestId(`increase-${s.ref}`).getByRole("button", { name: "اعتماد وتوقيع" }).click();
await page.getByTestId(`increase-${s.ref}`).getByText("معتمدة").waitFor();
await shot("increase-approved-ar");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`GRP payroll stage 2 rehearsal passed: ${n} screenshots in ${OUT}`);
