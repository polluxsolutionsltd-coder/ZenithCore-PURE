/**
 * Font subsetting with HarfBuzz's subsetter (vendored WebAssembly): a printed form embeds
 * only the glyphs it draws, keeping their numbers (RETAIN_GIDS), so a one-page form is
 * tens of kilobytes instead of a quarter of a megabyte. Falls back to the whole font.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WASM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../vendor/harfbuzz/harfbuzz-subset.wasm");
let mod: { x: any; mem: () => Uint8Array } | null = null;

function instance() {
  if (!mod) {
    const inst = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(WASM)), {});
    const x = inst.exports as any;
    mod = { x, mem: () => new Uint8Array(x.memory.buffer) };
  }
  return mod;
}

const NO_HINTING = 0x1, RETAIN_GIDS = 0x2, NO_LAYOUT_CLOSURE = 0x200;

export function subsetFont(font: Buffer, glyphs: Iterable<number>): Buffer {
  try {
    const { x, mem } = instance();
    const ptr = x.malloc(font.length);
    mem().set(font, ptr);
    const blob = x.hb_blob_create(ptr, font.length, 2 /* writable */, 0, 0);
    const face = x.hb_face_create(blob, 0);
    x.hb_blob_destroy(blob);
    const input = x.hb_subset_input_create_or_fail();
    const set = x.hb_subset_input_glyph_set(input);
    x.hb_set_add(set, 0);
    for (const g of glyphs) x.hb_set_add(set, g);
    x.hb_subset_input_set_flags(input, NO_HINTING | RETAIN_GIDS | NO_LAYOUT_CLOSURE);
    const sub = x.hb_subset_or_fail(face, input);
    x.hb_subset_input_destroy(input);
    if (!sub) { x.hb_face_destroy(face); x.free(ptr); return font; }
    const out = x.hb_face_reference_blob(sub);
    const len = x.hb_blob_get_length(out);
    const data = x.hb_blob_get_data(out, 0);
    const result = Buffer.from(mem().slice(data, data + len));
    x.hb_blob_destroy(out);
    x.hb_face_destroy(sub);
    x.hb_face_destroy(face);
    x.free(ptr);
    return result.length > 0 && result.length < font.length ? result : font;
  } catch {
    return font;
  }
}
