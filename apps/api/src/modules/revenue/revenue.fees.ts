/**
 * Administrative fees and the certificates or licences issued for them (FP 3.2.2).
 *
 *  - Fee services are defined in the system: name, non-tax revenue code, fee, the kind of document
 *    and how long it is valid.
 *  - The fee is paid on an official receipt (cash, transfer or cheque) for that revenue code and
 *    at least that amount. The document is then issued once for that receipt, in the holder's
 *    name; it carries a verification code anyone can check on the public portal.
 *  - It is printed (PDF with copy numbers and the print log), emailed or sent by SMS (outbound
 *    queue, government gateways), and can be sent again; a document issued in error is revoked
 *    with a reason, never deleted.
 */
import crypto from "node:crypto";
import { db, tx } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { renderAndLog } from "../print/print.service.js";
import { isEmail, isPhone, queueMessage, sendDue } from "../messaging/outbox.service.js";
import { VIEWERS } from "./revenue.service.js";

const SETUP = ["ADMIN", "TREASURY_HQ"];
const ISSUERS = ["REVENUE_OFFICER"];
const names = (i: any) => [i.nameEn, i.nameAr, i.nameFr].every((s: any) => typeof s === "string" && s.trim().length >= 2);
const secret = () => process.env.RECEIPT_SECRET ?? process.env.JWT_SECRET ?? "dev-receipt-secret";
const code10 = (ref: string, holder: string, issuedOn: string) =>
  crypto.createHmac("sha256", secret()).update(`fee-doc|${ref}|${holder}|${issuedOn}`).digest("hex").slice(0, 10).toUpperCase();
const addMonths = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCMonth(x.getUTCMonth() + n); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

/* ---------------- fee services ---------------- */

export async function listServices(u: AuthUser) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  return (await db().query(
    `SELECT s.*, s.fee::float8 AS fee, c.name_en AS code_en, c.name_ar AS code_ar, c.name_fr AS code_fr,
            (SELECT COUNT(*)::int FROM fee_documents d WHERE d.service_code = s.code) AS issued
       FROM fee_services s JOIN revenue_codes c ON c.code = s.revenue_code ORDER BY s.code`)).rows;
}

export async function saveService(u: AuthUser, input: any) {
  if (!SETUP.includes(u.role)) throw forbidden();
  const i = input ?? {};
  const fee = Number(i.fee);
  if (!/^[A-Z0-9-]{3,20}$/.test(i.code ?? "") || !names(i) || !(fee > 0) || Math.round(fee * 100) !== fee * 100 || !["CERTIFICATE", "LICENCE"].includes(i.documentKind)
    || (i.validityMonths != null && !(Number.isInteger(i.validityMonths) && i.validityMonths >= 1 && i.validityMonths <= 120))) throw badRequest("revenue.invalid_fee_service");
  return tx(async c => {
    const rc = (await c.query("SELECT kind FROM revenue_codes WHERE code = $1 AND active AND NOT unclassified", [i.revenueCode])).rows[0];
    if (!rc) throw badRequest("revenue.unknown_code");
    if (rc.kind !== "NON_TAX") throw badRequest("revenue.fee_needs_non_tax");
    await c.query(`INSERT INTO fee_services (code, name_en, name_ar, name_fr, revenue_code, fee, document_kind, validity_months, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                   ON CONFLICT (code) DO UPDATE SET name_en = $2, name_ar = $3, name_fr = $4, revenue_code = $5, fee = $6, document_kind = $7, validity_months = $8, active = $9, updated_at = now()`,
      [i.code, i.nameEn.trim(), i.nameAr.trim(), i.nameFr.trim(), i.revenueCode, fee, i.documentKind, i.validityMonths ?? null, i.active !== false, u.username]);
    await audit(c, { actor: u.username, action: "revenue.fee_service_save", entity: "fee_service", entityId: i.code, data: { ...i, fee } });
    return { ok: true };
  });
}

/* ---------------- documents ---------------- */

