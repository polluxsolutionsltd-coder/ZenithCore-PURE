/**
 * Export of any list or report (RFP 2.1.5): CSV, Excel (.xlsx), Word (.docx), HTML, XML,
 * JSON, and PDF/A-1b – the mandatory format for official financial documents and
 * audit-trail exports. Office files are written directly as Office Open XML in a ZIP;
 * no dependencies beyond Node's zlib. Every value is written as text or a number, never
 * as a formula, so an export cannot carry a spreadsheet formula injection.
 */
import zlib from "node:zlib";

export const EXPORT_FORMATS = ["csv", "xlsx", "docx", "html", "xml", "json", "pdf"] as const;
export type ExportFormat = typeof EXPORT_FORMATS[number];
export const isExportFormat = (f: string | null | undefined): f is ExportFormat => !!f && (EXPORT_FORMATS as readonly string[]).includes(f);

export const MIME: Record<ExportFormat, string> = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  html: "text/html; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  json: "application/json; charset=utf-8",
  pdf: "application/pdf",
};

export interface ExportMeta { name: string; title?: string; lang?: string; generatedBy?: string; generatedAt?: Date }

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// characters XML 1.0 does not allow
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
export function cellText(v: any): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
const isNum = (v: any) => typeof v === "number" && Number.isFinite(v);
const rtl = (lang?: string) => lang === "ar";

/* ---------------- ZIP (stored + deflated entries) ---------------- */

