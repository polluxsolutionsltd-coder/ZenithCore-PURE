/**
 * Security: two-step sign-in, password policy, sessions, and the access review.
 *
 *  - Two-step sign-in with an authenticator app (TOTP, RFC 6238) and ten one-time recovery
 *    codes. A code is accepted once. Failed second steps count towards the lock-out.
 *  - The SECURITY rule sets the minimum password length, how many earlier passwords cannot
 *    be reused, the password age before a change is required, and the roles that must use
 *    two-step sign-in. A user of such a role without it can do nothing but set it up.
 *  - Changing the password or two-step sign-in, an administrator's reset, or "sign out
 *    everywhere" ends every other session.
 *  - The access review lists every account with its role, organisation, two-step status,
 *    last sign-in, lock and password age, for administrators and auditors (CSV too).
 */
import { db, tx, Db } from "../../db/index.js";
import { AppError, AuthUser, badRequest, conflict, forbidden, notFound, unauthorized } from "../../lib/http.js";
import { checkPasswordAsync, hashPassword, signToken, verifyToken } from "../../lib/security.js";
import { decryptSecret, encryptSecret, hashRecovery, newSecret, otpauthUri, recoveryCodes, verifyCode } from "../../lib/totp.js";
import { audit } from "../audit/audit.service.js";
import { getRule } from "../rules/rules.service.js";
import { profile } from "../auth/auth.service.js";

export type SecurityRule = { passwordMinLength: number; passwordHistory: number; passwordMaxAgeDays: number; mfaRequiredRoles: string[] };
const DEFAULT: SecurityRule = { passwordMinLength: 10, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: [] };
export async function securityRule(c: Db = db()): Promise<SecurityRule> { return { ...DEFAULT, ...((await getRule("SECURITY", [], undefined, c)) ?? {}) }; }

const MAX_FAILED = () => Number(process.env.LOGIN_MAX_FAILED ?? 5);
const LOCK_MINUTES = () => Number(process.env.LOGIN_LOCK_MINUTES ?? 15);
const ISSUER = () => process.env.TOTP_ISSUER ?? "ZenithCore FMIS";

export const sessionToken = (u: any, enroll = false) =>
  signToken({ sub: u.id, username: u.username, role: u.role, org: u.org_id, name: u.full_name_en, ...(enroll ? { enroll: true } : {}) });

/** Counts a failed attempt, locking the account at the limit. */
export async function failAttempt(c: Db, u: any, action: string) {
  const n = u.failed_logins + 1;
  const lock = n >= MAX_FAILED();
  await c.query("UPDATE users SET failed_logins = $2, locked_until = $3 WHERE id = $1", [u.id, lock ? 0 : n, lock ? new Date(Date.now() + LOCK_MINUTES() * 60_000) : null]);
  if (lock) await audit(c, { actor: u.username, action: "auth.account_locked", entity: "user", entityId: u.id, data: { minutes: LOCK_MINUTES() } });
  await audit(c, { actor: u.username, action, entity: "user", entityId: u.id });
}

/**
 * After the password is accepted: either a second step is needed (a short-lived token for it),
 * or the session starts, flagged when the password has expired or two-step sign-in must be set up.
 */
export async function afterPassword(u: any) {
  const rule = await securityRule();
  if (u.totp_enabled_at) {
    await tx(c => audit(c, { actor: u.username, action: "auth.password_ok_second_step", entity: "user", entityId: u.id }));
    return { mfaRequired: true, mfaToken: signToken({ mfa: u.id }, 300) };
  }
  return startSession(u, rule);
}

