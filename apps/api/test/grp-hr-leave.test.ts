/**
 * GRP 8 – leave by the Syrian rules in the RFP (section 3.10.6): kinds, limits, documents, and the
 * approval chain by kind and length, with who may sign each step.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const NY = new Date().getUTCFullYear() + 1;
/** The n-th working day (Sunday to Thursday) of next year from 1 February. */
function wd(n: number) { let t = Date.parse(`${NY}-02-01T00:00:00Z`), k = 0; for (;;) { if (![5, 6].includes(new Date(t).getUTCDay())) { k++; if (k === n) break; } t += 864e5; } return new Date(t).toISOString().slice(0, 10); }
const day = (offset: number, from = `${NY}-03-01`) => new Date(Date.parse(from + "T00:00:00Z") + offset * 864e5).toISOString().slice(0, 10);
const doc = (n = "DOC-1") => ({ number: n, issuedOn: new Date(Date.now() - 864e5).toISOString().slice(0, 10), issuer: "Civil registry" });

test("administrative leave by years of service and age; hourly leave and its conversion", async () => {
  const hr2 = await app.as("hr.mof");
  const Y = new Date().getUTCFullYear();
  const expected = (hire: string, birth: string) => {
    const yrs = (d: string) => { const x = new Date(d); let n = Y - x.getUTCFullYear(); if (x.getUTCMonth() > 0 || x.getUTCDate() > 1) n--; return n; };
    const s = yrs(hire), age = yrs(birth);
    return age >= 50 ? 30 : s >= 20 ? 30 : s >= 10 ? 26 : s >= 5 ? 21 : 15;
  };
  for (const no of ["EMP-00003", "EMP-00005", "EMP-00004", "EMP-00008"]) {
    const e = (await q("SELECT hire_date::text AS h, birth_date::text AS b FROM payroll_employees WHERE employee_no = $1", [no]))[0];
    const got = (await hr2.get(`/api/hr/employees/${no}`)).body.leave.find((x: any) => x.kind === "ANNUAL").entitled;
    assert.equal(got, expected(e.h, e.b), `${no} hired ${e.h}, born ${e.b}`);
  }
  // hourly leave: at most 2 hours, line manager only; more than 2 hours becomes a day of administrative leave
  const me = await app.as("emp.00003"), mgr = await app.as("emp.00001");
  const { leaveBalance } = await import("../src/modules/hr/hr.leave.js");
  const { db } = await import("../src/db/index.js");
  const before = (await leaveBalance(db(), "EMP-00003", NY)).find((x: any) => x.kind === "ANNUAL").used;
  const h = await me.post("/api/portal/leave", { kind: "HOURLY", from: wd(1), hours: 2, note: "Bank appointment" });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.deepEqual([h.body.kind, h.body.hours, h.body.chain], ["HOURLY", 2, ["LINE_MANAGER"]]);
  assert.equal((await mgr.post(`/api/portal/team/leave/${h.body.id}/endorse`, { decision: "endorse" })).body.status, "APPROVED");
  const conv = await me.post("/api/portal/leave", { kind: "HOURLY", from: wd(2), hours: 4 });
  assert.deepEqual([conv.body.kind, conv.body.days, conv.body.converted], ["ANNUAL", 1, true]);
  assert.equal((await me.post("/api/portal/leave", { kind: "HOURLY", from: wd(3), hours: 9 })).body.error, "hr.invalid_hours");
  const h2 = (await me.post("/api/portal/leave", { kind: "HOURLY", from: wd(4), hours: 2 })).body;
  await mgr.post(`/api/portal/team/leave/${h2.id}/endorse`, { decision: "endorse" });
  // every 7 hours of hourly leave count as a day of administrative leave
  const nb = await leaveBalance(db(), "EMP-00003", NY);
  const ann = nb.find((x: any) => x.kind === "ANNUAL"), hrs = nb.find((x: any) => x.kind === "HOURLY");
  assert.equal(hrs.used, 4);
  assert.equal(Math.round((ann.used - before) * 100) / 100, Math.round((1 + 4 / 7) * 100) / 100);
});

