/**
 * GS 1.5.14: public key infrastructure.
 *
 *  - Signing certificates. Each approver's RSA 3072 signing key gets an X.509 v3 certificate (digital
 *    signature and non-repudiation). In the demonstration the issuer is a SANDBOX certification
 *    authority created by the system; in production the national certification authority under
 *    Law 3/2014 issues them, and the keys sit on smart cards or an HSM (see docs/pki-process.md).
 *  - Rotation and revocation. A security administrator rotates a user's key (new key and certificate;
 *    the old certificate is superseded) or revokes it (compromise, departure); the revocation list (CRL)
 *    is published without sign-in. Earlier signatures stay verifiable with the key history.
 *  - Certificate register. TLS, VPN, 802.1X and partner certificates are registered (their PEM is read
 *    for subject, issuer, serial and validity) so nothing expires unnoticed: administrators are notified
 *    30, 14 and 7 days before expiry.
 */
import crypto from "node:crypto";
import { db, Db, tx } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { issueCertificate, issueCrl, newSerial, Name } from "../../lib/x509.js";
import { audit } from "../audit/audit.service.js";
import { decrypt, encrypt, keyFor } from "../esign/esign.service.js";
import { notify } from "../notifications/notifications.service.js";

const ADMIN = ["ADMIN"];
const VIEW = ["ADMIN", "AUDITOR"];
const CA_NAME: Name = { CN: "SIFMIS Sandbox Certification Authority (SANDBOX)", O: "Ministry of Finance – demonstration", C: "SY" };
const publicUrl = () => (process.env.PUBLIC_URL ?? "http://localhost:8080").replace(/\/$/, "");

async function ca(c: Db) {
  let r = (await c.query("SELECT * FROM pki_ca ORDER BY id DESC LIMIT 1")).rows[0];
  if (r) return r;
  await c.query("SELECT pg_advisory_xact_lock(hashtext('pki:ca'))");
  r = (await c.query("SELECT * FROM pki_ca ORDER BY id DESC LIMIT 1")).rows[0];
  if (r) return r;
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 3072 });
  const now = new Date();
  const pem = issueCertificate({ serial: newSerial(), subject: CA_NAME, issuer: CA_NAME, notBefore: now, notAfter: new Date(now.getTime() + 10 * 365 * 86400e3),
    publicKey, issuerKey: privateKey, issuerPublicKey: publicKey, ca: true, keyUsage: ["keyCertSign", "cRLSign"] });
  return (await c.query("INSERT INTO pki_ca (name, cert_pem, key_enc) VALUES ($1,$2,$3) RETURNING *",
    [CA_NAME.CN, pem, encrypt(privateKey.export({ type: "pkcs8", format: "pem" }).toString())])).rows[0];
}
const caKeys = (r: any) => ({ key: crypto.createPrivateKey(decrypt(r.key_enc)), pub: new crypto.X509Certificate(r.cert_pem).publicKey });

/** Issues the signing certificate for a new user key (called when the key is made). */
export async function certifyUserKey(c: Db, userId: number, publicKey: crypto.KeyObject) {
  const authority = await ca(c);
  const u = (await c.query("SELECT username, full_name_en, org_id FROM users WHERE id = $1", [userId])).rows[0];
  const { key, pub } = caKeys(authority);
  const serial = newSerial(), now = new Date(), notAfter = new Date(now.getTime() + 2 * 365 * 86400e3);
  const pem = issueCertificate({ serial, subject: { CN: `${u.full_name_en || u.username} (${u.username})`, OU: u.org_id ?? undefined, O: "Government of the Syrian Arab Republic", C: "SY" },
    issuer: CA_NAME, notBefore: now, notAfter, publicKey, issuerKey: key, issuerPublicKey: pub,
    keyUsage: ["digitalSignature", "nonRepudiation"], extKeyUsage: ["documentSigning", "emailProtection"], crlUrl: `${publicUrl()}/api/public/pki/crl.pem` });
  const hex = serial.toString(16).toUpperCase();
  await c.query(
    `INSERT INTO certificates (kind, subject, owner, serial, issuer, not_before, not_after, status, cert_pem, sha256, user_id, created_by)
     VALUES ('USER_SIGNING',$1,$2,$3,$4,$5,$6,'SUPERSEDED',$7,$8,$9,'system')`,
    [`${u.username}`, u.org_id ?? "MOF", hex, CA_NAME.CN, now, notAfter, pem, crypto.createHash("sha256").update(pem).digest("hex"), userId]);
  return { pem, serial: hex, notAfter };
}

