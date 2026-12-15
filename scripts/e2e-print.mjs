// Browser rehearsal – printed forms (fresh seed, Central Bank sandbox running).
// Creates one of each record through the API, then: the Print (PDF) button on a payment
// request opens the form (Arabic); every form is printed in Arabic, and the payment
// request also in English and French; each PDF is checked (structure, qpdf where
// installed) and its first page rendered to an image (pdftoppm) for review; a second
// print is a numbered copy; the code printed on a form checks out on the public portal,
// and a made-up code does not.
// Usage: node scripts/e2e-print.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { printFixtures } from "./lib/print-fixtures.mjs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-print";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });
const have = bin => { try { execFileSync(bin, ["-v"], { stdio: "ignore" }); return true; } catch (e) { return e.code !== "ENOENT"; } };
const canRender = have("pdftoppm"), canCheck = have("qpdf");

const fx = await printFixtures(BASE, PW);
const tokens = {};
const token = async u => tokens[u] ??= (await (await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: u, password: PW }) })).json()).token;
const doc = await (await fx.as("treasury.hq")).get(`/api/documents/${fx.documentId}`);

let n = 0;
const errors = [];
async function print(form, id, user, lang) {
  const r = await fetch(`${BASE}/api/print/${form}/${encodeURIComponent(id)}?lang=${lang}`, { headers: { authorization: `Bearer ${await token(user)}` } });
  if (r.status !== 200 || r.headers.get("content-type") !== "application/pdf") throw new Error(`${form} ${lang}: HTTP ${r.status} ${await r.text()}`);
  const pdf = Buffer.from(await r.arrayBuffer());
  const s = pdf.toString("latin1");
  if (!s.startsWith("%PDF-1.7") || !s.trimEnd().endsWith("%%EOF")) throw new Error(`${form}: not a PDF`);
  const name = `${String(++n).padStart(2, "0")}-${form}-${lang}`;
  const file = path.join(OUT, `${name}.pdf`);
  fs.writeFileSync(file, pdf);
  if (canCheck) execFileSync("qpdf", ["--check", file], { stdio: "ignore" });
  if (canRender) execFileSync("pdftoppm", ["-r", "110", "-png", "-f", "1", "-l", "1", "-singlefile", file, path.join(OUT, name)]);
  return { code: r.headers.get("x-zc-verify-code"), copy: Number(r.headers.get("x-zc-copy")), bytes: pdf.length };
}

// 1. every form, Arabic; the payment request also in English and French
const forms = [
  ["payment-request", fx.documentId, "su.health"], ["payment-order", doc.paymentOrder.id, "treasury.hq"], ["commitment", fx.commitmentId, "su.health"],
  ["warrant", fx.warrantId, "budget.mof"], ["purchase-order", fx.procurementId, "proc.health"], ["payslip", `${fx.runId}:${fx.employeeNo}`, "hr.mof"], ["receipt", fx.receiptId, "cashier.damascus"],
];
const printed = {};
for (const [form, id, user] of forms) printed[form] = await print(form, id, user, "ar");
await print("payment-request", fx.documentId, "su.health", "en");
const copy = await print("payment-request", fx.documentId, "su.health", "fr");
if (printed["payment-request"].copy !== 1 || copy.copy !== 3) throw new Error(`copy numbering: ${printed["payment-request"].copy}, ${copy.copy}`);
for (const [form, p] of Object.entries(printed)) if (p.bytes > 120_000) throw new Error(`${form}: ${p.bytes} bytes – fonts not subset?`);

// 2. in the browser: the print control on a payment request, and the public check
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on("pageerror", e => errors.push(String(e)));
const shot = async name => { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: true }); };
await page.goto(BASE + "/#/inbox");
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("zc.lang", "ar"); });
await page.reload();
await page.locator("input[autocomplete=username]").fill("su.health");
await page.locator("input[type=password]").fill(PW);
await page.locator("form button.btn.primary").click();
await page.waitForSelector("header.top");
await page.goto(`${BASE}/#/documents/${fx.documentId}`);
await page.reload();
const ctl = page.getByTestId("print-payment-request");
await ctl.waitFor();
await ctl.scrollIntoViewIfNeeded();
await shot("document-print-control-ar");
const [tab] = await Promise.all([ctx.waitForEvent("page"), ctl.getByRole("button").click()]);
// a browser with a PDF viewer shows it; headless Chromium has none, so the tab downloads it
const outcome = await Promise.race([
  tab.waitForURL(/^blob:/, { timeout: 15_000 }).then(() => "shown", () => new Promise(() => {})), // an aborted navigation means a download: wait for it
  tab.waitForEvent("download", { timeout: 15_000 }).then(async d => { const p = await d.path(); return fs.readFileSync(p).subarray(0, 8).toString("latin1").startsWith("%PDF") ? "downloaded" : "not a PDF"; }),
]).catch(e => String(e));
if (outcome !== "shown" && outcome !== "downloaded") throw new Error("the print button did not deliver the form: " + outcome);
await tab.close().catch(() => {});

await page.goto(`${BASE}/#/public?verify=${encodeURIComponent(printed["payment-order"].code)}`);
await page.reload();
await page.getByTestId("form-verified").waitFor();
await shot("public-check-genuine-ar");
await page.evaluate(() => localStorage.setItem("zc.lang", "en"));
await page.goto(`${BASE}/#/public?verify=12345-ABCDE`);
await page.reload();
await page.getByTestId("form-not-verified").waitFor();
await shot("public-check-unknown-en");
await browser.close();

if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`Printed forms rehearsal passed – ${Object.keys(printed).length} forms in Arabic, the payment request in English and French, copies numbered, codes checked${canRender ? "" : " (pdftoppm not installed: no page images)"}; files in ${OUT}/`);
