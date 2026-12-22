/*
 * GRP 5 – Contract management.
 *  - Register: contracts by status, value (with variations), progress, payments and alerts.
 *  - The procurement officer registers a contract on an awarded commitment, records
 *    guarantees, proposes variations and closes the contract with the supplier's rating.
 *  - The spending unit accepts milestones (signed certificate) and raises the payments:
 *    advance, milestones (net of retention and advance recovery) and retention release.
 *  - The ministry approves variations (signed) and can terminate a contract (signed).
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { ExportMenu } from "./Governance";

const tone = (s: string) => ["ACTIVE", "ACCEPTED", "VALID", "APPROVED", "CLOSED"].includes(s) ? "ok" : ["TERMINATED", "CANCELLED", "REJECTED", "CALLED"].includes(s) ? "bad" : s === "RELEASED" ? "quiet" : "warn";
const KINDS = ["WORKS", "GOODS", "SERVICES", "CONSULTING"];
const todayIso = () => new Date().toISOString().slice(0, 10);
const plus = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

function Alerts({ rows }: { rows: any[] }) {
  const { t, day, money } = useI18n();
  if (!rows.length) return null;
  return (
    <div className="panel stack" data-testid="contract-alerts">
      <div className="eyebrow">{t("ct.alerts")}</div>
      <ul className="plain">
        {rows.map((a, i) => (
          <li key={i} className="row-between">
            <span><span className={`chip ${a.kind.endsWith("EXPIRING") ? "warn" : "bad"}`}>{t(`ct.alert_${a.kind}`)}</span>{" "}
              <a className="mono" href={`#/contracts/${a.contract_id}`}>{a.ref}</a> · {a.kind.startsWith("GUARANTEE") ? <>{t(`ct.g_${a.detail}`)} <span className="mono">{a.label}</span> · {money(a.amount)}</> : a.label ?? a.title}</span>
            <span className="small">{day(a.date)} · {a.days < 0 ? t("ct.days_ago", { n: -a.days }) : t("ct.in_days", { n: a.days })}</span>
          </li>))}
      </ul>
    </div>
  );
}

export function ContractsPage({ role }: { role: string }) {
  const { t, money, day } = useI18n();
  const [filter, setFilter] = useState("open");
  const list = useAsync(() => get<any[]>(`/api/contracts${filter ? `?status=${filter}` : ""}`), [filter]);
  const alerts = useAsync(() => get<any[]>("/api/contracts/alerts"), []);
  const [adding, setAdding] = useState(false);
  return (
    <section className="view">
      <h1>{t("ct.title")}</h1>
      <p className="muted">{t("ct.help")}</p>
      {alerts.data && <Alerts rows={alerts.data} />}
      {role === "PROCUREMENT_OFFICER" && (adding
        ? <NewContract onDone={id => go(`/contracts/${id}`)} onCancel={() => setAdding(false)} />
        : <div><button className="btn primary" onClick={() => setAdding(true)}>{t("ct.register")}</button></div>)}
      <div className="row-between">
        <div className="seg" role="tablist">
          {[["open", "ct.f_open"], ["CLOSED", "ct.f_closed"], ["TERMINATED", "ct.f_terminated"], ["CANCELLED", "ct.f_cancelled"], ["CARRIED_FORWARD", "ct.f_carried"], ["", "ct.f_all"]].map(([k, l]) =>
            <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{t(l)}</button>)}
        </div>
        <ExportMenu path={`/api/contracts${filter ? `?status=${filter}` : ""}`} name="contracts" />
      </div>
      <ErrorNote error={list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : (
        <div className="tbl"><table data-testid="contracts">
          <thead><tr><th>{t("ct.contract")}</th><th>{t("pp.supplier")}</th><th className="n">{t("ct.value")}</th><th className="n">{t("ct.progress")}</th><th className="n">{t("cm.paid")}</th><th>{t("ct.end")}</th><th>{t("field.status")}</th></tr></thead>
          <tbody>{list.data.map(c => (
            <tr key={c.id} data-testid={`contract-${c.ref}`}>
              <td><a className="mono" href={`#/contracts/${c.id}`}><b>{c.ref}</b></a> <span className="chip quiet">{t(`ct.kind_${c.kind}`)}</span><div className="small">{c.title}</div>
                <div className="small muted">{[c.procurement_ref, c.commitment_ref].filter(Boolean).join(" · ")}</div></td>
              <td>{c.supplier_name}</td>
              <td className="n">{money(c.current_amount, c.currency)}{c.current_amount !== c.original_amount && <div className="small muted">{t("ct.original")} {money(c.original_amount, c.currency)}</div>}</td>
              <td className="n"><meter min={0} max={100} value={c.progress_pct} aria-label={`${t("ct.progress")} ${c.ref}`} /> {c.progress_pct}%</td>
              <td className="n">{money(c.paid, c.currency)}</td>
              <td>{day(c.end_date)}{c.next_due && <div className="small muted">{t("ct.next_due", { date: day(c.next_due) })}</div>}</td>
              <td><span className={`chip ${tone(c.status)}`}>{t(`ct.status_${c.status}`)}</span>
                {c.variations_pending > 0 && <> <span className="chip warn">{t("ct.variation_pending")}</span></>}
                {c.alerts.length > 0 && <> <span className="chip bad" title={c.alerts.map((a: string) => t(`ct.alert_${a}`)).join(", ")}>⚠ {c.alerts.length}</span></>}</td>
            </tr>))}</tbody>
        </table></div>)}
    </section>
  );
}

/* ---------------- Register a contract ---------------- */