export async function caCertificate() { return (await ca(db())).cert_pem as string; }

/** The revocation list, signed by the CA; a new number each time a certificate is revoked. */
export async function crl() {
  const authority = await ca(db());
  const { key, pub } = caKeys(authority);
  const revoked = (await db().query("SELECT serial, revoked_at, revoked_reason FROM certificates WHERE status = 'REVOKED' AND issuer = $1 ORDER BY revoked_at", [CA_NAME.CN])).rows;
  const reasonCode: Record<string, number> = { KEY_COMPROMISE: 1, AFFILIATION_CHANGED: 3, SUPERSEDED: 4, CESSATION: 5 };
  const now = new Date();
  return issueCrl({ issuer: CA_NAME, issuerKey: key, issuerPublicKey: pub, number: authority.crl_number, thisUpdate: now, nextUpdate: new Date(now.getTime() + 7 * 86400e3),
    revoked: revoked.map((r: any) => ({ serial: BigInt("0x" + r.serial), at: new Date(r.revoked_at), reason: reasonCode[r.revoked_reason] })) });
}

/** The user's signing key and certificate (made now if the user has none). */
export async function mySigningKey(u: AuthUser) {
  const k = await tx(c => keyFor(c, u.id));
  return { fingerprint: k.fingerprint, algorithm: k.algorithm, certificate: k.certificate, serial: k.cert_serial, notAfter: k.not_after,
    history: (await db().query("SELECT fingerprint, algorithm, retired_at, reason FROM user_key_history WHERE user_id = $1 ORDER BY retired_at DESC", [u.id])).rows };
}

const REASONS = ["ROTATION", "KEY_COMPROMISE", "AFFILIATION_CHANGED", "CESSATION"];
/** Retires a user's key: rotation supersedes the certificate; anything else revokes it. A new key is made at the next signature. */
export async function retireKey(u: AuthUser, userId: number, b: { reason?: string; note?: string }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  const reason = String(b?.reason ?? "");
  if (!REASONS.includes(reason)) throw badRequest("pki.bad_reason");
  return tx(async c => {
    const k = (await c.query("SELECT * FROM user_keys WHERE user_id = $1 FOR UPDATE", [userId])).rows[0];
    if (!k) throw notFound();
    const revoke = reason !== "ROTATION";
    await c.query("INSERT INTO user_key_history (fingerprint, user_id, algorithm, public_key, certificate, reason) VALUES ($1,$2,$3,$4,$5,$6)",
      [k.fingerprint, userId, k.algorithm, k.public_key, k.certificate, revoke ? "REVOKED" : "ROTATED"]);
    await c.query("DELETE FROM user_keys WHERE user_id = $1", [userId]);
    if (k.cert_serial) await c.query(
      `UPDATE certificates SET status = $2, revoked_at = CASE WHEN $3 THEN now() END, revoked_reason = CASE WHEN $3 THEN $4 END WHERE serial = $1 AND kind = 'USER_SIGNING'`,
      [k.cert_serial, revoke ? "REVOKED" : "SUPERSEDED", revoke, reason]);
    if (revoke) await c.query("UPDATE pki_ca SET crl_number = crl_number + 1");
    await audit(c, { actor: u.username, action: revoke ? "pki.key_revoked" : "pki.key_rotated", entity: "user", entityId: userId, data: { fingerprint: k.fingerprint, serial: k.cert_serial, reason, note: b?.note } });
    const next = await keyFor(c, userId);
    return { retired: k.fingerprint, revoked: revoke, newFingerprint: next.fingerprint, newSerial: next.cert_serial };
  });
}

/* ---------------- the certificate register ---------------- */

