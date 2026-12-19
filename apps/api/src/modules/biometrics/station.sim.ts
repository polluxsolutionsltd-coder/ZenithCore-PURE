/**
 * DEMONSTRATION ONLY (DEMO_MODE=1): a simulated enrolment station and identification system.
 * No fingerprint or face is captured. The person demonstrating chooses what the identification
 * system "found" (a clean enrolment, a match with another employee, a proof of life that
 * matches or not), and the result goes through the same partner interface as a real ABIS:
 * idempotency key, correlation ID, message log, validation and audit trail.
 */
import http from "node:http";
import crypto from "node:crypto";
import { db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { ApiClient, idempotentInbound } from "../integration/gateway.service.js";
import { ingestEnrolment, ingestVerification } from "./biometrics.service.js";

export async function simulateStation(u: AuthUser, input: any, correlationId: string, res: http.ServerResponse) {
  if (!["HR_OFFICER", "ADMIN"].includes(u.role)) throw forbidden();
  const i = input ?? {};
  const client = (await db().query("SELECT id, name, scopes, rate_per_minute FROM api_clients WHERE id = 'ABIS' AND active")).rows[0] as ApiClient | undefined;
  if (!client) throw badRequest("biometric.no_abis_client");
  const emp = (await db().query("SELECT employee_no, national_id FROM payroll_employees WHERE employee_no = $1", [i.employeeNo])).rows[0];
  if (!emp) throw badRequest("biometric.unknown_employee");
  const now = new Date().toISOString(), tag = crypto.randomUUID().slice(0, 8).toUpperCase();
  let msgType: string, body: any, run: () => Promise<any>;
  if (i.action === "enrol") {
    if (!["clean", "duplicate", "poor"].includes(i.outcome)) throw badRequest("biometric.invalid_simulation");
    if (i.outcome === "duplicate" && (typeof i.matchEmployeeNo !== "string" || i.matchEmployeeNo === emp.employee_no)) throw badRequest("biometric.invalid_simulation");
    body = {
      stationId: i.stationId, employeeNo: emp.employee_no, nationalId: emp.national_id, enrolmentRef: `SIM-ENR-${tag}`,
      modalities: ["FINGER", "FACE"], quality: i.outcome === "poor" ? 22 : 78, capturedAt: now,
      matches: i.outcome === "duplicate" ? [{ employeeNo: i.matchEmployeeNo, score: 0.981 }] : [],
    };
    msgType = "biometric.enrolment";
    run = () => ingestEnrolment(client.id, correlationId, body);
  } else if (i.action === "verify") {
    if (!["match", "no_match"].includes(i.outcome)) throw badRequest("biometric.invalid_simulation");
    body = { stationId: i.stationId, employeeNo: emp.employee_no, verificationRef: `SIM-VER-${tag}`, purpose: "PROOF_OF_LIFE",
      result: i.outcome === "match" ? "MATCH" : "NO_MATCH", score: i.outcome === "match" ? 0.973 : 0.12, verifiedAt: now };
    msgType = "biometric.verification";
    run = () => ingestVerification(client.id, correlationId, body);
  } else throw badRequest("biometric.invalid_simulation");
  const out = await idempotentInbound({ client, msgType, key: `SIM-${tag}`, body, correlationId, res, run });
  return { simulated: true, sent: body, response: out.body };
}