function NewContract({ onDone, onCancel }: { onDone: (id: number) => void; onCancel: () => void }) {
  const { t, money } = useI18n();
  const ks = useAsync(() => get<any[]>("/api/contracts/registrable"), []);
  const [f, setF] = useState({ commitmentId: "", title: "", kind: "WORKS", signedOn: todayIso(), startDate: todayIso(), endDate: plus(180), advancePct: "0", retentionPct: "0", performancePct: "0", defectsDays: "0", fundingType: "" });
  const [later, setLater] = useState<{ year: string; amount: string }[]>([]);
  const [ms, setMs] = useState([{ description: "", dueDate: plus(60), amount: "" }]);
  const [error, setError] = useState<any>(null);
  const k = ks.data?.find(x => String(x.id) === f.commitmentId);
  const total = ms.reduce((a, m) => a + (Number(m.amount) || 0), 0);
  const laterTotal = f.fundingType === "LONG_TERM" ? later.reduce((a, y) => a + (Number(y.amount) || 0), 0) : 0;
  const set = (i: number, patch: any) => setMs(ms.map((m, j) => j === i ? { ...m, ...patch } : m));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const r = await post<any>("/api/contracts", { ...f, commitmentId: Number(f.commitmentId), advancePct: Number(f.advancePct), retentionPct: Number(f.retentionPct),
        performancePct: Number(f.performancePct), defectsDays: Number(f.defectsDays), milestones: ms.map(m => ({ ...m, amount: Number(m.amount) })),
        fundingType: f.fundingType || undefined, laterYears: f.fundingType === "LONG_TERM" ? later.map(y => ({ year: Number(y.year), amount: Number(y.amount) })) : undefined });
      onDone(r.id);
    } catch (err) { setError(err); }
  };
  return (
    <form className="panel form stack" onSubmit={submit} data-testid="new-contract">
      <div className="eyebrow">{t("ct.register")}</div>
      <Field label={t("ct.on_commitment")} hint={ks.data && !ks.data.length ? t("ct.no_registrable") : undefined}>
        <select required value={f.commitmentId} onChange={e => { const x = ks.data?.find(y => String(y.id) === e.target.value); setF({ ...f, commitmentId: e.target.value, title: x?.description ?? "" }); }}>
          <option value="" />{(ks.data ?? []).map(x => <option key={x.id} value={x.id}>{x.ref}{x.procurement_ref ? ` (${x.procurement_ref})` : ""} · {x.supplier_name} · {money(x.amount, x.currency)}</option>)}
        </select></Field>
      <div className="grid2">
        <Field label={t("ct.title_field")}><input required value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
        <Field label={t("ct.kind")}><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{KINDS.map(x => <option key={x} value={x}>{t(`ct.kind_${x}`)}</option>)}</select></Field>
        <Field label={t("ct.signed_on")}><input type="date" required value={f.signedOn} onChange={e => setF({ ...f, signedOn: e.target.value })} /></Field>
        <Field label={t("ct.start")}><input type="date" required value={f.startDate} onChange={e => setF({ ...f, startDate: e.target.value })} /></Field>
        <Field label={t("ct.end")}><input type="date" required value={f.endDate} onChange={e => setF({ ...f, endDate: e.target.value })} /></Field>
        <Field label={t("ct.defects_days")}><input dir="ltr" inputMode="numeric" value={f.defectsDays} onChange={e => setF({ ...f, defectsDays: e.target.value })} /></Field>
        <Field label={t("ct.advance_pct")}><input dir="ltr" inputMode="decimal" value={f.advancePct} onChange={e => setF({ ...f, advancePct: e.target.value })} /></Field>
        <Field label={t("ct.retention_pct")}><input dir="ltr" inputMode="decimal" value={f.retentionPct} onChange={e => setF({ ...f, retentionPct: e.target.value })} /></Field>
        <Field label={t("ct.performance_pct")}><input dir="ltr" inputMode="decimal" value={f.performancePct} onChange={e => setF({ ...f, performancePct: e.target.value })} /></Field>
        <Field label={t("ct.funding_type")} hint={t("ct.funding_hint")}><select value={f.fundingType} onChange={e => setF({ ...f, fundingType: e.target.value })}>
          <option value="">{t("ct.funding_auto")}</option>{["CURRENT", "YEARLY", "LONG_TERM"].map(x => <option key={x} value={x}>{t(`ct.ft_${x}`)}</option>)}</select></Field>
      </div>
      {f.fundingType === "LONG_TERM" && <div className="stack" data-testid="later-years">
        <div className="eyebrow">{t("ct.later_years")}</div>
        {later.map((y, i) => <div className="ctrl" key={i}>
          <input aria-label={`${t("ct.year")} ${i + 1}`} dir="ltr" size={6} value={y.year} onChange={e => setLater(later.map((x, j) => j === i ? { ...x, year: e.target.value } : x))} />
          <input aria-label={`${t("ct.amount")} ${i + 1}`} dir="ltr" inputMode="decimal" value={y.amount} onChange={e => setLater(later.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} />
          <button type="button" className="btn ghost" onClick={() => setLater(later.filter((_, j) => j !== i))}>{t("bp.remove")}</button></div>)}
        <div><button type="button" className="btn" onClick={() => setLater([...later, { year: String(new Date().getFullYear() + later.length + 1), amount: "" }])}>{t("ct.add_year")}</button></div>
      </div>}
      <div className="eyebrow">{t("ct.schedule")}</div>
      <div className="tbl"><table data-testid="schedule-form">
        <thead><tr><th>#</th><th>{t("ct.m_desc")}</th><th>{t("ct.m_due")}</th><th className="n">{t("ct.amount")}</th><th /></tr></thead>
        <tbody>{ms.map((m, i) => (
          <tr key={i}>
            <td>{i + 1}</td>
            <td><input required aria-label={`${t("ct.m_desc")} ${i + 1}`} value={m.description} onChange={e => set(i, { description: e.target.value })} /></td>
            <td><input type="date" required aria-label={`${t("ct.m_due")} ${i + 1}`} value={m.dueDate} onChange={e => set(i, { dueDate: e.target.value })} /></td>
            <td className="n"><input required dir="ltr" inputMode="decimal" aria-label={`${t("ct.amount")} ${i + 1}`} value={m.amount} onChange={e => set(i, { amount: e.target.value })} /></td>
            <td>{ms.length > 1 && <button type="button" className="btn ghost" onClick={() => setMs(ms.filter((_, j) => j !== i))}>{t("bp.remove")}</button>}</td>
          </tr>))}
          <tr className="total"><td colSpan={3}><b>{t("rep.total")}</b>{k && <span className="small muted"> · {t("ct.must_equal", { amount: money(k.amount + laterTotal, k.currency) })}</span>}</td>
            <td className="n" data-testid="schedule-total"><span className={k && Math.round(total * 100) !== Math.round((k.amount + laterTotal) * 100) ? "chip bad" : "chip ok"}>{money(total, k?.currency)}</span></td><td /></tr>
        </tbody>
      </table></div>
      <div><button type="button" className="btn" onClick={() => setMs([...ms, { description: "", dueDate: f.endDate, amount: "" }])}>{t("ct.add_milestone")}</button></div>
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("ct.register_submit")}</button><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}

