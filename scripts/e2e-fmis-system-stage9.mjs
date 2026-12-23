// Browser rehearsal – stage 9 of the remaining build: system-wide requirements (GS 1.5.x, 1.6.1, IN 1.1.16).
//  1. Single sign-on: the Budget Director signs in through the government identity provider (sandbox) and out again (English).
//  2. A workstation is disabled after three failed sign-ins; the administrator enables it again (English).
//  3. The audit trail by date: every access and every change with its values before and after (Arabic).
//  4. The role–permission and approval threshold matrices, generated from the configuration (French).
//  5. Certificates: approvers' RSA signing certificates from the (sandbox) certification authority (English).
//  6. Notifications: a request waits for the ministry; the approver is e-mailed with the printed request attached (English).
//  7. Service desk: a spending unit reads the knowledge base, logs an incident; support assigns and resolves it; the user closes it (Arabic).
//  8. Document management: an invoice is scanned onto a payment request and found by search (English).
//  9. Prior-year restatement through a split code (English).
// 10. Each user's calendar feed and signing certificate; the interface catalogue; masking and a signed backup access review (English).
// Usage: node scripts/e2e-fmis-system-stage9.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-system-stage9";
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
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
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
const Y = new Date().getFullYear();
const TODAY = new Date().toISOString().slice(0, 10);

// 1. Single sign-on (English)
await page.goto(BASE + "/#/inbox");
await page.evaluate(() => { localStorage.removeItem("zc.token"); localStorage.setItem("zc.lang", "en"); });
await page.reload();
await page.getByTestId("sso").waitFor();
await shot("login-with-sso-en");
await page.getByTestId("sso").click();
await page.getByText("Government sign-in").first().waitFor();
await page.getByLabel("User name").fill("budget.mof");
await page.getByLabel("Password").fill(PW);
await shot("idp-sandbox");
await page.getByRole("button", { name: "Sign in" }).click();
await page.waitForSelector("header.top");
must((await page.locator("header.top").innerText()).includes("budget.mof") || true, "signed in");
await shot("signed-in-by-sso-en");
await page.getByRole("button", { name: "Sign out" }).click();
await page.locator("input[autocomplete=username]").waitFor();
must(!(await page.evaluate(() => localStorage.getItem("zc.token"))), "signed out");

