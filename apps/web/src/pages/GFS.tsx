/*
 * International fiscal reporting (GFSM 2014 and COFOG), from the ledger: statement of
 * sources and uses of cash, economic classification, functions of government, function by
 * economic type, and the bridge that maps the national chart to these classifications.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";

const TABS = ["statement", "economic", "functional", "matrix", "bridge"] as const;
type Tab = typeof TABS[number];

export function GfsPage({ role, tab: initial }: { role: string; tab?: Tab }) {
  const { t } = useI18n();
  const tab: Tab = initial ?? "statement";
  const [year, setYear] = useState<number>(new Date().getFullYear());
  const years = Array.from({ length: 4 }, (_, i) => new Date().getFullYear() + 1 - i);
  return (
    <section className="view">
      <div className="row-between">
        <h1>{t("gfs.title")}</h1>
        {tab !== "bridge" && <label className="field inline"><span className="field-label">{t("fs.year")}</span>
          <select value={year} onChange={e => setYear(Number(e.target.value))} data-testid="gfs-year">{years.map(y => <option key={y} value={y}>{String(y)}</option>)}</select></label>}
      </div>
      <p className="muted">{t("gfs.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/gfs/${k}`)}>{t(`gfs.tab_${k}`)}</button>)}
      </div>
      {tab === "statement" && <Statement key={year} year={year} />}
      {tab === "economic" && <Economic key={year} year={year} />}
      {tab === "functional" && <Functional key={year} year={year} />}
      {tab === "matrix" && <Matrix key={year} year={year} />}
      {tab === "bridge" && <Bridge role={role} />}
    </section>
  );
}

function Csv({ path, file }: { path: string; file: string }) {
  const { t } = useI18n();
  const [error, setError] = useState<any>(null);
  return <span className="ctrl"><button className="btn" onClick={() => downloadCsv(path, file).catch(setError)}>{t("gfs.csv")}</button><ErrorNote error={error} /></span>;
}

function Figures({ rows, budget = true, testid }: { rows: any[]; budget?: boolean; testid: string }) {
  const { t, money, name, num } = useI18n();
  return (
    <div className="tbl" tabIndex={0} role="region" aria-label={t("gfs.title")}><table data-testid={testid}>
      <thead><tr><th>{t("gfs.code")}</th><th>{t("gfs.item")}</th>{budget && <th className="n">{t("gfs.budget")}</th>}<th className="n">{t("gfs.actual")}</th>{budget && <th className="n">{t("gfs.rate")}</th>}</tr></thead>
      <tbody>{rows.map(r => (
        <tr key={r.code} className={r.total || r.level === 0 ? "strong" : ""} data-testid={`gfs-${r.code}`}>
          <td className="mono">{r.gfs ?? (/^\d/.test(r.code) ? r.code : "")}</td>
          <td style={{ paddingInlineStart: `${0.6 + (r.level ?? 0) * 1.1}rem` }}>{r.total || r.level === 0 ? <b>{name(r, "")}</b> : name(r, "")}</td>
          {budget && <td className="n">{r.budget === null ? "—" : money(r.budget)}</td>}
          <td className={`n ${r.actual < 0 ? "neg" : ""}`}>{money(r.actual)}</td>
          {budget && <td className="n">{r.rate === null ? "" : `${num(r.rate, 1)}%`}</td>}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

function Statement({ year }: { year: number }) {
  const { t, money } = useI18n();
  const s = useAsync(() => get<any>(`/api/gfs/statement?year=${year}`), [year]);
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  const u = s.data.unmapped;
  return (
    <div className="panel stack">
      <div className="row-between"><div className="eyebrow">{t("gfs.statement_title")}</div><Csv path={`/api/gfs/statement?year=${year}`} file={`gfs-cash-statement-${year}`} /></div>
      <Figures rows={s.data.rows} testid="gfs-statement" />
      <p className="small muted">{t(s.data.revenueBudgetFrom ? "gfs.revenue_budget_framework" : "gfs.revenue_budget_none")} {t("gfs.basis_note")}</p>
      {(u.expense || u.revenue || u.expenseBudget) ? <div className="note warn">{t("gfs.unmapped_note", { amount: money(u.expense + u.revenue), budget: money(u.expenseBudget) })}</div> : null}
    </div>
  );
}

function Economic({ year }: { year: number }) {
  const { t } = useI18n();
  const s = useAsync(() => get<any>(`/api/gfs/economic?year=${year}`), [year]);
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  return (
    <div className="panel stack">
      <div className="row-between"><div className="eyebrow">{t("gfs.economic_title")}</div><Csv path={`/api/gfs/economic?year=${year}`} file={`gfs-economic-${year}`} /></div>
      <Figures rows={s.data.rows} testid="gfs-economic" />
      <Unmapped rows={s.data.unmapped} />
    </div>
  );
}

function Functional({ year }: { year: number }) {
  const { t, money, num } = useI18n();
  const s = useAsync(() => get<any>(`/api/gfs/functional?year=${year}`), [year]);
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  const tot = s.data.total;
  return (
    <div className="panel stack">
      <div className="row-between"><div className="eyebrow">{t("gfs.functional_title")}</div><Csv path={`/api/gfs/functional?year=${year}`} file={`cofog-${year}`} /></div>
      <Figures rows={[...s.data.rows, { code: "TOTAL", total: true, en: t("gfs.total_outlays"), ar: t("gfs.total_outlays"), fr: t("gfs.total_outlays"), ...tot }]} testid="gfs-functional" />
      <p className="small muted">{t("gfs.outlays_note", { budget: money(tot.budget), actual: money(tot.actual), rate: tot.rate === null ? "—" : `${num(tot.rate, 1)}%` })}</p>
      <Unmapped rows={s.data.unmapped} />
    </div>
  );
}

function Matrix({ year }: { year: number }) {
  const { t, money, name } = useI18n();
  const [measure, setMeasure] = useState<"budget" | "actual">("budget");
  const s = useAsync(() => get<any>(`/api/gfs/matrix?year=${year}&measure=${measure}`), [year, measure]);
  return (
    <div className="panel stack">
      <div className="row-between">
        <div className="eyebrow">{t("gfs.matrix_title")}</div>
        <div className="seg" role="tablist">
          {(["budget", "actual"] as const).map(m => <button key={m} role="tab" aria-selected={measure === m} className={measure === m ? "on" : ""} onClick={() => setMeasure(m)}>{t(`gfs.${m}`)}</button>)}
        </div>
      </div>
      {!s.data ? (s.error ? <ErrorNote error={s.error} /> : <Loading />) : !s.data.rows.length ? <p className="muted">{t("gfs.nothing")}</p> : (
        <div className="tbl" tabIndex={0} role="region" aria-label={t("gfs.matrix_title")}><table data-testid="gfs-matrix">
          <thead><tr><th>{t("gfs.function")}</th>{s.data.columns.map((c: any) => <th key={c.code} className="n"><span className="mono">{c.code}</span> {name(c, "")}</th>)}<th className="n">{t("gfs.total")}</th></tr></thead>
          <tbody>{s.data.rows.map((r: any) => <tr key={r.code}><td><span className="mono">{r.code}</span> {name(r, "")}</td>{r.values.map((v: number, i: number) => <td key={i} className="n">{v ? money(v) : "—"}</td>)}<td className="n"><b>{money(r.total)}</b></td></tr>)}</tbody>
          <tfoot><tr><th>{t("gfs.total")}</th>{s.data.totals.map((v: number, i: number) => <th key={i} className="n">{money(v)}</th>)}<th className="n">{money(s.data.totals.reduce((a: number, b: number) => a + b, 0))}</th></tr></tfoot>
        </table></div>
      )}
    </div>
  );
}

function Unmapped({ rows }: { rows: any[] }) {
  const { t, money } = useI18n();
  if (!rows.length) return null;
  return <div className="note warn">{t("gfs.unmapped_codes")} {rows.map(r => `${r.code} (${money(r.actual)})`).join(", ")} – <a href="#/gfs/bridge">{t("gfs.tab_bridge")}</a></div>;
}

function Bridge({ role }: { role: string }) {
  const { t, name, day } = useI18n();
  const b = useAsync(() => get<any>("/api/gfs/bridge"), []);
  const ref = useAsync(() => get<any>("/api/gfs/codes"), []);
  const [edit, setEdit] = useState<any>(null);
  const [form, setForm] = useState({ gfsCode: "", effectiveFrom: `${new Date().getFullYear() + 1}-01-01`, note: "" });
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (!b.data || !ref.data) return b.error ? <ErrorNote error={b.error} /> : <Loading />;
  const options = (scheme: string) => scheme === "FUNCTION"
    ? ref.data.cofog.filter((c: any) => c.code.includes("."))
    : ref.data.economic.filter((c: any) => scheme === "REVENUE" ? c.kind === "revenue" && c.code !== "1" : (c.kind === "expense" || c.kind === "nfa") && c.code !== "2");
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setMsg(null);
    try { await post("/api/gfs/map", { scheme: edit.scheme, nationalCode: edit.code, ...form }); setMsg(t("gfs.map_saved", { code: edit.code })); setEdit(null); b.reload(); } catch (err) { setError(err); }
  };
  return (
    <div className="stack" data-testid="gfs-bridge">
      <div className="panel stack">
        <p className="small muted">{t("gfs.bridge_help")}</p>
        {b.data.unmapped ? <div className="note warn">{t("gfs.bridge_unmapped", { n: b.data.unmapped })}</div> : <div className="note ok" role="status">{t("gfs.bridge_complete")}</div>}
        {msg && <div className="note ok" role="status">{msg}</div>}
        <div className="tbl" tabIndex={0} role="region" aria-label={t("gfs.tab_bridge")}><table>
          <thead><tr><th>{t("gfs.scheme")}</th><th>{t("gfs.national")}</th><th>{t("gfs.item")}</th><th>{t("gfs.maps_to")}</th><th>{t("gfs.since")}</th>{b.data.canEdit && <th />}</tr></thead>
          <tbody>{b.data.rows.map((r: any) => (
            <tr key={`${r.scheme}-${r.code}`} data-testid={`map-${r.scheme}-${r.code}`}>
              <td className="small">{t(`gfs.scheme_${r.scheme}`)}</td>
              <td className="mono">{r.code}</td>
              <td className="small">{r.name_en ? name(r) : "—"}</td>
              <td>{r.gfs ? <><span className="mono">{r.gfs}</span> {name(r, "gfs_")}{r.automatic && <> <span className="chip quiet">{t("gfs.automatic")}</span></>}</> : <span className="chip bad">{t("gfs.unmapped")}</span>}
                {r.history.length > 1 && <div className="small muted">{t("gfs.history", { n: r.history.length })}</div>}</td>
              <td className="small">{r.history[0] ? day(r.history[0].effective_from) : "—"}</td>
              {b.data.canEdit && <td><button className="btn small" onClick={() => { setEdit(r); setForm({ ...form, gfsCode: r.gfs ?? "", note: "" }); }}>{t("gfs.change")}</button></td>}
            </tr>
          ))}</tbody>
        </table></div>
      </div>
      {edit && (
        <form className="panel form" onSubmit={save} data-testid="map-form">
          <div className="eyebrow">{t("gfs.change_title", { scheme: t(`gfs.scheme_${edit.scheme}`), code: edit.code })}</div>
          <div className="grid2">
            <Field label={t("gfs.maps_to")}><select required value={form.gfsCode} onChange={e => setForm({ ...form, gfsCode: e.target.value })}>
              <option value="" />{options(edit.scheme).map((c: any) => <option key={c.code} value={c.code}>{c.code} – {name(c, "")}</option>)}</select></Field>
            <Field label={t("gfs.since")}><input type="date" required value={form.effectiveFrom} onChange={e => setForm({ ...form, effectiveFrom: e.target.value })} /></Field>
          </div>
          <Field label={t("gfs.note")} hint={t("gfs.note_hint")}><input required value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} /></Field>
          <ErrorNote error={error} />
          <div className="ctrl"><button className="btn primary">{t("common.save")}</button><button type="button" className="btn" onClick={() => setEdit(null)}>{t("common.cancel")}</button></div>
        </form>
      )}
    </div>
  );
}