/* ---------------- One contract ---------------- */

function Checks({ checks }: { checks: any[] }) {
  const { t, money, day } = useI18n();
  return (
    <ul className="checks">
      {checks.map(c => <li key={c.key} className={c.ok ? "ok" : "bad"}><span aria-hidden="true">{c.ok ? "✓" : "✕"}</span> {t(c.key, { ...c.params, amount: c.params?.amount !== undefined ? money(c.params.amount) : undefined, date: c.params?.date ? day(c.params.date) : "—" })}</li>)}
    </ul>
  );
}

export function ContractPage({ id, role }: { id: number; role: string }) {
  const { t, money, day, date, name } = useI18n();
  const ct = useAsync(() => get<any>(`/api/contracts/${id}`), [id]);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const [note, setNote] = useState<Record<number, string>>({});
  const [panel, setPanel] = useState<string | null>(null);
  const act = async (path: string, body: any, done: (r: any) => string) => {
    setError(null); setMsg(null);
    try { const r = await post<any>(`/api/contracts/${id}${path}`, body); setMsg(done(r)); setPanel(null); ct.reload(); return r; } catch (e) { setError(e); }
  };
  if (!ct.data) return <section className="view">{ct.error ? <ErrorNote error={ct.error} /> : <Loading />}</section>;
  const c = ct.data, cur = c.currency;
  const can = (a: string) => c.actions.includes(a);
  const payLink = (r: any) => t("ct.payment_raised", { ref: r.documentRef, net: money(r.net, cur) });
  return (
    <section className="view" data-testid="contract">
      <div className="row-between">
        <h1><span className="mono">{c.ref}</span> · {c.title}</h1>
        <span className={`chip ${tone(c.status)}`}>{t(`ct.status_${c.status}`)}</span>
      </div>
      <p className="muted">{c.supplier_name} <span className="mono small">{c.supplier_ref}</span> · {name({ name_en: c.unit_en, name_ar: c.unit_ar, name_fr: c.unit_fr })} · {t(`ct.kind_${c.kind}`)}
        {c.procurement_ref && <> · {t(`pp.method_${c.procurement_method}`)} <span className="mono">{c.procurement_ref}</span></>} · {t("cm.commitment")} <a className="mono" href="#/procurement/commitments">{c.commitment_ref}</a></p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
      {c.alerts.length > 0 && <Alerts rows={c.alerts} />}

      <div className="kpis" data-testid="contract-figures">
        <div className="kpi"><span>{t("ct.value")}</span><b>{money(c.current_amount, cur)}</b><small>{c.variation_total !== 0 ? t("ct.original_plus", { original: money(c.original_amount, cur), change: money(c.variation_total, cur) }) : t("ct.as_signed")}</small></div>
        <div className="kpi"><span>{t("ct.progress")}</span><b>{c.progress_pct}%</b><small>{t("ct.accepted_amount", { amount: money(c.accepted, cur) })}</small></div>
        <div className="kpi"><span>{t("cm.paid")}</span><b>{money(c.paid, cur)}</b><small>{t("ct.invoiced", { amount: money(c.invoiced, cur) })}</small></div>
        <div className="kpi"><span>{t("ct.variations_used")}</span><b>{c.variation_used_pct}%</b><small>{t("ct.of_limit", { pct: c.variation_limit_pct })}</small></div>
        {c.advance_pct > 0 && <div className="kpi"><span>{t("ct.advance")}</span><b>{money(c.advance_outstanding, cur)}</b><small>{t("ct.advance_detail", { paid: money(c.advance_paid, cur), recovered: money(c.advance_recovered, cur) })}</small></div>}
        {c.retention_pct > 0 && <div className="kpi"><span>{t("ct.retention_held")}</span><b>{money(c.retention_held, cur)}</b><small>{c.defects_end ? t("ct.defects_until", { date: day(c.defects_end) }) : t("ct.retention_pct_of", { pct: c.retention_pct })}</small></div>}
      </div>
      <dl className="facts">
        <dt>{t("ct.dates")}</dt><dd>{t("ct.signed_on")} {day(c.signed_on)} · {day(c.start_date)} → {day(c.end_date)}{c.completed_on && <> · {t("ct.completed_on", { date: day(c.completed_on) })}</>}</dd>
        <dt>{t("ct.terms")}</dt><dd>{t("ct.terms_line", { advance: c.advance_pct, retention: c.retention_pct, performance: c.performance_pct, days: c.defects_days })}</dd>
        <dt>{t("ct.funding_type")}</dt><dd data-testid="funding">{t(`ct.ft_${c.funding_type}`)} · {c.years.map((y: any) => `${y.year}: ${money(y.amount, cur)}`).join(" · ")}
          {c.total_value !== null && c.total_value !== c.original_amount && <> · {t("ct.total_value")} {money(c.total_value, cur)}</>}{c.paid_before > 0 && <> · {t("ct.paid_before")} {money(c.paid_before, cur)}</>}
          {c.carried_from && <> · {t("ct.carried_from")} <a className="mono" href={`#/contracts/${c.carried_from.id}`}>{c.carried_from.ref}</a></>}
          {c.carried_to && <> · {t("ct.carried_to")} <a className="mono" href={`#/contracts/${c.carried_to.id}`}>{c.carried_to.ref}</a></>}</dd>
        <dt>{t("ct.supplier_record")}</dt><dd>{c.supplier_record.contracts === 0 ? t("ct.no_record") : t("ct.record_line", { n: c.supplier_record.contracts, q: c.supplier_record.quality ?? "—", time: c.supplier_record.time ?? "—", comp: c.supplier_record.compliance ?? "—", term: c.supplier_record.terminated })}</dd>
        {c.rating && <><dt>{t("ct.rating")}</dt><dd data-testid="rating">{t("ct.rating_line", { q: c.rating.quality, time: c.rating.time, comp: c.rating.compliance })}{c.rating.note && <> — {c.rating.note}</>}</dd></>}
        {c.status === "TERMINATED" && <><dt>{t("ct.termination")}</dt><dd>{c.close_reason} · {c.terminationSignatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>}</dd></>}
      </dl>

      {/* Advance and retention */}
      {(c.payable.advance || c.payable.retention) && can("pay") && <div className="grid2">
        {c.payable.advance && <div className="panel stack" data-testid="pay-advance"><div className="eyebrow">{t("ct.advance_payment", { pct: c.advance_pct })}</div>
          <b>{money(c.payable.advance.amount, cur)}</b><Checks checks={c.payable.advance.checks} />
          <div><button className="btn primary" disabled={!c.payable.advance.checks.every((x: any) => x.ok)} onClick={() => act("/payments", { kind: "ADVANCE" }, payLink)}>{t("ct.raise_payment")}</button></div></div>}
        {c.payable.retention && <div className="panel stack" data-testid="pay-retention"><div className="eyebrow">{t("ct.retention_release")}</div>
          <b>{money(c.payable.retention.amount, cur)}</b><Checks checks={c.payable.retention.checks} />
          <div><button className="btn primary" disabled={!c.payable.retention.checks.every((x: any) => x.ok)} onClick={() => act("/payments", { kind: "RETENTION" }, payLink)}>{t("ct.raise_payment")}</button></div></div>}
      </div>}

      {/* Milestones */}
      <div className="panel stack">
        <div className="eyebrow">{t("ct.schedule")}</div>
        <div className="tbl"><table data-testid="milestones">
          <thead><tr><th>#</th><th>{t("ct.m_desc")}</th><th>{t("ct.m_due")}</th><th className="n">{t("ct.amount")}</th><th>{t("field.status")}</th><th>{t("ct.payment")}</th></tr></thead>
          <tbody>{c.milestones.map((m: any) => {
            const pay = c.payable[`m${m.id}`];
            return (
              <tr key={m.id} data-testid={`milestone-${m.seq}`}>
                <td>{m.seq}</td>
                <td>{m.description}{m.added_by_variation && <> <span className="chip quiet">{t("ct.by_variation")}</span></>}
                  {m.acceptance_note && <div className="small muted">{t("ct.accepted_by", { who: m.accepted_by, date: day(m.accepted_on) })}: {m.acceptance_note} {m.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>}</div>}
                  {m.status === "PENDING" && can("accept") && <div className="ctrl">
                    <input aria-label={`${t("ct.acceptance_note")} ${m.seq}`} placeholder={t("ct.acceptance_note")} value={note[m.id] ?? ""} onChange={e => setNote({ ...note, [m.id]: e.target.value })} />
                    <button className="btn" onClick={() => act(`/milestones/${m.id}/accept`, { note: note[m.id] ?? "" }, () => t("ct.accepted_msg", { seq: m.seq }))}>{t("ct.accept")}</button></div>}</td>
                <td>{day(m.due_date)}{m.overdue && <> <span className="chip bad">{t("ct.overdue")}</span></>}</td>
                <td className="n">{money(m.amount, cur)}</td>
                <td><span className={`chip ${tone(m.status)}`}>{t(`ct.m_status_${m.status}`)}</span></td>
                <td className="small">
                  {m.payment ? <>{t("ct.split", { gross: money(m.payment.gross, cur), ret: money(m.payment.retention, cur), rec: money(m.payment.advance_recovery, cur), net: money(m.payment.net, cur) })}
                    <div><a className="mono" href={`#/documents/${m.payment.document_id}`}>{m.payment.document_ref}</a> · {m.payment.paid ? <span className="chip ok">{t("ct.paid")}</span> : <span className="chip warn">{t(`status.${m.payment.document_status}`)}</span>}</div></>
                    : m.split && <span className="muted">{t("ct.split", { gross: money(m.split.gross, cur), ret: money(m.split.retention, cur), rec: money(m.split.advanceRecovery, cur), net: money(m.split.net, cur) })}</span>}
                  {pay && can("pay") && <><Checks checks={pay.checks} />
                    <button className="btn primary" disabled={!pay.checks.every((x: any) => x.ok)} onClick={() => act("/payments", { kind: "MILESTONE", milestoneId: m.id }, payLink)}>{t("ct.raise_payment")}</button></>}
                </td>
              </tr>);
          })}</tbody>
        </table></div>
      </div>

      {/* Guarantees */}
      <div className="panel stack">
        <div className="row-between"><div className="eyebrow">{t("ct.guarantees")}</div>
          {can("guarantee") && panel !== "guarantee" && <button className="btn" onClick={() => setPanel("guarantee")}>{t("ct.record_guarantee")}</button>}</div>
        {c.performance_required > 0 && <p className="small muted">{t("ct.performance_required", { amount: money(c.performance_required, cur), pct: c.performance_pct })}</p>}
        {c.guarantees.length > 0 ? <div className="tbl"><table data-testid="guarantees">
          <thead><tr><th>{t("ct.g_kind")}</th><th>{t("ct.g_issuer")}</th><th className="n">{t("ct.amount")}</th><th>{t("ct.g_expiry")}</th><th>{t("field.status")}</th><th /></tr></thead>
          <tbody>{c.guarantees.map((g: any) => (
            <tr key={g.id}>
              <td>{t(`ct.g_${g.kind}`)}</td><td>{g.issuer} <span className="mono small">{g.number}</span></td><td className="n">{money(g.amount, cur)}</td>
              <td>{day(g.expiry)}{g.expiring && <> <span className="chip warn">{t("ct.expiring")}</span></>}{g.expired && <> <span className="chip bad">{t("ct.expired")}</span></>}</td>
              <td><span className={`chip ${tone(g.status)}`}>{t(`ct.g_status_${g.status}`)}</span></td>
              <td>{can("guarantee") && g.status === "VALID" && <button className="btn ghost" onClick={() => act(`/guarantees/${g.id}/release`, {}, () => t("ct.guarantee_released", { number: g.number }))}>{t("ct.release")}</button>}</td>
            </tr>))}</tbody>
        </table></div> : <p className="muted">{t("common.none")}</p>}
        {panel === "guarantee" && <GuaranteeForm cur={cur} onSubmit={b => act("/guarantees", b, () => t("ct.guarantee_recorded", { number: b.number }))} onCancel={() => setPanel(null)} />}
      </div>

      {/* Variations */}
      <div className="panel stack">
        <div className="row-between"><div className="eyebrow">{t("ct.variations")}</div>
          {can("propose_variation") && panel !== "variation" && <button className="btn" onClick={() => setPanel("variation")}>{t("ct.propose_variation")}</button>}</div>
        <p className="small muted">{t("ct.variation_rule", { pct: c.variation_limit_pct, used: c.variation_used_pct })}</p>
        {c.variations.map((v: any) => <Variation key={v.id} v={v} cur={cur} milestones={c.milestones} onDecide={(b: any) => act(`/variations/${v.id}/decision`, b, () => t(b.decision === "approve" ? "ct.variation_approved_msg" : "ct.variation_rejected_msg", { seq: v.seq }))} />)}
        {!c.variations.length && <p className="muted">{t("common.none")}</p>}
        {panel === "variation" && <VariationForm c={c} onSubmit={b => act("/variations", b, r => t("ct.variation_proposed_msg", { seq: r.seq }))} onCancel={() => setPanel(null)} />}
      </div>

      {/* Payments raised */}
      {c.payments_list.length > 0 && <div className="panel stack">
        <div className="eyebrow">{t("ct.payments")}</div>
        <div className="tbl"><table data-testid="contract-payments">
          <thead><tr><th>{t("ct.payment")}</th><th className="n">{t("ct.gross")}</th><th className="n">{t("ct.retention")}</th><th className="n">{t("ct.recovery")}</th><th className="n">{t("ct.net")}</th><th>{t("field.status")}</th></tr></thead>
          <tbody>{c.payments_list.map((p: any) => (
            <tr key={p.document_id} className={p.live ? "" : "muted"}>
              <td>{t(`ct.pk_${p.kind}`, { seq: c.milestones.find((m: any) => m.id === p.milestone_id)?.seq ?? "" })} · <a className="mono" href={`#/documents/${p.document_id}`}>{p.document_ref}</a></td>
              <td className="n">{money(p.gross, cur)}</td><td className="n">{money(p.retention, cur)}</td><td className="n">{money(p.advance_recovery, cur)}</td><td className="n"><b>{money(p.net, cur)}</b></td>
              <td>{p.paid ? <span className="chip ok">{t("ct.paid")}</span> : <span className="chip warn">{t(`status.${p.document_status}`)}</span>}</td>
            </tr>))}</tbody>
        </table></div>
      </div>}

      {/* Closure and termination */}
      {(can("close") || can("terminate") || can("cancel") || can("reregister")) && <div className="ctrl">
        {can("close") && panel !== "close" && <button className="btn primary" onClick={() => setPanel("close")}>{t("ct.close")}</button>}
        {can("reregister") && panel !== "reregister" && <button className="btn primary" onClick={() => setPanel("reregister")}>{t("ct.reregister")}</button>}
        {can("terminate") && panel !== "terminate" && <button className="btn danger" onClick={() => setPanel("terminate")}>{t("ct.terminate")}</button>}
        {can("cancel") && panel !== "cancel" && <button className="btn danger" onClick={() => setPanel("cancel")}>{t("ct.cancel")}</button>}
      </div>}
      {panel === "cancel" && <ReasonForm title={t("ct.cancel")} help={t("ct.cancel_help")} submit={t("ct.cancel_submit")} testId="cancel-form"
        onSubmit={reason => act("/cancel", { reason }, r => t("ct.cancelled_msg", { ref: c.ref, released: money(r.released, cur) }))} onCancel={() => setPanel(null)} />}
      {panel === "reregister" && <ReregisterForm c={c} onSubmit={b => act("/reregister", b, r => t("ct.reregistered_msg", { ref: r.ref, commitment: r.commitment }))} onCancel={() => setPanel(null)} />}
      {panel === "close" && <CloseForm onSubmit={b => act("/close", b, () => t("ct.closed_msg", { ref: c.ref }))} onCancel={() => setPanel(null)} />}
      {panel === "terminate" && <TerminateForm hasPerformance={c.guarantees.some((g: any) => g.kind === "PERFORMANCE" && g.status === "VALID")} onSubmit={b => act("/terminate", b, () => t("ct.terminated_msg", { ref: c.ref }))} onCancel={() => setPanel(null)} />}
      <p className="small muted">{t("ct.registered_by", { who: c.created_by_name })}{c.closed_at && <> · {t("ct.closed_at", { who: c.closed_by_name, at: date(c.closed_at) })}</>}</p>
      <div><a className="btn ghost" href="#/contracts">{t("ct.back")}</a></div>
    </section>
  );
}

