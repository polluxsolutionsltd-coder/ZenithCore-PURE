/**
 * FP 9.5.7, 9.5.8, 9.2.6, 9.4.4: asset transactions, requested and approved by the ministry (signed).
 *
 *   PARTIAL_DISPOSAL  part of an asset (a quantity) disposed of: its share of gross and depreciation leaves
 *                     the register and the ledger; proceeds, expenses and to whom are recorded
 *   RETIRE            taken out of service, whole or part (a part becomes its own record); not depreciated
 *                     while retired (the next run catches up after reinstatement)
 *   REINSTATE         a retired asset back in service, whole or part
 *   TRANSFER          to another ministry, whole or part (a part becomes its own record in the other ministry)
 *   MERGE             another asset of the same class, ministry and unit merged into this one
 *   REVALUE           to a new value at a valuation date (elimination of accumulated depreciation); the rest of
 *                     the life is depreciated from the new value; the difference goes to the revaluation
 *                     memorandum in NET:FIXED-ASSETS
 *   RECLASSIFY        to another class: gross and depreciation move between the class accounts
 *   ADJUST_DEP        accumulated depreciation corrected up or down (FP 9.2.6)
 *   REVERSAL          of a disposal (whole or part) or a transfer (whole or part)
 *
 * The stores officer of the asset's ministry requests (the accountant may request revaluations,
 * reclassifications and adjustments); the ministry's approver decides. Nothing changes before approval.
 */
import { db, tx, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { notify } from "../notifications/notifications.service.js";
import { signDecision } from "../esign/esign.service.js";
import {
  assetRule, asDate, ensureAccounts, money, nextTag, periodClosed, postAssetLines as post, READERS, resetBasis, thisMonth, todayIso as today, txnRef, valuesOf,
} from "./assets.service.js";

export const KINDS = ["PARTIAL_DISPOSAL", "RETIRE", "REINSTATE", "TRANSFER", "MERGE", "REVALUE", "RECLASSIFY", "ADJUST_DEP", "REVERSAL"] as const;
type Kind = typeof KINDS[number];
const ACCOUNTANT_KINDS: Kind[] = ["REVALUE", "RECLASSIFY", "ADJUST_DEP"];
const qty3 = (n: any) => Math.round(Number(n) * 1000) / 1000;
const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));

/* ---------------- request ---------------- */

