/**
 * Electronic signature of approvals (Law 3/2014 on electronic transactions).
 *
 * Every approval decision is signed with the acting user's Ed25519 key over
 * a canonical description of what was decided (document, step, decision,
 * amount, currency, who, on whose behalf, when). Anyone with read access can
 * verify the signatures; changing a signed amount or decision afterwards
 * makes the signature fail.
 *
 * Keys (GS 1.5.14): RSA 3072 with RSA-PSS/SHA-256 signatures and an X.509 certificate for each signer,
 * issued by the certification authority (in the demonstration a SANDBOX CA – see pki.service.ts; in
 * production the national CA designated under Law 3/2014). Keys made before stage 9 are Ed25519 and stay
 * verifiable. A key that is rotated or revoked moves to the key history, so earlier signatures still
 * verify; signatures made with a revoked key after its revocation do not.
 *
 * DEMO NOTE: keys are generated and held by the server, encrypted with SIGNING_SECRET (AES-256-GCM).
 * In production the private key lives on a smart card or HSM (PKCS#11) and never leaves it.
 */
import crypto from "node:crypto";
import { Db, db } from "../../db/index.js";
import { canonical, sha256 } from "../../lib/security.js";

const secretKey = () => crypto.createHash("sha256").update(process.env.SIGNING_SECRET ?? process.env.JWT_SECRET ?? "dev-signing-secret").digest();

