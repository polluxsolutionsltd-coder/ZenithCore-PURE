/*
 * Budget management (FP 1, stage 3): classification register, planning dimensions and KPIs,
 * budget versions, monthly apportionment and forecasts, revisions, sub-warrants and their
 * preparation, the funds control register and the Budget Book.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";
import { ExportMenu } from "./Governance";

const TABS: [string, string[]][] = [
  ["codes", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"]],
  ["plan", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"]],
  ["versions", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"]],
  ["apportion", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER", "SPENDING_UNIT"]],
  ["revisions", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"]],
  ["subwarrants", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER", "SPENDING_UNIT"]],
  ["prepare", ["MINISTRY_APPROVER"]],
  ["register", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER", "SPENDING_UNIT"]],
  ["book", ["BUDGET_DIRECTOR", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"]],
];

function useAct(reload: () => void) {
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok: string) => {
    setError(null); setMsg(null);
    try { await fn(); setMsg(ok); reload(); } catch (e) { setError(e); }
  };
  return { act, error, setError, notes: <>{msg && <div className="note ok" role="status">{msg}</div>}<ErrorNote error={error} /></> };
}
const rowErrors = (t: any, money: any, error: any) => (error?.details?.errors ?? []).map((e: any, i: number) =>
  <div key={i} className="small neg">{e.row ? `${t("bm.row")} ${e.row}: ` : ""}{t(`error.${e.code}`, { open: money(e.open ?? 0) })}</div>);

export function BudgetMorePage({ role }: { role: string }) {
  const { t } = useI18n();
  const tabs = TABS.filter(([, roles]) => roles.includes(role)).map(([k]) => k);
  const [tab, setTab] = useState(tabs[0] ?? "register");
  return (
    <section className="view">
      <h1>{t("bm.title")}</h1>
      <p className="muted">{t("bm.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`bm.tab_${k}`)}</button>)}
      </div>
      {tab === "codes" && <Codes role={role} />}
      {tab === "plan" && <Plan role={role} />}
      {tab === "versions" && <Versions role={role} />}
      {tab === "apportion" && <Apportion role={role} />}
      {tab === "revisions" && <Revisions role={role} />}
      {tab === "subwarrants" && <SubWarrants role={role} />}
      {tab === "prepare" && <Prepare />}
      {tab === "register" && <Register />}
      {tab === "book" && <Book />}
    </section>
  );
}

/* ---------------- FP 1.1.5: classification register ---------------- */
function Codes({ role }: { role: string }) {
  const { t, name } = useI18n();
  const [segment, setSegment] = useState("ECONOMIC");
  const list = useAsync(() => get<any[]>(`/api/bc-codes?segment=${segment}`), [segment]);
  const { act, notes } = useAct(list.reload);
  const [edit, setEdit] = useState<Record<string, any>>({});
  const [nw, setNw] = useState({ code: "", nameEn: "", nameAr: "", nameFr: "" });
  const can = ["BUDGET_DIRECTOR", "ADMIN"].includes(role);
  return (
    <div className="stack">
      <div className="ctrl"><Field label={t("bm.segment")}><select value={segment} onChange={e => setSegment(e.target.value)} data-testid="bc-segment">
        {["FUND", "ECONOMIC", "FUNCTIONAL", "PROGRAMME"].map(s => <option key={s} value={s}>{t(`bm.seg_${s}`)}</option>)}</select></Field></div>
      {notes}
      {!list.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("bm.tab_codes")}><table data-testid="bc-codes">
        <thead><tr><th>{t("bm.code")}</th><th>{t("bm.desc")}</th><th className="n">{t("bm.lines")}</th><th>{t("pay.status")}</th>{can && <th></th>}</tr></thead>
        <tbody>{list.data.map(c => { const k = c.code, e = edit[k]; return (
          <tr key={k}><td className="mono">{k}</td>
            <td>{e ? <div className="grid3">{(["nameEn", "nameAr", "nameFr"] as const).map(f => <input key={f} aria-label={t(`bm.${f}`)} dir={f === "nameAr" ? "rtl" : "ltr"} value={e[f]} onChange={ev => setEdit({ ...edit, [k]: { ...e, [f]: ev.target.value } })} />)}</div> : name(c)}</td>
            <td className="n">{c.lines}</td><td>{c.active ? <span className="chip ok">{t("bm.active")}</span> : <span className="chip">{t("bm.inactive")}</span>}</td>
            {can && <td className="ctrl">
              {e ? <button className="btn primary" onClick={() => act(() => post(`/api/bc-codes/${segment}/${k}`, e).then(() => setEdit({ ...edit, [k]: undefined })), t("bm.saved"))}>{t("common.save")}</button>
                : <button className="btn" onClick={() => setEdit({ ...edit, [k]: { nameEn: c.name_en, nameAr: c.name_ar, nameFr: c.name_fr } })}>{t("bm.edit")}</button>}
              <button className="btn" onClick={() => act(() => post(`/api/bc-codes/${segment}/${k}`, { active: !c.active }), t("bm.saved"))}>{c.active ? t("bm.deactivate") : t("bm.reactivate")}</button>
              <button className="btn" onClick={() => act(() => post(`/api/bc-codes/${segment}/${k}/delete`, {}), t("bm.deleted"))}>{t("bm.delete")}</button>
            </td>}</tr>); })}</tbody></table></div>}
      {can && <form className="panel form" onSubmit={e => { e.preventDefault(); act(() => post("/api/bc-codes", { segment, ...nw }).then(() => setNw({ code: "", nameEn: "", nameAr: "", nameFr: "" })), t("bm.saved")); }}>
        <div className="eyebrow">{t("bm.new_code")}</div>
        <div className="grid4">
          <Field label={t("bm.code")}><input dir="ltr" required value={nw.code} onChange={e => setNw({ ...nw, code: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("bm.nameEn")}><input dir="ltr" required value={nw.nameEn} onChange={e => setNw({ ...nw, nameEn: e.target.value })} /></Field>
          <Field label={t("bm.nameAr")}><input dir="rtl" required value={nw.nameAr} onChange={e => setNw({ ...nw, nameAr: e.target.value })} /></Field>
          <Field label={t("bm.nameFr")}><input required value={nw.nameFr} onChange={e => setNw({ ...nw, nameFr: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn primary">{t("bm.add")}</button></div>
      </form>}
    </div>
  );
}

/* ---------------- FP 1.2.1: planning dimensions ---------------- */
const KINDS = ["PILLAR", "THEME", "PROGRAMME", "PROJECT", "COMPONENT", "ACTIVITY"];
const PARENT: Record<string, string | null> = { PILLAR: null, THEME: "PILLAR", PROGRAMME: "THEME", PROJECT: "PROGRAMME", COMPONENT: "PROJECT", ACTIVITY: "COMPONENT" };
function Plan({ role }: { role: string }) {
  const { t, name } = useI18n();
  const year = new Date().getFullYear();
  const els = useAsync(() => get<any[]>(`/api/plan/elements?year=${year}`), []);
  const { act, notes } = useAct(els.reload);
  const [f, setF] = useState<any>({ kind: role === "MINISTRY_APPROVER" ? "ACTIVITY" : "PILLAR", code: "", parentId: "", nameEn: "", nameAr: "", nameFr: "", startYear: year, endYear: year + 2 });
  const [vals, setVals] = useState<Record<number, string>>({});
  if (!els.data) return <><ErrorNote error={els.error} /><Loading /></>;
  const children = (id: number | null) => els.data!.filter(e => (e.parent_id ?? null) === id);
  const Node = ({ e, depth }: { e: any; depth: number }): React.ReactElement => (
    <li data-testid={`plan-${e.code}`}>
      <div><span className="chip quiet">{t(`bm.k_${e.kind}`)}</span> <b className="mono">{e.code}</b> {name(e)}{e.ministry_id && <span className="small muted"> · {name(e, "ministry_")}</span>}</div>
      {e.objective_en && <div className="small muted">{t("bm.objective")}: {name(e, "objective_")}</div>}
      {e.kpis.length > 0 && <div className="tbl"><table><thead><tr><th>{t("bm.kpi")}</th><th>{t("bm.unit")}</th><th className="n">{t("bm.baseline")}</th><th className="n">{t("bm.target", { y: String(year) })}</th><th></th></tr></thead>
        <tbody>{e.kpis.map((k: any) => <tr key={k.id}><td>{name(k)}</td><td>{k.unit}</td><td className="n">{k.baseline ?? "—"}</td><td className="n">{k.target ?? "—"}</td>
          <td>{e.editable || (role === "MINISTRY_APPROVER" && e.ministry_id) ? <span className="ctrl"><input aria-label={t("bm.target", { y: String(year) })} className="n" size={6} value={vals[k.id] ?? ""} onChange={ev => setVals({ ...vals, [k.id]: ev.target.value })} />
            <button className="btn" onClick={() => act(() => post(`/api/plan/kpis/${k.id}/values`, { year, target: Number(vals[k.id]) }), t("bm.saved"))}>{t("common.save")}</button></span> : null}</td></tr>)}</tbody></table></div>}
      {children(e.id).length > 0 && <ul className="tree">{children(e.id).map(c => <Node key={c.id} e={c} depth={depth + 1} />)}</ul>}
    </li>
  );
  const parentKind = PARENT[f.kind];
  return (
    <div className="stack">
      {notes}
      <div className="panel"><ul className="tree" data-testid="plan-tree">{children(null).map(e => <Node key={e.id} e={e} depth={0} />)}</ul></div>
      <form className="panel form" onSubmit={e => { e.preventDefault(); act(() => post("/api/plan/elements", { ...f, parentId: f.parentId ? Number(f.parentId) : null }), t("bm.saved")); }}>
        <div className="eyebrow">{t("bm.new_element")}</div>
        <div className="grid4">
          <Field label={t("bm.kind")}><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value, parentId: "" })}>{KINDS.map(k => <option key={k} value={k}>{t(`bm.k_${k}`)}</option>)}</select></Field>
          <Field label={t("bm.code")}><input dir="ltr" required value={f.code} onChange={e => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>
          {parentKind && <Field label={t("bm.parent")}><select required value={f.parentId} onChange={e => setF({ ...f, parentId: e.target.value })}><option value="" />
            {els.data.filter(e => e.kind === parentKind).map(e => <option key={e.id} value={e.id}>{e.code} – {name(e)}</option>)}</select></Field>}
          <Field label={t("bm.years")}><span className="ctrl"><input type="number" aria-label={t("bm.from")} value={f.startYear} onChange={e => setF({ ...f, startYear: Number(e.target.value) })} /><input type="number" aria-label={t("bm.to")} value={f.endYear} onChange={e => setF({ ...f, endYear: Number(e.target.value) })} /></span></Field>
          <Field label={t("bm.nameEn")}><input dir="ltr" required value={f.nameEn} onChange={e => setF({ ...f, nameEn: e.target.value })} /></Field>
          <Field label={t("bm.nameAr")}><input dir="rtl" required value={f.nameAr} onChange={e => setF({ ...f, nameAr: e.target.value })} /></Field>
          <Field label={t("bm.nameFr")}><input required value={f.nameFr} onChange={e => setF({ ...f, nameFr: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn primary">{t("bm.add")}</button></div>
      </form>
    </div>
  );
}

/* ---------------- FP 1.4.1 / 1.4.3: budget versions ---------------- */
function Versions({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const calls = useAsync(() => get<any[]>("/api/budget-calls"), []);
  const [callId, setCallId] = useState<string>("");
  const cid = callId || String(calls.data?.[0]?.id ?? "");
  const list = useAsync(() => cid ? get<any[]>(`/api/budget-calls/${cid}/versions`) : Promise.resolve([]), [cid]);
  const [open, setOpen] = useState<number | null>(null);
  const v = useAsync(() => open ? get<any>(`/api/budget-versions/${open}`) : Promise.resolve(null), [open]);
  const { act, notes } = useAct(() => { list.reload(); v.reload(); });
  const [nv, setNv] = useState({ kind: "EXECUTIVE", label: "", fromVersionId: "" });
  const [ch, setCh] = useState<Record<number, { value: string; reason: string }>>({});
  const [legal, setLegal] = useState("");
  const [cmp, setCmp] = useState<{ a: string; b: string }>({ a: "", b: "" });
  const diff = useAsync(() => cmp.a && cmp.b ? get<any>(`/api/budget-versions/compare?a=${cmp.a}&b=${cmp.b}`) : Promise.resolve(null), [cmp.a, cmp.b]);
  const isMof = role === "BUDGET_DIRECTOR";
  return (
    <div className="stack">
      <Field label={t("bm.call")}><select value={cid} onChange={e => { setCallId(e.target.value); setOpen(null); }}>{(calls.data ?? []).map(c => <option key={c.id} value={c.id}>{c.title} ({c.year})</option>)}</select></Field>
      {notes}
      {!list.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("bm.tab_versions")}><table data-testid="versions">
        <thead><tr><th>#</th><th>{t("bm.kind")}</th><th>{t("bm.label")}</th><th>{t("bm.from_version")}</th><th className="n">{t("bm.total")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{list.data.map(x => <tr key={x.id}><td>{x.number}</td><td>{t(`bm.v_${x.kind}`)}</td><td>{x.label}</td><td>{x.parent_number ? `#${x.parent_number}` : t("bm.from_requests")}</td>
          <td className="n">{money(x.total)}</td><td>{x.status === "FROZEN" ? <span className="chip ok">{t("bm.frozen")}{x.legal_ref ? ` · ${x.legal_ref}` : ""}</span> : <span className="chip warn">{t("bm.open")}</span>}{x.enacted && <> <span className="chip">{t("bm.enacted")}</span></>}</td>
          <td><button className="btn" onClick={() => setOpen(x.id)}>{t("bm.view")}</button></td></tr>)}</tbody></table></div>}
      {isMof && cid && <form className="panel form" onSubmit={e => { e.preventDefault(); act(() => post(`/api/budget-calls/${cid}/versions`, { ...nv, fromVersionId: nv.fromVersionId ? Number(nv.fromVersionId) : null }), t("bm.saved")); }}>
        <div className="eyebrow">{t("bm.new_version")}</div>
        <div className="grid3">
          <Field label={t("bm.kind")}><select value={nv.kind} onChange={e => setNv({ ...nv, kind: e.target.value })}>{["DRAFT", "EXECUTIVE", "NEGOTIATED", "PARLIAMENTARY", "FINAL", "OTHER"].map(k => <option key={k} value={k}>{t(`bm.v_${k}`)}</option>)}</select></Field>
          <Field label={t("bm.label")}><input required value={nv.label} onChange={e => setNv({ ...nv, label: e.target.value })} /></Field>
          <Field label={t("bm.from_version")}><select value={nv.fromVersionId} onChange={e => setNv({ ...nv, fromVersionId: e.target.value })}><option value="">{t("bm.from_requests")}</option>
            {(list.data ?? []).map(x => <option key={x.id} value={x.id}>#{x.number} {x.label}</option>)}</select></Field>
        </div>
        <div className="ctrl"><button className="btn primary">{t("bm.create")}</button></div>
      </form>}
      {v.data && <div className="panel stack" data-testid="version-detail">
        <div className="eyebrow">#{v.data.number} {v.data.label} · {money(v.data.total)}</div>
        <div className="tbl" tabIndex={0} role="region" aria-label={v.data.label}><table>
          <thead><tr><th>{t("bm.unit_col")}</th><th>{t("bm.prog")}</th><th>{t("bm.eco")}</th><th>{t("bm.desc")}</th><th className="n">{t("bm.amount")}</th>{v.data.editable && <><th>{t("bm.new_amount")}</th><th>{t("bm.reason")}</th></>}</tr></thead>
          <tbody>{v.data.lines.map((l: any) => <tr key={l.id}><td className="mono small">{l.spending_unit_id}</td><td>{l.programme}</td><td>{l.economic}</td><td>{name(l)}</td><td className="n">{money(l.amount)}</td>
            {v.data.editable && <><td><input className="n" size={10} aria-label={t("bm.new_amount")} value={ch[l.id]?.value ?? ""} onChange={e => setCh({ ...ch, [l.id]: { ...(ch[l.id] ?? { reason: "" }), value: e.target.value } })} /></td>
              <td><input aria-label={t("bm.reason")} value={ch[l.id]?.reason ?? ""} onChange={e => setCh({ ...ch, [l.id]: { ...(ch[l.id] ?? { value: "" }), reason: e.target.value } })} /></td></>}</tr>)}</tbody></table></div>
        {v.data.editable && <div className="ctrl">
          <button className="btn primary" onClick={() => act(() => post(`/api/budget-versions/${v.data.id}/lines`, { changes: Object.entries(ch).filter(([, c]) => c.value).map(([id, c]) => ({ lineId: Number(id), value: Number(c.value), reason: c.reason })) }).then(() => setCh({})), t("bm.saved"))}>{t("bm.save_changes")}</button>
          <input aria-label={t("bm.legal_ref")} placeholder={t("bm.legal_ref")} value={legal} onChange={e => setLegal(e.target.value)} />
          <button className="btn" onClick={() => act(() => post(`/api/budget-versions/${v.data.id}/freeze`, { legalRef: legal }), t("bm.saved"))}>{t("bm.freeze")}</button>
        </div>}
        {v.data.history.length > 0 && <><div className="eyebrow">{t("bm.history")}</div><ul className="small">{v.data.history.map((h: any) => <li key={h.id}>{h.spending_unit_id} {h.economic}: {money(h.old_value)} → {money(h.new_value)} · {h.reason} · {h.changed_by}</li>)}</ul></>}
      </div>}
      {(list.data ?? []).length > 1 && <div className="panel stack">
        <div className="eyebrow">{t("bm.compare")}</div>
        <div className="ctrl">{(["a", "b"] as const).map(k => <select key={k} aria-label={t("bm.compare")} value={cmp[k]} onChange={e => setCmp({ ...cmp, [k]: e.target.value })}><option value="" />{list.data!.map(x => <option key={x.id} value={x.id}>#{x.number} {x.label}</option>)}</select>)}</div>
        {diff.data && <><p>{t("bm.difference")}: <b>{money(diff.data.difference)}</b></p>
          <div className="tbl"><table data-testid="version-compare"><tbody>{diff.data.rows.map((r: any, i: number) => <tr key={i}><td className="mono small">{r.spending_unit_id}</td><td>{r.economic}</td><td>{name(r)}</td><td className="n">{money(r.from)}</td><td className="n">{money(r.to)}</td><td className="n">{money(r.difference)}</td><td>{t(`bm.d_${r.status}`)}</td></tr>)}</tbody></table></div></>}
      </div>}
    </div>
  );
}

/* ---------------- FP 1.4.1: monthly apportionment; FP 1.5.5: forecasts ---------------- */
function Apportion({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const list = useAsync(() => get<any[]>("/api/apportionment"), []);
  const { act, notes } = useAct(list.reload);
  const [edit, setEdit] = useState<{ id: string; months: string[]; forecast: boolean } | null>(null);
  const unit = role === "SPENDING_UNIT";
  if (!list.data) return <><ErrorNote error={list.error} /><Loading /></>;
  return (
    <div className="stack">
      <p className="small muted">{unit ? t("bm.forecast_help") : t("bm.apportion_help")}</p>
      {notes}
      <div className="tbl" tabIndex={0} role="region" aria-label={t("bm.tab_apportion")}><table data-testid="apportionment">
        <thead><tr><th>{t("bm.line")}</th><th className="n">{t("bm.allotment")}</th>{Array.from({ length: 12 }, (_, i) => <th key={i} className="n">{i + 1}</th>)}<th></th></tr></thead>
        <tbody>{list.data.map(l => <tr key={l.id}><td><span className="mono small">{l.id}</span> {name(l)}{!l.custom && <> <span className="chip quiet">{t("bm.twelfths")}</span></>}</td><td className="n">{money(l.allotment)}</td>
          {(edit && edit.id === l.id ? edit.months : l.months).map((m: any, i: number) => <td key={i} className="n">{edit?.id === l.id ? <input className="n" size={8} aria-label={`${t("bm.month")} ${i + 1}`} value={m} onChange={e => { const ms = [...edit!.months]; ms[i] = e.target.value; setEdit({ ...edit!, months: ms }); }} /> : money(m)}</td>)}
          <td className="ctrl">{edit && edit.id === l.id
            ? <button className="btn primary" onClick={() => act(() => post(edit.forecast ? `/api/forecasts/${l.id}` : `/api/apportionment/${l.id}`, { months: edit.months.map(Number) }).then(() => setEdit(null)), t("bm.saved"))}>{t("common.save")}</button>
            : <>{l.editable && <button className="btn" onClick={() => setEdit({ id: l.id, months: l.months.map(String), forecast: false })}>{t("bm.edit")}</button>}
                {unit && <button className="btn" onClick={() => setEdit({ id: l.id, months: l.months.map(String), forecast: true })}>{t("bm.forecast")}</button>}</>}</td></tr>)}</tbody></table></div>
    </div>
  );
}

/* ---------------- FP 1.4.2: revisions ---------------- */
function Revisions({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/budget-revisions"), []);
  const lines = useAsync(() => get<any[]>("/api/apportionment"), []);
  const { act, notes, error } = useAct(list.reload);
  const kind = role === "MINISTRY_APPROVER" ? "REDISTRIBUTION" : "SUPPLEMENTARY";
  const [deltas, setDeltas] = useState<Record<string, string>>({});
  const [reason, setReason] = useState(""), [legal, setLegal] = useState("");
  const [note, setNote] = useState<Record<number, string>>({});
  const canPrepare = ["MINISTRY_APPROVER", "BUDGET_DIRECTOR"].includes(role);
  return (
    <div className="stack">
      {notes}{rowErrors(t, money, error)}
      {canPrepare && <form className="panel form" onSubmit={e => { e.preventDefault(); act(() => post("/api/budget-revisions", { kind, reason, legalRef: legal, lines: Object.entries(deltas).filter(([, v]) => v.trim()).map(([lineId, v]) => ({ lineId, delta: Number(v) })) }).then(() => setDeltas({})), t("bm.submitted")); }}>
        <div className="eyebrow">{t(`bm.r_${kind}`)}</div>
        <p className="small muted">{t(`bm.r_${kind}_help`)}</p>
        <div className="tbl"><table><tbody>{(lines.data ?? []).map(l => <tr key={l.id}><td className="mono small">{l.id}</td><td>{name(l)}</td><td className="n">{money(l.allotment)}</td>
          <td><input className="n" size={10} aria-label={`${t("bm.delta")} ${l.id}`} placeholder="±" value={deltas[l.id] ?? ""} onChange={e => setDeltas({ ...deltas, [l.id]: e.target.value })} /></td></tr>)}</tbody></table></div>
        <div className="grid2">
          <Field label={t("bm.reason")}><input required value={reason} onChange={e => setReason(e.target.value)} /></Field>
          {kind === "SUPPLEMENTARY" && <Field label={t("bm.legal_ref")}><input required value={legal} onChange={e => setLegal(e.target.value)} /></Field>}
        </div>
        <div className="ctrl"><button className="btn primary">{t("bm.submit")}</button></div>
      </form>}
      {!list.data ? <Loading /> : list.data.map(r => <article key={r.id} className="panel stack" data-testid={`rev-${r.ref}`}>
        <div className="row-between"><div><b className="mono">{r.ref}</b> · {t(`bm.r_${r.kind}`)}{r.legal_ref && ` · ${r.legal_ref}`} · {r.reason}</div><span className={`chip ${r.status === "APPROVED" ? "ok" : r.status === "REJECTED" ? "bad" : "warn"}`}>{t(`wr.status_${r.status}`)}</span></div>
        <div className="tbl"><table><tbody>{r.lines.map((l: any) => <tr key={l.line}><td className="mono small">{l.line}</td><td>{name(l)}</td><td className={`n ${l.delta < 0 ? "neg" : ""}`}>{money(l.delta)}</td></tr>)}</tbody></table></div>
        <div className="small muted">{t("gl.prepared_by", { who: r.prepared_by_name, at: date(r.prepared_at) })}{r.decided_by_name && ` · ${t("gl.decided_by", { who: r.decided_by_name, at: date(r.decided_at) })}`}</div>
        {r.actions.length > 0 && <div className="ctrl"><input aria-label={t("bm.note")} placeholder={t("bm.note")} value={note[r.id] ?? ""} onChange={e => setNote({ ...note, [r.id]: e.target.value })} />
          <button className="btn primary" onClick={() => act(() => post(`/api/budget-revisions/${r.id}/decision`, { decision: "approve", note: note[r.id] }), t("bm.approved"))}>{t("bm.approve")}</button>
          <button className="btn" onClick={() => act(() => post(`/api/budget-revisions/${r.id}/decision`, { decision: "reject", note: note[r.id] }), t("bm.rejected"))}>{t("bm.reject")}</button></div>}
      </article>)}
    </div>
  );
}

/* ---------------- FP 1.5.1 / 1.5.4: sub-warrants and sub-sub-warrants ---------------- */
function SubWarrants({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/sub-warrants"), []);
  const lines = useAsync(() => role === "SPENDING_UNIT" || role === "MINISTRY_APPROVER" ? get<any[]>("/api/budget-lines") : Promise.resolve([]), []);
  const rec = useAsync(() => ["SPENDING_UNIT", "MINISTRY_APPROVER"].includes(role) ? get<any>("/api/sub-warrants/recipients") : Promise.resolve({ orgs: [] }), []);
  const { act, notes, error } = useAct(() => { list.reload(); lines.reload(); });
  const tier = role === "SPENDING_UNIT" ? 3 : 2;
  const [f, setF] = useState({ kind: "ISSUE", recipientId: "", month: String(new Date().getMonth() + 1), note: "" });
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<number, string>>({});
  const recipients = rec.data?.orgs ?? [];
  const myLines = (lines.data ?? []).filter((l: any) => l.released !== null && (tier === 3 || l.spending_unit_id === f.recipientId));
  const canCreate = recipients.length > 0;
  return (
    <div className="stack">
      {notes}{rowErrors(t, money, error)}
      {canCreate && <form className="panel form" data-testid="new-sub-warrant" onSubmit={e => { e.preventDefault(); act(() => post("/api/sub-warrants", { tier, kind: f.kind, recipientId: f.recipientId, month: Number(f.month), note: f.note,
        lines: Object.entries(amounts).filter(([, v]) => v.trim()).map(([lineId, v]) => ({ lineId, amount: Number(v) })) }).then(() => setAmounts({})), t("bm.submitted")); }}>
        <div className="eyebrow">{t(tier === 2 ? "bm.new_sw" : "bm.new_ssw")}</div>
        <div className="grid4">
          <Field label={t("bm.kind")}><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="ISSUE">{t("wr.kind_ISSUE")}</option><option value="WITHDRAWAL">{t("wr.kind_WITHDRAWAL")}</option><option value="OFFSET">{t("wr.kind_OFFSET")}</option></select></Field>
          <Field label={t("bm.recipient")}><select required value={f.recipientId} onChange={e => { setF({ ...f, recipientId: e.target.value }); setAmounts({}); }}><option value="" />{recipients.map((o: any) => <option key={o.id} value={o.id}>{name(o)}</option>)}</select></Field>
          <Field label={t("bm.month")}><select value={f.month} onChange={e => setF({ ...f, month: e.target.value })}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></Field>
          <Field label={t("bm.note")}><input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></Field>
        </div>
        {f.recipientId && <div className="tbl"><table><thead><tr><th>{t("bm.line")}</th><th className="n">{t("bm.released")}</th><th className="n">{t("bm.available")}</th><th>{t("bm.amount")}</th></tr></thead>
          <tbody>{myLines.map((l: any) => <tr key={l.id}><td><span className="mono small">{l.id}</span> {name(l)}</td><td className="n">{money(l.released)}</td><td className="n">{money(l.available)}</td>
            <td><input className="n" size={10} aria-label={`${t("bm.amount")} ${l.id}`} value={amounts[l.id] ?? ""} onChange={e => setAmounts({ ...amounts, [l.id]: e.target.value })} /></td></tr>)}</tbody></table></div>}
        {f.kind === "OFFSET" && <p className="small muted">{t("bm.offset_hint")}</p>}
        <div className="ctrl"><button className="btn primary">{t("bm.submit")}</button></div>
      </form>}
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : list.data.map(s => <article key={s.id} className="panel stack" data-testid={`sw-${s.ref}`}>
        <div className="row-between"><div><b className="mono">{s.ref}</b> · {t(s.tier === 2 ? "bm.sw" : "bm.ssw")} · {name(s, "issuer_")} → {name(s, "recipient_")} · <b>{s.kind === "WITHDRAWAL" ? "−" : ""}{money(s.total)}</b>{s.kind !== "ISSUE" && <> <span className="chip warn">{t(`wr.kind_${s.kind}`)}</span></>}</div>
          <div className="ctrl"><span className={`chip ${s.status === "APPROVED" ? "ok" : s.status === "REJECTED" ? "bad" : "warn"}`}>{t(`wr.status_${s.status}`)}</span><PrintButton form="sub-warrant" id={s.id} compact /></div></div>
        <div className="tbl"><table><tbody>{s.lines.map((l: any) => <tr key={l.line}><td>{l.programme}</td><td>{l.economic}</td><td><span className="mono small">{l.line}</span> {name(l)}</td><td className="n">{money(l.amount)}</td></tr>)}</tbody></table></div>
        <div className="small muted">{t("gl.prepared_by", { who: s.created_by_name, at: date(s.created_at) })}{s.decided_by_name && ` · ${t("gl.decided_by", { who: s.decided_by_name, at: date(s.decided_at) })}`}{s.batch_ref && ` · ${s.batch_ref}`}</div>
        {s.actions.length > 0 && <div className="ctrl"><input aria-label={t("bm.reason")} placeholder={t("bm.reason")} value={reason[s.id] ?? ""} onChange={e => setReason({ ...reason, [s.id]: e.target.value })} />
          <button className="btn primary" onClick={() => act(() => post(`/api/sub-warrants/${s.id}/decision`, { decision: "approve", reason: reason[s.id] }), t("bm.approved"))}>{t("bm.approve")}</button>
          <button className="btn" onClick={() => act(() => post(`/api/sub-warrants/${s.id}/decision`, { decision: "reject", reason: reason[s.id] }), t("bm.rejected"))}>{t("bm.reject")}</button></div>}
      </article>)}
    </div>
  );
}

/* ---------------- FP 1.5.5: preparing sub-warrants for a month ---------------- */
function Prepare() {
  const { t, money, name } = useI18n();
  const [month, setMonth] = useState(String(new Date().getMonth() + 1));
  const [adj, setAdj] = useState<any[]>([]);
  const [nw, setNw] = useState({ by: "percent", value: "", fund: "", programme: "", economic: "", spendingUnitId: "" });
  const p = useAsync(() => post<any>("/api/sub-warrants/prepare", { month: Number(month), adjustments: adj }), [month, JSON.stringify(adj)]);
  const [batch, setBatch] = useState<any>(null);
  const { act, notes } = useAct(p.reload);
  const clean = (a: any) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== "")) as any;
  return (
    <div className="stack">
      <p className="small muted">{t("bm.prepare_help")}</p>
      <Field label={t("bm.month")}><select value={month} onChange={e => setMonth(e.target.value)} data-testid="prepare-month">{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></Field>
      <div className="panel stack">
        <div className="eyebrow">{t("bm.adjustments")}</div>
        {adj.length === 0 ? <p className="small muted">{t("common.none")}</p> : <ol data-testid="adjustments">{adj.map((a, i) => <li key={i}>{a.by === "percent" ? `${a.value}%` : money(a.value)} · {["fund", "programme", "economic", "spendingUnitId"].filter(k => a[k]).map(k => `${t(`bm.f_${k}`)} ${a[k]}`).join(", ") || t("bm.all_lines")}
          <button className="btn small" onClick={() => setAdj(adj.filter((_, j) => j !== i))}>{t("bm.reverse")}</button></li>)}</ol>}
        <div className="grid4">
          <Field label={t("bm.by")}><select value={nw.by} onChange={e => setNw({ ...nw, by: e.target.value })}><option value="percent">%</option><option value="amount">{t("bm.amount")}</option></select></Field>
          <Field label={t("bm.value")}><input dir="ltr" value={nw.value} onChange={e => setNw({ ...nw, value: e.target.value })} placeholder="-5" /></Field>
          <Field label={t("bm.f_programme")}><input dir="ltr" value={nw.programme} onChange={e => setNw({ ...nw, programme: e.target.value })} /></Field>
          <Field label={t("bm.f_economic")}><input dir="ltr" value={nw.economic} onChange={e => setNw({ ...nw, economic: e.target.value })} /></Field>
          <Field label={t("bm.f_fund")}><input dir="ltr" value={nw.fund} onChange={e => setNw({ ...nw, fund: e.target.value })} /></Field>
          <Field label={t("bm.f_spendingUnitId")}><input dir="ltr" value={nw.spendingUnitId} onChange={e => setNw({ ...nw, spendingUnitId: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn" onClick={() => { if (nw.value) { setAdj([...adj, { ...clean(nw), value: Number(nw.value) }]); setNw({ ...nw, value: "" }); } }}>{t("bm.add_adjustment")}</button></div>
      </div>
      {notes}<ErrorNote error={p.error} />
      {p.data && <>
        <div className="tbl" tabIndex={0} role="region" aria-label={t("bm.tab_prepare")}><table data-testid="requirement">
          <thead><tr><th>{t("bm.unit_col")}</th><th>{t("bm.prog")}</th><th>{t("bm.eco")}</th><th>{t("bm.line")}</th><th>{t("bm.source")}</th><th className="n">{t("bm.requirement")}</th><th className="n">{t("bm.adjusted")}</th></tr></thead>
          <tbody>{p.data.rows.map((r: any) => <tr key={r.line}><td>{name(r, "unit_")}</td><td>{r.programme}</td><td>{r.economic}</td><td><span className="mono small">{r.line}</span> {name(r)}</td><td>{t(`bm.src_${r.source}`)}</td><td className="n">{money(r.requirement)}</td><td className="n"><b>{money(r.adjusted)}</b></td></tr>)}</tbody>
        </table></div>
        <div className="tbl"><table data-testid="classifications"><thead><tr><th>{t("bm.classification")}</th><th className="n">{t("bm.warrant_open")}</th><th className="n">{t("bm.needed")}</th><th></th></tr></thead>
          <tbody>{p.data.classifications.map((k: any, i: number) => <tr key={i}><td className="mono">{k.fund}/{k.programme}/{k.economic}</td><td className="n">{money(k.open)}</td><td className="n">{money(k.needed)}</td>
            <td>{k.within ? <span className="chip ok">{t("bm.within")}</span> : <span className="chip bad">{t("bm.over")}</span>}</td></tr>)}</tbody></table></div>
        <div className="ctrl"><b>{money(p.data.total)}</b>
          <button className="btn primary" disabled={!p.data.withinWarrant} onClick={() => act(() => post<any>("/api/sub-warrants/batch", { month: Number(month), adjustments: adj }).then(setBatch), t("bm.batch_issued"))}>{t("bm.issue_batch")}</button>
          {batch && <PrintButton form="sub-warrant-batch" id={batch.batch} path={`/api/sub-warrants/batch/${encodeURIComponent(batch.batch)}/print`} label={t("bm.print_batch")} />}</div>
      </>}
    </div>
  );
}

/* ---------------- FP 1.5.2: funds control register ---------------- */
function Register() {
  const { t, money, name } = useI18n();
  const r = useAsync(() => get<any>("/api/funds-register"), []);
  if (!r.data) return <><ErrorNote error={r.error} /><Loading /></>;
  const cols = ["allotment", "warranted", "released", "to_agencies", "committed", "requested", "paid", "available"];
  return (
    <div className="stack">
      <p className="small muted">{t("bm.register_help")}</p>
      <ExportMenu path="/api/funds-register" name="funds-control-register" />
      <div className="tbl" tabIndex={0} role="region" aria-label={t("bm.tab_register")}><table data-testid="funds-register">
        <thead><tr><th>{t("bm.classification")}</th>{cols.map(c => <th key={c} className="n">{t(`bm.c_${c}`)}</th>)}</tr></thead>
        <tbody>{r.data.classifications.map((c: any, i: number) => <tr key={i}><td className="mono">{c.ministry_id} · {c.fund}/{c.programme}/{c.economic}</td>{cols.map(k => <td key={k} className="n">{c[k] === null ? "—" : money(c[k])}</td>)}</tr>)}</tbody>
      </table></div>
      <details><summary>{t("bm.by_line")}</summary>
        <div className="tbl" tabIndex={0} role="region" aria-label={t("bm.by_line")}><table>
          <thead><tr><th>{t("bm.line")}</th><th>{t("bm.tiers")}</th>{cols.map(c => <th key={c} className="n">{t(`bm.c_${c}`)}</th>)}</tr></thead>
          <tbody>{r.data.lines.map((l: any) => <tr key={l.line}><td><span className="mono small">{l.line}</span> {name(l)}</td><td>{l.tiers}</td>{cols.map(k => <td key={k} className="n">{l[k] === null ? "—" : money(l[k])}</td>)}</tr>)}</tbody>
        </table></div>
      </details>
    </div>
  );
}

/* ---------------- FP 1.6.2: Budget Book ---------------- */
function Book() {
  const { t } = useI18n();
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const calls = useAsync(() => get<any[]>("/api/budget-calls"), []);
  const [version, setVersion] = useState("");
  const vers = useAsync(() => calls.data?.length ? Promise.all(calls.data.map(c => get<any[]>(`/api/budget-calls/${c.id}/versions`))).then(x => x.flat()) : Promise.resolve([]), [calls.data]);
  return (
    <div className="panel stack" data-testid="budget-book">
      <p className="small muted">{t("bm.book_help")}</p>
      <div className="grid2">
        <Field label={t("bm.year")}><input type="number" value={year} onChange={e => setYear(e.target.value)} /></Field>
        <Field label={t("bm.or_version")}><select value={version} onChange={e => setVersion(e.target.value)}><option value="">{t("bm.enacted_budget")}</option>
          {(vers.data ?? []).map((v: any) => <option key={v.id} value={v.id}>#{v.number} {v.label}</option>)}</select></Field>
      </div>
      <div className="ctrl"><PrintButton form="budget-book" id={version || year} label={t("bm.print_book")} path={version ? `/api/budget-book?version=${version}` : `/api/budget-book?year=${year}`} /></div>
    </div>
  );
}
