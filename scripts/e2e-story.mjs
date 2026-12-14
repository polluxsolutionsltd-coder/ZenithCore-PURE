// The joined-up demo story – one budget line, followed through every module on the same data
// (fresh seed; needs the CBS sandbox).
//
//   "Patient monitors for the intensive care unit, Ministry of Health"
//   Line 0203-01-3121 Medical equipment (capital): 18,000,000 allotted, 7,200,000 released.
//
//    1. Release      Budget Directorate releases 5,400,000 more; Treasury HQ approves and signs.
//    2. Procurement  The directorate requests the monitors (estimate 12,000,000 → request for
//                    quotations); the procurement officer records three bids and proposes the
//                    lowest compliant one; the ministry awards and signs.
//    3. Commitment   The award raises commitment 11,400,000; the Financial Controller visas it.
//    4. Payment      First instalment 6,000,000 drawn on the commitment, approved, authorised and
//                    paid through the CBS sandbox.
//    5. Assets       The stores officer registers the four monitors and the defibrillator bought.
//    6. Next budget  The 2027 budget is prepared and enacted with the same line.
//    7. Statements   Budget versus actual shows 6,000,000 paid and 5,400,000 still committed;
//                    the cash statement shows the payment; the year-end checklist shows the
//                    open commitment carrying forward to next year's line.
//    8. Ledger       The trial balance is balanced, every step posted.
//
// Setup moves through the API; the screens a presenter shows are captured in the browser.
// Usage: node scripts/e2e-story.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-story";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const LINE = "0203-01-3121";
const Y = new Date().getFullYear(), NEXT = Y + 1;
const today = new Date().toISOString().slice(0, 10);
fs.mkdirSync(OUT, { recursive: true });

const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${user} ${method} ${path}: ${JSON.stringify(j)}`);
  return j;
}
const line = async () => (await api("su.health", "GET", "/api/budget-lines")).find(l => l.id === LINE);
const expect = (what, got, want) => { if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`); console.log(`   ✓ ${what}: ${got}`); };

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

// 1. Release
console.log("1. Release");
expect("released before", (await line()).released, 7_200_000);
const q = Math.floor(new Date().getMonth() / 3) + 1;
const w = await api("budget.mof", "POST", "/api/warrants", { ministryId: "MIN-0203", quarter: q, note: "ICU equipment", lines: [{ lineId: LINE, amount: 5_400_000 }] });
await api("treasury.hq", "POST", `/api/warrants/${w.id}/decision`, { decision: "approve" });
expect("released after", (await line()).released, 12_600_000);
await login("budget.mof", "en");
await go("/releases");
await page.waitForSelector(`[data-testid=wr-${w.ref}] .chip.ok`);
await shot("1-release");

// 2. Procurement
console.log("2. Procurement");
const pr = await api("su.health", "POST", "/api/procurements", { budgetLineId: LINE, title: "Patient monitors and a defibrillator for the intensive care unit", estimate: 12_000_000 });
expect("method", pr.method, "RFQ");
await api("proc.health", "POST", `/api/procurements/${pr.id}/open`, { closingDate: today });
const sup = Object.fromEntries((await api("proc.health", "GET", "/api/suppliers")).map(s => [s.name, s.id]));
await api("proc.health", "POST", `/api/procurements/${pr.id}/bids`, { supplierId: sup["Al-Sham Medical Supplies"], amount: 11_400_000, compliant: true });
await api("proc.health", "POST", `/api/procurements/${pr.id}/bids`, { supplierId: sup["Barada Medical Equipment"], amount: 10_900_000, compliant: false, note: "Monitors offered lack the required ECG module" });
await api("proc.health", "POST", `/api/procurements/${pr.id}/bids`, { supplierId: sup["Orontes Healthcare Trading"], amount: 11_800_000, compliant: true });
const lowest = (await api("proc.health", "GET", `/api/procurements/${pr.id}`)).bids.find(b => b.lowest);
await api("proc.health", "POST", `/api/procurements/${pr.id}/propose`, { bidId: lowest.id });
const award = await api("min.health", "POST", `/api/procurements/${pr.id}/award`, { decision: "approve" });
expect("commitment raised", award.commitment.amount, 11_400_000);
await login("proc.health", "ar");
await go("/procurement");
await page.locator(`[data-testid=pp-${pr.ref}]`).getByRole("button").click();
await page.waitForSelector("[data-testid=bids]");
await shot("2-procurement-awarded-ar");

// 3. Commitment
console.log("3. Commitment");
await api("fc.health", "POST", `/api/commitments/${award.commitment.id}/visa`, { decision: "grant" });
expect("available on the line", (await line()).available, 12_600_000 - 11_400_000);
await login("fc.health", "fr");
await go("/procurement/commitments");
await page.waitForSelector(`[data-testid=cm-${award.commitment.ref}]`);
await shot("3-commitment-visa-fr");

