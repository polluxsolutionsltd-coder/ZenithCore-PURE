/**
 * Official printed forms (PDF): payment request, payment order to the Central Bank,
 * commitment certificate, release warrant, purchase order, payslip and revenue receipt,
 * in Arabic, English or French.
 *
 * Each form is built from the same service call the screen uses, so whoever cannot see a
 * record cannot print it. Every print is logged: the first is marked "original", later
 * ones "copy n", and the audit trail records who printed what. The form carries a
 * verification code (HMAC of the facts it states) and a QR code; anyone holding the
 * paper can check on the public portal that it was issued by the system, and with what.
 */
import crypto from "node:crypto";
import { db, tx } from "../../db/index.js";
import { badRequest, notFound, type AuthUser } from "../../lib/http.js";
import { canonical } from "../../lib/security.js";
import { amountInWords } from "../../lib/words.js";
import { Form, C, type FormMeta } from "../../lib/pdf/form.js";
import { audit } from "../audit/audit.service.js";
import { getDocument } from "../documents/documents.service.js";
import { getCommitment } from "../commitments/commitments.service.js";
import { listSubWarrants } from "../budget/funds.service.js";
import { getPurchaseOrder } from "../commitments/requisitions.service.js";
import { chequeBatch, getCashAdvice } from "../expenditure/payables.service.js";
import { getPaymentOrder } from "../payments/payments.service.js";
import { listWarrants } from "../releases/releases.service.js";
import { getProcurement } from "../procurement/procurement.service.js";
import { getRun } from "../payroll/payroll.service.js";
import { getDoc as getStoreDoc } from "../assets/stores.service.js";
import { listReceipts } from "../receipts/receipts.service.js";
import { label, pick, STATUS, STEP, DECISION, METHOD, EXCLUSION, type Lang, type LabelKey } from "./labels.js";

export const FORMS = ["payment-request", "payment-order", "commitment", "warrant", "sub-warrant", "purchase-order", "lpo", "payslip", "receipt",
  "cheques", "cheque-usage", "cash-advice", "po-cancellation", "goods-receipt", "store-voucher"] as const;
export type FormName = typeof FORMS[number];
const TITLE: Record<FormName, LabelKey> = {
  "payment-request": "pr_title", "payment-order": "po_title", commitment: "cm_title", warrant: "wr_title", "sub-warrant": "sw_title",
  "purchase-order": "pp_title", lpo: "lpo_title", payslip: "ps_title", receipt: "rc_title",
  cheques: "chq_title", "cheque-usage": "chq_usage_title", "cash-advice": "cda_title", "po-cancellation": "pc_title",
  "goods-receipt": "grn_title", "store-voucher": "sv_title",
};