test("the approval chain by length: 1–3 days line manager; 4–7 deputy minister; over 7 assistant minister then minister", async () => {
  const hr = await app.as("hr.health"), mgr = await app.as("emp.00001"), dep = await app.as("dep.health"), asst = await app.as("asst.health"), min = await app.as("min.health");
  const four = await hr.post("/api/hr/leave", { employeeNo: "EMP-00013", kind: "ANNUAL", from: wd(10), to: wd(14) });
  assert.equal(four.status, 200, JSON.stringify(four.body));
  assert.deepEqual(four.body.chain, ["LINE_MANAGER", "DEPUTY_MINISTER"]);
  // the deputy cannot sign before the line manager; the assistant minister is not on this chain
  assert.equal((await dep.post(`/api/hr/leave/${four.body.id}/decision`, { decision: "approve" })).body.error, "hr.leave_with_manager");
  await mgr.post(`/api/portal/team/leave/${four.body.id}/endorse`, { decision: "endorse" });
  assert.equal((await asst.post(`/api/hr/leave/${four.body.id}/decision`, { decision: "approve" })).status, 403);
  assert.equal((await min.post(`/api/hr/leave/${four.body.id}/decision`, { decision: "approve" })).status, 403, "the ministry has a deputy minister: the minister does not act");
  assert.equal((await dep.post(`/api/hr/leave/${four.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const steps = (await q("SELECT steps FROM leave_requests WHERE id = $1", [four.body.id]))[0].steps;
  assert.deepEqual(steps.map((s: any) => [s.step, s.decision, s.by]), [["LINE_MANAGER", "approve", "emp.00001"], ["DEPUTY_MINISTER", "approve", "dep.health"]]);
  // over 7 days: the assistant minister rejects with a reason
  const ten = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00013", kind: "ANNUAL", from: wd(20), to: wd(28) })).body;
  assert.deepEqual(ten.chain, ["LINE_MANAGER", "ASSISTANT_MINISTER", "MINISTER"]);
  await mgr.post(`/api/portal/team/leave/${ten.id}/endorse`, { decision: "endorse" });
  assert.equal((await asst.post(`/api/hr/leave/${ten.id}/decision`, { decision: "reject" })).body.error, "hr.reason_required");
  assert.equal((await asst.post(`/api/hr/leave/${ten.id}/decision`, { decision: "reject", reason: "The vaccination campaign runs those weeks" })).body.status, "REJECTED");
});

test("where a title is missing the minister acts; a line manager without an account is recorded by HR", async () => {
  // Ministry of Education without a deputy minister in post (the sample deputy's title is lifted for the test),
  // and the line manager (EMP-00002) has no portal account
  await q("UPDATE users SET approval_title = NULL WHERE username = 'dep.education'");
  const hr = await app.as("hr.mof"), min = await app.as("min.education");
  const r = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00004", kind: "ANNUAL", from: wd(30), to: wd(34) })).body;
  assert.deepEqual(r.chain, ["LINE_MANAGER", "DEPUTY_MINISTER"]);
  assert.equal((await min.post(`/api/hr/leave/${r.id}/decision`, { decision: "approve" })).body.error, "hr.leave_with_manager");
  const lm = (await hr.post(`/api/hr/leave/${r.id}/decision`, { decision: "approve" })).body;
  assert.equal(lm.acting, "recorded from the line manager's signed form");
  const d = (await min.post(`/api/hr/leave/${r.id}/decision`, { decision: "approve" })).body;
  assert.deepEqual([d.status, d.acting], ["APPROVED", "acting as deputy minister"]);
  await q("UPDATE users SET approval_title = 'DEPUTY_MINISTER' WHERE username = 'dep.education'");
  // an official without a line manager: that step is skipped and recorded so
  const self = (await (await app.as("hr.health")).post("/api/hr/leave", { employeeNo: "EMP-00001", kind: "ANNUAL", from: wd(40), to: wd(40) })).body;
  assert.equal(self.status, "APPROVED");
  assert.equal((await q("SELECT steps FROM leave_requests WHERE id = $1", [self.id]))[0].steps[0].note, "no line manager on record");
});

test("marriage, bereavement, Hajj, sick, maternity, extended maternity, nursing hour, unpaid: limits, documents, chains", async () => {
  const hr = await app.as("hr.health"), mgr = await app.as("emp.00001"), asst = await app.as("asst.health"), dep = await app.as("dep.health");
  // marriage: the document, 7 days once; the line manager only gives an opinion, the assistant minister decides
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00009", kind: "MARRIAGE", from: day(0), to: day(6) })).body.error, "hr.document_required");
  const m = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00009", kind: "MARRIAGE", from: day(0), to: day(6), document: doc("MC-2027-11") })).body;
  assert.deepEqual([m.days, m.chain], [7, ["LINE_MANAGER_OPINION", "ASSISTANT_MINISTER"]]);
  const op = (await mgr.post(`/api/portal/team/leave/${m.id}/endorse`, { decision: "refuse", note: "Busy period for the clinic, but it is her right" })).body;
  assert.equal(op.status, "SUBMITTED", "an unfavourable opinion does not stop the request");
  assert.equal((await asst.post(`/api/hr/leave/${m.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00009", kind: "MARRIAGE", from: day(60), to: day(62), document: doc() })).body.error, "hr.leave_once_only");
  // bereavement: only for the listed relatives, 5 days
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00013", kind: "BEREAVEMENT", from: day(10), to: day(14), document: doc(), relation: "COUSIN" })).body.error, "hr.relation_not_covered");
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00013", kind: "BEREAVEMENT", from: day(10), to: day(16), document: doc(), relation: "FATHER" })).body.error, "hr.leave_exceeds_balance");
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00013", kind: "BEREAVEMENT", from: day(10), to: day(14), document: doc(), relation: "FATHER" })).status, 200);
  // Hajj: once, 30 days (7 for the Christian pilgrimage), deputy minister
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00005", kind: "HAJJ", from: day(20), to: day(49), document: doc() })).body.error, "hr.variant_required");
  const hj = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00005", kind: "HAJJ", from: day(20), to: day(49), document: doc("HJ-77"), variant: "HAJJ" })).body;
  assert.deepEqual([hj.days, hj.chain], [30, ["DEPUTY_MINISTER"]]);
  assert.equal((await dep.post(`/api/hr/leave/${hj.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  // sick leave: at most 180 days in a row
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00013", kind: "SICK", from: `${NY}-04-01`, to: `${NY}-10-01`, document: doc() })).body.error, "hr.leave_too_long");
  // maternity (women only), then extended maternity straight after it, unpaid
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00013", kind: "MATERNITY", from: day(100), to: day(150), document: doc() })).body.error, "hr.leave_not_applicable");
  const mat = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00011", kind: "MATERNITY", from: day(100), to: day(219), document: doc("BC-5") })).body;
  assert.equal(mat.days, 120);
  await mgr.post(`/api/portal/team/leave/${mat.id}/endorse`, { decision: "endorse" });
  await asst.post(`/api/hr/leave/${mat.id}/decision`, { decision: "approve" });
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00011", kind: "EXTENDED_MATERNITY", from: day(225), to: day(250) })).body.error, "hr.leave_must_follow");
  const ext = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00011", kind: "EXTENDED_MATERNITY", from: day(220), to: day(249) })).body;
  assert.deepEqual([ext.days, ext.chain], [30, ["DEPUTY_MINISTER"]]);
  // nursing hour: one hour a day until the child is one; the line manager is informed, nothing to approve
  assert.equal((await hr.post("/api/hr/leave", { employeeNo: "EMP-00007", kind: "NURSING", from: `${NY}-02-01`, to: `${NY}-12-31`, document: doc(), childBirth: `${NY - 1}-12-20` })).body.error, "hr.child_over_one");
  const nur2 = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00007", kind: "NURSING", from: `${NY}-02-01`, to: `${NY}-06-30`, document: doc(), childBirth: `${NY - 1}-12-20` })).body;
  assert.deepEqual([nur2.status, nur2.chain], ["APPROVED", ["INFORM_LINE_MANAGER"]]);
  // unpaid leave: 1,800 days over a career
  assert.equal((await (await app.as("emp.00003")).get("/api/portal/leave")).body.balance.find((b: any) => b.kind === "UNPAID").entitled, 1800);
});

test("leave steps past their time limit are flagged once", async () => {
  const hr = await app.as("hr.health");
  const r = (await hr.post("/api/hr/leave", { employeeNo: "EMP-00009", kind: "ANNUAL", from: wd(60), to: wd(60) })).body;
  await q(`UPDATE leave_requests SET steps = jsonb_set(steps, '{0,due}', '"2020-01-01"') WHERE id = $1`, [r.id]);
  const { runLeaveAlerts } = await import("../src/modules/hr/hr.talent.js");
  const a = await runLeaveAlerts();
  assert.ok(a.raised >= 1);
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM hr_alerts WHERE kind = $1", [`LEAVE_STEP:${r.ref}:LINE_MANAGER`]))[0].n, 1);
  await runLeaveAlerts();
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM hr_alerts WHERE kind = $1", [`LEAVE_STEP:${r.ref}:LINE_MANAGER`]))[0].n, 1, "raised once");
});