export async function requestTxn(u: AuthUser, assetId: number, b: any) {
  const kind = String(b?.kind ?? "") as Kind;
  if (!KINDS.includes(kind)) throw badRequest("asset.bad_transaction");
  const reason = String(b?.reason ?? "").trim();
  if (reason.length < 10) throw badRequest("asset.reason_required");
  return tx(async c => {
    const a = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [assetId])).rows[0];
    if (!a) throw notFound();
    const isOfficer = u.role === "STORES_OFFICER";
    const params: any = { approverOrg: a.ministry_id };
    let target: any = null;
    if (kind === "REVERSAL") {
      target = (await c.query("SELECT * FROM asset_transactions WHERE id = $1 AND asset_id = $2", [Number(b?.transactionId), assetId])).rows[0];
      if (!target) throw badRequest("asset.unknown_transaction");
      // a transfer is reversed at the request of the ministry that made it
      params.approverOrg = target.params?.approverOrg ?? a.ministry_id;
      params.transactionId = target.id; params.transactionRef = target.ref;
    }
    const owner = isOfficer && (u.orgId === a.ministry_id || (kind === "REVERSAL" && u.orgId === params.approverOrg));
    if (!(owner || (u.role === "ACCOUNTANT" && ACCOUNTANT_KINDS.includes(kind)))) throw forbidden();
    if ((await c.query("SELECT 1 FROM asset_transactions WHERE asset_id = $1 AND status = 'REQUESTED'", [assetId])).rows[0] || a.status === "DISPOSAL_REQUESTED") throw conflict("asset.request_open");
    const v = await valuesOf(c, assetId);
    const needQty = (allowWhole: boolean) => {
      if (b?.quantity === undefined || b?.quantity === null || b?.quantity === "") { if (allowWhole) return null; throw badRequest("asset.invalid_quantity"); }
      const q = qty3(b.quantity);
      if (!(q > 0) || q > v.qty || (!allowWhole && q >= v.qty)) throw badRequest("asset.invalid_quantity", { max: v.qty });
      return q >= v.qty ? null : q;
    };
    switch (kind) {
      case "PARTIAL_DISPOSAL": {
        if (a.status !== "ACTIVE") throw conflict("asset.not_active");
        params.quantity = needQty(false);
        const num = (x: any) => x === undefined || x === null || x === "" ? 0 : Number(x);
        params.proceeds = num(b.proceeds); params.expenses = num(b.expenses); params.disposedTo = b.disposedTo ? String(b.disposedTo).trim().slice(0, 200) : null;
        if (!(params.proceeds >= 0) || !(params.expenses >= 0)) throw badRequest("asset.invalid_proceeds");
        break;
      }
      case "RETIRE": if (a.status !== "ACTIVE") throw conflict("asset.not_active"); params.quantity = needQty(true); break;
      case "REINSTATE": if (a.status !== "RETIRED") throw conflict("asset.not_retired"); params.quantity = needQty(true); break;
      case "TRANSFER": {
        if (a.status !== "ACTIVE") throw conflict("asset.not_active");
        const to = (await c.query("SELECT id FROM orgs WHERE id = $1 AND kind = 'MINISTRY'", [b?.toMinistry])).rows[0];
        if (!to || to.id === a.ministry_id) throw badRequest("asset.bad_destination");
        params.to = to.id; params.from = a.ministry_id; params.quantity = needQty(true);
        break;
      }
      case "MERGE": {
        if (a.status !== "ACTIVE") throw conflict("asset.not_active");
        const o = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [Number(b?.otherAssetId)])).rows[0];
        if (!o || o.id === a.id || o.ministry_id !== a.ministry_id) throw badRequest("asset.bad_merge");
        if (o.status !== "ACTIVE" || o.class !== a.class || o.unit !== a.unit || o.memorandum !== a.memorandum) throw badRequest("asset.bad_merge");
        if ((await c.query("SELECT 1 FROM asset_transactions WHERE asset_id = $1 AND status = 'REQUESTED'", [o.id])).rows[0]) throw conflict("asset.request_open");
        params.otherAssetId = o.id; params.otherTag = o.tag;
        break;
      }
      case "REVALUE": {
        if (!["ACTIVE", "RETIRED"].includes(a.status)) throw conflict("asset.not_active");
        const value = Number(b?.value);
        if (!(value > 0) || Math.round(value * 100) !== value * 100) throw badRequest("asset.invalid_value");
        const date = b?.valuationDate || today();
        if (!isDate(date) || date > today()) throw badRequest("asset.invalid_date");
        params.value = value; params.valuationDate = date; params.valuer = b?.valuer ? String(b.valuer).trim().slice(0, 200) : null;
        break;
      }
      case "RECLASSIFY": {
        if (!["ACTIVE", "RETIRED"].includes(a.status)) throw conflict("asset.not_active");
        const rule = await assetRule(c);
        if (!rule.classes.some(k => k.code === b?.class) || b.class === a.class) throw badRequest("asset.unknown_class");
        params.from = a.class; params.to = b.class;
        break;
      }
      case "ADJUST_DEP": {
        if (!["ACTIVE", "RETIRED"].includes(a.status) || a.memorandum) throw conflict("asset.not_active");
        const amt = Number(b?.amount);
        if (!amt || Math.round(amt * 100) !== amt * 100 || v.acc + amt < 0 || v.acc + amt > v.gross) throw badRequest("asset.invalid_adjustment", { min: -v.acc, max: money(v.gross - v.acc) });
        params.amount = amt;
        break;
      }
      case "REVERSAL": {
        if (target.status !== "APPROVED" || target.reversed_by || !["DISPOSAL", "PARTIAL_DISPOSAL", "TRANSFER"].includes(target.kind)) throw conflict("asset.not_reversible");
        const later = (await c.query("SELECT 1 FROM asset_transactions WHERE asset_id = $1 AND status = 'APPROVED' AND id > $2 AND kind <> 'REVERSAL'", [assetId, target.id])).rows[0];
        if (later) throw conflict("asset.not_latest");
        if (target.kind === "DISPOSAL" && a.status !== "DISPOSED") throw conflict("asset.not_reversible");
        if (target.kind === "TRANSFER" && target.related_asset_id) {
          const part = (await c.query("SELECT status FROM assets WHERE id = $1", [target.related_asset_id])).rows[0];
          const moved = (await c.query("SELECT 1 FROM asset_transactions WHERE asset_id = $1 AND status IN ('APPROVED','REQUESTED')", [target.related_asset_id])).rows[0];
          if (part.status !== "ACTIVE" || moved) throw conflict("asset.not_reversible");
        }
        if (target.kind === "TRANSFER" && !target.related_asset_id && (a.ministry_id !== target.params.to || a.status !== "ACTIVE")) throw conflict("asset.not_reversible");
        break;
      }
    }
    const ref = await txnRef(c);
    const r = (await c.query("INSERT INTO asset_transactions (ref, asset_id, kind, status, params, reason, requested_by) VALUES ($1,$2,$3,'REQUESTED',$4,$5,$6) RETURNING id, ref, kind, status",
      [ref, assetId, kind, JSON.stringify(params), reason, u.id])).rows[0];
    await audit(c, { actor: u.username, action: "asset.transaction_requested", entity: "asset", entityId: assetId, data: { ref, kind, params } });
    await notify(c, { role: "MINISTRY_APPROVER", orgId: params.approverOrg, key: "asset.transaction_awaiting", params: { tag: a.tag, ref, kind } });
    return r;
  });
}