/* ---------- formatting ---------- */
const LOCALE: Record<Lang, string> = { ar: "ar-SY-u-nu-latn", en: "en-GB", fr: "fr-FR" };
const clean = (s: string) => s.replace(/[‎‏؜  ]/g, " ").replace(/ +/g, " ").trim();
const CUR: Record<string, [string, string, string]> = { SYP: ["ل.س", "SYP", "SYP"], USD: ["دولار", "USD", "USD"], EUR: ["يورو", "EUR", "EUR"] };
function money(n: number | null | undefined, cur: string, lang: Lang) {
  if (n === null || n === undefined) return "—";
  const v = clean(new Intl.NumberFormat(LOCALE[lang], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n));
  return `${v} ${(CUR[cur] ?? [cur, cur, cur])[lang === "ar" ? 0 : lang === "en" ? 1 : 2]}`;
}
/** Day/month/year (and 24-hour time) in Damascus time, as written in Syrian forms; the same in every language. */
function when(d: string | Date | null | undefined, _lang: Lang, time = true) {
  if (!d) return "—";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: process.env.TZ_DISPLAY ?? "Asia/Damascus" })
    .formatToParts(new Date(d)).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year}${time ? ` ${p.hour}:${p.minute}` : ""}`;
}
const nm = (o: any, lang: Lang, prefix = "name_") => o?.[`${prefix}${lang}`] ?? o?.[`${prefix}en`] ?? o?.[`${prefix}ar`] ?? "";
const person = (a: any, lang: Lang) => (lang === "ar" ? a.full_name_ar : a.full_name_en) || a.username || "";
const iban = (s: string) => String(s ?? "").replace(/\s+/g, "").replace(/(.{4})/g, "$1 ").trim();
const st = (s: string, lang: Lang) => pick(STATUS, s, lang);


/** A store document printed with its lines and the people who submitted, reviewed, approved and finalised it. */
async function storeDocForm(u: AuthUser, id: string, lang: Lang, grn: boolean) {
  const d = await getStoreDoc(u, Number(id));
  if (grn !== (d.kind === "RECEIPT")) throw badRequest("print.wrong_form");
  const L = (q: LabelKey, x?: any) => label(lang, q, x);
  const cur = "SYP";
  const value = d.lines.reduce((t: number, l: any) => t + (l.unit_cost ? l.qty * l.unit_cost : 0), 0);
  return {
    objectId: String(d.id), ref: d.ref, date: d.finalized_at ?? d.created_at, issuer: [country(lang), nm({ name_en: d.store_en, name_ar: d.store_ar, name_fr: d.store_fr }, lang)],
    facts: { ref: d.ref, kind: d.kind, status: d.status, store: d.store_code, po: d.po_ref, delivery: d.delivery_note, lines: d.lines.map((l: any) => [l.code, l.qty, l.unit_cost]) },
    stamp: d.status === "FINALIZED" ? undefined : pick(STATUS, d.status, lang),
    body: (f: Form) => {
      f.fields([
        [{ label: L("sv_kind"), value: L(`sv_k_${d.kind}` as LabelKey), w: 0.3 }, { label: L("sv_store"), value: `${d.store_code}${d.to_store_code ? ` → ${d.to_store_code}` : ""}`, w: 0.3 }, { label: L("status"), value: pick(STATUS, d.status, lang), w: 0.4 }],
        ...(d.kind === "RECEIPT" ? [[{ label: L("grn_po"), value: d.po_ref ?? "—", mono: true, w: 0.35 }, { label: L("supplier"), value: d.po?.supplier ?? "—", w: 0.35 }, { label: L("grn_delivery"), value: d.delivery_note ?? "—", w: 0.3 }]] : []),
        ...(d.unit_id ? [[{ label: L("unit"), value: nm({ name_en: d.unit_en, name_ar: d.unit_ar, name_fr: d.unit_fr }, lang), w: 0.6 }, { label: L("sv_request"), value: d.request_ref ?? "—", w: 0.4 }]] : []),
        ...(d.note ? [[{ label: L("wr_note"), value: d.note }]] : []),
      ]);
      f.table(grn
        ? [{ title: L("grn_line"), w: 0.08 }, { title: L("lpo_item"), w: 0.44 }, { title: L("lpo_qty"), w: 0.14, align: "end" }, { title: L("lpo_unit_price"), w: 0.17, align: "end" }, { title: L("lpo_total"), w: 0.17, align: "end" }]
        : [{ title: L("sv_code"), w: 0.18 }, { title: L("lpo_item"), w: 0.5 }, { title: d.kind === "ADJUSTMENT" ? L("sv_counted") : L("lpo_qty"), w: 0.16, align: "end" }, { title: L("sv_unit"), w: 0.16 }],
        d.lines.map((l: any) => grn
          ? [String(l.po_line ?? ""), `${l.code} – ${l.name}`, `${l.qty} ${l.unit}`, money(l.unit_cost, cur, lang), money(l.qty * l.unit_cost, cur, lang)]
          : [l.code, l.name, String(d.kind === "ADJUSTMENT" ? `${l.counted_qty} (${l.qty > 0 ? "+" : ""}${l.qty})` : l.qty), l.unit]),
        grn ? { total: ["", "", "", L("lpo_total"), money(value, cur, lang)] } : undefined);
      f.signatures(d.steps.filter((s: any) => ["SUBMIT", "DONE"].includes(s.decision)).map((s: any) => ({ title: L(`sv_step_${s.step}` as LabelKey), name: person(s, lang), detail: when(s.at, lang) })));
    },
  };
}

/** The body of a printed sub-warrant (used alone, and for a batch printed together). */
function subWarrantBody(s: any, lang: Lang) {
  const L = (q: LabelKey, p?: any) => label(lang, q, p);
  const cur = "SYP";
  return (f: Form) => {
      if (s.tier === 3) f.note(L("ssw_title"), { size: 10, color: C.navy });
      if (s.kind === "WITHDRAWAL") f.note(L("wr_withdrawal"), { size: 10, color: C.navy });
      f.fields([[{ label: L("sw_issuer"), value: nm(s, lang, "issuer_"), w: 0.4 }, { label: L("sw_recipient"), value: nm(s, lang, "recipient_"), w: 0.4 }, { label: L("status"), value: st(s.status, lang), w: 0.2 }],
                [{ label: L("wr_year"), value: String(s.year), w: 0.25 }, { label: L("sw_month"), value: String(s.month), w: 0.25 }, { label: L("sw_batch"), value: s.batch_ref ?? "—", w: 0.5, mono: true }],
                [{ label: L("wr_note"), value: s.note ?? "—" }]]);
      f.section(L("wr_lines"));
      f.table([{ title: L("sw_programme"), w: 0.13 }, { title: L("sw_economic"), w: 0.13 }, { title: L("line_code"), w: 0.17 }, { title: L("line_name"), w: 0.32 }, { title: L("amount"), w: 0.25, align: "end" }],
        s.lines.map((l: any) => [l.programme, l.economic, l.line, nm(l, lang), money(l.amount, cur, lang)]),
        { total: ["", "", "", L("wr_total"), money(s.total, cur, lang)] });
      f.amount(L("wr_total"), money(s.total, cur, lang), amountInWords(s.total, cur, lang), L("in_words"));
      f.signatures([
        { title: L("sw_prepared"), name: s.created_by_name, detail: when(s.created_at, lang) },
        { title: L("sw_approved"), name: s.decided_by_name ?? "", detail: `${when(s.decided_at, lang)}${s.signed ? " – ✓" : ""}` },
        { title: L("stamp") },
      ]);
    }
}

/* ---------- the forms ---------- */
export interface Built {
  objectId: string; ref: string; date: string | Date; issuer: string[];
  facts: Record<string, unknown>; stamp?: string;
  body: (f: Form) => void;
}
type Builder = (u: AuthUser, id: string, lang: Lang) => Promise<Built>;

const country = (lang: Lang) => label(lang, "country");

const builders: Record<FormName, Builder> = {
  async "payment-request"(u, id, lang) {
    const d = await getDocument(u, Number(id));
    const L = (k: LabelKey, p?: any) => label(lang, k, p);
    const su = d.orgs[d.spending_unit_id], min = d.orgs[d.ministry_id], rto = d.orgs[d.rto_id];
    return {
      objectId: String(d.id), ref: d.ref, date: d.created_at, issuer: [country(lang), nm(min, lang), nm(su, lang)],
      facts: { ref: d.ref, amount: d.amount, currency: d.currency, beneficiary: d.supplier_name, iban: d.supplier_iban, line: d.budget_line_id, unit: d.spending_unit_id, description: d.description },
      body: f => {
        f.section(L("pr_parties"));
        f.fields([
          [{ label: L("ministry"), value: nm(min, lang) }, { label: L("unit"), value: nm(su, lang) }],
          [{ label: L("line"), value: `${d.budget_line_id} – ${nm(d.line, lang)}`, w: 0.62 }, { label: L("economic"), value: `${d.line?.economic ?? ""} · ${d.line?.programme ?? ""}`, w: 0.38 }],
          [{ label: L("rto"), value: nm(rto, lang) }, { label: L("status"), value: `${st(d.status, lang)} – ${when(d.updated_at, lang)}` }],
        ]);
        f.section(L("pr_beneficiary"));
        f.fields([
          [{ label: L("supplier"), value: d.supplier_name, strong: true, w: 0.5 }, { label: L("iban"), value: iban(d.supplier_iban), w: 0.5 }],
          [{ label: L("description"), value: d.description }],
        ]);
        f.amount(L("amount"), money(d.amount, d.currency, lang), amountInWords(d.amount, d.currency, lang), L("in_words"));
        if (d.availability) {
          f.section(L("budget_check"));
          const a = d.availability;
          f.fields([[{ label: L("allotment"), value: money(a.allotment, d.currency, lang) }, { label: L("released"), value: a.released === null ? "—" : money(a.released, d.currency, lang) },
                     { label: L("reserved"), value: money(a.reserved, d.currency, lang) }, { label: L("available"), value: money(a.available, d.currency, lang), strong: true }]]);
        }
        f.section(L("approvals"));
        f.table(
          [{ title: L("step"), w: 0.16 }, { title: L("decision"), w: 0.12 }, { title: L("by"), w: 0.22 }, { title: L("at"), w: 0.16 }, { title: L("esig"), w: 0.34 }],
          d.approvals.map((a: any) => [pick(STEP, a.step, lang), pick(DECISION, a.decision, lang) + (a.reason ? ` – ${a.reason}` : ""), person(a, lang) + (a.behalf_username ? ` (${lang === "ar" ? a.behalf_ar : a.behalf_en})` : ""),
            when(a.created_at, lang), a.signed ? L("signed_key", { k: a.key_fingerprint }) : L("not_signed")]));
        if (d.paymentOrder) {
          const p = d.paymentOrder;
          f.section(L("payment"));
          f.fields([[{ label: L("po_ref"), value: p.ref, strong: true }, { label: L("status"), value: st(p.status, lang) }],
                    [{ label: L("e2e"), value: p.end_to_end_id ?? "—" }, { label: L("settled_at"), value: when(p.settled_at, lang) }]]);
        }
        f.note(L("e_note"));
        f.signatures([{ title: L("received_by") }, { title: L("stamp") }]);
      },
    };
  },

  async "payment-order"(u, id, lang) {
    const row = (await db().query("SELECT document_id FROM payment_orders WHERE id = $1", [Number(id)])).rows[0];
    if (!row) throw notFound();
    const d = await getDocument(u, row.document_id);
    const p = d.paymentOrders.find((x: any) => x.id === Number(id));
    const L = (k: LabelKey, q?: any) => label(lang, k, q);
    const hq = [...d.approvals].reverse().find((a: any) => a.step === "HQ" && a.decision === "AUTHORISED");
    return {
      objectId: String(p.id), ref: p.ref, date: p.created_at, issuer: [country(lang), L("mof"), pick(STEP, "HQ", lang)],
      facts: { ref: p.ref, amount: p.amount, currency: p.currency, beneficiary: d.supplier_name, iban: p.beneficiary_iban, debit: p.debit_account, request: d.ref },
      stamp: p.status === "RETURNED" || p.status === "CANCELLED" ? st(p.status, lang) : undefined,
      body: f => {
        f.fields([
          [{ label: L("po_debit"), value: p.debit_account, w: 0.5 }, { label: L("po_request"), value: d.ref, w: 0.5 }],
          [{ label: L("supplier"), value: d.supplier_name, strong: true, w: 0.5 }, { label: L("iban"), value: iban(p.beneficiary_iban), strong: true, w: 0.5 }],
          [{ label: L("line"), value: `${d.budget_line_id} – ${nm(d.line, lang)}` }],
          [{ label: L("description"), value: d.description }],
        ]);
        f.amount(L("amount"), money(p.amount, p.currency, lang), amountInWords(p.amount, p.currency, lang), L("in_words"));
        if (p.fx_rate) f.fields([[{ label: L("fx"), value: String(p.fx_rate) }]]);
        f.note(L("po_instruction"), { size: 9, color: C.ink });
        f.section(L("po_cbs_status"));
        f.fields([[{ label: L("status"), value: `${st(p.status, lang)}${p.cbs_status ? ` (${p.cbs_status})` : ""}` }, { label: L("e2e"), value: p.end_to_end_id ?? "—" }],
                  [{ label: L("po_sent"), value: when(p.sent_at, lang) }, { label: L("settled_at"), value: when(p.settled_at, lang) }]]);
        f.signatures([{ title: L("po_authorised"), name: hq ? person(hq, lang) : "", detail: hq ? `${when(hq.created_at, lang)} – ${hq.signed ? L("signed_key", { k: hq.key_fingerprint }) : L("not_signed")}` : "" }, { title: L("stamp") }]);
      },
    };
  },

  async commitment(u, id, lang) {
    const k = await getCommitment(u, Number(id));
    const L = (q: LabelKey, p?: any) => label(lang, q, p);
    const orgs = (await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE id IN ($1, $2)", [k.ministry_id, k.spending_unit_id])).rows;
    const o = (oid: string) => orgs.find((x: any) => x.id === oid);
    return {
      objectId: String(k.id), ref: k.ref, date: k.created_at, issuer: [country(lang), nm(o(k.ministry_id), lang), nm(o(k.spending_unit_id), lang)],
      facts: { ref: k.ref, amount: k.amount, currency: k.currency, supplier: k.supplier_name, line: k.budget_line_id, description: k.description },
      stamp: k.status === "CANCELLED" ? st("CANCELLED", lang) : undefined,
      body: f => {
        f.fields([
          [{ label: L("unit"), value: nm(o(k.spending_unit_id), lang) }, { label: L("status"), value: st(k.status, lang) }],
          [{ label: L("line"), value: `${k.budget_line_id} – ${nm(k, lang, "line_")}` }],
          [{ label: L("supplier"), value: `${k.supplier_name} (${k.supplier_ref})`, strong: true, w: 0.5 }, { label: L("iban"), value: iban(k.supplier_iban), w: 0.5 }],
          [{ label: L("description"), value: k.description }],
          ...(k.procurement_ref ? [[{ label: L("cm_procurement"), value: k.procurement_ref }]] : []),
        ]);
        f.amount(L("amount"), money(k.amount, k.currency, lang), amountInWords(k.amount, k.currency, lang), L("in_words"));
        f.fields([[{ label: L("cm_drawn"), value: money(k.drawn, k.currency, lang) }, { label: L("cm_paid"), value: money(k.paid, k.currency, lang) }, { label: L("cm_remaining"), value: money(k.remaining, k.currency, lang), strong: true }]]);
        f.section(L("cm_visa"));
        f.fields([[{ label: L("cm_visa_by"), value: k.visa_by_name ?? "—" }, { label: L("at"), value: when(k.visa_at, lang) }],
                  [{ label: L("esig"), value: k.signatureValid === null ? L("not_signed") : k.signatureValid ? L("cm_sig_ok") : L("cm_sig_bad"), strong: true }]]);
        f.note(L("cm_statement"), { size: 9, color: C.ink });
        f.signatures([{ title: L("cm_visa_by"), name: k.visa_by_name ?? "", detail: when(k.visa_at, lang) }, { title: L("stamp") }]);
      },
    };
  },

  async warrant(u, id, lang) {
    const w = (await listWarrants(u)).find((x: any) => x.id === Number(id));
    if (!w) throw notFound();
    const L = (q: LabelKey, p?: any) => label(lang, q, p);
    const cur = "SYP";
    return {
      objectId: String(w.id), ref: w.ref, date: w.decided_at ?? w.created_at, issuer: [country(lang), L("mof"), lang === "ar" ? "مديرية الموازنة العامة" : lang === "fr" ? "Direction du budget" : "Budget Directorate"],
      facts: { ref: w.ref, ministry: w.ministry_id, quarter: w.quarter, year: w.year, total: w.total, lines: w.lines.map((l: any) => [l.line, l.amount]) },
      stamp: w.status === "REJECTED" ? st("REJECTED", lang) : undefined,
      body: f => {
        if (w.kind === "WITHDRAWAL") f.note(L("wr_withdrawal"), { size: 10, color: C.navy });
        f.fields([[{ label: L("ministry"), value: nm(w, lang), w: 0.5 }, { label: L("wr_year"), value: String(w.year), w: 0.17 }, { label: L("wr_quarter"), value: String(w.quarter), w: 0.13 }, { label: L("status"), value: st(w.status, lang), w: 0.2 }],
                  [{ label: L("wr_note"), value: w.note ?? "—" }]]);
        f.section(L("wr_lines"));
        f.table([{ title: L("line_code"), w: 0.2 }, { title: L("line_name"), w: 0.5 }, { title: L("amount"), w: 0.3, align: "end" }],
          w.lines.map((l: any) => [l.line, nm(l, lang), money(l.amount, cur, lang)]),
          { total: ["", L("wr_total"), money(w.total, cur, lang)] });
        f.amount(L("wr_total"), money(w.total, cur, lang), amountInWords(w.total, cur, lang), L("in_words"));
        f.signatures([
          { title: L("wr_prepared"), name: w.created_by_name, detail: when(w.created_at, lang) },
          { title: L("wr_approved"), name: w.decided_by_name ?? "", detail: `${when(w.decided_at, lang)}${w.signed ? ` – ${w.signatureValid ? "✓" : "✗"}` : ""}` },
          { title: L("stamp") },
        ]);
      },
    };
  },

  /** FP 1.5.5: a sub-warrant (ministry to spending unit) or sub-sub-warrant (unit to agency), one per recipient, lines in programme and economic order. */
  async "sub-warrant"(u, id, lang) {
    const s = (await listSubWarrants(u)).find((x: any) => x.id === Number(id));
    if (!s) throw notFound();
    const L = (q: LabelKey, p?: any) => label(lang, q, p);
    const cur = "SYP";
    return {
      objectId: String(s.id), ref: s.ref, date: s.decided_at ?? s.created_at, issuer: [country(lang), nm(s, lang, "issuer_")],
      facts: { ref: s.ref, tier: s.tier, kind: s.kind, issuer: s.issuer_id, recipient: s.recipient_id, month: s.month, year: s.year, total: s.total, lines: s.lines.map((l: any) => [l.line, l.amount]) },
      stamp: s.status === "REJECTED" ? st("REJECTED", lang) : s.status === "SUBMITTED" ? st("SUBMITTED", lang) : undefined,
      body: subWarrantBody(s, lang),
    };
  },

  /** FP 2.1.5: a purchase order generated from a committed purchase requisition, in its own numbering. */
  async lpo(u, id, lang) {
    const p = await getPurchaseOrder(u, Number(id));
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    const cur = p.currency;
    const items = p.details.items ?? [];
    return {
      objectId: String(p.id), ref: p.ref, date: p.created_at, issuer: [country(lang), nm(p, lang, "unit_")],
      facts: { ref: p.ref, requisition: p.requisition_ref, commitment: p.commitment_ref, supplier: p.supplier_ref, iban: p.supplier_iban, amount: p.amount, advance: p.advance_amount, items: items.map((i: any) => [i.description, i.quantity, i.unitPrice]) },
      stamp: ["CANCELLED", "REFUSED"].includes(p.commitment_status) ? st(p.commitment_status, lang) : undefined,
      body: f => {
        f.fields([
          [{ label: L("supplier"), value: `${p.supplier_name} (${p.supplier_ref})`, strong: true, w: 0.55 }, { label: L("iban"), value: iban(p.supplier_iban), w: 0.45 }],
          [{ label: L("lpo_requisition"), value: p.requisition_ref, mono: true, w: 0.33 }, { label: L("pp_commitment"), value: `${p.commitment_ref} – ${st(p.commitment_status, lang)}`, w: 0.33 }, { label: L("line"), value: `${p.budget_line_id} – ${nm(p, lang, "line_")}`, w: 0.34 }],
          [{ label: L("pp_subject"), value: p.description }],
          [{ label: L("lpo_deliver_to"), value: p.deliver_to ?? "—", w: 0.6 }, { label: L("lpo_deliver_by"), value: p.deliver_by ? when(p.deliver_by, lang, false) : "—", w: 0.4 }],
        ]);
        f.table([{ title: L("lpo_item"), w: 0.5 }, { title: L("lpo_qty"), w: 0.12, align: "end" }, { title: L("lpo_unit_price"), w: 0.19, align: "end" }, { title: L("lpo_total"), w: 0.19, align: "end" }],
          items.map((i: any) => [i.description, String(i.quantity), money(i.unitPrice, cur, lang), money(i.total, cur, lang)]), { total: ["", "", L("lpo_total"), money(p.amount, cur, lang)] });
        f.amount(L("amount"), money(p.amount, cur, lang), amountInWords(p.amount, cur, lang), L("in_words"));
        if (p.advance_amount > 0) f.fields([[{ label: L("lpo_advance"), value: money(p.advance_amount, cur, lang), strong: true }]]);
        f.note(L("lpo_terms"), { size: 9, color: C.ink });
        f.signatures([{ title: L("lpo_ordered_by"), name: person(p, lang), detail: when(p.created_at, lang) }, { title: L("stamp") }]);
      },
    };
  },

  /** FP 10.1.2: the goods receipt note of a receipt against a purchase order. */
  async "goods-receipt"(u, id, lang) { return storeDocForm(u, id, lang, true); },
  /** FP 10.2–10.5: request, issue voucher, transfer and adjustment. */
  async "store-voucher"(u, id, lang) { return storeDocForm(u, id, lang, false); },

  /** FP 4.5.9: the cheques of a print batch, one per page, numbered in sequence. */
  async cheques(u, id, lang) {
    const b = await chequeBatch(u, Number(id));
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    return {
      objectId: String(b.id), ref: b.ref, date: b.printed_at, issuer: [country(lang), nm(b, lang, "account_")],
      facts: { batch: b.ref, account: b.bank_account, cheques: b.cheques.map((q: any) => [q.cheque_no, q.payee, q.amount]) },
      body: f => b.cheques.forEach((q: any, i: number) => {
        if (i > 0) f.newPage();
        f.section(`${L("chq_no")} ${q.cheque_no}`);
        f.fields([
          [{ label: L("chq_date"), value: when(q.issued_at, lang, false), w: 0.3 }, { label: L("chq_account"), value: `${q.bank_account} (${q.bank_code})`, w: 0.4, mono: true }, { label: L("chq_no"), value: String(q.cheque_no), w: 0.3, mono: true, strong: true }],
          [{ label: L("chq_pay"), value: q.payee, strong: true }],
          [{ label: L("chq_address"), value: q.payee_address ?? "—" }],
        ]);
        f.amount(L("amount"), money(q.amount, q.currency, lang), amountInWords(q.amount, q.currency, lang), L("in_words"));
        f.fields([[{ label: L("chq_payment_ref"), value: `${q.payment_order_ref} / ${q.document_ref}`, mono: true, w: 0.6 }, { label: L("chq_payer"), value: q.unit_id, w: 0.4, mono: true }]]);
        f.note(L("chq_stationery"), { size: 8, color: C.ink });
        f.signatures([{ title: L("cda_authorised") }, { title: L("stamp") }]);
      }),
    };
  },

  /** FP 4.5.10: the Cheque Usage report of a print batch. */
  async "cheque-usage"(u, id, lang) {
    const b = await chequeBatch(u, Number(id));
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    const cur = b.cheques[0]?.currency ?? "SYP";
    const total = b.cheques.reduce((t: number, q: any) => t + q.amount, 0);
    return {
      objectId: String(b.id), ref: b.ref, date: b.printed_at, issuer: [country(lang), nm(b, lang, "account_")],
      facts: { batch: b.ref, account: b.bank_account, count: b.cheques.length, total, from: b.cheques[0]?.cheque_no, to: b.cheques[b.cheques.length - 1]?.cheque_no },
      body: f => {
        f.fields([
          [{ label: L("chq_batch"), value: b.ref, mono: true, w: 0.3 }, { label: L("chq_account"), value: `${b.bank_account} – ${nm(b, lang, "account_")}`, w: 0.45 }, { label: L("chq_bank_code"), value: b.bank_code, w: 0.25 }],
          [{ label: L("chq_printer"), value: b.printer, w: 0.3 }, { label: L("chq_printed_by"), value: person(b, lang), w: 0.45 }, { label: L("chq_count"), value: String(b.cheques.length), w: 0.25 }],
        ]);
        f.table([{ title: L("chq_date"), w: 0.1 }, { title: L("chq_no"), w: 0.1 }, { title: L("chq_bank_code"), w: 0.07 }, { title: L("chq_account"), w: 0.12 },
                 { title: L("chq_pay"), w: 0.2 }, { title: L("chq_payment_ref"), w: 0.16 }, { title: L("amount"), w: 0.15, align: "end" }, { title: L("chq_payer"), w: 0.1 }],
          b.cheques.map((q: any) => [when(q.issued_at, lang, false), String(q.cheque_no), q.bank_code, q.bank_account, `${q.payee}${q.payee_address ? ` – ${q.payee_address}` : ""}`, q.payment_order_ref, money(q.amount, q.currency, lang), q.unit_id]),
          { total: ["", "", "", "", "", L("lpo_total"), money(total, cur, lang), ""], size: 7.5 });
        f.signatures([{ title: L("chq_printed_by"), name: person(b, lang), detail: when(b.printed_at, lang) }, { title: L("stamp") }]);
      },
    };
  },

  /** FP 4.5.15: the authorisation to a bank to release cash to a named employee. */
  async "cash-advice"(u, id, lang) {
    const a = await getCashAdvice(u, Number(id));
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    return {
      objectId: String(a.id), ref: a.ref, date: a.advice_date, issuer: [country(lang), label(lang, "cda_authorised")],
      facts: { ref: a.ref, bank: a.bank_name, branch: a.branch_code, releaseDate: a.release_date, collector: a.collector_name, idNo: a.collector_id_no, amount: a.amount, currency: a.currency, paymentOrder: a.payment_order_ref },
      stamp: a.status === "CANCELLED" ? st("CANCELLED", lang) : undefined,
      body: f => {
        f.fields([
          [{ label: L("cda_bank"), value: `${a.bank_name} (${a.branch_code})`, strong: true, w: 0.55 }, { label: L("cda_branch_address"), value: a.branch_address, w: 0.45 }],
          [{ label: L("cda_advice_date"), value: when(a.advice_date, lang, false), w: 0.33 }, { label: L("cda_release_date"), value: when(a.release_date, lang, false), strong: true, w: 0.33 }, { label: L("chq_payment_ref"), value: a.payment_order_ref, mono: true, w: 0.34 }],
          [{ label: L("cda_collector"), value: a.collector_name, strong: true, w: 0.55 }, { label: L("cda_id_no"), value: a.collector_id_no, mono: true, w: 0.45 }],
          [{ label: L("cda_purpose"), value: a.purpose }],
          [{ label: L("cda_agency"), value: nm(a, lang, "unit_") }],
        ]);
        f.amount(L("amount"), money(a.amount, a.currency, lang), amountInWords(a.amount, a.currency, lang), L("in_words"));
        if (a.channel) f.note(L(`cda_channel_${a.channel}` as LabelKey), { size: 9, color: C.navy });
        f.signatures([{ title: L("cda_authorised"), name: a.prepared_by_name }, { title: L("cda_authorised"), name: a.sent_by_name ?? "" }, { title: L("stamp") }]);
      },
    };
  },

  /** FP 4.5.19: the advice of a cancelled payment order, for the spending unit and its ministry. */
  async "po-cancellation"(u, id, lang) {
    const p = await getPaymentOrder(u, Number(id));
    if (p.status !== "CANCELLED") throw badRequest("print.not_cancelled");
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    const reversed = p.ledger.some((l: any) => String(l.journal).startsWith("CAN-"));
    return {
      objectId: String(p.id), ref: p.ref, date: p.cancelled_at, issuer: [country(lang), label(lang, "cda_authorised")],
      facts: { ref: p.ref, request: p.document_ref, amount: p.amount, currency: p.currency, beneficiary: p.beneficiary_name, code: p.cancel_code, reason: p.cancel_reason },
      stamp: st("CANCELLED", lang),
      body: f => {
        f.fields([
          [{ label: L("po_title"), value: p.ref, mono: true, strong: true, w: 0.35 }, { label: L("pc_request"), value: p.document_ref, mono: true, w: 0.35 }, { label: L("pc_cancelled_on"), value: when(p.cancelled_at, lang, false), w: 0.3 }],
          [{ label: L("supplier"), value: p.beneficiary_name, w: 0.55 }, { label: L("iban"), value: iban(p.beneficiary_iban), w: 0.45 }],
          [{ label: L("pc_reason_code"), value: L(`pc_code_${p.cancel_code}` as LabelKey), strong: true, w: 0.55 }, { label: L("pc_reversed"), value: reversed ? L("pc_yes") : L("pc_no"), w: 0.45 }],
          [{ label: L("pc_note"), value: p.cancel_reason ?? "—" }],
        ]);
        f.amount(L("amount"), money(p.amount, p.currency, lang), amountInWords(p.amount, p.currency, lang), L("in_words"));
        f.note(L("pc_next"), { size: 9, color: C.ink });
        f.signatures([{ title: L("cda_authorised") }, { title: L("stamp") }]);
      },
    };
  },

  async "purchase-order"(u, id, lang) {
    const p = await getProcurement(u, Number(id));
    if (p.status !== "AWARDED") throw badRequest("print.not_awarded");
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    const win = p.bids.find((b: any) => b.proposed) ?? p.bids.find((b: any) => b.id === p.proposed_bid_id);
    const supplier = (await db().query("SELECT name, tax_id, iban, ref FROM suppliers WHERE id = $1", [win.supplier_id])).rows[0];
    const orgs = (await db().query("SELECT id, name_en, name_ar, name_fr FROM orgs WHERE id IN ($1, $2)", [p.ministry_id, p.spending_unit_id])).rows;
    const o = (oid: string) => orgs.find((x: any) => x.id === oid);
    const k = p.commitments?.[0];
    const cur = "SYP";
    return {
      objectId: String(p.id), ref: p.ref, date: p.decided_at, issuer: [country(lang), nm(o(p.ministry_id), lang), nm(o(p.spending_unit_id), lang)],
      facts: { ref: p.ref, supplier: supplier.name, iban: supplier.iban, amount: win.amount, line: p.budget_line_id, title: p.title, commitment: k?.ref ?? null },
      body: f => {
        f.fields([
          [{ label: L("pp_subject"), value: p.title, strong: true }],
          [{ label: L("pp_method"), value: pick(METHOD, p.method, lang) }, { label: L("line"), value: `${p.budget_line_id} – ${nm(p.line, lang)}` }],
          [{ label: L("pp_winner"), value: `${supplier.name} (${supplier.ref})`, strong: true, w: 0.5 }, { label: L("iban"), value: iban(supplier.iban), w: 0.5 }],
          ...(k ? [[{ label: L("pp_commitment"), value: `${k.ref} – ${st(k.status, lang)}` }]] : []),
        ]);
        f.amount(L("amount"), money(win.amount, cur, lang), amountInWords(win.amount, cur, lang), L("in_words"));
        f.section(L("pp_bids"));
        f.table([{ title: L("supplier"), w: 0.46 }, { title: L("pp_bid_amount"), w: 0.24, align: "end" }, { title: L("pp_compliant"), w: 0.14, align: "center" }, { title: "", w: 0.16, align: "center" }],
          [...p.bids].sort((a: any, b: any) => a.amount - b.amount).map((b: any) => [`${b.supplier_name} (${b.supplier_ref})`, money(b.amount, cur, lang), b.compliant ? L("pp_yes") : L("pp_no"), b.id === win.id ? L("pp_awarded_mark") : ""]));
        f.note(L("pp_terms"), { size: 9, color: C.ink });
        f.signatures([{ title: L("pp_proposed_by"), name: p.proposed_by_name ?? "" }, { title: L("pp_decided_by"), name: p.decided_by_name ?? "", detail: when(p.decided_at, lang) }, { title: L("stamp") }]);
      },
    };
  },

  async payslip(u, id, lang) {
    const [runId, employeeNo] = id.split(":");
    // an official prints their own payslip of an approved run from the portal; others need payroll access
    let run: any;
    if (u.role === "EMPLOYEE") {
      const own = (await db().query("SELECT employee_no FROM users WHERE id = $1", [u.id])).rows[0]?.employee_no;
      run = (await db().query("SELECT * FROM payroll_runs WHERE id = $1 AND status = 'APPROVED'", [Number(runId)])).rows[0];
      if (!own || own !== employeeNo || !run) throw notFound();
    } else run = await getRun(u, Number(runId)); // permission and the run itself
    const e = (await db().query(
      `SELECT l.employee_no, l.gross::float8 AS gross, l.tax::float8 AS tax, l.net::float8 AS net, l.included, l.exclusion,
              p.full_name_ar, p.position_id, p.national_id, m.name_en, m.name_ar, m.name_fr
         FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no JOIN orgs m ON m.id = p.ministry_id
        WHERE l.run_id = $1 AND l.employee_no = $2`, [run.id, employeeNo])).rows[0];
    if (!e) throw notFound();
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    const cur = "SYP";
    const items = (await db().query(
      `SELECT i.element, i.kind, i.amount::float8 AS amount, e.name_en, e.name_ar, e.name_fr FROM payroll_run_items i LEFT JOIN pay_elements e ON e.code = i.element
        WHERE i.run_id = $1 AND i.employee_no = $2 AND i.kind <> 'EMPLOYER' ORDER BY i.kind DESC, i.element = 'BASIC' DESC, i.element = 'TAX', i.element`, [run.id, e.employee_no])).rows;
    return {
      objectId: `${run.id}:${e.employee_no}`, ref: `${e.employee_no}-${run.period}`, date: run.approved_at ?? run.created_at, issuer: [country(lang), nm(e, lang), lang === "ar" ? "مديرية الشؤون الإدارية – الرواتب" : lang === "fr" ? "Service de la paie" : "Payroll"],
      facts: { run: run.id, period: run.period, employee: e.employee_no, net: e.net, gross: e.gross, tax: e.tax, included: e.included },
      body: f => {
        f.fields([
          [{ label: L("ps_employee"), value: e.full_name_ar, strong: true, w: 0.5 }, { label: L("ps_employee_no"), value: e.employee_no, w: 0.25 }, { label: L("ps_period"), value: run.period, w: 0.25 }],
          [{ label: L("ministry"), value: nm(e, lang) }, { label: L("ps_run"), value: `${run.id} – ${st(run.status, lang)}` }],
        ]);
        // element by element; runs from before the payroll engine show gross and tax, the oldest the net only
        const nameOf = (i: any) => i.element === "BASIC" ? L("ps_basic") : i.element === "TAX" ? L("ps_tax") : (lang === "ar" ? i.name_ar : lang === "fr" ? i.name_fr : i.name_en) ?? i.element;
        if (items.length) f.table([{ title: "", w: 0.6 }, { title: L("amount"), w: 0.4, align: "end" }],
          items.map((i: any) => [nameOf(i), money(i.kind === "DEDUCTION" ? -i.amount : i.amount, cur, lang)]),
          { total: [L("ps_net"), money(e.net, cur, lang)] });
        else if (e.gross !== null) f.table([{ title: "", w: 0.6 }, { title: L("amount"), w: 0.4, align: "end" }],
          [[L("ps_gross"), money(e.gross, cur, lang)], [L("ps_tax"), money(-(e.tax ?? 0), cur, lang)]],
          { total: [L("ps_net"), money(e.net, cur, lang)] });
        f.amount(L("ps_net"), money(e.net, cur, lang), amountInWords(e.net, cur, lang), L("in_words"));
        f.note(e.included ? L("ps_included") : L("ps_excluded", { why: pick(EXCLUSION, e.exclusion, lang) }), { size: 9, color: e.included ? C.teal : C.red });
      },
    };
  },

  async receipt(u, id, lang) {
    const r = (await listReceipts(u)).find((x: any) => x.id === Number(id));
    if (!r) throw notFound();
    const L = (q: LabelKey, x?: any) => label(lang, q, x);
    const cur = "SYP";
    return {
      objectId: String(r.id), ref: r.ref, date: r.issued_at, issuer: [country(lang), L("mof"), nm(r, lang, "office_")],
      facts: { ref: r.ref, amount: r.amount, payer: r.payer_name, code: r.revenue_code, office: r.office_id, verify: r.verify_code },
      stamp: r.status === "CANCELLED" ? L("cancelled") : undefined,
      body: f => {
        f.fields([
          [{ label: L("rc_payer"), value: r.payer_name, strong: true, w: 0.6 }, { label: L("rc_method"), value: pick(METHOD, r.method, lang), w: 0.4 }],
          [{ label: L("rc_code"), value: `${r.revenue_code} – ${nm(r, lang, "code_")}` }],
          [{ label: L("rc_office"), value: nm(r, lang, "office_"), w: 0.6 }, { label: L("rc_account"), value: r.account_id, w: 0.4 }],
        ]);
        f.amount(L("amount"), money(r.amount, cur, lang), amountInWords(r.amount, cur, lang), L("in_words"));
        if (r.central_amount !== null && r.central_amount !== undefined) f.note(L("rc_share", { c: money(r.central_amount, cur, lang), g: money(r.governorate_amount, cur, lang) }));
        if (r.status === "CANCELLED") f.note(`${L("cancelled")}: ${r.cancel_reason ?? ""} – ${when(r.cancelled_at, lang)}`, { size: 9, color: C.red });
        f.signatures([{ title: L("rc_cashier"), name: r.issued_by, detail: when(r.issued_at, lang) }, { title: L("stamp") }]);
      },
    };
  },
};

/* ---------- printing ---------- */
const secret = () => process.env.RECEIPT_SECRET ?? process.env.JWT_SECRET ?? "dev-print-secret";
const sha = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex");
function verifyCode(form: string, ref: string, fingerprint: string) {
  const h = crypto.createHmac("sha256", secret()).update(`${form}|${ref}|${fingerprint}`).digest("hex").slice(0, 10).toUpperCase();
  return `${h.slice(0, 5)}-${h.slice(5)}`;
}

export async function printForm(u: AuthUser, form: string, id: string, langIn: string, base: string) {
  if (!(FORMS as readonly string[]).includes(form)) throw notFound();
  const lang: Lang = (["ar", "en", "fr"] as const).find(l => l === langIn) ?? "ar";
  const b = await builders[form as FormName](u, id, lang);
  const other: Lang = lang === "ar" ? "en" : "ar";
  return renderAndLog(u, form, b, lang, base, label(lang, TITLE[form as FormName]), label(other, TITLE[form as FormName]));
}

/**
 * Renders a built form or report and logs the print: copy number, verification code and QR,
 * printed-by footer, demonstration watermark. Used by the official forms and by the printed
 * reports (payroll register, rejection report, consistency check…).
 */
export async function renderAndLog(u: AuthUser, form: string, b: Built, langIn: string, base: string, title: string, subtitle?: string) {
  const lang: Lang = (["ar", "en", "fr"] as const).find(l => l === langIn) ?? "ar";
  const fingerprint = sha(canonical(b.facts));
  const code = verifyCode(form, b.ref, fingerprint);
  return tx(async c => {
    // one print number at a time per record
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`print:${form}:${b.objectId}`]);
    const copyNo = Number((await c.query("SELECT COALESCE(MAX(copy_no), 0) + 1 AS n FROM print_log WHERE form = $1 AND object_id = $2", [form, b.objectId])).rows[0].n);
    const printer = (await c.query("SELECT username, full_name_ar, full_name_en FROM users WHERE id = $1", [u.id])).rows[0];
    const meta: FormMeta = {
      lang, title, subtitle,
      issuer: b.issuer.filter(Boolean), ref: b.ref, date: when(b.date, lang, false),
      copy: { no: copyNo, label: copyNo === 1 ? label(lang, "original") : label(lang, "copy", { n: copyNo }) },
      labels: { no: label(lang, "no"), date: label(lang, "date") },
      footer: {
        printed: label(lang, "printed", { user: `${(lang === "ar" ? printer.full_name_ar : printer.full_name_en) || printer.username} (${printer.username})`, at: when(new Date(), lang) }),
        verifyLine: label(lang, "verify_line", { code }),
        fingerprint: label(lang, "fingerprint", { fp: fingerprint.slice(0, 32) }),
        page: (n, of) => label(lang, "page", { n, of }),
      },
      verifyUrl: `${base}/#/public?verify=${encodeURIComponent(code)}`,
      watermark: process.env.DEMO_MODE === "1" ? label(lang, "watermark") : undefined,
      stamp: b.stamp ? { text: b.stamp, color: C.red } : undefined,
    };
    const f = new Form(meta);
    b.body(f);
    const pdf = f.save();
    await c.query(
      `INSERT INTO print_log (form, object_id, ref, copy_no, lang, code, fingerprint, facts, pdf_sha256, printed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [form, b.objectId, b.ref, copyNo, lang, code, fingerprint, b.facts, sha(pdf), u.id]);
    await audit(c, { actor: u.username, action: "form.printed", entity: form, entityId: b.objectId, data: { ref: b.ref, copy: copyNo, lang, code } });
    return { pdf, code, copyNo, filename: `${form}-${b.ref.replace(/[^\w.-]+/g, "_")}${copyNo > 1 ? `-copy${copyNo}` : ""}.pdf` };
  });
}

/** The prints of one record, for the screen ("printed 3 times, last by …"). */
export async function printHistory(form: string, objectId: string) {
  return (await db().query(
    `SELECT p.copy_no, p.lang, p.printed_at, u.username FROM print_log p JOIN users u ON u.id = p.printed_by WHERE p.form = $1 AND p.object_id = $2 ORDER BY p.copy_no`, [form, objectId])).rows;
}

/** Public check of a printed form's code: was it issued by the system, for what, and where does the record stand now. */
export async function verifyPrinted(codeIn: string) {
  const code = String(codeIn ?? "").trim().toUpperCase().replace(/[^0-9A-F]/g, "").replace(/^(.{5})(.{5})$/, "$1-$2");
  const rows = (await db().query("SELECT form, ref, copy_no, lang, facts, printed_at FROM print_log WHERE code = $1 ORDER BY copy_no", [code])).rows;
  if (!rows.length) return { valid: false };
  const first = rows[0], last = rows[rows.length - 1];
  const STATUS_SQL: Record<string, string> = {
    "payment-request": "SELECT status FROM documents WHERE ref = $1", "payment-order": "SELECT status FROM payment_orders WHERE ref = $1",
    commitment: "SELECT status FROM commitments WHERE ref = $1", warrant: "SELECT status FROM warrants WHERE ref = $1",
    "sub-warrant": "SELECT status FROM sub_warrants WHERE ref = $1",
    "purchase-order": "SELECT status FROM procurements WHERE ref = $1", lpo: "SELECT k.status FROM purchase_orders p JOIN commitments k ON k.id = p.commitment_id WHERE p.ref = $1", receipt: "SELECT status FROM receipts WHERE ref = $1",
    "fee-document": "SELECT status FROM fee_documents WHERE ref = $1",
    "cash-advice": "SELECT status FROM cash_advices WHERE ref = $1", "po-cancellation": "SELECT status FROM payment_orders WHERE ref = $1",
  };
  const status = STATUS_SQL[first.form] ? (await db().query(STATUS_SQL[first.form], [first.ref])).rows[0]?.status ?? null : null;
  const f = first.facts;
  return {
    valid: true, form: first.form, ref: first.ref, firstPrintedAt: first.printed_at, copies: last.copy_no, status,
    amount: f.amount ?? f.net ?? f.total ?? null, currency: f.currency ?? "SYP",
    party: f.beneficiary ?? f.supplier ?? f.payer ?? f.holder ?? null,
  };
}

/**
 * A list or report as a PDF/A-1b document (RFP 2.1.5: official financial documents and audit-trail
 * exports). Printed and logged like any form: copy number, who printed it and when, and a
 * verification code over the exact rows exported.
 */
export async function exportPdf(u: AuthUser, rows: any[], columns: string[], o: { name: string; title: string; lang: string; base: string }) {
  const lang: Lang = (["ar", "en", "fr"] as const).find(l => l === o.lang) ?? "en";
  const digest = sha(canonical({ columns, rows }));
  const size = columns.length > 9 ? 6 : columns.length > 6 ? 7 : 8;
  const w = 1 / Math.max(columns.length, 1);
  // about how many characters fit in a column at this size
  const fit = Math.max(4, Math.floor((527 * w) / (size * 0.52)));
  let cut = false;
  const short = (v: any) => {
    const s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
    if (s.length <= fit) return s;
    cut = true; return s.slice(0, fit - 1) + "…";
  };
  const body = rows.map(r => columns.map(c => short(r[c])));
  const built: Built = {
    objectId: digest.slice(0, 24), ref: `${o.name}`.slice(0, 60), date: new Date(), issuer: [label(lang, "export_issuer")],
    facts: { export: o.name, rows: rows.length, columns, digest },
    body: f => {
      f.note(label(lang, "export_rows", { n: rows.length, at: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC" }), { size: 8 });
      f.table(columns.map(c => ({ title: short(c), w })), body, { size });
      if (cut) f.note(label(lang, "export_truncated"), { size: 7 });
    },
  };
  return renderAndLog(u, "export", built, lang, o.base, o.title);
}

/** FP 1.5.5: the sub-warrants prepared together, printed in one document, one per page. */
export async function printSubWarrantBatch(u: AuthUser, batch: string, langIn: string, base: string) {
  const lang: Lang = (["ar", "en", "fr"] as const).find(l => l === langIn) ?? "ar";
  const all = (await listSubWarrants(u)).filter((x: any) => x.batch_ref === batch);
  if (!all.length) throw notFound();
  const total = all.reduce((t: number, s: any) => t + s.total, 0);
  const built: Built = {
    objectId: batch, ref: batch, date: all[0].created_at, issuer: [country(lang), nm(all[0], lang, "issuer_")],
    facts: { batch, subWarrants: all.map((s: any) => [s.ref, s.recipient_id, s.total]), total },
    body: f => all.forEach((s: any, i: number) => {
      if (i > 0) f.newPage();
      f.section(`${s.ref} – ${nm(s, lang, "recipient_")}`);
      subWarrantBody(s, lang)(f);
    }),
  };
  const other: Lang = lang === "ar" ? "en" : "ar";
  return renderAndLog(u, "sub-warrant-batch", built, lang, base, label(lang, "sw_title"), label(other, "sw_title"));
}
