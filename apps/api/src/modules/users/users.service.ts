/**
 * D4/D5 – user and role administration, password policy and login protection.
 */
import crypto from "node:crypto";
import { db, tx } from "../../db/index.js";
import { AppError, AuthUser, badRequest, conflict, forbidden, notFound, unauthorized } from "../../lib/http.js";
import { checkPasswordAsync, hashPassword, signToken } from "../../lib/security.js";
import { audit } from "../audit/audit.service.js";
import { profile } from "../auth/auth.service.js";
import { afterPassword, failAttempt } from "../security/security.service.js";
import { ClientInfo, checkWorkstation, workstationFailed } from "../security/sessions.service.js";

/** Which organisation kinds each role may belong to. */
export const ROLE_ORG: Record<string, string[]> = {
  SPENDING_UNIT: ["SPENDING_UNIT"], MINISTRY_APPROVER: ["MINISTRY"], FIN_CONTROLLER: ["CONTROLLER"],
  REGIONAL_TREASURY: ["REGIONAL_TREASURY"], TREASURY_HQ: ["TREASURY_HQ"], ADMIN: ["MOF"], AUDITOR: ["AUDIT"],
  REVENUE_OFFICER: ["REGIONAL_TREASURY", "TREASURY_HQ"], HELPDESK: ["MOF"], HR_OFFICER: ["MINISTRY", "MOF"], BUDGET_DIRECTOR: ["MOF"], ACCOUNTANT: ["TREASURY_HQ", "MOF"], PROCUREMENT_OFFICER: ["MINISTRY"], STORES_OFFICER: ["MINISTRY"], PENSION_OFFICER: ["MOF"], DEBT_OFFICER: ["MOF"], EMPLOYEE: ["MINISTRY", "MOF"],
  // read-only roles (RFP 2.1.7)
  DEV_PARTNER: ["EXTERNAL"], TOP_MANAGEMENT: ["MINISTRY", "MOF"], SUPER_USER: ["MOF"],
  // a supplier's own user on the claims portal (FP 4.2.1)
  SUPPLIER: ["EXTERNAL"],
};

const MAX_FAILED = () => Number(process.env.LOGIN_MAX_FAILED ?? 5);
const LOCK_MINUTES = () => Number(process.env.LOGIN_LOCK_MINUTES ?? 15);

/** At least 10 characters with letters and digits; not the username. */
export function passwordAcceptable(pw: string, username: string) {
  return typeof pw === "string" && pw.length >= 10 && /[A-Za-z]/.test(pw) && /\d/.test(pw) && !pw.toLowerCase().includes(username.toLowerCase());
}

/** Sign-in with lock-out after repeated failures (the lock and every attempt are audited). */
export async function login(username: string, password: string, info?: ClientInfo) {
  const name = String(username ?? "").trim().toLowerCase();
  if (info) await checkWorkstation(info);
  const u = (await db().query("SELECT * FROM users WHERE username = $1 AND active", [name])).rows[0];
  if (u?.locked_until && new Date(u.locked_until) > new Date()) {
    await tx(c => audit(c, { actor: name, action: "auth.login_locked", entity: "user", entityId: u.id }));
    throw new AppError(423, "auth.locked", undefined, { until: u.locked_until });
  }
  if (!u || !(await checkPasswordAsync(String(password ?? ""), u.password_hash))) {
    await tx(async c => {
      if (u) await failAttempt(c, u, "auth.login_failed", info);
      else {
        await audit(c, { actor: name || "?", action: "auth.login_failed", entity: "user", entityId: name || "?", data: info ? { workstation: info.workstation, ip: info.ip } : undefined });
        if (info) await workstationFailed(c, info, name);
      }
    });
    throw unauthorized("auth.invalid_credentials");
  }
  // password accepted: a second step if the user has two-step sign-in, otherwise the session starts
  return afterPassword(u, info);
}

export async function listUsers() {
  return (await db().query(
    `SELECT u.id, u.username, u.role, u.org_id, u.full_name_en, u.full_name_ar, u.active, u.locked_until, u.must_change_password, u.created_at,
            o.name_en AS org_en, o.name_ar AS org_ar, o.name_fr AS org_fr, u.user_group, u.access_profile
       FROM users u JOIN orgs o ON o.id = u.org_id ORDER BY u.id`)).rows;
}

export async function listOrgs() {
  return (await db().query("SELECT id, kind, parent_id, name_en, name_ar, name_fr FROM orgs ORDER BY id")).rows;
}

const tempPassword = () => "Zc" + crypto.randomBytes(6).toString("base64url") + "7";

