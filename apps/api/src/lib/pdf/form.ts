/**
 * The layout every printed form shares (A4): a header with the issuing body, the form's
 * number, date and copy marking (original / copy n); titled sections of fields, tables,
 * an amount box with the amount in words; approvals; and on every page a footer with
 * who printed it and when, the page number, a verification code and its QR code. In the
 * demonstration a diagonal watermark says the data is not real.
 *
 * Positions are given from the start edge (the right in Arabic, the left in English and
 * French), so one layout serves both directions.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import qrcode from "../../vendor/qrcode-generator.js";
import { A4, PdfDoc, type Page, type RGB } from "./pdf.js";
import { loadFont, shapeLine, wrap, type Weight } from "./text.js";

const ASSETS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../assets");
export const C = {
  navy: [0.118, 0.18, 0.31] as RGB, teal: [0.071, 0.416, 0.459] as RGB, muted: [0.30, 0.365, 0.494] as RGB,
  line: [0.827, 0.863, 0.918] as RGB, tint: [0.949, 0.961, 0.98] as RGB, ink: [0.1, 0.12, 0.16] as RGB,
  amber: [0.541, 0.345, 0] as RGB, amberTint: [0.996, 0.957, 0.886] as RGB, tealTint: [0.906, 0.957, 0.957] as RGB,
  red: [0.62, 0.11, 0.11] as RGB, grey: [0.55, 0.55, 0.55] as RGB,
};
const M = 34, CW = A4.w - 2 * M, TOP = 30, FOOT = 78;

export type Align = "start" | "end" | "center";
export interface FormMeta {
  lang: "ar" | "en" | "fr";
  title: string;
  subtitle?: string;
  issuer: string[];            // issuing body, top first (ministry, directorate…)
  ref: string;
  date: string;                // formatted already
  copy: { no: number; label: string };
  footer: { printed: string; verifyLine: string; fingerprint: string; page: (n: number, of: number) => string };
  verifyUrl: string;
  watermark?: string;          // demonstration data
  stamp?: { text: string; color: RGB };  // e.g. CANCELLED
  labels: { no: string; date: string };
}

export class Form {
  readonly doc: PdfDoc;
  readonly rtl: boolean;
  private page!: Page;
  private y = 0;               // distance from the top of the page
  private pageNo = 0;
  constructor(readonly meta: FormMeta) {
    this.rtl = meta.lang === "ar";
    this.doc = new PdfDoc({ title: `${meta.title} ${meta.ref}`, author: meta.issuer.join(" – "), subject: meta.title, lang: meta.lang === "ar" ? "ar-SY" : meta.lang, rtl: this.rtl, keywords: meta.ref });
    this.newPage();
  }

  /* ---------- geometry ---------- */
  /** physical left edge of a box that starts x points from the start margin and is w wide */
  private px(x: number, w: number) { return this.rtl ? A4.w - M - x - w : M + x; }
  /** Text with no Arabic in it (codes, IBANs, Latin names) reads left to right even on an Arabic form. */
  private dir(s: string) { return this.rtl && /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/.test(s); }

  /** Draws one line in a box [x, x+w] (from the start edge) with its baseline at y (from the top). */
  draw(s: string, x: number, w: number, y: number, o: { size?: number; bold?: boolean; align?: Align; color?: RGB } = {}) {
    const size = o.size ?? 9, weight: Weight = o.bold ? "bold" : "regular";
    const str = String(s ?? "").replace(/[‎‏؜]/g, "");
    if (!str) return;
    const line = shapeLine(str, { rtl: this.dir(str), weight });
    const lw = line.width * size / loadFont(weight).upem;
    const L = this.px(x, w);
    const align = o.align ?? "start";
    const left = align === "center" ? L + (w - lw) / 2 : (align === "start") === this.rtl ? L + w - lw : L;
    this.page.text(line, left, A4.h - y, size, o.color ?? C.ink, str);
  }
  /** Wrapped text; returns the lines (for measuring) and draws them when y is given. */
  lines(s: string, w: number, size = 9, bold = false) { const t = String(s ?? "").replace(/[\u200e\u200f\u061c]/g, ""); return wrap(t, size, w, { rtl: this.dir(t), weight: bold ? "bold" : "regular" }); }
  private box(x: number, yTop: number, w: number, h: number, o: { fill?: RGB; stroke?: RGB; width?: number }) {
    this.page.rect(this.px(x, w), A4.h - yTop - h, w, h, o);
  }

  /* ---------- pages ---------- */
  private newPage() {
    this.page = this.doc.addPage();
    this.pageNo++;
    this.y = this.pageNo === 1 ? this.header() : this.contHeader();
  }
  /** Starts a new page if h more points would run into the footer. */
  ensure(h: number) { if (this.y + h > A4.h - FOOT) this.newPage(); }
  space(h: number) { this.y += h; }

  private header(): number {
    const m = this.meta;
    // issuing body, at the start
    let y = TOP + 12;
    m.issuer.forEach((s, i) => { this.draw(s, 0, CW * 0.48, y, { size: i === 0 ? 10 : 9, bold: i < 2, color: i < 2 ? C.navy : C.muted }); y += i === 0 ? 14 : 12.5; });
    // number, date and copy marking, at the end
    const bw = 172, bx = CW - bw;
    this.box(bx, TOP, bw, 62, { stroke: C.line, width: 0.8 });
    this.draw(m.labels.no, bx + 8, 60, TOP + 17, { size: 8, color: C.muted });
    this.draw(m.ref, bx + 8, bw - 16, TOP + 17, { size: 10, bold: true, align: "end", color: C.navy });
    this.draw(m.labels.date, bx + 8, 60, TOP + 33, { size: 8, color: C.muted });
    this.draw(m.date, bx + 8, bw - 16, TOP + 33, { size: 9, align: "end" });
    const original = m.copy.no === 1;
    this.box(bx + 8, TOP + 40, bw - 16, 16, { fill: original ? C.tealTint : C.amberTint });
    this.draw(m.copy.label, bx + 8, bw - 16, TOP + 51.5, { size: 8.5, bold: true, align: "center", color: original ? C.teal : C.amber });
    // logo between the two
    try {
      const img = this.doc.jpeg(fs.readFileSync(path.join(ASSETS, "logo-mark.jpg")));
      const s = 34;
      this.page.image(img.name, A4.w / 2 - s / 2, A4.h - TOP - 4 - s, s, s * img.h / img.w);
    } catch { /* no logo */ }
    // title
    let ty = Math.max(y, TOP + 62) + 18;
    this.draw(m.title, 0, CW, ty, { size: 16, bold: true, align: "center", color: C.navy });
    if (m.subtitle) { ty += 14; this.draw(m.subtitle, 0, CW, ty, { size: 8.5, align: "center", color: C.muted }); }
    ty += 8;
    this.page.line(M, A4.h - ty, A4.w - M, A4.h - ty, { color: C.navy, width: 1.2 });
    return ty + 11;
  }
  private contHeader(): number {
    const y = TOP + 12;
    this.draw(this.meta.title, 0, CW * 0.6, y, { size: 10, bold: true, color: C.navy });
    this.draw(this.meta.ref, CW * 0.6, CW * 0.4, y, { size: 10, bold: true, align: "end", color: C.navy });
    this.page.line(M, A4.h - y - 7, A4.w - M, A4.h - y - 7, { color: C.navy, width: 0.8 });
    return y + 22;
  }

  /* ---------- blocks ---------- */
  section(title: string) {
    this.ensure(48);
    this.box(0, this.y, CW, 17, { fill: C.tint });
    this.box(0, this.y, 3, 17, { fill: C.teal });
    this.draw(title, 9, CW - 18, this.y + 12, { size: 9.5, bold: true, color: C.navy });
    this.y += 21;
  }

  /** Rows of labelled cells; each cell's share of the width is w (fractions add to 1 in a row). */
  fields(rows: { label: string; value: string; w?: number; mono?: boolean; strong?: boolean }[][]) {
    for (const row of rows) {
      const n = row.length;
      const cells = row.map(c => ({ ...c, width: (c.w ?? 1 / n) * CW }));
      const heights = cells.map(c => 13 + this.lines(c.value || "—", c.width - 10, 9.5, !!c.strong).length * 12.5 + 3);
      const h = Math.max(...heights);
      this.ensure(h);
      let x = 0;
      for (const c of cells) {
        this.box(x, this.y, c.width, h, { stroke: C.line, width: 0.6 });
        this.draw(c.label, x + 5, c.width - 10, this.y + 10, { size: 7.5, color: C.muted });
        this.lines(c.value || "—", c.width - 10, 9.5, !!c.strong).forEach((l, i) => this.draw(l, x + 5, c.width - 10, this.y + 23 + i * 12.5, { size: 9.5, bold: !!c.strong }));
        x += c.width;
      }
      this.y += h;
    }
    this.y += 6;
  }

  /** A table with a shaded header row that repeats on every page. */
  table(cols: { title: string; w: number; align?: Align; bold?: boolean }[], rows: string[][], o: { total?: string[]; size?: number } = {}) {
    const size = o.size ?? 8.5;
    const ws = cols.map(c => c.w * CW);
    const xs = ws.map((_, i) => ws.slice(0, i).reduce((a, b) => a + b, 0));
    const head = () => {
      const hh = Math.max(...cols.map((c, i) => this.lines(c.title, ws[i] - 8, 7.5, true).length)) * 10 + 8;
      this.ensure(hh + 18);
      this.box(0, this.y, CW, hh, { fill: C.navy });
      cols.forEach((c, i) => this.lines(c.title, ws[i] - 8, 7.5, true).forEach((l, k) => this.draw(l, xs[i] + 4, ws[i] - 8, this.y + 11 + k * 10, { size: 7.5, bold: true, color: [1, 1, 1], align: c.align })));
      this.y += hh;
    };
    head();
    const all = o.total ? [...rows, o.total] : rows;
    all.forEach((r, ri) => {
      const isTotal = !!o.total && ri === all.length - 1;
      const wrapped = r.map((v, i) => this.lines(v ?? "", ws[i] - 8, size, isTotal || cols[i].bold));
      const h = Math.max(...wrapped.map(w => w.length)) * (size + 3.5) + 7;
      if (this.y + h > A4.h - FOOT) { this.newPage(); head(); }
      if (isTotal) this.box(0, this.y, CW, h, { fill: C.tint });
      else if (ri % 2 === 1) this.box(0, this.y, CW, h, { fill: [0.985, 0.988, 0.994] });
      wrapped.forEach((ls, i) => ls.forEach((l, k) => this.draw(l, xs[i] + 4, ws[i] - 8, this.y + size + 3 + k * (size + 3.5), { size, bold: isTotal || cols[i].bold, align: cols[i].align })));
      this.page.line(M, A4.h - this.y - h, A4.w - M, A4.h - this.y - h, { color: C.line, width: 0.5 });
      this.y += h;
    });
    this.y += 10;
  }

  /** The amount in figures and in words, framed. */
  amount(label: string, figures: string, words: string, wordsLabel: string) {
    const wl = this.lines(words, CW - 150, 10, true);
    const h = Math.max(40, 22 + wl.length * 13.5);
    this.ensure(h + 8);
    this.box(0, this.y, CW, h, { stroke: C.navy, width: 1 });
    this.box(0, this.y, 140, h, { fill: C.tint });
    this.draw(label, 8, 124, this.y + 15, { size: 8, color: C.muted });
    this.draw(figures, 8, 124, this.y + 31, { size: 12.5, bold: true, color: C.navy });
    this.draw(wordsLabel, 150, CW - 158, this.y + 15, { size: 8, color: C.muted });
    wl.forEach((l, i) => this.draw(l, 150, CW - 158, this.y + 30 + i * 13.5, { size: 10, bold: true }));
    this.y += h + 10;
  }

  note(s: string, o: { size?: number; color?: RGB } = {}) {
    const size = o.size ?? 8;
    const ls = this.lines(s, CW, size);
    this.ensure(ls.length * (size + 3.5) + 4);
    ls.forEach(l => { this.draw(l, 0, CW, this.y + size, { size, color: o.color ?? C.muted }); this.y += size + 3.5; });
    this.y += 6;
  }

  /** Boxes for handwritten signatures and stamps, three to a row. */
  signatures(items: { title: string; name?: string; detail?: string }[]) {
    const per = 3, gap = 10, w = (CW - gap * (per - 1)) / per, h = 58;
    for (let i = 0; i < items.length; i += per) {
      this.ensure(h + 6);
      items.slice(i, i + per).forEach((it, k) => {
        const x = k * (w + gap);
        this.box(x, this.y, w, h, { stroke: C.line, width: 0.7 });
        this.draw(it.title, x + 6, w - 12, this.y + 12, { size: 8, bold: true, color: C.navy });
        if (it.name) this.draw(it.name, x + 6, w - 12, this.y + 25, { size: 8.5 });
        if (it.detail) this.draw(it.detail, x + 6, w - 12, this.y + 37, { size: 7.5, color: C.muted });
        this.page.line(this.px(x + 6, w - 12), A4.h - this.y - h + 14, this.px(x + 6, w - 12) + w - 12, A4.h - this.y - h + 14, { color: C.grey, width: 0.5, dash: 1.5 });
      });
      this.y += h + 8;
    }
  }

  /* ---------- finishing ---------- */
  private qr(text: string, x: number, yTop: number, size: number) {
    const q = qrcode(0, "M"); q.addData(text); q.make();
    const n = q.getModuleCount(), cell = size / n;
    const cells: [number, number][] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) cells.push([c, r]);
    this.page.cells(cells, cell, x, A4.h - yTop);
  }

  save(): Buffer {
    const total = this.doc.pages.length, m = this.meta;
    this.doc.pages.forEach((p, i) => {
      this.page = p;
      // watermark and stamp under the footer
      if (m.watermark) {
        const wl = shapeLine(m.watermark, { rtl: this.dir(m.watermark), weight: "bold" });
        // as large as fits the page at this angle, at most 46 pt
        const ang = 34 * Math.PI / 180;
        const room = Math.min(0.82 * A4.w / Math.cos(ang), 0.82 * A4.h / Math.sin(ang));
        const size = Math.min(46, room * loadFont("bold").upem / wl.width), len = wl.width * size / loadFont("bold").upem;
        p.text(wl, A4.w / 2 - Math.cos(ang) * len / 2, A4.h / 2 - Math.sin(ang) * len / 2, size, C.grey, m.watermark, { rotate: 34, alpha: 0.13 });
      }
      if (m.stamp) {
        const sl = shapeLine(m.stamp.text, { rtl: this.dir(m.stamp.text), weight: "bold" });
        const size = 30, len = sl.width * size / loadFont("bold").upem;
        p.text(sl, A4.w / 2 - len / 2, A4.h * 0.62, size, m.stamp.color, m.stamp.text, { rotate: -12, alpha: 0.55 });
      }
      const fy = A4.h - FOOT + 10;
      p.line(M, A4.h - fy, A4.w - M, A4.h - fy, { color: C.line, width: 0.8 });
      const qs = 52;
      this.qr(m.verifyUrl, this.px(CW - qs, qs), fy + 6, qs);
      const tw = CW - qs - 14;
      this.draw(m.footer.printed, 0, tw, fy + 15, { size: 7.5, color: C.muted });
      this.draw(m.footer.verifyLine, 0, tw, fy + 27, { size: 7.5, bold: true, color: C.navy });
      this.draw(m.footer.fingerprint, 0, tw, fy + 39, { size: 6.5, color: C.muted });
      this.draw(m.footer.page(i + 1, total), 0, tw, fy + 55, { size: 7.5, color: C.muted, align: "center" });
    });
    return this.doc.save();
  }
}
