/**
 * FMIS 2 – Allotment release and cash plan: on a line under release control only
 * the released amount can be spent; the Budget Directorate prepares warrants within
 * the allotment, Treasury HQ approves them (signed); ministries enter a cash plan
 * that the report sets against releases and payments.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const LINE = "0203-01-3121"; // medical equipment: allotment 18,000,000, 40% released in the Syria demo data
const Q = Math.floor(new Date().getMonth() / 3) + 1;
const line = async () => (await (await app.as("su.health")).get("/api/budget-lines")).body.find((l: any) => l.id === LINE);

test("on a controlled line only the released amount can be spent; other lines are unchanged", async () => {
  const l = await line();
  assert.deepEqual([l.allotment, l.released, l.available], [18_000_000, 7_200_000, 7_200_000]);
  const other = (await (await app.as("su.health")).get("/api/budget-lines")).body.find((x: any) => x.id === "0203-01-2221");
  assert.deepEqual([other.released, other.available], [null, other.allotment - other.reserved], "uncontrolled lines spend against the allotment");
  const su = await app.as("su.health");
  const d = await su.post("/api/documents", { budgetLineId: LINE, supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "CT scanner for Al-Mouwasat hospital", amount: 8_000_000 });
  const s = await su.post(`/api/documents/${d.body.id}/submit`);
  assert.deepEqual([s.status, s.body.error, s.body.details.available], [409, "document.insufficient_funds", 7_200_000]);
});

let wid: number;
test("a warrant releases within the allotment, line by line, and pending warrants count", async () => {
  const mof = await app.as("budget.mof");
  const bad = await mof.post("/api/warrants", { ministryId: "MIN-0203", quarter: Q, lines: [{ lineId: LINE, amount: 20_000_000 }, { lineId: "0410-05-2241", amount: 1 }, { lineId: "0203-01-2221", amount: 1000 }] });
  assert.equal(bad.body.error, "release.invalid_lines");
  assert.deepEqual(bad.body.details.errors.map((e: any) => `${e.row}:${e.code}${e.open ? ":" + e.open : ""}`),
    ["1:release.over_allotment:10800000", "2:release.line_not_in_ministry", "3:release.line_not_controlled"]);
  const ok = await mof.post("/api/warrants", { ministryId: "MIN-0203", quarter: Q, note: "Capital release for the quarter", lines: [{ lineId: LINE, amount: 3_600_000 }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.match(ok.body.ref, new RegExp(`^WR-\\d{4}-Q${Q}-\\d{4}$`));
  wid = ok.body.id;
  const second = await mof.post("/api/warrants", { ministryId: "MIN-0203", quarter: Q, lines: [{ lineId: LINE, amount: 8_000_000 }] });
  assert.equal(second.body.details.errors[0].open, 7_200_000, "the pending 3.6M is no longer releasable");
  assert.equal((await mof.post("/api/warrants", { ministryId: "MIN-0203", quarter: 5, lines: [{ lineId: LINE, amount: 1 }] })).body.error, "release.invalid_quarter");
  assert.equal((await (await app.as("min.health")).post("/api/warrants", { ministryId: "MIN-0203", quarter: Q, lines: [{ lineId: LINE, amount: 1 }] })).status, 403);
});

test("Treasury HQ approves the warrant (signed) and the release becomes spendable", async () => {
  const hq = await app.as("treasury.hq");
  assert.equal((await (await app.as("budget.mof")).post(`/api/warrants/${wid}/decision`, { decision: "approve" })).status, 403);
  assert.equal((await hq.post(`/api/warrants/${wid}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const w = (await (await app.as("min.health")).get("/api/warrants")).body.find((x: any) => x.id === wid);
  assert.deepEqual([w.status, w.total, w.signed, w.signatureValid], ["APPROVED", 3_600_000, true, true]);
  assert.deepEqual([(await line()).released, (await line()).available], [10_800_000, 10_800_000]);
  const su = await app.as("su.health");
  const d = await su.post("/api/documents", { budgetLineId: LINE, supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "CT scanner for Al-Mouwasat hospital", amount: 8_000_000 });
  assert.equal((await su.post(`/api/documents/${d.body.id}/submit`)).status, 200);
  const pos = (await (await app.as("min.health")).get("/api/releases/position")).body.find((x: any) => x.id === LINE);
  assert.deepEqual([pos.controlled, pos.released, pos.reserved, pos.available, pos.releasable], [true, 10_800_000, 8_000_000, 2_800_000, 7_200_000]);

  const r = await (await app.as("budget.mof")).post("/api/warrants", { ministryId: "MIN-0203", quarter: Q, lines: [{ lineId: LINE, amount: 1_000_000 }] });
  assert.equal((await hq.post(`/api/warrants/${r.body.id}/decision`, { decision: "reject" })).body.error, "release.reason_required");
  assert.equal((await hq.post(`/api/warrants/${r.body.id}/decision`, { decision: "reject", reason: "Cash position too low this month" })).body.status, "REJECTED");
  assert.equal((await line()).released, 10_800_000);
});

test("a virement into a controlled line moves its released amount too", async () => {
  const su = await app.as("su.health"), min = await app.as("min.health"), mof = await app.as("budget.mof");
  const v = await su.post("/api/virements", { fromLine: "0203-01-2221", toLine: LINE, amount: 200_000, reason: "Spare parts for the CT scanner" });
  assert.equal(v.body.level, "MOF");
  await mof.post(`/api/virements/${v.body.id}/decision`, { decision: "approve" });
  const l = await line();
  assert.deepEqual([l.allotment, l.released], [18_200_000, 11_000_000]);
  const from = (await su.get("/api/budget-lines")).body.find((x: any) => x.id === "0203-01-2221");
  assert.equal(from.released, null, "the uncontrolled source line stays uncontrolled");
  void min;
});

test("ministries enter a monthly cash plan; the report sets it against releases and payments", async () => {
  const min = await app.as("min.health");
  assert.equal((await min.post("/api/cash-plan", { months: [1, 2, 3] })).body.error, "release.invalid_plan");
  const plan = Array.from({ length: 12 }, (_, i) => 1_500_000 + i * 100_000);
  const s = await min.post("/api/cash-plan", { months: plan });
  assert.equal(s.body.total, plan.reduce((a, b) => a + b, 0));
  const mine = (await min.get("/api/cash-plan")).body;
  assert.equal(mine.ministries.length, 1, "a ministry sees its own plan");
  const all = (await (await app.as("treasury.hq")).get("/api/cash-plan")).body.ministries;
  const h = all.find((m: any) => m.id === "MIN-0203"), e = all.find((m: any) => m.id === "MIN-0410");
  assert.deepEqual([h.hasPlan, e.hasPlan, h.months.length], [true, false, 12]);
  const now = h.months[new Date().getMonth()];
  assert.equal(now.released, 3_600_000, "this month's approved warrant");
  assert.equal(h.totals.planned, s.body.total);
});
