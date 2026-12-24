// Accessibility rehearsal – every screen of the product: the FMIS items and GRP modules, and
// the screens of the original demo (fresh seed).
// Each screen, and every tab inside it, is checked:
//  - with axe-core against WCAG 2.0 / 2.1 levels A and AA (any violation fails the run);
//  - for the house rules already checked in D4/D5: a skip link, lang and dir set on the page,
//    and an accessible name on every form control.
// Screens are visited in Arabic (right to left) and in English or French, as the role that
// uses them. A short API setup first gives the procurement and commitment screens content.
// Usage: node scripts/e2e-a11y.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";
import { createRequire } from "node:module";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-a11y";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
fs.mkdirSync(OUT, { recursive: true });

// setup: one procurement awarded and visaed, so the procurement and commitment screens have rows
const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${user} ${method} ${path}: ${JSON.stringify(j)}`);
  return j;
}
const today = new Date().toISOString().slice(0, 10);
const pr = await api("su.health", "POST", "/api/procurements", { budgetLineId: "0203-01-3121", title: "Patient monitors for the ICU", estimate: 6_500_000 });
await api("proc.health", "POST", `/api/procurements/${pr.id}/open`, { closingDate: today });
const sup = (await api("proc.health", "GET", "/api/suppliers")).map(s => s.id);
for (const [i, amount] of [6_100_000, 6_300_000, 6_400_000].entries()) await api("proc.health", "POST", `/api/procurements/${pr.id}/bids`, { supplierId: sup[i], amount, compliant: true });
await api("su.health", "POST", "/api/procurements", { budgetLineId: "0203-01-2221", title: "Insulin for three months", estimate: 900_000 });
// a contract on a direct commitment, with a guarantee, for the contract screens
const dk = await api("su.health", "POST", "/api/commitments", { budgetLineId: "0203-01-2231", supplierId: sup[0], description: "صيانة أجهزة الأشعة لمدة سنة (Annual X-ray maintenance)", amount: 900_000 });
await api("fc.health", "POST", `/api/commitments/${dk.id}/visa`, { decision: "grant" });
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const ctr = await api("proc.health", "POST", "/api/contracts", { commitmentId: dk.id, kind: "SERVICES", signedOn: today, startDate: today, endDate: day(365), retentionPct: 5, performancePct: 5,
  milestones: [{ description: "الربع الأول (First quarter)", dueDate: day(90), amount: 450_000 }, { description: "الربع الثاني (Second quarter)", dueDate: day(180), amount: 450_000 }] });
await api("proc.health", "POST", `/api/contracts/${ctr.id}/guarantees`, { kind: "PERFORMANCE", issuer: "Commercial Bank of Syria", number: "PG-A11Y-1", amount: 45_000, expiry: day(20) });

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, bypassCSP: true })).newPage(); // only so axe-core can be injected
const errors = [], problems = [];
page.on("pageerror", e => errors.push(String(e)));
let screens = 0, n = 0;

async function check(label) {
  await page.waitForTimeout(150);
  const house = await page.evaluate(() => {
    const unnamed = [...document.querySelectorAll("input:not([type=hidden]):not(.hp), select, textarea")].filter(el => {
      if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.closest("label")) return false;
      return !(el.id && document.querySelector(`label[for="${el.id}"]`));
    }).map(el => el.outerHTML.slice(0, 90));
    return { unnamed, lang: document.documentElement.lang, dir: document.documentElement.dir, skip: !!document.querySelector("a.skip") };
  });
  if (house.unnamed.length) problems.push(`${label}: controls without a name ${JSON.stringify(house.unnamed)}`);
  if (!house.lang || !house.dir) problems.push(`${label}: lang/dir missing`);
  if (!house.skip) problems.push(`${label}: no skip link`);
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: AXE });
  const res = await page.evaluate(async tags => {
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations"] });
    return r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map(x => x.target.join(" ") + " — " + (x.failureSummary ?? "").split("\n").slice(1, 2).join("").trim()) }));
  }, TAGS);
  for (const v of res) problems.push(`${label}: [${v.impact}] ${v.id} – ${v.help}\n      ${v.nodes.join("\n      ")}`);
  screens++;
}
async function login(user, lang) {
  await page.goto(BASE + "/#/inbox");
  await page.evaluate(l => { localStorage.removeItem("zc.token"); localStorage.removeItem("zc.mustChange"); localStorage.setItem("zc.lang", l); }, lang);
  await page.reload();
  await page.locator("input[autocomplete=username]").fill(user);
  await page.locator("input[type=password]").fill(PW);
  await page.locator("form button.btn.primary").click();
  await page.waitForSelector("header.top");
}
/** Visits a screen, checks it, then checks every in-page tab it has (and an optional extra step). */
async function visit(user, lang, route, extra) {
  await page.goto(BASE + "/#" + route); await page.reload(); await page.waitForSelector("main h1");
  await page.waitForLoadState("networkidle");
  const label = `${user}/${lang}${route}`;
  await check(label);
  if (extra) { await extra(); await check(`${label} (${extra.name || "expanded"})`); }
  // in-page tabs of the screen's first tab list (sub-filters inside a tab are checked with it)
  const list = page.locator("main .seg[role=tablist]").first();
  const names = (await list.count()) ? await list.locator("[role=tab]").evaluateAll(ts => ts.filter(t => t.getAttribute("aria-selected") !== "true").map(t => t.textContent.trim())) : [];
  for (const name of names) {
    await page.goto(BASE + "/#" + route); await page.reload(); await page.waitForSelector("main h1");
    await page.locator("main .seg[role=tablist]").first().getByRole("tab", { name, exact: true }).click();
    await page.waitForLoadState("networkidle");
    await check(`${label} › ${name}`);
  }
  if (lang === "ar") await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${route.replace(/\W+/g, "-").replace(/^-|-$/g, "")}-${user}.png`, fullPage: true });
}

