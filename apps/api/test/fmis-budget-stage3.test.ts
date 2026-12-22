/**
 * FP 1 – stage 3: the classification register (delete with checks), planning dimensions and KPIs,
 * budget versions up to the parliamentary version and enactment from it, monthly apportionment and
 * its revision, three tiers of release with withdrawals, sub-warrants prepared from forecasts,
 * the funds control register and the Budget Book.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { applyAdjustments } from "../src/modules/budget/funds.service.js";
import { equalMonths } from "../src/modules/budget/apportion.service.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
const q = async (sql: string, v: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, v)).rows;
const NEXT = new Date().getFullYear() + 1;
const Q = Math.floor(new Date().getMonth() / 3) + 1;
const MONTH = new Date().getMonth() + 1;

test("FP 1.1.5: codes are renamed with history; a code in use cannot be deleted, an unused one can", async () => {
  const mof = await app.as("budget.mof");
  const list = (await mof.get("/api/bc-codes?segment=ECONOMIC")).body;
  assert.ok(list.find((c: any) => c.code === "2221").lines >= 1);
  assert.equal((await (await app.as("min.health")).post("/api/bc-codes", { segment: "ECONOMIC", code: "2299", nameEn: "x", nameAr: "س", nameFr: "x" })).status, 403);
  const used = await mof.post("/api/bc-codes/ECONOMIC/2221/delete", {});
  assert.deepEqual([used.status, used.body.error], [409, "bc.code_in_use"]);
  assert.ok(used.body.details.budgetLines >= 1);
  assert.equal((await mof.post("/api/bc-codes/ECONOMIC/2221", { nameEn: "Medicines and medical consumables", nameAr: "أدوية ومستهلكات طبية", nameFr: "Médicaments et consommables médicaux" })).status, 200);
  const hist = await q("SELECT data FROM audit_log WHERE action = 'bc.renamed' AND entity_id = 'ECONOMIC:2221'");
  assert.equal(hist[0].data.before.en, "Medicines and medical supplies");
  assert.equal((await mof.post("/api/bc-codes", { segment: "ECONOMIC", code: "22X", nameEn: "x", nameAr: "س", nameFr: "x" })).body.error, "bc.invalid_code");
  assert.equal((await mof.post("/api/bc-codes", { segment: "ECONOMIC", code: "2299", nameEn: "Other supplies", nameAr: "لوازم أخرى", nameFr: "Autres fournitures" })).status, 200);
  assert.equal((await mof.get("/api/bc-codes/ECONOMIC/2299/usage")).body.inUse, false);
  assert.equal((await mof.post("/api/bc-codes/ECONOMIC/2299/delete", {})).status, 200);
  // a deactivated code cannot be used in a new request
  assert.equal((await mof.post("/api/bc-codes/ECONOMIC/2241", { active: false })).body.active, false);
});

let callId: number;
test("FP 1.2.1: planning elements nest pillar > … > activity; ministries keep their own; requests tie to activities and add up the tree", async () => {
  const mof = await app.as("budget.mof"), min = await app.as("min.health");
  const els = (await mof.get("/api/plan/elements")).body;
  const comp = els.find((e: any) => e.code === "CMP-H1.1"), pillar = els.find((e: any) => e.code === "NDP-1");
  assert.equal((await min.post("/api/plan/elements", { kind: "PILLAR", code: "NDP-9", nameEn: "x", nameAr: "س", nameFr: "x", startYear: NEXT, endYear: NEXT + 2 })).status, 403);
  assert.equal((await min.post("/api/plan/elements", { kind: "ACTIVITY", code: "ACT-X", parentId: pillar.id, nameEn: "x", nameAr: "س", nameFr: "x", startYear: NEXT, endYear: NEXT + 2 })).body.error, "plan.parent_wrong_kind");
  const act = await min.post("/api/plan/elements", { kind: "ACTIVITY", code: "ACT-H1.1.3", parentId: comp.id, nameEn: "Vaccination campaigns", nameAr: "حملات التلقيح", nameFr: "Campagnes de vaccination", startYear: NEXT, endYear: NEXT + 2 });
  assert.equal(act.status, 200, JSON.stringify(act.body));
  const p07 = els.find((e: any) => e.code === "P07");
  assert.ok(p07.kpis.length >= 2 && p07.kpis[0].target !== null, "programme KPIs with this year's target");
  const k = p07.kpis[0];
  assert.equal((await (await app.as("min.education")).post(`/api/plan/kpis/${k.id}/values`, { year: NEXT, target: 90 })).status, 403);
  assert.equal((await min.post(`/api/plan/kpis/${k.id}/values`, { year: NEXT, target: 88 })).body.target, 88);

  const deadline = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  callId = (await mof.post("/api/budget-calls", { year: NEXT, title: `Budget ${NEXT}`, deadline, ceilings: [{ ministryId: "MIN-0203", amount: 30_000_000 }, { ministryId: "MIN-0410", amount: 30_000_000 }] })).body.id;
  const subs = (await mof.get("/api/budget-calls")).body.find((c: any) => c.id === callId).ministries;
  const hs = subs.find((m: any) => m.ministry_id === "MIN-0203").submission_id, es = subs.find((m: any) => m.ministry_id === "MIN-0410").submission_id;
  const line = (o: any) => ({ spendingUnitId: "SU-0203-01", economic: "2221", functional: "0731", programme: "P07", nameEn: "Medicines", nameAr: "أدوية", nameFr: "Médicaments", amount: 7_000_000, justification: "Population growth and new clinics", ...o });
  const wrongAct = await min.post(`/api/budget-submissions/${hs}/lines`, { lines: [line({ activityId: els.find((e: any) => e.code === "ACT-E1.1.1").id })] });
  assert.equal(wrongAct.body.details.errors[0].code, "budgetprep.activity_not_in_programme");
  const inactive = await min.post(`/api/budget-submissions/${hs}/lines`, { lines: [line({ economic: "2241", nameEn: "Utilities" })] });
  assert.equal(inactive.body.details.errors[0].code, "budgetprep.code_not_in_register");
  await mof.post("/api/bc-codes/ECONOMIC/2241", { active: true });
  assert.equal((await min.post(`/api/budget-submissions/${hs}/lines`, { lines: [line({ activityId: act.body.id }), line({ economic: "3121", nameEn: "Equipment", amount: 12_000_000, activityId: els.find((e: any) => e.code === "ACT-H1.2.1").id })] })).status, 200);
  await min.post(`/api/budget-submissions/${hs}/submit`);
  const edu = await app.as("min.education");
  await edu.post(`/api/budget-submissions/${es}/lines`, { lines: [line({ spendingUnitId: "SU-0410-05", economic: "2212", functional: "0912", programme: "P12", nameEn: "Teaching materials", amount: 5_000_000 })] });
  await edu.post(`/api/budget-submissions/${es}/submit`);
  await mof.post(`/api/budget-submissions/${hs}/decision`, { decision: "approve" });
  await mof.post(`/api/budget-submissions/${es}/decision`, { decision: "approve" });
  const my = (await mof.get(`/api/budget-calls/${callId}/multi-year`)).body;
  const sum = (code: string) => my.elements.find((e: any) => e.code === code)?.y1;
  assert.equal(sum("ACT-H1.1.3"), 7_000_000);
  assert.equal(sum("P07"), 19_000_000);
  assert.equal(sum("NDP-1"), 24_000_000, "health and education add up under the human capital pillar");
});

test("FP 1.4.1/1.4.3: versions – executive, then parliamentary with amendments and reasons, frozen with the law, compared, enacted", async () => {
  const mof = await app.as("budget.mof");
  const exec = await mof.post(`/api/budget-calls/${callId}/versions`, { kind: "EXECUTIVE", label: "Government proposal" });
  assert.equal(exec.status, 200, JSON.stringify(exec.body));
  const draft = await mof.post(`/api/budget-calls/${callId}/versions`, { kind: "DRAFT", label: "Scenario with 5% cut" });
  assert.equal(draft.body.number, 2, "any number of scenarios");
  assert.equal((await mof.post(`/api/budget-versions/${exec.body.id}/freeze`, {})).body.status, "FROZEN");
  const parl = await mof.post(`/api/budget-calls/${callId}/versions`, { kind: "PARLIAMENTARY", label: "As voted by the People's Assembly", fromVersionId: exec.body.id });
  const v = (await mof.get(`/api/budget-versions/${parl.body.id}`)).body;
  const med = v.lines.find((l: any) => l.economic === "2221");
  assert.equal((await mof.post(`/api/budget-versions/${parl.body.id}/lines`, { changes: [{ lineId: med.id, value: 7_500_000, reason: "x" }] })).body.error, "version.invalid_changes");
  assert.equal((await mof.post(`/api/budget-versions/${parl.body.id}/lines`, { changes: [{ lineId: med.id, value: 7_500_000, reason: "Amendment 14 of the Budget Committee" }] })).status, 200);
  assert.equal((await mof.post(`/api/budget-versions/${exec.body.id}/lines`, { changes: [{ lineId: med.id, value: 1, reason: "Amendment 15 of the committee" }] })).body.error, "version.frozen");
  assert.equal((await mof.post(`/api/budget-versions/${parl.body.id}/freeze`, {})).body.error, "version.legal_ref_required");
  assert.equal((await mof.post(`/api/budget-versions/${parl.body.id}/freeze`, { legalRef: `Law 1/${NEXT}` })).body.total, 24_500_000);
  const cmp = (await mof.get(`/api/budget-versions/compare?a=${exec.body.id}&b=${parl.body.id}`)).body;
  assert.deepEqual([cmp.difference, cmp.rows.length, cmp.rows[0].status], [500_000, 1, "CHANGED"]);
  assert.equal((await mof.get(`/api/budget-versions/${parl.body.id}`)).body.history[0].reason, "Amendment 14 of the Budget Committee");
  assert.equal((await mof.post(`/api/budget-calls/${callId}/enact`, { enactmentRef: `Law 1/${NEXT}`, versionId: draft.body.id })).body.error, "version.not_enactable");
  const en = await mof.post(`/api/budget-calls/${callId}/enact`, { enactmentRef: `Law 1/${NEXT}`, versionId: parl.body.id });
  assert.deepEqual([en.body.status, en.body.total], ["ENACTED", 24_500_000]);
  const enacted = await q("SELECT allotment::float8 AS a, activity_id FROM budget_lines WHERE year = $1 AND economic = '2221' AND spending_unit_id = 'SU-0203-01'", [NEXT]);
  assert.equal(enacted[0].a, 7_500_000, "the line as voted");
  assert.ok(enacted[0].activity_id, "and still tied to its activity");
});

test("FP 1.4.1/1.4.2: one twelfth a month by default; figures must add up; redistribution keeps the classification total; supplementary needs the law and a second officer", async () => {
  assert.deepEqual(equalMonths(1000).slice(10), [83.33, 83.37]);
  const edu = await app.as("min.education"), mof = await app.as("budget.mof"), head = await app.as("budget.head");
  const ap = (await edu.get("/api/apportionment")).body.find((l: any) => l.id === "0410-05-2212");
  assert.deepEqual([ap.custom, ap.months[0], Math.round(ap.months.reduce((a: number, b: number) => a + b, 0) * 100) / 100], [false, 333_333.33, 4_000_000]);
  const months = Array(12).fill(300_000); months[11] = 700_000;
  assert.equal((await edu.post("/api/apportionment/0410-05-2212", { months: Array(12).fill(1) })).body.error, "apportion.total_mismatch");
  assert.equal((await edu.post("/api/apportionment/0410-05-2212", { months })).status, 200);
  assert.equal((await (await app.as("min.health")).post("/api/apportionment/0410-05-2212", { months })).status, 403);

  const bad = await edu.post("/api/budget-revisions", { kind: "REDISTRIBUTION", reason: "Move teaching materials to Damascus", lines: [{ lineId: "0410-05-2212", delta: -500_000 }, { lineId: "0410-06-2241", delta: 500_000 }] });
  assert.equal(bad.body.details.errors[0].code, "apportion.classification_total_changes");
  const r = await edu.post("/api/budget-revisions", { kind: "REDISTRIBUTION", reason: "Move teaching materials to Damascus", lines: [{ lineId: "0410-05-2212", delta: -500_000 }, { lineId: "0410-06-2212", delta: 500_000 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await mof.post(`/api/budget-revisions/${r.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const a = await q("SELECT id, allotment::float8 AS a FROM budget_lines WHERE id IN ('0410-05-2212','0410-06-2212') ORDER BY id");
  assert.deepEqual(a.map((x: any) => x.a), [3_500_000, 3_500_000]);
  const after = (await edu.get("/api/apportionment")).body.find((l: any) => l.id === "0410-05-2212");
  assert.equal(Math.round(after.months.reduce((s: number, m: number) => s + m, 0) * 100) / 100, 3_500_000, "the ministry's monthly figures follow the new allotment");

  assert.equal((await mof.post("/api/budget-revisions", { kind: "SUPPLEMENTARY", reason: "Supplementary budget for school heating", lines: [{ lineId: "0410-06-2241", delta: 800_000 }] })).body.error, "apportion.legal_ref_required");
  const sb = await mof.post("/api/budget-revisions", { kind: "SUPPLEMENTARY", legalRef: "Law 7 (supplementary)", reason: "Supplementary budget for school heating", lines: [{ lineId: "0410-06-2241", delta: 800_000 }] });
  assert.equal((await mof.post(`/api/budget-revisions/${sb.body.id}/decision`, { decision: "approve" })).body.error, "document.segregation_of_duties");
  assert.equal((await head.post(`/api/budget-revisions/${sb.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  assert.equal((await q("SELECT allotment::float8 AS a FROM budget_lines WHERE id = '0410-06-2241'"))[0].a, 2_000_000);
});

test("FP 1.5: three tiers – Treasury warrant to the ministry, sub-warrant to the unit within the classification, sub-sub-warrant to an agency; withdrawals within what is unspent", async () => {
  const mof = await app.as("budget.mof"), tre = await app.as("treasury.hq"), edu = await app.as("min.education"), dep = await app.as("dep.education");
  const su = await app.as("su.education"), su2 = await app.as("su2.education");
  const w = await mof.post("/api/warrants", { ministryId: "MIN-0410", quarter: Q, lines: [{ lineId: "0410-05-2212", amount: 2_000_000 }, { lineId: "0410-06-2212", amount: 1_000_000 }] });
  assert.equal((await tre.post(`/api/warrants/${w.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const l = (await q("SELECT warranted::float8 AS w, released::float8 AS r FROM budget_lines WHERE id = '0410-05-2212'"))[0];
  assert.deepEqual([l.w, l.r], [2_000_000, 0], "with three tiers the unit cannot spend until the ministry passes it on");

  assert.equal((await edu.post("/api/sub-warrants", { tier: 2, month: MONTH, recipientId: "SU-0410-05", lines: [{ lineId: "0410-05-2212", amount: 3_100_000 }] })).body.details.errors[0].code, "funds.over_warrant");
  assert.equal((await edu.post("/api/sub-warrants", { tier: 2, month: MONTH, recipientId: "SU-0203-01", lines: [{ lineId: "0410-05-2212", amount: 1 }] })).body.error, "funds.recipient_not_under_issuer");
  const sw = await edu.post("/api/sub-warrants", { tier: 2, month: MONTH, recipientId: "SU-0410-05", lines: [{ lineId: "0410-05-2212", amount: 2_500_000 }] });
  assert.equal(sw.status, 200, JSON.stringify(sw.body));
  assert.equal((await edu.post(`/api/sub-warrants/${sw.body.id}/decision`, { decision: "approve" })).body.error, "document.segregation_of_duties");
  assert.equal((await dep.post(`/api/sub-warrants/${sw.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED", "the classification's warrant is shared: 2.5M from 3M warranted");
  assert.equal((await q("SELECT released::float8 AS r FROM budget_lines WHERE id = '0410-05-2212'"))[0].r, 2_500_000);

  // Treasury withdrawal: only what the ministry has not passed on
  const over = await mof.post("/api/warrants", { ministryId: "MIN-0410", quarter: Q, kind: "WITHDRAWAL", note: "Cash shortfall this quarter", lines: [{ lineId: "0410-06-2212", amount: 600_000 }] });
  assert.equal(over.body.details.errors[0].code, "release.over_unspent");
  const wd = await mof.post("/api/warrants", { ministryId: "MIN-0410", quarter: Q, kind: "WITHDRAWAL", note: "Cash shortfall this quarter", lines: [{ lineId: "0410-06-2212", amount: 500_000 }] });
  assert.equal((await tre.post(`/api/warrants/${wd.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  assert.equal((await q("SELECT warranted::float8 AS w FROM budget_lines WHERE id = '0410-06-2212'"))[0].w, 500_000);

  // sub-sub-warrant to the school complex; the unit's own spending cannot touch it
  const ssw = await su.post("/api/sub-warrants", { tier: 3, month: MONTH, recipientId: "SU-0410-05-01", lines: [{ lineId: "0410-05-2212", amount: 600_000 }] });
  assert.equal(ssw.status, 200, JSON.stringify(ssw.body));
  assert.equal((await su2.post(`/api/sub-warrants/${ssw.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const lines = (await su.get("/api/budget-lines")).body;
  assert.equal(lines.find((x: any) => x.id === "0410-05-2212").available, 1_900_000);
  const supplier = (await q("SELECT id FROM suppliers WHERE status = 'ACTIVE' ORDER BY id LIMIT 1"))[0].id;
  const tooMuch = await su.post("/api/commitments", { budgetLineId: "0410-05-2212", supplierId: supplier, description: "Science kits for the complex", amount: 700_000, agencyId: "SU-0410-05-01" });
  assert.equal(tooMuch.body.error, "commitment.insufficient_sub_warrant");
  const k = await su.post("/api/commitments", { budgetLineId: "0410-05-2212", supplierId: supplier, description: "Science kits for the complex", amount: 300_000, agencyId: "SU-0410-05-01" });
  assert.equal(k.status, 200, JSON.stringify(k.body));
  assert.equal((await su.post("/api/sub-warrants", { tier: 3, kind: "WITHDRAWAL", month: MONTH, recipientId: "SU-0410-05-01", note: "Complex closed for repairs", lines: [{ lineId: "0410-05-2212", amount: 400_000 }] })).body.details.errors[0].code, "release.over_unspent");
  const back = await su.post("/api/sub-warrants", { tier: 3, kind: "WITHDRAWAL", month: MONTH, recipientId: "SU-0410-05-01", note: "Complex closed for repairs", lines: [{ lineId: "0410-05-2212", amount: 250_000 }] });
  assert.equal((await su2.post(`/api/sub-warrants/${back.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");

  const reg = (await edu.get("/api/funds-register")).body;
  const c = reg.classifications.find((x: any) => x.economic === "2212" && x.programme === "P12");
  assert.deepEqual([c.warranted, c.released, c.to_agencies, c.warrantNotSubWarranted], [2_500_000, 2_500_000, 350_000, 0]);
  const csv = await fetch(`${app.base}/api/funds-register?format=csv`, { headers: { authorization: `Bearer ${await token("min.education")}` } });
  assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
});

test("FP 1.5.5: requirement from forecasts and apportionment, adjusted by percent or amount, issued one sub-warrant per unit and printed together", async () => {
  const rows = [{ requirement: 1000, fund: "01", programme: "P12", economic: "2212", spending_unit_id: "A" }, { requirement: 500, fund: "01", programme: "P12", economic: "2241", spending_unit_id: "B" }];
  const adj = applyAdjustments(rows, [{ by: "percent", value: -5, economic: "22" }, { by: "amount", value: -100, spendingUnitId: "B" }]);
  assert.deepEqual(adj.map(r => r.adjusted), [950, 375]);
  const mof = await app.as("budget.mof"), tre = await app.as("treasury.hq"), edu = await app.as("min.education"), dep = await app.as("dep.education");
  const w = await mof.post("/api/warrants", { ministryId: "MIN-0410", quarter: Q, lines: [{ lineId: "0410-05-2212", amount: 1_000_000 }, { lineId: "0410-06-2212", amount: 1_000_000 }] });
  await tre.post(`/api/warrants/${w.body.id}/decision`, { decision: "approve" });
  const p0 = (await edu.post("/api/sub-warrants/prepare", { month: 8, adjustments: [{ by: "percent", value: -10, programme: "P12" }] })).body;
  assert.equal(p0.withinWarrant, false, "utilities have no Treasury warrant yet");
  assert.equal(p0.classifications.find((k: any) => k.economic === "2241").within, false);
  // the session's adjustments: 10% less on the programme, nothing for utilities this month
  const session = [{ by: "percent", value: -10, programme: "P12" }, { by: "percent", value: -100, economic: "2241" }];
  const p = (await edu.post("/api/sub-warrants/prepare", { month: 8, adjustments: session })).body;
  const a = p.rows.find((r: any) => r.line === "0410-05-2212"), d = p.rows.find((r: any) => r.line === "0410-06-2212");
  assert.deepEqual([a.source, a.requirement, a.adjusted], ["FORECAST", 600_000, 540_000]);
  assert.equal(d.source, "APPORTIONMENT");
  assert.equal(p.withinWarrant, true);
  const big = await edu.post("/api/sub-warrants/batch", { month: 8, adjustments: [{ by: "amount", value: 5_000_000, programme: "P12" }] });
  assert.ok(["funds.over_warrant", "funds.nothing_required"].includes(big.body.error) || big.status === 200);
  const b = await edu.post("/api/sub-warrants/batch", { month: 8, adjustments: session, spendingUnits: ["SU-0410-05", "SU-0410-06"] });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.ok(b.body.subWarrants.length >= 1 && b.body.subWarrants.length <= 2, "one sub-warrant per unit");
  for (const s of b.body.subWarrants) assert.equal((await dep.post(`/api/sub-warrants/${s.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const pdf = await fetch(`${app.base}/api/sub-warrants/batch/${encodeURIComponent(b.body.batch)}/print?lang=ar`, { headers: { authorization: `Bearer ${await token("min.education")}` } });
  assert.equal(pdf.status, 200);
  assert.ok(Buffer.from(await pdf.arrayBuffer()).subarray(0, 8).toString() === "%PDF-1.4");
});

async function token(user: string) {
  return (await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) })).json()).token;
}

test("FP 1.6.2: the Budget Book – from the enacted budget and from a version – PDF/A, logged", async () => {
  const t = await token("budget.mof");
  for (const path of [`/api/budget-book?year=${new Date().getFullYear()}&lang=ar`, `/api/budget-book?year=${NEXT}&lang=en`]) {
    const r = await fetch(app.base + path, { headers: { authorization: `Bearer ${t}` } });
    assert.equal(r.status, 200, path);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf.subarray(0, 8).toString(), "%PDF-1.4");
    assert.ok(r.headers.get("x-zc-verify-code"));
  }
  const v = (await (await app.as("budget.mof")).get(`/api/budget-calls/${callId}/versions`)).body[0];
  assert.equal((await fetch(`${app.base}/api/budget-book?version=${v.id}&lang=fr`, { headers: { authorization: `Bearer ${t}` } })).status, 200);
  assert.equal((await fetch(`${app.base}/api/budget-book?year=${NEXT}`, { headers: { authorization: `Bearer ${await token("su.health")}` } })).status, 403);
  assert.ok((await q("SELECT 1 FROM print_log WHERE form = 'budget-book'")).length >= 3);
});
