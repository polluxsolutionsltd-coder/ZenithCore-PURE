/**
 * A small X.509 v3 certificate and CRL writer (RFC 5280), DER-encoded with node:crypto only – no third-party
 * code in the signing path. Certificates are signed sha256WithRSAEncryption by the issuing CA key. Node's own
 * X509Certificate parses and verifies what is written here (see the stage 9 tests).
 */
import crypto from "node:crypto";

/* ---------------- DER ---------------- */

function len(n: number) {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = [];
  while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
export const seq = (...parts: Buffer[]) => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]) => tlv(0x31, Buffer.concat(parts));
const explicit = (n: number, body: Buffer) => tlv(0xa0 + n, body);
const nul = () => Buffer.from([0x05, 0x00]);
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const octets = (b: Buffer) => tlv(0x04, b);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
const printable = (s: string) => tlv(0x13, Buffer.from(s, "ascii"));
const bits = (b: Buffer, unused = 0) => tlv(0x03, Buffer.concat([Buffer.from([unused]), b]));
export function integer(v: bigint | number | Buffer) {
  let b: Buffer;
  if (Buffer.isBuffer(v)) b = v;
  else { let h = BigInt(v).toString(16); if (h.length % 2) h = "0" + h; b = Buffer.from(h, "hex"); }
  let i = 0;
  while (i < b.length - 1 && b[i] === 0 && !(b[i + 1] & 0x80)) i++;
  b = b.subarray(i);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}
export function oid(s: string) {
  const a = s.split(".").map(Number);
  const out = [40 * a[0] + a[1]];
  for (const n of a.slice(2)) {
    const st: number[] = [n & 0x7f];
    let x = n >>> 7;
    while (x > 0) { st.unshift((x & 0x7f) | 0x80); x >>>= 7; }
    out.push(...st);
  }
  return tlv(0x06, Buffer.from(out));
}
function time(d: Date) {
  const iso = d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z"; // YYYYMMDDHHMMSSZ
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2), "ascii")) : tlv(0x18, Buffer.from(iso, "ascii"));
}

/* ---------------- names and extensions ---------------- */

export type Name = { CN: string; O?: string; OU?: string; C?: string };
function name(n: Name) {
  const rdn = (o: string, v: Buffer) => set(seq(oid(o), v));
  return seq(...[
    n.C ? rdn("2.5.4.6", printable(n.C)) : null,
    n.O ? rdn("2.5.4.10", utf8(n.O)) : null,
    n.OU ? rdn("2.5.4.11", utf8(n.OU)) : null,
    rdn("2.5.4.3", utf8(n.CN)),
  ].filter(Boolean) as Buffer[]);
}
const SHA256_RSA = () => seq(oid("1.2.840.113549.1.1.11"), nul());
const ext = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));
const KU = { digitalSignature: 0, nonRepudiation: 1, keyEncipherment: 2, dataEncipherment: 3, keyAgreement: 4, keyCertSign: 5, cRLSign: 6 } as const;
function keyUsage(list: (keyof typeof KU)[]) {
  let v = 0;
  for (const k of list) v |= 0x80 >> KU[k];
  let last = 7; while (last > 0 && !(v & (1 << (7 - last)))) last--;
  return bits(Buffer.from([v]), 7 - last);
}
export const EKU = { serverAuth: "1.3.6.1.5.5.7.3.1", clientAuth: "1.3.6.1.5.5.7.3.2", emailProtection: "1.3.6.1.5.5.7.3.4", ipsecUser: "1.3.6.1.5.5.7.3.7", documentSigning: "1.3.6.1.4.1.311.10.3.12" } as const;
const keyId = (spkiDer: Buffer) => crypto.createHash("sha1").update(spkiDer).digest();

export type CertSpec = {
  serial: bigint; subject: Name; issuer: Name; notBefore: Date; notAfter: Date;
  publicKey: crypto.KeyObject; issuerKey: crypto.KeyObject; issuerPublicKey: crypto.KeyObject;
  ca?: boolean; keyUsage: (keyof typeof KU)[]; extKeyUsage?: (keyof typeof EKU)[]; dnsNames?: string[]; crlUrl?: string;
};

/** Writes and signs one certificate; returns PEM. */
export function issueCertificate(s: CertSpec) {
  const spki = s.publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const ispki = s.issuerPublicKey.export({ type: "spki", format: "der" }) as Buffer;
  const exts: Buffer[] = [
    ext("2.5.29.19", true, seq(...(s.ca ? [bool(true)] : []))),
    ext("2.5.29.15", true, keyUsage(s.keyUsage)),
    ext("2.5.29.14", false, octets(keyId(spki))),
    ext("2.5.29.35", false, seq(tlv(0x80, keyId(ispki)))),
  ];
  if (s.extKeyUsage?.length) exts.push(ext("2.5.29.37", false, seq(...s.extKeyUsage.map(k => oid(EKU[k])))));
  if (s.dnsNames?.length) exts.push(ext("2.5.29.17", false, seq(...s.dnsNames.map(d => tlv(0x82, Buffer.from(d, "ascii"))))));
  if (s.crlUrl) exts.push(ext("2.5.29.31", false, seq(seq(explicit(0, explicit(0, tlv(0x86, Buffer.from(s.crlUrl, "ascii"))))))));
  const tbs = seq(explicit(0, integer(2)), integer(s.serial), SHA256_RSA(), name(s.issuer), seq(time(s.notBefore), time(s.notAfter)), name(s.subject), spki, explicit(3, seq(...exts)));
  const sig = crypto.sign("sha256", tbs, s.issuerKey);
  return toPem(seq(tbs, SHA256_RSA(), bits(sig)), "CERTIFICATE");
}

/** Writes and signs a certificate revocation list; returns PEM. */
export function issueCrl(o: { issuer: Name; issuerKey: crypto.KeyObject; issuerPublicKey: crypto.KeyObject; number: number; thisUpdate: Date; nextUpdate: Date; revoked: { serial: bigint; at: Date; reason?: number }[] }) {
  const ispki = o.issuerPublicKey.export({ type: "spki", format: "der" }) as Buffer;
  const revoked = o.revoked.map(r => seq(integer(r.serial), time(r.at), ...(r.reason !== undefined ? [seq(ext("2.5.29.21", false, tlv(0x0a, Buffer.from([r.reason]))))] : [])));
  const tbs = seq(integer(1), SHA256_RSA(), name(o.issuer), time(o.thisUpdate), time(o.nextUpdate), ...(revoked.length ? [seq(...revoked)] : []),
    explicit(0, seq(ext("2.5.29.20", false, integer(o.number)), ext("2.5.29.35", false, seq(tlv(0x80, keyId(ispki)))))));
  return toPem(seq(tbs, SHA256_RSA(), bits(crypto.sign("sha256", tbs, o.issuerKey))), "X509 CRL");
}

export function toPem(der: Buffer, label: string) {
  return `-----BEGIN ${label}-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;
}
export const newSerial = () => BigInt("0x" + crypto.randomBytes(15).toString("hex")) | (1n << 112n);
