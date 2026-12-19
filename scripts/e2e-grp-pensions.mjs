// Browser rehearsal – GRP 8 pensions (fresh seed, CBS sandbox running).
// The pension officer verifies the retirement case of EMP-00037 after checking the calculation
// (English); the ministry approves the employee's retirement exit; Treasury HQ authorises and
// signs the case (Arabic). The pension officer calculates the month's run – one pensioner left
// out for an overdue proof of life (French); Treasury approves it and sends the bank transfer
// to the Central Bank (English). Finally a provisional pension is finalised with its arrears,
// and the liability forecast is shown.
// Usage: node scripts/e2e-grp-pensions.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-pensions";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const PERIOD = new Date().toISOString().slice(0, 7);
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
const caseRow = () => page.getByTestId("pension-cases").locator("tr", { hasText: "EMP-00037" });

// 1. The pension officer checks the calculation and verifies (English)
await login("pension.mof", "en");
await go("/pensions");
await caseRow().click();
await page.getByTestId("pension-case").getByText("rate = min(").waitFor();
await shot("case-calculation-en");
await page.getByTestId("pension-case").getByRole("button", { name: "Verify" }).click();
await caseRow().locator(".chip", { hasText: "To authorise" }).waitFor();

// 2. The ministry approves the retirement (set up through the HR interface)
const x = await api("hr.health", "POST", "/api/hr/actions", { kind: "EXIT", exitKind: "RETIREMENT", effectiveDate: new Date().toISOString().slice(0, 10), employeeNo: "EMP-00037", reason: "Retirement at the statutory age of 60" });
await api("min.health", "POST", `/api/hr/actions/${x.id}/decision`, { decision: "approve" });

// 3. Treasury HQ authorises and signs (Arabic)
await login("treasury.hq", "ar");
await go("/pensions");
await caseRow().click();
await page.getByTestId("pension-case").getByRole("button", { name: "اعتماد وتوقيع" }).click();
await caseRow().locator(".chip.ok", { hasText: "معتمد" }).waitFor();
await shot("case-authorised-ar");

// 4. The month's run (French)
await login("pension.mof", "fr");
await go("/pensions");
await page.getByRole("tab", { name: "Paies mensuelles" }).click();
await page.getByRole("textbox", { name: "Mois" }).fill(PERIOD).catch(() => undefined);
await page.getByRole("button", { name: "Calculer la paie" }).click();
await page.getByTestId("pension-run").locator(".chip.bad", { hasText: "Preuve de vie en retard" }).waitFor();
await shot("run-calculated-fr");

// 5. Treasury approves and sends the bank transfer (English)
await login("treasury.hq", "en");
await go("/pensions");
await page.getByRole("tab", { name: "Monthly runs" }).click();
await page.locator("tr.clickable", { hasText: PERIOD }).first().click();
await page.getByTestId("pension-run").getByRole("button", { name: "Approve" }).click();
const cbos = page.getByTestId("pension-transfers").locator("tr", { hasText: "Commercial Bank of Syria" });
await cbos.getByRole("button", { name: "Send to CBS" }).click();
await cbos.locator(".chip.ok", { hasText: "Settled" }).waitFor();
await shot("run-approved-sent-en");

// 6. A provisional pension finalised; the forecast
await login("pension.mof", "en");
await go("/pensions");
await page.getByRole("tab", { name: "Pensioners" }).click();
await page.getByTestId("pensioners").locator("tr", { hasText: "EMP-90006" }).click();
const actions = page.getByTestId("pensioner-actions");
await actions.getByPlaceholder("What completed the file").fill("Service record from the Ministry of Education received");
await actions.getByRole("button", { name: "Finalise pension" }).click();
await page.getByTestId("pensioner-detail").getByText("Arrears").waitFor();
await shot("provisional-finalised-en");
await page.getByRole("tab", { name: "Forecast" }).click();
await page.getByTestId("pension-forecast").locator("tbody tr").first().waitFor();
await shot("forecast-en");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`GRP pensions rehearsal passed – ${n} screenshots in ${OUT}/`);
