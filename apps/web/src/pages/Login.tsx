import React, { useEffect, useState } from "react";
import { get, post, session } from "../api";
import { useI18n } from "../i18n";
import { Lang } from "../i18n/messages";
import { ErrorNote, Field } from "../components/common";
import { Brand } from "../components/Brand";

export function Login({ onLogin, notice }: { onLogin: () => void; notice?: string | null }) {
  const { t, lang, setLang, name } = useI18n();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<any[]>([]);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [cfg, setCfg] = useState<any>(null);
  useEffect(() => { get("/api/demo-users").then(setDemo).catch(() => setDemo([])); get("/api/config").then(setCfg).catch(() => setCfg(null)); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await post("/api/auth/login", { username, password });
      if (r.mfaRequired) { setMfaToken(r.mfaToken); setPassword(""); return; }
      start(r);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const start = (r: any) => {
    session.token = r.token;
    session.mustChange = !!r.mustChangePassword;
    session.mustEnroll = !!r.mustEnrollMfa;
    onLogin();
  };
  const second = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { start(await post("/api/auth/login/second-step", { mfaToken, code })); }
    catch (err: any) { setError(err); if (err?.code === "auth.mfa_expired" || err?.code === "auth.locked") setMfaToken(null); }
    finally { setBusy(false); setCode(""); }
  };

  return (
    <div className="login">
      <div className="login-card panel">
        <div className="login-head">
          <Brand size="hero" sub={t("app.edition")} />
          <h1 className="sr-only">{t("app.name")}</h1>
        </div>
        <div className="langs" role="group" aria-label="Language">
          {(["ar", "en", "fr"] as Lang[]).map(l => <button key={l} lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>{t(`lang.${l}`)}</button>)}
        </div>
        {mfaToken ? (
          <form onSubmit={second} className="form" data-testid="second-step">
            <h2>{t("login.second_step")}</h2>
            <p className="small muted">{t("login.second_step_help")}</p>
            <Field label={t("sec.code")} hint={t("login.recovery_hint")}><input value={code} onChange={e => setCode(e.target.value.trim())} autoComplete="one-time-code" required dir="ltr" autoFocus /></Field>
            <ErrorNote error={error} />
            <div className="ctrl"><button className="btn primary" disabled={busy}>{t("login.verify")}</button><button type="button" className="btn" onClick={() => { setMfaToken(null); setError(null); }}>{t("common.cancel")}</button></div>
          </form>
        ) : (
        <form onSubmit={submit} className="form">
          <h2>{t("login.title")}</h2>
          {notice && <div className="note warn" role="status">{t(`error.${notice}`)}</div>}
          <Field label={t("login.username")}><input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" required dir="ltr" /></Field>
          <Field label={t("login.password")}><input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required dir="ltr" /></Field>
          <ErrorNote error={error} />
          <button className="btn primary" disabled={busy}>{t("login.submit")}</button>
          {cfg?.sso && <>
            <div className="login-or" aria-hidden="true"><span>{t("login.or")}</span></div>
            {/* single sign-on through the government identity provider (GS 1.5.3) */}
            <a className="btn" data-testid="sso" href={`/api/auth/sso/start`}>{t("login.sso")}{cfg.sso.sandbox ? ` (${t("login.sandbox")})` : ""}</a>
          </>}
        </form>
        )}
        <p className="portal-link"><a href="#/public">{t("pub.link")}</a></p>
      </div>
      {demo.length > 0 && (
        <div className="panel demo-users">
          <div className="eyebrow">{t("login.demo")}</div>
          <p className="muted">{t("login.demo_hint")}</p>
          <div className="demo-grid">
            {demo.map(u => (
              <button key={u.username} className="demo-user" onClick={() => setUsername(u.username)}>
                <b dir="ltr">{u.username}</b>
                <span>{t(`role.${u.role}`)}</span>
                <small>{name(u, "org_")}</small>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
