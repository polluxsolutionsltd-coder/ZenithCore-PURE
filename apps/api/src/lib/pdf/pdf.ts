/**
 * A small PDF writer for printed forms: pages, shaped text in embedded TrueType
 * fonts (Type 0 / CIDFontType2, Identity-H, so any glyph HarfBuzz picks can be drawn),
 * a ToUnicode map and ActualText on every line (so Arabic copies and searches as
 * written), rectangles and lines, JPEG images and compressed streams.
 *
 * Every file is written as PDF/A-1b (ISO 19005-1, level B) for long-term archiving
 * (RFP 2.1.5): PDF 1.4, all fonts embedded with a CIDSet, an sRGB output intent,
 * XMP metadata matching the document information, a file identifier and no
 * transparency – the watermark and stamp are drawn beneath the content in a lighter
 * solid colour instead. No dependencies beyond Node's zlib.
 */
import zlib from "node:zlib";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ICC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../assets/icc/sRGB.icc");
let icc: Buffer | null = null;
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
import { loadFont, fontTable, type ShapedLine, type Weight } from "./text.js";
import { subsetFont } from "./subset.js";

export const A4 = { w: 595.28, h: 841.89 };
export type RGB = [number, number, number];

const num = (n: number) => (Math.round(n * 1000) / 1000).toString();
const hex4 = (n: number) => n.toString(16).padStart(4, "0");
const utf16hex = (s: string) => { const b = Buffer.from(s, "utf16le"); b.swap16(); return "FEFF" + b.toString("hex").toUpperCase(); };
const pdfString = (s: string) => `<${utf16hex(s)}>`;

class FontUse {
  readonly name: string;
  readonly widths = new Map<number, number>();
  readonly text = new Map<number, string>();
  constructor(readonly weight: Weight, index: number) { this.name = `F${index}`; }
}

interface Img { name: string; data: Buffer; w: number; h: number; gray: boolean }

export class Page {
  readonly ops: string[] = [];
  constructor(readonly doc: PdfDoc) {}
  private color(c: RGB, stroke = false) { return `${num(c[0])} ${num(c[1])} ${num(c[2])} ${stroke ? "RG" : "rg"}`; }

  /** Draws a shaped line with its left end at x and baseline at y (points, origin bottom-left). */
  text(line: ShapedLine, x: number, y: number, size: number, color: RGB = [0, 0, 0], actual?: string, opts: { rotate?: number; alpha?: number } = {}) {
    if (!line.glyphs.length) return;
    const f = this.doc.font(line.weight);
    const upem = loadFont(line.weight).upem;
    const k = size / upem;
    const rot = (opts.rotate ?? 0) * Math.PI / 180, cos = Math.cos(rot), sin = Math.sin(rot);
    const out: string[] = [];
    // PDF/A-1 forbids transparency: a translucent mark becomes the same colour mixed with white, drawn first (beneath)
    const a = opts.alpha;
    const ink: RGB = a === undefined ? color : [1 - a + color[0] * a, 1 - a + color[1] * a, 1 - a + color[2] * a];
    if (actual) out.push(`/Span <</ActualText ${pdfString(actual)}>> BDC`);
    out.push("BT", `/${f.name} ${num(size)} Tf`, this.color(ink));
    // drawn left to right (visual order), as PDF viewers expect; ActualText carries the reading order
    for (const g of line.glyphs) {
      f.widths.set(g.gid, loadFont(line.weight).advances.get(g.gid) ?? 0);
      if (g.text && !f.text.has(g.gid)) f.text.set(g.gid, g.text);
      const gx = g.x * k, gy = g.y * k;
      out.push(`${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} ${num(x + gx * cos - gy * sin)} ${num(y + gx * sin + gy * cos)} Tm <${hex4(g.gid)}> Tj`);
    }
    out.push("ET");
    if (actual) out.push("EMC");
    if (a !== undefined) this.ops.unshift(out.join("\n"));
    else this.ops.push(out.join("\n"));
  }

  rect(x: number, y: number, w: number, h: number, o: { fill?: RGB; stroke?: RGB; width?: number }) {
    const parts = ["q"];
    if (o.fill) parts.push(this.color(o.fill));
    if (o.stroke) parts.push(this.color(o.stroke, true), `${num(o.width ?? 0.6)} w`);
    parts.push(`${num(x)} ${num(y)} ${num(w)} ${num(h)} re`, o.fill && o.stroke ? "B" : o.fill ? "f" : "S", "Q");
    this.ops.push(parts.join(" "));
  }