/* ---------------- decision ---------------- */

export async function decideTxn(u: AuthUser, id: number, b: { decision?: string; reason?: string }) {
  if (u.role !== "MINISTRY_APPROVER") throw forbidden();
  if (!["approve", "reject"].includes(b?.decision ?? "")) throw badRequest("asset.invalid_decision");
  return tx(async c => {
    const t = (await c.query("SELECT * FROM asset_transactions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!t || u.orgId !== t.params.approverOrg) throw notFound();
    if (t.status !== "REQUESTED") throw conflict("asset.not_requested");
    const a = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [t.asset_id])).rows[0];
    if (b.decision === "reject") {
      const reason = (b.reason ?? "").trim();
      if (reason.length < 10) throw badRequest("asset.reason_required");
      await c.query("UPDATE asset_transactions SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1", [id, u.id, reason]);
      await audit(c, { actor: u.username, action: "asset.transaction_rejected", entity: "asset", entityId: a.id, data: { ref: t.ref, reason } });
      await notify(c, { userId: t.requested_by, key: "asset.transaction_rejected", params: { tag: a.tag, ref: t.ref } });
      return { id, status: "REJECTED" };
    }
    if (!a.memorandum && await periodClosed(c, thisMonth())) throw conflict("ledger.period_closed", { period: thisMonth() });
    const before = await valuesOf(c, a.id);
    const sig = await signDecision(c, u.id, { type: "asset_transaction", ref: t.ref, kind: t.kind, assetId: a.id, tag: a.tag, params: t.params, gross: before.gross.toFixed(2), accumulated: before.acc.toFixed(2) });
    await c.query("UPDATE asset_transactions SET status = 'APPROVED', decided_by = $2, decided_at = now(), signature = $3, signed_payload = $4, effective_date = $5 WHERE id = $1",
      [id, u.id, sig.signature, sig.payload, today()]);
    const result = await apply(c, t, a, before, u);
    await audit(c, { actor: u.username, action: "asset.transaction_approved", entity: "asset", entityId: a.id, data: { ref: t.ref, kind: t.kind, ...result, signature: sig.fingerprint } });
    await notify(c, { userId: t.requested_by, key: "asset.transaction_approved", params: { tag: a.tag, ref: t.ref } });
    return { id, status: "APPROVED", ...result };
  });
}

const setDeltas = (c: Db, id: number, g: number, acc: number, q: number, extra: Record<string, any> = {}) =>
  c.query(`UPDATE asset_transactions SET gross_delta = $2, acc_delta = $3, qty_delta = $4${Object.keys(extra).map((k, i) => `, ${k} = $${i + 5}`).join("")} WHERE id = $1`,
    [id, money(g), money(acc), qty3(q), ...Object.values(extra)]);

