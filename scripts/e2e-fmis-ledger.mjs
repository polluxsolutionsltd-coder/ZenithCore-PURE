// Browser rehearsal – FMIS 1 General ledger (fresh seed).
// Treasury HQ reads a balanced trial balance and drills into an account (English);
// the accountant prepares a journal voucher, sees it out of balance, fixes it and submits (Arabic);
// Treasury HQ posts and signs it (French) and closes last month.
// Usage: node scripts/e2e-fmis-ledger.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-ledger";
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

// Some activity: a receipt split with the governorate
await api("cashier.damascus", "POST", "/api/receipts", { revenueCode: "1401", payerName: "Barada Trading Co.", amount: 300000, method: "CASH" });

// 1. Trial balance in balance, with a drill-down into one account
await login("treasury.hq", "en");
await go("/ledger");
await page.waitForSelector("[data-testid=tb-status].ok");
await shot("trial-balance-balanced");
await page.getByRole("button", { name: /REV:1401/ }).click();
await page.waitForSelector("[data-testid=account-entries]");
await shot("account-entries-revenue");

// 2. The accountant prepares a voucher in Arabic: out of balance first, then corrected
await login("gl.mof", "ar");
await go("/ledger");
const f = page.getByTestId("new-voucher");
await f.locator("input:not([type=date])").first().fill("سلفة لفريق التلقيح في ريف دمشق");
await f.getByTestId("jv-line-1").locator("select").selectOption("ADV:STAFF");
await f.getByTestId("jv-line-1").locator("input").nth(0).fill("50000");
await f.getByTestId("jv-line-1").locator("input").nth(2).fill("رئيسة الفريق د. هالة");
await f.getByTestId("jv-line-2").locator("select").selectOption("BANK:SY-CBS-TSA-0001");
await f.getByTestId("jv-line-2").locator("input").nth(1).fill("40000");
await page.waitForSelector("tfoot .neg");
await shot("voucher-out-of-balance-ar");
await f.getByTestId("jv-line-2").locator("input").nth(1).fill("50000");
await f.getByRole("button", { name: "تقديم للموافقة" }).click();
await page.waitForSelector("text=إلى الإدارة العامة للخزينة");
await shot("voucher-submitted-ar");

// 3. Treasury HQ posts and signs it (French), then closes last month
await login("treasury.hq", "fr");
await go("/ledger");
await page.getByRole("tab", { name: "Écritures" }).click();
await page.getByRole("button", { name: "Comptabiliser et signer" }).first().click();
await page.waitForSelector(".chip.ok:text('Signature valide')");
await shot("voucher-posted-signed-fr");
await page.getByRole("tab", { name: "Périodes" }).click();
await page.getByRole("button", { name: /Clôturer/ }).first().click();
await page.waitForSelector("[data-testid=periods] .chip.ok");
await shot("period-closed-fr");
await page.getByRole("tab", { name: "Balance" }).click();
await page.waitForSelector("[data-testid=tb-status].ok");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`FMIS general ledger rehearsal passed – ${n} screenshots in ${OUT}/`);