  line(x1: number, y1: number, x2: number, y2: number, o: { color?: RGB; width?: number; dash?: number } = {}) {
    this.ops.push(`q ${this.color(o.color ?? [0, 0, 0], true)} ${num(o.width ?? 0.6)} w ${o.dash ? `[${o.dash} ${o.dash}] 0 d ` : ""}${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S Q`);
  }

  /** Many filled squares in one path (QR codes). */
  cells(cells: [number, number][], size: number, x: number, y: number, color: RGB = [0, 0, 0]) {
    this.ops.push(`q ${this.color(color)} ` + cells.map(([cx, cy]) => `${num(x + cx * size)} ${num(y - (cy + 1) * size)} ${num(size)} ${num(size)} re`).join(" ") + " f Q");
  }

  image(name: string, x: number, y: number, w: number, h: number) {
    this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /${name} Do Q`);
  }
}

export class PdfDoc {
  readonly pages: Page[] = [];
  private fonts = new Map<Weight, FontUse>();
  private images: Img[] = [];
  constructor(readonly meta: { title: string; author?: string; subject?: string; lang: string; rtl: boolean; keywords?: string }) {}

  addPage() { const p = new Page(this); this.pages.push(p); return p; }
  font(w: Weight) {
    let f = this.fonts.get(w);
    if (!f) { f = new FontUse(w, this.fonts.size + 1); this.fonts.set(w, f); }
    return f;
  }
  /** Registers a baseline JPEG; returns the name to draw it with and its pixel size. */
  jpeg(data: Buffer) {
    let i = 2;
    while (i < data.length) {
      const marker = data.readUInt16BE(i);
      const len = data.readUInt16BE(i + 2);
      if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
        const img: Img = { name: `Im${this.images.length + 1}`, data, h: data.readUInt16BE(i + 5), w: data.readUInt16BE(i + 7), gray: data[i + 9] === 1 };
        this.images.push(img);
        return img;
      }
      i += 2 + len;
    }
    throw new Error("not a JPEG");
  }

  save(): Buffer {
    const objs: (string | Buffer)[] = [];
    const add = (o: string | Buffer) => { objs.push(o); return objs.length; };
    const reserve = () => { objs.push(""); return objs.length; };
    const stream = (dict: string, data: Buffer, compress = true) => {
      const body = compress ? zlib.deflateSync(data) : data;
      return Buffer.concat([Buffer.from(`<< ${dict}${compress ? " /Filter /FlateDecode" : ""} /Length ${body.length} >>\nstream\n`, "latin1"), body, Buffer.from("\nendstream", "latin1")]);
    };

    const catalog = reserve(), pagesId = reserve();
    // fonts
    const fontRefs: string[] = [];
    for (const f of this.fonts.values()) {
      const lf = loadFont(f.weight);
      const base = `ZCPRNT+IBMPlexSansArabic-${f.weight === "bold" ? "Bold" : "Regular"}`;
      const fontData = subsetFont(lf.data, f.widths.keys()); // only the glyphs drawn
      const file = add(stream(`/Length1 ${fontData.length}`, fontData));
      const ho = fontTable(lf.data, "head");
      const bbox = [lf.data.readInt16BE(ho + 36), lf.data.readInt16BE(ho + 38), lf.data.readInt16BE(ho + 40), lf.data.readInt16BE(ho + 42)].map(v => Math.round(v * 1000 / lf.upem));
      const gids = [...f.widths.keys()].sort((a, b) => a - b);
      // CIDSet (PDF/A-1 for font subsets): one bit per CID present, CID 0 (.notdef) included
      const bits = Buffer.alloc(Math.floor((gids[gids.length - 1] ?? 0) / 8) + 1);
      for (const g of [0, ...gids]) bits[g >> 3] |= 0x80 >> (g & 7);
      const cidSet = add(stream("", bits));
      const desc = add(`<< /Type /FontDescriptor /FontName /${base} /Flags 32 /FontBBox [${bbox.join(" ")}] /ItalicAngle 0 /Ascent ${Math.round(lf.ascender * 1000 / lf.upem)} /Descent ${Math.round(lf.descender * 1000 / lf.upem)} /CapHeight ${Math.round(lf.capHeight * 1000 / lf.upem)} /StemV ${f.weight === "bold" ? 140 : 80} /FontFile2 ${file} 0 R /CIDSet ${cidSet} 0 R >>`);
      const W = gids.map(g => `${g} [${Math.round(f.widths.get(g)! * 1000 / lf.upem)}]`).join(" ");
      const cid = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /W [${W}] /CIDToGIDMap /Identity /DW 500 >>`);
      const entries = [...f.text.entries()].filter(([, t]) => t).sort((a, b) => a[0] - b[0]);
      const chunks: string[] = [];
      for (let i = 0; i < entries.length; i += 100) {
        const part = entries.slice(i, i + 100);
        chunks.push(`${part.length} beginbfchar\n${part.map(([g, t]) => `<${hex4(g)}> <${utf16hex(t).slice(4)}>`).join("\n")}\nendbfchar`);
      }
      const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${chunks.join("\n")}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
      const toUni = add(stream("", Buffer.from(cmap, "latin1")));
      const type0 = add(`<< /Type /Font /Subtype /Type0 /BaseFont /${base} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUni} 0 R >>`);
      fontRefs.push(`/${f.name} ${type0} 0 R`);
    }
    const imgRefs = this.images.map(im => `/${im.name} ${add(stream(`/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /${im.gray ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /DCTDecode`, im.data, false))} 0 R`);
    const resources = add(`<< /Font << ${fontRefs.join(" ")} >> /XObject << ${imgRefs.join(" ")} >> /ProcSet [/PDF /Text /ImageB /ImageC] >>`);
    const pageIds = this.pages.map(p => {
      const content = add(stream("", Buffer.from(p.ops.join("\n"), "latin1")));
      return add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(A4.w)} ${num(A4.h)}] /Resources ${resources} 0 R /Contents ${content} 0 R >>`);
    });
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(i => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
    // PDF/A-1b: an sRGB output intent and XMP metadata that say the same as the document information
    icc ??= fs.readFileSync(ICC);
    const profile = add(stream("/N 3", icc));
    const intent = add(`<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) /Info (sRGB IEC61966-2.1) /DestOutputProfile ${profile} 0 R >>`);
    const iso = new Date().toISOString().slice(0, 19);
    const pdfDate = `D:${iso.replace(/[-:T]/g, "")}+00'00'`, xmpDate = `${iso}+00:00`;
    const m = this.meta, creator = "ZenithCore FMIS", producer = "ZenithCore FMIS printed forms";
    const packet = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>1</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xml(m.title)}</rdf:li></rdf:Alt></dc:title>${m.author ? `<dc:creator><rdf:Seq><rdf:li>${xml(m.author)}</rdf:li></rdf:Seq></dc:creator>` : ""}${m.subject ? `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xml(m.subject)}</rdf:li></rdf:Alt></dc:description>` : ""}</rdf:Description>
<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Producer>${producer}</pdf:Producer>${m.keywords ? `<pdf:Keywords>${xml(m.keywords)}</pdf:Keywords>` : ""}</rdf:Description>
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>${creator}</xmp:CreatorTool><xmp:CreateDate>${xmpDate}</xmp:CreateDate><xmp:ModifyDate>${xmpDate}</xmp:ModifyDate><xmp:MetadataDate>${xmpDate}</xmp:MetadataDate></rdf:Description>
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
    const metadata = add(stream("/Type /Metadata /Subtype /XML", Buffer.from(packet, "utf8"), false));
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R /Metadata ${metadata} 0 R /OutputIntents [${intent} 0 R] /Lang ${pdfString(m.lang)} /ViewerPreferences << /DisplayDocTitle true${m.rtl ? " /Direction /R2L" : ""} >> >>`;
    const info = add(`<< /Title ${pdfString(m.title)}${m.author ? ` /Author ${pdfString(m.author)}` : ""}${m.subject ? ` /Subject ${pdfString(m.subject)}` : ""}${m.keywords ? ` /Keywords ${pdfString(m.keywords)}` : ""} /Creator (${creator}) /Producer (${producer}) /CreationDate (${pdfDate}) /ModDate (${pdfDate}) >>`);

    // assemble
    const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
    const offsets: number[] = [];
    let pos = parts[0].length;
    objs.forEach((o, i) => {
      const body = typeof o === "string" ? Buffer.from(o, "latin1") : o;
      const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
      offsets.push(pos);
      parts.push(chunk);
      pos += chunk.length;
    });
    const id = crypto.createHash("md5").update(Buffer.concat(parts)).digest("hex");
    const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${pos}\n%%EOF\n`, "latin1"));
    return Buffer.concat(parts);
  }
}
