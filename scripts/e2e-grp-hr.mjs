// Browser rehearsal – GRP 2 HR management (fresh seed).
// Ministry of Health HR hires a nurse into a vacant position, first above the grade range,
// then within it (English); the ministry approves and signs (Arabic); the establishment shows
// the position filled; HR records annual leave, approved, and the balance updates (French).
// Usage: node scripts/e2e-grp-hr.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-hr";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const Y = new Date().getFullYear();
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

// 1. HR hires a nurse into a vacancy: above the grade range first, then within it
await login("hr.health", "en");
await go("/hr");
const f = page.getByTestId("new-hr-action");
await f.getByLabel("Position").selectOption("POS-0203-V01");
await f.getByLabel("National ID").fill("01020304050");
await f.getByLabel("Full name (Arabic)").fill("رنا الحسن");
await f.getByLabel("Full name (English)").fill("Rana Al-Hassan");
await f.getByLabel("Monthly gross").fill("1500000");
await f.getByRole("button", { name: "Submit for approval" }).click();
await page.waitForSelector("text=within the grade range");
await shot("hire-above-grade-range");
await f.getByLabel("Monthly gross").fill("1000000");
await f.getByRole("button", { name: "Submit for approval" }).click();
await page.waitForSelector("text=submitted to the ministry");
await shot("hire-submitted");

// 2. The ministry approves and signs (Arabic)
await login("min.health", "ar");
await go("/hr");
await page.getByRole("button", { name: "الموافقة والتوقيع" }).first().click();
await page.waitForSelector(".chip.ok:text('توقيع صحيح')");
await shot("hire-approved-signed-ar");
await page.getByRole("tab", { name: "الملاك" }).click();
await page.waitForSelector("[data-testid=positions]");
await shot("establishment-ar");

// 3. HR records annual leave; the ministry approves; the balance updates (French)
const leave = await api("hr.health", "POST", "/api/hr/leave", { employeeNo: "EMP-00005", kind: "ANNUAL", from: `${Y}-03-01`, to: `${Y}-03-12`, note: "Family visit to Latakia" });
// more than 7 days: the line manager, the assistant minister, then the minister (RFP 3.10.6)
await api("emp.00001", "POST", `/api/portal/team/leave/${leave.id}/endorse`, { decision: "endorse" });
await api("asst.health", "POST", `/api/hr/leave/${leave.id}/decision`, { decision: "approve" });
await api("min.health", "POST", `/api/hr/leave/${leave.id}/decision`, { decision: "approve" });
await login("hr.health", "fr");
await go("/hr");
await page.getByRole("tab", { name: "Personnel" }).click();
await page.getByRole("button", { name: /EMP-00005/ }).click();
await page.waitForSelector("[data-testid=staff-record]");
await page.getByTestId("staff-record").getByText("Congé administratif (annuel)").first().waitFor();
await shot("employee-leave-balance-fr");
await page.getByRole("tab", { name: "Congés" }).click();
await page.waitForSelector(`[data-testid=lv-${leave.ref}]`);
await shot("leave-list-fr");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`GRP HR management rehearsal passed – ${n} screenshots in ${OUT}/`);
