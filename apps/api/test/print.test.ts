/**
 * Printed forms (PDF): amounts in words, Arabic shaping and right-to-left order, every
 * form produced as a well-formed PDF carrying its Arabic text, the record's own
 * permissions, original/copy numbering, the audit trail, and the public check of a code.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { startApp, startCbs, authorised } from "./helpers.js";
import { amountInWordsAr, amountInWordsEn, amountInWordsFr } from "../src/lib/words.js";
import { bidiRuns, visualOrder, shapeLine } from "../src/lib/pdf/text.js";

let app: Awaited<ReturnType<typeof startApp>>;
let cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

test("amounts in words follow Arabic agreement, and English and French usage", () => {
  const ar: [number, string, string?][] = [
    [1, "فقط ليرة سورية واحدة لا غير"], [2, "فقط ليرتان سوريتان لا غير"], [3, "فقط ثلاث ليرات سورية لا غير"], [3, "فقط ثلاثة دولارات أمريكية لا غير", "USD"],
    [11, "فقط إحدى عشرة ليرة سورية لا غير"], [11, "فقط أحد عشر دولاراً أمريكياً لا غير", "USD"], [200, "فقط مئتا ليرة سورية لا غير"], [2000, "فقط ألفا ليرة سورية لا غير"],
    [3000, "فقط ثلاثة آلاف ليرة سورية لا غير"], [11000, "فقط أحد عشر ألف ليرة سورية لا غير"], [101000, "فقط مئة ألف وألف ليرة سورية لا غير"],
    [1_250_000, "فقط مليون ومئتان وخمسون ألف ليرة سورية لا غير"],
    [3_456_789, "فقط ثلاثة ملايين وأربعمئة وستة وخمسون ألفاً وسبعمئة وتسع وثمانون ليرة سورية لا غير"],
    [15_000_000.75, "فقط خمسة عشر مليون ليرة سورية وخمسة وسبعون قرشاً لا غير"],
  ];
  for (const [n, want, cur] of ar) assert.equal(amountInWordsAr(n, cur), want, String(n));
  assert.equal(amountInWordsEn(1_250_000.5), "One million two hundred and fifty thousand Syrian pounds and fifty piastres only");
  assert.equal(amountInWordsEn(1005), "One thousand and five Syrian pounds only");
  assert.equal(amountInWordsFr(280), "Deux cent quatre-vingts livres syriennes");
  assert.equal(amountInWordsFr(80_000), "Quatre-vingt mille livres syriennes");
  assert.equal(amountInWordsFr(71), "Soixante et onze livres syriennes");
  assert.equal(amountInWordsFr(21), "Vingt et une livres syriennes");
  assert.equal(amountInWordsFr(2_000_000), "Deux millions de livres syriennes");
});

test("Arabic is shaped by the font and laid out right to left with numbers and codes left to right", () => {
  const lamAlef = shapeLine("لا", { rtl: true });
  assert.equal(lamAlef.glyphs.length, 1, "lam-alef is one ligature glyph");
  const beh = (s: string) => shapeLine(s, { rtl: true }).glyphs.map(g => g.gid);
  assert.notDeepEqual(beh("ب"), beh("بب").slice(0, 1), "a joining letter changes form");
  const runs = bidiRuns("طلب رقم PR-2026-1 بمبلغ 1,250.50", true);
  assert.deepEqual(runs.map(r => [r.text, r.level]), [["طلب رقم ", 1], ["PR-2026-1", 2], [" بمبلغ ", 1], ["1,250.50", 2]]);
  assert.deepEqual(visualOrder(runs).map(r => r.text), ["1,250.50", " بمبلغ ", "PR-2026-1", "طلب رقم "]);
  assert.deepEqual(bidiRuns("Hospital مستشفى (Damascus)", false).map(r => r.level), [0, 1, 0]);
});

/* ---------- the forms ---------- */
function streams(pdf: Buffer): string {
  // all page content, decompressed (latin1 keeps the bytes)
  let out = "";
  const s = pdf.toString("latin1");
  for (const m of s.matchAll(/>>\nstream\n/g)) {
    const start = m.index! + m[0].length, end = s.indexOf("\nendstream", start);
    if (end < 0) break;
    try { out += zlib.inflateSync(pdf.subarray(start, end)).toString("latin1"); } catch { /* images */ }
  }
  return out;
}
const hexOf = (s: string) => { const b = Buffer.from(s, "utf16le"); b.swap16(); return b.toString("hex").toUpperCase(); };
function wellFormed(pdf: Buffer) {
  const s = pdf.toString("latin1");
  assert.ok(s.startsWith("%PDF-1.4") && s.trimEnd().endsWith("%%EOF"), "PDF/A-1b is PDF 1.4");
  const start = Number(/startxref\n(\d+)/.exec(s)![1]);
  assert.ok(s.slice(start).startsWith("xref"), "startxref points at the table");
  const offs = [...s.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map(m => Number(m[1]));
  offs.forEach((o, k) => assert.ok(s.slice(o).startsWith(`${k + 1} 0 obj`), `object ${k + 1} at its offset`));
  // and qpdf's full check, where qpdf is installed
  const file = path.join(os.tmpdir(), `zc-print-${process.pid}.pdf`);
  fs.writeFileSync(file, pdf);
  try { execFileSync("qpdf", ["--check", file], { stdio: "ignore" }); } catch (e: any) { if (e.code !== "ENOENT") throw new Error("qpdf rejects the PDF"); }
}

async function raw(path: string, user?: string) {
  const token = user ? (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token : undefined;
  const r = await fetch(app.base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: r.status, type: r.headers.get("content-type"), body: Buffer.from(await r.arrayBuffer()) };
}

let ids: Record<string, string> = {};
test("every form prints as a well-formed PDF with its Arabic text, in each language", async () => {
  const doc = await authorised(app, 1_250_000);
  const hq = await app.as("treasury.hq");
  await hq.post(`/api/payment-orders/${doc.paymentOrder.id}/send`);
  const su = await app.as("su.health");
  const s = (await (await app.as("proc.health")).get("/api/suppliers")).body[0];
  const k = await su.post("/api/commitments", { budgetLineId: "0203-01-3121", supplierId: s.id, description: "Maintenance contract", amount: 800_000 });
  await (await app.as("fc.health")).post(`/api/commitments/${k.body.id}/visa`, { decision: "grant" });
  const q = Math.floor(new Date().getMonth() / 3) + 1;
  const w = await (await app.as("budget.mof")).post("/api/warrants", { ministryId: "MIN-0203", quarter: q, note: "Quarter release", lines: [{ lineId: "0203-01-3121", amount: 1_000_000 }] });
  await hq.post(`/api/warrants/${w.body.id}/decision`, { decision: "approve" });
  const rc = await (await app.as("cashier.damascus")).post("/api/receipts", { revenueCode: "1401", payerName: "Barada Trading Co.", amount: 300_000, method: "CASH" });
  const hr = await app.as("hr.mof");
  const run = (await hr.post("/api/payroll/runs", { period: "2026-02", ministryId: "MIN-0203" })).body;
  const line = (await hr.get(`/api/payroll/runs/${run.id}`)).body.lines.find((l: any) => l.included);
  ids = { "payment-request": String(doc.id), "payment-order": String(doc.paymentOrder.id), commitment: String(k.body.id), warrant: String(w.body.id), receipt: String(rc.body.id), payslip: `${run.id}:${line.employee_no}` };
  const who: Record<string, string> = { "payment-request": "su.health", "payment-order": "treasury.hq", commitment: "su.health", warrant: "budget.mof", receipt: "cashier.damascus", payslip: "hr.mof" };
  const title: Record<string, string> = { "payment-request": "طلب صرف", "payment-order": "أمر دفع إلى مصرف سورية المركزي", commitment: "شهادة حجز اعتماد (ارتباط)", warrant: "إذن إطلاق اعتمادات", receipt: "إيصال قبض", payslip: "قسيمة راتب" };
  for (const [form, id] of Object.entries(ids)) {
    const r = await raw(`/api/print/${form}/${encodeURIComponent(id)}?lang=ar`, who[form]);
    assert.equal(r.status, 200, `${form}: ${r.body.toString().slice(0, 200)}`);
    assert.equal(r.type, "application/pdf");
    wellFormed(r.body);
    const text = streams(r.body);
    assert.ok(text.includes(hexOf(title[form])), `${form}: Arabic title in the page`);
    assert.ok(text.includes(hexOf("فقط ")), `${form}: amount in words`);
    assert.ok(r.body.length < 120_000, `${form}: fonts are subset (${r.body.length} bytes)`);
  }
  for (const lang of ["en", "fr"]) {
    const r = await raw(`/api/print/payment-request/${ids["payment-request"]}?lang=${lang}`, "su.health");
    wellFormed(r.body);
    assert.ok(streams(r.body).includes(hexOf(lang === "en" ? "One million two hundred and fifty thousand Syrian pounds only" : "Un million deux cent cinquante mille livres syriennes")));
  }
});

test("only those who may see a record may print it", async () => {
  assert.equal((await raw(`/api/print/payment-request/${ids["payment-request"]}`)).status, 401);
  assert.equal((await raw(`/api/print/payment-request/${ids["payment-request"]}`, "su.education")).status, 404, "another ministry's unit");
  assert.equal((await raw(`/api/print/payslip/${ids.payslip}`, "su.health")).status, 403);
  assert.equal((await raw("/api/print/not-a-form/1", "su.health")).status, 404);
});

test("the first print is the original, later ones are numbered copies; each is audited and can be checked publicly", async () => {
  const { db } = await import("../src/db/index.js");
  const before = (await db().query("SELECT max(copy_no) AS n FROM print_log WHERE form = 'warrant' AND object_id = $1", [ids.warrant])).rows[0].n;
  await raw(`/api/print/warrant/${ids.warrant}?lang=en`, "budget.mof");
  const rows = (await db().query("SELECT copy_no, code, lang FROM print_log WHERE form = 'warrant' AND object_id = $1 ORDER BY copy_no", [ids.warrant])).rows;
  assert.deepEqual(rows.map((r: any) => r.copy_no), [1, 2]);
  assert.equal(before, 1);
  assert.equal(rows[0].code, rows[1].code, "the same facts give the same code");
  const r2 = await raw(`/api/print/warrant/${ids.warrant}?lang=en`, "budget.mof");
  assert.ok(streams(r2.body).includes(hexOf("COPY 3")));
  const audit = (await (await app.as("auditor.cofc")).get("/api/audit?entity=warrant")).body;
  assert.ok((audit.rows ?? audit).some((a: any) => a.action === "form.printed"));
  const ok = await fetch(`${app.base}/api/public/forms/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: rows[0].code.toLowerCase().replace("-", "") }) }).then(r => r.json());
  assert.equal(ok.valid, true);
  assert.equal(ok.form, "warrant");
  assert.equal(ok.copies, 3);
  assert.equal(ok.status, "APPROVED");
  const bad = await fetch(`${app.base}/api/public/forms/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "00000-00000" }) }).then(r => r.json());
  assert.equal(bad.valid, false);
});
