/**
 * A small PDF 1.7 writer for printed forms: pages, shaped text in embedded TrueType
 * fonts (Type 0 / CIDFontType2, Identity-H, so any glyph HarfBuzz picks can be drawn),
 * a ToUnicode map and ActualText on every line (so Arabic copies and searches as
 * written), rectangles and lines, JPEG images, transparency for the watermark, and
 * compressed streams. No dependencies beyond Node's zlib.
 */
import zlib from "node:zlib";
import crypto from "node:crypto";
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
    if (opts.alpha !== undefined) out.push("q", `/${this.doc.alpha(opts.alpha)} gs`);
    if (actual) out.push(`/Span <</ActualText ${pdfString(actual)}>> BDC`);
    out.push("BT", `/${f.name} ${num(size)} Tf`, this.color(color));
    // drawn left to right (visual order), as PDF viewers expect; ActualText carries the reading order
    for (const g of line.glyphs) {
      f.widths.set(g.gid, loadFont(line.weight).advances.get(g.gid) ?? 0);
      if (g.text && !f.text.has(g.gid)) f.text.set(g.gid, g.text);
      const gx = g.x * k, gy = g.y * k;
      out.push(`${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} ${num(x + gx * cos - gy * sin)} ${num(y + gx * sin + gy * cos)} Tm <${hex4(g.gid)}> Tj`);
    }
    out.push("ET");
    if (actual) out.push("EMC");
    if (opts.alpha !== undefined) out.push("Q");
    this.ops.push(out.join("\n"));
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
  private alphas = new Map<number, string>();
  constructor(readonly meta: { title: string; author?: string; subject?: string; lang: string; rtl: boolean; keywords?: string }) {}

  addPage() { const p = new Page(this); this.pages.push(p); return p; }
  font(w: Weight) {
    let f = this.fonts.get(w);
    if (!f) { f = new FontUse(w, this.fonts.size + 1); this.fonts.set(w, f); }
    return f;
  }
  alpha(a: number) {
    if (!this.alphas.has(a)) this.alphas.set(a, `GS${this.alphas.size + 1}`);
    return this.alphas.get(a)!;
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
      const desc = add(`<< /Type /FontDescriptor /FontName /${base} /Flags 32 /FontBBox [${bbox.join(" ")}] /ItalicAngle 0 /Ascent ${Math.round(lf.ascender * 1000 / lf.upem)} /Descent ${Math.round(lf.descender * 1000 / lf.upem)} /CapHeight ${Math.round(lf.capHeight * 1000 / lf.upem)} /StemV ${f.weight === "bold" ? 140 : 80} /FontFile2 ${file} 0 R >>`);
      const gids = [...f.widths.keys()].sort((a, b) => a - b);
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
    const gsRefs = [...this.alphas.entries()].map(([a, n]) => `/${n} ${add(`<< /Type /ExtGState /ca ${a} /CA ${a} >>`)} 0 R`);
    const resources = add(`<< /Font << ${fontRefs.join(" ")} >> /XObject << ${imgRefs.join(" ")} >> /ExtGState << ${gsRefs.join(" ")} >> /ProcSet [/PDF /Text /ImageB /ImageC] >>`);
    const pageIds = this.pages.map(p => {
      const content = add(stream("", Buffer.from(p.ops.join("\n"), "latin1")));
      return add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(A4.w)} ${num(A4.h)}] /Resources ${resources} 0 R /Contents ${content} 0 R >>`);
    });
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(i => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R /Lang ${pdfString(this.meta.lang)} /ViewerPreferences << /DisplayDocTitle true${this.meta.rtl ? " /Direction /R2L" : ""} >> >>`;
    const d = new Date();
    const pdfDate = `D:${d.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
    const info = add(`<< /Title ${pdfString(this.meta.title)} /Author ${pdfString(this.meta.author ?? "")} /Subject ${pdfString(this.meta.subject ?? "")} /Keywords ${pdfString(this.meta.keywords ?? "")} /Creator (ZenithCore FMIS) /Producer (ZenithCore FMIS printed forms) /CreationDate (${pdfDate}) >>`);

    // assemble
    const parts: Buffer[] = [Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1")];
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
