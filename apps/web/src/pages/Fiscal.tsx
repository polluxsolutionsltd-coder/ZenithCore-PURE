/*
 * Stage 8 – fiscal reporting (FP 7): daily and periodic reports, monthly reports, funds and commitment reports,
 * vendor and contract reports, analytics with slicers, and the settings behind them (watch list, code map).
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { ExportMenu } from "./Governance";

const GROUPS: Record<string, string[]> = {
  daily: ["progressive", "watchlist", "tsa_direct", "resources", "five_day"],
  monthly: ["expenditure_summary", "state_revenue", "revenue_summary", "revenue_comparison", "sgfo", "financing", "functional"],
  funds: ["warrant_listing", "warrant_distribution", "subwarrant_distribution", "funds_movement", "period_commitments", "funds_position", "outstanding_summary", "payables_summary", "plan_balance"],
  vendors: ["vendor_listing", "vendor_history", "contracted_funds", "contract_summary"],
};
type Param = "date" | "year" | "month" | "unit" | "ref" | "level" | "from" | "to" | "vfrom" | "vto" | "scope" | "governorate";
const PARAMS: Record<string, Param[]> = {
  progressive: ["date"], watchlist: ["date"], tsa_direct: ["date"], resources: ["date"], five_day: ["date"],
  expenditure_summary: ["year", "month", "unit"], state_revenue: ["year", "month"], revenue_summary: ["year", "month"], revenue_comparison: ["year", "month", "scope"],
  sgfo: ["year", "month"], financing: ["year", "month"], functional: ["year", "month"],
  warrant_listing: ["year", "level", "ref"], warrant_distribution: ["ref"], subwarrant_distribution: ["ref"], funds_movement: ["year", "month", "unit"],
  period_commitments: ["from", "to", "unit"], funds_position: ["year", "unit"], outstanding_summary: ["year", "governorate"], payables_summary: ["year", "unit"], plan_balance: ["year", "unit"],
  vendor_listing: ["vfrom", "vto"], vendor_history: ["vfrom", "vto"], contracted_funds: ["year"], contract_summary: [],
};
const Y = new Date().getFullYear(), M = new Date().getMonth() + 1;
const TODAY = new Date().toISOString().slice(0, 10);
const YDAY = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();

export function FiscalPage({ role, tab: initial }: { role: string; tab?: string }) {
  const { t } = useI18n();
  const allowed = useAsync(() => get<string[]>("/api/fiscal/reports"), []);
  const ds = useAsync(() => get<any[]>("/api/analytics"), []);
  if (!allowed.data || !ds.data) return <section className="view"><h1>{t("fr.title")}</h1><Loading /></section>;
  const tabs = [...Object.keys(GROUPS).filter(g => GROUPS[g].some(r => allowed.data!.includes(r))), ...(ds.data.length ? ["analytics"] : []), ...(["TREASURY_HQ", "REVENUE_OFFICER", "BUDGET_DIRECTOR", "ACCOUNTANT", "ADMIN", "AUDITOR"].includes(role) ? ["restatement"] : []), ...(["TREASURY_HQ", "REVENUE_OFFICER", "BUDGET_DIRECTOR", "ADMIN"].includes(role) ? ["settings"] : [])];
  const tab = initial && tabs.includes(initial) ? initial : tabs[0];
  return (
    <section className="view">
      <h1>{t("fr.title")}</h1>
      <p className="muted">{t("fr.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/fiscal/${k}`)}>{t(`fr.tab_${k}`)}</button>)}
      </div>
      {GROUPS[tab] && <Reports key={tab} reports={GROUPS[tab].filter(r => allowed.data!.includes(r))} role={role} />}
      {tab === "analytics" && <Analytics datasets={ds.data} />}
      {tab === "restatement" && <Restatement canEdit={["BUDGET_DIRECTOR", "ACCOUNTANT", "ADMIN", "REVENUE_OFFICER"].includes(role)} />}
      {tab === "settings" && <Settings role={role} />}
    </section>
  );
}

/* ---------------- reports ---------------- */

