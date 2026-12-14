// Browser rehearsal – data migration from the legacy systems (fresh seed).
// The administrator sees the load order (English); a faulty organisations file is checked
// and every problem is listed by line (Arabic); the sample organisations, chart of accounts, suppliers (Excel,
// Arabic names), fixed assets (Excel dates) and opening balances are loaded and reconcile
// (English and French); the opening-balance batch is rolled back with a reason (English).
// Usage: node scripts/e2e-migration.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-migration";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const SAMPLES = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "samples", "migration");
fs.mkdirSync(OUT, { recursive: true });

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
const pick = async (kindLabel, selectLabel) => page.locator("[data-testid=mg-kinds] tr", { hasText: kindLabel }).getByRole("button", { name: selectLabel, exact: true }).click();
const upload = async (fileOrBuffer) => page.getByTestId("mg-load").locator("input[type=file]").setInputFiles(fileOrBuffer);

// 1. The load order (English)
await login("admin", "en");
await go("/migration");
await page.waitForSelector("[data-testid=mg-kinds] tbody tr");
await shot("load-order");

// 2. A faulty organisations file: every problem by line, nothing loaded (Arabic)
await login("admin", "ar");
await go("/migration");
await pick("الجهات", "تحميل");
await upload({ name: "legacy-orgs.csv", mimeType: "text/csv", buffer: Buffer.from("id,kind,parent_id,governorate,name_en,name_ar,name_fr\nSU-0203-08,SPENDING_UNIT,MIN-0203,ZZZ,Homs Health Directorate,مديرية صحة حمص,Direction de la santé de Homs\nSU-0203-09,SPENDING_UNIT,MIN-9999,DAM,Tartous Health Directorate,Tartous,Direction de la santé de Tartous\n") });
await page.getByRole("button", { name: "تحقّق (تجربة)" }).click();
await page.waitForSelector("[data-testid=mg-errors] tbody tr");
await shot("orgs-errors-ar");

// 3. The sample organisations load and reconcile (English)
await login("admin", "en");
await go("/migration");
await pick("Organisations", "Load");
await upload(path.join(SAMPLES, "1-orgs.csv"));
await page.getByRole("button", { name: "Check (dry run)" }).click();
await page.waitForSelector("text=rows checked and ready to load");
await page.getByRole("button", { name: "Load", exact: true }).last().click();
await page.waitForSelector("[data-testid=mg-reconciliation] .chip.ok");
await shot("orgs-loaded-reconciled");

await pick("Chart of accounts", "Load");
await upload(path.join(SAMPLES, "2-accounts.csv"));
await page.getByRole("button", { name: "Check (dry run)" }).click();
await page.waitForSelector("text=rows checked and ready to load");
await page.getByRole("button", { name: "Load", exact: true }).last().click();
await page.waitForSelector("[data-testid=mg-reconciliation] .chip.ok");

// 4. Suppliers from Excel, with Arabic names: the preview before loading (English)
await pick("Suppliers", "Load");
await upload(path.join(SAMPLES, "4-suppliers.xlsx"));
await page.getByRole("button", { name: "Check (dry run)" }).click();
await page.waitForSelector("[data-testid=mg-preview] tbody tr");
await shot("suppliers-excel-preview");
await page.getByRole("button", { name: "Load", exact: true }).last().click();
await page.waitForSelector("[data-testid=mg-reconciliation] .chip.ok");

// 5. Fixed assets (Excel) and opening balances (French)
await login("admin", "fr");
await go("/migration");
await pick("Immobilisations", "Charger");
await upload(path.join(SAMPLES, "6-assets.xlsx"));
await page.getByRole("button", { name: "Vérifier (essai)" }).click();
await page.waitForSelector("text=prêtes à charger");
await page.getByRole("button", { name: "Charger", exact: true }).last().click();
await page.waitForSelector("[data-testid=mg-reconciliation] .chip.ok");
await pick("Soldes d’ouverture", "Charger");
await upload(path.join(SAMPLES, "8-opening.csv"));
await page.getByRole("button", { name: "Vérifier (essai)" }).click();
await page.waitForSelector("text=prêtes à charger");
await page.getByRole("button", { name: "Charger", exact: true }).last().click();
await page.waitForSelector("[data-testid=mg-reconciliation] .chip.ok");
await shot("opening-balances-reconciled-fr");

// 6. Roll back the opening balances with a reason (English)
await login("admin", "en");
await go("/migration");
const row = page.locator("[data-testid=mg-batches] tbody tr", { hasText: "Opening balances" });
await row.getByPlaceholder("Note").fill("Closing balance date was wrong in the legacy export");
await row.getByRole("button", { name: "Roll back" }).click();
await page.waitForSelector("text=rolled back:");
await shot("batches-after-rollback");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`Data migration rehearsal passed – ${n} screenshots in ${OUT}/`);
