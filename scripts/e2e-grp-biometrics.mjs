// Browser rehearsal – GRP 7 biometrics (fresh seed).
// MoF HR (Arabic) sees the overview and the sample duplicate case; with the simulated station
// (demonstration only) enrols an employee whose fingerprints match another employee: a new case
// opens and that employee's pay is held. HR confirms the sample case with a reason (English),
// and a proof of life is sent for an enrolled employee (French).
// Usage: node scripts/e2e-grp-biometrics.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-biometrics";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });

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
const sim = () => page.getByTestId("station-sim");

// 1. Overview and the sample case (Arabic)
await login("hr.mof", "ar");
await go("/payroll");
await page.getByRole("tab", { name: "البصمة الحيوية" }).click();
await page.getByTestId("bio-cases").locator("tr", { hasText: "EMP-00012" }).waitFor();
await shot("overview-ar");

// 2. Simulated station: EMP-00021 enrols and matches EMP-00005 (English)
await login("hr.mof", "en");
await go("/payroll");
await page.getByRole("tab", { name: "Biometrics" }).click();
await sim().getByRole("combobox", { name: "Station", exact: true }).selectOption("ST-DAM-HLT-01");
await sim().getByRole("combobox", { name: "Employee", exact: true }).selectOption("EMP-00021");
await sim().getByRole("combobox", { name: "The identification system finds", exact: true }).selectOption("duplicate");
await sim().getByRole("combobox", { name: "Matched existing employee", exact: true }).selectOption("EMP-00005");
await sim().getByRole("button", { name: "Send result" }).click();
await page.getByTestId("sim-result").getByText("DUPLICATE_SUSPECTED").waitFor();
await page.getByTestId("bio-cases").locator("tr", { hasText: "EMP-00021" }).waitFor();
await shot("station-duplicate-en");

// 3. HR confirms the sample case with what was checked
const row = page.getByTestId("bio-cases").locator("tr", { hasText: "EMP-00012" });
await row.getByRole("textbox").fill("Same person paid twice under two names; EMP-00012 to be ended");
await row.getByRole("button", { name: "Confirm duplicate" }).click();
await row.locator(".chip.bad", { hasText: "Confirmed duplicate" }).waitFor();
await shot("case-confirmed-en");

// 4. Proof of life (French)
await login("hr.mof", "fr");
await go("/payroll");
await page.getByRole("tab", { name: "Biométrie" }).click();
await sim().getByRole("combobox", { name: "Poste", exact: true }).selectOption("ST-DAM-HLT-01");
await sim().getByRole("combobox", { name: "Au poste", exact: true }).selectOption("verify");
await sim().getByRole("combobox", { name: "Employé", exact: true }).selectOption("EMP-00001");
await sim().getByRole("button", { name: "Envoyer le résultat" }).click();
await page.getByTestId("sim-result").getByText("MATCH").waitFor();
await shot("proof-of-life-fr");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`GRP biometrics rehearsal passed – ${n} screenshots in ${OUT}/`);
