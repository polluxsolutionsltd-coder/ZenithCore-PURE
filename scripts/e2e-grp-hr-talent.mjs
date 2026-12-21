// Browser rehearsal – GRP HR recruitment, careers and training (fresh seed).
// Health HR asks to fill a vacant ICU post (English); MoF HR approves (Arabic); Health HR
// prepares the offer, launches the call, registers and scores candidates, closes and ranks,
// and hires the first (French); the minister's office reads careers (English); MoF HR reads
// the training plan (Arabic).
// Usage: node scripts/e2e-grp-hr-talent.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-hr-talent";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const today = new Date().toISOString().slice(0, 10);
const inAMonth = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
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
const ok = async () => { await page.getByRole("status").first().waitFor(); };

const pos = (await api("hr.health", "GET", "/api/hr/positions")).find(p => p.job_code === "NURSE-ICU" && p.vacant);

// 1. Health HR asks to fill the post (English)
await login("hr.health", "en");
await go("/hr");
await page.getByRole("tab", { name: "Recruitment" }).click();
const rq = page.getByTestId("new-request");
await rq.getByLabel("Job", { exact: true }).fill("NURSE-ICU");
await rq.getByLabel("Vacant posts").fill(pos.id);
await rq.getByLabel("Justification").fill("New intensive care beds open next quarter and need staff (sample)");
await rq.getByRole("button", { name: "Send the request" }).click();
await ok();
await page.getByTestId("rec-requests").waitFor();
await shot("request-en");

// 2. MoF HR approves (Arabic)
await login("hr.mof", "ar");
await go("/hr");
await page.getByRole("tab", { name: "التوظيف" }).click();
await page.getByTestId("rec-requests").getByRole("button", { name: "موافقة" }).first().click();
await page.getByTestId("rec-requests").getByText("موافق عليه").first().waitFor();

// 3. Offer, call, candidates, ranking (French; scoring through the API for brevity)
const req = (await api("hr.health", "GET", "/api/hr/recruitment/requests"))[0];
const offer = await api("hr.health", "POST", "/api/hr/recruitment/offers", { requestId: req.id, title: "Infirmier·ère de soins intensifs – Hôpital de Damas", description: "Soins aux patients en état critique dans la nouvelle unité.", requirements: "Diplôme d’infirmier ; un an de pratique" });
await api("hr.health", "POST", `/api/hr/recruitment/offers/${offer.id}/status`, { status: "PUBLISHED", opensOn: today, closesOn: inAMonth });
for (const [nid, ar, en, t, i] of [["09100000001", "سارة الحلبي", "Sara Halabi", 82, 75], ["09100000002", "رامي العلي", "Rami Ali", 90, 88], ["09100000003", "هدى سليمان", "Huda Suleiman", 70, 92]]) {
  const k = await api("hr.health", "POST", `/api/hr/recruitment/offers/${offer.id}/candidates`, { nationalId: nid, fullNameAr: ar, fullNameEn: en, education: "BACHELOR" });
  await api("hr.health", "POST", `/api/hr/recruitment/candidates/${k.id}/score`, { eligible: true, testScore: t, interviewScore: i });
}
await login("hr.health", "fr");
await go("/hr");
await page.getByRole("tab", { name: "Recrutement" }).click();
await page.getByTestId("rec-offers").getByRole("button", { name: "Ouvrir" }).first().click();
await page.getByTestId("offer").getByRole("button", { name: "Clore et classer" }).click();
await page.getByTestId("candidates").getByText("Admis").first().waitFor();
await page.getByTestId("offer").getByLabel("Postes vacants").fill(pos.id);
await page.getByTestId("offer").getByLabel("Brut").fill("1000000");
await page.getByTestId("candidates").getByRole("button", { name: "Recruter" }).first().click();
await ok();
await shot("ranked-hired-fr");

// 4. Careers (English)
await login("min.health", "en");
await go("/hr");
await page.getByRole("tab", { name: "Careers and appraisal" }).click();
await page.getByTestId("aptitude").waitFor();
await page.getByTestId("succession").waitFor();
await shot("careers-en");

// 5. Training plan (Arabic)
await login("hr.mof", "ar");
await go("/hr");
await page.getByRole("tab", { name: "التدريب" }).click();
await page.getByTestId("courses").waitFor();
await shot("training-ar");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`GRP HR recruitment, careers and training rehearsal passed: ${n} screenshots in ${OUT}`);