export function encrypt(pem: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const enc = Buffer.concat([c.update(pem, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map(b => b.toString("base64")).join(".");
}
export function decrypt(blob: string) {
  const [iv, tag, enc] = blob.split(".").map(x => Buffer.from(x, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", secretKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

export const RSA_ALG = "RSA-PSS-SHA256";
/** The user's signing key and certificate, created on first use. */
export async function keyFor(c: Db, userId: number) {
  const r = (await c.query("SELECT * FROM user_keys WHERE user_id = $1", [userId])).rows[0];
  if (r) return r;
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 3072 });
  const pub = publicKey.export({ type: "spki", format: "pem" }).toString();
  const priv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const fingerprint = sha256(pub).slice(0, 16).toUpperCase();
  const { certifyUserKey } = await import("../security/pki.service.js");
  const cert = await certifyUserKey(c, userId, publicKey);
  const ins = await c.query(
    `INSERT INTO user_keys (user_id, algorithm, public_key, private_key_enc, fingerprint, certificate, cert_serial, not_after) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (user_id) DO NOTHING`,
    [userId, RSA_ALG, pub, encrypt(priv), fingerprint, cert.pem, cert.serial, cert.notAfter]);
  if (!(ins as any).rowCount) await c.query("UPDATE certificates SET status = 'SUPERSEDED' WHERE serial = $1", [cert.serial]); // another request made the key first
  else await c.query("UPDATE certificates SET status = 'ACTIVE' WHERE serial = $1", [cert.serial]);
  return (await c.query("SELECT * FROM user_keys WHERE user_id = $1", [userId])).rows[0];
}

/** Signs bytes with a stored key, by its algorithm. */
export function signWith(key: { algorithm: string; private_key_enc: string }, data: Buffer) {
  const k = crypto.createPrivateKey(decrypt(key.private_key_enc));
  return (key.algorithm === RSA_ALG
    ? crypto.sign("sha256", data, { key: k, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 })
    : crypto.sign(null, data, k)).toString("base64");
}
export function verifyWith(key: { algorithm: string; public_key: string }, data: Buffer, signature: string) {
  const k = crypto.createPublicKey(key.public_key);
  try {
    return key.algorithm === RSA_ALG
      ? crypto.verify("sha256", data, { key: k, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(signature, "base64"))
      : crypto.verify(null, data, k, Buffer.from(signature, "base64"));
  } catch { return false; }
}

/** Every key a user has had (current first), for verifying signatures made before a rotation. */
async function keysOf(c: Db, userId: number) {
  return (await c.query(
    `SELECT fingerprint, algorithm, public_key, NULL::timestamptz AS retired_at, NULL AS reason FROM user_keys WHERE user_id = $1
     UNION ALL SELECT fingerprint, algorithm, public_key, retired_at, reason FROM user_key_history WHERE user_id = $1`, [userId])).rows;
}

/** What an approval signature covers. Amounts as fixed 2-decimal strings so the payload is exact. */
export function approvalPayload(a: { id: number; document_id: number; document_ref: string; step: string; decision: string; amount: any; currency: string; actor_id: number; on_behalf_of: number | null; reason: string | null; signed_at: string }) {
  return canonical({
    type: "approval", approvalId: a.id, documentId: a.document_id, documentRef: a.document_ref, step: a.step, decision: a.decision,
    amount: a.amount === null || a.amount === undefined ? null : Number(a.amount).toFixed(2), currency: a.currency,
    actorId: a.actor_id, onBehalfOf: a.on_behalf_of ?? null, reason: a.reason ?? null, signedAt: a.signed_at,
  });
}

const APPROVAL_ROW = `SELECT a.id, a.document_id, d.ref AS document_ref, a.step, a.decision, a.amount, d.currency, a.actor_id, a.on_behalf_of, a.reason,
       a.signature, a.signed_at, a.key_fingerprint, u.username
  FROM approvals a JOIN documents d ON d.id = a.document_id JOIN users u ON u.id = a.actor_id`;

const iso = (v: any) => (v instanceof Date ? v.toISOString() : v);

/** Signs an approval row just inserted in this transaction. */
export async function signApproval(c: Db, approvalId: number) {
  const row = (await c.query(`${APPROVAL_ROW} WHERE a.id = $1`, [approvalId])).rows[0];
  const key = await keyFor(c, row.actor_id);
  const signedAt = new Date().toISOString();
  const payload = approvalPayload({ ...row, signed_at: signedAt });
  const signature = signWith(key, Buffer.from(payload));
  await c.query("UPDATE approvals SET signature = $2, signed_at = $3, key_fingerprint = $4 WHERE id = $1", [approvalId, signature, signedAt, key.fingerprint]);
  return { signature, fingerprint: key.fingerprint };
}

/** Signs any other decision (e.g. a virement); returns the signature and the exact payload signed. */
export async function signDecision(c: Db, userId: number, content: Record<string, any>) {
  const key = await keyFor(c, userId);
  const payload = canonical({ ...content, signerId: userId, signedAt: new Date().toISOString() });
  const signature = signWith(key, Buffer.from(payload));
  return { signature, payload, fingerprint: key.fingerprint };
}

export async function verifyDecision(c: Db, userId: number, payload: string, signature: string) {
  let signedAt: number | null = null;
  try { const t = JSON.parse(payload)?.signedAt; signedAt = t ? new Date(t).getTime() : null; } catch { /* not JSON */ }
  for (const k of await keysOf(c, userId)) {
    if (!verifyWith(k, Buffer.from(payload), signature)) continue;
    // a key revoked before the signature was made does not count
    return !(k.reason === "REVOKED" && signedAt !== null && signedAt > new Date(k.retired_at).getTime());
  }
  return false;
}

async function verifyRows(rows: any[]) {
  // the key that made each signature, by its fingerprint: current keys and the key history
  const keys = new Map<string, any>();
  for (const k of (await db().query(
    `SELECT user_id, fingerprint, algorithm, public_key, NULL::timestamptz AS retired_at, NULL AS reason FROM user_keys
     UNION ALL SELECT user_id, fingerprint, algorithm, public_key, retired_at, reason FROM user_key_history`)).rows) keys.set(`${k.user_id}:${k.fingerprint}`, k);
  return rows.map(r => {
    if (!r.signature) return { id: r.id, step: r.step, decision: r.decision, user: r.username, signed: false, valid: null, fingerprint: null, signedAt: null };
    const k = keys.get(`${r.actor_id}:${r.key_fingerprint}`);
    const payload = approvalPayload({ ...r, signed_at: iso(r.signed_at) });
    const revokedBefore = !!k && k.reason === "REVOKED" && new Date(r.signed_at).getTime() > new Date(k.retired_at).getTime();
    const valid = !!k && !revokedBefore && verifyWith(k, Buffer.from(payload), r.signature);
    return { id: r.id, step: r.step, decision: r.decision, user: r.username, signed: true, valid, fingerprint: r.key_fingerprint, signedAt: iso(r.signed_at),
      algorithm: k?.algorithm ?? null, keyStatus: !k ? "UNKNOWN" : k.reason ?? "CURRENT" };
  });
}

/** Verifies every signature on one document, from the data as it stands now. */
export async function verifyDocumentSignatures(documentId: number) {
  return verifyRows((await db().query(`${APPROVAL_ROW} WHERE a.document_id = $1 ORDER BY a.id`, [documentId])).rows);
}

/** Verifies all approval signatures (auditor's integrity check). */
export async function verifyAllSignatures() {
  const res = await verifyRows((await db().query(`${APPROVAL_ROW} ORDER BY a.id`)).rows);
  const invalid = res.filter(r => r.signed && !r.valid);
  return { total: res.length, signed: res.filter(r => r.signed).length, valid: res.filter(r => r.valid).length, unsigned: res.filter(r => !r.signed).length, invalid: invalid.length, invalidIds: invalid.map(r => r.id) };
}
