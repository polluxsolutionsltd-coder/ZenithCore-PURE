// Browser rehearsal – GRP 1 Budget preparation (fresh seed).
// Budget Directorate issues the call (English) → Ministry of Health drafts and submits (Arabic)
// → Budget Directorate cuts one line, approves and signs (French) → enactment creates next year's lines.
// Usage: node scripts/e2e-grp-budgetprep.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-budgetprep";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const NEXT = new Date().getFullYear() + 1;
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

// 1. The Budget Directorate issues the call with a ceiling per ministry
await login("budget.mof", "en");
await go("/budget-prep");
await page.getByRole("button", { name: "Issue a budget call" }).click();
const form = page.getByTestId("new-call");
await form.locator("input[type=date]").fill(new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
await form.getByLabel("Ceiling Ministry of Health").fill("30000000");
await form.getByLabel("Ceiling Ministry of Education").fill("32000000");
await shot("call-form-ceilings");
await form.getByRole("button", { name: "Issue call" }).click();
await page.waitForSelector(`[data-testid=call-${NEXT}]`);
await shot("call-issued");

// 2. The Ministry of Health drafts two lines in Arabic and submits within its ceiling
await login("min.health", "ar");
await go("/budget-prep");
await page.getByRole("button", { name: "فتح" }).click();
await page.waitForSelector("text=البنود المقترحة");
const fill = async (i, v) => {
  const row = page.getByTestId(`row-${i}`);
  await row.locator("select").selectOption("SU-0203-01");
  const inp = row.locator("input");
  for (const [k, val] of v.entries()) await inp.nth(k).fill(val);
};
await page.getByRole("button", { name: "إضافة بند" }).click();
await fill(1, ["2221", "0731", "P07", "أدوية ومستلزمات طبية", "Medicines and medical supplies", "Médicaments et fournitures médicales", "7000000", "زيادة عدد المراجعين وافتتاح مراكز جديدة"]);
await page.getByRole("button", { name: "إضافة بند" }).click();
await fill(2, ["3121", "0731", "P07", "تجهيزات طبية (استثمارية)", "Medical equipment (capital)", "Équipement médical (investissement)", "24000000", "استبدال أجهزة التصوير في مشفى المواساة"]);
await page.waitForFunction(() => document.querySelector("[data-testid=headroom]")?.classList.contains("neg"));
await shot("submission-over-ceiling-ar");
await page.getByTestId("row-2").locator("input").nth(6).fill("22000000");
await page.getByRole("button", { name: "التقديم إلى وزارة المالية" }).click();
await page.waitForSelector("text=قُدّمت إلى وزارة المالية.");
await shot("submission-submitted-ar");

// Education submits through the API (same path), so enactment can complete
const edu = (await api("min.education", "GET", "/api/budget-calls"))[0].ministries[0].submission_id;
await api("min.education", "POST", `/api/budget-submissions/${edu}/lines`, { lines: [{ spendingUnitId: "SU-0410-05", economic: "2211", functional: "0912", programme: "P12", nameEn: "School supplies", nameAr: "لوازم مدرسية", nameFr: "Fournitures scolaires", amount: 3500000, justification: "Two new schools open in Aleppo" }] });
await api("min.education", "POST", `/api/budget-submissions/${edu}/submit`);

// 3. The Budget Directorate cuts the equipment line, approves and signs (French)
await login("budget.mof", "fr");
await go("/budget-prep");
await page.locator(`[data-testid=call-${NEXT}] tbody tr`).first().getByRole("button", { name: "Ouvrir" }).click();
await page.waitForSelector("text=Approuver et signer");
await page.getByLabel("Approuvé 3121").fill("18000000");
await page.locator("main input").last().fill("Équipement étalé sur deux ans");
await page.getByRole("button", { name: "Approuver et signer" }).click();
await page.waitForSelector(".chip.ok:text('Signature valide')");
await shot("submission-approved-signed-fr");
await api("budget.mof", "POST", `/api/budget-submissions/${edu}/decision`, { decision: "approve" });

// 4. Enactment creates next year's budget lines
await go("/budget-prep");
await page.getByLabel("Référence de la loi de finances").fill(`Loi de finances ${NEXT}`);
await page.getByRole("button", { name: "Adopter et signer" }).click();
await page.waitForSelector(`text=Budget ${NEXT} adopté`);
await shot("budget-enacted-fr");
const lines = await api("su.health", "GET", `/api/budget-lines?year=${NEXT}`);
if (lines.length !== 2) throw new Error(`expected 2 enacted lines for the health unit, got ${lines.length}`);

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`GRP budget preparation rehearsal passed – ${n} screenshots in ${OUT}/`);
