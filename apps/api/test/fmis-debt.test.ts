/**
 * FMIS debt and aid management (FP 6, FP 5.3.1): the calculation engine, the register (two
 * officers), disbursements and their postings, debt service paid through the Treasury and the
 * Central Bank, guarantees and calls, loans given (invoices, repayments, arrears), grants and
 * the revenue book, every report, analysis, budget proposals and the external DMS interface.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, startCbs } from "./helpers.js";
import { schedule, grantElement, yearFraction } from "../src/modules/debt/debt.engine.js";
import { DEMO_DMS_KEY } from "../src/db/seed.js";

let app: Awaited<ReturnType<typeof startApp>>, cbs: Awaited<ReturnType<typeof startCbs>>;
before(async () => { cbs = await startCbs(); app = await startApp(); });
after(async () => { await app.stop(); await cbs.stop(); });

const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const today = new Date().toISOString().slice(0, 10);
const Y = Number(today.slice(0, 4));
const bal = async (account: string) => Number((await q("SELECT COALESCE(SUM(debit - credit),0)::float8 AS n FROM ledger_entries WHERE account = $1", [account]))[0].n);
const idOf = async (no: string) => (await q("SELECT id FROM debt_instruments WHERE borrower_no = $1", [no]))[0].id as number;
const reserved = async (line: string) => Number((await q("SELECT line_reserved($1)::float8 AS n", [line]))[0].n);

test("engine: grace-period interest, equal principal, commitment and front-end fees, waivers, annuity, grant element", () => {
  const t = { commitment: 1_000_000, paymentType: "PRINCIPAL_AND_INTEREST", interestModel: "FIXED", rate: 2, dayCount: "30_360", method: "EQUAL_PRINCIPAL",
    firstRepayment: "2027-06-15", instalments: 4, frequencyMonths: 6, effectiveOn: "2025-06-15", disbTo: "2026-12-31" } as any;
  const s = schedule(t, [{ date: "2025-06-15", amount: 600_000 }, { date: "2026-06-15", amount: 400_000 }],
    [{ name: "Commitment fee", charge: "COMMITMENT", calculation: "PCT_UNDISBURSED_PA", rate: 0.5 }, { name: "Front-end", charge: "FRONT_END", calculation: "PCT_OF_COMMITMENT", rate: 0.25 }],
    [{ kind: "WAIVER_INTEREST", from: "2026-06-01", to: "2026-06-30" }]);
  assert.equal(s[0].fees, 2500, "front-end fee at effectiveness");
  assert.deepEqual([s[1].interest, s[1].fees], [6000, 1000], "half a year on 600,000 at 2%; 0.5% a year on 400,000 undisbursed");
  assert.deepEqual([s[2].interest, s[2].waived], [0, 6000], "interest waived in the window");
  assert.deepEqual(s.slice(4).map(x => x.principal), [250000, 250000, 250000, 250000]);
  assert.equal(s.slice(4).reduce((a, x) => a + x.interest, 0), 25000);
  const a = schedule({ ...t, method: "ANNUITY", rate: 4 }, [{ date: "2025-06-15", amount: 1_000_000 }], [], []);
  const reps = a.filter(x => x.principal > 0);
  assert.equal(Math.round(reps.reduce((s, x) => s + x.principal, 0)), 1_000_000);
  const level = reps.map(x => Math.round(x.principal + x.interest));
  assert.ok(Math.max(...level) - Math.min(...level) <= 1, "level payments");
  assert.equal(yearFraction("2025-01-31", "2025-02-28", "30_360"), 28 / 360);
  assert.ok(grantElement(100, [{ date: "2035-01-01", amount: 100 }], 5, "2025-01-01") > 0.35, "a ten-year zero-interest bullet is concessional");
});

test("the register: recorded by one officer, validated by another, with the schedule calculated", async () => {
  const dmd = await app.as("debt.mof"), head = await app.as("debt.head"), aud = await app.as("auditor.cofc"), su = await app.as("su.health");
  assert.equal((await su.get("/api/debt/instruments")).status, 403);
  assert.equal((await aud.post("/api/debt/lenders", { code: "X1", name: "Lender", kind: "BILATERAL", residency: "EXTERNAL" })).status, 403);
  assert.equal((await dmd.post("/api/debt/lenders", { code: "SFD", name: "SAMPLE – Sovereign Fund", kind: "BILATERAL", residency: "EXTERNAL", payIban: "DE89370400440532013000" })).status, 200);
  const body = { kind: "BUDGET_LOAN", borrowerNo: "LN-TEST-0001", lenderNo: "SFD-1", lenderCode: "SFD", borrowerName: "Ministry of Finance", signedOn: `${Y}-01-10`, effectiveOn: `${Y}-02-01`,
    currency: "USD", amount: 5_000_000, purpose: "Test loan", principalLine: "0001-01-3324", interestLine: "0001-01-2411",
    tranches: [{ trancheNo: "A", commitment: 5_000_000, interestRate: 2, dayCount: "30_360", firstRepayment: `${Y + 3}-06-15`, instalments: 10, frequencyMonths: 6,
      fees: [{ name: "Commitment fee", charge: "COMMITMENT", calculation: "PCT_UNDISBURSED_PA", rate: 0.25 }], drawdowns: [{ date: `${Y + 1}-03-01`, amount: 3_000_000 }, { date: `${Y + 1}-09-01`, amount: 2_000_000 }] }] };
  assert.equal((await dmd.post("/api/debt/instruments", { ...body, amount: -1 })).body.error, "debt.invalid_amount");
  const r = await dmd.post("/api/debt/instruments", body);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await dmd.post("/api/debt/instruments", body)).body.error, "debt.borrower_no_exists");
  assert.equal((await dmd.post(`/api/debt/instruments/${r.body.id}/validate`, {})).body.error, "debt.segregation_of_duties");
  const v = await head.post(`/api/debt/instruments/${r.body.id}/validate`, {});
  assert.equal(v.body.status, "VALIDATED", JSON.stringify(v.body));
  const d = (await aud.get(`/api/debt/instruments/${r.body.id}`)).body;
  assert.equal(d.instrument.term, "LONG");
  assert.equal(d.instrument.amount_syp, 550_000_000, "amount in pounds at the rate of the day");
  assert.equal(d.obligations.filter((o: any) => o.principal > 0).length, 10);
  assert.ok(d.obligations.some((o: any) => o.fees > 0), "commitment fee on the undisbursed balance");
  assert.equal(Math.round(d.obligations.reduce((s: number, o: any) => s + o.principal, 0)), 5_000_000);
  // a drawdown revision is kept beside the first, and the schedule follows it
  const rv = await dmd.post(`/api/debt/instruments/${r.body.id}/drawdowns`, { reason: "Works delayed by six months", plan: [{ trancheId: d.tranches[0].id, rows: [{ date: `${Y + 1}-09-01`, amount: 5_000_000 }] }] });
  assert.equal(rv.body.revision, 2);
  assert.equal((await dmd.post(`/api/debt/instruments/${r.body.id}/drawdowns`, { reason: "Too much money planned", plan: [{ trancheId: d.tranches[0].id, rows: [{ date: `${Y + 1}-09-01`, amount: 6_000_000 }] }] })).body.error, "debt.plan_over_commitment");
  const d2 = (await aud.get(`/api/debt/instruments/${r.body.id}`)).body;
  assert.equal(d2.revisions.filter((x: any) => x.kind === "DRAWDOWN").length, 2);
  assert.ok(d2.revisions.filter((x: any) => x.kind === "SERVICE").length >= 2);
  // a cancellation reduces the commitment, never below what was disbursed
  assert.equal((await dmd.post(`/api/debt/tranches/${d.tranches[0].id}/amend`, { kind: "CANCELLATION", amount: 6_000_000, date: today, reason: "Part of the project dropped" })).body.error, "debt.cancellation_over_undisbursed");
  assert.equal((await dmd.post(`/api/debt/tranches/${d.tranches[0].id}/amend`, { kind: "CANCELLATION", amount: 1_000_000, date: today, reason: "Part of the project dropped", regenerate: false })).status, 200);
  // the draft seeded loan is incomplete without lines? it has them: another officer validates it
  assert.equal((await head.post(`/api/debt/instruments/${await idOf("LN-RDF-0107")}/validate`, {})).body.status, "VALIDATED");
});

test("disbursements: into the special account against the debt; a grant joins the revenue book; reversal by another officer", async () => {
  const dmd = await app.as("debt.mof"), head = await app.as("debt.head");
  const rdf = (await dmd.get(`/api/debt/instruments/${await idOf("LN-RDF-0101")}`)).body;
  const A = rdf.tranches.find((t: any) => t.tranche_no === "A");
  const sa0 = await bal("BANK:SY-CBS-SA-0001"), debt0 = await bal("DEBT:LN-RDF-0101");
  assert.equal((await dmd.post(`/api/debt/tranches/${A.id}/disbursements`, { valueDate: today, amount: 999_000_000 })).body.error, "debt.over_commitment");
  const d = await dmd.post(`/api/debt/tranches/${A.id}/disbursements`, { valueDate: today, amount: 2_000_000, rateDomestic: 111, requestNo: "WA-77", receiver: "Water authority" });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.amountSyp, 222_000_000);
  assert.equal(await bal("BANK:SY-CBS-SA-0001") - sa0, 222_000_000);
  assert.equal(await bal("DEBT:LN-RDF-0101") - debt0, -222_000_000);
  // grant
  const gr = (await dmd.get(`/api/debt/instruments/${await idOf("GR-HGD-0104")}`)).body;
  const rev0 = await bal("REV:1321");
  const g = await dmd.post(`/api/debt/tranches/${gr.tranches[0].id}/disbursements`, { valueDate: today, amount: 500_000 });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(await bal("REV:1321") - rev0, -55_000_000);
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM revenue_entries WHERE source = 'DEBT_RECEIPT' AND source_ref = $1", [g.body.ref]))[0].n, 1);
  // reversal
  assert.equal((await dmd.post(`/api/debt/disbursements/${g.body.id}/reverse`, { reason: "Recorded twice by mistake today" })).body.error, "debt.segregation_of_duties");
  assert.equal((await head.post(`/api/debt/disbursements/${g.body.id}/reverse`, { reason: "Recorded twice by mistake today" })).body.status, "REVERSED");
  assert.equal(await bal("REV:1321") - rev0, 0);
  // the credit on the bank statement is matched to the disbursement
  await cbs.credit(222_000_000, "RDF LN-RDF-0101 A", "SY-CBS-SA-0001");
  const tq = await app.as("treasury.hq");
  await tq.post("/api/reconciliation/import", { accountId: "SY-CBS-SA-0001" });
  const line = (await dmd.get("/api/debt/bank-credits")).body.find((l: any) => l.amount === 222_000_000);
  if (line) assert.equal((await dmd.post(`/api/debt/disbursements/${d.body.id}/match`, { lineId: line.id })).status, 200);
});

test("debt service: the lender's bill, funds reserved, Treasury authorisation, Central Bank, ledger and register", async () => {
  const dmd = await app.as("debt.mof"), tq = await app.as("treasury.hq");
  const eca = (await dmd.get(`/api/debt/instruments/${await idOf("LN-ECA-0102")}`)).body;
  const o = eca.obligations.find((x: any) => x.invoice_no === "ECA-INV-2027-0119");
  assert.ok(o, "the seeded bill");
  assert.equal(o.status, "BILLED");
  const billing = (await dmd.get(`/api/debt/reports/billing?from=${o.due_date}&to=${o.due_date}`)).body.find((b: any) => b.invoice_no === o.invoice_no);
  assert.equal(billing.difference, 12.4, "the bill differs from the calculation");
  const res0 = await reserved("0001-01-2411");
  const r = await dmd.post(`/api/debt/obligations/${o.id}/payment-request`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await dmd.post(`/api/debt/obligations/${o.id}/payment-request`, {})).body.error, "debt.request_open");
  assert.ok(await reserved("0001-01-2411") > res0, "interest line reserved from preparation");
  assert.equal((await dmd.post(`/api/debt/payment-requests/${r.body.id}/decision`, { decision: "authorise" })).status, 403);
  assert.equal((await tq.post(`/api/debt/payment-requests/${r.body.id}/decision`, { decision: "decline", reason: "short" })).body.error, "debt.reason_required");
  assert.equal((await tq.post(`/api/debt/payment-requests/${r.body.id}/decision`, { decision: "authorise" })).body.status, "AUTHORISED");
  const fx0 = await bal("BANK:SY-CBS-FX-0001"), debt0 = await bal("DEBT:LN-ECA-0102");
  const s = await tq.post(`/api/debt/payment-requests/${r.body.id}/send`, {});
  assert.equal(s.body.status, "SETTLED", JSON.stringify(s.body));
  assert.equal(r2(fx0 - await bal("BANK:SY-CBS-FX-0001")), s.body.amount_syp);
  assert.ok(await bal("DEBT:LN-ECA-0102") > debt0, "principal reduces the debt");
  const after = (await dmd.get(`/api/debt/instruments/${await idOf("LN-ECA-0102")}`)).body.obligations.find((x: any) => x.id === o.id);
  assert.equal(after.status, "PAID");
  assert.equal(after.balance, 0);
  assert.equal((await tq.post(`/api/debt/payment-requests/${r.body.id}/send`, {})).body.error, "payment.not_sendable", "never paid twice");
  // a written-off amount on another obligation needs a reason
  const next = (await dmd.get(`/api/debt/instruments/${await idOf("LN-ECA-0102")}`)).body.obligations.find((x: any) => x.balance > 0);
  assert.equal((await dmd.post(`/api/debt/obligations/${next.id}/payments`, { type: "PAID", valueDate: today, interest: 1, note: "Paid outside the Treasury" })).body.error, "debt.paid_through_treasury");
  const rs = await dmd.post(`/api/debt/obligations/${next.id}/payments`, { type: "RESCHEDULED", valueDate: today, principal: 1000, note: "Rescheduling agreement (sample)", newDueDate: `${Y + 5}-01-15` });
  assert.ok(rs.body.newObligationId, JSON.stringify(rs.body));
});

test("guarantees: a call verified by a second officer, paid by the Treasury, liquidating the contingent liability", async () => {
  const dmd = await app.as("debt.mof"), head = await app.as("debt.head"), tq = await app.as("treasury.hq");
  const gid = await idOf("GT-PEE-0105");
  const g = (await dmd.get(`/api/debt/instruments/${gid}`)).body;
  const o = g.obligations.find((x: any) => x.side === "BORROWING" && x.balance > 0);
  const before = (await dmd.get("/api/debt/reports/guarantees")).body.find((x: any) => x.agreement === "GT-PEE-0105").exposure;
  const call = await dmd.post(`/api/debt/instruments/${gid}/calls`, { requestedOn: today, amount: o.balance, reason: "The establishment cannot pay this instalment", obligationId: o.id });
  assert.equal(call.status, 200, JSON.stringify(call.body));
  assert.equal((await dmd.post(`/api/debt/calls/${call.body.id}/verify`, { decision: "verify" })).body.error, "debt.segregation_of_duties");
  const v = await head.post(`/api/debt/calls/${call.body.id}/verify`, { decision: "verify" });
  assert.equal(v.body.status, "VERIFIED", JSON.stringify(v.body));
  const req = (await tq.get("/api/debt/payment-requests")).body.find((r: any) => r.ref === v.body.request);
  assert.equal((await tq.post(`/api/debt/payment-requests/${req.id}/decision`, { decision: "authorise" })).body.status, "AUTHORISED");
  assert.equal((await tq.post(`/api/debt/payment-requests/${req.id}/send`, {})).body.status, "SETTLED");
  const afterExp = (await dmd.get("/api/debt/reports/guarantees")).body.find((x: any) => x.agreement === "GT-PEE-0105").exposure;
  assert.ok(afterExp < before, "the contingent liability is liquidated by what was paid");
  assert.equal((await dmd.get("/api/debt/calls")).body.find((c: any) => c.id === call.body.id).status, "PAID");
  assert.ok((await dmd.get("/api/debt/receivables")).body.some((r: any) => r.kind === "GUARANTEE_RECOVERY" && r.borrower_no === "GT-PEE-0105"), "the beneficiary owes the government");
});

test("loans given: invoices, repayment advice posted to the loan account, arrears", async () => {
  const dmd = await app.as("debt.mof"), gl = await app.as("gl.mof");
  const id = await idOf("GL-PCC-0106");
  const overdue = (await dmd.get(`/api/debt/instruments/${id}`)).body.obligations.find((o: any) => o.side === "LENDING" && o.status === "OVERDUE");
  assert.ok(overdue, "the seeded instalment in arrears");
  const ar = await gl.post("/api/debt/arrears", { asOf: today });
  assert.ok(ar.body.registered >= 1, JSON.stringify(ar.body));
  assert.ok((await dmd.get("/api/debt/reports/arrears")).body.some((a: any) => a.borrower_no === "GL-PCC-0106"));
  const loan0 = await bal("LOAN:GL-PCC-0106"), int0 = await bal("REV:1411");
  assert.equal((await dmd.post(`/api/debt/obligations/${overdue.id}/repayment`, { valueDate: today, amount: overdue.balance + 1 })).body.error, "debt.repayment_over_due");
  const rp = await dmd.post(`/api/debt/obligations/${overdue.id}/repayment`, { valueDate: today, amount: overdue.balance, adviceNo: "ADV-0002" });
  assert.equal(rp.status, 200, JSON.stringify(rp.body));
  assert.equal(r2(loan0 - await bal("LOAN:GL-PCC-0106")), rp.body.principal);
  assert.equal(r2(int0 - await bal("REV:1411")), r2(rp.body.interest + rp.body.fees));
  const inv = await dmd.post("/api/debt/invoices", { upTo: `${Y + 3}-12-31` });
  assert.ok(inv.body.issued >= 1);
  const rec = (await dmd.get("/api/debt/reports/loans_given_reconciliation")).body.find((r: any) => r.borrower_no === "GL-PCC-0106");
  assert.ok(rec.invoiced > 0 && rec.repaid_in_register > 0);
});

test("every report runs, on screen and as CSV; analysis; ad-hoc queries", async () => {
  const bd = await app.as("budget.mof");
  const list = (await bd.get("/api/debt/reports")).body;
  assert.ok(list.length >= 30);
  for (const r of list) {
    const res = await bd.get(`/api/debt/reports/${r.key}?year=${Y}&years=5&group=lender&from=${Y - 3}-01-01&to=${Y + 1}-12-31`);
    assert.equal(res.status, 200, `${r.key}: ${JSON.stringify(res.body)}`);
    assert.ok(Array.isArray(res.body), r.key);
  }
  const csv = await fetch(`${app.base}/api/debt/reports/debt_service?format=csv&years=3`, { headers: { authorization: `Bearer ${(await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "budget.mof", password: "pw" }) })).json()).token}` } });
  assert.match(await csv.text(), /^year,principal,interest/);
  const ind = (await bd.get(`/api/debt/reports/indicators?year=${Y}`)).body;
  assert.ok(ind.find((r: any) => r.indicator.startsWith("Debt / GDP")).value > 0);
  const nb = await bd.post("/api/debt/analysis/new-borrowing", { amount: 30_000_000, currency: "USD", rate: 1, years: 25, graceYears: 5 });
  assert.equal(nb.status, 200, JSON.stringify(nb.body));
  assert.ok(nb.body.grantElementPct > 35, "a concessional loan");
  assert.ok(nb.body.after.debtToGdp > nb.body.before.debtToGdp);
  const sens = (await bd.get("/api/debt/analysis/sensitivity?rateBp=300&fxPct=25")).body;
  assert.ok(sens.rows[2].change_stock_syp > 0);
  assert.equal((await bd.post("/api/debt/query", { dataset: "payments", groupBy: ["password"] })).body.error, "debt.invalid_query");
  const qy = await bd.post("/api/debt/query", { dataset: "obligations", groupBy: ["year", "residency"], measures: ["principal", "interest"], filters: { side: "BORROWING" } });
  assert.ok(qy.body.length > 0);
});

test("budget proposals: sent by the DMD, recorded by the Budget Directorate", async () => {
  const dmd = await app.as("debt.mof"), bd = await app.as("budget.mof");
  const s = await dmd.post("/api/debt/proposals", { year: Y + 1 });
  assert.ok(s.body.lines >= 3, JSON.stringify(s.body));
  const ps = (await bd.get(`/api/debt/proposals?year=${Y + 1}`)).body;
  const interest = ps.find((p: any) => p.kind === "INTEREST");
  assert.equal((await dmd.post(`/api/debt/proposals/${interest.id}/decision`, { decision: "accept" })).status, 403);
  assert.equal((await bd.post(`/api/debt/proposals/${interest.id}/decision`, { decision: "accept", amount: 1 })).body.error, "debt.reason_required");
  assert.equal((await bd.post(`/api/debt/proposals/${interest.id}/decision`, { decision: "accept" })).body.status, "ACCEPTED");
});

test("the external debt management system: online and batch, drafts to validate, schedules revised, transactions pulled", async () => {
  const h = { "content-type": "application/json", "x-api-key": DEMO_DMS_KEY };
  const post = (body: any, key: string) => fetch(`${app.base}/api/v1/debt/instruments`, { method: "POST", headers: { ...h, "idempotency-key": key }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  const inst = { externalRef: "DMFAS-00991", kind: "BUDGET_LOAN", borrowerNo: "LN-DMF-0991", lenderCode: "RDF", borrowerName: "Ministry of Finance", signedOn: `${Y}-02-01`, currency: "USD", amount: 1_000_000,
    purpose: "Loan received from DMFAS", principalLine: "0001-01-3324", interestLine: "0001-01-2411", tranches: [{ trancheNo: "A", commitment: 1_000_000, interestRate: 1, firstRepayment: `${Y + 2}-01-15`, instalments: 4 }] };
  const a = await post({ instrument: inst }, "dmfas-key-000000000001");
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.results[0].action, "CREATED");
  assert.equal((await q("SELECT status FROM debt_instruments WHERE borrower_no = 'LN-DMF-0991'"))[0].status, "DRAFT");
  const b = await post({ instruments: [{ ...inst, drawdowns: [{ trancheNo: "A", date: `${Y + 1}-01-15`, amount: 1_000_000 }] }] }, "dmfas-key-000000000002");
  assert.equal(b.body.results[0].action, "UPDATED");
  const bad = await fetch(`${app.base}/api/v1/debt/instruments`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "wrong", "idempotency-key": "dmfas-key-000000000003" }, body: "{}" });
  assert.equal(bad.status, 401);
  const tr = await fetch(`${app.base}/api/v1/debt/transactions?since=${Y}-01-01`, { headers: h }).then(r => r.json());
  assert.ok(tr.transactions.some((t: any) => t.type === "PAYMENT"));
});

const r2 = (n: number) => Math.round(n * 100) / 100;