// 4. Payment
console.log("4. Payment");
const d = await api("su.health", "POST", "/api/documents", { commitmentId: award.commitment.id, description: "Delivery of four patient monitors and a defibrillator – first instalment", amount: 6_000_000 });
await api("su.health", "POST", `/api/documents/${d.id}/submit`, {});
await api("min.health", "POST", `/api/documents/${d.id}/actions/approve`, {});
await api("rto.damascus", "POST", `/api/documents/${d.id}/actions/approve`, {});
const auth = await api("treasury.hq", "POST", `/api/documents/${d.id}/actions/authorise`, {});
const paid = await api("treasury.hq", "POST", `/api/payment-orders/${auth.paymentOrder.id}/send`, {});
expect("payment", paid.status, "SETTLED");
await login("su.health", "en");
await go(`/documents/${d.id}`);
await page.waitForSelector("text=drawn of");
await shot("4-payment-on-commitment");

// 5. Assets
console.log("5. Assets");
const fa = await api("stores.health", "POST", "/api/assets/capitalise", { documentId: d.id, items: [
  { description: "Patient monitor ×4", location: "Al-Mouwasat Hospital, ICU", custodian: "Head nurse, ICU", cost: 4_200_000 },
  { description: "Defibrillator", location: "Al-Mouwasat Hospital, ICU", custodian: "Head nurse, ICU", cost: 1_800_000 }] });
expect("assets registered", fa.assets.length, 2);
await login("stores.health", "ar");
await go("/assets/register");
await page.waitForSelector(`[data-testid=fa-${fa.assets[0].tag}]`);
await shot("5-assets-registered-ar");

// 6. Next year's budget
console.log("6. Next year's budget");
const call = await api("budget.mof", "POST", "/api/budget-calls", { year: NEXT, title: `Budget ${NEXT}`, deadline: today, ceilings: [{ ministryId: "MIN-0203", amount: 40_000_000 }, { ministryId: "MIN-0410", amount: 35_000_000 }] });
const calls = await api("budget.mof", "GET", "/api/budget-calls");
const subs = calls.find(c => c.year === NEXT).ministries;
const sub = id => subs.find(m => m.ministry_id === id).submission_id;
await api("min.health", "POST", `/api/budget-submissions/${sub("MIN-0203")}/lines`, { lines: [
  { spendingUnitId: "SU-0203-01", economic: "3121", functional: "0731", programme: "P07", nameEn: "Medical equipment (capital)", nameAr: "تجهيزات طبية (استثمارية)", nameFr: "Équipement médical (investissement)", amount: 16_000_000, justification: "ICU equipment, second instalment and replacements" },
  { spendingUnitId: "SU-0203-01", economic: "2221", functional: "0731", programme: "P07", nameEn: "Medicines and medical supplies", nameAr: "أدوية ومستلزمات طبية", nameFr: "Médicaments et fournitures médicales", amount: 7_000_000, justification: "More patients at the new centres" }] });
await api("min.health", "POST", `/api/budget-submissions/${sub("MIN-0203")}/submit`, {});
await api("min.education", "POST", `/api/budget-submissions/${sub("MIN-0410")}/lines`, { lines: [
  { spendingUnitId: "SU-0410-05", economic: "2211", functional: "0912", programme: "P12", nameEn: "School supplies", nameAr: "لوازم مدرسية", nameFr: "Fournitures scolaires", amount: 3_500_000, justification: "Two new schools open in Aleppo" }] });
await api("min.education", "POST", `/api/budget-submissions/${sub("MIN-0410")}/submit`, {});
await api("budget.mof", "POST", `/api/budget-submissions/${sub("MIN-0203")}/decision`, { decision: "approve" });
await api("budget.mof", "POST", `/api/budget-submissions/${sub("MIN-0410")}/decision`, { decision: "approve" });
await api("budget.mof", "POST", `/api/budget-calls/${call.id}/enact`, { enactmentRef: `Budget Law ${NEXT}` });
expect("next year's health lines", (await api("su.health", "GET", `/api/budget-lines?year=${NEXT}`)).length, 2);

// 7. Statements
console.log("7. Statements");
const bs = (await api("treasury.hq", "GET", "/api/statements/budget")).rows.find(r => r.line === LINE);
expect("actual on the line", bs.actual, 6_000_000);
expect("still committed", bs.committed, 5_400_000);
const cs = await api("treasury.hq", "GET", "/api/statements/cash");
expect("cash statement reconciles", cs.reconciles, true);
const ye = await api("treasury.hq", "GET", `/api/year-end/${Y}`);
const carry = ye.commitments.find(k => k.ref === award.commitment.ref);
expect("year-end outcome", carry.outcome, "carry");
await login("treasury.hq", "en");
await go("/statements/budget");
await page.waitForSelector(`[data-testid=budget-statement] tr:has-text("${LINE}")`);
await shot("7-budget-vs-actual");
await go("/statements/cash");
await page.waitForSelector("[data-testid=fs-reconciles].ok");
await shot("7-cash-statement");
await go("/statements/yearend");
await page.waitForSelector("[data-testid=ye-commitments]");
await shot("7-year-end-carry-forward");

// 8. Ledger
console.log("8. Ledger");
expect("trial balance balanced", (await api("gl.mof", "GET", "/api/ledger/trial-balance")).balanced, true);
await login("gl.mof", "fr");
await go("/ledger");
await page.getByRole("tab", { name: "Balance" }).click();
await page.waitForSelector("main table tbody tr");
await shot("8-ledger-fr");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`Joined-up story rehearsal passed – ${n} screenshots in ${OUT}/`);
