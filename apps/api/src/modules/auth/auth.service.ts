import { db, tx } from "../../db/index.js";
import { READ_ONLY } from "../users/groups.service.js";
import { AuthUser, unauthorized } from "../../lib/http.js";
import { checkPasswordAsync, signToken, verifyToken } from "../../lib/security.js";
import { audit } from "../audit/audit.service.js";

export async function login(username: string, password: string) {
  const r = await db().query("SELECT * FROM users WHERE username = $1 AND active", [String(username ?? "").trim().toLowerCase()]);
  const u = r.rows[0];
  if (!u || !(await checkPasswordAsync(String(password ?? ""), u.password_hash))) {
    await tx(c => audit(c, { actor: String(username ?? "?"), action: "auth.login_failed", entity: "user", entityId: String(username ?? "?") }));
    throw unauthorized("auth.invalid_credentials");
  }
  await tx(c => audit(c, { actor: u.username, action: "auth.login", entity: "user", entityId: u.id }));
  const token = signToken({ sub: u.id, username: u.username, role: u.role, org: u.org_id, name: u.full_name_en });
  return { token, user: await profile(u.id) };
}

export function userFromToken(header?: string): AuthUser | undefined {
  if (!header?.startsWith("Bearer ")) return undefined;
  const p = verifyToken(header.slice(7));
  if (!p || p.mfa || typeof p.sub !== "number") return undefined; // a pending second-step token is not a session
  return { id: p.sub, sid: typeof p.sid === "string" ? p.sid : undefined, username: p.username, role: p.role, orgId: p.org, name: p.name, iat: typeof p.ims === "number" ? p.ims : (p.iat ?? 0) * 1000, enroll: p.enroll === true || undefined };
}

export async function profile(id: number) {
  const r = await db().query(
    `SELECT u.id, u.username, u.full_name_en, u.full_name_ar, u.role, u.lang, u.org_id, u.employee_no,
            o.name_en AS org_en, o.name_ar AS org_ar, o.name_fr AS org_fr, o.kind AS org_kind,
            (u.employee_no IS NOT NULL AND EXISTS (SELECT 1 FROM payroll_employees x WHERE x.line_manager = u.employee_no AND x.active)) AS is_manager,
            u.user_group, g.name_en AS group_en, g.name_ar AS group_ar, g.name_fr AS group_fr, u.access_profile, p.rights AS profile_rights
       FROM users u JOIN orgs o ON o.id = u.org_id LEFT JOIN user_groups g ON g.code = u.user_group LEFT JOIN access_profiles p ON p.code = u.access_profile WHERE u.id = $1`, [id]);
  const me = r.rows[0];
  // a read-only role sees the screens of the role it reads as (RFP 2.1.7)
  const ro = me ? READ_ONLY[me.role] : undefined;
  return me && { ...me, read_only: !!ro, read_as: ro?.as ?? null, read_paths: ro?.paths ?? null };
}

/** Rehearsal helper: lists demo accounts (only when DEMO_MODE=1). */
export async function demoUsers() {
  const r = await db().query(
    `SELECT u.username, u.role, u.full_name_en, u.full_name_ar, o.name_en AS org_en, o.name_ar AS org_ar, o.name_fr AS org_fr
       FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.active ORDER BY u.id`);
  return r.rows;
}
