/*
 * Security: every user's own two-step sign-in, password status and sessions; for
 * administrators and auditors, the access review and the sign-in policy.
 */
import React, { useState } from "react";
import { get, post, session } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";
import qrcode from "../vendor/qrcode-generator.js";

/** The otpauth link as a QR code, drawn as SVG squares (no HTML injected). */
function Qr({ text, label }: { text: string; label: string }) {
  const q = qrcode(0, "M"); q.addData(text); q.make();
  const n = q.getModuleCount(), m = 4, size = n + 2 * m;
  const cells: React.ReactNode[] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) cells.push(<rect key={`${r}-${c}`} x={c + m} y={r + m} width={1} height={1} />);
  return <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges"><rect width={size} height={size} fill="#fff" /><g fill="#000">{cells}</g></svg>;
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const { t } = useI18n();
  return (
    <div className="note warn stack" data-testid="recovery-codes">
      <b>{t("sec.codes_title")}</b>
      <span className="small">{t("sec.codes_help")}</span>
      <ul className="codes mono" dir="ltr">{codes.map(c => <li key={c}>{c}</li>)}</ul>
    </div>
  );
}

export function MySecurity({ onEnrolled }: { onEnrolled?: () => void }) {
  const { t, date } = useI18n();
  const s = useAsync(() => get<any>("/api/me/security"), []);
  const [setup, setSetup] = useState<any>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pw, setPw] = useState("");
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<void>) => { setError(null); setMsg(null); try { await fn(); } catch (e) { setError(e); } };
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  const d = s.data;
  return (
    <div className="stack">
      <div className="panel stack" data-testid="my-security">
        <div className="eyebrow">{t("sec.two_step")}</div>
        <div>{d.mfaEnabled ? <span className="chip ok">✓ {t("sec.mfa_on", { date: date(d.mfaEnabledAt) })}</span> : d.mfaRequired ? <span className="chip bad">{t("sec.mfa_required")}</span> : <span className="chip">{t("sec.mfa_off")}</span>}</div>
        <p className="small muted">{t("sec.two_step_help")}</p>
        {!d.mfaEnabled && !setup && <div className="ctrl"><button className="btn primary" onClick={() => act(async () => setSetup(await post("/api/me/mfa/setup")))}>{t("sec.set_up")}</button></div>}
        {!d.mfaEnabled && setup && (
          <div className="grid2" data-testid="mfa-setup">
            <div className="stack">
              <ol className="small">
                <li>{t("sec.step_app")}</li>
                <li>{t("sec.step_scan")}</li>
                <li>{t("sec.step_code")}</li>
              </ol>
              <div className="small">{t("sec.manual")} <code className="mono" dir="ltr" data-testid="mfa-secret">{setup.secret}</code></div>
              <form className="ctrl" onSubmit={e => { e.preventDefault(); act(async () => { const r = await post<any>("/api/me/mfa/enable", { code }); session.token = r.token; session.mustEnroll = false; setCodes(r.recoveryCodes); setSetup(null); setCode(""); s.reload(); }); }}>
                <Field label={t("sec.code")}><input inputMode="numeric" autoComplete="one-time-code" dir="ltr" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} required /></Field>
                <button className="btn primary">{t("sec.confirm")}</button>
              </form>
            </div>
            <Qr text={setup.uri} label={t("sec.qr_label")} />
          </div>
        )}
        {codes && <><RecoveryCodes codes={codes} />{onEnrolled && <div className="ctrl"><button className="btn primary" onClick={onEnrolled}>{t("sec.continue")}</button></div>}</>}
        {d.mfaEnabled && !codes && (
          <div className="stack">
            <div className="small">{t("sec.codes_left", { n: d.recoveryCodesLeft })}</div>
            <form className="row-end ctrl" onSubmit={e => e.preventDefault()}>
              <Field label={t("sec.code")}><input inputMode="numeric" autoComplete="one-time-code" dir="ltr" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} /></Field>
              <button type="button" className="btn" onClick={() => act(async () => { const r = await post<any>("/api/me/mfa/recovery-codes", { code }); setCodes(r.recoveryCodes); setCode(""); s.reload(); })}>{t("sec.new_codes")}</button>
              {!d.mfaRequired && <>
                <Field label={t("pw.current")}><input type="password" autoComplete="current-password" dir="ltr" value={pw} onChange={e => setPw(e.target.value)} /></Field>
                <button type="button" className="btn danger" onClick={() => act(async () => { await post("/api/me/mfa/disable", { password: pw, code }); setPw(""); setCode(""); setMsg(t("sec.mfa_disabled")); s.reload(); })}>{t("sec.turn_off")}</button>
              </>}
            </form>
          </div>
        )}
      </div>
      <div className="panel stack">
        <div className="eyebrow">{t("sec.password_sessions")}</div>
        <div className="small">{t("sec.password_changed", { date: date(d.passwordChangedAt) })}{d.passwordExpiresAt && ` · ${t("sec.password_expires", { date: date(d.passwordExpiresAt) })}`}</div>
        <div className="small muted">{t("sec.policy_line", { min: d.policy.passwordMinLength, n: d.policy.passwordHistory })}</div>
        {d.lastLoginAt && <div className="small muted">{t("sec.last_login", { date: date(d.lastLoginAt) })}</div>}
        <div className="ctrl">
          <a className="btn" href="#/password">{t("nav.password")}</a>
          <button className="btn" onClick={() => act(async () => { await post("/api/me/sign-out-everywhere"); session.token = null; window.dispatchEvent(new Event("zc:logout")); })}>{t("sec.sign_out_all")}</button>
        </div>
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
    </div>
  );
}