/** Splits a quantity off an asset into a new record with its share of the values (no ledger change: same class). */
async function split(c: Db, a: any, t: any, q: number, before: { gross: number; acc: number; qty: number }, by: AuthUser) {
  const f = q / before.qty;
  const g = money(before.gross * f), acc = money(before.acc * f);
  const tag = await nextTag(c);
  const child = (await c.query(
    `INSERT INTO assets (tag, class, description, ministry_id, unit_id, location, custodian, cost, acquired_on, life_years, opening_depreciation, depreciated_to, source, document_id, created_by,
                         quantity, unit, model, serial_no, condition, governorate, po_ref, po_line, invoice_ref, invoice_line, supplier_id, supplier_name, method, rb_rate,
                         dep_basis, dep_months, insurer, policy_no, memorandum, parent_id, split_on, template_code, last_valuation_date)
     SELECT $2, class, description, ministry_id, unit_id, location, custodian, $3, acquired_on, life_years, $4, depreciated_to, 'SPLIT', document_id, $5,
            $6, unit, model, NULL, condition, governorate, po_ref, po_line, invoice_ref, invoice_line, supplier_id, supplier_name, method, rb_rate,
            CASE WHEN dep_basis IS NULL THEN NULL ELSE round(dep_basis * $7, 2) END, dep_months, insurer, policy_no, memorandum, id, $8, template_code, last_valuation_date
       FROM assets WHERE id = $1 RETURNING id, tag`, [a.id, tag, g, acc, by.id, q, f, today()])).rows[0];
  if (a.dep_basis !== null) await c.query("UPDATE assets SET dep_basis = round(dep_basis * $2, 2) WHERE id = $1", [a.id, 1 - f]);
  await setDeltas(c, t.id, -g, -acc, -q, { related_asset_id: child.id });
  await audit(c, { actor: by.username, action: "asset.split", entity: "asset", entityId: a.id, data: { ref: t.ref, part: child.tag, quantity: q, gross: g, accumulated: acc } });
  return child;
}

