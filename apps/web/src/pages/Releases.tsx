/*
 * FMIS 2 – Allotment release (warrants) and cash plan.
 *  - Budget Directorate: prepare a warrant per ministry and quarter.
 *  - Treasury HQ: approve or reject warrants against the cash position.
 *  - Ministries: see what is released to them; enter the monthly cash plan.
 */
import React, { useState } from "react";
import { PrintButton } from "../components/PrintButton";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";

const TABS = ["warrants", "position", "cash"] as const;

export function ReleasesPage({ role }: { role: string }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<typeof TABS[number]>(role === "MINISTRY_APPROVER" ? "position" : "warrants");
  return (
    <section className="view">
      <h1>{t("wr.title")}</h1>
      <p className="muted">{t("wr.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`wr.tab_${k}`)}</button>)}
      </div>
      {tab === "warrants" && <Warrants role={role} />}
      {tab === "position" && <Position role={role} />}
      {tab === "cash" && <CashPlan role={role} />}
    </section>
  );
}

function Warrants({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/warrants"), []);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const decide = async (id: number, decision: string, ref: string) => {
    setError(null); setMsg(null);
    try { await post(`/api/warrants/${id}/decision`, { decision, reason: reasons[id] }); setMsg(t(decision === "approve" ? "wr.approved_msg" : "wr.rejected_msg", { ref })); list.reload(); } catch (e) { setError(e); }
  };
  return (
    <div className="stack">
      {role === "BUDGET_DIRECTOR" && <NewWarrant onDone={r => { setMsg(t("wr.submitted", { ref: r.ref })); list.reload(); }} />}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : list.data.map(w => (
        <article key={w.id} className="panel stack" data-testid={`wr-${w.ref}`}>
          <div className="row-between">
            <div><b className="mono">{w.ref}</b> · {name(w)} · {t("wr.quarter_n", { q: String(w.quarter) })} · <b>{w.kind === "WITHDRAWAL" ? "−" : ""}{money(w.total)}</b>{w.kind === "WITHDRAWAL" && <> <span className="chip warn">{t("wr.kind_WITHDRAWAL")}</span></>}</div>
            <div className="ctrl">
              <span className={`chip ${w.status === "APPROVED" ? "ok" : w.status === "REJECTED" ? "bad" : "warn"}`}>{t(`wr.status_${w.status}`)}</span>
              {w.signed && (w.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>)}
              <PrintButton form="warrant" id={w.id} compact />
            </div>
          </div>
          {w.note && <div className="small">{w.note}</div>}
          <div className="tbl"><table><tbody>{w.lines.map((l: any) => <tr key={l.line}><td><span className="mono">{l.line}</span> · {name(l)}</td><td className="n">{money(l.amount)}</td></tr>)}</tbody></table></div>
          <div className="small muted">{t("gl.prepared_by", { who: w.created_by_name, at: date(w.created_at) })}{w.decided_by_name && ` · ${t("gl.decided_by", { who: w.decided_by_name, at: date(w.decided_at) })}`}{w.decision_reason && ` · ${w.decision_reason}`}</div>
          {w.actions.length > 0 && <div className="row-end ctrl">
            <Field label={t("gl.reason")}><input value={reasons[w.id] ?? ""} onChange={e => setReasons({ ...reasons, [w.id]: e.target.value })} /></Field>
            <button className="btn primary" onClick={() => decide(w.id, "approve", w.ref)}>✒ {t("wr.approve")}</button>
            <button className="btn danger" onClick={() => decide(w.id, "reject", w.ref)}>{t("gl.reject")}</button>
          </div>}
        </article>
      ))}
    </div>
  );
}

function NewWarrant({ onDone }: { onDone: (r: any) => void }) {
  const { t, money, name } = useI18n();
  const mins = useAsync(() => get<any[]>("/api/budget-calls/ministries"), []);
  const [ministry, setMinistry] = useState("");
  const [quarter, setQuarter] = useState(String(Math.floor(new Date().getMonth() / 3) + 1));
  const [note, setNote] = useState("");
  const [kind, setKind] = useState("ISSUE");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const pos = useAsync(() => ministry ? get<any[]>(`/api/releases/position?ministry=${ministry}`) : Promise.resolve([]), [ministry]);
  const [error, setError] = useState<any>(null);
  const controlled = (pos.data ?? []).filter(l => l.controlled);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const r = await post("/api/warrants", { ministryId: ministry, quarter: Number(quarter), note, kind, lines: Object.entries(amounts).filter(([, v]) => v.trim()).map(([lineId, v]) => ({ lineId, amount: Number(v) })) });
      setAmounts({}); setNote(""); onDone(r); pos.reload();
    } catch (err) { setError(err); }
  };
  const rowErr: Record<string, string> = {};
  for (const e of (error?.details?.errors ?? [])) {
    const id = Object.entries(amounts).filter(([, v]) => v.trim())[e.row - 1]?.[0];
    if (id) rowErr[id] = t(`error.${e.code}`, { open: money(e.open ?? 0) });
  }
  return (
    <form className="panel form" onSubmit={submit} data-testid="new-warrant">
      <div className="eyebrow">{t("wr.new")}</div>
      <div className="grid2">
        <Field label={t("bp.ministry")}><select required value={ministry} onChange={e => { setMinistry(e.target.value); setAmounts({}); }}><option value="" />{(mins.data ?? []).map(m => <option key={m.id} value={m.id}>{name(m)}</option>)}</select></Field>
        <Field label={t("wr.quarter")}><select value={quarter} onChange={e => setQuarter(e.target.value)}>{[1, 2, 3, 4].map(q => <option key={q} value={q}>{t("wr.quarter_n", { q: String(q) })}</option>)}</select></Field>
      </div>
      <Field label={t("wr.kind")} hint={kind === "WITHDRAWAL" ? t("wr.withdrawal_hint") : undefined}><select value={kind} onChange={e => setKind(e.target.value)} data-testid="warrant-kind">
        <option value="ISSUE">{t("wr.kind_ISSUE")}</option><option value="WITHDRAWAL">{t("wr.kind_WITHDRAWAL")}</option></select></Field>
      <Field label={t("wr.note")}><input value={note} onChange={e => setNote(e.target.value)} /></Field>
      {ministry && (!controlled.length ? <p className="muted small">{t("wr.no_controlled")}</p> :
        <div className="tbl"><table>
          <thead><tr><th>{t("bp.line_name")}</th><th className="n">{t("wr.allotment")}</th><th className="n">{t("wr.released")}</th><th className="n">{t("wr.releasable")}</th><th>{t("wr.release_now")}</th></tr></thead>
          <tbody>{controlled.map(l => (
            <tr key={l.id}><td><span className="mono">{l.id}</span> · {name(l)}{rowErr[l.id] && <div className="neg small">{rowErr[l.id]}</div>}</td>
              <td className="n">{money(l.allotment)}</td><td className="n">{money(l.released)}</td><td className="n">{money(l.releasable)}</td>
              <td><input aria-label={`${t("wr.release_now")} ${l.id}`} className="n" dir="ltr" inputMode="decimal" value={amounts[l.id] ?? ""} onChange={e => setAmounts({ ...amounts, [l.id]: e.target.value })} /></td></tr>
          ))}</tbody>
        </table></div>)}
      <ErrorNote error={error?.code === "release.invalid_lines" ? null : error} />
      <div className="ctrl"><button className="btn primary" disabled={!ministry}>{t("wr.submit")}</button></div>
    </form>
  );
}

