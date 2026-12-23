/*
 * Stage 9 – system-wide requirements (GS 1.5.x, 1.6.1, IN 1.1.16):
 *   SystemPage     security administration: sessions and workstations, the audit trail by date, the
 *                  role–permission and approval threshold matrices, certificates, message templates,
 *                  interfaces and webhooks, data masking and access reviews;
 *   ServiceDeskPage incidents and requests with the knowledge base;
 *   EdmPage / Attachments  scanned documents on the content server;
 *   AccountExtras  each user's addresses for notifications, calendar feed and signing certificate.
 */
import React, { useState } from "react";
import { get, post, session } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { ExportMenu } from "./Governance";

const TODAY = new Date().toISOString().slice(0, 10);
const Y = new Date().getFullYear();

function Table({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="tbl" tabIndex={0} role="region" aria-label={label}><table>{children}</table></div>;
}
async function openFile(path: string) {
  const r = await fetch(path, { headers: { authorization: `Bearer ${session.token}` } });
  if (!r.ok) throw Object.assign(new Error(String(r.status)), { code: (await r.json().catch(() => ({})))?.error ?? "error.generic" });
  const url = URL.createObjectURL(await r.blob());
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/* =============================== security administration =============================== */

export function systemTabs(role: string) {
  if (role === "ADMIN") return ["sessions", "trail", "roles", "thresholds", "pki", "messages", "interfaces", "masking"];
  if (role === "AUDITOR") return ["sessions", "trail", "roles", "thresholds", "pki", "interfaces", "masking"];
  if (["BUDGET_DIRECTOR", "TREASURY_HQ", "FIN_CONTROLLER"].includes(role)) return ["thresholds"];
  return [];
}

export function SystemPage({ role, tab: initial }: { role: string; tab?: string }) {
  const { t } = useI18n();
  const tabs = systemTabs(role);
  const tab = initial && tabs.includes(initial) ? initial : tabs[0];
  return (
    <section className="view">
      <h1>{t("sys.title")}</h1>
      <p className="muted">{t("sys.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/system/${k}`)}>{t(`sys.tab_${k}`)}</button>)}
      </div>
      {tab === "sessions" && <Sessions admin={role === "ADMIN"} />}
      {tab === "trail" && <Trail />}
      {tab === "roles" && <RoleMatrix />}
      {tab === "thresholds" && <Thresholds />}
      {tab === "pki" && <Pki admin={role === "ADMIN"} />}
      {tab === "messages" && <Templates />}
      {tab === "interfaces" && <Interfaces admin={role === "ADMIN"} />}
      {tab === "masking" && <Masking />}
    </section>
  );
}

function Sessions({ admin }: { admin: boolean }) {
  const { t, date } = useI18n();
  const [active, setActive] = useState(true);
  const s = useAsync(() => get<any[]>(`/api/security/sessions${active ? "?active=1" : ""}`), [active]);
  const w = useAsync(() => get<any[]>("/api/security/workstations"), []);
  const [err, setErr] = useState<any>(null);
  const [reason, setReason] = useState("");
  const act = (f: () => Promise<any>) => { setErr(null); f().then(() => { s.reload(); w.reload(); }).catch(setErr); };
  return (
    <div className="stack">
      <div className="panel stack">
        <div className="row-end ctrl"><h2>{t("sys.sessions")}</h2>
          <label className="ctrl"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> {t("sys.active_only")}</label></div>
        <p className="small muted">{t("sys.sessions_help")}</p>
        <ErrorNote error={err} />
        {!s.data ? <Loading /> : <Table label={t("sys.sessions")}>
          <thead><tr><th>{t("sys.user")}</th><th>{t("sys.method")}</th><th>{t("sys.workstation")}</th><th>{t("sys.ip")}</th><th>{t("sys.started")}</th><th>{t("sys.last_seen")}</th><th>{t("sys.ended")}</th><th /></tr></thead>
          <tbody>{s.data.map(x => <tr key={x.sid}>
            <td dir="ltr">{x.username}</td><td>{x.method}{x.remote ? ` · ${t("sys.remote")}` : ""}</td><td dir="ltr" className="small">{x.workstation}</td><td dir="ltr">{x.ip}</td>
            <td>{date(x.started_at)}</td><td>{date(x.last_seen_at)}</td><td>{x.ended_at ? `${date(x.ended_at)} · ${t(`sys.end_${x.end_reason}`)}` : "—"}</td>
            <td>{admin && !x.ended_at && <button className="btn" onClick={() => act(() => post(`/api/security/sessions/${x.sid}/end`))}>{t("sys.end_session")}</button>}</td></tr>)}</tbody>
        </Table>}
      </div>
      <div className="panel stack">
        <h2>{t("sys.workstations")}</h2>
        <p className="small muted">{t("sys.workstations_help")}</p>
        {admin && <Field label={t("sys.unlock_reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>}
        {!w.data ? <Loading /> : <Table label={t("sys.workstations")}>
          <thead><tr><th>{t("sys.workstation")}</th><th>{t("sys.ip")}</th><th>{t("sys.last_seen")}</th><th>{t("sys.failures")}</th><th>{t("sys.state")}</th><th /></tr></thead>
          <tbody>{w.data.map(x => <tr key={x.id}>
            <td dir="ltr" className="small">{x.id}</td><td dir="ltr">{x.last_ip}</td><td>{date(x.last_seen_at)}</td><td>{x.failed_in_row}</td>
            <td>{x.locked_at ? <span className="chip bad">{t("sys.disabled")}</span> : <span className="chip ok">{t("sys.enabled")}</span>}{x.locked_reason ? <div className="small muted">{x.locked_reason}</div> : null}</td>
            <td>{admin && x.locked_at && <button className="btn" data-testid="unlock" onClick={() => act(() => post(`/api/security/workstations/${encodeURIComponent(x.id)}/unlock`, { reason }))}>{t("sys.enable")}</button>}</td></tr>)}</tbody>
        </Table>}
      </div>
    </div>
  );
}

function Trail() {
  const { t, date } = useI18n();
  const [p, setP] = useState({ kind: "access", from: TODAY, to: TODAY, user: "", mode: "" });
  const [run, setRun] = useState(0);
  const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
  const r = useAsync(() => get<any>(`/api/security/trail?${qs}`), [run]);
  const set = (k: string, v: string) => setP({ ...p, [k]: v });
  const modes = p.kind === "access" ? ["VIEW", "ADD", "MODIFY", "DELETE", "SIGN_IN"] : p.kind === "changes" ? ["ADD", "MODIFY", "DELETE"] : [];
  return (
    <div className="panel stack">
      <p className="small muted">{t("sys.trail_help")}</p>
      <div className="row-end ctrl">
        <Field label={t("sys.trail_kind")}><select value={p.kind} onChange={e => setP({ ...p, kind: e.target.value, mode: "" })} data-testid="trail-kind">{["access", "changes", "events"].map(k => <option key={k} value={k}>{t(`sys.trail_${k}`)}</option>)}</select></Field>
        <Field label={t("fr.p_from")}><input type="date" value={p.from} onChange={e => set("from", e.target.value)} /></Field>
        <Field label={t("fr.p_to")}><input type="date" value={p.to} onChange={e => set("to", e.target.value)} /></Field>
        <Field label={t("sys.user")}><input dir="ltr" value={p.user} onChange={e => set("user", e.target.value.trim())} /></Field>
        {modes.length > 0 && <Field label={t("sys.mode")}><select value={p.mode} onChange={e => set("mode", e.target.value)}><option value="">{t("fr.all")}</option>{modes.map(m => <option key={m} value={m}>{t(`sys.mode_${m}`)}</option>)}</select></Field>}
        <button className="btn primary" onClick={() => setRun(run + 1)} data-testid="trail-show">{t("sys.show")}</button>
        <ExportMenu path={`/api/security/trail?${qs}`} name={`audit-trail-${p.kind}`} title={t(`sys.trail_${p.kind}`)} />
      </div>
      <ErrorNote error={r.error} />
      {!r.data ? <Loading /> : <Table label={t(`sys.trail_${r.data.kind}`)}>
        {r.data.kind === "access" && <><thead><tr><th>{t("sys.when")}</th><th>{t("sys.user")}</th><th>{t("sys.workstation")}</th><th>{t("sys.ip")}</th><th>{t("sys.function")}</th><th>{t("sys.mode")}</th><th>{t("sys.outcome")}</th></tr></thead>
          <tbody>{r.data.rows.slice(0, 200).map((x: any) => <tr key={x.id}><td>{date(x.ts)}</td><td dir="ltr">{x.username ?? "—"}</td><td dir="ltr" className="small">{x.workstation}</td><td dir="ltr">{x.ip}</td><td dir="ltr" className="small">{x.function}</td><td>{t(`sys.mode_${x.mode}`)}</td><td>{x.status}</td></tr>)}</tbody></>}
        {r.data.kind === "changes" && <><thead><tr><th>{t("sys.when")}</th><th>{t("sys.user")}</th><th>{t("sys.workstation")}</th><th>{t("sys.function")}</th><th>{t("sys.table")}</th><th>{t("sys.mode")}</th><th>{t("sys.before")}</th><th>{t("sys.after")}</th></tr></thead>
          <tbody>{r.data.rows.slice(0, 200).map((x: any) => <tr key={x.id}><td>{date(x.ts)}</td><td dir="ltr">{x.actor}</td><td dir="ltr" className="small">{x.workstation ?? "—"}</td><td dir="ltr" className="small">{x.function ?? "—"}</td>
            <td dir="ltr">{x.table_name} #{x.row_key}</td><td>{t(`sys.mode_${x.op}`)}</td><td dir="ltr" className="small mono">{x.before ? JSON.stringify(x.before).slice(0, 160) : "—"}</td><td dir="ltr" className="small mono">{x.after ? JSON.stringify(x.after).slice(0, 160) : "—"}</td></tr>)}</tbody></>}
        {r.data.kind === "events" && <><thead><tr><th>{t("sys.when")}</th><th>{t("sys.user")}</th><th>{t("sys.event")}</th><th>{t("sys.record")}</th></tr></thead>
          <tbody>{r.data.rows.slice(0, 200).map((x: any) => <tr key={x.id}><td>{date(x.ts)}</td><td dir="ltr">{x.actor}</td><td dir="ltr">{x.action}</td><td dir="ltr">{x.entity} {x.entity_id}</td></tr>)}</tbody></>}
      </Table>}
      {r.data && <p className="small muted">{t("sys.rows_shown", { n: Math.min(200, r.data.rows.length) })}</p>}
    </div>
  );
}

function RoleMatrix() {
  const { t, num } = useI18n();
  const m = useAsync(() => get<any>("/api/security/role-matrix"), []);
  const [used, setUsed] = useState(false);
  if (!m.data) return <div className="panel"><ErrorNote error={m.error} /><Loading /></div>;
  return (
    <div className="panel stack">
      <div className="row-end ctrl"><p className="small muted">{t("sys.roles_help", { days: m.data.days })}</p>
        <label className="ctrl"><input type="checkbox" checked={used} onChange={e => setUsed(e.target.checked)} /> {t("sys.show_used")}</label>
        <ExportMenu path="/api/security/role-matrix" name="role-permission-matrix" title={t("sys.tab_roles")} /></div>
      <Table label={t("sys.tab_roles")}>
        <thead><tr><th>{t("sys.module")}</th>{m.data.roles.map((r: any) => <th key={r.role} className="small" title={t(`role.${r.role}`)}>{t(`role.${r.role}`)}<div className="muted">{num(r.accounts)}</div></th>)}</tr></thead>
        <tbody>{m.data.rows.map((x: any) => <tr key={x.module}><th scope="row" dir="ltr">{x.module}</th>
          {m.data.roles.map((r: any) => <td key={r.role} className="mono small" dir="ltr">{x.rights[r.role] || "·"}{used && x.used[r.role] ? <div className="muted">{x.used[r.role]}</div> : null}</td>)}</tr>)}</tbody>
      </Table>
      <p className="small muted">{t("sys.roles_legend", { pub: m.data.openRoutes.public, signed: m.data.openRoutes.signedIn, partner: m.data.openRoutes.partnerKey })}</p>
      <h3>{t("sys.profiles")}</h3>
      <Table label={t("sys.profiles")}>
        <thead><tr><th>{t("sys.profile")}</th><th>{t("sys.rights")}</th><th>{t("sys.assigned")}</th></tr></thead>
        <tbody>{m.data.profiles.map((p: any) => <tr key={p.code}><td>{p.code}</td><td dir="ltr" className="mono small">{Object.entries(p.rights).map(([k, v]) => `${k}:${v}`).join("  ")}</td><td>{p.assigned}</td></tr>)}</tbody>
      </Table>
    </div>
  );
}

function Thresholds() {
  const { t, money, day } = useI18n();
  const [d, setD] = useState(TODAY);
  const m = useAsync(() => get<any>(`/api/security/threshold-matrix?date=${d}`), [d]);
  return (
    <div className="panel stack">
      <p className="small muted">{t("sys.thresholds_help")}</p>
      <div className="row-end ctrl"><Field label={t("sys.on_date")}><input type="date" value={d} onChange={e => setD(e.target.value)} /></Field>
        <ExportMenu path={`/api/security/threshold-matrix?date=${d}`} name="approval-threshold-matrix" title={t("sys.tab_thresholds")} /><a className="btn" href="#/rules">{t("sys.edit_rules")}</a></div>
      <ErrorNote error={m.error} />
      {!m.data ? <Loading /> : <Table label={t("sys.tab_thresholds")}>
        <thead><tr><th>{t("sys.area")}</th><th>{t("sys.scope")}</th><th>{t("sys.from_amount")}</th><th>{t("sys.to_amount")}</th><th>{t("sys.authority")}</th><th>{t("sys.conditions")}</th><th>{t("sys.rule")}</th><th>{t("sys.effective")}</th></tr></thead>
        <tbody>{m.data.rows.map((x: any, i: number) => <tr key={i}><td>{t(`sys.area_${x.area}`)}</td><td dir="ltr">{x.scope ?? t("sys.all_scopes")}</td>
          <td className="num">{x.from_amount === null ? "—" : money(x.from_amount)}</td><td className="num">{x.to_amount === null ? (x.from_amount === null ? "—" : t("sys.no_limit")) : money(x.to_amount)}</td>
          <td dir="ltr">{/^[A-Z_]+$/.test(x.authority) ? t(`role.${x.authority}`) === `role.${x.authority}` ? x.authority : t(`role.${x.authority}`) : x.authority}</td>
          <td className="small" dir="ltr">{x.detail ? Object.entries(x.detail).map(([k, v]) => `${k}: ${v}`).join("; ") : ""}</td><td dir="ltr" className="small">{x.rule}</td><td>{x.effective_from ? day(x.effective_from) : t("sys.default")}</td></tr>)}</tbody>
      </Table>}
    </div>
  );
}

function Pki({ admin }: { admin: boolean }) {
  const { t, day } = useI18n();
  const c = useAsync(() => get<any>("/api/security/certificates"), []);
  const [f, setF] = useState({ kind: "TLS", owner: "", pem: "" });
  const [ret, setRet] = useState({ user: "", reason: "ROTATION" });
  const [err, setErr] = useState<any>(null);
  const [msg, setMsg] = useState("");
  const act = (fn: () => Promise<any>, ok: string) => { setErr(null); setMsg(""); fn().then(() => { setMsg(ok); c.reload(); }).catch(setErr); };
  return (
    <div className="stack">
      <div className="panel stack">
        <p className="small muted">{t("sys.pki_help")}</p>
        {c.data?.ca && <div className="note warn">{t("sys.pki_ca", { name: c.data.ca.name, until: c.data.ca.notAfter, crl: c.data.ca.crlNumber })} <a href="/api/public/pki/ca.pem">{t("sys.ca_cert")}</a> · <a href="/api/public/pki/crl.pem">{t("sys.crl")}</a></div>}
        <ErrorNote error={err} />{msg && <div className="note ok" role="status">{msg}</div>}
        {!c.data ? <Loading /> : <Table label={t("sys.certificates")}>
          <thead><tr><th>{t("sys.kind")}</th><th>{t("sys.subject")}</th><th>{t("sys.owner")}</th><th>{t("sys.serial")}</th><th>{t("sys.valid_to")}</th><th>{t("sys.days_left")}</th><th>{t("sys.state")}</th></tr></thead>
          <tbody>{c.data.rows.map((x: any) => <tr key={x.id}><td>{t(`sys.kind_${x.kind}`)}</td><td dir="ltr" className="small">{x.subject}</td><td dir="ltr">{x.owner}</td><td dir="ltr" className="mono small">{x.serial.slice(0, 16)}</td>
            <td>{day(x.not_after)}</td><td className={x.status === "ACTIVE" && x.days_left < 30 ? "bad" : ""}>{x.days_left}</td><td>{t(`sys.cert_${x.status}`)}{x.revoked_reason ? ` · ${x.revoked_reason}` : ""}</td></tr>)}</tbody>
        </Table>}
      </div>
      {admin && <div className="panel stack">
        <h2>{t("sys.register_cert")}</h2>
        <div className="row-end ctrl">
          <Field label={t("sys.kind")}><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{["TLS", "VPN", "DOT1X", "PARTNER", "OTHER"].map(k => <option key={k} value={k}>{t(`sys.kind_${k}`)}</option>)}</select></Field>
          <Field label={t("sys.owner")}><input value={f.owner} onChange={e => setF({ ...f, owner: e.target.value })} /></Field>
        </div>
        <Field label={t("sys.pem")}><textarea dir="ltr" rows={5} value={f.pem} onChange={e => setF({ ...f, pem: e.target.value })} /></Field>
        <div><button className="btn primary" onClick={() => act(() => post("/api/security/certificates", f), t("sys.cert_registered"))}>{t("sys.register")}</button></div>
        <h2>{t("sys.retire_key")}</h2>
        <p className="small muted">{t("sys.retire_help")}</p>
        <div className="row-end ctrl">
          <Field label={t("sys.user_id")}><input dir="ltr" size={6} value={ret.user} onChange={e => setRet({ ...ret, user: e.target.value.trim() })} /></Field>
          <Field label={t("sys.reason")}><select value={ret.reason} onChange={e => setRet({ ...ret, reason: e.target.value })}>{["ROTATION", "KEY_COMPROMISE", "AFFILIATION_CHANGED", "CESSATION"].map(k => <option key={k} value={k}>{t(`sys.reason_${k}`)}</option>)}</select></Field>
          <button className="btn" onClick={() => act(() => post(`/api/security/users/${ret.user}/signing-key/retire`, { reason: ret.reason }), t("sys.key_retired"))}>{t("sys.retire")}</button>
        </div>
      </div>}
    </div>
  );
}

function Templates() {
  const { t } = useI18n();
  const d = useAsync(() => get<any>("/api/messaging/templates"), []);
  const empty = { event: "", channel: "EMAIL", lang: "ar", subject: "", body: "", attachForm: "", active: true };
  const [f, setF] = useState<any>(empty);
  const [err, setErr] = useState<any>(null);
  const [prev, setPrev] = useState<any>(null);
  const edit = (x: any) => setF({ event: x.event, channel: x.channel, lang: x.lang, subject: x.subject ?? "", body: x.body, attachForm: x.attach_form ?? "", active: x.active });
  if (!d.data) return <div className="panel"><ErrorNote error={d.error} /><Loading /></div>;
  const ev = d.data.events.find((e: any) => e.event === f.event);
  return (
    <div className="stack">
      <div className="panel stack">
        <p className="small muted">{t("sys.templates_help")}</p>
        <Table label={t("sys.tab_messages")}>
          <thead><tr><th>{t("sys.event")}</th><th>{t("sys.channel")}</th><th>{t("sys.lang")}</th><th>{t("sys.subject")}</th><th>{t("sys.attach")}</th><th>{t("sys.state")}</th><th /></tr></thead>
          <tbody>{d.data.templates.map((x: any) => <tr key={x.id}><td dir="ltr">{x.event}</td><td>{x.channel}</td><td>{x.lang}</td><td className="small">{x.subject ?? "—"}</td><td dir="ltr">{x.attach_form ?? "—"}</td>
            <td>{x.active ? t("sys.enabled") : t("sys.disabled")}</td><td><button className="btn" onClick={() => edit(x)}>{t("common.edit")}</button></td></tr>)}</tbody>
        </Table>
      </div>
      <div className="panel stack">
        <h2>{t("sys.template")}</h2>
        <div className="row-end ctrl">
          <Field label={t("sys.event")}><select value={f.event} onChange={e => setF({ ...f, event: e.target.value })} data-testid="tpl-event"><option value="" />{d.data.events.map((e: any) => <option key={e.event} value={e.event}>{e.event}</option>)}</select></Field>
          <Field label={t("sys.channel")}><select value={f.channel} onChange={e => setF({ ...f, channel: e.target.value })}>{["EMAIL", "SMS"].map(k => <option key={k}>{k}</option>)}</select></Field>
          <Field label={t("sys.lang")}><select value={f.lang} onChange={e => setF({ ...f, lang: e.target.value })}>{["ar", "en", "fr"].map(k => <option key={k} value={k}>{t(`lang.${k}`)}</option>)}</select></Field>
          {f.channel === "EMAIL" && <Field label={t("sys.attach")}><select value={f.attachForm} onChange={e => setF({ ...f, attachForm: e.target.value })}><option value="">—</option>{d.data.forms.map((k: string) => <option key={k} value={k}>{k}</option>)}</select></Field>}
          <label className="ctrl"><input type="checkbox" checked={f.active} onChange={e => setF({ ...f, active: e.target.checked })} /> {t("sys.enabled")}</label>
        </div>
        {ev && <p className="small muted">{t("sys.inbox_wording")}: {ev[f.lang]}</p>}
        {f.channel === "EMAIL" && <Field label={t("sys.subject")}><input value={f.subject} onChange={e => setF({ ...f, subject: e.target.value })} /></Field>}
        <Field label={t("sys.body")} hint={t("sys.placeholders")}><textarea rows={6} value={f.body} onChange={e => setF({ ...f, body: e.target.value })} data-testid="tpl-body" /></Field>
        <ErrorNote error={err} />
        <div className="ctrl">
          <button className="btn primary" onClick={() => { setErr(null); post("/api/messaging/templates", f).then(() => { d.reload(); setF(empty); setPrev(null); }).catch(setErr); }}>{t("common.save")}</button>
          <button className="btn" onClick={() => post("/api/messaging/templates/preview", f).then(setPrev).catch(setErr)}>{t("sys.preview")}</button>
        </div>
        {prev && <div className="note"><b>{prev.subject}</b><pre className="wrap">{prev.body}</pre></div>}
      </div>
      <Outbox />
    </div>
  );
}

function Outbox() {
  const { t, date } = useI18n();
  const m = useAsync(() => get<any[]>("/api/messages"), []);
  return (
    <div className="panel stack">
      <h2>{t("sys.outbox")}</h2>
      {!m.data ? <Loading /> : <Table label={t("sys.outbox")}>
        <thead><tr><th>{t("sys.when")}</th><th>{t("sys.channel")}</th><th>{t("sys.to")}</th><th>{t("sys.subject")}</th><th>{t("sys.attach")}</th><th>{t("sys.state")}</th></tr></thead>
        <tbody>{m.data.slice(0, 50).map((x: any) => <tr key={x.id}><td>{date(x.created_at)}</td><td>{x.channel}</td><td dir="ltr">{x.recipient}</td><td className="small">{x.subject ?? x.body.slice(0, 60)}</td>
          <td className="small" dir="ltr">{(x.attachments ?? []).map((a: any) => a.filename ? `${a.filename} (${a.code})` : a.error ? `✗ ${a.error}` : a.form).join(", ") || "—"}</td><td>{x.status}{x.provider === "sandbox" ? ` · ${t("sys.sandbox")}` : ""}</td></tr>)}</tbody>
      </Table>}
    </div>
  );
}

function Interfaces({ admin }: { admin: boolean }) {
  const { t, name } = useI18n();
  const i = useAsync(() => get<any>("/api/integration/interfaces"), []);
  const w = useAsync(() => get<any[]>("/api/integration/webhooks"), []);
  const [f, setF] = useState({ clientId: "EGP", url: "", events: ["reference.changed"] as string[] });
  const [secret, setSecret] = useState("");
  const [err, setErr] = useState<any>(null);
  const EVENTS = ["reference.changed", "payment.settled", "payment.returned", "budget.released", "commitment.approved", "contract.registered"];
  return (
    <div className="stack">
      <div className="panel stack">
        <p className="small muted">{t("sys.interfaces_help")}</p>
        {i.data && <p className="small">{Object.entries(i.data.counts).map(([k, v]) => `${t(`sys.if_${k}`)}: ${v}`).join(" · ")}</p>}
        {!i.data ? <Loading /> : <Table label={t("sys.tab_interfaces")}>
          <thead><tr><th>{t("sys.interface")}</th><th>{t("sys.counterpart")}</th><th>{t("sys.direction")}</th><th>{t("sys.protocol")}</th><th>{t("sys.state")}</th><th>{t("sys.notes")}</th></tr></thead>
          <tbody>{i.data.rows.map((x: any) => <tr key={x.code}><td>{name(x)}</td><td>{x.counterpart}</td><td>{t(`sys.dir_${x.direction}`)}</td><td dir="ltr" className="small">{x.protocol}{x.standard ? ` · ${x.standard}` : ""}</td>
            <td><span className={`chip ${x.status === "LIVE" ? "ok" : x.status === "AWAITING_COUNTERPART" ? "quiet" : "warn"}`}>{t(`sys.if_${x.status}`)}</span></td><td className="small">{x.notes}</td></tr>)}</tbody>
        </Table>}
      </div>
      <div className="panel stack">
        <h2>{t("sys.webhooks")}</h2>
        <p className="small muted">{t("sys.webhooks_help")}</p>
        {w.data && <Table label={t("sys.webhooks")}>
          <thead><tr><th>{t("sys.client")}</th><th>{t("sys.events")}</th><th>URL</th><th>{t("sys.sent")}</th><th>{t("sys.state")}</th><th /></tr></thead>
          <tbody>{w.data.map((x: any) => <tr key={x.id}><td>{x.client}</td><td dir="ltr" className="small">{x.events.join(", ")}</td><td dir="ltr" className="small">{x.url}</td><td>{x.sent} / {x.failed} / {x.queued}</td>
            <td>{x.active ? t("sys.enabled") : t("sys.disabled")}</td><td>{admin && x.active && <button className="btn" onClick={() => post(`/api/integration/webhooks/${x.id}/stop`).then(w.reload).catch(setErr)}>{t("sys.stop")}</button>}</td></tr>)}</tbody>
        </Table>}
        {admin && <>
          <div className="row-end ctrl">
            <Field label={t("sys.client")}><input dir="ltr" size={10} value={f.clientId} onChange={e => setF({ ...f, clientId: e.target.value.trim() })} /></Field>
            <Field label="URL"><input dir="ltr" size={40} value={f.url} onChange={e => setF({ ...f, url: e.target.value.trim() })} /></Field>
          </div>
          <fieldset className="ctrl"><legend>{t("sys.events")}</legend>{EVENTS.map(ev => <label key={ev} className="ctrl"><input type="checkbox" checked={f.events.includes(ev)} onChange={e => setF({ ...f, events: e.target.checked ? [...f.events, ev] : f.events.filter(x => x !== ev) })} /> <span dir="ltr">{ev}</span></label>)}</fieldset>
          <ErrorNote error={err} />
          <div className="ctrl"><button className="btn primary" onClick={() => { setErr(null); post("/api/integration/webhooks", f).then(r => { setSecret(r.secret); w.reload(); }).catch(setErr); }}>{t("sys.subscribe")}</button>
            <button className="btn" onClick={() => post("/api/integration/webhooks/run").then(w.reload).catch(setErr)}>{t("sys.deliver_now")}</button></div>
          {secret && <div className="note warn" role="status">{t("sys.secret_once")} <code dir="ltr">{secret}</code></div>}
        </>}
      </div>
    </div>
  );
}

function Masking() {
  const { t, date, day } = useI18n();
  const m = useAsync(() => get<any>("/api/security/masking"), []);
  const r = useAsync(() => get<any>("/api/security/access-reviews"), []);
  const [f, setF] = useState({ scope: "BACKUP", period: `${Y}-Q${Math.floor(new Date().getMonth() / 3) + 1}`, findings: "", rows: "backup-operator | storage bucket read/write | KEEP\nkey-custodian | backup decryption key | KEEP" });
  const [err, setErr] = useState<any>(null);
  const sign = () => {
    setErr(null);
    const accounts = f.rows.split("\n").map(l => l.split("|").map(s => s.trim())).filter(a => a[0]).map(([account, access, decision, note]) => ({ account, access, decision: (decision || "KEEP").toUpperCase(), note }));
    post("/api/security/access-reviews", { scope: f.scope, period: f.period, findings: f.findings, accounts }).then(r.reload).catch(setErr);
  };
  return (
    <div className="stack">
      <div className="panel stack">
        <h2>{t("sys.masking")}</h2>
        <p className="small muted">{t("sys.masking_help")}</p>
        {!m.data ? <Loading /> : <>
          {m.data.production ? <div className="note">{t("sys.masking_production")}</div>
            : <div className={`note ${m.data.check.ok ? "ok" : "warn"}`} role="status">{m.data.check.ok ? t("sys.masking_clean") : t("sys.masking_findings", { n: m.data.check.findings.length })}</div>}
          <Table label={t("sys.masking_plan")}>
            <thead><tr><th>{t("sys.table")}</th><th>{t("sys.columns")}</th></tr></thead>
            <tbody>{Object.entries(m.data.plan).map(([k, v]: any) => <tr key={k}><td dir="ltr">{k}</td><td dir="ltr" className="small">{v.join(", ")}</td></tr>)}</tbody>
          </Table>
          <h3>{t("sys.masking_runs")}</h3>
          {m.data.runs.length === 0 ? <p className="muted">{t("sys.none")}</p> : <Table label={t("sys.masking_runs")}>
            <thead><tr><th>{t("sys.when")}</th><th>{t("sys.by")}</th><th>{t("sys.database")}</th><th>{t("sys.verified")}</th></tr></thead>
            <tbody>{m.data.runs.map((x: any) => <tr key={x.id}><td>{date(x.run_at)}</td><td>{x.run_by}</td><td dir="ltr">{x.target}</td><td>{x.verified ? "✓" : "✗"}</td></tr>)}</tbody>
          </Table>}
        </>}
      </div>
      <div className="panel stack">
        <h2>{t("sys.reviews")}</h2>
        <p className="small muted">{t("sys.reviews_help")}</p>
        {r.data && <p>{r.data.due.map((d: any) => <span key={d.scope} className={`chip ${d.overdue ? "bad" : "ok"}`}>{t(`sys.review_${d.scope}`)}: {t("sys.next_due", { date: day(d.nextDue) })}</span>)}</p>}
        {r.data && r.data.reviews.length > 0 && <Table label={t("sys.reviews")}>
          <thead><tr><th>{t("sys.scope")}</th><th>{t("sys.period")}</th><th>{t("sys.reviewer")}</th><th>{t("sys.accounts")}</th><th>{t("sys.signature")}</th><th>{t("sys.next")}</th></tr></thead>
          <tbody>{r.data.reviews.map((x: any) => <tr key={x.id}><td>{t(`sys.review_${x.scope}`)}</td><td>{x.period}</td><td dir="ltr">{x.reviewer}</td>
            <td className="small" dir="ltr">{x.accounts.map((a: any) => `${a.account}: ${a.decision}`).join("; ")}</td><td>{x.signatureValid ? t("sys.sig_valid") : t("sys.sig_invalid")}</td><td>{day(x.next_due)}</td></tr>)}</tbody>
        </Table>}
        <div className="row-end ctrl">
          <Field label={t("sys.scope")}><select value={f.scope} onChange={e => setF({ ...f, scope: e.target.value })}>{["BACKUP", "USERS"].map(k => <option key={k} value={k}>{t(`sys.review_${k}`)}</option>)}</select></Field>
          <Field label={t("sys.period")}><input dir="ltr" size={8} value={f.period} onChange={e => setF({ ...f, period: e.target.value })} /></Field>
        </div>
        <Field label={t("sys.review_rows")} hint={t("sys.review_rows_hint")}><textarea dir="ltr" rows={4} value={f.rows} onChange={e => setF({ ...f, rows: e.target.value })} /></Field>
        <Field label={t("sys.findings")}><input value={f.findings} onChange={e => setF({ ...f, findings: e.target.value })} /></Field>
        <ErrorNote error={err} />
        <div><button className="btn primary" onClick={sign} data-testid="sign-review">{t("sys.sign_review")}</button></div>
      </div>
    </div>
  );
}

/* =============================== service desk =============================== */

const MODULES = ["documents", "commitments", "budget", "payment-orders", "ledger", "revenue", "procurement", "contracts", "hr", "payroll", "pensions", "auth", "security", "printing", "network", "workstation", "other"];
export function ServiceDeskPage({ role }: { role: string }) {
  const { t } = useI18n();
  const [tab, setTab] = useState("mine");
  const tabs = ["new", "mine", ...(["ADMIN", "HELPDESK"].includes(role) ? ["queue", "dashboard"] : []), "kb"];
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section className="view">
      <h1>{t("sd.title")}</h1>
      <p className="muted">{t("sd.help")}</p>
      <div className="seg" role="tablist">{tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => { setTab(k); setOpen(null); }}>{t(`sd.tab_${k}`)}</button>)}</div>
      {open ? <Ticket id={open} onBack={() => setOpen(null)} />
        : tab === "new" ? <NewTicket onDone={id => { setTab("mine"); setOpen(id); }} />
        : tab === "dashboard" ? <SdDashboard />
        : tab === "kb" ? <Kb canEdit={["ADMIN", "HELPDESK"].includes(role)} />
        : <Tickets scope={tab} onOpen={setOpen} />}
    </section>
  );
}

function NewTicket({ onDone }: { onDone: (id: number) => void }) {
  const { t, name } = useI18n();
  const [f, setF] = useState({ kind: "INCIDENT", module: "documents", category: "", impact: "MEDIUM", urgency: "MEDIUM", subject: "", description: "" });
  const [kb, setKb] = useState<any[] | null>(null);
  const [err, setErr] = useState<any>(null);
  const [solved, setSolved] = useState(false);
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  const suggest = () => get<any[]>(`/api/servicedesk/kb?q=${encodeURIComponent(`${f.subject} ${f.description}`)}`).then(setKb).catch(setErr);
  const P = { HIGH: 0, MEDIUM: 1, LOW: 2 } as any;
  const prio = ["P1", "P2", "P3", "P4", "P4"][P[f.impact] + P[f.urgency]];
  if (solved) return <div className="panel"><div className="note ok" role="status">{t("sd.glad")}</div></div>;
  return (
    <div className="panel stack">
      <div className="row-end ctrl">
        <Field label={t("sd.kind")}><select value={f.kind} onChange={e => set("kind", e.target.value)}>{["INCIDENT", "REQUEST"].map(k => <option key={k} value={k}>{t(`sd.kind_${k}`)}</option>)}</select></Field>
        <Field label={t("sd.module")}><select value={f.module} onChange={e => set("module", e.target.value)} data-testid="sd-module">{MODULES.map(m => <option key={m} value={m}>{m}</option>)}</select></Field>
        <Field label={t("sd.impact")}><select value={f.impact} onChange={e => set("impact", e.target.value)}>{["HIGH", "MEDIUM", "LOW"].map(k => <option key={k} value={k}>{t(`sd.lvl_${k}`)}</option>)}</select></Field>
        <Field label={t("sd.urgency")}><select value={f.urgency} onChange={e => set("urgency", e.target.value)}>{["HIGH", "MEDIUM", "LOW"].map(k => <option key={k} value={k}>{t(`sd.lvl_${k}`)}</option>)}</select></Field>
        <span className="chip warn">{t("sd.priority")}: {prio}</span>
      </div>
      <Field label={t("sd.subject")}><input value={f.subject} onChange={e => set("subject", e.target.value)} data-testid="sd-subject" /></Field>
      <Field label={t("sd.description")}><textarea rows={4} value={f.description} onChange={e => set("description", e.target.value)} data-testid="sd-description" /></Field>
      <ErrorNote error={err} />
      {kb === null ? <div><button className="btn primary" onClick={suggest} data-testid="sd-next">{t("sd.next")}</button></div> : <>
        {kb.length > 0 && <div className="stack"><h3>{t("sd.maybe")}</h3>
          {kb.map(a => <details key={a.id} onToggle={e => (e.target as HTMLDetailsElement).open && post(`/api/servicedesk/kb/${a.id}/feedback`, { kind: "view" }).catch(() => undefined)}>
            <summary>{name(a, "title_")}</summary><p>{name(a, "body_")}</p>
            <button className="btn" onClick={() => post(`/api/servicedesk/kb/${a.id}/feedback`, { kind: "deflected" }).then(() => setSolved(true)).catch(setErr)}>{t("sd.solved_it")}</button></details>)}</div>}
        <div><button className="btn primary" data-testid="sd-log" onClick={() => { setErr(null); post("/api/servicedesk/tickets", { ...f, kbTried: kb.map(a => a.id) }).then(r => onDone(r.id)).catch(setErr); }}>{t("sd.log")}</button></div>
      </>}
    </div>
  );
}

function Tickets({ scope, onOpen }: { scope: string; onOpen: (id: number) => void }) {
  const { t, date } = useI18n();
  const l = useAsync(() => get<any[]>(`/api/servicedesk/tickets?scope=${scope}`), [scope]);
  if (!l.data) return <div className="panel"><ErrorNote error={l.error} /><Loading /></div>;
  return (
    <div className="panel">
      {l.data.length === 0 ? <p className="muted">{t("sys.none")}</p> : <Table label={t(`sd.tab_${scope}`)}>
        <thead><tr><th>{t("sd.ref")}</th><th>{t("sd.priority")}</th><th>{t("sd.subject")}</th><th>{t("sd.module")}</th><th>{t("sd.group")}</th><th>{t("sd.assignee")}</th><th>{t("sd.status")}</th><th>{t("sd.resolve_due")}</th></tr></thead>
        <tbody>{l.data.map(x => <tr key={x.id}><td><button className="link" onClick={() => onOpen(x.id)}>{x.ref}</button></td><td>{x.priority}</td><td>{x.subject}</td><td dir="ltr">{x.module}</td><td dir="ltr">{x.group_code}</td><td dir="ltr">{x.assignee ?? "—"}</td>
          <td>{t(`sd.st_${x.status}`)}{x.escalation ? ` · ${t("sd.escalated", { n: x.escalation })}` : ""}</td><td className={x.breached ? "bad" : ""}>{date(x.resolve_due)}</td></tr>)}</tbody>
      </Table>}
    </div>
  );
}

function Ticket({ id, onBack }: { id: number; onBack: () => void }) {
  const { t, date } = useI18n();
  const d = useAsync(() => get<any>(`/api/servicedesk/tickets/${id}`), [id]);
  const [note, setNote] = useState("");
  const [who, setWho] = useState("");
  const [err, setErr] = useState<any>(null);
  const act = (action: string, extra: any = {}) => { setErr(null); post(`/api/servicedesk/tickets/${id}/act`, { action, note, ...extra }).then(() => { setNote(""); d.reload(); }).catch(setErr); };
  if (!d.data) return <div className="panel"><ErrorNote error={d.error} /><Loading /></div>;
  const x = d.data;
  return (
    <div className="panel stack">
      <div><button className="btn" onClick={onBack}>{t("common.back")}</button></div>
      <h2>{x.ref} · {x.subject}</h2>
      <p>{t(`sd.kind_${x.kind}`)} · {x.priority} · {t(`sd.st_${x.status}`)} · {x.group_code}{x.assignee ? ` · ${x.assignee}` : ""}</p>
      <p className="small muted">{t("sd.due", { respond: date(x.response_due), resolve: date(x.resolve_due) })}</p>
      <p className="wrap">{x.description}</p>
      {x.resolution && <div className="note ok">{t("sd.resolution")}: {x.resolution}</div>}
      <ol className="timeline">{x.events.map((e: any, i: number) => <li key={i}><b>{date(e.ts)}</b> · <span dir="ltr">{e.actor}</span> · {t(`sd.ev_${e.kind}`)}{e.note ? ` – ${e.note}` : ""}</li>)}</ol>
      <Field label={t("sd.note")}><textarea rows={2} value={note} onChange={e => setNote(e.target.value)} data-testid="sd-note" /></Field>
      <ErrorNote error={err} />
      <div className="ctrl">
        {x.canAct && <>
          {["NEW", "ASSIGNED", "IN_PROGRESS", "WAITING"].includes(x.status) && <><select aria-label={t("sd.assignee")} value={who} onChange={e => setWho(e.target.value)}><option value="">{t("sd.me")}</option>{x.members.map((m: string) => <option key={m} value={m}>{m}</option>)}</select>
            <button className="btn" onClick={() => act("assign", who ? { assignee: who } : {})} data-testid="sd-assign">{t("sd.a_assign")}</button></>}
          {["NEW", "ASSIGNED", "WAITING"].includes(x.status) && <button className="btn" onClick={() => act("start")}>{t("sd.a_start")}</button>}
          {["ASSIGNED", "IN_PROGRESS"].includes(x.status) && <button className="btn" onClick={() => act("wait")}>{t("sd.a_wait")}</button>}
          {["ASSIGNED", "IN_PROGRESS", "WAITING"].includes(x.status) && <button className="btn primary" onClick={() => act("resolve")} data-testid="sd-resolve">{t("sd.a_resolve")}</button>}
        </>}
        {x.status === "RESOLVED" && <><button className="btn primary" onClick={() => act("close")} data-testid="sd-close">{t("sd.a_close")}</button><button className="btn" onClick={() => act("reopen")}>{t("sd.a_reopen")}</button></>}
        <button className="btn" onClick={() => act("comment")}>{t("sd.a_comment")}</button>
      </div>
    </div>
  );
}

function SdDashboard() {
  const { t, num } = useI18n();
  const d = useAsync(() => get<any>("/api/servicedesk/dashboard"), []);
  if (!d.data) return <div className="panel"><ErrorNote error={d.error} /><Loading /></div>;
  return (
    <div className="stack">
      <div className="panel stack">
        <h2>{t("sd.targets")}</h2>
        <Table label={t("sd.targets")}>
          <thead><tr><th>{t("sd.priority")}</th><th>{t("sd.respond_in")}</th><th>{t("sd.resolve_in")}</th><th>{t("sd.resolved")}</th><th>{t("sd.within")}</th><th>{t("sd.avg_response")}</th><th>{t("sd.avg_resolve")}</th></tr></thead>
          <tbody>{["P1", "P2", "P3", "P4"].map(p => { const s = d.data.sla.find((x: any) => x.priority === p); const tg = d.data.rule.targets[p];
            return <tr key={p}><td>{p}</td><td>{t("sd.minutes", { n: tg.respondMinutes })}</td><td>{t("sd.hours", { n: tg.resolveHours })}</td><td>{num(s?.resolved ?? 0)}</td><td>{num(s?.within ?? 0)}</td><td>{s?.avg_response_min ?? "—"}</td><td>{s?.avg_resolve_h ?? "—"}</td></tr>; })}</tbody>
        </Table>
        <p className="small">{t("sd.deflection", { n: d.data.kb.deflected, v: d.data.kb.views })}</p>
      </div>
      <div className="panel stack">
        <h2>{t("sd.open_by")}</h2>
        <Table label={t("sd.open_by")}>
          <thead><tr><th>{t("sd.priority")}</th><th>{t("sd.status")}</th><th>{t("sd.count")}</th><th>{t("sd.breached")}</th></tr></thead>
          <tbody>{d.data.by.map((x: any, i: number) => <tr key={i}><td>{x.priority}</td><td>{t(`sd.st_${x.status}`)}</td><td>{x.n}</td><td className={x.breached ? "bad" : ""}>{x.breached}</td></tr>)}</tbody>
        </Table>
      </div>
    </div>
  );
}

function Kb({ canEdit }: { canEdit: boolean }) {
  const { t, name } = useI18n();
  const [q, setQ] = useState("");
  const l = useAsync(() => get<any[]>(`/api/servicedesk/kb?q=${encodeURIComponent(q)}`), [q]);
  return (
    <div className="panel stack">
      <Field label={t("sd.search_kb")}><input value={q} onChange={e => setQ(e.target.value)} /></Field>
      {(l.data ?? []).map(a => <details key={a.id}><summary>{name(a, "title_")} <span className="small muted">({a.module} · {t("sd.views", { n: a.views })})</span></summary><p>{name(a, "body_")}</p>
        <button className="btn" onClick={() => post(`/api/servicedesk/kb/${a.id}/feedback`, { kind: "helpful" }).then(l.reload)}>{t("sd.helpful")} ({a.helpful})</button></details>)}
      {canEdit && <p className="small muted">{t("sd.kb_edit_hint")}</p>}
    </div>
  );
}

/* =============================== document management =============================== */

export function Attachments({ entity, entityRef, canAdd }: { entity: string; entityRef: string; canAdd: boolean }) {
  const { t, day } = useI18n();
  const l = useAsync(() => get<any[]>(`/api/edm/documents?entity=${entity}&entityRef=${encodeURIComponent(entityRef)}`), [entity, entityRef]);
  const [err, setErr] = useState<any>(null);
  return (
    <div className="panel stack" data-testid="attachments">
      <h2>{t("edm.attachments")}</h2>
      <ErrorNote error={err} />
      {!l.data ? <Loading /> : l.data.length === 0 ? <p className="muted">{t("edm.none")}</p> :
        <ul>{l.data.map(d => <li key={d.id}><button className="link" onClick={() => openFile(`/api/edm/documents/${d.id}/content`).catch(setErr)}>{d.title}</button> · {t(`edm.type_${d.doc_type}`)} · {day(d.doc_date)} · <span className="small muted" dir="ltr">{d.ref}</span></li>)}</ul>}
      {canAdd && <Upload fixed={{ entity, entityRef }} onDone={l.reload} />}
    </div>
  );
}

function Upload({ fixed, onDone }: { fixed?: { entity: string; entityRef: string }; onDone: () => void }) {
  const { t } = useI18n();
  const meta = useAsync(() => get<any>("/api/edm/meta"), []);
  const [f, setF] = useState<any>({ title: "", docType: "INVOICE", docDate: TODAY, department: "", tags: "", scanned: true, entity: fixed?.entity ?? "", entityRef: fixed?.entityRef ?? "" });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!file) return;
    setBusy(true); setErr(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      await post("/api/edm/documents", { ...f, entity: f.entity || undefined, entityRef: f.entityRef || undefined, filename: file.name, mime: file.type || "application/pdf", contentBase64: btoa(bin) });
      setFile(null); setF({ ...f, title: "" }); onDone();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <h3>{t("edm.add")}</h3>
      <div className="row-end ctrl">
        <Field label={t("edm.file")}><input type="file" accept="application/pdf,image/png,image/jpeg,image/tiff" onChange={e => setFile(e.target.files?.[0] ?? null)} data-testid="edm-file" /></Field>
        <Field label={t("edm.title")}><input value={f.title} onChange={e => setF({ ...f, title: e.target.value })} data-testid="edm-title" /></Field>
        <Field label={t("edm.type")}><select value={f.docType} onChange={e => setF({ ...f, docType: e.target.value })}>{(meta.data?.types ?? []).map((k: string) => <option key={k} value={k}>{t(`edm.type_${k}`)}</option>)}</select></Field>
        <Field label={t("edm.date")}><input type="date" value={f.docDate} onChange={e => setF({ ...f, docDate: e.target.value })} /></Field>
      </div>
      <div className="row-end ctrl">
        {!fixed && <><Field label={t("edm.entity")}><select value={f.entity} onChange={e => setF({ ...f, entity: e.target.value })}><option value="">—</option>{(meta.data?.entities ?? []).map((k: string) => <option key={k} value={k}>{t(`edm.ent_${k}`)}</option>)}</select></Field>
          <Field label={t("edm.entity_ref")}><input dir="ltr" value={f.entityRef} onChange={e => setF({ ...f, entityRef: e.target.value.trim() })} /></Field></>}
        <Field label={t("edm.department")}><input value={f.department} onChange={e => setF({ ...f, department: e.target.value })} /></Field>
        <Field label={t("edm.tags")}><input value={f.tags} onChange={e => setF({ ...f, tags: e.target.value })} /></Field>
        <label className="ctrl"><input type="checkbox" checked={f.scanned} onChange={e => setF({ ...f, scanned: e.target.checked })} /> {t("edm.scanned")}</label>
      </div>
      <ErrorNote error={err} />
      <div><button className="btn primary" disabled={!file || busy} onClick={send} data-testid="edm-upload">{t("edm.upload")}</button></div>
    </div>
  );
}

export function EdmPage({ canAdd }: { canAdd: boolean }) {
  const { t, day, name } = useI18n();
  const meta = useAsync(() => get<any>("/api/edm/meta"), []);
  const [p, setP] = useState({ q: "", type: "", year: "", month: "", tag: "" });
  const [run, setRun] = useState(0);
  const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
  const l = useAsync(() => get<any[]>(`/api/edm/documents?${qs}`), [run]);
  const [err, setErr] = useState<any>(null);
  return (
    <section className="view">
      <h1>{t("edm.page")}</h1>
      <p className="muted">{t("edm.help")}</p>
      <div className="panel stack">
        <div className="row-end ctrl">
          <Field label={t("edm.search")}><input value={p.q} onChange={e => setP({ ...p, q: e.target.value })} data-testid="edm-q" /></Field>
          <Field label={t("edm.type")}><select value={p.type} onChange={e => setP({ ...p, type: e.target.value })}><option value="">{t("fr.all")}</option>{(meta.data?.types ?? []).map((k: string) => <option key={k} value={k}>{t(`edm.type_${k}`)}</option>)}</select></Field>
          <Field label={t("fr.p_year")}><input dir="ltr" size={5} value={p.year} onChange={e => setP({ ...p, year: e.target.value })} /></Field>
          <Field label={t("fr.p_month")}><input dir="ltr" size={3} value={p.month} onChange={e => setP({ ...p, month: e.target.value })} /></Field>
          <Field label={t("edm.tag")}><input value={p.tag} onChange={e => setP({ ...p, tag: e.target.value })} /></Field>
          <button className="btn primary" onClick={() => setRun(run + 1)}>{t("sys.show")}</button>
        </div>
        <ErrorNote error={err || l.error} />
        {!l.data ? <Loading /> : <Table label={t("edm.page")}>
          <thead><tr><th>{t("edm.ref")}</th><th>{t("edm.title")}</th><th>{t("edm.type")}</th><th>{t("edm.date")}</th><th>{t("edm.ministry")}</th><th>{t("edm.entity")}</th><th>{t("edm.tags")}</th><th>{t("edm.size")}</th></tr></thead>
          <tbody>{l.data.map(d => <tr key={d.id}><td dir="ltr">{d.ref}</td><td><button className="link" onClick={() => openFile(`/api/edm/documents/${d.id}/content`).catch(setErr)}>{d.title}</button>{d.scanned ? <span className="small muted"> · {t("edm.scanned")}</span> : null}</td>
            <td>{t(`edm.type_${d.doc_type}`)}</td><td>{day(d.doc_date)}</td><td>{d.ministry_id ? name(d, "ministry_") : "—"}</td><td dir="ltr">{d.entity ? `${d.entity} ${d.entity_ref}` : "—"}</td><td className="small">{(d.tags ?? []).join(", ")}</td><td className="num">{Math.ceil(d.size / 1024)} KB</td></tr>)}</tbody>
        </Table>}
      </div>
      {canAdd && <div className="panel"><Upload onDone={() => setRun(run + 1)} /></div>}
    </section>
  );
}

/* =============================== each user's own settings =============================== */

export function AccountExtras() {
  const { t, day } = useI18n();
  const c = useAsync(() => get<any>("/api/me/contact"), []);
  const cal = useAsync(() => get<any>("/api/me/calendar"), []);
  const key = useAsync(() => get<any>("/api/me/signing-key"), []);
  const [f, setF] = useState<any>(null);
  const [feed, setFeed] = useState<any>(null);
  const [err, setErr] = useState<any>(null);
  const [saved, setSaved] = useState(false);
  const v = f ?? (c.data ? { email: c.data.email ?? "", mobile: c.data.mobile ?? "", notifyEmail: c.data.notify_email, notifySms: c.data.notify_sms } : null);
  return (
    <>
      <div className="panel stack">
        <h2>{t("acc.notifications")}</h2>
        <p className="small muted">{t("acc.notifications_help")}</p>
        {!v ? <Loading /> : <>
          <div className="row-end ctrl">
            <Field label={t("acc.email")}><input dir="ltr" type="email" value={v.email} onChange={e => setF({ ...v, email: e.target.value })} /></Field>
            <Field label={t("acc.mobile")}><input dir="ltr" value={v.mobile} onChange={e => setF({ ...v, mobile: e.target.value })} /></Field>
            <label className="ctrl"><input type="checkbox" checked={v.notifyEmail} onChange={e => setF({ ...v, notifyEmail: e.target.checked })} /> {t("acc.by_email")}</label>
            <label className="ctrl"><input type="checkbox" checked={v.notifySms} onChange={e => setF({ ...v, notifySms: e.target.checked })} /> {t("acc.by_sms")}</label>
          </div>
          <ErrorNote error={err} />{saved && <div className="note ok" role="status">{t("acc.saved")}</div>}
          <div><button className="btn primary" onClick={() => { setErr(null); setSaved(false); post("/api/me/contact", { ...v, email: v.email || null, mobile: v.mobile || null }).then(() => { setSaved(true); c.reload(); setF(null); }).catch(setErr); }}>{t("common.save")}</button></div>
        </>}
      </div>
      <div className="panel stack">
        <h2>{t("acc.calendar")}</h2>
        <p className="small muted">{t("acc.calendar_help")}</p>
        {cal.data?.active && !feed && <p>{t("acc.calendar_active", { date: day(cal.data.since) })}</p>}
        {feed && <div className="note warn" role="status">{t("acc.calendar_url")} <code dir="ltr" data-testid="ical-url">{feed.url}</code> · <a href={feed.webcal}>{t("acc.subscribe")}</a></div>}
        <div className="ctrl"><button className="btn" onClick={() => post("/api/me/calendar").then(r => { setFeed(r); cal.reload(); }).catch(setErr)} data-testid="ical-new">{cal.data?.active ? t("acc.calendar_replace") : t("acc.calendar_create")}</button>
          {cal.data?.active && <button className="btn" onClick={() => post("/api/me/calendar/stop").then(() => { setFeed(null); cal.reload(); }).catch(setErr)}>{t("acc.calendar_stop")}</button>}</div>
      </div>
      <div className="panel stack">
        <h2>{t("acc.signing")}</h2>
        <p className="small muted">{t("acc.signing_help")}</p>
        {!key.data ? <Loading /> : <dl className="kv">
          <dt>{t("acc.algorithm")}</dt><dd dir="ltr">{key.data.algorithm}</dd>
          <dt>{t("acc.fingerprint")}</dt><dd dir="ltr" className="mono">{key.data.fingerprint}</dd>
          <dt>{t("acc.cert_serial")}</dt><dd dir="ltr" className="mono">{key.data.serial ?? "—"}</dd>
          <dt>{t("acc.cert_until")}</dt><dd>{key.data.notAfter ? day(key.data.notAfter) : "—"}</dd>
          <dt>{t("acc.previous_keys")}</dt><dd>{key.data.history.length}</dd>
        </dl>}
      </div>
    </>
  );
}
