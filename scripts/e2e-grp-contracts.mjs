// Browser rehearsal – contract management (fresh seed, Central Bank sandbox running).
//  1. Procurement officer (English) registers a works contract on an awarded commitment:
//     terms (advance, retention, performance guarantee, defects period) and three milestones;
//     records the performance and advance guarantees.
//  2. Aleppo Education Directorate (Arabic): the advance passes its checks and is requested;
//     milestone 1 is accepted (signed) and requested net of retention and advance recovery.
//  3. Procurement officer (French) proposes a variation within the limit; the ministry
//     (Arabic) approves and signs it: commitment, schedule and end date move together.
//  4. The remaining milestones and the retention (against a warranty guarantee) are paid;
//     the procurement officer closes the contract and rates the supplier.
//  5. A second contract with an overdue milestone and a guarantee about to lapse: alerts on
//     the register; the ministry terminates it (signed) and calls the guarantee.
//  6. The public portal lists the contract awards; the supplier register shows the rating.
// Usage: node scripts/e2e-grp-contracts.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-contracts";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) tokens[user] = (await (await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: PW }) })).json()).token;
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${user} ${method} ${path} → ${r.status} ${JSON.stringify(j)}`);
  return j;
}
/** A procurement on an Education line through award and the controller's visa. */
async function awarded(line, title, bids) {
  const p = await api("su.education", "POST", "/api/procurements", { budgetLineId: line, title, estimate: bids[0] + 500_000 });
  await api("proc.education", "POST", `/api/procurements/${p.id}/open`, { closingDate: day(0) });
  const sups = (await api("proc.education", "GET", "/api/suppliers")).filter(s => s.status === "ACTIVE");
  for (const [i, a] of bids.entries()) await api("proc.education", "POST", `/api/procurements/${p.id}/bids`, { supplierId: sups[i].id, amount: a, compliant: true });
  const d = await api("proc.education", "GET", `/api/procurements/${p.id}`);
  const low = d.bids.reduce((a, b) => (b.amount < a.amount ? b : a));
  await api("proc.education", "POST", `/api/procurements/${p.id}/propose`, { bidId: low.id });
  await api("min.education", "POST", `/api/procurements/${p.id}/award`, { decision: "approve" });
  const k = (await api("proc.education", "GET", "/api/commitments")).find(x => x.procurement_ref === d.ref);
  if (k.status === "PENDING_VISA") await api("fc.education", "POST", `/api/commitments/${k.id}/visa`, { decision: "grant" });
  return k;
}
/** A payment request raised from the contract, through approval and payment by the Central Bank sandbox. */
async function pay(docId) {
  await api("su.education", "POST", `/api/documents/${docId}/submit`, {});
  await api("min.education", "POST", `/api/documents/${docId}/actions/approve`, {});
  await api("rto.aleppo", "POST", `/api/documents/${docId}/actions/approve`, {});
  await api("treasury.hq", "POST", `/api/documents/${docId}/actions/authorise`, {});
  const d = await api("treasury.hq", "GET", `/api/documents/${docId}`);
  await api("treasury.hq", "POST", `/api/payment-orders/${d.paymentOrder.id}/send`, {});
}

const works = await awarded("0410-05-3112", "إعادة تأهيل ثانوية الحمدانية (Rehabilitation of Al-Hamdaniya secondary school)", [12_000_000, 12_600_000, 13_100_000]);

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
const status = text => page.locator("[role=status]", { hasText: text }).waitFor();

// 1. Register the works contract and its guarantees (English)
await login("proc.education", "en");
await go("/contracts");
await page.getByRole("button", { name: "Register a contract" }).click();
const f = page.getByTestId("new-contract");
await f.getByLabel("Awarded commitment").selectOption(String(works.id));
await f.getByLabel("Kind").selectOption("WORKS");
await f.getByLabel("Signed on").fill(day(-2));
await f.getByLabel("Start date").fill(day(-1));
await f.getByLabel("End date").fill(day(180));
await f.getByLabel("Advance (%)").fill("10");
await f.getByLabel("Retention (%)").fill("5");
await f.getByLabel("Performance guarantee (%)").fill("10");
await f.getByLabel("Defects liability period (days)").fill("365");
const ms = [["أعمال الإنشاء والسقف (Structural repairs and roofing)", 60, 4_000_000], ["الصفوف والتمديدات الصحية والكهربائية (Classrooms, plumbing and electrics)", 120, 5_000_000], ["الإكساء والباحة والتسليم (Finishing, yard and handover)", 170, 3_000_000]];
for (const [i, [d, due, a]] of ms.entries()) {
  if (i > 0) await f.getByRole("button", { name: "Add a milestone" }).click();
  await f.getByLabel(`Milestone ${i + 1}`, { exact: true }).fill(d);
  await f.getByLabel(`Due date ${i + 1}`).fill(day(due));
  await f.getByLabel(`Amount ${i + 1}`).fill(String(a));
}
await f.getByTestId("schedule-total").locator(".chip.ok").waitFor();
await shot("register-works-contract");
await f.getByRole("button", { name: "Register the contract" }).click();
await page.getByTestId("milestones").waitFor();
const contractId = Number(page.url().split("/").pop());
for (const g of [["PERFORMANCE", "PG-2027-115", 1_400_000, 500], ["ADVANCE", "AG-2027-031", 1_200_000, 200]]) {
  await page.getByRole("button", { name: "Record a guarantee" }).click();
  const gf = page.getByTestId("guarantee-form");
  await gf.getByLabel("Guarantee").selectOption(g[0]);
  await gf.getByLabel("Issuing bank").fill("Commercial Bank of Syria – Aleppo");
  await gf.getByLabel("Number").fill(g[1]);
  await gf.getByLabel("Amount (SYP)").fill(String(g[2]));
  await gf.getByLabel("Expiry").fill(day(g[3]));
  await gf.getByRole("button", { name: "Record" }).click();
  await status(g[1]);
}
await shot("contract-with-guarantees");

// 2. The directorate requests the advance, accepts milestone 1 and requests it (Arabic)
await login("su.education", "ar");
await go(`/contracts/${contractId}`);
await page.getByTestId("pay-advance").getByRole("button", { name: "إنشاء طلب الدفع" }).click();
await status("PR-");
const adv = (await api("su.education", "GET", `/api/contracts/${contractId}`)).payments_list[0];
await pay(adv.document_id);
await page.reload(); await page.getByTestId("milestones").waitFor();
const row1 = page.getByTestId("milestone-1");
await row1.getByLabel("ملاحظة الاستلام (الكشف، المحضر) 1").fill("كشف موقعي بتاريخ 12 آذار: السقف والهيكل منجزان (Site inspection: roof and structure complete)");
await row1.getByRole("button", { name: "استلام وتوقيع" }).click();
await status("1");
await row1.getByRole("button", { name: "إنشاء طلب الدفع" }).click();
await status("PR-");
await row1.locator(".chip.ok", { hasText: "توقيع صحيح" }).waitFor();
await shot("milestone-accepted-requested-ar");

// 3. A variation within the limit (French), approved and signed by the ministry (Arabic)
const c1 = await api("su.education", "GET", `/api/contracts/${contractId}`);
await pay(c1.milestones[0].payment.document_id);
await login("proc.education", "fr");
await go(`/contracts/${contractId}`);
await page.getByRole("button", { name: "Proposer un avenant" }).click();
const vf = page.getByTestId("variation-form");
await vf.getByLabel("Variation du montant (négative pour réduire)").fill("1500000");
await vf.getByLabel("Nouvelle date de fin (facultatif)").fill(day(210));
await vf.getByRole("textbox", { name: "Nouveau jalon" }).fill("كتلة صحية إضافية (Bloc sanitaire supplémentaire)");
await vf.getByLabel("Échéance").fill(day(190));
await vf.getByLabel("Motif de l’avenant").fill("Bloc sanitaire ajouté après l’inspection sanitaire de mars");
await vf.getByRole("button", { name: "Soumettre pour approbation" }).click();
await status("1");
await login("min.education", "ar");
await go(`/contracts/${contractId}`);
const v = page.getByTestId("variation-1");
await v.getByLabel("السبب أو المرجع").fill("تقرير مديرية الصحة 4/2027 (Health directorate report 4/2027)");
await v.getByRole("button", { name: "الموافقة والتوقيع" }).click();
await v.locator(".chip.ok", { hasText: "توقيع صحيح" }).waitFor();
await shot("variation-approved-ar");

// 4. The rest of the works, the retention against a warranty, closure with the rating
let c = await api("su.education", "GET", `/api/contracts/${contractId}`);
for (const m of c.milestones.slice(1)) {
  await api("su.education", "POST", `/api/contracts/${contractId}/milestones/${m.id}/accept`, { note: `Inspected and accepted: ${m.description}` });
  const p = await api("su.education", "POST", `/api/contracts/${contractId}/payments`, { kind: "MILESTONE", milestoneId: m.id });
  await pay(p.documentId);
}
c = await api("su.education", "GET", `/api/contracts/${contractId}`);
await api("proc.education", "POST", `/api/contracts/${contractId}/guarantees`, { kind: "WARRANTY", issuer: "Commercial Bank of Syria – Aleppo", number: "WG-2027-007", amount: c.retention_held, expiry: day(400) });
const ret = await api("su.education", "POST", `/api/contracts/${contractId}/payments`, { kind: "RETENTION" });
await pay(ret.documentId);
await login("proc.education", "en");
await go(`/contracts/${contractId}`);
await page.getByRole("button", { name: "Close the contract" }).click();
const cf = page.getByTestId("close-form");
await cf.getByLabel("Quality").selectOption("4");
await cf.getByLabel("Timeliness").selectOption("3");
await cf.getByLabel("Compliance with the contract").selectOption("5");
await cf.getByLabel("Comment on the supplier's performance").fill("Good workmanship; the sanitation block was two weeks late");
await cf.getByRole("button", { name: "Close and record the rating" }).click();
await page.getByTestId("rating").waitFor();
await shot("contract-closed-rated");

// 5. Alerts on a second contract, then termination by the ministry
const goods = await awarded("0410-05-2211", "أثاث مدرسي لمدارس حلب – المنطقة 5 (School furniture, Aleppo district 5)", [2_000_000, 2_100_000, 2_200_000]);
const g = await api("proc.education", "POST", "/api/contracts", { commitmentId: goods.id, kind: "GOODS", signedOn: day(-40), startDate: day(-30), endDate: day(60), performancePct: 5,
  milestones: [{ description: "توريد المقاعد (Delivery of desks)", dueDate: day(-5), amount: 1_200_000 }, { description: "توريد الكراسي (Delivery of chairs)", dueDate: day(40), amount: 800_000 }] });
await api("proc.education", "POST", `/api/contracts/${g.id}/guarantees`, { kind: "PERFORMANCE", issuer: "Bank of Aleppo", number: "PG-55", amount: 100_000, expiry: day(10) });
await go("/contracts");
await page.getByTestId("contract-alerts").waitFor();
await shot("register-with-alerts");
await login("min.education", "en");
await go(`/contracts/${g.id}`);
await page.getByRole("button", { name: "Terminate the contract" }).click();
const tf = page.getByTestId("terminate-form");
await tf.getByLabel("Reason for termination").fill("Desks not delivered five days after the due date despite formal notice");
await tf.getByLabel("Call the performance guarantee").check();
await tf.getByRole("button", { name: "Terminate and sign" }).click();
await page.locator("dd .chip.ok", { hasText: "Signature valid" }).waitFor();
await shot("contract-terminated");

// 6. The public portal and the supplier register
await page.goto(BASE + "/#/public"); await page.reload();
await page.getByTestId("public-contracts").locator("tbody tr").first().waitFor();
await page.getByTestId("public-contracts").scrollIntoViewIfNeeded();
await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-public-contract-awards.png`, fullPage: true });
await login("proc.education", "en");
await go("/procurement/suppliers");
await page.getByText("4 / 5").waitFor();
await shot("supplier-rating");

await browser.close();
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`Contract management rehearsal passed – ${n} screenshots in ${OUT}/`);
