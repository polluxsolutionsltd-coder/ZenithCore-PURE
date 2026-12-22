// Browser rehearsal – stage 6 of the remaining build: cash management and the TSA (FP 5), fresh seed.
//  1. The Ministry of Health enters a line's monthly funds and cash requirements (Arabic).
//  2. Treasury HQ sees the cash-flow forecast beside the plan, with the method explained (English).
//  3. The Damascus treasury enters its revenue forecast (French).
//  4. The cash management reports on screen and as PDF/A (English).
//  5. Year-end rollover of bank balances, plans and forecasts; five years of history.
// Usage: node scripts/e2e-fmis-cash-stage6.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-cash-stage6";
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

const YEAR = new Date().getFullYear();
const pdf = async (user, path) => { const r = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${tokens[user]}` } }); must(r.ok, `${path} → ${r.status}`); const b = Buffer.from(await r.arrayBuffer()); must(b.subarray(0, 8).toString() === "%PDF-1.4", "not PDF/A-1"); return b; };

// 1. Monthly funds and cash requirements of a line (Arabic)
await login("min.health", "ar");
await go("/cash/plans");
await page.getByTestId("plan-0203-01-2121").getByRole("button").click();
const form = page.getByTestId("plan-form");
const inputs = form.locator("tbody input");
for (let i = 0; i < 12; i++) await inputs.nth(2 * i).fill(String(i === 11 ? 260000 : 200000));
for (let i = 0; i < 12; i++) await inputs.nth(2 * i + 1).fill(String(i === 0 ? 150000 : i === 11 ? 310000 : 200000));
await shot("plan-entry-ar");
await form.locator("button.btn.primary").click();
await page.locator(".note.ok").waitFor();
await shot("plan-saved-ar");
const plans = await api("min.health", "GET", "/api/cash/expenditure-plans");
must(plans.find(p => p.id === "0203-01-2121").totals.funds === 2_460_000, "plan not saved");

// 2. The forecast beside the plan (English)
await login("treasury.hq", "en");
await go("/cash/forecast");
await page.getByTestId("forecast-chart").waitFor();
await page.getByTestId("forecast-chart").locator("svg rect[fill=transparent]").nth(11).hover();
await shot("forecast");
const f = await api("treasury.hq", "GET", "/api/cash/forecast?ministry=MIN-0203");
must(f.method === "SEASONAL_TREND" && f.trainedOn.years.length === 5, `method ${f.method}`);

// 3. The Damascus treasury's revenue forecast (French)
await login("rto.damascus", "fr");
await go("/cash/revenue");
const rf = page.getByTestId("revenue-form");
await rf.locator("select").first().selectOption("1501");
const mi = rf.locator("tbody input");
for (let i = 0; i < 12; i++) await mi.nth(i).fill(String(1_800_000 + i * 50_000));
await rf.locator("button.btn.primary").click();
await page.locator(".note.ok").waitFor();
await shot("revenue-forecast-fr");
must((await api("treasury.hq", "GET", "/api/cash/revenue-forecasts")).some(r => r.source === "GOVERNORATE" && r.revenue_code === "1501"), "forecast not saved");

// 4. Reports (English)
await login("treasury.hq", "en");
await go("/cash/reports");
for (const [r, name] of [["cash_availability", "cash-availability"], ["financial_position", "financial-position"], ["unspent_detail", "unspent-detail"], ["revenue_forecast", "revenue-forecasts"]]) {
  await page.locator("select").first().selectOption(r);
  await page.locator(`[data-testid=cash-report][data-report=${r}]`).waitFor();
  await shot(name);
}
fs.writeFileSync(`${OUT}/unspent-detail.pdf`, await pdf("treasury.hq", `/api/cash/reports/unspent_detail?year=${YEAR}&format=pdf&lang=en`));
fs.writeFileSync(`${OUT}/cash-availability-ar.pdf`, await pdf("treasury.hq", `/api/cash/reports/cash_availability?year=${YEAR}&month=12&format=pdf&lang=ar`));

// 5. Year-end rollover and history
await go("/cash/rollover");
await page.getByTestId("rollover-form").locator("button.btn.primary").click();
await page.getByTestId("rollover-result").waitFor();
await shot("rollover");
const h = await api("treasury.hq", "GET", "/api/cash/history");
must(h.years.filter(y => y.actualCash > 0).length >= 5 && h.years.find(y => y.year === YEAR).rolledOver, "history");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`Cash management stage 6 rehearsal passed: ${n} screenshots in ${OUT}`);
