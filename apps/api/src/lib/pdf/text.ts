/**
 * Text for printed forms: HarfBuzz (vendored WebAssembly) shapes each run with the
 * embedded IBM Plex Sans Arabic, so Arabic letters join, lam-alef becomes one glyph and
 * marks sit where the font puts them. A small bidirectional pass splits a line into
 * runs (Arabic, Latin, numbers) and orders them for display (Unicode rules L1–L2 for the
 * cases forms need: an Arabic or Latin paragraph with numbers, codes and IBANs inside).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as hb from "../../vendor/harfbuzz/index.mjs";

const FONT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../assets/fonts");

export type Weight = "regular" | "bold";
export interface LoadedFont {
  key: Weight;
  data: Buffer;
  font: hb.Font;
  upem: number;
  ascender: number;
  descender: number;
  capHeight: number;
  /** advance width of every glyph in font units (from hmtx) */
  advances: Map<number, number>;
}

const fonts = new Map<Weight, LoadedFont>();

/** Advance widths from the hmtx table (glyph id -> font units). */
function readAdvances(data: Buffer): Map<number, number> {
  const numTables = data.readUInt16BE(4);
  const tables: Record<string, number> = {};
  for (let i = 0; i < numTables; i++) {
    const o = 12 + i * 16;
    tables[data.toString("latin1", o, o + 4)] = data.readUInt32BE(o + 8);
  }
  const numH = data.readUInt16BE(tables.hhea + 34);
  const numGlyphs = data.readUInt16BE(tables.maxp + 4);
  const out = new Map<number, number>();
  let last = 0;
  for (let g = 0; g < numGlyphs; g++) {
    if (g < numH) last = data.readUInt16BE(tables.hmtx + g * 4);
    out.set(g, last);
  }
  return out;
}

export function fontTable(data: Buffer, tag: string): number {
  const n = data.readUInt16BE(4);
  for (let i = 0; i < n; i++) if (data.toString("latin1", 12 + i * 16, 16 + i * 16) === tag) return data.readUInt32BE(12 + i * 16 + 8);
  throw new Error(`font table ${tag} missing`);
}

export function loadFont(key: Weight): LoadedFont {
  const hit = fonts.get(key);
  if (hit) return hit;
  const data = fs.readFileSync(path.join(FONT_DIR, key === "bold" ? "IBMPlexSansArabic-Bold.ttf" : "IBMPlexSansArabic-Regular.ttf"));
  const face = new hb.Face(new hb.Blob(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer));
  const font = new hb.Font(face);
  const os2 = fontTable(data, "OS/2"), hhea = fontTable(data, "hhea");
  const f: LoadedFont = {
    key, data, font, upem: face.upem,
    ascender: data.readInt16BE(hhea + 4), descender: data.readInt16BE(hhea + 6),
    capHeight: data.readUInt16BE(os2) >= 2 ? data.readInt16BE(os2 + 88) : 700,
    advances: readAdvances(data),
  };
  fonts.set(key, f);
  return f;
}

/** One shaped glyph, positioned in font units from the start (left) of its run. */
export interface Glyph { gid: number; x: number; y: number; adv: number; text: string; /** position in the logical (reading) order */ li: number }
/** A line ready to draw: glyphs in visual order, left to right, width in font units. */
export interface ShapedLine { glyphs: Glyph[]; width: number; weight: Weight }

type Cls = "R" | "L" | "EN" | "N";
function cls(cp: number): Cls {
  if (cp >= 0x30 && cp <= 0x39) return "EN";
  if ((cp >= 0x660 && cp <= 0x669) || (cp >= 0x6f0 && cp <= 0x6f9)) return "EN";
  if ((cp >= 0x590 && cp <= 0x8ff) || (cp >= 0xfb1d && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) return "R";
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xc0 && cp <= 0x24f) || cp === 0xaa || cp === 0xba) return "L";
  return "N";
}
const NUM_SEP = new Set([".", ",", ":", "/", "-", "٫", "٬", "%"]);

/**
 * Splits a line into directional runs in logical order with their embedding level, by
 * the Unicode bidirectional rules that matter for forms (W7, N1–N2, I1–I2): Arabic,
 * Latin, European and Arabic-Indic numbers, and neutrals (spaces, punctuation) between them.
 */
export function bidiRuns(text: string, rtl: boolean): { text: string; level: number }[] {
  const chars = [...text];
  const base = rtl ? 1 : 0;
  const c: Cls[] = chars.map(ch => cls(ch.codePointAt(0)!));
  // separators between digits (1,000.50  12/2026  10:30) and a sign before a number belong to it
  for (let i = 1; i < chars.length - 1; i++) if (c[i] === "N" && NUM_SEP.has(chars[i]) && c[i - 1] === "EN" && c[i + 1] === "EN") c[i] = "EN";
  for (let i = 0; i < chars.length - 1; i++) if (c[i] === "N" && (chars[i] === "-" || chars[i] === "+") && c[i + 1] === "EN" && (i === 0 || c[i - 1] === "N")) c[i] = "EN";
  // W7: a number after Latin (or at the start of a left-to-right line) is Latin
  let strong: Cls = rtl ? "R" : "L";
  for (let i = 0; i < c.length; i++) {
    if (c[i] === "L" || c[i] === "R") strong = c[i];
    else if (c[i] === "EN" && strong === "L") c[i] = "L";
  }
  // N1–N2: neutrals between two of the same direction take it (numbers count as right-to-left), else the paragraph's
  const asDir = (k: Cls) => k === "EN" ? "R" : k;
  for (let i = 0; i < c.length; i++) {
    if (c[i] !== "N") continue;
    let j = i;
    while (j < c.length && c[j] === "N") j++;
    const before = i > 0 ? asDir(c[i - 1]) : (rtl ? "R" : "L"), after = j < c.length ? asDir(c[j]) : (rtl ? "R" : "L");
    const d: Cls = before === after ? before : (rtl ? "R" : "L");
    for (let k = i; k < j; k++) c[k] = d === "R" ? "NR" as any : "NL" as any;
    i = j - 1;
  }
  // I1–I2: levels
  const level = (k: string) => {
    const t = k === "NR" ? "R" : k === "NL" ? "L" : k;
    if (base === 0) return t === "R" ? 1 : t === "EN" ? 2 : 0;
    return t === "R" ? 1 : 2;
  };
  const runs: { text: string; level: number }[] = [];
  chars.forEach((ch, i) => {
    const l = level(c[i]);
    if (runs.length && runs[runs.length - 1].level === l) runs[runs.length - 1].text += ch;
    else runs.push({ text: ch, level: l });
  });
  return runs;
}