async function apply(c: Db, t: any, a: any, before: { gross: number; acc: number; qty: number; nbv: number }, u: AuthUser): Promise<Record<string, any>> {
  const p = t.params;
  const memo = a.memorandum;
  const journal = `${t.ref}`;
  const vd = today();
  switch (t.kind as Kind) {
    case "PARTIAL_DISPOSAL": {
      const q = Number(p.quantity);
      if (!(q > 0 && q < before.qty)) throw conflict("asset.invalid_quantity", { max: before.qty });
      const f = q / before.qty;
      const g = money(before.gross * f), acc = money(before.acc * f);
      await setDeltas(c, t.id, -g, -acc, -q, memo ? {} : { journal });
      if (!memo) await post(c, journal, a.tag, vd, `Part of asset disposed: ${a.description}`, [[`ACD:${a.class}`, acc, 0], ["NET:FIXED-ASSETS", money(g - acc), 0], [`FA:${a.class}`, 0, g]]);
      if (a.dep_basis !== null) await c.query("UPDATE assets SET dep_basis = round(dep_basis * $2, 2) WHERE id = $1", [a.id, 1 - f]);
      return { gross: g, accumulated: acc, nbv: money(g - acc) };
    }
    case "RETIRE":
    case "REINSTATE": {
      const status = t.kind === "RETIRE" ? "RETIRED" : "ACTIVE";
      if (p.quantity && Number(p.quantity) < before.qty) {
        const child = await split(c, a, t, Number(p.quantity), before, u);
        await c.query("UPDATE assets SET status = $2 WHERE id = $1", [child.id, status]);
        return { part: child.tag, status };
      }
      await c.query("UPDATE assets SET status = $2 WHERE id = $1", [a.id, status]);
      return { status };
    }
    case "TRANSFER": {
      let moved = a;
      if (p.quantity && Number(p.quantity) < before.qty) moved = await split(c, a, t, Number(p.quantity), before, u);
      const prev = (await c.query("SELECT transferred_from, transfer_date FROM assets WHERE id = $1", [moved.id])).rows[0];
      await c.query("UPDATE asset_transactions SET params = params || $2 WHERE id = $1", [t.id, JSON.stringify({ prevFrom: prev.transferred_from, prevDate: asDate(prev.transfer_date) })]);
      await c.query("UPDATE assets SET ministry_id = $2, unit_id = NULL, transferred_from = $3, transfer_date = $4 WHERE id = $1", [moved.id, p.to, p.from, vd]);
      await notify(c, { role: "STORES_OFFICER", orgId: p.to, key: "asset.transferred_in", params: { tag: moved.tag, from: p.from } });
      return { transferred: moved.tag, to: p.to };
    }
    case "MERGE": {
      const o = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [p.otherAssetId])).rows[0];
      if (!o || o.status !== "ACTIVE" || o.ministry_id !== a.ministry_id || o.class !== a.class) throw conflict("asset.bad_merge");
      const ov = await valuesOf(c, o.id);
      await setDeltas(c, t.id, ov.gross, ov.acc, ov.qty, { related_asset_id: o.id });
      await c.query(`INSERT INTO asset_transactions (ref, asset_id, kind, status, params, reason, effective_date, gross_delta, acc_delta, qty_delta, related_asset_id, parent_txn_id, requested_by, decided_by, decided_at)
                     VALUES ($1,$2,'MERGED_INTO','APPROVED',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())`,
        [await txnRef(c), o.id, JSON.stringify({ into: a.tag, approverOrg: a.ministry_id }), t.reason, vd, -ov.gross, -ov.acc, -ov.qty, a.id, t.id, t.requested_by, u.id]);
      await c.query("UPDATE assets SET status = 'MERGED', merged_into = $2, closed_on = $3 WHERE id = $1", [o.id, a.id, vd]);
      // the merged asset's own depreciation month is the later of the two
      if (o.depreciated_to > a.depreciated_to) await c.query("UPDATE assets SET depreciated_to = $2 WHERE id = $1", [a.id, o.depreciated_to]);
      await resetBasis(c, a.id);
      return { merged: o.tag, gross: ov.gross, accumulated: ov.acc };
    }
    case "REVALUE": {
      const value = Number(p.value);
      const dg = money(value - before.gross), dacc = -before.acc;
      await setDeltas(c, t.id, dg, dacc, 0, memo ? {} : { journal });
      // elimination method: accumulated depreciation removed, gross set to the new value; the difference in NET
      if (!memo) {
        await ensureAccounts(c, { code: a.class });
        await post(c, journal, a.tag, vd, `Asset revalued: ${a.description}`, [[`ACD:${a.class}`, before.acc, 0], [`FA:${a.class}`, dg, 0], ["NET:FIXED-ASSETS", 0, money(before.acc + dg)]]);
      }
      await c.query("UPDATE assets SET last_valuation_date = $2 WHERE id = $1", [a.id, p.valuationDate]);
      await resetBasis(c, a.id);
      return { previous: before.nbv, value, surplus: money(value - before.nbv) };
    }
    case "RECLASSIFY": {
      if (!memo) {
        const rule = await assetRule(c);
        const k = rule.classes.find(x => x.code === p.to);
        await ensureAccounts(c, k ?? { code: p.to });
        await post(c, journal, a.tag, vd, `Asset reclassified ${p.from} → ${p.to}: ${a.description}`,
          [[`FA:${p.to}`, before.gross, 0], [`FA:${p.from}`, 0, before.gross], [`ACD:${p.from}`, before.acc, 0], [`ACD:${p.to}`, 0, before.acc]]);
        await c.query("UPDATE asset_transactions SET journal = $2 WHERE id = $1", [t.id, journal]);
      }
      await c.query("UPDATE assets SET class = $2 WHERE id = $1", [a.id, p.to]);
      return { from: p.from, to: p.to };
    }
    case "ADJUST_DEP": {
      const amt = Number(p.amount);
      if (before.acc + amt < 0 || before.acc + amt > before.gross) throw conflict("asset.invalid_adjustment");
      await setDeltas(c, t.id, 0, amt, 0, { journal });
      await post(c, journal, a.tag, vd, `Depreciation adjusted: ${a.description}`, [["NET:FIXED-ASSETS", amt, 0], [`ACD:${a.class}`, 0, amt]]);
      await resetBasis(c, a.id);
      return { amount: amt };
    }
    case "REVERSAL": {
      const target = (await c.query("SELECT * FROM asset_transactions WHERE id = $1 FOR UPDATE", [p.transactionId])).rows[0];
      if (target.reversed_by) throw conflict("asset.not_reversible");
      await c.query("UPDATE asset_transactions SET reversed_by = $2 WHERE id = $1", [target.id, t.id]);
      await c.query("UPDATE asset_transactions SET reverses_id = $2 WHERE id = $1", [t.id, target.id]);
      const tp = target.params;
      if (target.kind === "DISPOSAL") {
        await c.query(`UPDATE assets SET status = 'ACTIVE', disposed_on = NULL, disposed_by = NULL, disposal_signature = NULL, disposal_payload = NULL, disposal_reason = NULL,
                       disposal_proceeds = NULL, disposal_expenses = NULL, disposed_to = NULL, disposal_requested_by = NULL WHERE id = $1`, [a.id]);
        if (target.journal) await post(c, journal, a.tag, vd, `Disposal reversed (${target.ref}): ${a.description}`, [[`FA:${a.class}`, tp.gross, 0], [`ACD:${a.class}`, 0, tp.accumulated], ["NET:FIXED-ASSETS", 0, tp.nbv]]);
        await c.query("UPDATE asset_transactions SET journal = $2 WHERE id = $1", [t.id, target.journal ? journal : null]);
        return { reversed: target.ref, status: "ACTIVE" };
      }
      if (target.kind === "PARTIAL_DISPOSAL") {
        const g = -Number(target.gross_delta), acc = -Number(target.acc_delta), q = -Number(target.qty_delta);
        await setDeltas(c, t.id, g, acc, q, target.journal ? { journal } : {});
        if (target.journal) await post(c, journal, a.tag, vd, `Part disposal reversed (${target.ref}): ${a.description}`, [[`FA:${a.class}`, g, 0], [`ACD:${a.class}`, 0, acc], ["NET:FIXED-ASSETS", 0, money(g - acc)]]);
        await resetBasis(c, a.id);
        return { reversed: target.ref, gross: g, accumulated: acc };
      }
      // a transfer: a whole asset goes back; a part goes back into the asset it came from
      if (!target.related_asset_id) {
        await c.query("UPDATE assets SET ministry_id = $2, transferred_from = $3, transfer_date = $4 WHERE id = $1", [a.id, tp.from, tp.prevFrom ?? null, tp.prevDate ?? null]);
        return { reversed: target.ref, ministry: tp.from };
      }
      const part = (await c.query("SELECT * FROM assets WHERE id = $1 FOR UPDATE", [target.related_asset_id])).rows[0];
      const pv = await valuesOf(c, part.id);
      await setDeltas(c, t.id, pv.gross, pv.acc, pv.qty, { related_asset_id: part.id });
      await c.query(`INSERT INTO asset_transactions (ref, asset_id, kind, status, params, reason, effective_date, gross_delta, acc_delta, qty_delta, related_asset_id, parent_txn_id, requested_by, decided_by, decided_at)
                     VALUES ($1,$2,'MERGED_INTO','APPROVED',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())`,
        [await txnRef(c), part.id, JSON.stringify({ into: a.tag, reversal: t.ref, approverOrg: tp.approverOrg }), t.reason, vd, -pv.gross, -pv.acc, -pv.qty, a.id, t.id, t.requested_by, u.id]);
      await c.query("UPDATE assets SET status = 'MERGED', merged_into = $2, closed_on = $3 WHERE id = $1", [part.id, a.id, vd]);
      await resetBasis(c, a.id);
      return { reversed: target.ref, returned: part.tag };
    }
  }
  return {};
}

