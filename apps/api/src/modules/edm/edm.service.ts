/**
 * GS 1.5.13: electronic document management.
 *
 * Scanned and uploaded documents – invoices, LPOs, contracts, bills, sanctions, receipts – are attached to
 * the transaction they support. The bytes are kept on a separate content server (addressed by SHA-256);
 * SIFMIS keeps the metadata used to find them: type, document date, year and month, ministry, department,
 * the transaction and free tags. From any transaction screen the attachments open by hyperlink; the
 * search screen finds documents by any of the metadata. On every retrieval the bytes are checked against
 * the hash recorded at upload.
 *
 * Settings: EDM_STORE_URL (the content server, …/store) and EDM_STORE_KEY. In the demonstration the
 * sandbox content server runs beside the CBS sandbox.
 */
import crypto from "node:crypto";
import { db, Db, tx } from "../../db/index.js";
import { AppError, AuthUser, badRequest, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { cbsUrl } from "../payments/cbs.client.js";

export const DOC_TYPES = ["INVOICE", "LPO", "CONTRACT", "BILL", "SANCTION", "RECEIPT", "PAYMENT", "WARRANT", "CORRESPONDENCE", "OTHER"] as const;
const MIME: Record<string, string> = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/tiff": "tif" };
const MAX = 10 * 1024 * 1024;
// the transactions a document can be attached to, and how to find the ministry that owns each
const ENTITIES: Record<string, string> = {
  document: "SELECT d.ministry_id FROM documents d WHERE d.ref = $1",
  commitment: "SELECT o.ministry_id FROM commitments o WHERE o.ref = $1",
  contract: "SELECT c.ministry_id FROM contracts c WHERE c.ref = $1",
  invoice: "SELECT d.ministry_id FROM invoices i LEFT JOIN documents d ON d.id = i.document_id WHERE i.ref = $1",
  payment_order: "SELECT d.ministry_id FROM payment_orders p JOIN documents d ON d.id = p.document_id WHERE p.ref = $1",
  receipt: "SELECT NULL::text AS ministry_id FROM receipts r WHERE r.ref = $1",
  procurement: "SELECT p.ministry_id FROM procurements p WHERE p.ref = $1",
};
const CENTRAL = ["ADMIN", "AUDITOR", "TREASURY_HQ", "BUDGET_DIRECTOR", "ACCOUNTANT", "TOP_MANAGEMENT", "SUPER_USER"];
const UPLOAD = ["ADMIN", "TREASURY_HQ", "ACCOUNTANT", "BUDGET_DIRECTOR", "MINISTRY_APPROVER", "SPENDING_UNIT", "FIN_CONTROLLER", "REGIONAL_TREASURY", "PROCUREMENT_OFFICER", "REVENUE_OFFICER", "STORES_OFFICER", "HR_OFFICER", "DEBT_OFFICER"];

function store() {
  const demo = process.env.DEMO_MODE === "1";
  const url = (process.env.EDM_STORE_URL ?? (demo ? cbsUrl() + "/store" : "")).replace(/\/$/, "");
  const key = process.env.EDM_STORE_KEY ?? (demo ? "sandbox-store-key" : "");
  if (!url || !key) throw new AppError(503, "edm.store_not_configured");
  return { url, key };
}

/** The ministry an account belongs to (its own organisation or the ministry above it); null for central units. */
async function ministryOf(c: Db, orgId: string | undefined | null): Promise<string | null> {
  let id = orgId ?? null;
  for (let i = 0; id && i < 6; i++) {
    const o = (await c.query("SELECT id, parent_id, kind FROM orgs WHERE id = $1", [id])).rows[0];
    if (!o) return null;
    if (o.kind === "MINISTRY") return o.id;
    if (o.kind === "CONTROLLER") return o.parent_id;
    id = o.parent_id;
  }
  return null;
}
async function scope(c: Db, u: AuthUser) {
  if (CENTRAL.includes(u.role)) return { all: true, ministry: null as string | null };
  return { all: false, ministry: await ministryOf(c, u.orgId) };
}

export async function upload(u: AuthUser, b: { filename?: string; mime?: string; contentBase64?: string; title?: string; docType?: string; docDate?: string;
  ministryId?: string; department?: string; entity?: string; entityRef?: string; tags?: string[] | string; scanned?: boolean }) {
  if (!UPLOAD.includes(u.role)) throw forbidden();
  const mime = String(b?.mime ?? "");
  if (!MIME[mime]) throw badRequest("edm.bad_type");
  const bytes = Buffer.from(String(b?.contentBase64 ?? ""), "base64");
  if (!bytes.length) throw badRequest("edm.empty");
  if (bytes.length > MAX) throw badRequest("edm.too_large");
  // the bytes must be what the type says (magic numbers)
  const magic = { pdf: bytes.subarray(0, 4).toString() === "%PDF", png: bytes[0] === 0x89 && bytes.subarray(1, 4).toString() === "PNG", jpg: bytes[0] === 0xff && bytes[1] === 0xd8,
    tif: (bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d) }[MIME[mime]];
  if (!magic) throw badRequest("edm.content_mismatch");
  const docType = String(b?.docType ?? "");
  if (!(DOC_TYPES as readonly string[]).includes(docType)) throw badRequest("edm.bad_doc_type");
  const docDate = String(b?.docDate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate)) throw badRequest("edm.bad_date");
  const title = String(b?.title ?? "").trim();
  if (title.length < 3) throw badRequest("edm.title_required");
  const filename = String(b?.filename ?? `document.${MIME[mime]}`).replace(/[^\w.\- ()]+/g, "_").slice(0, 120);
  const tags = (Array.isArray(b?.tags) ? b.tags : String(b?.tags ?? "").split(",")).map(t => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 12);
  const c = db();
  let ministry: string | null = b?.ministryId || null;
  let entity: string | null = null, entityRef: string | null = null;
  if (b?.entity) {
    entity = String(b.entity);
    if (!ENTITIES[entity]) throw badRequest("edm.bad_entity");
    entityRef = String(b?.entityRef ?? "").trim();
    const owner = (await c.query(ENTITIES[entity], [entityRef])).rows[0];
    if (!owner) throw badRequest("edm.unknown_record", { entity, ref: entityRef });
    ministry = owner.ministry_id ?? ministry;
  }
  const sc = await scope(c, u);
  if (!sc.all) {
    if (ministry && ministry !== sc.ministry) throw forbidden("edm.other_ministry");
    ministry = sc.ministry;
  }
  if (ministry && !(await c.query("SELECT 1 FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [ministry])).rows[0]) throw badRequest("edm.unknown_ministry");

  // the bytes go to the content server first; only then is the record written
  const st = store();
  const r = await fetch(`${st.url}/objects`, { method: "PUT", headers: { "x-store-key": st.key, "content-type": "application/octet-stream" }, body: bytes, signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw new AppError(502, "edm.store_unreachable"); });
  if (!r.ok) throw new AppError(502, "edm.store_refused");
  const { objectId } = await r.json();
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  if (objectId !== sha) throw new AppError(502, "edm.store_mismatch");
  const d = new Date(docDate);
  return tx(async t => {
    await t.query("SELECT pg_advisory_xact_lock(hashtext('edm:ref'))");
    const n = Number((await t.query("SELECT COUNT(*)::int + 1 AS n FROM edm_documents WHERE year = $1", [d.getUTCFullYear()])).rows[0].n);
    const ref = `EDM-${d.getUTCFullYear()}-${String(n).padStart(6, "0")}`;
    const row = (await t.query(
      `INSERT INTO edm_documents (ref, object_id, sha256, filename, mime, size, title, doc_type, doc_date, year, month, ministry_id, department, entity, entity_ref, tags, scanned, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [ref, objectId, sha, filename, mime, bytes.length, title, docType, docDate, d.getUTCFullYear(), d.getUTCMonth() + 1, ministry, b?.department?.trim() || null,
        entity, entityRef, tags, !!b?.scanned, u.id])).rows[0];
    await audit(t, { actor: u.username, action: "edm.uploaded", entity: "edm_document", entityId: ref, data: { sha256: sha, size: bytes.length, docType, entity, entityRef } });
    return row;
  });
}

export async function search(u: AuthUser, q: { q?: string; type?: string; year?: string; month?: string; ministry?: string; entity?: string; entityRef?: string; tag?: string; from?: string; to?: string }) {
  const c = db();
  const sc = await scope(c, u);
  if (!sc.all && !UPLOAD.includes(u.role)) throw forbidden();
  const where: string[] = [], v: any[] = [];
  const add = (sql: string, val: any) => { v.push(val); where.push(sql.replace("$?", `$${v.length}`)); };
  if (!sc.all) { v.push(sc.ministry, u.id); where.push(`(e.ministry_id = $${v.length - 1} OR e.uploaded_by = $${v.length})`); }
  if (q.q) { v.push(`%${q.q.trim()}%`); const n = `$${v.length}`; where.push(`(e.title ILIKE ${n} OR e.filename ILIKE ${n} OR e.ref ILIKE ${n} OR e.entity_ref ILIKE ${n} OR e.department ILIKE ${n})`); }
  if (q.type) add("e.doc_type = $?", q.type);
  if (q.year) add("e.year = $?", Number(q.year));
  if (q.month) add("e.month = $?", Number(q.month));
  if (q.ministry) add("e.ministry_id = $?", q.ministry);
  if (q.entity) add("e.entity = $?", q.entity);
  if (q.entityRef) add("e.entity_ref = $?", q.entityRef);
  if (q.tag) add("$? = ANY(e.tags)", q.tag.toLowerCase());
  if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) add("e.doc_date >= $?::date", q.from);
  if (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) add("e.doc_date <= $?::date", q.to);
  return (await c.query(
    `SELECT e.id, e.ref, e.title, e.doc_type, e.doc_date, e.year, e.month, e.ministry_id, o.name_en AS ministry_en, o.name_ar AS ministry_ar, o.name_fr AS ministry_fr,
            e.department, e.entity, e.entity_ref, e.tags, e.scanned, e.filename, e.mime, e.size, e.sha256, u.username AS uploaded_by, e.uploaded_at
       FROM edm_documents e JOIN users u ON u.id = e.uploaded_by LEFT JOIN orgs o ON o.id = e.ministry_id
      ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY e.doc_date DESC, e.id DESC LIMIT 500`, v)).rows;
}

async function visible(c: Db, u: AuthUser, id: number) {
  const e = (await c.query("SELECT * FROM edm_documents WHERE id = $1", [id])).rows[0];
  if (!e) throw notFound();
  const sc = await scope(c, u);
  if (!sc.all && e.ministry_id !== sc.ministry && e.uploaded_by !== u.id) throw notFound();
  return e;
}

/** The file itself, checked against the hash recorded at upload. */
export async function content(u: AuthUser, id: number) {
  const c = db();
  const e = await visible(c, u, id);
  const st = store();
  const r = await fetch(`${st.url}/objects/${e.object_id}`, { headers: { "x-store-key": st.key }, signal: AbortSignal.timeout(30_000) }).catch(() => { throw new AppError(502, "edm.store_unreachable"); });
  if (r.status === 404) throw new AppError(410, "edm.missing_on_store");
  if (!r.ok) throw new AppError(502, "edm.store_refused");
  const bytes = Buffer.from(await r.arrayBuffer());
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== e.sha256) throw new AppError(409, "edm.integrity");
  await tx(t => audit(t, { actor: u.username, action: "edm.opened", entity: "edm_document", entityId: e.ref }));
  return { bytes, mime: e.mime, filename: e.filename };
}

export const entities = () => Object.keys(ENTITIES);
