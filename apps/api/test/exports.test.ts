/**
 * RFP 2.1.5: every list and report exports as CSV, Excel, Word, HTML, XML and JSON, and as
 * PDF/A-1b – mandatory for official financial documents and audit-trail exports. Printed
 * documents are PDF/A-1b too.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { startApp } from "./helpers.js";
import { readXlsx } from "../src/lib/xlsx.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

async function get(path: string, user: string) {
  const t = (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
  const r = await fetch(app.base + path, { headers: { authorization: `Bearer ${t}` } });
  return { status: r.status, type: r.headers.get("content-type") ?? "", disposition: r.headers.get("content-disposition") ?? "", body: Buffer.from(await r.arrayBuffer()) };
}
/** Names of the entries in a ZIP (Office files), from the central directory. */
function entries(buf: Buffer) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(end + 16); const out: Record<string, string> = {};
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), cm = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42), size = buf.readUInt32LE(p + 20);
    const name = buf.subarray(p + 46, p + 46 + n).toString();
    const lh = 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    out[name] = zlib.inflateRawSync(buf.subarray(off + lh, off + lh + size)).toString("utf8");
    p += 46 + n + x + cm;
  }
  return out;
}
/** The structural requirements of PDF/A-1b that a file must meet (checked in full with veraPDF/pikepdf during development). */
function assertPdfA(buf: Buffer) {
  const s = buf.toString("latin1");
  assert.ok(s.startsWith("%PDF-1.4\n%"), "PDF 1.4 header with binary comment");
  assert.match(s, /<pdfaid:part>1<\/pdfaid:part><pdfaid:conformance>B<\/pdfaid:conformance>/, "XMP identifies PDF/A-1b");
  assert.match(s, /\/OutputIntents \[\d+ 0 R\]/); assert.match(s, /\/S \/GTS_PDFA1/);
  assert.match(s, /\/CIDSet \d+ 0 R/, "font subsets carry a CIDSet");
  assert.doesNotMatch(s, /\/ExtGState|\/ca |\/CA |\/SMask|\/Encrypt/, "no transparency, no encryption");
  assert.match(s, /trailer\n<< .*\/ID \[<[0-9a-f]{32}> <[0-9a-f]{32}>\]/, "file identifier");
}

test("the audit trail exports in every format; PDF/A-1b is logged with a verification code", async () => {
  const base = "/api/audit/search?limit=5"; // exports are themselves audited, so the trail grows between calls
  const json = await get(base, "auditor.cofc");
  assert.equal(json.status, 200);
  const n = JSON.parse(json.body.toString()).length;
  assert.equal(n, 5);

  const csv = await get(`${base}&format=csv`, "auditor.cofc");
  assert.match(csv.type, /text\/csv/); assert.match(csv.disposition, /audit-trail\.csv|\.csv/);

  const x = await get(`${base}&format=xlsx`, "auditor.cofc");
  assert.match(x.type, /spreadsheetml/);
  const grid = readXlsx(x.body);
  assert.equal(grid.length, n + 1); assert.equal(grid[0][0], "id");

  const d = await get(`${base}&format=docx&lang=ar`, "auditor.cofc");
  const parts = entries(d.body);
  assert.ok(parts["word/document.xml"].includes("<w:bidi/>"), "Arabic exports read right to left");
  assert.equal((parts["word/document.xml"].match(/<w:tr>/g) ?? []).length, n + 1, "a header row and one row per entry");

  const h = await get(`${base}&format=html&lang=fr`, "auditor.cofc");
  assert.match(h.body.toString(), /<html lang="fr" dir="ltr">/);
  const xml = await get(`${base}&format=xml`, "auditor.cofc");
  assert.match(xml.body.toString(), new RegExp(`<export name="[^"]+" [^>]*rows="${n}"`));
  const js = JSON.parse((await get(`${base}&format=json`, "auditor.cofc")).body.toString());
  assert.equal(js.rows.length, n); assert.ok(js.columns.includes("hash"));

  const pdf = await get(`${base}&format=pdf&lang=en&title=Audit%20trail`, "auditor.cofc");
  assert.equal(pdf.status, 200); assert.equal(pdf.type, "application/pdf");
  assertPdfA(pdf.body);
  const { db } = await import("../src/db/index.js");
  const logged = (await db().query("SELECT code, copy_no FROM print_log WHERE form = 'export' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.ok(logged.code);
  const v = await (await fetch(`${app.base}/api/public/forms/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: logged.code }) })).json();
  assert.equal(v.valid, true); assert.equal(v.form, "export");
  const ex = (await db().query("SELECT data FROM audit_log WHERE action = 'data.exported' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(ex.data.format, "pdf");
});

test("printed forms are PDF/A-1b", async () => {
  const p = await get("/api/hr/print/attestation?employee=EMP-00003&lang=ar", "hr.health");
  assert.equal(p.status, 200);
  assertPdfA(p.body);
});

test("an unknown format is plain JSON; text cannot become a spreadsheet formula", async () => {
  const r = await get("/api/audit/search?limit=5&format=exe", "auditor.cofc");
  assert.match(r.type, /application\/json/);
  const { toXlsx, toCsvText } = await import("../src/lib/export.js");
  const sheet = entries(toXlsx([{ a: "=HYPERLINK(\"http://x\")", b: 12.5 }], ["a", "b"], { name: "t" }))["xl/worksheets/sheet1.xml"];
  assert.ok(!sheet.includes("<f>"), "no formula cells");
  assert.match(sheet, /<v>12.5<\/v>/);
  assert.match(toCsvText([{ a: "=1+1" }], ["a"]), /'=1\+1/);
});