export function zip(files: { name: string; data: Buffer | string }[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  // fixed date (1 Jan 2020) so the same content gives the same file
  const dosTime = 0, dosDate = ((2020 - 1980) << 9) | (1 << 5) | 1;
  for (const f of files) {
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    const body = zlib.deflateRawSync(raw);
    const name = Buffer.from(f.name, "utf8");
    const crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(cen, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/* ---------------- formats ---------------- */

export function toCsvText(rows: any[], columns: string[]): string {
  const cell = (v: any) => {
    const s = cellText(v);
    const safe = /^[=+\-@]/.test(s) && isNaN(Number(s)) ? "'" + s : s; // no formula injection in spreadsheets
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return "\ufeff" + [columns.join(","), ...rows.map(r => columns.map(c => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}

function colName(i: number) { let s = ""; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; }

export function toXlsx(rows: any[], columns: string[], meta: ExportMeta): Buffer {
  const cell = (v: any, ref: string, style = 0) => isNum(v)
    ? `<c r="${ref}"${style ? ` s="${style}"` : ""}><v>${v}</v></c>`
    : `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${esc(clean(cellText(v)))}</t></is></c>`;
  const head = `<row r="1">${columns.map((c, i) => cell(c, `${colName(i)}1`, 1)).join("")}</row>`;
  const body = rows.map((r, n) => `<row r="${n + 2}">${columns.map((c, i) => cell(r[c], `${colName(i)}${n + 2}`)).join("")}</row>`).join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"${rtl(meta.lang) ? ' rightToLeft="1"' : ""}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${columns.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="18" customWidth="1"/>`).join("")}</cols><sheetData>${head}${body}</sheetData>${columns.length ? `<autoFilter ref="A1:${colName(columns.length - 1)}${rows.length + 1}"/>` : ""}</worksheet>`;
  const sheetName = esc(clean((meta.title ?? meta.name).slice(0, 31).replace(/[\\/?*[\]:]/g, " ")));
  return zip([
    { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: "docProps/core.xml", data: core(meta) },
    { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName || "Export"}" sheetId="1" r:id="rId1"/></sheets>${columns.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetName.replace(/'/g, "''") || "Export"}'!$A$1:$${colName(columns.length - 1)}$${rows.length + 1}</definedName></definedNames>` : ""}</workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: "xl/styles.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    { name: "xl/worksheets/sheet1.xml", data: sheet },
  ]);
}

function core(meta: ExportMeta) {
  const at = (meta.generatedAt ?? new Date()).toISOString().slice(0, 19) + "Z";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(clean(meta.title ?? meta.name))}</dc:title><dc:creator>${esc(clean(meta.generatedBy ?? "ZenithCore FMIS"))}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${at}</dcterms:created></cp:coreProperties>`;
}

export function toDocx(rows: any[], columns: string[], meta: ExportMeta): Buffer {
  const bidi = rtl(meta.lang) ? "<w:bidi/>" : "";
  const landscape = columns.length > 6;
  const [pw, ph] = landscape ? [16838, 11906] : [11906, 16838];
  const usable = pw - 2 * 1000, cw = Math.floor(usable / Math.max(columns.length, 1));
  const run = (s: string, bold = false, size = 18) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${bold ? "<w:b/><w:bCs/>" : ""}${rtl(meta.lang) ? "<w:rtl/>" : ""}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${esc(clean(s))}</w:t></w:r>`;
  const para = (s: string, bold = false, size = 18) => `<w:p><w:pPr>${bidi}<w:spacing w:before="0" w:after="0"/></w:pPr>${run(s, bold, size)}</w:p>`;
  const tc = (s: string, head = false) => `<w:tc><w:tcPr><w:tcW w:w="${cw}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="E8EDF5"/>' : ""}</w:tcPr>${para(s, head, 16)}</w:tc>`;
  const border = `<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(b => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="C9D2E0"/>`).join("")}</w:tblBorders>`;
  const table = `<w:tbl><w:tblPr>${rtl(meta.lang) ? "<w:bidiVisual/>" : ""}<w:tblW w:w="${cw * columns.length}" w:type="dxa"/>${border}</w:tblPr><w:tblGrid>${columns.map(() => `<w:gridCol w:w="${cw}"/>`).join("")}</w:tblGrid>
<w:tr><w:trPr><w:tblHeader/></w:trPr>${columns.map(c => tc(c, true)).join("")}</w:tr>${rows.map(r => `<w:tr>${columns.map(c => tc(cellText(r[c]))).join("")}</w:tr>`).join("")}</w:tbl>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${para(meta.title ?? meta.name, true, 28)}${para(`${meta.generatedBy ? meta.generatedBy + " · " : ""}${(meta.generatedAt ?? new Date()).toISOString().slice(0, 16).replace("T", " ")} UTC · ${rows.length}`, false, 16)}${para("")}
${table}<w:sectPr><w:pgSz w:w="${pw}" w:h="${ph}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zip([
    { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: "docProps/core.xml", data: core(meta) },
    { name: "word/document.xml", data: doc },
  ]);
}

export function toHtml(rows: any[], columns: string[], meta: ExportMeta): string {
  const lang = meta.lang ?? "en", title = esc(clean(meta.title ?? meta.name));
  return `<!DOCTYPE html>
<html lang="${esc(lang)}" dir="${rtl(lang) ? "rtl" : "ltr"}"><head><meta charset="utf-8"><title>${title}</title>
<meta name="generator" content="ZenithCore FMIS">
<style>body{font:13px/1.4 Arial,sans-serif;margin:24px;color:#1a2233}h1{font-size:18px}table{border-collapse:collapse}th,td{border:1px solid #c9d2e0;padding:4px 8px;text-align:start;vertical-align:top}th{background:#e8edf5}td.n{text-align:end;font-variant-numeric:tabular-nums}p{color:#5a6478}</style></head>
<body><h1>${title}</h1><p>${esc(clean(meta.generatedBy ?? ""))} · ${(meta.generatedAt ?? new Date()).toISOString()} · ${rows.length}</p>
<table><thead><tr>${columns.map(c => `<th scope="col">${esc(clean(c))}</th>`).join("")}</tr></thead>
<tbody>${rows.map(r => `<tr>${columns.map(c => `<td${isNum(r[c]) ? ' class="n"' : ""}>${esc(clean(cellText(r[c])))}</td>`).join("")}</tr>`).join("\n")}</tbody></table></body></html>
`;
}

export function toXml(rows: any[], columns: string[], meta: ExportMeta): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<export name="${esc(clean(meta.name))}" title="${esc(clean(meta.title ?? meta.name))}" generated="${(meta.generatedAt ?? new Date()).toISOString()}"${meta.generatedBy ? ` generatedBy="${esc(clean(meta.generatedBy))}"` : ""} rows="${rows.length}">
<columns>${columns.map(c => `<column name="${esc(clean(c))}"/>`).join("")}</columns>
${rows.map(r => `<row>${columns.map(c => r[c] === null || r[c] === undefined ? `<field name="${esc(clean(c))}" null="true"/>` : `<field name="${esc(clean(c))}"${isNum(r[c]) ? ' type="number"' : ""}>${esc(clean(cellText(r[c])))}</field>`).join("")}</row>`).join("\n")}
</export>
`;
}

export function toJson(rows: any[], columns: string[], meta: ExportMeta): string {
  return JSON.stringify({ name: meta.name, title: meta.title ?? meta.name, generated: (meta.generatedAt ?? new Date()).toISOString(), generatedBy: meta.generatedBy ?? null, columns,
    rows: rows.map(r => Object.fromEntries(columns.map(c => [c, r[c] === undefined ? null : r[c]]))) }, null, 2);
}
