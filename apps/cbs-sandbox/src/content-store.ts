/**
 * Content server – SANDBOX (GS 1.5.13).
 *
 * Stores the bytes of scanned and uploaded documents apart from the SIFMIS database, addressed by their
 * SHA-256 (content addressing: the same file is kept once, and any change to the bytes changes the address,
 * so tampering is detectable). SIFMIS keeps the metadata (type, date, ministry, transaction, tags) and the
 * address; this server keeps only bytes. In production an enterprise content server or object store takes
 * its place behind the same three calls: put, get and head.
 *
 *   PUT  /store/objects            body = the file      → { objectId, size }
 *   GET  /store/objects/<sha256>                       → the file
 *   HEAD /store/objects/<sha256>                       → 200 or 404
 *
 * Every call needs the store key (x-store-key). Files are written to CONTENT_STORE_DIR.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const dir = () => process.env.CONTENT_STORE_DIR ?? path.join(os.tmpdir(), "zc-content-store");
const key = () => process.env.CONTENT_STORE_KEY ?? "sandbox-store-key";
const MAX = 25 * 1024 * 1024;
const fileOf = (id: string) => path.join(dir(), id.slice(0, 2), id);

export async function handleStore(req: http.IncomingMessage, res: http.ServerResponse, url: URL, raw: Buffer): Promise<boolean> {
  if (!url.pathname.startsWith("/store/")) return false;
  const json = (s: number, o: any) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  const given = Buffer.from(String(req.headers["x-store-key"] ?? "")), want = Buffer.from(key());
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return json(401, { error: "store_key" }), true;
  if (url.pathname === "/store/objects" && req.method === "PUT") {
    if (!raw.length) return json(400, { error: "empty" }), true;
    if (raw.length > MAX) return json(413, { error: "too_large" }), true;
    const id = crypto.createHash("sha256").update(raw).digest("hex");
    const f = fileOf(id);
    if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".part", raw); fs.renameSync(f + ".part", f); }
    return json(201, { objectId: id, size: raw.length }), true;
  }
  const m = /^\/store\/objects\/([0-9a-f]{64})$/.exec(url.pathname);
  if (m && (req.method === "GET" || req.method === "HEAD")) {
    const f = fileOf(m[1]);
    if (!fs.existsSync(f)) return json(404, { error: "not_found" }), true;
    const data = fs.readFileSync(f);
    // the bytes still match their address
    if (crypto.createHash("sha256").update(data).digest("hex") !== m[1]) return json(409, { error: "integrity" }), true;
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(data.length) });
    res.end(req.method === "HEAD" ? undefined : data);
    return true;
  }
  return json(404, { error: "not_found" }), true;
}