const plan = [
  ["su.health", "ar", ["/procurement", "/procurement/commitments", "/documents/new",
    ["/procurement/requisitions", async function newReq() { await page.locator(".view .ctrl button.btn.primary").first().click(); await page.waitForSelector("[data-testid=new-requisition]"); }], "/procurement/freezes"]],
  ["treasury.hq", "fr", ["/procurement/freezes"]],
  // stage 5: accounts payable (FP 4) and the supplier claims portal
  ["treasury.hq", "en", ["/payables/invoices", "/payables/cheques", "/payables/cash", "/payables/freezes", "/payables/subwarrants", "/payables/analysis", "/payables/yearend", "/payables/vendors"]],
  ["su.health", "fr", ["/payables/invoices", "/payables/increases", "/payables/items", ["/payables/invoices", async function newInvoice() { await page.locator(".view .ctrl button.btn.primary").first().click(); await page.waitForSelector("[data-testid=invoice-form]"); }]]],
  ["budget.mof", "ar", ["/payables/items"]],
  ["sup.alsham", "ar", ["/supplier"]],
  ["super.support", "en", ["/payables/freezes"]],
  // stage 6: cash management (FP 5)
  ["treasury.hq", "ar", ["/cash/plans", "/cash/forecast", "/cash/revenue", "/cash/reports", "/cash/rollover"]],
  ["min.health", "fr", ["/cash/plans", ["/cash/plans", async function planForm() { await page.getByTestId("plan-0203-01-2121").getByRole("button").click(); await page.waitForSelector("[data-testid=plan-form]"); }], "/cash/forecast"]],
  ["rto.damascus", "en", ["/cash/revenue", "/cash/reports"]],
  // stage 10: fixed assets (FP 9)
  ["stores.health", "en", ["/assets/transactions", "/assets/templates", ["/assets/reports", async function byLocation() { await page.getByTestId("fa-report").selectOption("by_location"); await page.waitForSelector("[data-testid=asset-map]"); }],
    ["/assets/register", async function record() { await page.locator("[data-testid^=fa-FA-] button.link").first().click(); await page.waitForSelector("[data-testid=asset-detail]"); await page.getByTestId("fa-txn").click(); await page.waitForSelector("[data-testid=asset-txn]"); }]]],
  ["min.health", "ar", ["/assets/transactions", ["/assets/reports", async function movements() { await page.getByTestId("fa-report").selectOption("movements"); await page.waitForSelector("[data-testid=fa-report-rows]"); }]]],
  ["gl.mof", "fr", [["/assets/reports", async function revaluation() { await page.getByTestId("fa-report").selectOption("revaluation"); await page.waitForSelector("[data-testid=fa-report-rows]"); }], "/assets/templates"]],
  // stage 9: system-wide requirements (GS 1.5.x, 1.6.1, IN 1.1.16)
  ["admin", "en", ["/system/sessions", "/system/trail", "/system/roles", "/system/thresholds", "/system/pki", "/system/messages", "/system/interfaces", "/system/masking"]],
  ["admin", "ar", ["/system/sessions", "/system/trail", "/system/roles", "/system/pki", "/system/messages", "/system/interfaces"]],
  ["auditor.cofc", "fr", ["/system/thresholds", "/system/masking", "/edm"]],
  // stage 11: stores and inventory
  ["stores.health", "en", ["/stores/docs", "/stores/new", "/stores/items", "/stores/stores", ["/stores/reports", async function pending() { await page.getByLabel("Report").selectOption("pending"); }],
    ["/stores/docs", async function document() { const rows = page.locator("[data-testid=store-docs] tbody tr"); if (await rows.count()) { await rows.first().getByRole("button").click(); await page.waitForSelector("[data-testid=store-doc]"); } }]]],
  ["stores.health", "ar", ["/stores/docs", "/stores/new", "/stores/reports"]],
  ["su.health", "fr", ["/stores/new", "/stores/docs"]],
  ["proc.health", "ar", ["/stores/docs", "/stores/items"]],
  ["admin", "fr", ["/stores/stores"]],
  ["su.health", "ar", [["/servicedesk", async function newTicket() { await page.getByRole("tab").first().click(); await page.getByTestId("sd-subject").fill("الطباعة"); await page.getByTestId("sd-description").fill("لا تعمل الطباعة منذ الصباح على جهاز القسم"); await page.getByTestId("sd-next").click(); await page.waitForSelector("[data-testid=sd-log]"); }], "/edm", "/security"]],
  ["helpdesk.mof", "en", [["/servicedesk", async function queue() { await page.getByRole("tab", { name: "Service levels" }).click(); await page.waitForSelector("table"); }], "/security"]],
  ["budget.mof", "fr", ["/fiscal/restatement"]],
  ["budget.mof", "ar", ["/fiscal/restatement"]],
  // stage 8: fiscal reporting (FP 7)
  ["treasury.hq", "en", ["/fiscal/daily", "/fiscal/monthly", "/fiscal/vendors", "/fiscal/analytics", "/fiscal/settings"]],
  ["treasury.hq", "ar", [["/fiscal/monthly", async function sgfo() { await page.getByTestId("fr-report").selectOption("sgfo"); await page.getByTestId("fr-run").click(); await page.waitForSelector("[data-testid=fr-view][data-report=sgfo]"); }]]],
  ["min.education", "fr", ["/fiscal/funds", "/fiscal/analytics"]],
  ["su.health", "en", [["/fiscal/funds", async function fundsMovement() { await page.getByTestId("fr-report").selectOption("funds_movement"); await page.getByTestId("fr-run").click(); await page.waitForSelector("[data-testid=fr-view][data-report=funds_movement]"); }]]],
  // stage 7: accounting core (GS 1.1, 1.2, 1.4)
  ["treasury.hq", "ar", ["/accounting/daily", "/accounting/regional", "/accounting/execution", "/accounting/calendar", "/accounting/years"]],
  ["gl.mof", "fr", ["/accounting/daily", "/accounting/calendar", ["/ledger", async function accountEdit() { await page.getByRole("tab").nth(2).click(); await page.getByTestId("accounts").getByRole("button").first().click(); await page.waitForSelector("[data-testid=account-edit]"); }]]],
  ["rto.damascus", "en", [["/accounting/regional", async function sampleBatch() { await page.getByTestId("batch-upload").getByRole("button", { name: /SAMPLE/ }).click(); await page.waitForFunction(() => (document.querySelector("[data-testid=batch-text]")?.value ?? "").startsWith("H,")); }]]],
  ["proc.health", "ar", [["/procurement", async function details() { await page.locator("[data-testid^=pp-PP-]").first().getByRole("button").click(); await page.waitForSelector("[data-testid=pp-detail]"); }], "/procurement/suppliers"]],
  ["proc.health", "en", ["/procurement", ["/contracts", async function register() { await page.getByRole("button", { name: "Register a contract" }).click(); await page.waitForSelector("[data-testid=new-contract]"); }],
    [`/contracts/${ctr.id}`, async function forms() { await page.getByRole("button", { name: "Propose a variation" }).click(); await page.waitForSelector("[data-testid=variation-form]"); }],
    [`/contracts/${ctr.id}`, async function guarantee() { await page.getByRole("button", { name: "Record a guarantee" }).click(); await page.waitForSelector("[data-testid=guarantee-form]"); }]]],
  ["su.health", "ar", ["/contracts", `/contracts/${ctr.id}`, "/public"]],
  ["min.health", "fr", [[`/contracts/${ctr.id}`, async function terminate() { await page.getByRole("button", { name: "Résilier le contrat" }).click(); await page.waitForSelector("[data-testid=terminate-form]"); }]]],
  ["budget.mof", "fr", ["/budget-prep", "/releases"]],
  ["budget.mof", "ar", ["/budget-prep"]],
  ["min.health", "en", ["/releases", "/hr", "/assets"]],
  ["hr.health", "ar", ["/hr", "/help"]],
  ["hr.mof", "en", ["/payroll"]],
  ["hr.mof", "en", [["/hr", async function org() { await page.getByRole("tab", { name: "Organisation", exact: true }).click(); await page.getByTestId("hr-units").waitFor(); }],
    ["/hr", async function jobs() { await page.getByRole("tab", { name: "Jobs and skills" }).click(); await page.getByTestId("hr-jobs").locator("tr.clickable").first().click(); await page.getByTestId("job-sheet").waitFor(); }],
    ["/hr", async function workforce() { await page.getByRole("tab", { name: "Workforce", exact: true }).click(); await page.getByTestId("jobs-forecast").waitFor(); }]]],
  ["budget.mof", "en", [["/budget", async function bm0() { await page.getByRole("tab", { name: "Classification codes", exact: true }).click(); await page.waitForTimeout(300); }], ["/budget", async function bm1() { await page.getByRole("tab", { name: "Planning and KPIs", exact: true }).click(); await page.waitForTimeout(300); }], ["/budget", async function bm2() { await page.getByRole("tab", { name: "Budget versions", exact: true }).click(); await page.waitForTimeout(300); }], ["/budget", async function bm3() { await page.getByRole("tab", { name: "Monthly apportionment", exact: true }).click(); await page.waitForTimeout(300); }], ["/budget", async function bm4() { await page.getByRole("tab", { name: "Revisions", exact: true }).click(); await page.waitForTimeout(300); }], ["/budget", async function bm5() { await page.getByRole("tab", { name: "Sub-warrants", exact: true }).click(); await page.waitForTimeout(300); }], ["/budget", async function bm6() { await page.getByRole("tab", { name: "Funds control register", exact: true }).click(); await page.waitForTimeout(300); }], ["/budget", async function bm7() { await page.getByRole("tab", { name: "Budget Book", exact: true }).click(); await page.waitForTimeout(300); }]]],
  ["min.education", "ar", [["/budget", async function prepare() { await page.getByRole("tab", { name: "إعداد الأذونات الفرعية", exact: true }).click(); await page.getByTestId("requirement").waitFor(); }]]],
  ["su.education", "fr", [["/budget", async function ssw() { await page.getByRole("tab", { name: "Sous-ordres", exact: true }).click(); await page.waitForTimeout(300); }]]],
  ["dp.partner", "en", ["/debt", "/gfs"]],
  ["admin", "ar", [["/users", async function groupsProfiles() { await page.getByTestId("groups-profiles").locator("summary").click(); await page.getByTestId("access-profiles").waitFor(); }]]],
  ["hr.mof", "ar", [["/hr", async function findPanel() { await page.getByTestId("find-button").click(); await page.getByTestId("find-panel").getByRole("textbox").fill("EMP"); }]]],
  ["hr.head", "fr", [["/hr", async function dataGroups() { await page.getByRole("tab", { name: "Groupes de données" }).click(); await page.getByTestId("data-groups").waitFor(); }]]],
  ["hr.health", "en", [["/hr", async function g3Request() { await page.getByRole("tab", { name: "Staff", exact: true }).click(); await page.getByTestId("employees").getByRole("button", { name: /EMP-00003/ }).click(); await page.getByTestId("g3-request").locator("summary").click(); }]]],
  ["hr.health", "ar", [["/hr", async function record() { await page.getByRole("tab", { name: "العاملون" }).click(); await page.getByTestId("employees").getByRole("button", { name: /EMP-00003/ }).click(); await page.getByTestId("staff-record").waitFor(); }],
    ["/hr", async function listings() { await page.getByRole("tab", { name: "القوائم" }).click(); await page.getByTestId("position-listing").waitFor(); }]]],
  ["min.health", "fr", [["/hr", async function workforceFr() { await page.getByRole("tab", { name: "Effectifs", exact: true }).click(); await page.getByTestId("workforce").waitFor(); }]]],
  ["hr.mof", "en", [["/payroll", async function checks() { await page.getByRole("tab", { name: "Checks", exact: true }).click(); await page.getByRole("button", { name: "Check the data" }).click(); await page.getByTestId("consistency").waitFor(); }],
    ["/payroll", async function groups() { await page.getByRole("tab", { name: "Group variations" }).click(); await page.getByTestId("new-batch").waitFor(); }],
    ["/payroll", async function reference() { await page.getByRole("tab", { name: "Reference data" }).click(); await page.getByTestId("payroll-reference").waitFor(); }]]],
  ["budget.mof", "ar", [["/payroll", async function analysis() { await page.getByTestId("simulations").waitFor(); }], ["/payroll", async function increases() { await page.getByRole("tab", { name: "زيادات الرواتب" }).click(); await page.waitForTimeout(300); }]]],
  ["treasury.hq", "fr", [["/payroll", async function reports() { await page.getByRole("tab", { name: "Rapports" }).click(); await page.getByTestId("centres").waitFor(); }]]],
  ["hr.health", "fr", [["/hr", async function cases() { await page.getByRole("tab", { name: "Départs et mouvements" }).click(); await page.getByTestId("new-case").waitFor(); }]]],
  ["min.health", "ar", [["/hr", async function retirements() { await page.getByRole("tab", { name: "التقاعد والمنتهية خدمتهم" }).click(); await page.getByTestId("leavers").waitFor(); }]]],
  ["hr.health", "ar", [["/hr", async function recruitment() { await page.getByRole("tab", { name: "التوظيف" }).click(); await page.getByTestId("new-request").waitFor(); }],
    ["/hr", async function training() { await page.getByRole("tab", { name: "التدريب" }).click(); await page.getByTestId("courses").waitFor(); }]]],
  ["min.health", "en", [["/hr", async function careers() { await page.getByRole("tab", { name: "Careers and appraisal" }).click(); await page.getByTestId("succession").waitFor(); }],
    ["/hr", async function leaveMonitor() { await page.getByRole("tab", { name: "Leave", exact: true }).click(); await page.getByTestId("leave-monitor").waitFor(); }]]],
  ["emp.00003", "ar", [["/portal", async function portalHome() { await page.getByTestId("portal-home").waitFor(); }],
    ["/portal", async function portalLeave() { await page.getByRole("tab", { name: "الإجازات" }).click(); await page.getByTestId("leave-form").waitFor(); }],
    ["/portal", async function portalRecord() { await page.getByRole("tab", { name: "سجلي" }).click(); await page.getByTestId("my-personal").waitFor(); }],
    ["/portal", async function portalPay() { await page.getByRole("tab", { name: "الراتب" }).click(); await page.getByTestId("pay-rules").waitFor(); }],
    ["/portal", async function portalRequests() { await page.getByRole("tab", { name: "الطلبات" }).click(); await page.getByTestId("request-form").waitFor(); }],
    ["/portal", async function portalCareers() { await page.getByRole("tab", { name: "التدريب والمسار" }).click(); await page.getByTestId("open-courses").waitFor(); }],
    ["/portal", async function portalAttendance() { await page.getByRole("tab", { name: "الدوام" }).click(); await page.getByTestId("att-summary").waitFor(); }],
    ["/portal", async function portalEnrolment() { await page.getByRole("tab", { name: "التسجيل البيومتري" }).click(); await page.getByTestId("enrol-status").waitFor(); }]]],
  ["emp.00001", "en", [["/portal", async function portalTeam() { await page.getByRole("tab", { name: "My team" }).click(); await page.getByTestId("team-schedule").waitFor(); }]]],
  ["hr.health", "fr", [["/hr", async function hrPortal() { await page.getByRole("tab", { name: "Demandes du portail" }).click(); await page.getByTestId("hr-portal-requests").waitFor(); }],
    ["/hr", async function hrAttendance() { await page.getByRole("tab", { name: "Présence", exact: true }).click(); await page.getByTestId("att-months").waitFor(); }]]],
  ["cashier.damascus", "ar", [["/revenue", async function revenueCertificates() { await page.getByRole("tab", { name: "الشهادات والتراخيص" }).click(); await page.getByTestId("fee-services").waitFor(); }]]],
  ["admin", "en", [["/revenue", async function revenueYears() { await page.getByRole("tab", { name: "Revenue years" }).click(); await page.getByTestId("year-check").waitFor(); }],
    ["/revenue", async function revenueDistricts() { await page.getByRole("tab", { name: "Reference data" }).click(); await page.getByTestId("districts").waitFor(); }]]],
  ["pension.mof", "ar", [["/pensions", async function pensioner() { await page.getByRole("tab", { name: "أصحاب المعاشات" }).click(); await page.getByTestId("pensioners").locator("tbody tr").first().click(); await page.waitForSelector("[data-testid=pensioner-detail]"); }]]],
  ["pension.mof", "fr", ["/pensions"]],
  ["cashier.damascus", "ar", [["/revenue", async function file() { await page.getByTestId("revenue-files").locator("tr.clickable").first().click(); await page.waitForSelector("[data-testid=revenue-file]"); }]]],
  ["treasury.hq", "en", ["/revenue"]],
  ["debt.mof", "en", [["/debt", async function newAgreement() { await page.getByRole("tab", { name: "Register" }).click(); await page.getByRole("button", { name: "Record an agreement" }).click(); await page.getByTestId("new-agreement").waitFor(); }]]],
  ["debt.head", "ar", [["/debt", async function inst() { await page.getByRole("tab", { name: "السجل" }).click(); await page.getByTestId("debt-instruments").locator("tr.clickable").first().click(); await page.getByTestId("debt-instrument").waitFor(); }]]],
  ["budget.mof", "fr", ["/debt"]],
  ["budget.mof", "fr", ["/revenue"]],
  ["fc.health", "fr", ["/procurement/commitments"]],
  ["stores.health", "ar", ["/assets/register", ["/assets/stores/items", async function item() { await page.locator("[data-testid=stock] tbody tr").first().getByRole("button").click(); await page.waitForSelector("[data-testid=moves]"); }], "/assets/capitalise"]],
  ["stores.health", "en", [["/assets/register", async function legacyForm() { await page.getByRole("button", { name: "Add an asset from the legacy register" }).click(); }]]],
  ["gl.mof", "fr", ["/ledger", "/assets/depreciation", "/statements"]],
  ["gl.mof", "ar", ["/ledger", "/statements"]],
  ["treasury.hq", "en", ["/statements/cash", "/releases", "/ledger"]],
  ["auditor.cofc", "ar", ["/statements/budget", "/assets/register"]],
  // the screens of the original demo (D1–D5 and the Syria features), under the same checks
  ["su.health", "en", ["/inbox", "/documents", "/documents/new", "/virements", "/dashboard"]],
  ["treasury.hq", "ar", ["/payments", "/reconciliation", "/integration", "/reports", "/dashboard", "/delegations"]],
  ["cashier.damascus", "fr", ["/receipts"]],
  ["hr.mof", "ar", ["/payroll"]],
  ["helpdesk.mof", "en", ["/helpdesk"]],
  ["admin", "fr", ["/users", "/rules", "/data-load", "/audit"]],
  ["admin", "ar", ["/rules", "/audit", "/migration", "/security"]],
  ["su.health", "fr", [["/security", async function mfaSetup() { await page.getByRole("button", { name: "Configurer la connexion en deux étapes" }).click(); await page.waitForSelector("svg.qr"); }]]],
  ["admin", "en", [["/migration", async function result() { await page.locator("[data-testid=mg-kinds] tr", { hasText: "Organisations" }).getByRole("button", { name: "Load", exact: true }).click(); await page.getByTestId("mg-load").locator("input[type=file]").setInputFiles({ name: "o.csv", mimeType: "text/csv", buffer: Buffer.from("id,kind,parent_id,governorate,name_en,name_ar,name_fr\nSU-0203-08,SPENDING_UNIT,MIN-0203,ZZZ,Homs,حمص,Homs\n") }); await page.getByRole("button", { name: "Check (dry run)" }).click(); await page.waitForSelector("[data-testid=mg-errors]"); }]]],
];
// A11Y_ONLY=/stores checks only the screens under that path (for working on one module)
const only = process.env.A11Y_ONLY;
const chosen = only ? plan.map(([u, l, rs]) => [u, l, rs.filter(r => (Array.isArray(r) ? r[0] : r).startsWith(only))]).filter(p => p[2].length) : plan;
for (const [user, lang, routes] of chosen) {
  await login(user, lang);
  for (const r of routes) Array.isArray(r) ? await visit(user, lang, r[0], r[1]) : await visit(user, lang, r);
}

await browser.close();
if (errors.length || problems.length) {
  console.error(`Accessibility rehearsal FAILED – ${problems.length} problems on ${screens} screens`);
  for (const p of problems) console.error(" - " + p);
  if (errors.length) console.error("Page errors:", errors);
  process.exit(1);
}
console.log(`Accessibility rehearsal passed – ${screens} screens and tabs checked against WCAG 2.1 A/AA (axe-core) and the house rules; ${n} screenshots in ${OUT}/`);
