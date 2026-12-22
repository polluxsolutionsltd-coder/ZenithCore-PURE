// Browser rehearsal – stage 2 of the remaining build: the RFP general requirements (fresh seed).
//  1. An official reads her payslips, loses the connection and still reads them from the encrypted
//     copy on her device; signing out deletes it (RFP 2.18, English).
//  2. A spending unit captures a payment request offline; it is sent when the connection returns
//     and the audit trail carries the offline flag (RFP 2.18, Arabic).
//  3. Find and replace in a text field (RFP 2.1.4, French).
//  4. The auditor exports the audit trail as PDF/A and Excel (RFP 2.1.5, English).
//  5. Ministry HR requests a sovereign-data change; central administration approves it (RFP 3.10.2, Arabic / French).
//  6. A development partner reads public debt and cannot change anything (RFP 2.1.7, English).
// Usage: node scripts/e2e-grp-rfp-gaps.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-grp-rfp-gaps";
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
const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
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
/** Every record the secure store keeps is ciphertext: no readable text of the payslips on the device. */
const storeHolds = () => page.evaluate(() => new Promise(res => {
  const r = indexedDB.open("zc-secure", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => {
    const tx = r.result.transaction("kv", "readonly"), out = [];
    const c = tx.objectStore("kv").openCursor();
    c.onsuccess = () => { const cur = c.result; if (!cur) { r.result.close(); res(out); return; } const v = cur.value; out.push({ key: String(cur.key), plain: v instanceof CryptoKey ? "key" : new TextDecoder().decode(new Uint8Array(v.data)) }); cur.continue(); };
  };
}));

// 1. Payslips read offline from the encrypted copy; sign-out deletes it (English)
await login("emp.00003", "en");
await go("/portal");
await page.getByRole("tab", { name: /Payslips|Pay/ }).first().click();
await page.waitForTimeout(800);
const before = await storeHolds();
must(before.some(r => r.key === "get:/api/portal/payslips"), "payslips not kept for offline reading");
must(before.every(r => r.plain === "key" || !/EMP-00003|net|gross/i.test(r.plain)), "a record is readable without the key");
await context.setOffline(true);
await page.reload();
await page.waitForSelector("header.top");
await page.getByRole("tab", { name: /Payslips|Pay/ }).first().click();
await page.getByTestId("saved-copy").waitFor();
await shot("payslips-offline-saved-copy-en");
await context.setOffline(false);
await page.reload();
await page.waitForSelector("header.top");
await page.getByRole("button", { name: "Sign out" }).click();
await page.locator("input[autocomplete=username]").waitFor();
await page.waitForTimeout(300);
must((await storeHolds()).length === 0, "the device still holds data after sign-out");

// 2. A payment request captured offline, sent when the connection returns, flagged in the audit trail (Arabic)
await login("su.health", "ar");
await go("/documents/new");
await context.setOffline(true);
await page.locator("select").first().selectOption("0203-01-2221");
const inputs = page.locator("form.form input");
await inputs.nth(0).fill("Al-Sham Medical Supplies");
await inputs.nth(1).fill(process.env.DEMO_IBAN ?? "SY600010000000123456789012");
await page.locator("form.form textarea").fill("لوازم طبية – سُجّلت دون اتصال في المستوصف");
await inputs.nth(2).fill("125000");
await page.locator("form.form button.btn.primary").click();
await page.locator(".btn.outbox").waitFor();
await shot("request-queued-offline-ar");
await context.setOffline(false);
await page.evaluate(() => window.dispatchEvent(new Event("online")));
await page.waitForFunction(() => !document.querySelector(".btn.outbox"), null, { timeout: 15000 });
const flagged = await api("auditor.cofc", "GET", "/api/audit/search?action=document.create&limit=5");
must(flagged.some(r => r.data?.offline?.capturedAt), "the audit trail has no offline flag");

// 3. Find and replace in the request text (French)
await login("su.health", "fr");
await go("/documents/new");
const ta = page.locator("textarea").first();
await ta.fill("Seringues 5 ml. Seringues 10 ml. Gants.");
await ta.focus();
await page.keyboard.press("Control+h");
const panel = page.getByTestId("find-panel");
await panel.getByRole("textbox", { name: "Rechercher" }).fill("Seringues");
await panel.getByRole("textbox", { name: "Remplacer par" }).fill("Aiguilles");
await panel.getByRole("button", { name: "Tout remplacer" }).click();
must((await ta.inputValue()) === "Aiguilles 5 ml. Aiguilles 10 ml. Gants.", "replace all did not change the field");
await shot("find-replace-fr");
await panel.getByRole("button", { name: "Fermer" }).click().catch(() => page.keyboard.press("Escape"));

// 4. The audit trail exported as PDF/A and Excel (English)
await login("auditor.cofc", "en");
await go("/audit");
const menu = page.locator(".export-menu").first();
await menu.locator("select").selectOption("pdf");
const [pdf] = await Promise.all([page.waitForEvent("download"), menu.getByRole("button", { name: "Export" }).click()]);
must(pdf.suggestedFilename().endsWith(".pdf"), "no PDF");
const head = fs.readFileSync(await pdf.path()).subarray(0, 9).toString("latin1");
must(head === "%PDF-1.4\n", "the export is not a PDF/A-1 file");
await menu.locator("select").selectOption("xlsx");
const [xlsx] = await Promise.all([page.waitForEvent("download"), menu.getByRole("button", { name: "Export" }).click()]);
must(xlsx.suggestedFilename().endsWith(".xlsx"), "no Excel file");
await shot("audit-export-en");

// 5. Sovereign data: requested by ministry HR (Arabic), approved by central administration (French)
await login("hr.health", "ar");
await go("/hr");
await page.getByRole("tab", { name: "العاملون" }).click();
await page.getByTestId("employees").getByRole("button", { name: /EMP-00003/ }).click();
await page.getByTestId("g3-request").locator("summary").click();
const g3 = page.getByTestId("g3-request");
await g3.locator("input[type=date]").first().fill("1981-04-12");
await g3.locator("input").last().fill("مستخرج قيد مدني يبيّن تاريخ ولادة مختلفاً");
await g3.getByRole("button", { name: "إرسال الطلب" }).click();
await page.getByTestId("record-requests").waitFor();
await shot("g3-request-ar");
await login("hr.head", "fr");
await go("/hr");
await page.getByRole("tab", { name: "Groupes de données" }).click();
const queue = page.getByTestId("central-queue");
await queue.getByRole("textbox").first().fill("Conforme à l’extrait d’état civil");
await queue.getByRole("button", { name: "Approuver" }).first().click();
await page.getByText("Approuvée ; le dossier est mis à jour.").waitFor();
await shot("g3-approved-fr");
const rec = await api("hr.mof", "GET", "/api/hr/employees/EMP-00003/record");
must(rec.employee.birth_date === "1981-04-12", "the record was not updated");

// 6. A development partner reads public debt; nothing can be changed (English)
await login("dp.partner", "en");
await page.getByTestId("read-only").waitFor();
const nav = await page.locator("nav.nav a").allTextContents();
must(!nav.some(x => /Human resources|Payroll|Users/.test(x)), `partner sees ${nav.join(", ")}`);
await go("/debt");
await shot("partner-debt-en");

await browser.close();
if (errors.length) { console.error("page errors:", errors); process.exit(1); }
console.log(`RFP general requirements rehearsal passed: ${n} screenshots in ${OUT}`);