function Position({ role }: { role: string }) {
  const { t, money, name, pct } = useI18n();
  // a ministry sees its own lines; national roles pick a ministry (tens of thousands of lines in all)
  const national = role !== "MINISTRY_APPROVER";
  const mins = useAsync(() => national ? get<any[]>("/api/releases/ministries") : Promise.resolve([]), []);
  const [ministry, setMinistry] = useState("");
  const chosen = ministry || mins.data?.[0]?.id || "";
  const pos = useAsync(() => !national ? get<any[]>("/api/releases/position") : chosen ? get<any[]>(`/api/releases/position?ministry=${encodeURIComponent(chosen)}`) : Promise.resolve(null), [chosen]);
  if (!pos.data) return pos.error || mins.error ? <ErrorNote error={pos.error || mins.error} /> : <Loading />;
  return (
    <div className="stack">
    {national && <div className="ctrl"><Field label={t("field.ministry")}><select value={chosen} onChange={e => setMinistry(e.target.value)} data-testid="position-ministry">
      {(mins.data ?? []).map(m => <option key={m.id} value={m.id}>{name(m)}</option>)}</select></Field></div>}
    <div className="tbl"><table data-testid="position">
      <thead><tr><th>{t("bp.line_name")}</th><th className="n">{t("wr.allotment")}</th><th className="n">{t("wr.released")}</th><th>{t("wr.share")}</th><th className="n">{t("wr.reserved")}</th><th className="n">{t("wr.available")}</th></tr></thead>
      <tbody>{pos.data.map(l => {
        const share = l.controlled ? l.released / l.allotment : 1;
        return (
          <tr key={l.id}>
            <td><span className="mono">{l.id}</span> · {name(l)}</td>
            <td className="n">{money(l.allotment, l.currency)}</td>
            <td className="n">{l.controlled ? money(l.released, l.currency) : <span className="muted small">{t("wr.not_controlled")}</span>}</td>
            <td><div className="meter" title={pct(share)}><i style={{ inlineSize: `${Math.min(100, share * 100)}%` }} /></div><span className="small muted">{pct(share)}</span></td>
            <td className="n">{money(l.reserved, l.currency)}</td>
            <td className="n"><b>{money(l.available, l.currency)}</b></td>
          </tr>
        );
      })}</tbody>
    </table></div>
    </div>
  );
}