/**
 * Issues the certificate or licence for a paid receipt and sends it by the channels asked
 * (print is always available; email and SMS need the holder's address or number).
 */
export async function issueDocument(u: AuthUser, input: any) {
  const out = await issue(u, input);
  if (out.queued.length) setImmediate(() => { sendDue().catch(() => undefined); });   // send now rather than at the next worker cycle
  return out;
}
async function issue(u: AuthUser, input: any) {
  if (!ISSUERS.includes(u.role)) throw forbidden();
  const i = input ?? {};
  if (typeof i.holderName !== "string" || i.holderName.trim().length < 3) throw badRequest("revenue.holder_required");
  if (i.email && !isEmail(i.email)) throw badRequest("message.invalid_email");
  if (i.phone && !isPhone(i.phone)) throw badRequest("message.invalid_phone");
  const send: string[] = Array.isArray(i.send) ? i.send.filter((s: any) => ["EMAIL", "SMS"].includes(s)) : [];
  if (send.includes("EMAIL") && !i.email) throw badRequest("message.invalid_email");
  if (send.includes("SMS") && !i.phone) throw badRequest("message.invalid_phone");
  return tx(async c => {
    const s = (await c.query("SELECT * FROM fee_services WHERE code = $1 AND active", [i.serviceCode])).rows[0];
    if (!s) throw badRequest("revenue.unknown_fee_service");
    const rc = (await c.query("SELECT * FROM receipts WHERE ref = $1 FOR UPDATE", [String(i.receiptRef ?? "").trim().toUpperCase()])).rows[0];
    if (!rc) throw badRequest("revenue.receipt_not_found");
    if (rc.status !== "ISSUED") throw conflict("revenue.receipt_cancelled");
    if (rc.revenue_code !== s.revenue_code) throw conflict("revenue.receipt_other_code", { expected: s.revenue_code });
    if (Number(rc.amount) < Number(s.fee)) throw conflict("revenue.fee_not_paid", { fee: Number(s.fee), paid: Number(rc.amount) });
    if (rc.office_id !== u.orgId) throw forbidden();
    const used = (await c.query("SELECT ref FROM fee_documents WHERE receipt_ref = $1", [rc.ref])).rows[0];
    if (used) throw conflict("revenue.receipt_used", { ref: used.ref });
    const tin = i.holderTin ? (await c.query("SELECT tin FROM taxpayers WHERE tin = $1", [i.holderTin])).rows[0]?.tin : rc.payer_tin;
    if (i.holderTin && !tin) throw badRequest("revenue.unknown_tin");
    const issuedOn = new Date().toISOString().slice(0, 10);
    const n = (await c.query("SELECT nextval('fee_document_seq') AS n")).rows[0].n;
    const ref = `${s.document_kind === "LICENCE" ? "LIC" : "CRT"}-${issuedOn.slice(0, 4)}-${String(n).padStart(6, "0")}`;
    const holder = i.holderName.trim();
    const vc = code10(ref, holder, issuedOn);
    const validUntil = s.validity_months ? addMonths(issuedOn, s.validity_months) : null;
    const r = (await c.query(
      `INSERT INTO fee_documents (ref, service_code, receipt_ref, holder_name, holder_id, holder_tin, phone, email, details, issued_on, valid_until, verify_code, office_id, issued_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [ref, s.code, rc.ref, holder, i.holderId?.trim() || rc.payer_id || null, tin ?? null, i.phone?.trim() || null, i.email?.trim() || null, i.details?.trim() || null, issuedOn, validUntil, vc, u.orgId, u.username])).rows[0];
    await audit(c, { actor: u.username, action: "revenue.fee_document_issue", entity: "fee_document", entityId: r.id, data: { ref, service: s.code, receipt: rc.ref, holder, validUntil, send } });
    const queued: any[] = [];
    for (const ch of send) queued.push(await deliver(c, u.username, { ...s, ...{ fee: Number(s.fee) } }, { ref, holder, verify_code: vc, valid_until: validUntil, email: i.email, phone: i.phone }, ch as any));
    return { id: r.id, ref, verifyCode: vc, validUntil, queued };
  });
}

function message(s: any, d: any, channel: "EMAIL" | "SMS") {
  const kind = s.document_kind === "LICENCE" ? "Licence" : "Certificate";
  const kindAr = s.document_kind === "LICENCE" ? "ترخيص" : "شهادة";
  const valid = d.valid_until ? ` – valid until ${d.valid_until}` : "";
  if (channel === "SMS")
    return `${kindAr} ${s.name_ar}: ${d.ref}. رمز التحقق ${d.verify_code}${d.valid_until ? ` حتى ${d.valid_until}` : ""}. ${kind} ${d.ref}, code ${d.verify_code}.`;
  return [
    `${kindAr}: ${s.name_ar}`, `${kind}: ${s.name_en}`, "",
    `Holder / الاسم: ${d.holder}`, `Number / الرقم: ${d.ref}${valid}`, `Verification code / رمز التحقق: ${d.verify_code}`, "",
    "Anyone can check this document on the Ministry of Finance public portal (Verify a receipt or a certificate).",
    "يمكن لأي شخص التحقق من هذه الوثيقة على البوابة العامة لوزارة المالية.",
  ].join("\n");
}
async function deliver(c: any, actor: string, s: any, d: any, channel: "EMAIL" | "SMS") {
  const to = channel === "EMAIL" ? d.email : d.phone;
  if (!to) throw badRequest(channel === "EMAIL" ? "message.invalid_email" : "message.invalid_phone");
  const subject = channel === "EMAIL" ? `${s.document_kind === "LICENCE" ? "Licence" : "Certificate"} ${d.ref} – ${s.name_en}` : undefined;
  const q = await queueMessage(c, { channel, to, subject, body: message(s, d, channel), entity: "fee_document", entityRef: d.ref, actor });
  return { channel, to, messageId: q.id };
}

/** Sends a document again by email or SMS (to the address on file, or a corrected one). */
export async function resend(u: AuthUser, id: number, input: { channel: "EMAIL" | "SMS"; to?: string }) {
  if (!ISSUERS.includes(u.role)) throw forbidden();
  if (!["EMAIL", "SMS"].includes(input?.channel)) throw badRequest("message.invalid_channel");
  const out = await tx(async c => {
    const d = (await c.query("SELECT d.*, s.name_en, s.name_ar, s.document_kind FROM fee_documents d JOIN fee_services s ON s.code = d.service_code WHERE d.id = $1", [id])).rows[0];
    if (!d) throw notFound();
    if (d.office_id !== u.orgId) throw forbidden();
    if (d.status !== "ISSUED") throw conflict("revenue.document_revoked");
    const to = input.to?.trim() || (input.channel === "EMAIL" ? d.email : d.phone);
    const valid_until = d.valid_until instanceof Date ? d.valid_until.toISOString().slice(0, 10) : d.valid_until;
    const out = await deliver(c, u.username, d, { ref: d.ref, holder: d.holder_name, verify_code: d.verify_code, valid_until, email: input.channel === "EMAIL" ? to : null, phone: input.channel === "SMS" ? to : null }, input.channel);
    await audit(c, { actor: u.username, action: "revenue.fee_document_send", entity: "fee_document", entityId: id, data: { ref: d.ref, ...out } });
    return out;
  });
  setImmediate(() => { sendDue().catch(() => undefined); });
  return out;
}

export async function revoke(u: AuthUser, id: number, input: { reason: string }) {
  if (!["REVENUE_OFFICER", "ADMIN"].includes(u.role)) throw forbidden();
  if (typeof input?.reason !== "string" || input.reason.trim().length < 10) throw badRequest("revenue.reason_required");
  return tx(async c => {
    const d = (await c.query("SELECT * FROM fee_documents WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!d) throw notFound();
    if (u.role === "REVENUE_OFFICER" && d.office_id !== u.orgId) throw forbidden();
    if (d.status !== "ISSUED") throw conflict("revenue.document_revoked");
    await c.query("UPDATE fee_documents SET status = 'REVOKED', revoke_reason = $2, revoked_by = $3, revoked_at = now() WHERE id = $1", [id, input.reason.trim(), u.username]);
    await audit(c, { actor: u.username, action: "revenue.fee_document_revoke", entity: "fee_document", entityId: id, data: { ref: d.ref, reason: input.reason.trim() } });
    return { status: "REVOKED" };
  });
}

export async function listDocuments(u: AuthUser, q?: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const like = `%${(q ?? "").trim()}%`;
  return (await db().query(
    `SELECT d.id, d.ref, d.service_code, d.receipt_ref, d.holder_name, d.holder_id, d.holder_tin, d.phone, d.email, d.issued_on::text AS issued_on, d.valid_until::text AS valid_until,
            d.status, d.revoke_reason, d.office_id, d.issued_by, s.name_en, s.name_ar, s.name_fr, s.document_kind,
            (SELECT json_agg(json_build_object('channel', m.channel, 'to', m.recipient, 'status', m.status, 'provider', m.provider) ORDER BY m.id) FROM outbound_messages m WHERE m.entity = 'fee_document' AND m.entity_ref = d.ref) AS messages
       FROM fee_documents d JOIN fee_services s ON s.code = d.service_code
      WHERE ($1::text IS NULL OR d.office_id = $1) AND (d.ref ILIKE $2 OR d.holder_name ILIKE $2 OR d.receipt_ref ILIKE $2)
      ORDER BY d.id DESC LIMIT 200`, [u.role === "REVENUE_OFFICER" ? u.orgId : null, like])).rows;
}

/** Public check of a certificate or licence by its number and code. */
export async function verifyDocument(ref: string, code: string) {
  const d = (await db().query(
    `SELECT d.ref, d.holder_name, d.issued_on::text AS issued_on, d.valid_until::text AS valid_until, d.status, d.verify_code, s.document_kind,
            s.name_en, s.name_ar, s.name_fr, o.name_en AS office_en, o.name_ar AS office_ar, o.name_fr AS office_fr
       FROM fee_documents d JOIN fee_services s ON s.code = d.service_code JOIN orgs o ON o.id = d.office_id WHERE d.ref = $1`, [String(ref ?? "").trim().toUpperCase()])).rows[0];
  const given = String(code ?? "").trim().toUpperCase();
  if (!d || given.length !== d.verify_code.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(d.verify_code))) return { valid: false };
  const { verify_code, ...out } = d;
  const expired = !!out.valid_until && out.valid_until < new Date().toISOString().slice(0, 10);
  return { valid: true, document: { ...out, expired } };
}

const T: Record<string, [string, string, string]> = {
  CERTIFICATE: ["شهادة", "Certificate", "Certificat"], LICENCE: ["ترخيص", "Licence", "Licence"],
  holder: ["صاحب العلاقة", "Holder", "Titulaire"], id: ["رقم الهوية", "Identity no.", "N° d’identité"], tin: ["الرقم الضريبي", "TIN", "NIF"],
  service: ["الخدمة", "Service", "Service"], receipt: ["الإيصال", "Receipt", "Reçu"], fee: ["الرسم المدفوع", "Fee paid", "Droit acquitté"],
  issued: ["تاريخ الإصدار", "Issued on", "Délivré le"], valid: ["صالح حتى", "Valid until", "Valable jusqu’au"], details: ["تفاصيل", "Details", "Détails"],
  code: ["رمز التحقق", "Verification code", "Code de vérification"], no_expiry: ["غير محدد المدة", "No expiry", "Sans limite"],
  certify: ["تشهد وزارة المالية بأن صاحب العلاقة المذكور أعلاه قد سدد الرسم المقرر لهذه الخدمة وصدرت له هذه الوثيقة.",
    "The Ministry of Finance certifies that the holder named above has paid the fee set for this service and has been issued this document.",
    "Le Ministère des Finances certifie que le titulaire ci-dessus a acquitté le droit fixé pour ce service et que le présent document lui a été délivré."],
  check: ["يمكن التحقق من صحة هذه الوثيقة على البوابة العامة بالرقم ورمز التحقق.", "This document can be checked on the public portal with its number and verification code.",
    "Ce document peut être vérifié sur le portail public avec son numéro et son code."],
  revoked: ["ملغاة", "REVOKED", "RÉVOQUÉ"], officer: ["الموظف المختص", "Issuing officer", "Agent émetteur"],
  country: ["الجمهورية العربية السورية", "Syrian Arab Republic", "République arabe syrienne"], mof: ["وزارة المالية", "Ministry of Finance", "Ministère des Finances"],
};
const ix = (l: string) => l === "ar" ? 0 : l === "fr" ? 2 : 1;

export async function printDocument(u: AuthUser, id: number, langIn: string, base: string) {
  if (!VIEWERS.includes(u.role)) throw forbidden();
  const lang = ["ar", "en", "fr"].includes(langIn) ? langIn : "ar", k = ix(lang), other = lang === "ar" ? 1 : 0;
  const d = (await db().query(
    `SELECT d.*, d.issued_on::text AS issued_on_s, d.valid_until::text AS valid_until_s, s.name_en, s.name_ar, s.name_fr, s.document_kind, s.fee::float8 AS fee,
            o.name_en AS office_en, o.name_ar AS office_ar, o.name_fr AS office_fr
       FROM fee_documents d JOIN fee_services s ON s.code = d.service_code JOIN orgs o ON o.id = d.office_id WHERE d.id = $1`, [id])).rows[0];
  if (!d) throw notFound();
  if (u.role === "REVENUE_OFFICER" && d.office_id !== u.orgId) throw forbidden();
  const nm = (r: any, p = "") => (k === 0 ? r[`${p}name_ar`] : k === 2 ? r[`${p}name_fr`] : r[`${p}name_en`]) || r[`${p}name_en`];
  const office = k === 0 ? d.office_ar : k === 2 ? d.office_fr : d.office_en;
  return renderAndLog(u, "fee-document", {
    objectId: String(d.id), ref: d.ref, date: d.issued_on_s, issuer: [T.country[k], T.mof[k], office],
    facts: { ref: d.ref, holder: d.holder_name, service: d.service_code, receipt: d.receipt_ref, issued: d.issued_on_s, validUntil: d.valid_until_s, code: d.verify_code, status: d.status },
    stamp: d.status === "REVOKED" ? T.revoked[k] : undefined,
    body: f => {
      f.fields([[{ label: T.holder[k], value: d.holder_name, strong: true, w: 0.5 }, { label: T.id[k], value: d.holder_id ?? "—", w: 0.25 }, { label: T.tin[k], value: d.holder_tin ?? "—", w: 0.25 }],
        [{ label: T.service[k], value: nm(d), strong: true, w: 0.5 }, { label: T.receipt[k], value: d.receipt_ref, w: 0.25 }, { label: T.fee[k], value: `SYP ${Number(d.fee).toLocaleString("en-US")}`, w: 0.25 }],
        [{ label: T.issued[k], value: d.issued_on_s, w: 0.34 }, { label: T.valid[k], value: d.valid_until_s ?? T.no_expiry[k], w: 0.33 }, { label: T.code[k], value: d.verify_code, strong: true, w: 0.33 }]]);
      if (d.details) f.note(`${T.details[k]}: ${d.details}`, { size: 10 });
      f.note(T.certify[k], { size: 10 });
      f.note(T.check[k], { size: 9 });
      f.signatures([{ title: T.officer[k] }]);
    },
  }, lang, base, `${T[d.document_kind][k]} – ${nm(d)}`, `${T[d.document_kind][other]} – ${other === 0 ? d.name_ar : d.name_en}`);
}
