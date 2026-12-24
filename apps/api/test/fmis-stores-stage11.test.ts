/**
 * Stage 11 – stores and inventory (FP 10): receipts against purchase orders (goods receipt note), requests,
 * issues, transfers and adjustments, each submitted, reviewed, approved and finalised by the holders of the
 * store duties before stock moves; automatic entry from purchasing; stores reports.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const items = async () => (await (await app.as("stores.health")).get("/api/stock/items")).body;
const item = async (code: string) => (await items()).find((i: any) => i.code === code);
const STEPS: Record<string, string[]> = {
  RECEIPT: ["stores.review.health", "asst.health", "dep.health"], REQUEST: ["stores.review.health", "asst.health", "dep.health"],
  ISSUE: ["stores.review.health", "asst.health", "proc.health"], TRANSFER: ["stores.review.health", "asst.health", "proc.health"],
  ADJUSTMENT: ["chief.stores.health", "proc.health", "fc.health"],
};
async function through(id: number, kind: string) {
  let last: any;
  for (const who of STEPS[kind]) {
    last = await (await app.as(who)).post(`/api/stock/docs/${id}/act`, { decision: "done" });
    assert.equal(last.status, 200, `${who}: ${JSON.stringify(last.body)}`);
  }
  assert.equal(last.body.status, "FINALIZED");
}
let po: any;

test("FP 10.1: receipt against an approved purchase order; automatic entry from purchasing; goods receipt note", async () => {
  // a purchase order for gloves (item master code 42132203) on a medicines line: the Ministry's criteria open a draft receipt
  const su = await app.as("su.health");
  const r = await su.post("/api/requisitions", { kind: "PURCHASE", budgetLineId: "0203-01-2221", supplierId: 1, description: "Gloves for the emergency ward",
    items: [{ description: "Examination gloves, box of 100", quantity: 40, unitPrice: 20_000, itemCode: "42132203" }, { description: "Delivery charge", quantity: 1, unitPrice: 50_000 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  po = r.body.purchaseOrder;
  // the purchase order is approved when the financial controller grants the visa on its commitment
  const k = (await su.get("/api/commitments")).body.find((x: any) => x.description?.startsWith(r.body.ref));
  if (k?.status === "PENDING_VISA") assert.equal((await (await app.as("fc.health")).post(`/api/commitments/${k.id}/visa`, { decision: "grant" })).status, 200);
  const st = await app.as("stores.health");
  const drafts = (await st.get("/api/stock/docs?kind=RECEIPT&status=DRAFT")).body;
  const auto = drafts.find((d: any) => d.po_ref === po.ref);
  assert.ok(auto?.auto, "opened automatically from purchasing");
  const open = (await st.get("/api/stock/purchase-orders")).body.find((p: any) => p.ref === po.ref);
  assert.equal(open.items[0].ordered, 40);
  // receipts must be against an approved purchase order
  const gloves = await item("MED-GLV-100");
  assert.equal((await st.post("/api/stock/docs", { kind: "RECEIPT", lines: [{ itemId: gloves.id, qty: 1 }] })).body.error, "stock.po_required");
  // the delivery is 30 boxes: the store officer corrects the draft and submits it once the delivery note is final
  assert.equal((await st.post(`/api/stock/docs/${auto.id}/submit`)).body.error, "stock.delivery_note_required");
  assert.equal((await st.post(`/api/stock/docs/${auto.id}`, { lines: [{ itemId: gloves.id, poLine: 1, qty: 41 }] })).body.error, "stock.over_ordered");
  assert.equal((await st.post(`/api/stock/docs/${auto.id}`, { deliveryNote: "DN-7781 (final)", lines: [{ itemId: gloves.id, poLine: 1, qty: 30 }] })).status, 200);
  assert.equal((await st.post(`/api/stock/docs/${auto.id}/submit`)).body.status, "SUBMITTED");
  const before = (await item("MED-GLV-100")).qty;
  // the steps in order, by the duty holders; nothing moves before the last
  assert.equal((await (await app.as("asst.health")).post(`/api/stock/docs/${auto.id}/act`, { decision: "done" })).status, 403, "approval before review");
  assert.equal((await st.post(`/api/stock/docs/${auto.id}/act`, { decision: "done" })).status, 403, "the author does not review");
  await (await app.as("stores.review.health")).post(`/api/stock/docs/${auto.id}/act`, { decision: "done" });
  await (await app.as("asst.health")).post(`/api/stock/docs/${auto.id}/act`, { decision: "done" });
  assert.equal((await item("MED-GLV-100")).qty, before);
  const fin = await (await app.as("dep.health")).post(`/api/stock/docs/${auto.id}/act`, { decision: "done" });
  assert.equal(fin.body.status, "FINALIZED", JSON.stringify(fin.body));
  assert.equal((await item("MED-GLV-100")).qty, before + 30);
  const d = (await st.get(`/api/stock/docs/${auto.id}`)).body;
  assert.deepEqual(d.steps.map((s: any) => s.step), ["SUBMIT", "REVIEW", "APPROVE", "FINALIZE"]);
  assert.ok(d.steps.every((s: any) => s.signed));
  assert.equal(d.po.items[0].received, 30);
  assert.equal(d.po.items[0].remaining, 10);
  const moves = (await st.get(`/api/stock/items/${gloves.id}/moves`)).body.moves;
  assert.equal(moves.at(-1).po_ref, po.ref);
  // the goods receipt note prints with its verification code
  const pdf = await fetch(`${app.base}/api/print/goods-receipt/${auto.id}?lang=ar`, { headers: { authorization: `Bearer ${(await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "stores.health", password: "pw" }) })).json()).token}` } });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
});

test("FP 10.2–10.3: a unit's request, then the issue against it", async () => {
  const su = await app.as("su.health");
  const ins = await item("MED-INS-10");
  const rq = await su.post("/api/stock/docs", { kind: "REQUEST", note: "Endocrinology ward, monthly needs", lines: [{ itemId: ins.id, qty: 120 }], submit: true });
  assert.equal(rq.status, 200, JSON.stringify(rq.body));
  assert.equal(rq.body.status, "SUBMITTED");
  // returned for correction, corrected, resubmitted
  const ret = await (await app.as("stores.review.health")).post(`/api/stock/docs/${rq.body.id}/act`, { decision: "return", note: "Give the quantity for this month only" });
  assert.equal(ret.body.status, "DRAFT");
  await su.post(`/api/stock/docs/${rq.body.id}`, { lines: [{ itemId: ins.id, qty: 100 }] });
  await su.post(`/api/stock/docs/${rq.body.id}/submit`);
  await through(rq.body.id, "REQUEST");
  const st = await app.as("stores.health");
  const before = (await item("MED-INS-10")).qty;
  // the issue can't exceed what was requested
  assert.equal((await st.post("/api/stock/docs", { kind: "ISSUE", requestId: rq.body.id, lines: [{ itemId: ins.id, qty: 101 }] })).body.error, "stock.over_requested");
  const iv = await st.post("/api/stock/docs", { kind: "ISSUE", requestId: rq.body.id, lines: [{ itemId: ins.id, qty: 100 }], submit: true });
  assert.equal(iv.status, 200, JSON.stringify(iv.body));
  await through(iv.body.id, "ISSUE");
  assert.equal((await item("MED-INS-10")).qty, before - 100);
  const r = (await st.get(`/api/stock/docs/${rq.body.id}`)).body;
  assert.equal(r.remaining[ins.id], 0);
  // a spending unit only sees its own requests
  assert.equal((await (await app.as("su.education")).get(`/api/stock/docs/${rq.body.id}`)).status, 404);
});

test("FP 10.4–10.5: transfer between stores and an adjustment after a count", async () => {
  const st = await app.as("stores.health");
  const stores = (await st.get("/api/stock/stores")).body;
  const main = stores.find((s: any) => s.code === "MAIN"), pharm = stores.find((s: any) => s.code === "PHARM");
  const syr = await item("MED-SYR-5");
  const tr = await st.post("/api/stock/docs", { kind: "TRANSFER", storeId: main.id, toStoreId: pharm.id, lines: [{ itemId: syr.id, qty: 1_000 }], submit: true });
  assert.equal(tr.status, 200, JSON.stringify(tr.body));
  await through(tr.body.id, "TRANSFER");
  const after = await item("MED-SYR-5");
  assert.equal(after.qty, syr.qty, "the total is unchanged");
  assert.equal(after.by_store.find((b: any) => b.store === "PHARM").qty, 1_000);
  // adjustment: reviewed by the chief store officer, approved by the procurement head, finalised by the financial controller
  const adj = await st.post("/api/stock/docs", { kind: "ADJUSTMENT", storeId: pharm.id, note: "Quarterly count: 20 syringes damaged", lines: [{ itemId: syr.id, countedQty: 980 }], submit: true });
  assert.equal(adj.status, 200, JSON.stringify(adj.body));
  assert.equal((await (await app.as("stores.review.health")).post(`/api/stock/docs/${adj.body.id}/act`, { decision: "done" })).status, 403, "the reviewer is not the chief store officer");
  await through(adj.body.id, "ADJUSTMENT");
  assert.equal((await item("MED-SYR-5")).qty, syr.qty - 20);
  // a rejection ends the document; nothing moves
  const bad = await st.post("/api/stock/docs", { kind: "ADJUSTMENT", storeId: pharm.id, note: "Count of the pharmacy store", lines: [{ itemId: syr.id, countedQty: 10 }], submit: true });
  const rej = await (await app.as("chief.stores.health")).post(`/api/stock/docs/${bad.body.id}/act`, { decision: "reject", note: "Count not signed by the committee" });
  assert.equal(rej.body.status, "REJECTED");
  assert.equal((await item("MED-SYR-5")).qty, syr.qty - 20);
});

test("one person, one step; the workflow is the Ministry's rule", async () => {
  const st = await app.as("stores.health");
  const ins = await item("MED-INS-10");
  // the same person holding two duties can't do two steps of one document
  await (await app.as("admin")).post("/api/stock/duties", { ministryId: "MIN-0203", duty: "STORES_APPROVER", username: "stores.review.health" });
  const iv = await st.post("/api/stock/docs", { kind: "ISSUE", unitId: "SU-0203-01", lines: [{ itemId: ins.id, qty: 5 }], submit: true });
  await (await app.as("stores.review.health")).post(`/api/stock/docs/${iv.body.id}/act`, { decision: "done" });
  assert.equal((await (await app.as("stores.review.health")).post(`/api/stock/docs/${iv.body.id}/act`, { decision: "done" })).body.error, "stock.same_person");
  await (await app.as("admin")).post("/api/stock/duties", { ministryId: "MIN-0203", duty: "STORES_APPROVER", username: "stores.review.health", remove: true });
  // the Ministry shortens the issue workflow to one approval
  const admin = await app.as("admin");
  const wf = (await admin.get("/api/stock/workflow")).body;
  assert.equal((await admin.post("/api/rules", { key: "STORES_WORKFLOW", scope: null, value: { ...wf, ISSUE: [{ step: "FINALIZE", duty: "PROCUREMENT_HEAD" }] }, effectiveFrom: new Date().toISOString().slice(0, 10) })).status, 200);
  const quick = await st.post("/api/stock/docs", { kind: "ISSUE", unitId: "SU-0203-01", lines: [{ itemId: ins.id, qty: 5 }], submit: true });
  const f = await (await app.as("proc.health")).post(`/api/stock/docs/${quick.body.id}/act`, { decision: "done" });
  assert.equal(f.body.status, "FINALIZED");
  assert.equal((await admin.post("/api/rules", { key: "STORES_WORKFLOW", scope: null, value: { ISSUE: [{ step: "FINALIZE", duty: "NOBODY" }] }, effectiveFrom: new Date().toISOString().slice(0, 10) })).status, 400);
  await admin.post("/api/rules", { key: "STORES_WORKFLOW", scope: null, value: wf, effectiveFrom: new Date().toISOString().slice(0, 10) });
  // the one-step call of the first version now enters the workflow
  const old = await st.post("/api/stock/issues", { itemId: ins.id, qty: 1, issuedTo: "SU-0203-01" });
  assert.equal(old.body.status, "SUBMITTED");
});

test("FP 10.6: item balance, transaction list and item reports", async () => {
  const st = await app.as("stores.health");
  for (const r of ["balance", "transactions", "valuation", "reorder", "slow_moving", "consumption", "receipts", "pending"]) {
    const x = await st.get(`/api/stock/reports/${r}`);
    assert.equal(x.status, 200, `${r}: ${JSON.stringify(x.body)}`);
  }
  const bal = (await st.get("/api/stock/reports/balance")).body;
  assert.ok(bal.rows.some((r: any) => r.store === "PHARM" && r.code === "MED-SYR-5"));
  const rec = (await st.get("/api/stock/reports/receipts")).body;
  assert.equal(rec.rows[0].po_ref, po.ref);
  assert.equal(rec.rows[0].value, 600_000);
  const cons = (await st.get("/api/stock/reports/consumption")).body;
  assert.ok(cons.rows.some((r: any) => r.unit === "SU-0203-01" && r.code === "MED-INS-10" && r.qty >= 100));
  const pend = (await st.get("/api/stock/reports/pending")).body;
  assert.ok(pend.rows.some((r: any) => r.kind === "ISSUE" && r.awaiting === "REVIEW"));
  assert.equal((await (await app.as("su.health")).get("/api/stock/reports/balance")).status, 403);
});
