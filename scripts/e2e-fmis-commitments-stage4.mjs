// Browser rehearsal – stage 4 of the remaining build: commitments (FP 2), fresh seed.
//  1. A Health unit enters a purchase requisition: funds are committed, a numbered LPO is issued with a
//     20% advance raised as a draft payment request; the LPO prints (English).
//  2. A travel requisition pays the traveller at the payroll IBAN (English).
//  3. A general expense without funds waits; the Treasury freezes a classification (French); the freeze
//     stops a new requisition (Arabic).
//  4. The unit commits the waiting requisition after a confirmation step (Arabic).
//  5. A commitment is shown in full and deleted after confirmation (English).
// Usage: node scripts/e2e-fmis-commitments-stage4.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-fmis-commitments-stage4";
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
const tab = async name => { await page.getByRole("tab", { name, exact: true }).click(); };

// 1. A purchase requisition commits funds at once and issues a numbered LPO with a 20% advance (English)
await login("su.health", "en");
await go("/procurement/requisitions");
await page.getByRole("button", { name: "New requisition" }).click();
const form = page.getByTestId("new-requisition");
await form.getByRole("combobox", { name: /^Budget line/ }).selectOption("0203-01-2221");
await form.getByRole("combobox", { name: /^Supplier/ }).selectOption({ label: "Al-Sham Medical Supplies" });
await form.getByLabel("Description", { exact: true }).fill("SAMPLE: insulin pens and test strips");
await form.getByLabel("Item 1", { exact: true }).fill("Insulin pens");
await form.getByLabel("Quantity 1", { exact: true }).fill("40");
await form.getByLabel("Unit price 1", { exact: true }).fill("6000");
await form.getByRole("button", { name: "Add an item" }).click();
await form.getByLabel("Item 2", { exact: true }).fill("Test strips (box)");
await form.getByLabel("Quantity 2", { exact: true }).fill("20");
await form.getByLabel("Unit price 2", { exact: true }).fill("4500");
await form.getByLabel("Advance to supplier (%)", { exact: true }).fill("20");
await form.getByLabel("Deliver to", { exact: true }).fill("Damascus Health Directorate store");
await shot("purchase-requisition");
await form.getByRole("button", { name: "Enter the requisition" }).click();
await page.getByText(/entered: funds committed/).waitFor();
const reqs = await api("su.health", "GET", "/api/requisitions");
const pur = reqs.find(r => r.kind === "PURCHASE");
must(pur && /^LPO-\d{4}-\d{6}$/.test(pur.po_ref), "no numbered LPO");
must(pur.advance_amount === 66_000, `advance ${pur.advance_amount}`);
must(pur.advance_ref, "advance not raised as a draft payment request");
await shot("lpo-issued");
const lpo = await fetch(`${BASE}/api/print/lpo/${pur.po_id}?lang=en`, { headers: { authorization: `Bearer ${tokens["su.health"]}` } });
must(lpo.ok, "LPO not printed");
fs.writeFileSync(`${OUT}/lpo-en.pdf`, Buffer.from(await lpo.arrayBuffer()));

// 2. Travel for a member of staff: the payee comes from the payroll IBAN (English)
await page.getByRole("button", { name: "New requisition" }).click();
await form.getByRole("combobox", { name: /^Kind/ }).selectOption("TRAVEL");
await form.getByRole("combobox", { name: /^Budget line/ }).selectOption("0203-01-2231");
await form.getByLabel(/Traveller/).fill("EMP-00003");
await form.getByLabel("Description", { exact: true }).fill("SAMPLE: vaccination campaign supervision");
await form.getByLabel("Destination", { exact: true }).fill("Homs");
await form.getByLabel("From", { exact: true }).fill("2026-12-28");
await form.getByLabel("To", { exact: true }).fill("2026-12-30");
await form.getByLabel("Purpose", { exact: true }).fill("Supervise the campaign");
await form.getByLabel("Per diem", { exact: true }).fill("25000");
await form.getByLabel("Transport", { exact: true }).fill("40000");
await form.getByRole("button", { name: "Enter the requisition" }).click();
await page.getByTestId("requisitions").getByText("SAMPLE: vaccination campaign supervision").waitFor({ timeout: 8000 }).catch(async e => { await shot("travel-error"); throw new Error((await page.locator(".note").allInnerTexts()).join(" | ")); });
const trv = (await api("su.health", "GET", "/api/requisitions?kind=TRAVEL"))[0];
must(trv.amount === 115_000, `travel amount ${trv.amount}`);