function ReasonForm({ title, help, submit, testId, onSubmit, onCancel }: { title: string; help: string; submit: string; testId: string; onSubmit: (reason: string) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  return (
    <form className="panel form stack" data-testid={testId} onSubmit={e => { e.preventDefault(); onSubmit(reason); }}>
      <div className="eyebrow">{title}</div>
      <p className="small muted">{help}</p>
      <Field label={t("gl.reason")}><textarea required value={reason} onChange={e => setReason(e.target.value)} /></Field>
      <div className="ctrl"><button className="btn danger">{submit}</button><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}

/** FP 4.3.11: the contract registered again on the new year's budget. */
function ReregisterForm({ c, onSubmit, onCancel }: { c: any; onSubmit: (b: any) => void; onCancel: () => void }) {
  const { t, money, name } = useI18n();
  const lines = useAsync(() => get<any[]>("/api/budget-lines"), []);
  const year = new Date().getFullYear();
  const outstanding = Math.round(((c.total_value ?? c.current_amount) - c.paid_before - c.paid) * 100) / 100;
  const [f, setF] = useState({ totalValue: String(c.total_value ?? c.current_amount), currentYearAmount: String(outstanding), budgetLineId: "", fundingBasis: "RELEASED" });
  return (
    <form className="panel form stack" data-testid="reregister-form" onSubmit={e => { e.preventDefault(); onSubmit({ ...f, totalValue: Number(f.totalValue), currentYearAmount: Number(f.currentYearAmount) }); }}>
      <div className="eyebrow">{t("ct.reregister")}</div>
      <p className="small muted">{t("ct.reregister_help", { outstanding: money(outstanding, c.currency) })}</p>
      <div className="grid2">
        <Field label={t("ct.total_value")}><input dir="ltr" required value={f.totalValue} onChange={e => setF({ ...f, totalValue: e.target.value })} /></Field>
        <Field label={t("ct.this_year_amount", { year })}><input dir="ltr" required value={f.currentYearAmount} onChange={e => setF({ ...f, currentYearAmount: e.target.value })} /></Field>
        <Field label={t("field.line")}><select required value={f.budgetLineId} onChange={e => setF({ ...f, budgetLineId: e.target.value })}><option value="" />
          {(lines.data ?? []).filter(l => l.year === year && l.spending_unit_id === c.spending_unit_id).map(l => <option key={l.id} value={l.id}>{l.id} · {name(l)} · {money(l.available, l.currency)}</option>)}</select></Field>
        <Field label={t("ct.funded_from")}><select value={f.fundingBasis} onChange={e => setF({ ...f, fundingBasis: e.target.value })}>
          <option value="RELEASED">{t("ct.basis_RELEASED")}</option><option value="ALLOTMENT">{t("ct.basis_ALLOTMENT")}</option></select></Field>
      </div>
      <div className="ctrl"><button className="btn primary">{t("ct.reregister_submit")}</button><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}

function GuaranteeForm({ cur, onSubmit, onCancel }: { cur: string; onSubmit: (b: any) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [g, setG] = useState({ kind: "PERFORMANCE", issuer: "", number: "", amount: "", expiry: plus(365), note: "" });
  return (
    <form className="form stack" data-testid="guarantee-form" onSubmit={e => { e.preventDefault(); onSubmit({ ...g, amount: Number(g.amount) }); }}>
      <div className="grid2">
        <Field label={t("ct.g_kind")}><select value={g.kind} onChange={e => setG({ ...g, kind: e.target.value })}>{["PERFORMANCE", "ADVANCE", "WARRANTY"].map(k => <option key={k} value={k}>{t(`ct.g_${k}`)}</option>)}</select></Field>
        <Field label={t("ct.g_issuer")}><input required value={g.issuer} onChange={e => setG({ ...g, issuer: e.target.value })} /></Field>
        <Field label={t("ct.g_number")}><input required dir="ltr" value={g.number} onChange={e => setG({ ...g, number: e.target.value })} /></Field>
        <Field label={`${t("ct.amount")} (${cur})`}><input required dir="ltr" inputMode="decimal" value={g.amount} onChange={e => setG({ ...g, amount: e.target.value })} /></Field>
        <Field label={t("ct.g_expiry")}><input type="date" required value={g.expiry} onChange={e => setG({ ...g, expiry: e.target.value })} /></Field>
      </div>
      <div className="ctrl"><button className="btn primary">{t("ct.record")}</button><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}

function Variation({ v, cur, milestones, onDecide }: { v: any; cur: string; milestones: any[]; onDecide: (b: any) => void }) {
  const { t, money, day, date } = useI18n();
  const [reason, setReason] = useState("");
  const m = milestones.find(x => x.id === v.milestone_id);
  return (
    <div className="card stack" data-testid={`variation-${v.seq}`}>
      <div className="row-between">
        <div><b>{t("ct.variation_n", { n: v.seq })}</b>{" "}
          {v.amount_change !== 0 && <span className={`chip ${v.amount_change > 0 ? "warn" : "ok"}`}>{v.amount_change > 0 ? "+" : ""}{money(v.amount_change, cur)}</span>}{" "}
          {v.new_end_date && <span className="chip">{t("ct.new_end", { date: day(v.new_end_date) })}</span>}</div>
        <span className={`chip ${tone(v.status)}`}>{t(`ct.v_status_${v.status}`)}</span>
      </div>
      <div className="small">{v.reason}</div>
      <div className="small muted">
        {m ? t("ct.on_milestone", { seq: m.seq }) : v.new_milestone_description ? t("ct.new_milestone", { desc: v.new_milestone_description, date: day(v.new_milestone_due) }) : null}
        {" · "}{t("ct.proposed_by", { who: v.proposed_by, at: date(v.proposed_at) })}
        {v.decided_by && <> · {t("gl.decided_by", { who: v.decided_by, at: date(v.decided_at) })}</>}{v.decision_reason && <> — {v.decision_reason}</>}
        {v.signatureValid !== null && <> {v.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>}</>}
      </div>
      {v.canDecide && <div className="ctrl">
        <Field label={t("ct.decision_reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>
        <button className="btn primary" onClick={() => onDecide({ decision: "approve", reason })}>{t("bp.approve")}</button>
        <button className="btn danger" onClick={() => onDecide({ decision: "reject", reason })}>{t("ct.reject")}</button>
      </div>}
    </div>
  );
}

function VariationForm({ c, onSubmit, onCancel }: { c: any; onSubmit: (b: any) => void; onCancel: () => void }) {
  const { t, money } = useI18n();
  const [v, setV] = useState({ amountChange: "", milestoneId: "", newMilestoneDescription: "", newMilestoneDue: c.end_date, newEndDate: "", reason: "" });
  const change = Number(v.amountChange) || 0;
  const room = Math.max(0, c.original_amount * c.variation_limit_pct / 100 - c.original_amount * c.variation_used_pct / 100);
  return (
    <form className="form stack" data-testid="variation-form" onSubmit={e => { e.preventDefault(); onSubmit({ amountChange: change, milestoneId: v.milestoneId ? Number(v.milestoneId) : undefined,
      newMilestoneDescription: v.newMilestoneDescription || undefined, newMilestoneDue: !v.milestoneId && change > 0 ? v.newMilestoneDue : undefined, newEndDate: v.newEndDate || undefined, reason: v.reason }); }}>
      <div className="grid2">
        <Field label={t("ct.amount_change")} hint={t("ct.room_left", { amount: money(room, c.currency) })}><input dir="ltr" inputMode="decimal" value={v.amountChange} onChange={e => setV({ ...v, amountChange: e.target.value })} /></Field>
        <Field label={t("ct.new_end_date")}><input type="date" value={v.newEndDate} onChange={e => setV({ ...v, newEndDate: e.target.value })} /></Field>
        <Field label={t("ct.applies_to")}><select value={v.milestoneId} onChange={e => setV({ ...v, milestoneId: e.target.value })}>
          <option value="">{t("ct.a_new_milestone")}</option>
          {c.milestones.filter((m: any) => m.status === "PENDING").map((m: any) => <option key={m.id} value={m.id}>{m.seq}. {m.description} · {money(m.amount, c.currency)}</option>)}</select></Field>
        {!v.milestoneId && change > 0 && <>
          <Field label={t("ct.new_milestone_desc")}><input value={v.newMilestoneDescription} onChange={e => setV({ ...v, newMilestoneDescription: e.target.value })} /></Field>
          <Field label={t("ct.m_due")}><input type="date" value={v.newMilestoneDue} onChange={e => setV({ ...v, newMilestoneDue: e.target.value })} /></Field></>}
      </div>
      <Field label={t("ct.variation_reason")}><input required value={v.reason} onChange={e => setV({ ...v, reason: e.target.value })} /></Field>
      <div className="ctrl"><button className="btn primary">{t("ct.submit_variation")}</button><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}

function CloseForm({ onSubmit, onCancel }: { onSubmit: (b: any) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [r, setR] = useState({ quality: "", time: "", compliance: "", note: "" });
  const stars = (k: "quality" | "time" | "compliance") => (
    <Field label={t(`ct.r_${k}`)}><select required value={r[k]} onChange={e => setR({ ...r, [k]: e.target.value })}><option value="" />{[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{t(`ct.r_${n}`)}</option>)}</select></Field>);
  return (
    <form className="panel form stack" data-testid="close-form" onSubmit={e => { e.preventDefault(); onSubmit({ quality: Number(r.quality), time: Number(r.time), compliance: Number(r.compliance), note: r.note }); }}>
      <div className="eyebrow">{t("ct.close_title")}</div>
      <p className="small muted">{t("ct.close_help")}</p>
      <div className="grid2">{stars("quality")}{stars("time")}{stars("compliance")}</div>
      <Field label={t("ct.rating_note")}><input value={r.note} onChange={e => setR({ ...r, note: e.target.value })} /></Field>
      <div className="ctrl"><button className="btn primary">{t("ct.close_submit")}</button><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}

function TerminateForm({ hasPerformance, onSubmit, onCancel }: { hasPerformance: boolean; onSubmit: (b: any) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [call, setCall] = useState(false);
  return (
    <form className="panel form stack" data-testid="terminate-form" onSubmit={e => { e.preventDefault(); onSubmit({ reason, callPerformance: call }); }}>
      <div className="eyebrow">{t("ct.terminate")}</div>
      <p className="small muted">{t("ct.terminate_help")}</p>
      <Field label={t("ct.termination_reason")}><input required value={reason} onChange={e => setReason(e.target.value)} /></Field>
      {hasPerformance && <label className="check"><input type="checkbox" checked={call} onChange={e => setCall(e.target.checked)} /> {t("ct.call_performance")}</label>}
      <div className="ctrl"><button className="btn danger">{t("ct.terminate_submit")}</button><button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}
