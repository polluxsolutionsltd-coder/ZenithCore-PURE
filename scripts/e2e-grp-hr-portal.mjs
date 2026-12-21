// Browser rehearsal – GRP HR self-service portal, attendance and remote enrolment (fresh seed).
// An official on a phone (Arabic) asks for leave and a work certificate and books an enrolment
// appointment; their line manager (English) endorses the leave and reads the team's schedule;
// Health HR (French) issues the certificate, computes and validates last month's attendance;
// MoF HR (Arabic) reads the remote enrolment desk.
// Usage: node scripts/e2e-grp-hr-portal.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-hr-portal";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const ahead = n => { let t = Date.now() + n * 864e5; while ([5, 6].includes(new Date(t).getUTCDay())) t += 864e5; return new Date(t).toISOString().slice(0, 10); };

const browser = await chromium.launch();
const errors = [];
let n = 0;
async function session(width, height) {
  const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: width < 600 })).newPage();
  page.on("pageerror", e => errors.push(String(e)));
  return page;
}
const shot = async (page, name) => page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: true });
async function login(page, user, lang) {
  await page.goto(BASE + "/#/inbox");
  await page.evaluate(l => { localStorage.removeItem("zc.token"); localStorage.removeItem("zc.mustChange"); localStorage.setItem("zc.lang", l); }, lang);
  await page.reload();
  await page.locator("input[autocomplete=username]").fill(user);
  await page.locator("input[type=password]").fill(PW);
  await page.locator("form button.btn.primary").click();
  await page.waitForSelector("header.top");
  await page.waitForSelector("main h1");
}
const ok = async page => { await page.getByRole("status").first().waitFor(); };

// 1. The official, on a phone, in Arabic
const phone = await session(390, 844);
await login(phone, "emp.00003", "ar");
await phone.getByTestId("portal-home").waitFor();
await shot(phone, "portal-home-phone-ar");
await phone.getByRole("tab", { name: "الإجازات" }).click();
const lf = phone.getByTestId("leave-form");
const day = ahead(30);
await lf.getByLabel("من").fill(day);
await lf.getByLabel("إلى").fill(day);
await lf.getByRole("button", { name: "إرسال طلب الإجازة" }).click();
await ok(phone);
await phone.getByTestId("my-leave").getByTestId("leave-chain").filter({ hasText: "الرئيس المباشر" }).locator(".chip.warn").first().waitFor();
await shot(phone, "leave-phone-ar");
await phone.getByRole("tab", { name: "الطلبات" }).click();
const rf = phone.getByTestId("request-form");
await rf.getByLabel("الغرض").fill("طلب تأشيرة (عينة)");
await rf.getByRole("button", { name: "إرسال الطلب" }).click();
await ok(phone);
await phone.getByRole("tab", { name: "التسجيل البيومتري" }).click();
await phone.getByTestId("enrol-status").waitFor();

// 2. The line manager, in English
const desk = await session(1360, 900);
await login(desk, "emp.00001", "en");
await desk.getByRole("tab", { name: "My team" }).click();
await desk.getByTestId("team-today").waitFor();
const card = desk.locator("article[data-testid^='endorse-LV-']").filter({ hasText: day }).first();
await card.getByRole("button", { name: "Endorse" }).click();
await ok(desk);
await desk.getByTestId("team-schedule").waitFor();
await shot(desk, "team-en");

// 3. Health HR, in French: the certificate, then last month's attendance
await login(desk, "hr.health", "fr");
await desk.goto(BASE + "/#/hr"); await desk.reload(); await desk.waitForSelector("main h1");
await desk.getByRole("tab", { name: "Demandes du portail" }).click();
const row = desk.getByTestId("hr-portal-requests").locator("tr").filter({ hasText: "Certificat de travail" }).filter({ hasText: "Aux RH" }).first();
await row.getByRole("button", { name: "Délivrer" }).click();
await ok(desk);
await desk.getByRole("tab", { name: "Présence", exact: true }).click();
await desk.getByRole("button", { name: "Calculer le mois" }).click();
await ok(desk);
await desk.getByTestId("att-months").waitFor();
await desk.getByRole("button", { name: "Valider pour la paie" }).click();
await ok(desk);
await desk.getByTestId("att-months").getByText("Validé").first().waitFor();
await shot(desk, "attendance-fr");

// 4. The official sees the certificate issued
await phone.getByRole("tab", { name: "الطلبات" }).click();
await phone.getByTestId("my-requests").getByText("منجز").first().waitFor();
await phone.getByRole("tab", { name: "الدوام" }).click();
await phone.getByTestId("att-summary").waitFor();

// 5. MoF HR, in Arabic: the remote enrolment desk
await login(desk, "hr.mof", "ar");
await desk.goto(BASE + "/#/payroll"); await desk.reload(); await desk.waitForSelector("main h1");
await desk.getByRole("tab", { name: "البصمة الحيوية" }).click();
await desk.getByTestId("startup").waitFor();
await shot(desk, "enrolment-desk-ar");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`GRP HR portal, attendance and enrolment rehearsal passed: ${n} screenshots in ${OUT}`);
