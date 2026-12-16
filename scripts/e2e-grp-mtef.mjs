// Browser rehearsal – three-year budget (MTEF) and GFS 2014 / COFOG reporting (fresh seed,
// Central Bank sandbox running).
//  1. Budget Directorate (English): a three-year call with ceilings for each ministry and year;
//     the fiscal framework (revenue, expenditure ceiling, GDP, inflation, exchange rate);
//     approval recorded and signed.
//  2. Ministry of Health (Arabic): a three-year proposal, headroom for every year; submitted.
//  3. Budget Directorate: cuts an outer-year amount with a reason, approves; Education approved;
//     enactment: the first year appropriated, the outer years kept as forward estimates.
//  4. The three-year report (Arabic): by ministry, by GFS economic type, by COFOG function.
//  5. GFS reports from the ledger (English): sources and uses of cash, COFOG, function ×
//     economic type; the classification bridge, and a mapping change by the Budget Directorate (French).
//  6. The next year's round (Arabic): the ministry starts from last year's forward estimates.
// Usage: node scripts/e2e-grp-mtef.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";
import { printFixtures } from "./lib/print-fixtures.mjs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-mtef";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const Y = new Date().getFullYear() + 1;
fs.mkdirSync(OUT, { recursive: true });

const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${user} ${method} ${path} → ${r.status} ${JSON.stringify(j)}`);
  return j;
}
// activity in the ledger for the GFS reports: a paid request, a receipt…
await printFixtures(BASE, PW);

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
let n = 0;
const shot = async name => { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: true }); };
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

// 1. A three-year call, then the fiscal framework, approved
await login("budget.mof", "en");
await go("/budget-prep");
await page.getByRole("button", { name: "Issue a budget call" }).click();
const form = page.getByTestId("new-call");
await form.locator("input[type=date]").fill(new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
await form.getByTestId("mtef-toggle").check();
for (const [m, v] of [["Ministry of Health", [30, 32, 34]], ["Ministry of Education", [32, 33, 34]]]) {
  await form.getByLabel(`Ceiling ${m}`, { exact: true }).fill(String(v[0] * 1e6));
  await form.getByLabel(`Ceiling ${Y + 1} ${m}`).fill(String(v[1] * 1e6));
  await form.getByLabel(`Ceiling ${Y + 2} ${m}`).fill(String(v[2] * 1e6));
}
await shot("three-year-call-form");
await form.getByRole("button", { name: "Issue call" }).click();
const call = page.getByTestId(`call-${Y}`);
await call.waitFor();
await call.getByRole("button", { name: "Set the framework" }).click();
const fw = page.getByTestId("framework-form");
for (const [i, yr] of [Y, Y + 1, Y + 2].entries()) {
  await fw.getByLabel(`Revenue ${yr}`).fill(String(55_000_000 + i * 2_000_000));
  await fw.getByLabel(`Expenditure ceiling ${yr}`).fill(String(64_000_000 + i * 4_000_000));
  await fw.getByLabel(`Nominal GDP ${yr}`).fill(String(900_000_000 + i * 50_000_000));
  await fw.getByLabel(`Inflation (%) ${yr}`).fill("12");
  await fw.getByLabel(`Exchange rate (SYP per USD) ${yr}`).fill("110");
}
await call.getByRole("button", { name: "Save" }).click();
await page.getByTestId("framework-table").waitFor();
await call.getByLabel("Approval reference").fill("Council of Ministers decision 41/2026");
await shot("framework-set");
await call.getByRole("button", { name: "Record approval" }).click();
await call.locator(".chip.ok", { hasText: "Council of Ministers decision 41/2026" }).waitFor();
await shot("framework-approved");

// 2. The Ministry of Health proposes three years (Arabic)
const calls = await api("min.health", "GET", "/api/budget-calls");
const callId = calls.find(c => c.year === Y).id;
const sub = calls.find(c => c.year === Y).ministries[0].submission_id;
const line = (o = {}) => ({ spendingUnitId: "SU-0203-01", economic: "2221", functional: "0731", programme: "P07", nameEn: "Medicines and medical supplies", nameAr: "أدوية ومستلزمات طبية", nameFr: "Médicaments et fournitures médicales", amount: 7_000_000, amountY2: 7_500_000, amountY3: 8_000_000, justification: "Population growth and two new clinics", ...o });
await api("min.health", "POST", `/api/budget-submissions/${sub}/lines`, { lines: [line(), line({ economic: "3121", nameEn: "Medical equipment", nameAr: "تجهيزات طبية", nameFr: "Équipement médical", amount: 20_000_000, amountY2: 22_000_000, amountY3: 24_000_000, justification: "Replacement of ICU monitors over three years" })] });
await login("min.health", "ar");
await go(`/budget-prep/${sub}`);
await page.getByTestId("headroom-y3").waitFor();
await shot("health-three-year-draft-ar");
await page.getByRole("button", { name: "التقديم إلى وزارة المالية" }).click();
await page.locator(".chip", { hasText: "مقدمة" }).first().waitFor();
// Education too (by the API)
const eduSub = (await api("min.education", "GET", "/api/budget-calls")).find(c => c.year === Y).ministries[0].submission_id;
await api("min.education", "POST", `/api/budget-submissions/${eduSub}/lines`, { lines: [line({ spendingUnitId: "SU-0410-05", economic: "2211", functional: "0912", programme: "P12", nameEn: "School supplies", nameAr: "لوازم مدرسية", nameFr: "Fournitures scolaires", amount: 10_000_000, amountY2: 10_500_000, amountY3: 11_000_000 })] });
await api("min.education", "POST", `/api/budget-submissions/${eduSub}/submit`);

// 3. Review: an outer-year cut with a reason; approval; enactment
await login("budget.mof", "en");
await go(`/budget-prep/${sub}`);
await page.getByLabel(`${Y + 2} 3121`).fill("20000000");
await page.getByLabel("Note from the Budget Directorate").fill("Equipment phased over the period");
await shot("review-outer-year-cut");
await page.getByRole("button", { name: "Approve and sign" }).click();
await page.locator(".chip.ok", { hasText: "Signature valid" }).waitFor();
await api("budget.mof", "POST", `/api/budget-submissions/${eduSub}/decision`, { decision: "approve" });
await go("/budget-prep");
await page.getByTestId(`call-${Y}`).getByLabel("Budget law reference").fill(`Law ${Y}/1`);
await page.getByTestId(`call-${Y}`).getByRole("button", { name: "Enact and sign" }).click();
await page.locator("[role=status]", { hasText: "enacted" }).waitFor();
await shot("enacted");

// 4. The three-year report (Arabic)
await login("treasury.hq", "ar");
await go(`/budget-prep/mtef/${callId}`);
await page.getByTestId("mtef-functional").waitFor();
await shot("three-year-report-ar");

// 5. GFS reports from the ledger, and the bridge
await login("gl.mof", "en");
await go("/gfs/statement");
await page.getByTestId("gfs-22").waitFor();
await shot("gfs-cash-statement");
await go("/gfs/functional");
await page.getByTestId("gfs-07.3").waitFor();
await shot("gfs-cofog");
await go("/gfs/matrix");
await page.getByTestId("gfs-matrix").waitFor();
await shot("gfs-function-by-economic");
await login("budget.mof", "fr");
await go("/gfs/bridge");
await page.getByTestId("map-EXPENSE-2231").getByRole("button").click();
const mf = page.getByTestId("map-form");
await mf.locator("select").selectOption("282");
await mf.getByLabel("Motif").fill("Maintenance reclassée selon l’avis du FMI (exemple)");
await mf.getByRole("button", { name: "Enregistrer" }).click();
await page.locator("[role=status]", { hasText: "2231" }).waitFor();
await shot("gfs-bridge-fr");

// 6. Next year's round starts from the forward estimates (Arabic)
await api("budget.mof", "POST", "/api/budget-calls", { year: Y + 1, title: `Budget ${Y + 1}–${Y + 3}`, deadline: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10),
  ceilings: [{ ministryId: "MIN-0203", amount: 31_000_000 }], outerCeilings: [{ ministryId: "MIN-0203", y2: 33_000_000, y3: 35_000_000 }] });
const nextSub = (await api("min.health", "GET", "/api/budget-calls")).find(c => c.year === Y + 1).ministries[0].submission_id;
await login("min.health", "ar");
await go(`/budget-prep/${nextSub}`);
await page.getByTestId("prefill").click();
await page.getByTestId("row-2").waitFor();
await shot("next-round-from-estimates-ar");

await browser.close();
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`Three-year budget and GFS rehearsal passed – ${n} screenshots in ${OUT}/`);