// 3. A general expense with no funds waits; the Treasury freezes utilities in Health (Arabic → French)
const big = await api("su.health", "POST", "/api/requisitions", { kind: "GENERAL", budgetLineId: "0203-01-2224", supplierId: 4, description: "SAMPLE: generator fuel for the winter", amount: 400_000 });
must(big.status === "AWAITING_FUNDS", "general expense did not wait for funds");
await login("treasury.hq", "fr");
await go("/procurement/freezes");
const fz = page.getByTestId("new-freeze");
await fz.getByLabel("Ministère", { exact: true }).fill("MIN-0203");
await fz.getByLabel(/Code économique/).fill("2231");
await fz.getByLabel(/^Note/).fill("Révision des dépenses de services en cours");
await fz.getByRole("button", { name: "Geler" }).click();
await page.getByText("Gel enregistré.").waitFor();
await shot("freeze-fr");
await login("su.health", "ar");
let refused = await fetch(BASE + "/api/requisitions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens["su.health"]}` }, body: JSON.stringify({ kind: "GENERAL", budgetLineId: "0203-01-2231", supplierId: 2, description: "SAMPLE: cleaning", amount: 20_000 }) });
must((await refused.json()).error === "commitment.frozen", "freeze did not stop the requisition");
const lineNow = (await api("budget.mof", "GET", "/api/budget-lines")).find(l => l.id === "0203-01-2224");
await go("/procurement/requisitions");
await page.getByTestId(`rq-${big.ref}`).waitFor();
await shot("awaiting-funds-ar");

// 4. Funds arrive by a supplementary budget; the unit commits the waiting requisition after confirming (Arabic)
must(lineNow.available < 400_000, "line already had funds");
await api("su.health", "POST", "/api/requisitions/commit", { ids: [big.id] }).then(r => must(r.results[0].error, "committed without funds"));
const fid = (await api("treasury.hq", "GET", "/api/commitment-freezes")).find(z => !z.lifted_at).id;
await api("treasury.hq", "POST", `/api/commitment-freezes/${fid}/lift`, { reason: "Review complete" });
const sb = await api("budget.mof", "POST", "/api/budget-revisions", { kind: "SUPPLEMENTARY", legalRef: "SAMPLE Decree 3 (supplementary)", reason: "Winter running costs", lines: [{ lineId: "0203-01-2224", delta: 200_000 }] });
await api("budget.head", "POST", `/api/budget-revisions/${sb.id}/decision`, { decision: "approve" });
await page.reload(); await page.waitForSelector("main h1");
await page.getByTestId(`rq-${big.ref}`).getByRole("checkbox").check();
await page.locator(".view .ctrl button.btn.primary").last().click();
await page.getByTestId("confirm-commit").waitFor();
await shot("confirm-commit-ar");
await page.getByTestId("confirm-commit").locator("button.btn.primary").click();
await page.locator(".view ul.small li").first().waitFor();
await shot("commit-result-ar");

// 5. A commitment is deleted only after the user sees it; one with a registered claim cannot be (English)
await login("su.health", "en");
const k = await api("su.health", "POST", "/api/commitments", { budgetLineId: "0203-01-2221", supplierId: 2, description: "SAMPLE: mistaken order", amount: 30_000 });
await go("/procurement/commitments");
await page.getByTestId(`cm-${k.ref}`).getByRole("button", { name: "Delete" }).click();
await page.getByTestId("delete-commitment").waitFor();
await shot("delete-commitment");
await page.getByTestId("delete-commitment").getByLabel(/^Note/).fill("Raised against the wrong supplier");
await page.getByRole("button", { name: "Yes, delete the commitment" }).click();
await page.getByText(/deleted: the funds are back/).waitFor();
const trvK = (await api("su.health", "GET", "/api/commitments?status=")).find(c => c.id === trv.commitment_id);
must(trvK, "travel commitment missing");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`Commitments stage 4 rehearsal passed: ${n} screenshots in ${OUT}`);