function CashPlan({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const rep = useAsync(() => get<any>("/api/cash-plan"), []);
  const [edit, setEdit] = useState<string[] | null>(null);
  const [error, setError] = useState<any>(null);
  const months = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat(document.documentElement.lang || "en", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, i, 1))));
  const save = async () => { setError(null); try { await post("/api/cash-plan", { months: edit!.map(v => Number(v) || 0) }); setEdit(null); rep.reload(); } catch (e) { setError(e); } };
  if (!rep.data) return rep.error ? <ErrorNote error={rep.error} /> : <Loading />;
  return (
    <div className="stack">
      <ErrorNote error={error} />
      {rep.data.ministries.map((m: any) => {
        const max = Math.max(1, ...m.months.flatMap((x: any) => [x.planned, x.released, x.paid]));
        return (
          <article key={m.id} className="panel stack" data-testid={`cash-${m.id}`}>
            <div className="row-between"><b>{name(m)} · {rep.data.year}</b>
              {role === "MINISTRY_APPROVER" && !edit && <button className="btn" onClick={() => setEdit(m.months.map((x: any) => String(x.planned || "")))}>{t("wr.edit_plan")}</button>}
            </div>
            {edit && role === "MINISTRY_APPROVER" ? <>
              <div className="grid4">{months.map((mn, i) => <Field key={i} label={mn}><input dir="ltr" inputMode="decimal" value={edit[i]} onChange={e => setEdit(edit.map((v, j) => j === i ? e.target.value : v))} /></Field>)}</div>
              <div className="ctrl"><button className="btn primary" onClick={save}>{t("common.save")}</button><button className="btn" onClick={() => setEdit(null)}>{t("common.cancel")}</button></div>
            </> : !m.hasPlan ? <p className="muted small">{t("wr.no_plan")}</p> : <>
              <div className="legend small"><span className="k plan" />{t("wr.planned")}<span className="k rel" />{t("wr.released")}<span className="k paid" />{t("wr.paid")}</div>
              <div className="cashbars">{m.months.map((x: any, i: number) => (
                <div key={i} className="mo" title={`${months[i]} · ${t("wr.planned")} ${money(x.planned)} · ${t("wr.released")} ${money(x.released)} · ${t("wr.paid")} ${money(x.paid)}`}>
                  <div className="bars"><i className="plan" style={{ blockSize: `${x.planned / max * 100}%` }} /><i className="rel" style={{ blockSize: `${x.released / max * 100}%` }} /><i className="paid" style={{ blockSize: `${x.paid / max * 100}%` }} /></div>
                  <span>{months[i]}</span>
                </div>
              ))}</div>
              <div className="small">{t("wr.totals", { planned: money(m.totals.planned), released: money(m.totals.released), paid: money(m.totals.paid) })}</div>
            </>}
          </article>
        );
      })}
    </div>
  );
}