export async function createUser(admin: AuthUser, input: { username: string; role: string; orgId: string; fullNameEn: string; fullNameAr: string; supplierId?: number }) {
  const username = String(input.username ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9._-]{2,39}$/.test(username)) throw badRequest("users.invalid_username");
  if (!ROLE_ORG[input.role]) throw badRequest("users.invalid_role");
  // an official's portal account is tied to their staff record and opened by HR
  if (input.role === "EMPLOYEE") throw badRequest("users.employee_via_hr");
  if (!input.fullNameEn?.trim() || !/[؀-ۿ]/.test(input.fullNameAr ?? "")) throw badRequest("users.names_required");
  return tx(async c => {
    const org = (await c.query("SELECT kind FROM orgs WHERE id = $1", [input.orgId])).rows[0];
    if (!org || !ROLE_ORG[input.role].includes(org.kind)) throw badRequest("users.role_org_mismatch");
    if ((await c.query("SELECT 1 FROM users WHERE username = $1", [username])).rows.length) throw conflict("users.username_taken");
    // a supplier portal account belongs to one supplier of the register (FP 4.2.1)
    const supplierId = input.role === "SUPPLIER" ? Number(input.supplierId) : null;
    if (input.role === "SUPPLIER" && !(await c.query("SELECT 1 FROM suppliers WHERE id = $1 AND status = 'ACTIVE' AND employee_no IS NULL", [supplierId])).rows.length) throw badRequest("users.supplier_required");
    const pw = tempPassword();
    const r = (await c.query(
      `INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash, must_change_password, user_group, supplier_id)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,(SELECT code FROM user_groups WHERE $2 = ANY(roles) ORDER BY sort LIMIT 1),$7) RETURNING id`,
      [username, input.role, input.orgId, input.fullNameEn.trim(), input.fullNameAr.trim(), hashPassword(pw), supplierId])).rows[0];
    await audit(c, { actor: admin.username, action: "user.create", entity: "user", entityId: r.id, data: { username, role: input.role, orgId: input.orgId } });
    return { id: r.id, username, temporaryPassword: pw };
  });
}

export async function updateUser(admin: AuthUser, id: number, input: { active?: boolean; role?: string; orgId?: string; resetPassword?: boolean; unlock?: boolean }) {
  return tx(async c => {
    const u = (await c.query("SELECT * FROM users WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!u) throw notFound();
    if (id === admin.id && (input.active === false || (input.role && input.role !== u.role))) throw forbidden("users.not_on_self");
    const changes: Record<string, any> = {};
    if (input.role || input.orgId) {
      const role = input.role ?? u.role, orgId = input.orgId ?? u.org_id;
      if ((role === "EMPLOYEE") !== (u.role === "EMPLOYEE")) throw badRequest("users.employee_via_hr");
      if ((role === "SUPPLIER") !== (u.role === "SUPPLIER")) throw badRequest("users.supplier_required"); // portal accounts stay portal accounts
      const org = (await c.query("SELECT kind FROM orgs WHERE id = $1", [orgId])).rows[0];
      if (!ROLE_ORG[role] || !org || !ROLE_ORG[role].includes(org.kind)) throw badRequest("users.role_org_mismatch");
      await c.query(`UPDATE users SET role = $2, org_id = $3,
        user_group = CASE WHEN EXISTS (SELECT 1 FROM user_groups g WHERE g.code = users.user_group AND $2 = ANY(g.roles)) THEN user_group
                          ELSE (SELECT code FROM user_groups WHERE $2 = ANY(roles) ORDER BY sort LIMIT 1) END WHERE id = $1`, [id, role, orgId]);
      changes.role = { from: u.role, to: role }; changes.org = { from: u.org_id, to: orgId };
    }
    if (typeof input.active === "boolean" && input.active !== u.active) {
      await c.query("UPDATE users SET active = $2 WHERE id = $1", [id, input.active]);
      changes.active = input.active;
    }
    if (input.unlock) { await c.query("UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE id = $1", [id]); changes.unlocked = true; }
    let temporaryPassword: string | undefined;
    if (input.resetPassword) {
      temporaryPassword = tempPassword();
      await c.query("UPDATE users SET password_hash = $2, must_change_password = TRUE, locked_until = NULL, failed_logins = 0 WHERE id = $1", [id, hashPassword(temporaryPassword)]);
      changes.passwordReset = true;
    }
    await audit(c, { actor: admin.username, action: "user.update", entity: "user", entityId: id, data: changes });
    return { ok: true, temporaryPassword };
  });
}
