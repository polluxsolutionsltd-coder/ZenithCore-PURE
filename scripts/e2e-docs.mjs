// Browser rehearsal – guides and API documentation (fresh seed).
//  1. The Help screen shows each role's own tasks in the screen language: a ministry approver
//     in Arabic (with a search), a procurement officer in French, a spending unit in English;
//     another role's guide can be opened for training.
//  2. The API reference page (/api-docs.html) renders the description served at
//     /api/openapi.json: every route, grouped, searchable, with who may call it; checked
//     against WCAG 2.1 A/AA like the other screens.
// Usage: node scripts/e2e-docs.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";
import { createRequire } from "node:module";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-docs";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, bypassCSP: true })).newPage();
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
let n = 0;
const shot = async (name, full = true) => { await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: full }); };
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
async function axe(label) {
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } })).violations.map(x => `${x.id}: ${x.nodes.length}`));
  if (v.length) throw new Error(`${label}: accessibility problems ${v.join(", ")}`);
}

// 1. Help, by role and language
await login("min.health", "ar");
await page.getByRole("link", { name: "المساعدة" }).click();
await page.getByTestId("help-MINISTRY_APPROVER-1").waitFor();
await page.getByTestId("help-MINISTRY_APPROVER-3").locator("summary").click();
await shot("help-ministry-approver-ar");
await page.getByLabel("البحث في المساعدة").fill("تفويض");
await page.getByTestId("help-MINISTRY_APPROVER-6").locator("ol").waitFor();
await shot("help-search-ar");
await axe("help (ar)");

await login("proc.health", "fr");
await go("/help");
await page.getByTestId("help-PROCUREMENT_OFFICER-3").locator("summary").click();
await shot("help-procurement-officer-fr");

await login("su.health", "en");
await go("/help");
await page.getByTestId("help-SPENDING_UNIT-1").locator("summary").click();
await page.getByLabel("Guide for another role").selectOption("TREASURY_HQ");
await page.getByTestId("help-TREASURY_HQ-1").locator("summary").click();
await shot("help-other-role-en");
await axe("help (en)");

// 2. The API reference
const spec = await (await fetch(BASE + "/api/openapi.json")).json();
const ops = Object.values(spec.paths).reduce((a, p) => a + Object.keys(p).length, 0);
await page.goto(BASE + "/api-docs.html");
await page.locator("details.op").first().waitFor();
if ((await page.locator("details.op").count()) !== ops) throw new Error("the page does not show every operation");
await shot("api-reference", false);
await page.getByLabel("Find an operation").fill("contracts");
await page.locator("details.op", { hasText: "/api/contracts/{id}/variations/{vid}/decision" }).locator("summary").click();
await page.locator("details.op[open] dd.who").first().waitFor();
await page.locator("#contracts").scrollIntoViewIfNeeded();
await shot("api-reference-contracts", false);
await axe("API reference");

await browser.close();
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`Guides and API documentation rehearsal passed – ${n} screenshots in ${OUT}/ (${ops} operations in the reference)`);
