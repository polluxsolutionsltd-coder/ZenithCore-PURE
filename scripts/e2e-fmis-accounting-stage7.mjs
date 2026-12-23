// Browser rehearsal – stage 7 of the remaining build: accounting core (GS 1.1, 1.2, 1.4), fresh seed.
//  1. Treasury HQ defines next year's calendar by quarter and confirms it; the adjustment period is added (English).
//  2. The Damascus treasury sends a day's batch from its own system: a tampered copy is rejected row by row,
//     the sealed one passes (Arabic).
//  3. Treasury HQ posts it to the central and local ledgers and reads the report at the end of posting (English).
//  4. The accountant records a guarantee deposit; the balance of budget execution shows it apart (French).
//  5. Treasury HQ reads the daily trial balance with the TSA position and closes the days; a back-dated
//     voucher is then refused (English).
//  6. Trial balance rolled up to summary level 2 (Arabic); next year's accounts prepared (English).
// Usage: node scripts/e2e-fmis-accounting-stage7.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-accounting-stage7";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const tokens = {};
async function api(user, method, path, body, ok = true) {
  if (!tokens[user]) tokens[user] = (await (await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (ok && !r.ok) throw new Error(`${user} ${method} ${path} → ${r.status} ${JSON.stringify(j)}`);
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

const YEAR = new Date().getFullYear();
const TODAY = new Date().toISOString().slice(0, 10);
const addDays = (d, k) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };
const YDAY = addDays(TODAY, -1);

// 1. Next year's calendar by quarter (English)
await login("treasury.hq", "en");
await go("/accounting/calendar");
await page.getByTestId("calendar-periods").waitFor();
const form = page.getByTestId("calendar-form");
await form.locator("select").selectOption("QUARTER");
await form.getByRole("button", { name: "Check the periods" }).click();
await page.getByTestId("calendar-preview").waitFor();
must((await page.getByTestId("calendar-preview").textContent()).includes("4 periods"), "preview");
await form.getByRole("button", { name: "Confirm the calendar" }).click();
await page.getByText(/Calendar of \d{4} confirmed/).waitFor();
await page.getByTestId("calendar-periods").locator("tbody tr").nth(4).waitFor();
await shot("calendar-quarters-en");
const cal = await api("treasury.hq", "GET", `/api/accounting/calendar?year=${YEAR + 1}`);
must(cal.confirmed && cal.periods.length === 5 && cal.periods[4].key === `${YEAR + 1}-ADJ` && cal.periods[4].end === null, "calendar");

// 2. The Damascus treasury sends a day's batch (Arabic)
await login("rto.damascus", "ar");
await go("/accounting/regional");
const up = page.getByTestId("batch-upload");
await up.locator("input[type=date]").fill(YDAY);
await up.getByRole("button", { name: /SAMPLE/ }).click();
await page.waitForFunction(() => (document.querySelector("[data-testid=batch-text]")?.value ?? "").startsWith("H,DAM"));
const sealed = await page.getByTestId("batch-text").inputValue();
await page.getByTestId("batch-text").fill(sealed.replace(",2400000.00,0.00,", ",2450000.00,0.00,"));
await up.locator("button.btn.primary").click();
await page.getByTestId("batch-errors").waitFor();
await shot("batch-rejected-ar");
await page.getByTestId("batch-text").fill(sealed);
await up.locator("button.btn.primary").click();
await page.locator("[data-testid=batch-result].ok").waitFor();
await shot("batch-valid-ar");

// 3. Treasury HQ posts it (English)
await login("treasury.hq", "en");
await go("/accounting/regional");
await page.getByTestId("batches").getByRole("button", { name: /RB-DAM/ }).first().click();
await page.getByTestId("batch-detail").getByRole("button", { name: "Post to the central and local ledgers" }).click();
await page.getByTestId("batch-exceptions").waitFor();
await page.getByTestId("local-ledger").locator("tbody tr").first().waitFor();
await shot("batch-posted-en");
const batches = await api("treasury.hq", "GET", "/api/accounting/regional/batches");
must(batches.some(b => b.status === "POSTED" && b.central_debits === 9_400_000 && b.local_debits === 730_000), "posted");

// 4. A guarantee deposit; the balance of budget execution (French)
const v = await api("gl.mof", "POST", "/api/ledger/vouchers", { valueDate: TODAY, description: "Caution de bonne exécution reçue d’un entrepreneur (SAMPLE)", lines: [{ account: "BANK:SY-CBS-TSA-0001", debit: 5_000_000 }, { account: "DEP:GOV-DEPOSITS", credit: 5_000_000 }] });
await api("treasury.hq", "POST", `/api/ledger/vouchers/${v.id}/decision`, { decision: "post" });
await login("gl.mof", "fr");
await go("/accounting/execution");
await page.getByTestId("execution").locator("tbody").nth(1).getByText("DEP:GOV-DEPOSITS").waitFor();
await shot("budget-execution-fr");
const be = await api("gl.mof", "GET", `/api/accounting/budget-execution?month=${TODAY.slice(0, 7)}`);
must(be.rows.find(r => r.code === "DEP:GOV-DEPOSITS")?.section === "EXTRA" && be.totals.all.closing === 0, "execution");

// 5. Daily trial balance and the daily close (English)
await login("treasury.hq", "en");
await go("/accounting/daily");
await page.getByTestId("dtb-status").waitFor();
const tb = await api("treasury.hq", "GET", `/api/accounting/daily-trial-balance?date=${YDAY}`);
must(tb.balanced && tb.cashControl.accounts.find(a => a.code === "CC:DAM")?.balance === 3_300_000, "daily trial balance");
await page.getByTestId("close-days").locator("input").fill(String(tb.cashControl.tsaBalance));
await page.getByTestId("close-days").locator("button").click();
await page.getByText(/day\(s\) closed through/).waitFor();
await page.getByTestId("tsa-diff").filter({ hasText: "0" }).waitFor();
await shot("daily-close-en");
const late = await api("gl.mof", "POST", "/api/ledger/vouchers", { valueDate: YDAY, description: "Back-dated into a closed day", lines: [{ account: "ADV:STAFF", debit: 5 }, { account: "REC:SUSPENSE", credit: 5 }] }, false);
must(late.error === "ledger.day_closed", "closed day accepted a voucher");

// 6. Roll-up to summary level 2 (Arabic); next year's accounts prepared (English)
await login("gl.mof", "ar");
await go("/ledger");
await page.getByRole("tab").first().click();
await page.getByTestId("tb-level").selectOption("2");
await page.getByTestId("tb").getByText("EXP:22", { exact: true }).waitFor();
await shot("trial-balance-level2-ar");
await login("treasury.hq", "en");
await go("/accounting/years");
const row = page.getByTestId("years").locator("tbody tr").first();
await row.locator("input").fill("REC:SUSPENSE");
await row.getByRole("button", { name: "Prepare the year's accounts" }).click();
await page.getByText(/Accounts of \d{4} prepared/).waitFor();
await shot("years-en");
const yrs = await api("treasury.hq", "GET", "/api/accounting/years");
must(yrs[0].year === YEAR + 1 && yrs[0].status === "PREPARED" && yrs[0].frequency === "QUARTER", "prepared");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`Accounting core stage 7 rehearsal passed: ${n} screenshots in ${OUT}`);