/* ---------------- lists ---------------- */

/** Requests awaiting the user's decision, or the history (with filters). */
export async function listTxns(u: AuthUser, q: { status?: string; kind?: string; from?: string; to?: string }) {
  if (!READERS.includes(u.role)) throw forbidden();
  const m = ["STORES_OFFICER", "MINISTRY_APPROVER"].includes(u.role) ? u.orgId : null;
  return (await db().query(
    `SELECT t.id, t.ref, t.kind, t.status, t.params, t.reason, t.effective_date, t.gross_delta::float8 AS gross_delta, t.acc_delta::float8 AS acc_delta, t.qty_delta::float8 AS qty_delta,
            a.id AS asset_id, a.tag, a.description, a.ministry_id, r.tag AS related_tag, t.reversed_by IS NOT NULL AS reversed, ru.username AS requested_by, t.requested_at,
            du.username AS decided_by, t.decided_at, t.signature IS NOT NULL AS signed
       FROM asset_transactions t JOIN assets a ON a.id = t.asset_id JOIN users ru ON ru.id = t.requested_by LEFT JOIN users du ON du.id = t.decided_by LEFT JOIN assets r ON r.id = t.related_asset_id
      WHERE ($1::text IS NULL OR a.ministry_id = $1 OR t.params->>'approverOrg' = $1)
        AND ($2::text IS NULL OR t.status = $2) AND ($3::text IS NULL OR t.kind = $3)
        AND ($4::date IS NULL OR COALESCE(t.effective_date, t.requested_at::date) >= $4) AND ($5::date IS NULL OR COALESCE(t.effective_date, t.requested_at::date) <= $5)
      ORDER BY t.id DESC LIMIT 500`,
    [m, q.status || null, q.kind || null, isDate(q.from) ? q.from : null, isDate(q.to) ? q.to : null])).rows
    .map((t: any) => ({ ...t, effective_date: asDate(t.effective_date), canDecide: t.status === "REQUESTED" && u.role === "MINISTRY_APPROVER" && u.orgId === t.params?.approverOrg }));
}