/** Visual order of runs (rule L2): reverse every sequence at or above each level, highest first. */
export function visualOrder<T extends { level: number }>(runs: T[]): T[] {
  const out = [...runs];
  const max = Math.max(0, ...out.map(r => r.level));
  const minOdd = Math.min(...out.map(r => r.level).filter(l => l % 2 === 1), Infinity);
  for (let level = max; level >= Math.min(minOdd, max) && level >= 1; level--) {
    for (let i = 0; i < out.length; i++) {
      if (out[i].level < level) continue;
      let j = i;
      while (j < out.length && out[j].level >= level) j++;
      out.splice(i, j - i, ...out.slice(i, j).reverse());
      i = j;
    }
  }
  return out;
}

// One HarfBuzz buffer, reset for every run: buffers live in WebAssembly memory, which
// JavaScript's garbage collector does not see, so creating one per run would pile up.
let sharedBuffer: hb.Buffer | null = null;

function shapeRun(f: LoadedFont, text: string, rtl: boolean): Glyph[] {
  const b = sharedBuffer ??= new hb.Buffer();
  b.reset();
  b.addText(text);
  b.guessSegmentProperties();
  b.setDirection(rtl ? hb.Direction.RTL : hb.Direction.LTR);
  b.setClusterLevel(hb.ClusterLevel.MONOTONE_CHARACTERS); // one cluster per character where the font allows
  hb.shape(f.font, b);
  const gs = b.getGlyphInfosAndPositions();
  // text of each glyph = the characters of its cluster (first glyph of the cluster carries them)
  const starts = [...new Set(gs.map(g => g.cluster))].sort((p, q) => p - q);
  const clusterText = (start: number) => text.slice(start, starts.find(c => c > start) ?? text.length);
  const seen = new Set<number>();
  let x = 0;
  const out: Glyph[] = [];
  for (const g of gs) {
    const t = seen.has(g.cluster) ? "" : clusterText(g.cluster);
    seen.add(g.cluster);
    out.push({ gid: g.codepoint, x: x + (g.xOffset ?? 0), y: g.yOffset ?? 0, adv: g.xAdvance ?? 0, text: t, li: g.cluster });
    x += g.xAdvance ?? 0;
  }
  return out;
}

// shaped lines are reused (wrapping measures the same words many times); a small bounded cache
const cache = new Map<string, ShapedLine>();
const CACHE_MAX = 4000;

/** Shapes one line of text for display: bidi runs, each shaped, laid left to right. */
export function shapeLine(text: string, opts: { rtl: boolean; weight?: Weight }): ShapedLine {
  const key = `${opts.weight ?? "regular"}|${opts.rtl ? 1 : 0}|${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const line = shapeLineUncached(text, opts);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, line);
  return line;
}

function shapeLineUncached(text: string, opts: { rtl: boolean; weight?: Weight }): ShapedLine {
  const weight = opts.weight ?? "regular";
  const f = loadFont(weight);
  let start = 0;
  const logical = bidiRuns(text.replace(/[\t\r\n]+/g, " "), opts.rtl).map(r => { const o = { ...r, start }; start += r.text.length; return o; });
  const runs = visualOrder(logical);
  const glyphs: Glyph[] = [];
  let x = 0;
  for (const r of runs) {
    const g = shapeRun(f, r.text, r.level % 2 === 1);
    for (const gl of g) glyphs.push({ ...gl, x: gl.x + x, li: gl.li + r.start });
    x += g.reduce((s, gl) => s + gl.adv, 0);
  }
  return { glyphs, width: x, weight };
}

/** Width of text in points at a size. */
export function measure(text: string, size: number, opts: { rtl: boolean; weight?: Weight }): number {
  const f = loadFont(opts.weight ?? "regular");
  return shapeLine(text, opts).width * size / f.upem;
}

/** Breaks text into lines no wider than maxWidth points, at spaces (and at "/" or "-" inside very long words). */
export function wrap(text: string, size: number, maxWidth: number, opts: { rtl: boolean; weight?: Weight }): string[] {
  const out: string[] = [];
  for (const para of String(text ?? "").split(/\n/)) {
    const words = para.split(/ +/).filter(Boolean);
    let line = "";
    for (const w of words) {
      const cand = line ? line + " " + w : w;
      if (!line || measure(cand, size, opts) <= maxWidth) { line = cand; continue; }
      out.push(line);
      line = w;
    }
    // a single word wider than the box: cut it by characters
    while (line && measure(line, size, opts) > maxWidth) {
      let k = line.length - 1;
      while (k > 1 && measure(line.slice(0, k), size, opts) > maxWidth) k--;
      out.push(line.slice(0, k));
      line = line.slice(k);
    }
    out.push(line);
  }
  return out;
}
