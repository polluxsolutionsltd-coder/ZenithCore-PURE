/**
 * GRP 7 – biometric enrolment and proof of life: results from the identification system
 * through the partner interface, duplicate cases investigated by MoF HR, and their effect
 * on payroll under the dated BIOMETRIC rule.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>, KEY: string;
before(async () => { app = await startApp(); KEY = (await import("../src/db/seed.js")).DEMO_ABIS_KEY; });
after(async () => app.stop());

const q = async (sql: string, vals: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, vals)).rows;
const nid = async (no: string) => (await q("SELECT national_id FROM payroll_employees WHERE employee_no = $1", [no]))[0].national_id;
let seq = 0;
async function abis(path: "enrolments" | "verifications", body: any, opts: { key?: string; idem?: string } = {}) {
  const r = await fetch(`${app.base}/api/v1/biometrics/${path}`, { method: "POST",
    headers: { "content-type": "application/json", "x-api-key": opts.key ?? KEY, "idempotency-key": opts.idem ?? `t-${Date.now()}-${++seq}` }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, headers: r.headers };
}
const enrolment = async (no: string, extra: any = {}) => ({ stationId: "ST-DAM-HLT-01", employeeNo: no, nationalId: await nid(no), enrolmentRef: `ABIS-T-${no}-${++seq}`,
  modalities: ["FINGER", "FACE"], quality: 80, capturedAt: new Date().toISOString(), matches: [], ...extra });
const Y = new Date().getFullYear();
const P = (m: number) => `${Y}-${String(m).padStart(2, "0")}`;
async function lineOf(period: string, ministry: string, no: string) {
  const hr = await app.as("hr.mof");
  const r = (await hr.post("/api/payroll/runs", { period, ministryId: ministry })).body;
  return (await hr.get(`/api/payroll/runs/${r.id}`)).body.lines.find((l: any) => l.employee_no === no);
}

test("the identification system's results are checked: key, station, identity, quality; a replay changes nothing", async () => {
  assert.equal((await abis("enrolments", await enrolment("EMP-00003"), { key: "zc-wrong-key-000000000000" })).status, 401);
  assert.equal((await abis("enrolments", await enrolment("EMP-00003", { stationId: "ST-NOWHERE-9" }))).body.error, "biometric.unknown_station");
  assert.equal((await abis("enrolments", await enrolment("EMP-00003", { nationalId: "00000000000" }))).body.error, "biometric.identity_mismatch");
  assert.equal((await abis("enrolments", await enrolment("EMP-00003", { quality: 25 }))).body.error, "biometric.low_quality");
  assert.equal((await abis("enrolments", await enrolment("EMP-00003", { modalities: ["DNA"] }))).body.error, "biometric.invalid_modalities");
  const body = await enrolment("EMP-00003");
  const a = await abis("enrolments", body, { idem: "enrol-emp3-1" });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.status, "ENROLLED");
  const b = await abis("enrolments", body, { idem: "enrol-emp3-1" });
  assert.equal(b.headers.get("idempotent-replay"), "true");
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM biometric_enrolments WHERE enrolment_ref = $1", [body.enrolmentRef]))[0].n, 1);
  assert.equal((await q("SELECT biometric_enrolled FROM payroll_employees WHERE employee_no = 'EMP-00003'"))[0].biometric_enrolled, true);
  const msg = await q("SELECT status FROM integration_messages WHERE partner = 'ABIS' AND idempotency_key = 'enrol-emp3-1'");
  assert.equal(msg[0].status, "PROCESSED", "logged in the integration monitor");
  // re-enrolment supersedes the earlier record
  assert.equal((await abis("enrolments", await enrolment("EMP-00003"))).body.status, "ENROLLED");
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM biometric_enrolments WHERE employee_no = 'EMP-00003' AND status = 'ENROLLED'"))[0].n, 1);
});

test("a match with another employee holds pay until MoF HR decides: cleared, or confirmed as a duplicate", async () => {
  const r = await abis("enrolments", await enrolment("EMP-00009", { matches: [{ employeeNo: "EMP-00001", score: 0.991 }] }));
  assert.equal(r.body.status, "DUPLICATE_SUSPECTED");
  assert.equal(r.body.cases.length, 1);
  assert.equal((await lineOf(P(4), "MIN-0203", "EMP-00009")).exclusion, "DUPLICATE_SUSPECTED");
  const cases = (await (await app.as("hr.mof")).get("/api/biometrics/cases?status=OPEN")).body;
  const k = cases.find((c: any) => c.employee_no === "EMP-00009");
  assert.equal(k.matched_employee_no, "EMP-00001");
  assert.equal((await (await app.as("hr.health")).post(`/api/biometrics/cases/${k.id}/decision`, { decision: "clear", reason: "Checked both people in person" })).status, 403, "only MoF HR");
  const mof = await app.as("hr.mof");
  assert.equal((await mof.post(`/api/biometrics/cases/${k.id}/decision`, { decision: "clear", reason: "short" })).body.error, "biometric.reason_required");
  assert.equal((await mof.post(`/api/biometrics/cases/${k.id}/decision`, { decision: "clear", reason: "Twins: both seen in person with their identity cards" })).body.status, "CLEARED");
  assert.equal((await lineOf(P(4), "MIN-0203", "EMP-00009")).included, true);

  // the sample case: EMP-00012 matched EMP-00004 – confirmed, the record stays out of payroll
  const sample = (await mof.get("/api/biometrics/cases?status=OPEN")).body.find((c: any) => c.employee_no === "EMP-00012");
  assert.equal((await mof.post(`/api/biometrics/cases/${sample.id}/decision`, { decision: "confirm", reason: "Same person paid twice under two names; record EMP-00012 to be ended" })).body.status, "CONFIRMED");
  assert.equal((await mof.post(`/api/biometrics/cases/${sample.id}/decision`, { decision: "clear", reason: "Changed my mind about this case" })).body.error, "biometric.case_decided");
  assert.equal((await lineOf(P(4), "MIN-0410", "EMP-00012")).exclusion, "DUPLICATE_CONFIRMED");
  assert.equal((await lineOf(P(4), "MIN-0410", "EMP-00004")).included, true);
});

test("once the rule requires it, unenrolled staff and overdue proof of life are not paid; a match renews proof of life", async () => {
  // the sample policy requires enrolment and a yearly proof of life from next January
  const next = `${Y + 1}-01`;
  assert.equal((await lineOf(P(4), "MIN-0203", "EMP-00015")).exclusion, null, "not required this year");
  assert.equal((await lineOf(next, "MIN-0203", "EMP-00015")).exclusion, "NO_BIOMETRIC");
  // an enrolment captured over a year before next January needs a fresh proof of life
  await q("UPDATE biometric_enrolments SET captured_at = $2 WHERE employee_no = $1 AND status = 'ENROLLED'", ["EMP-00005", `${Y - 1}-06-01`]);
  await q("DELETE FROM biometric_verifications WHERE employee_no = 'EMP-00005'");
  assert.equal((await lineOf(next, "MIN-0203", "EMP-00005")).exclusion, "PROOF_OF_LIFE_DUE");
  const v = (extra: any) => ({ stationId: "ST-DAM-HLT-01", employeeNo: "EMP-00005", verificationRef: `VER-T-${++seq}`, purpose: "PROOF_OF_LIFE", result: "MATCH", score: 0.96, verifiedAt: new Date().toISOString(), ...extra });
  assert.equal((await abis("verifications", v({ result: "NO_MATCH", score: 0.1 }))).status, 200);
  assert.equal((await lineOf(next, "MIN-0203", "EMP-00005")).exclusion, "PROOF_OF_LIFE_DUE", "a failed check proves nothing");
  assert.equal((await abis("verifications", v({}))).status, 200);
  // next year has no budget yet, so the line still waits for its budget line – but no longer for biometrics
  assert.equal((await lineOf(next, "MIN-0203", "EMP-00005")).exclusion, "NO_BUDGET_LINE");
  assert.equal((await abis("verifications", { ...v({}), employeeNo: "EMP-00015" })).body.error, "biometric.not_enrolled");
});

test("demonstration station: sends through the same interface, labelled simulated; stations are run by the administrator", async () => {
  const hr = await app.as("hr.health");
  const s = await hr.post("/api/demo/biometric-station", { action: "enrol", employeeNo: "EMP-00021", stationId: "ST-DAM-HLT-01", outcome: "poor" });
  assert.equal(s.body.error, "biometric.low_quality");
  const ok = await hr.post("/api/demo/biometric-station", { action: "enrol", employeeNo: "EMP-00021", stationId: "ST-DAM-HLT-01", outcome: "clean" });
  assert.equal(ok.body.simulated, true);
  assert.equal(ok.body.response.status, "ENROLLED");
  const act = (await hr.get("/api/biometrics/activity")).body;
  assert.equal(act[0].employee_no, "EMP-00021");
  const ov = (await hr.get("/api/biometrics/overview")).body;
  assert.equal(ov.rule.requiredForPay, false);
  assert.ok(ov.enrolled > 0 && ov.total >= ov.enrolled);
  assert.equal((await hr.post("/api/biometrics/stations", { id: "ST-HMS-HLT-01", name: "Homs station", orgId: "MIN-0203", location: "Homs" })).status, 403);
  const admin = await app.as("admin");
  assert.equal((await admin.post("/api/biometrics/stations", { id: "ST-HMS-HLT-01", name: "Homs station", orgId: "MIN-0203", location: "Homs, Health Directorate" })).status, 200);
  assert.equal((await admin.post("/api/biometrics/stations/ST-HMS-HLT-01/active", { active: false })).status, 200);
  assert.equal((await abis("enrolments", await enrolment("EMP-00023", { stationId: "ST-HMS-HLT-01" }))).body.error, "biometric.unknown_station", "an inactive station cannot send");
});