function AccessReview({ role }: { role: string }) {
  const { t, date, name } = useI18n();
  const r = useAsync(() => get<any>("/api/security/access-review"), []);
  const [only, setOnly] = useState(false);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (!r.data) return r.error ? <ErrorNote error={r.error} /> : <Loading />;
  const d = r.data, S = d.summary;
  const rows = only ? d.rows.filter((x: any) => x.flags) : d.rows;
  const reset = async (u: any) => { setError(null); setMsg(null); try { await post(`/api/users/${u.id}/mfa-reset`, { reason: reasons[u.id] }); setMsg(t("sec.reset_done", { user: u.username })); r.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack" data-testid="access-review">
      <div className="kpis">
        <div><b>{S.active}</b><span>{t("sec.k_active", { n: S.users })}</span></div>
        <div><b>{S.mfaEnabled}</b><span>{t("sec.k_mfa")}</span></div>
        <div className={S.mfaMissing ? "bad" : ""}><b>{S.mfaMissing}</b><span>{t("sec.k_mfa_missing")}</span></div>
        <div className={S.locked ? "bad" : ""}><b>{S.locked}</b><span>{t("sec.k_locked")}</span></div>
        <div><b>{S.dormant}</b><span>{t("sec.k_dormant")}</span></div>
        <div className={S.passwordExpired ? "bad" : ""}><b>{S.passwordExpired}</b><span>{t("sec.k_expired")}</span></div>
      </div>
      <div className="row-between">
        <label className="check"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> {t("sec.only_flagged")}</label>
        <button className="btn" onClick={() => downloadCsv("/api/security/access-review", "access-review").catch(setError)}>{t("sec.csv")}</button>
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
      <div className="tbl" tabIndex={0} role="region" aria-label={t("sec.tab_review")}><table>
        <thead><tr><th>{t("sec.user")}</th><th>{t("sec.role_org")}</th><th>{t("sec.two_step")}</th><th>{t("sec.last_login_h")}</th><th className="n">{t("sec.password_age")}</th><th>{t("sec.flags")}</th>{role === "ADMIN" && <th />}</tr></thead>
        <tbody>{rows.map((u: any) => (
          <tr key={u.id}>
            <td><b dir="ltr">{u.username}</b><div className="small">{name({ name_en: u.full_name_en, name_ar: u.full_name_ar, name_fr: u.full_name_en })}</div>{!u.active && <span className="chip">{t("sec.inactive")}</span>}</td>
            <td className="small">{t(`role.${u.role}`)}<div className="muted">{name(u, "org_")}</div></td>
            <td><span className={`chip ${u.mfa_status === "enabled" ? "ok" : u.mfa_status === "missing" ? "bad" : ""}`}>{t(`sec.mfa_${u.mfa_status}`)}</span></td>
            <td className="small">{u.last_login_at ? date(u.last_login_at) : <span className="muted">{t("sec.never")}</span>}</td>
            <td className="n">{u.password_age_days}</td>
            <td>{u.flags.split(" ").filter(Boolean).map((f: string) => <span key={f} className="chip warn">{t(`sec.flag_${f}`)}</span>)}</td>
            {role === "ADMIN" && <td>{u.mfa_status === "enabled" && <div className="ctrl">
              <input aria-label={`${t("gl.reason")} ${u.username}`} placeholder={t("gl.reason")} value={reasons[u.id] ?? ""} onChange={e => setReasons({ ...reasons, [u.id]: e.target.value })} />
              <button className="btn" onClick={() => reset(u)}>{t("sec.reset")}</button>
            </div>}</td>}
          </tr>))}</tbody>
      </table></div>
      <p className="small muted">{t(d.rule.passwordMaxAgeDays ? "sec.policy_now" : "sec.policy_now_no_expiry", { min: d.rule.passwordMinLength, n: d.rule.passwordHistory, days: d.rule.passwordMaxAgeDays, roles: d.rule.mfaRequiredRoles.map((x: string) => t(`role.${x}`)).join(", ") || t("sec.none") })}</p>
    </div>
  );
}

export function SecurityPage({ role }: { role: string }) {
  const { t } = useI18n();
  const reviewer = ["ADMIN", "AUDITOR"].includes(role);
  const [tab, setTab] = useState<"mine" | "review">("mine");
  return (
    <section className="view">
      <h1>{t("sec.title")}</h1>
      <p className="muted">{t("sec.help")}</p>
      {reviewer && <div className="seg" role="tablist">
        <button role="tab" aria-selected={tab === "mine"} className={tab === "mine" ? "on" : ""} onClick={() => setTab("mine")}>{t("sec.tab_mine")}</button>
        <button role="tab" aria-selected={tab === "review"} className={tab === "review" ? "on" : ""} onClick={() => setTab("review")}>{t("sec.tab_review")}</button>
      </div>}
      {tab === "mine" ? <MySecurity /> : <AccessReview role={role} />}
    </section>
  );
}

/** Shown in place of everything else while a user must still set up two-step sign-in. */
export function EnrolMfa({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  return (
    <section className="view narrow">
      <h1>{t("sec.enrol_title")}</h1>
      <div className="note warn" role="status">{t("sec.enrol_help")}</div>
      <MySecurity onEnrolled={onDone} />
    </section>
  );
}