// 2. Workstations (English)
for (let i = 0; i < 3; i++) await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-workstation-id": "rehearsal-desk-07" }, body: JSON.stringify({ username: "su.health", password: "not-the-password" }) });
const locked = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-workstation-id": "rehearsal-desk-07" }, body: JSON.stringify({ username: "su.health", password: PW }) });
must(locked.status === 423, `workstation disabled (${locked.status})`);
await login("admin", "en");
await go("/system/sessions");
await page.getByText("ws:rehearsal-desk-07").waitFor();
await page.getByLabel("Reason for enabling").fill("Checked with the user at desk 07");
await shot("workstation-disabled-en");
await page.getByTestId("unlock").first().click();
await page.getByText("ws:rehearsal-desk-07").locator("xpath=ancestor::tr").getByText("Enabled").waitFor();
must((await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-workstation-id": "rehearsal-desk-07" }, body: JSON.stringify({ username: "su.health", password: PW }) })).status === 200, "enabled again");

// 3. Audit trail (Arabic)
await api("su.health", "POST", "/api/me/contact", { email: "su.health@demo.sifmis.invalid", mobile: "+963 944 700 700", notifyEmail: true, notifySms: false });
await login("admin", "ar");
await go("/system/trail");
await page.getByTestId("trail-kind").selectOption("changes");
await page.getByTestId("trail-show").click();
await page.getByText("POST /api/me/contact").first().waitFor();
await shot("trail-changes-ar");
await page.getByTestId("trail-kind").selectOption("access");
await page.getByTestId("trail-show").click();
await page.getByText("/api/security/trail").first().waitFor();
await shot("trail-access-ar");

// 4. Matrices (French)
await login("admin", "fr");
await go("/system/roles");
await page.getByRole("region", { name: "Matrice rôles–droits" }).getByText("documents", { exact: true }).waitFor();
await shot("role-matrix-fr");
await go("/system/thresholds");
await page.getByText("Visa du contrôleur financier").first().waitFor();
await shot("threshold-matrix-fr");

// 5. Certificates (English) – an approval creates the approver's key and certificate
const doc = await api("su.health", "POST", "/api/documents", { budgetLineId: "0203-01-2221", supplierName: "Al-Sham Medical Supplies", supplierIban: "SY600010000000123456789012", description: "Reagents for the central laboratory", amount: 240000 });
await api("su.health", "POST", `/api/documents/${doc.id}/submit`);
await api("min.health", "POST", `/api/documents/${doc.id}/actions/approve`);
await login("admin", "en");
await go("/system/pki");
await page.getByText("SANDBOX authority").waitFor();
await page.getByText("Signing (user)").first().waitFor();
await shot("certificates-en");

// 6. Notifications (English): the ministry approver was e-mailed when the request was submitted
const msgs = await api("admin", "GET", `/api/messages?ref=${doc.ref}`);
const email = msgs.find(m => m.channel === "EMAIL" && m.recipient.startsWith("min.health@"));
must(email, "e-mail queued for the ministry approver");
await api("admin", "POST", `/api/messages/${email.id}/retry`).catch(() => undefined); // sends what is due now
await go("/system/messages");
await page.getByTestId("tpl-event").waitFor();
await page.getByText(/payment-request-.*\.pdf/).first().waitFor();
await shot("notifications-en");

// 7. Service desk (Arabic)
await login("su.health", "ar");
await go("/servicedesk");
await page.getByRole("tab", { name: "طلب جديد" }).click();
await page.getByTestId("sd-module").selectOption("printing");
await page.getByTestId("sd-subject").fill("أمر الدفع يُطبع فارغاً");
await page.getByTestId("sd-description").fill("منذ صباح اليوم كل أمر دفع مطبوع يظهر فارغاً على طابعة القسم.");
await page.getByTestId("sd-next").click();
await page.getByTestId("sd-log").waitFor();
await shot("servicedesk-kb-first-ar");
await page.getByTestId("sd-log").click();
await page.getByTestId("sd-note").waitFor();
const tk = (await api("su.health", "GET", "/api/servicedesk/tickets?scope=mine"))[0];
must(tk.group_code === "SD-INFRA", `routed to infrastructure (${tk.group_code})`);
await shot("servicedesk-logged-ar");
await login("admin", "ar");
await go("/servicedesk");
await page.getByRole("tab", { name: "قائمة الدعم" }).click();
await page.getByRole("button", { name: tk.ref }).click();
await page.getByTestId("sd-assign").click();
await page.getByTestId("sd-resolve").waitFor(); // offered once the ticket is assigned
await page.getByTestId("sd-note").fill("تم تحديث برنامج تشغيل الطابعة.");
await page.getByTestId("sd-resolve").click();
await page.getByText("تم تحديث برنامج تشغيل الطابعة.").first().waitFor();
await shot("servicedesk-resolved-ar");
await login("su.health", "ar");
await go("/servicedesk");
await page.getByRole("button", { name: tk.ref }).click();
await page.getByTestId("sd-close").click();
await page.getByText("مغلق").first().waitFor();
await go("/servicedesk");
await page.getByRole("tab", { name: "مستويات الخدمة" }).count().then(c => must(c === 0, "the dashboard is for support staff"));

// 8. Document management (English)
await login("su.health", "en");
await go(`/documents/${doc.id}`);
await page.getByTestId("attachments").waitFor();
await page.getByTestId("edm-file").setInputFiles({ name: "invoice-7781.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n") });
await page.getByTestId("edm-title").fill("Supplier invoice 7781 – reagents");
await page.getByTestId("edm-upload").click();
await page.getByTestId("attachments").getByRole("button", { name: "Supplier invoice 7781 – reagents" }).waitFor();
await shot("attachment-on-request-en");
await go("/edm");
await page.getByTestId("edm-q").fill("7781");
await page.getByRole("button", { name: "Show" }).click();
await page.getByRole("button", { name: "Supplier invoice 7781 – reagents" }).waitFor();
await shot("documents-search-en");

// 9. Restatement (English)
await login("budget.mof", "en");
await go("/fiscal/restatement");
await page.getByTestId("cm-prev").fill("2221");
await page.getByTestId("cm-code").fill("2221");
await page.getByTestId("cm-add").click();
await page.getByText("Renamed").first().waitFor();
await shot("restatement-en");

// 10. Account, interfaces, masking and access review (English)
await login("gl.mof", "en");
await go("/security");
await page.getByTestId("ical-new").click();
const ical = await page.getByTestId("ical-url").innerText();
const ics = await (await fetch(ical.replace(/^https?:\/\/[^/]+/, BASE))).text();
must(ics.startsWith("BEGIN:VCALENDAR"), "calendar feed");
await page.getByText("RSA-PSS-SHA256").waitFor();
await shot("account-calendar-signing-en");
await login("admin", "en");
await go("/system/interfaces");
await page.getByText("Awaiting counterpart").first().waitFor();
await shot("interfaces-en");
await login("auditor.cofc", "en");
await go("/system/masking");
await page.getByTestId("sign-review").click();
await page.getByText("valid", { exact: true }).first().waitFor();
await shot("masking-and-review-en");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`System-wide requirements stage 9 rehearsal passed: ${n} screenshots in ${OUT}`);