async function startSession(u: any, rule: SecurityRule) {
  const enroll = rule.mfaRequiredRoles.includes(u.role) && !u.totp_enabled_at;
  const expired = rule.passwordMaxAgeDays > 0 && Date.now() - new Date(u.password_changed_at).getTime() > rule.passwordMaxAgeDays * 86_400_000;
  await tx(async c => {
    await c.query("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [u.id]);
    await audit(c, { actor: u.username, action: "auth.login", entity: "user", entityId: u.id, data: { secondStep: !!u.totp_enabled_at || undefined, mustEnrol: enroll || undefined, passwordExpired: expired || undefined } });
  });
  return { token: sessionToken(u, enroll), user: await profile(u.id), mustChangePassword: u.must_change_password || expired, mustEnrollMfa: enroll };
}

/** The second step: a code from the app, or a recovery code (used once). */
export async function loginSecondStep(mfaToken: string, code: string) {
  const p = verifyToken(String(mfaToken ?? ""));
  if (!p?.mfa) throw unauthorized("auth.mfa_expired");
  const u = (await db().query("SELECT * FROM users WHERE id = $1 AND active", [p.mfa])).rows[0];
  if (!u || !u.totp_enabled_at) throw unauthorized("auth.mfa_expired");
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw new AppError(423, "auth.locked", undefined, { until: u.locked_until });
  const raw = String(code ?? "").trim();
  let ok = false, usedRecovery = false;
  await tx(async c => {
    const row = (await c.query("SELECT totp_secret, totp_last_counter, recovery_codes FROM users WHERE id = $1 FOR UPDATE", [u.id])).rows[0];
    if (/^\d{6}$/.test(raw)) {
      const counter = verifyCode(decryptSecret(row.totp_secret), raw);
      if (counter !== null && (row.totp_last_counter === null || counter > Number(row.totp_last_counter))) {
        await c.query("UPDATE users SET totp_last_counter = $2 WHERE id = $1", [u.id, counter]);
        ok = true;
      }
    } else if (raw) {
      const h = hashRecovery(raw);
      const codes: string[] = row.recovery_codes ?? [];
      if (codes.includes(h)) {
        await c.query("UPDATE users SET recovery_codes = $2::jsonb WHERE id = $1", [u.id, JSON.stringify(codes.filter(x => x !== h))]);
        await audit(c, { actor: u.username, action: "auth.recovery_code_used", entity: "user", entityId: u.id, data: { left: codes.length - 1 } });
        ok = true; usedRecovery = true;
      }
    }
    if (!ok) await failAttempt(c, u, "auth.second_step_failed");
  });
  if (!ok) throw unauthorized("auth.invalid_code");
  const res = await startSession(u, await securityRule());
  return { ...res, recoveryCodeUsed: usedRecovery || undefined };
}

/* ---------------- The user's own security ---------------- */

export async function mySecurity(u: AuthUser) {
  const r = (await db().query("SELECT role, totp_enabled_at, recovery_codes, password_changed_at, last_login_at FROM users WHERE id = $1", [u.id])).rows[0];
  const rule = await securityRule();
  const expires = rule.passwordMaxAgeDays > 0 ? new Date(new Date(r.password_changed_at).getTime() + rule.passwordMaxAgeDays * 86_400_000) : null;
  return {
    mfaEnabled: !!r.totp_enabled_at, mfaEnabledAt: r.totp_enabled_at, mfaRequired: rule.mfaRequiredRoles.includes(r.role),
    recoveryCodesLeft: (r.recovery_codes ?? []).length, passwordChangedAt: r.password_changed_at, passwordExpiresAt: expires, lastLoginAt: r.last_login_at,
    policy: { passwordMinLength: rule.passwordMinLength, passwordHistory: rule.passwordHistory, passwordMaxAgeDays: rule.passwordMaxAgeDays },
  };
}

/** Starts enrolment: a new secret, kept until it is confirmed with a code. */
export async function setupMfa(u: AuthUser) {
  const r = (await db().query("SELECT totp_enabled_at FROM users WHERE id = $1", [u.id])).rows[0];
  if (r.totp_enabled_at) throw conflict("auth.mfa_already_enabled");
  const secret = newSecret();
  await db().query("UPDATE users SET totp_secret = $2 WHERE id = $1", [u.id, encryptSecret(secret)]);
  return { secret, uri: otpauthUri(secret, u.username, ISSUER()) };
}

export async function enableMfa(u: AuthUser, code: string) {
  return tx(async c => {
    const r = (await c.query("SELECT * FROM users WHERE id = $1 FOR UPDATE", [u.id])).rows[0];
    if (r.totp_enabled_at) throw conflict("auth.mfa_already_enabled");
    if (!r.totp_secret) throw badRequest("auth.mfa_not_set_up");
    const counter = verifyCode(decryptSecret(r.totp_secret), String(code ?? ""));
    if (counter === null) throw badRequest("auth.invalid_code");
    const codes = recoveryCodes();
    await c.query("UPDATE users SET totp_enabled_at = now(), totp_last_counter = $2, recovery_codes = $3::jsonb, sessions_valid_after = clock_timestamp() WHERE id = $1",
      [u.id, counter, JSON.stringify(codes.map(hashRecovery))]);
    await audit(c, { actor: u.username, action: "auth.mfa_enabled", entity: "user", entityId: u.id });
    // other sessions end; this one continues with a fresh token, no longer limited to enrolment
    return { recoveryCodes: codes, token: sessionToken(r) };
  });
}

export async function disableMfa(u: AuthUser, input: { password: string; code: string }) {
  const rule = await securityRule();
  if (rule.mfaRequiredRoles.includes(u.role)) throw forbidden("auth.mfa_required_for_role");
  return tx(async c => {
    const r = (await c.query("SELECT * FROM users WHERE id = $1 FOR UPDATE", [u.id])).rows[0];
    if (!r.totp_enabled_at) throw conflict("auth.mfa_not_enabled");
    if (!(await checkPasswordAsync(String(input.password ?? ""), r.password_hash))) throw badRequest("auth.wrong_password");
    if (verifyCode(decryptSecret(r.totp_secret), String(input.code ?? "")) === null) throw badRequest("auth.invalid_code");
    await c.query("UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_counter = NULL, recovery_codes = NULL WHERE id = $1", [u.id]);
    await audit(c, { actor: u.username, action: "auth.mfa_disabled", entity: "user", entityId: u.id });
    return { ok: true };
  });
}

export async function newRecoveryCodes(u: AuthUser, code: string) {
  return tx(async c => {
    const r = (await c.query("SELECT * FROM users WHERE id = $1 FOR UPDATE", [u.id])).rows[0];
    if (!r.totp_enabled_at) throw conflict("auth.mfa_not_enabled");
    if (verifyCode(decryptSecret(r.totp_secret), String(code ?? "")) === null) throw badRequest("auth.invalid_code");
    const codes = recoveryCodes();
    await c.query("UPDATE users SET recovery_codes = $2::jsonb WHERE id = $1", [u.id, JSON.stringify(codes.map(hashRecovery))]);
    await audit(c, { actor: u.username, action: "auth.recovery_codes_renewed", entity: "user", entityId: u.id });
    return { recoveryCodes: codes };
  });
}

/** Ends every session of the user, this one included (the client signs in again). */
export async function signOutEverywhere(u: AuthUser) {
  await tx(async c => {
    await c.query("UPDATE users SET sessions_valid_after = clock_timestamp() WHERE id = $1", [u.id]);
    await audit(c, { actor: u.username, action: "auth.signed_out_everywhere", entity: "user", entityId: u.id });
  });
  return { ok: true };
}

/** Problems with a new password under the policy, or null. */
export async function passwordProblem(c: Db, userId: number, username: string, pw: string, rule: SecurityRule) {
  if (typeof pw !== "string" || pw.length < rule.passwordMinLength) return { code: "auth.password_too_short", params: { min: rule.passwordMinLength } };
  if (!/[A-Za-z؀-ۿ]/.test(pw) || !/\d/.test(pw)) return { code: "auth.weak_password" };
  if (pw.toLowerCase().includes(username.toLowerCase())) return { code: "auth.password_has_username" };
  if (rule.passwordHistory > 0) {
    const old = (await c.query("SELECT hash FROM password_history WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2", [userId, rule.passwordHistory])).rows;
    const current = (await c.query("SELECT password_hash FROM users WHERE id = $1", [userId])).rows[0]?.password_hash;
    if ((await Promise.all([current, ...old.map((o: any) => o.hash)].map(h => h ? checkPasswordAsync(pw, h) : false))).some(Boolean)) return { code: "auth.password_reused", params: { n: rule.passwordHistory } };
  }
  return null;
}

export async function changePassword(u: AuthUser, current: string, next: string) {
  const row = (await db().query("SELECT * FROM users WHERE id = $1", [u.id])).rows[0];
  if (!row || !(await checkPasswordAsync(String(current ?? ""), row.password_hash))) throw badRequest("auth.wrong_password");
  const rule = await securityRule();
  return tx(async c => {
    const problem = await passwordProblem(c, u.id, u.username, next, rule);
    if (problem) throw badRequest(problem.code, problem.params);
    await c.query("INSERT INTO password_history (user_id, hash) VALUES ($1,$2)", [u.id, row.password_hash]);
    await c.query("UPDATE users SET password_hash = $2, must_change_password = FALSE, password_changed_at = now(), sessions_valid_after = clock_timestamp() WHERE id = $1", [u.id, hashPassword(next)]);
    await audit(c, { actor: u.username, action: "auth.password_changed", entity: "user", entityId: u.id });
    return { ok: true, token: sessionToken(row, !!u.enroll) };
  });
}

/* ---------------- Administration and review ---------------- */

export async function adminResetMfa(admin: AuthUser, id: number, reason: string) {
  if (admin.role !== "ADMIN") throw forbidden();
  if ((reason ?? "").trim().length < 10) throw badRequest("auth.reason_required");
  return tx(async c => {
    const u = (await c.query("SELECT username, totp_enabled_at FROM users WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!u) throw notFound();
    if (!u.totp_enabled_at) throw conflict("auth.mfa_not_enabled");
    await c.query("UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_counter = NULL, recovery_codes = NULL, sessions_valid_after = clock_timestamp() WHERE id = $1", [id]);
    await audit(c, { actor: admin.username, action: "auth.mfa_reset_by_admin", entity: "user", entityId: id, data: { user: u.username, reason: reason.trim() } });
    return { ok: true };
  });
}

export async function accessReview(u: AuthUser) {
  if (!["ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  const rule = await securityRule();
  const rows = (await db().query(
    `SELECT u.id, u.username, u.full_name_en, u.full_name_ar, u.role, u.org_id, o.name_en AS org_en, o.name_ar AS org_ar, o.name_fr AS org_fr,
            u.active, u.totp_enabled_at IS NOT NULL AS mfa, u.last_login_at, u.created_at, u.failed_logins, u.locked_until, u.password_changed_at, u.must_change_password,
            jsonb_array_length(COALESCE(u.recovery_codes, '[]'::jsonb))::int AS recovery_left,
            (SELECT COUNT(*) FROM delegations d WHERE d.to_user_id = u.id AND d.revoked_at IS NULL AND current_date BETWEEN d.starts_on AND d.ends_on)::int AS delegations_held
       FROM users u JOIN orgs o ON o.id = u.org_id ORDER BY u.role, u.username`)).rows;
  const now = Date.now();
  const out = rows.map((r: any) => {
    const mfaRequired = rule.mfaRequiredRoles.includes(r.role);
    const passwordAgeDays = Math.floor((now - new Date(r.password_changed_at).getTime()) / 86_400_000);
    const flags: string[] = [];
    if (r.active && mfaRequired && !r.mfa) flags.push("mfa_missing");
    if (r.locked_until && new Date(r.locked_until).getTime() > now) flags.push("locked");
    if (r.active && now - new Date(r.last_login_at ?? r.created_at).getTime() > 90 * 86_400_000) flags.push("dormant");
    if (rule.passwordMaxAgeDays > 0 && passwordAgeDays > rule.passwordMaxAgeDays) flags.push("password_expired");
    if (r.mfa && r.recovery_left <= 2) flags.push("few_recovery_codes");
    return { ...r, mfa_status: r.mfa ? "enabled" : mfaRequired ? "missing" : "optional", password_age_days: passwordAgeDays, flags: flags.join(" ") };
  });
  const active = out.filter((r: any) => r.active);
  const count = (f: string) => active.filter((r: any) => r.flags.split(" ").includes(f)).length;
  return {
    rule, rows: out,
    summary: { users: out.length, active: active.length, mfaEnabled: active.filter((r: any) => r.mfa).length, mfaMissing: count("mfa_missing"), locked: count("locked"), dormant: count("dormant"), passwordExpired: count("password_expired") },
  };
}