export async function listCertificates(u: AuthUser, q: { kind?: string; expiring?: string }) {
  if (!VIEW.includes(u.role)) throw forbidden();
  const rows = (await db().query(
    `SELECT id, kind, subject, owner, serial, issuer, not_before, not_after, status, sha256, user_id, revoked_at, revoked_reason, created_by, created_at,
            (not_after::date - current_date) AS days_left
       FROM certificates WHERE ($1::text IS NULL OR kind = $1) AND ($2::boolean IS NOT TRUE OR (status = 'ACTIVE' AND not_after < now() + interval '30 days'))
      ORDER BY (status = 'ACTIVE') DESC, not_after LIMIT 500`, [q.kind || null, q.expiring === "1"])).rows;
  const ca1 = (await db().query("SELECT name, cert_pem, crl_number, created_at FROM pki_ca ORDER BY id DESC LIMIT 1")).rows[0];
  const x = ca1 ? new crypto.X509Certificate(ca1.cert_pem) : null;
  return { rows, ca: ca1 ? { name: ca1.name, sandbox: true, notAfter: x!.validTo, fingerprint: x!.fingerprint256, crlNumber: ca1.crl_number } : null };
}

/** Registers an infrastructure certificate (TLS, VPN, 802.1X, partner) from its PEM. */
export async function registerCertificate(u: AuthUser, b: { kind?: string; owner?: string; pem?: string }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  if (!["TLS", "VPN", "DOT1X", "PARTNER", "OTHER"].includes(b?.kind ?? "")) throw badRequest("pki.bad_kind");
  const owner = String(b?.owner ?? "").trim();
  if (owner.length < 2) throw badRequest("pki.owner_required");
  let x: crypto.X509Certificate;
  try { x = new crypto.X509Certificate(String(b?.pem ?? "")); } catch { throw badRequest("pki.bad_certificate"); }
  const pem = x.toString();
  const issuer = x.issuer.replace(/\n/g, ", ");
  return tx(async c => {
    const exists = (await c.query("SELECT id FROM certificates WHERE issuer = $1 AND serial = $2", [issuer, x.serialNumber])).rows[0];
    if (exists) throw conflict("pki.already_registered");
    const r = (await c.query(
      `INSERT INTO certificates (kind, subject, owner, serial, issuer, not_before, not_after, status, cert_pem, sha256, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,$10) RETURNING id, kind, subject, serial, not_after`,
      [b.kind, x.subject.replace(/\n/g, ", "), owner, x.serialNumber, issuer, new Date(x.validFrom), new Date(x.validTo), pem, crypto.createHash("sha256").update(pem).digest("hex"), u.username])).rows[0];
    await audit(c, { actor: u.username, action: "pki.certificate_registered", entity: "certificate", entityId: r.id, data: { kind: b.kind, subject: r.subject, notAfter: r.not_after } });
    return r;
  });
}

export async function retireCertificate(u: AuthUser, id: number, b: { replacedBy?: number; reason?: string }) {
  if (!ADMIN.includes(u.role)) throw forbidden();
  return tx(async c => {
    const r = (await c.query("SELECT kind, status FROM certificates WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound();
    if (r.kind === "USER_SIGNING") throw badRequest("pki.use_key_retirement");
    if (r.status !== "ACTIVE") throw conflict("pki.not_active");
    const revoke = b?.reason === "KEY_COMPROMISE";
    await c.query("UPDATE certificates SET status = $2, replaced_by = $3, revoked_at = CASE WHEN $4 THEN now() END, revoked_reason = CASE WHEN $4 THEN 'KEY_COMPROMISE' END WHERE id = $1",
      [id, revoke ? "REVOKED" : "SUPERSEDED", b?.replacedBy ?? null, revoke]);
    await audit(c, { actor: u.username, action: "pki.certificate_retired", entity: "certificate", entityId: id, data: { revoked: revoke, replacedBy: b?.replacedBy } });
    return { id, status: revoke ? "REVOKED" : "SUPERSEDED" };
  });
}

/** Daily: tells the administrators about certificates expiring in 30, 14 or 7 days (once each). */
export async function expiryReminders() {
  const rows = (await db().query(
    `SELECT id, kind, subject, not_after, (not_after::date - current_date) AS days FROM certificates
      WHERE status = 'ACTIVE' AND kind <> 'USER_SIGNING' AND (not_after::date - current_date) IN (30, 14, 7, 1)`)).rows;
  for (const r of rows) await tx(async c => {
    const key = `pki:${r.id}:${r.days}`;
    if ((await c.query("SELECT 1 FROM notifications WHERE key = 'pki.expiring' AND params->>'once' = $1", [key])).rows[0]) return;
    await notify(c, { role: "ADMIN", key: "pki.expiring", params: { subject: r.subject, kind: r.kind, days: r.days, once: key } });
  });
  return rows.length;
}