function Reports({ reports, role }: { reports: string[]; role: string }) {
  const { t, name } = useI18n();
  const [report, setReport] = useState(reports[0]);
  const [p, setP] = useState<Record<string, string>>({ date: YDAY, year: String(Y), month: String(M), level: "warrant", from: `${Y}-01-01`, to: TODAY, scope: "state", ref: "", unit: "", governorate: "", vfrom: "", vto: "" });
  const [run, setRun] = useState(0);
  const units = useAsync(() => PARAMS[report].includes("unit") && role !== "SPENDING_UNIT" ? get<any[]>("/api/fiscal/units") : Promise.resolve([]), [report]);
  const qs = () => new URLSearchParams(Object.fromEntries(PARAMS[report].map(k => [k === "vfrom" ? "from" : k === "vto" ? "to" : k, p[k] ?? ""]).filter(([, v]) => v !== ""))).toString();
  const needs = (k: Param) => PARAMS[report].includes(k);
  const ready = !(needs("ref") && !p.ref && report !== "warrant_listing") && !(needs("unit") && !p.unit && role !== "SPENDING_UNIT" && ["funds_movement", "period_commitments", "payables_summary", "plan_balance"].includes(report));
  const rep = useAsync(() => ready ? get<any>(`/api/fiscal/reports/${report}?${qs()}`) : Promise.resolve(null), [report, run, ready]);
  const set = (k: string, v: string) => setP({ ...p, [k]: v });
  return (
    <div className="stack">
      <div className="panel stack">
        <div className="row-end ctrl">
          <Field label={t("fr.report")}><select value={report} onChange={e => setReport(e.target.value)} data-testid="fr-report">{reports.map(r => <option key={r} value={r}>{t(`fr.r_${r}`)}</option>)}</select></Field>
          {needs("date") && <Field label={t("fr.p_date")}><input type="date" max={TODAY} value={p.date} onChange={e => set("date", e.target.value)} /></Field>}
          {needs("from") && <Field label={t("fr.p_from")}><input type="date" value={p.from} onChange={e => set("from", e.target.value)} /></Field>}
          {needs("to") && <Field label={t("fr.p_to")}><input type="date" value={p.to} onChange={e => set("to", e.target.value)} /></Field>}
          {needs("year") && <Field label={t("fr.p_year")}><select value={p.year} onChange={e => set("year", e.target.value)}>{[Y - 1, Y].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>}
          {needs("month") && <Field label={t("fr.p_month")}><select value={p.month} onChange={e => set("month", e.target.value)}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></Field>}
          {needs("scope") && <Field label={t("fr.p_scope")}><select value={p.scope} onChange={e => set("scope", e.target.value)}>{["state", "central", "local"].map(s => <option key={s} value={s}>{t(`fr.scope_${s}`)}</option>)}</select></Field>}
          {needs("level") && <Field label={t("fr.p_level")}><select value={p.level} onChange={e => set("level", e.target.value)}>{["warrant", "sub", "subsub"].map(s => <option key={s} value={s}>{t(`fr.level_${s}`)}</option>)}</select></Field>}
          {needs("ref") && <Field label={t("fr.p_ref")} hint={report === "warrant_listing" ? t("fr.p_ref_hint") : undefined}><input dir="ltr" value={p.ref} onChange={e => set("ref", e.target.value.trim())} data-testid="fr-ref" /></Field>}
          {needs("unit") && role !== "SPENDING_UNIT" && <Field label={t("fr.p_unit")}><select value={p.unit} onChange={e => set("unit", e.target.value)} data-testid="fr-unit"><option value="">{["expenditure_summary", "funds_position"].includes(report) ? t("fr.all") : ""}</option>{(units.data ?? []).map((o: any) => <option key={o.id} value={o.id}>{o.id} · {name(o)}</option>)}</select></Field>}
          {needs("governorate") && <Field label={t("fr.p_governorate")}><input dir="ltr" size={5} value={p.governorate} onChange={e => set("governorate", e.target.value.toUpperCase())} /></Field>}
          {needs("vfrom") && <Field label={t("fr.p_vfrom")}><input dir="ltr" size={10} value={p.vfrom} onChange={e => set("vfrom", e.target.value.trim())} /></Field>}
          {needs("vto") && <Field label={t("fr.p_vto")}><input dir="ltr" size={10} value={p.vto} onChange={e => set("vto", e.target.value.trim())} /></Field>}
          <button className="btn primary" onClick={() => setRun(run + 1)} data-testid="fr-run">{t("fr.show")}</button>
        </div>
        <p className="small muted">{t(`fr.d_${report}`)}</p>
      </div>
      {!ready ? <p className="muted">{t("fr.choose_params")}</p> : <ErrorNote error={rep.error} />}
      {ready && !rep.data && !rep.error && <Loading />}
      {rep.data && rep.data.report === report && <ReportView report={rep.data} qs={qs()} />}
    </div>
  );
}

function ReportView({ report, qs }: { report: any; qs: string }) {
  const { t } = useI18n();
  const pp = report.params ?? {};
  const head = [pp.date && `${t("fr.p_date")}: ${pp.date}`, pp.from && pp.to && `${pp.from} … ${pp.to}`, pp.year && pp.month && `${pp.year}-${String(pp.month).padStart(2, "0")}`,
    pp.year && !pp.month && !pp.from && `${pp.year}`, pp.ref, pp.unit].filter(Boolean).join(" · ");
  return (
    <div className="stack" data-testid="fr-view" data-report={report.report}>
      {head && <div className="small muted">{head}{pp.days && ` · ${t("fr.five_days", { from: pp.from ?? pp.days[0], to: pp.date })}`}</div>}
      {report.sections.map((s: any) => <SectionView key={s.key} report={report.report} section={s} qs={qs} />)}
      {(report.notes ?? []).map((n: string) => <p key={n} className="small muted">{t(`fr.note_${n}`)}</p>)}
    </div>
  );
}

function SectionView({ report, section, qs }: { report: string; section: any; qs: string }) {
  const { t, money, name } = useI18n();
  const cols = section.columns as { key: string; type: string }[];
  const label = (r: any) => {
    if (r.item) { const k = `fr.i_${r.item}`, v = t(k); return v !== k ? v : <><span className="mono">{r.item}</span>{r.name_en ? ` · ${name(r)}` : ""}</>; }
    if (r.label === "variance") return t("fr.i_variance", { day: r.prev_day });
    if (r.group) return t(`fr.group_${r.group}`);
    if (r.name_en) return name(r);
    if (r.agency_en) return name({ name_en: r.agency_en, name_ar: r.agency_ar, name_fr: r.agency_fr });
    return r.name ?? r.title ?? "";
  };
  const cell = (r: any, c: any) => {
    const v = r[c.key];
    if (c.key === "item" && cols.some(x => x.key === "name")) { const k = `fr.i_${r.item}`, v = t(k); return v !== k ? v : <span className="mono">{r.item}</span>; }
    if (c.key === "name" || c.key === "item" || c.key === "title" || c.key === "agency") return label(r);
    if (c.key === "kind") return v ? t(`fr.k_${v}`) : "";
    if (c.type === "money") return v === undefined || v === null || v === "" ? "" : money(v);
    if (c.type === "pct") return v === null || v === undefined ? "" : `${v} %`;
    return v ?? "";
  };
  const textual = (c: any) => ["code", "text", "date"].includes(c.type);
  return (
    <div className="panel stack" data-testid={`fr-sec-${section.key}`}>
      <div className="row-between">
        <div className="eyebrow">{t(`fr.sec_${section.key}`)}</div>
        <ExportMenu path={`/api/fiscal/reports/${report}?${qs}&section=${section.key}`} name={`${report}-${section.key}`} title={t(`fr.sec_${section.key}`)} />
      </div>
      {!section.rows.length ? <p className="muted">{t("common.none")}</p> :
      <div className="tbl" tabIndex={0} role="region" aria-label={t(`fr.sec_${section.key}`)}><table>
        <thead><tr>{cols.map(c => <th key={c.key} className={textual(c) ? "" : "n"}>{t(`fr.col_${c.key}`)}</th>)}</tr></thead>
        <tbody>{section.rows.map((r: any, i: number) => {
          if (r._kind === "group") return <tr key={i} className={`group lvl${r._level ?? 0}`}><th colSpan={cols.length} style={{ paddingInlineStart: `${(r._level ?? 0) * 16 + 12}px` }}>
            {r.level && <span className="small muted">{t(`fr.lv_${r.level}`)} · </span>}{r.code && <span className="mono">{r.code}</span>}{(r.code && (r.name_en || r.name || r.item)) ? " · " : ""}{label(r)}{r.kind && <span className="chip warn">{t(`wr.kind_${r.kind}`)}</span>}</th></tr>;
          const k = r._kind === "subtotal" ? "subtotal" : r._kind === "total" ? "total" : r._kind === "note" ? "note-row" : "";
          return <tr key={i} className={k}>{cols.map((c, j) => {
            if (j === 0 && (r._kind === "subtotal" || r._kind === "total")) return <th key={c.key}>{r._kind === "total" ? (r.label?.startsWith?.("region:") ? t("fr.total_region", { r: r.label.slice(7) }) : t(r.item ? `fr.i_${r.item}` : "fr.total")) : <>{t("fr.subtotal")} <span className="mono">{r.code ?? ""}</span></>}</th>;
            if (j === 1 && r._kind === "subtotal" && !textual(c)) return <td key={c.key} className="n">{cell(r, c)}</td>;
            if (j === 1 && r._kind === "subtotal") return <td key={c.key}>{label(r)}</td>;
            if (r._kind === "note" && j === 0) return <th key={c.key} colSpan={1}>{label(r)}</th>;
            if (r._kind === "note" && c.key === "rev_prev") return <td key={c.key} className="n"><b>{t("fr.variance")}: {money(r.variance)}</b></td>;
            return <td key={c.key} className={textual(c) ? (c.type === "code" ? "mono small" : "") : `n ${typeof r[c.key] === "number" && r[c.key] < 0 ? "neg" : ""}`}>{cell(r, c)}</td>;
          })}</tr>;
        })}</tbody>
      </table></div>}
    </div>
  );
}

/* ---------------- analytics ---------------- */

function Analytics({ datasets }: { datasets: any[] }) {
  const { t, money, lang } = useI18n();
  const [ds, setDs] = useState(datasets[0].key);
  const spec = datasets.find(d => d.key === ds)!;
  const [by, setBy] = useState(spec.dims[0]);
  const [by2, setBy2] = useState("");
  const [measure, setMeasure] = useState(spec.measures[0]);
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const qs = `by=${by}${by2 ? `&by2=${by2}` : ""}&filters=${encodeURIComponent(JSON.stringify(filters))}`;
  const a = useAsync(() => get<any>(`/api/analytics/${ds}?${qs}`), [ds, qs]);
  const pick = (d: string) => { const s = datasets.find(x => x.key === d)!; setDs(d); setBy(s.dims[0]); setBy2(""); setMeasure(s.measures[0]); setFilters({}); };
  const lbl = (dim: string, v: string) => { const n = a.data?.names?.[dim]?.[v]; return n ? `${v} · ${n[lang] ?? n.en}` : v === "-" ? t("an.none") : v; };
  const toggle = (dim: string, v: string) => { const cur = filters[dim] ?? []; const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v]; setFilters({ ...filters, [dim]: next }); };
  const bars = (() => {
    if (!a.data) return [];
    const m = new Map<string, number>();
    for (const r of a.data.rows) m.set(r[by], (m.get(r[by]) ?? 0) + r[measure]);
    return [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, 15);
  })();
  const max = Math.max(1, ...bars.map(b => Math.abs(b[1])));
  return (
    <div className="stack">
      <div className="panel row-end ctrl">
        <Field label={t("an.dataset")}><select value={ds} onChange={e => pick(e.target.value)} data-testid="an-dataset">{datasets.map(d => <option key={d.key} value={d.key}>{t(`an.ds_${d.key}`)}</option>)}</select></Field>
        <Field label={t("an.by")}><select value={by} onChange={e => setBy(e.target.value)} data-testid="an-by">{spec.dims.map((d: string) => <option key={d} value={d}>{t(`an.dim_${d}`)}</option>)}</select></Field>
        <Field label={t("an.by2")}><select value={by2} onChange={e => setBy2(e.target.value)}><option value="">—</option>{spec.dims.filter((d: string) => d !== by).map((d: string) => <option key={d} value={d}>{t(`an.dim_${d}`)}</option>)}</select></Field>
        <Field label={t("an.measure")}><select value={measure} onChange={e => setMeasure(e.target.value)}>{spec.measures.map((m: string) => <option key={m} value={m}>{t(`an.m_${m}`)}</option>)}</select></Field>
        <ExportMenu path={`/api/analytics/${ds}?${qs}`} name={`analytics-${ds}`} title={t(`an.ds_${ds}`)} />
      </div>
      <ErrorNote error={a.error} />
      {!a.data ? <Loading /> : <>
        <div className="slicers" data-testid="an-slicers">
          {spec.dims.map((d: string) => (a.data.slicers[d] ?? []).length > 1 && <details key={d} className="slicer">
            <summary>{t(`an.dim_${d}`)}{(filters[d] ?? []).length ? ` (${filters[d].length})` : ""}</summary>
            <div className="slicer-list">{a.data.slicers[d].map((v: string) => <label key={v} className="check"><input type="checkbox" checked={(filters[d] ?? []).includes(v)} onChange={() => toggle(d, v)} /> {lbl(d, v)}</label>)}</div>
          </details>)}
          {Object.values(filters).some(v => v.length) && <button className="btn small" onClick={() => setFilters({})}>{t("an.clear")}</button>}
        </div>
        <div className="panel stack" data-testid="an-chart">
          <div className="eyebrow">{t("an.chart", { m: t(`an.m_${measure}`), by: t(`an.dim_${by}`) })}</div>
          {!bars.length ? <p className="muted">{t("common.none")}</p> : <div className="hbars" role="img" aria-label={t("an.chart", { m: t(`an.m_${measure}`), by: t(`an.dim_${by}`) })}>
            {bars.map(([k, v]) => <div key={k} className="hbar" title={`${lbl(by, k)}: ${money(v)}`}>
              <span className="hbar-label">{lbl(by, k)}</span>
              <span className="hbar-track"><span className="hbar-fill" style={{ width: `${Math.max(0.5, Math.abs(v) / max * 100)}%` }} /></span>
              <span className="hbar-value">{money(v)}</span>
            </div>)}
          </div>}
        </div>
        <div className="tbl" tabIndex={0} role="region" aria-label={t(`an.ds_${ds}`)}><table data-testid="an-table">
          <thead><tr><th>{t(`an.dim_${by}`)}</th>{by2 && <th>{t(`an.dim_${by2}`)}</th>}{a.data.measures.map((m: string) => <th key={m} className="n">{t(`an.m_${m}`)}</th>)}</tr></thead>
          <tbody>{a.data.rows.map((r: any, i: number) => <tr key={i}><td>{lbl(by, r[by])}</td>{by2 && <td>{lbl(by2, r[by2])}</td>}{a.data.measures.map((m: string) => <td key={m} className="n">{["count", "runs", "headcount", "pensioners", "employees", "bids"].includes(m) ? r[m] : money(r[m])}</td>)}</tr>)}</tbody>
          <tfoot><tr><th colSpan={by2 ? 2 : 1}>{t("fr.total")}</th>{a.data.measures.map((m: string) => <th key={m} className="n">{["count", "runs", "headcount", "pensioners", "employees", "bids"].includes(m) ? a.data.totals[m] : money(a.data.totals[m])}</th>)}</tr></tfoot>
        </table></div>
      </>}
    </div>
  );
}

