// Browser rehearsal – stage 8 of the remaining build: fiscal reporting (FP 7), fresh seed with SAMPLE fiscal activity.
//  1. Treasury HQ reads the progressive report by region and the five-working-day report (English).
//  2. Treasury HQ reads the statement of government financial operations; balance and financing reconcile (Arabic).
//  3. A Treasury warrant, a sub-warrant and a recovery for the Ministry of Education; the ministry reads the funds
//     position by type and the warrant's distribution (French).
//  4. Vendor business history and the watch list (English).
//  5. Analytics: revenue by governorate and category, sliced to one governorate (English).
//  6. The Transparency Portal: open data by economic category, the governorate map, the IATI file (Arabic).
// Usage: node scripts/e2e-fmis-fiscal-stage8.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-fiscal-stage8";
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
const view = async report => page.locator(`[data-testid=fr-view][data-report=${report}]`).waitFor();
const choose = async report => { await page.getByTestId("fr-report").selectOption(report); await page.getByTestId("fr-run").click(); await view(report); };

const Y = new Date().getFullYear(), M = new Date().getMonth() + 1, Q = Math.floor((M - 1) / 3) + 1;
const LM = M > 1 ? M - 1 : 1;

// 1. Daily and five-day (English)
await login("treasury.hq", "en");
await go("/fiscal/daily");
await view("progressive");
await page.getByTestId("fr-sec-progressive").getByText("Damascus").waitFor();
await shot("progressive-en");
await choose("five_day");
await page.getByTestId("fr-sec-statistics").waitFor();
await shot("five-day-en");

// 2. SGFO (Arabic)
await login("treasury.hq", "ar");
await go("/fiscal/monthly");
await page.getByTestId("fr-report").selectOption("sgfo");
await page.locator("select").nth(2).selectOption(String(LM));
await page.getByTestId("fr-run").click();
await view("sgfo");
await page.getByTestId("fr-sec-sgfo_check").waitFor();
await shot("sgfo-ar");
const s = await api("treasury.hq", "GET", `/api/fiscal/reports/sgfo?year=${Y}&month=${LM}`);
const chk = s.sections.find(x => x.key === "sgfo_check").rows.find(r => r._kind === "total");
must(chk.month === 0 && chk.ytd === 0, "SGFO does not reconcile");

// 3. Funds by type (French)
const w = await api("budget.mof", "POST", "/api/warrants", { ministryId: "MIN-0410", quarter: Q, lines: [{ lineId: "0410-05-2212", amount: 2_000_000 }] });
await api("treasury.hq", "POST", `/api/warrants/${w.id}/decision`, { decision: "approve" });
const sw = await api("min.education", "POST", "/api/sub-warrants", { tier: 2, month: M, recipientId: "SU-0410-05", lines: [{ lineId: "0410-05-2212", amount: 1_500_000 }] });
await api("dep.education", "POST", `/api/sub-warrants/${sw.id}/decision`, { decision: "approve" });
const rc = await api("min.education", "POST", "/api/sub-warrants", { tier: 2, kind: "WITHDRAWAL", month: M, recipientId: "SU-0410-05", note: "Recovered for the school heating programme", lines: [{ lineId: "0410-05-2212", amount: 200_000 }] });
await api("dep.education", "POST", `/api/sub-warrants/${rc.id}/decision`, { decision: "approve" });
await login("min.education", "fr");
await go("/fiscal/funds");
await choose("funds_position");
await page.getByTestId("fr-sec-funds_position").getByText("0410-05-2212").waitFor();
await shot("funds-position-fr");
await page.getByTestId("fr-report").selectOption("warrant_distribution");
await page.getByTestId("fr-ref").fill(w.ref);
await page.getByTestId("fr-run").click();
await view("warrant_distribution");
await shot("warrant-distribution-fr");
const fp = await api("min.education", "GET", `/api/fiscal/reports/funds_position?year=${Y}`);
const l = fp.sections[0].rows.find(r => r.code === "0410-05-2212");
must(l.authorized === 1_500_000 && l.recovered === 200_000 && l.allocation === 1_300_000, "funds by type");

// 4. Vendors and the watch list (English)
await login("treasury.hq", "en");
await go("/fiscal/vendors");
await choose("vendor_history");
await shot("vendor-history-en");
await go("/fiscal/settings");
await page.getByTestId("watchlist").locator("input").fill("REV:1401");
await page.getByTestId("watchlist").getByRole("button", { name: "Add" }).click();
await page.getByText("REV:1401 added to the watch list.").waitFor();
await shot("watchlist-en");

// 5. Analytics (English)
await go("/fiscal/analytics");
await page.getByTestId("an-dataset").selectOption("revenue");
await page.getByTestId("an-by").selectOption("governorate");
await page.getByTestId("an-chart").getByText(/Damascus/).first().waitFor({ timeout: 90000 });
const slicer = page.getByTestId("an-slicers").locator("details").filter({ hasText: "Governorate" });
await slicer.locator("summary").click();
await slicer.getByLabel(/Aleppo/).check();
await page.getByTestId("an-slicers").getByText("Governorate (1)").waitFor();
await shot("analytics-en");

// 6. The Transparency Portal (Arabic)
await page.goto(BASE + "/#/public");
await page.evaluate(() => localStorage.setItem("zc.lang", "ar"));
await page.reload();
await page.getByTestId("open-data").locator("tbody tr").first().waitFor();
await page.getByTestId("regions-map").getByRole("button", { name: /دمشق/ }).first().click();
await page.getByTestId("public-indicators").locator("tbody tr").first().waitFor();
await shot("portal-ar");
const iati = await (await fetch(`${BASE}/api/public/iati.xml`)).text();
must(iati.includes('<iati-activities version="2.03"') && iati.includes("<iati-identifier>SY-MOF-"), "IATI file");
const csv = await (await fetch(`${BASE}/api/public/open-data?dataset=budget&by=function&year=${Y}&format=csv`)).text();
must(/^function,function_name,original,allotment,released,paid/.test(csv), "open data CSV");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`Fiscal reporting stage 8 rehearsal passed: ${n} screenshots in ${OUT}`);
