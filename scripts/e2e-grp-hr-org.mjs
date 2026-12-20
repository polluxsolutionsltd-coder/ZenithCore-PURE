// Browser rehearsal – GRP HR organisation, jobs and skills, staff record and documents (fresh seed).
// Ministry of Finance HR adds a section to the Damascus Health Directorate and opens a job sheet
// (English). Health HR updates a staff record with a reason and views a document, which carries
// the viewer's name and is logged (Arabic). Health HR lists staff by age and education and the
// unfunded positions (French). The minister's office reads the workforce dashboard and the
// forecast of jobs and skills (English).
// Usage: node scripts/e2e-grp-hr-org.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-hr-org";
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
const ok = async () => { await page.getByRole("status").first().waitFor(); };

// 1. Ministry of Finance HR keeps the structure and the job catalogue (English)
await login("hr.mof", "en");
await go("/hr");
await page.getByRole("tab", { name: "Organisation" }).click();
await page.getByTestId("hr-units").waitFor();
const form = page.getByTestId("new-unit");
await form.getByLabel("Unit code").fill("U-0203-DH-RAD");
await form.getByLabel("Parent unit").selectOption("U-0203-DH-HOSP");
await form.getByLabel("Level").selectOption("SECTION");
await form.getByLabel("Governorate").fill("DAM");
await form.getByLabel("Name (Arabic)").fill("شعبة الأشعة");
await form.getByLabel("Name (English)").fill("Radiology Section");
await form.getByLabel("Name (French)").fill("Section de radiologie");
await form.getByLabel("Location").fill("Al-Mujtahid Hospital");
await form.getByRole("button", { name: "Save" }).click();
await ok();
await page.getByTestId("hr-units").getByText("U-0203-DH-RAD").waitFor();
await shot("organisation-en");
await page.getByRole("tab", { name: "Jobs and skills" }).click();
await page.getByTestId("hr-jobs").locator("tr", { hasText: "NURSE-ICU" }).click();
await page.getByTestId("job-sheet").waitFor();
await page.getByLabel("Skill codes, separated by commas").fill("ICU");
await page.getByRole("button", { name: "Search", exact: true }).click();
await page.getByTestId("skill-search").waitFor();
await shot("job-sheet-en");

// 2. Health HR: the staff record and a document (Arabic)
await login("hr.health", "ar");
await go("/hr");
await page.getByRole("tab", { name: "العاملون" }).click();
await page.getByTestId("employees").getByRole("button", { name: /EMP-00003/ }).click();
const rec = page.getByTestId("staff-record");
await rec.waitFor();
await rec.getByTestId("edit-record").locator("summary").click();
await rec.getByLabel("الهاتف").fill("+963 11 555 0103");
await rec.getByLabel("السبب").first().fill("تحديث بناءً على طلب الموظف الخطي");
await rec.getByTestId("edit-record").getByRole("button", { name: "حفظ" }).click();
await ok();
await rec.getByTestId("record-documents").getByRole("button", { name: "عرض" }).first().click();
await page.getByTestId("doc-viewer").waitFor();
await shot("staff-record-ar");

// 3. Health HR: listings (French)
await login("hr.health", "fr");
await go("/hr");
await page.getByRole("tab", { name: "Listes" }).click();
await page.getByTestId("employee-listing").waitFor();
await page.getByRole("spinbutton", { name: "Âge de" }).fill("40");
await page.getByRole("combobox", { name: "Niveau d’études" }).selectOption("BACHELOR");
await page.getByRole("combobox", { name: "Situation" }).selectOption("UNFUNDED");
await page.getByTestId("position-listing").locator("tbody tr").first().waitFor();
await shot("listings-fr");

// 4. The minister's office: workforce and forecast (English)
await login("min.health", "en");
await go("/hr");
await page.getByRole("tab", { name: "Workforce" }).click();
await page.getByTestId("jobs-forecast").waitFor();
await shot("workforce-en");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`GRP HR organisation rehearsal passed: ${n} screenshots in ${OUT}`);