/* ---------------- settings: watch list and revenue code correspondence ---------------- */

function Settings({ role }: { role: string }) {
  const { t, name } = useI18n();
  const watch = useAsync(() => ["TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN"].includes(role) ? get<any[]>("/api/fiscal/watchlist") : Promise.resolve([]), []);
  const map = useAsync(() => get<any[]>(`/api/fiscal/code-map?year=${Y}`), []);
  const [code, setCode] = useState("");
  const [m, setM] = useState({ code: "", previousCode: "", note: "" });
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok: string, after: () => void) => { setError(null); setMsg(null); try { await fn(); setMsg(ok); after(); } catch (e) { setError(e); } };
  return (
    <div className="grid2">
      <div className="panel stack" data-testid="watchlist">
        <div className="eyebrow">{t("fr.watchlist")}</div>
        <p className="small muted">{t("fr.watchlist_help")}</p>
        {!watch.data ? <Loading /> : <ul className="plain">{watch.data.map((w: any) => <li key={w.code} className="row-between"><span className="mono">{w.code}</span>
          {role === "TREASURY_HQ" && <button className="btn small" onClick={() => act(() => post(`/api/fiscal/watchlist/${encodeURIComponent(w.code)}/delete`), t("fr.watch_removed", { code: w.code }), watch.reload)}>{t("bp.remove")}</button>}</li>)}</ul>}
        {role === "TREASURY_HQ" && <div className="row-end ctrl">
          <Field label={t("fr.watch_code")} hint={t("fr.watch_code_hint")}><input dir="ltr" value={code} onChange={e => setCode(e.target.value)} /></Field>
          <button className="btn primary" onClick={() => act(() => post("/api/fiscal/watchlist", { code }), t("fr.watch_added", { code: code.toUpperCase() }), () => { setCode(""); watch.reload(); })}>{t("fr.watch_add")}</button>
        </div>}
      </div>
      <div className="panel stack" data-testid="code-map">
        <div className="eyebrow">{t("fr.code_map", { year: String(Y) })}</div>
        <p className="small muted">{t("fr.code_map_help")}</p>
        {!map.data ? <Loading /> : !map.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("fr.code_map", { year: String(Y) })}><table>
          <thead><tr><th>{t("fr.col_code")}</th><th>{t("fr.col_previous_code")}</th><th>{t("fr.note")}</th></tr></thead>
          <tbody>{map.data.map((r: any) => <tr key={r.code + r.previous_code}><td><span className="mono">{r.code}</span> · {name(r)}</td><td><span className="mono">{r.previous_code}</span> · {name({ name_en: r.previous_en, name_ar: r.previous_ar, name_fr: r.previous_fr })}</td><td className="small">{r.note}</td></tr>)}</tbody>
        </table></div>}
        {["REVENUE_OFFICER", "BUDGET_DIRECTOR", "ADMIN"].includes(role) && <div className="row-end ctrl">
          <Field label={t("fr.col_code")}><input dir="ltr" size={6} value={m.code} onChange={e => setM({ ...m, code: e.target.value.trim() })} /></Field>
          <Field label={t("fr.col_previous_code")}><input dir="ltr" size={6} value={m.previousCode} onChange={e => setM({ ...m, previousCode: e.target.value.trim() })} /></Field>
          <Field label={t("fr.note")}><input value={m.note} onChange={e => setM({ ...m, note: e.target.value })} /></Field>
          <button className="btn primary" onClick={() => act(() => post("/api/fiscal/code-map", { year: Y, ...m }), t("fr.map_added"), () => { setM({ code: "", previousCode: "", note: "" }); map.reload(); })}>{t("fr.map_add")}</button>
        </div>}
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
    </div>
  );
}

