// Browser rehearsal – stage 11, stores and inventory (FP 10). Fresh seed; needs the CBS sandbox.
// Setup through the API: a unit's purchase requisition for gloves (item master code 42132203) becomes an
// approved purchase order, and the Ministry's criteria open a draft receipt in the main store.
// 1. The store officer completes the receipt with the final delivery note and submits it (English).
// 2. The reviewer passes it on (Arabic); 3. the approver approves (French); 4. the head of administration
//    finalises it and prints the goods receipt note (English).
// 5. A unit asks for insulin (Arabic); after its steps, the store officer issues against the request (English)
//    and the head of procurement finalises (French).
// 6. A count: the chief store officer reviews an adjustment and sends it back for correction (Arabic).
// 7. Reports: balances by store and documents in progress (English); stores and duties (administrator).
// Usage: node scripts/e2e-fmis-stores-stage11.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-stores-stage11";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });

const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${user} ${method} ${path}: ${JSON.stringify(j)}`);
  return j;
}
const rq = await api("su.health", "POST", "/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 1, description: "Gloves for the emergency ward",
  items: [{ description: "Examination gloves, box of 100", quantity: 40, unitPrice: 20000, itemCode: "42132203" }] });
const k = (await api("su.health", "GET", "/api/commitments")).find(x => x.description?.startsWith(rq.ref));
if (k?.status === "PENDING_VISA") await api("fc.health", "POST", `/api/commitments/${k.id}/visa`, { decision: "grant" });
const auto = (await api("stores.health", "GET", "/api/stock/docs?kind=RECEIPT&status=DRAFT")).find(d => d.auto && d.po_ref === rq.purchaseOrder.ref);
if (!auto) throw new Error("no automatic receipt from purchasing");

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
let n = 0;
const shot = async name => { await page.evaluate(() => window.scrollTo(0, 0)); return page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: true }); };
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
const docs = () => page.getByTestId("store-docs");
const openDoc = async (ref, label) => { await docs().locator("tr", { hasText: ref }).getByRole("button", { name: `${label} ${ref}` }).click(); await page.waitForSelector("[data-testid=store-doc]"); };
const status = async text => page.getByTestId("store-doc").locator(".chip", { hasText: text }).first().waitFor();

// 1. receipt opened from purchasing: delivery note, submit (English)
await login("stores.health", "en");
await go("/stores/docs");
await docs().locator("tr", { hasText: auto.ref }).getByText("from purchasing").waitFor();
await shot("auto-receipt-en");
await openDoc(auto.ref, "Open");
await page.getByTestId("store-doc").getByLabel("Delivery note").fill("DN-7781 (final)");
await page.getByTestId("store-doc").getByRole("button", { name: "Save" }).click();
await page.getByTestId("store-doc").getByRole("button", { name: "Submit" }).click();
await status("Submitted");
await shot("receipt-submitted-en");

// 2. reviewer (Arabic)
await login("stores.review.health", "ar");
await go("/stores/docs");
await openDoc(auto.ref, "اتخاذ إجراء");
await page.getByTestId("store-act").getByRole("button", { name: "تم التدقيق – إحالة" }).click();
await status("مدقَّق");
await shot("receipt-reviewed-ar");

// 3. approver (French)
await login("asst.health", "fr");
await go("/stores/docs");
await openDoc(auto.ref, "Agir");
await page.getByTestId("store-act").getByRole("button", { name: "Approuver" }).click();
await status("Approuvé");

// 4. head of administration finalises; the goods receipt note prints (English)
await login("dep.health", "en");
await go("/stores/docs");
await openDoc(auto.ref, "Act");
await page.getByTestId("store-act").getByRole("button", { name: "Finalise – move the stock" }).click();
await status("Finalised");
await page.getByTestId("store-doc").getByText("30 of 40 received").waitFor().catch(async () => { await page.getByTestId("store-doc").getByText("40 of 40 received").waitFor(); });
await page.getByTestId("store-doc").getByRole("button", { name: /Goods receipt note/ }).waitFor();
await shot("receipt-finalised-grn-en");

// 5. a unit's request (Arabic), its steps through the API, then the issue against it (English) finalised by procurement (French)
await login("su.health", "ar");
await go("/stores/new");
const f = page.getByTestId("store-new");
await f.getByLabel("ملاحظة").fill("Endocrinology ward, monthly needs");
await f.getByLabel("المادة 1").selectOption(await f.getByLabel("المادة 1").locator("option", { hasText: "MED-INS-10" }).getAttribute("value"));
await f.getByLabel("الكمية 1").fill("100");
await f.getByRole("button", { name: "إنشاء وتقديم" }).click();
await page.waitForSelector("[data-testid=store-doc]");
await status("مقدَّم");
await shot("request-submitted-ar");
const req = (await api("su.health", "GET", "/api/stock/docs?kind=REQUEST")).find(d => d.status === "SUBMITTED");
for (const u of ["stores.review.health", "asst.health", "dep.health"]) await api(u, "POST", `/api/stock/docs/${req.id}/act`, { decision: "done" });

await login("stores.health", "en");
await go("/stores/new");
const g = page.getByTestId("store-new");
await g.getByRole("tab", { name: "Issue voucher" }).click();
await g.getByLabel("Store request").selectOption(String(req.id));
await g.getByLabel("Item 1").selectOption(await g.getByLabel("Item 1").locator("option", { hasText: "MED-INS-10" }).getAttribute("value"));
await g.getByLabel("Quantity 1").fill("100");
await g.getByRole("button", { name: "Create and submit" }).click();
await page.waitForSelector("[data-testid=store-doc]");
await status("Submitted");
const iv = (await api("stores.health", "GET", "/api/stock/docs?kind=ISSUE&status=SUBMITTED")).find(d => d.request_id === req.id);
for (const u of ["stores.review.health", "asst.health"]) await api(u, "POST", `/api/stock/docs/${iv.id}/act`, { decision: "done" });
await login("proc.health", "fr");
await go("/stores/docs");
await openDoc(iv.ref, "Agir");
await page.getByTestId("store-act").getByRole("button", { name: "Finaliser – mouvementer le stock" }).click();
await status("Finalisé");
await shot("issue-finalised-fr");

// 6. a count, returned for correction by the chief store officer (Arabic)
const items = await api("stores.health", "GET", "/api/stock/items");
const syr = items.find(i => i.code === "MED-SYR-5");
const adj = await api("stores.health", "POST", "/api/stock/docs", { kind: "ADJUSTMENT", note: "Quarterly count of the main store", lines: [{ itemId: syr.id, countedQty: syr.qty - 20 }], submit: true });
await login("chief.stores.health", "ar");
await go("/stores/docs");
await openDoc(adj.ref, "اتخاذ إجراء");
await page.getByTestId("store-act").getByLabel("ملاحظة أو سبب").fill("Attach the count sheet signed by the committee");
await page.getByTestId("store-act").getByRole("button", { name: "إعادة للتصحيح" }).click();
await status("مسودة");
await shot("adjustment-returned-ar");

// 7. reports (English) and the duties (administrator, English)
await login("stores.health", "en");
await go("/stores/reports");
await page.getByTestId("store-report").locator("tr", { hasText: "MED-GLV-100" }).first().waitFor();
await shot("report-balance-en");
await page.getByLabel("Report").selectOption("pending");
await page.getByTestId("store-report").locator("tr", { hasText: "SAJ-" }).first().waitFor().catch(() => page.getByText("Nothing to show.").waitFor());
await shot("report-pending-en");
await login("admin", "en");
await go("/stores/stores");
await page.getByTestId("store-duties").locator("tr", { hasText: "chief.stores.health" }).waitFor();
await shot("duties-admin-en");

await browser.close();
if (errors.length) { console.error("Page errors:", errors); process.exit(1); }
console.log(`Stores stage 11 rehearsal passed – ${n} screenshots in ${OUT}/`);
