/**
 * RFP 2.1.7: user groups and CRUD access profiles.
 *
 * Read-only roles. A development partner, top government management and super users read
 * what an auditor reads (development partners only the externally financed projects, public
 * debt and fiscal reports), and change nothing except their own password, second factor and
 * notifications.
 *
 * Access profiles. A named profile gives, module by module, the Create, Read, Update and Delete
 * rights of the accounts it is assigned to ("*" for every other module). It only narrows what
 * the account's role allows; workflow rules (creator, reviewer, approver) still apply.
 */
import { db, tx } from "../../db/index.js";
import { badRequest, conflict, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

export const READ_ONLY: Record<string, { as: string; paths?: string[]; writes?: RegExp[] }> = {
  TOP_MANAGEMENT: { as: "AUDITOR" },
  // a super user's password is what unfreezes payments (FP 4.5.16): the one change a super user makes
  SUPER_USER: { as: "AUDITOR", writes: [/^\/api\/payment-freezes(\/\d+\/lift)?$/] },
  DEV_PARTNER: { as: "AUDITOR", paths: ["/api/debt", "/api/gfs", "/api/statements", "/api/reports/budget-execution", "/api/budget-calls", "/api/budget-submissions", "/api/print/debt"] },
};
/**
 * Portal accounts reach only their portal: a civil servant the self-service portal, a supplier the
 * claims portal (FP 4.2.1). Everything else answers 403, whatever a service's own scoping would do.
 */
export const PORTAL_ONLY: Record<string, RegExp[]> = {
  EMPLOYEE: [/^\/api\/portal(\/|$)/, /^\/api\/print\//, /^\/api\/orgs$/],
  SUPPLIER: [/^\/api\/portal\/(orders|claims)$/, /^\/api\/invoices$/, /^\/api\/suppliers\/\d+\/history$/],
};
/** What any signed-in account may always do for itself. */
const SELF = ["/api/auth/", "/api/me", "/api/notifications", "/api/health", "/api/help", "/api/messages", "/api/public"];
const isSelf = (path: string) => SELF.some(p => path === p.replace(/\/$/, "") || path.startsWith(p.endsWith("/") ? p : p + "/") || path === p);

/** The operation a request performs, for CRUD profiles. */
export function operationOf(method: string, path: string): "C" | "R" | "U" | "D" {
  if (method === "GET" || method === "HEAD") return "R";
  if (method === "DELETE") return "D";
  if (/\/(delete|remove)$/.test(path)) return "D";
  // a request on an existing record (an id or reference in the path) updates it; otherwise it creates
  return path.split("/").slice(3).some(s => /\d/.test(s)) ? "U" : "C";
}
export const moduleOf = (path: string) => path.split("/")[2] ?? "";

/**
 * Applies the read-only roles and the account's access profile to one request. Returns the
 * user as the rest of the system should see it (a read-only role reads as an auditor).
 */
export function guard(u: AuthUser, method: string, path: string, profile: Record<string, string> | null): AuthUser {
  const op = operationOf(method, path);
  if (profile && !isSelf(path)) {
    const rights = profile[moduleOf(path)] ?? profile["*"] ?? "";
    if (!rights.includes(op)) throw forbidden("auth.profile_denies");
  }
  const fence = PORTAL_ONLY[u.role];
  if (fence && !isSelf(path) && !fence.some(re => re.test(path))) throw forbidden("auth.outside_scope");
  const ro = READ_ONLY[u.role];
  if (!ro) return u;
  if (isSelf(path)) return u;
  if (op !== "R" && ro.writes?.some(re => re.test(path))) return u; // acts in its own role there
  if (op !== "R") throw forbidden("auth.read_only");
  if (ro.paths && !ro.paths.some(p => path === p || path.startsWith(p + "/") || path.startsWith(p + "?"))) throw forbidden("auth.outside_scope");
  return { ...u, role: ro.as };
}

/* ---------------- administration ---------------- */

const mustSee = (u: AuthUser) => { if (!["ADMIN", "AUDITOR"].includes(u.role)) throw forbidden(); };
const mustAdmin = (u: AuthUser) => { if (u.role !== "ADMIN") throw forbidden(); };

export async function listGroups(u: AuthUser) {
  mustSee(u);
  return (await db().query(
    `SELECT g.*, (SELECT COUNT(*)::int FROM users x WHERE x.user_group = g.code AND x.active) AS members FROM user_groups g ORDER BY g.sort`)).rows
    .map(g => ({ ...g, readOnlyRoles: g.roles.filter((r: string) => READ_ONLY[r]) }));
}
export async function listProfiles(u: AuthUser) {
  mustSee(u);
  return (await db().query(
    `SELECT p.*, (SELECT COUNT(*)::int FROM users x WHERE x.access_profile = p.code) AS assigned FROM access_profiles p ORDER BY p.code`)).rows;
}

const OPS = /^[CRUD]{0,4}$/;
function checkRights(rights: any) {
  if (!rights || typeof rights !== "object" || Array.isArray(rights) || !Object.keys(rights).length) throw badRequest("users.profile_rights");
  const out: Record<string, string> = {};
  for (const [m, v] of Object.entries(rights)) {
    if (!(m === "*" || /^[a-z][a-z0-9-]{1,30}$/.test(m)) || typeof v !== "string") throw badRequest("users.profile_rights");
    const ops = [...new Set(v.toUpperCase().split(""))].sort((a, b) => "CRUD".indexOf(a) - "CRUD".indexOf(b)).join("");
    if (!OPS.test(ops)) throw badRequest("users.profile_rights");
    out[m] = ops;
  }
  return out;
}
export async function saveProfile(u: AuthUser, code: string | null, x: { code?: string; nameEn?: string; nameAr?: string; nameFr?: string; rights?: any }) {
  mustAdmin(u);
  const key = String(code ?? x.code ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(key)) throw badRequest("users.profile_code");
  const nameEn = x.nameEn?.trim() ?? "", nameAr = x.nameAr?.trim() ?? "", nameFr = x.nameFr?.trim() || nameEn;
  if (!nameEn || !nameAr) throw badRequest("users.names_required");
  const rights = checkRights(x.rights);
  return tx(async c => {
    const exists = (await c.query("SELECT 1 FROM access_profiles WHERE code = $1", [key])).rows.length > 0;
    if (code === null && exists) throw conflict("users.profile_exists");
    if (code !== null && !exists) throw notFound();
    await c.query(
      `INSERT INTO access_profiles (code, name_en, name_ar, name_fr, rights, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (code) DO UPDATE SET name_en = $2, name_ar = $3, name_fr = $4, rights = $5, updated_by = $6, updated_at = now()`,
      [key, nameEn, nameAr, nameFr, rights, u.username]);
    await audit(c, { actor: u.username, action: exists ? "users.profile_updated" : "users.profile_created", entity: "access_profile", entityId: key, data: { rights } });
    return { code: key, rights };
  });
}
export async function deleteProfile(u: AuthUser, code: string) {
  mustAdmin(u);
  return tx(async c => {
    const p = (await c.query("SELECT code FROM access_profiles WHERE code = $1 FOR UPDATE", [code])).rows[0];
    if (!p) throw notFound();
    if ((await c.query("SELECT 1 FROM users WHERE access_profile = $1 LIMIT 1", [code])).rows.length) throw conflict("users.profile_in_use");
    await c.query("DELETE FROM access_profiles WHERE code = $1", [code]);
    await audit(c, { actor: u.username, action: "users.profile_deleted", entity: "access_profile", entityId: code });
    return { deleted: code };
  });
}
/** Puts an account in a user group (which must allow its role) and gives it a profile, or none. */
export async function setAccess(u: AuthUser, id: number, x: { userGroup?: string | null; accessProfile?: string | null }) {
  mustAdmin(u);
  return tx(async c => {
    const t = (await c.query("SELECT id, username, role, user_group, access_profile FROM users WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!t) throw notFound();
    if (id === u.id && x.accessProfile !== undefined) throw forbidden("users.not_on_self");
    const changes: Record<string, any> = {};
    if (x.userGroup !== undefined) {
      if (x.userGroup !== null) {
        const g = (await c.query("SELECT roles FROM user_groups WHERE code = $1", [x.userGroup])).rows[0];
        if (!g) throw badRequest("users.unknown_group");
        if (!g.roles.includes(t.role)) throw badRequest("users.group_role_mismatch");
      }
      await c.query("UPDATE users SET user_group = $2 WHERE id = $1", [id, x.userGroup]);
      changes.userGroup = { from: t.user_group, to: x.userGroup };
    }
    if (x.accessProfile !== undefined) {
      if (x.accessProfile !== null && !(await c.query("SELECT 1 FROM access_profiles WHERE code = $1", [x.accessProfile])).rows.length) throw badRequest("users.unknown_profile");
      await c.query("UPDATE users SET access_profile = $2 WHERE id = $1", [id, x.accessProfile]);
      changes.accessProfile = { from: t.access_profile, to: x.accessProfile };
    }
    await audit(c, { actor: u.username, action: "users.access_changed", entity: "user", entityId: String(id), data: { username: t.username, ...changes } });
    return { id, ...changes };
  });
}