/* ---------------- prior-year restatement through the code maps (GS 1.5.8) ---------------- */

function Restatement({ canEdit }: { canEdit: boolean }) {
  const { t, money, num } = useI18n();
  const SEG = ["ECONOMIC", "FUNCTIONAL", "PROGRAMME", "FUND", "ORG", "REVENUE", "ACCOUNT"];
  const [p, setP] = useState({ segment: "ECONOMIC", year: String(Y), month: String(M), currency: "SYP" });
  const qs = new URLSearchParams(p).toString();
  const r = useAsync(() => get<any>(`/api/fiscal/restatement?${qs}`), [qs]);
  const maps = useAsync(() => get<any[]>(`/api/fiscal/code-maps?segment=${p.segment}&year=${p.year}`), [p.segment, p.year]);
  const [f, setF] = useState({ previousCode: "", code: "", kind: "RENAMED", share: "1", note: "" });
  const [err, setErr] = useState<any>(null);
  const set = (k: string, v: string) => setP({ ...p, [k]: v });
  const fmt = (n: number) => (p.currency === "SYP" ? money(n) : `${num(n, 2)} ${p.currency}`);
  return (
    <div className="stack">
      <div className="panel stack">
        <p className="small muted">{t("cm.help")}</p>
        <div className="row-end ctrl">
          <Field label={t("cm.segment")}><select value={p.segment} onChange={e => set("segment", e.target.value)} data-testid="cm-segment">{SEG.map(k => <option key={k} value={k}>{t(`cm.seg_${k}`)}</option>)}</select></Field>
          <Field label={t("fr.p_year")}><select value={p.year} onChange={e => set("year", e.target.value)}>{[Y - 1, Y].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
          <Field label={t("cm.to_month")}><select value={p.month} onChange={e => set("month", e.target.value)}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></Field>
          <Field label={t("cm.currency")}><select value={p.currency} onChange={e => set("currency", e.target.value)}>{["SYP", "USD", "EUR"].map(k => <option key={k} value={k}>{k}</option>)}</select></Field>
          <ExportMenu path={`/api/fiscal/restatement?${qs}`} name={`restatement-${p.segment}`} title={t("cm.title")} />
        </div>
        <ErrorNote error={r.error} />
        {!r.data ? <Loading /> : <>
          <div className="tbl" tabIndex={0} role="region" aria-label={t("cm.title")}><table>
            <thead><tr><th>{t("cm.code")}</th><th>{t("cm.from_codes")}</th><th className="num">{String(r.data.year)}</th><th className="num">{t("cm.restated", { y: String(r.data.previousYear) })}</th><th className="num">{t("cm.change")}</th><th className="num">%</th></tr></thead>
            <tbody>{r.data.rows.map((x: any) => <tr key={x.code}><td dir="ltr">{x.code}</td><td dir="ltr" className="small">{x.from_codes ?? ""}</td><td className="num">{fmt(x.current)}</td><td className="num">{fmt(x.previous_restated)}</td><td className="num">{fmt(x.change)}</td><td className="num">{x.change_pct ?? "—"}</td></tr>)}
              <tr className="total"><td colSpan={2}>{t("cm.total")}</td><td className="num">{fmt(r.data.totals.current)}</td><td className="num">{fmt(r.data.totals.previous_restated)}</td><td className="num">{fmt(r.data.totals.current - r.data.totals.previous_restated)}</td><td /></tr></tbody>
          </table></div>
          {r.data.excluded.length > 0 && <p className="small">{t("cm.excluded")}: {r.data.excluded.map((x: any) => `${x.previous_code} (${fmt(x.amount)})`).join(", ")}</p>}
          {p.currency !== "SYP" && <p className="small muted">{t("cm.rates", { a: String(r.data.year), ra: r.data.rates[r.data.year], b: String(r.data.previousYear), rb: r.data.rates[r.data.previousYear] })}</p>}
        </>}
      </div>
      <div className="panel stack">
        <h2>{t("cm.maps", { y: p.year })}</h2>
        {maps.data && <div className="tbl" tabIndex={0} role="region" aria-label={t("cm.maps", { y: p.year })}><table>
          <thead><tr><th>{t("cm.previous")}</th><th>{t("cm.kind")}</th><th>{t("cm.code")}</th><th>{t("cm.share")}</th><th>{t("cm.note")}</th><th /></tr></thead>
          <tbody>{maps.data.map((m: any) => <tr key={m.id}><td dir="ltr">{m.previous_code}</td><td>{t(`cm.kind_${m.kind}`)}</td><td dir="ltr">{m.code ?? "—"}</td><td>{Math.round(m.share * 100)}%</td><td className="small">{m.note}</td>
            <td>{canEdit && <button className="btn" onClick={() => post(`/api/fiscal/code-maps/${m.id}/delete`).then(() => { maps.reload(); r.reload(); }).catch(setErr)}>{t("common.remove")}</button>}</td></tr>)}</tbody>
        </table></div>}
        {canEdit && <div className="row-end ctrl">
          <Field label={t("cm.previous")}><input dir="ltr" size={8} value={f.previousCode} onChange={e => setF({ ...f, previousCode: e.target.value.trim() })} data-testid="cm-prev" /></Field>
          <Field label={t("cm.kind")}><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{["RENAMED", "SPLIT", "MERGED", "EXCLUDED"].map(k => <option key={k} value={k}>{t(`cm.kind_${k}`)}</option>)}</select></Field>
          {f.kind !== "EXCLUDED" && <Field label={t("cm.code")}><input dir="ltr" size={8} value={f.code} onChange={e => setF({ ...f, code: e.target.value.trim() })} data-testid="cm-code" /></Field>}
          {f.kind === "SPLIT" && <Field label={t("cm.share")}><input dir="ltr" size={5} value={f.share} onChange={e => setF({ ...f, share: e.target.value })} /></Field>}
          <Field label={t("cm.note")}><input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></Field>
          <button className="btn primary" data-testid="cm-add" onClick={() => { setErr(null); post("/api/fiscal/code-maps", { ...f, segment: p.segment, year: Number(p.year), share: Number(f.share) }).then(() => { maps.reload(); r.reload(); setF({ ...f, previousCode: "", code: "" }); }).catch(setErr); }}>{t("cm.add")}</button>
        </div>}
        <ErrorNote error={err} />
      </div>
    </div>
  );
}
