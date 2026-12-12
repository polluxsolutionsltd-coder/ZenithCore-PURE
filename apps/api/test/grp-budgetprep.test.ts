/**
 * GRP 1 – Budget preparation: call with ceilings → ministry submission within
 * the ceiling → MoF review (adjust, return, approve, signed) → enactment creates
 * next year's budget lines, which cannot be spent before their year opens.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const NEXT = new Date().getFullYear() + 1;
const deadline = () => new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
const line = (o: Partial<any> = {}) => ({ spendingUnitId: "SU-0203-01", economic: "2221", functional: "0731", programme: "P07", nameEn: "Medicines and medical supplies", nameAr: "أدوية ومستلزمات طبية", nameFr: "Médicaments", amount: 7_000_000, justification: "Population growth and new clinics", ...o });
let callId: number, healthSub: number, eduSub: number;

test("only the Budget Directorate issues a call; one call per year; ceilings per ministry", async () => {
  const mof = await app.as("budget.mof");
  assert.equal((await (await app.as("min.health")).post("/api/budget-calls", { year: NEXT, title: "x", deadline: deadline(), ceilings: [] })).status, 403);
  assert.equal((await mof.post("/api/budget-calls", { year: NEXT - 1, title: "Budget", deadline: deadline(), ceilings: [{ ministryId: "MIN-0203", amount: 1 }] })).body.error, "budgetprep.invalid_year");
  const r = await mof.post("/api/budget-calls", { year: NEXT, title: `Budget call ${NEXT}`, deadline: deadline(), ceilings: [{ ministryId: "MIN-0203", amount: 30_000_000 }, { ministryId: "MIN-0410", amount: 32_000_000 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  callId = r.body.id;
  assert.equal((await mof.post("/api/budget-calls", { year: NEXT, title: "again", deadline: deadline(), ceilings: [{ ministryId: "MIN-0203", amount: 1 }] })).body.error, "budgetprep.call_exists");
  const health = (await (await app.as("min.health")).get("/api/budget-calls")).body[0];
  assert.equal(health.ministries.length, 1, "a ministry sees only its own ceiling");
  assert.deepEqual([health.ministries[0].ceiling, health.ministries[0].status], [30_000_000, "DRAFT"]);
  healthSub = health.ministries[0].submission_id;
  eduSub = (await mof.get("/api/budget-calls")).body[0].ministries.find((m: any) => m.ministry_id === "MIN-0410").submission_id;
});

test("a ministry drafts lines, each checked by row, and cannot submit above its ceiling", async () => {
  const min = await app.as("min.health");
  const bad = await min.post(`/api/budget-submissions/${healthSub}/lines`, { lines: [line({ spendingUnitId: "SU-0410-05" }), line({ economic: "22", justification: "short" })] });
  assert.equal(bad.body.error, "budgetprep.invalid_lines");
  assert.deepEqual(bad.body.details.errors.map((e: any) => `${e.row}:${e.code}`), ["1:budgetprep.unit_not_in_ministry", "2:budgetprep.invalid_economic", "2:budgetprep.justification_required"]);
  const over = await min.post(`/api/budget-submissions/${healthSub}/lines`, { lines: [line(), line({ economic: "3121", nameEn: "Medical equipment", amount: 24_000_000 })] });
  assert.deepEqual([over.status, over.body.headroom], [200, -1_000_000]);
  const refused = await min.post(`/api/budget-submissions/${healthSub}/submit`);
  assert.deepEqual([refused.body.error, refused.body.details.over], ["budgetprep.over_ceiling", 1_000_000]);
  await min.post(`/api/budget-submissions/${healthSub}/lines`, { lines: [line(), line({ economic: "3121", nameEn: "Medical equipment", amount: 22_000_000 })] });
  const ok = await min.post(`/api/budget-submissions/${healthSub}/submit`);
  assert.deepEqual([ok.status, ok.body.status, ok.body.late], [200, "SUBMITTED", false]);
  assert.equal((await min.post(`/api/budget-submissions/${healthSub}/lines`, { lines: [line()] })).body.error, "budgetprep.not_editable");
  assert.equal((await (await app.as("min.education")).get(`/api/budget-submissions/${healthSub}`)).status, 403);
});

test("the Budget Directorate returns with a reason, then approves with adjustments, and the decision is signed", async () => {
  const mof = await app.as("budget.mof"), min = await app.as("min.health");
  assert.equal((await mof.post(`/api/budget-submissions/${healthSub}/decision`, { decision: "return", reason: "short" })).body.error, "budgetprep.reason_required");
  assert.equal((await mof.post(`/api/budget-submissions/${healthSub}/decision`, { decision: "return", reason: "Split capital equipment by hospital" })).body.status, "RETURNED");
  const back = (await min.get(`/api/budget-submissions/${healthSub}`)).body;
  assert.deepEqual([back.status, back.version, back.editable], ["RETURNED", 2, true]);
  await min.post(`/api/budget-submissions/${healthSub}/submit`);
  const sub = (await mof.get(`/api/budget-submissions/${healthSub}`)).body;
  const equip = sub.lines.find((l: any) => l.economic === "3121");
  assert.equal(sub.lines.find((l: any) => l.economic === "2221").current_allotment, 6_000_000, "this year's allotment shown beside the proposal");
  assert.equal((await mof.post(`/api/budget-submissions/${healthSub}/decision`, { decision: "approve", approved: { [equip.id]: 18_000_000 } })).body.error, "budgetprep.reason_required", "a cut needs a reason");
  const ok = await mof.post(`/api/budget-submissions/${healthSub}/decision`, { decision: "approve", approved: { [equip.id]: 18_000_000 }, reason: "Equipment phased over two years" });
  assert.deepEqual([ok.body.status, ok.body.approvedTotal, ok.body.changes], ["APPROVED", 25_000_000, 1]);
  const signed = (await min.get(`/api/budget-submissions/${healthSub}`)).body;
  assert.deepEqual([signed.signed, signed.signatureValid], [true, true]);
  const { db } = await import("../src/db/index.js");
  await db().query("UPDATE budget_submission_lines SET approved_amount = approved_amount + 1 WHERE id = $1", [equip.id]);
  assert.equal((await min.get(`/api/budget-submissions/${healthSub}`)).body.signatureValid, false, "a change after signing breaks the signature");
  await db().query("UPDATE budget_submission_lines SET approved_amount = approved_amount - 1 WHERE id = $1", [equip.id]);
});

test("enactment waits for every ministry, then creates next year's lines that cannot be spent yet", async () => {
  const mof = await app.as("budget.mof"), edu = await app.as("min.education");
  const pending = await mof.post(`/api/budget-calls/${callId}/enact`, { enactmentRef: `Law ${NEXT}/1` });
  assert.deepEqual([pending.status, pending.body.error], [409, "budgetprep.submissions_pending"]);
  await edu.post(`/api/budget-submissions/${eduSub}/lines`, { lines: [line({ spendingUnitId: "SU-0410-05", economic: "2211", functional: "0912", programme: "P12", nameEn: "School supplies", amount: 3_500_000 })] });
  await edu.post(`/api/budget-submissions/${eduSub}/submit`);
  await mof.post(`/api/budget-submissions/${eduSub}/decision`, { decision: "approve" });
  const r = await mof.post(`/api/budget-calls/${callId}/enact`, { enactmentRef: `Budget Law ${NEXT}` });
  assert.deepEqual([r.body.status, r.body.lines, r.body.total], ["ENACTED", 3, 28_500_000]);
  assert.equal((await mof.post(`/api/budget-calls/${callId}/enact`, { enactmentRef: "again" })).body.error, "budgetprep.already_enacted");

  const su = await app.as("su.health");
  assert.equal((await su.get("/api/budget-lines")).body.some((l: any) => l.year === NEXT), false, "future lines are not in the spending list");
  const next = (await su.get(`/api/budget-lines?year=${NEXT}`)).body;
  assert.deepEqual(next.map((l: any) => [l.id, l.allotment]).sort(), [[`${NEXT}-0203-01-2221`, 7_000_000], [`${NEXT}-0203-01-3121`, 18_000_000]]);
  const spend = await su.post("/api/documents", { budgetLineId: `${NEXT}-0203-01-2221`, supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Early order", amount: 1000 });
  assert.equal(spend.body.error, "document.line_not_open");
  const { db } = await import("../src/db/index.js");
  const trail = (await db().query("SELECT action FROM audit_log WHERE action LIKE 'budgetprep.%' ORDER BY id")).rows.map((r: any) => r.action);
  assert.deepEqual(trail, ["budgetprep.call", "budgetprep.save", "budgetprep.save", "budgetprep.submit", "budgetprep.return", "budgetprep.submit", "budgetprep.approve", "budgetprep.save", "budgetprep.submit", "budgetprep.approve", "budgetprep.enact"]);
});
