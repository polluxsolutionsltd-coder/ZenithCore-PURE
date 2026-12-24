/*
 * Stage 8 (FP 7.3) – the Transparency Portal's open data: figures by any BC-CoA segment with downloads in
 * machine-readable formats (CSV, XML, JSON) and the IATI activity file; the governorate map; the results
 * indicators (M&E). Open to everyone, no account needed.
 */
import React, { useState } from "react";
import { get } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";

const Y = new Date().getFullYear();
const DIMS: Record<string, string[]> = {
  budget: ["ministry", "economic", "function", "programme", "fund", "governorate"],
  revenue: ["category", "code", "governorate", "month"],
  expenditure: ["economic", "ministry", "function", "governorate", "month"],
};
// one hue, light to dark (sequential); the two darkest steps carry white text
export const RAMP = ["#E3F4F1", "#B5E2DA", "#74C3B6", "#2E9A8E", "#11605A"];
export const TILES: [string, number, number][] = [
  ["IDL", 1, 0], ["ALE", 2, 0], ["RAQ", 3, 0], ["HAS", 4, 0],
  ["LAT", 0, 1], ["HAM", 1, 1], ["DEZ", 4, 1],
  ["TAR", 0, 2], ["HMS", 1, 2],
  ["QUN", 0, 3], ["DAM", 1, 3], ["RDM", 2, 3],
  ["DAR", 1, 4], ["SWE", 2, 4],
];

async function download(path: string, file: string) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(String(r.status));
  const url = URL.createObjectURL(await r.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: file });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function OpenData() {
  const { t, money, lang } = useI18n();
  const [ds, setDs] = useState("budget");
  const [by, setBy] = useState("economic");
  const [year, setYear] = useState(String(Y));
  const [error, setError] = useState<any>(null);
  const qs = `dataset=${ds}&by=${by}&year=${year}`;
  const d = useAsync(() => get<any>(`/api/public/open-data?${qs}`), [qs]);
  const pickDs = (x: string) => { setDs(x); setBy(DIMS[x][0]); };
  const lbl = (v: string) => { const n = d.data?.names?.[by]?.[v]; return n ? `${v} · ${n[lang] ?? n.en}` : v; };
  const m0 = d.data?.measures?.includes("allotment") ? "allotment" : d.data?.measures?.includes("net") ? "net" : "paid";
  const max = Math.max(1, ...(d.data?.rows ?? []).map((r: any) => Math.abs(r[m0])));
  return (
    <section className="view" data-testid="open-data" aria-labelledby="od-h">
      <h2 id="od-h">{t("od.title")}</h2>
      <p className="muted">{t("od.help")}</p>
      <div className="panel row-end ctrl">
        <Field label={t("od.dataset")}><select value={ds} onChange={e => pickDs(e.target.value)}>{Object.keys(DIMS).map(k => <option key={k} value={k}>{t(`od.ds_${k}`)}</option>)}</select></Field>
        <Field label={t("od.by")}><select value={by} onChange={e => setBy(e.target.value)} data-testid="od-by">{DIMS[ds].map(k => <option key={k} value={k}>{t(`an.dim_${k}`)}</option>)}</select></Field>
        <Field label={t("od.year")}><select value={year} onChange={e => setYear(e.target.value)}>{[Y - 1, Y].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
        {["csv", "xml", "json"].map(f => <button key={f} className="btn" onClick={() => download(`/api/public/open-data?${qs}&format=${f}`, `open-data-${ds}-${by}-${year}.${f}`).catch(setError)}>{f.toUpperCase()}</button>)}
        <button className="btn" onClick={() => download("/api/public/iati.xml", "iati-activities-SY-MOF.xml").catch(setError)}>{t("od.iati")}</button>
      </div>
      <ErrorNote error={error || d.error} />
      {!d.data ? <Loading /> : <>
        <div className="hbars" role="img" aria-label={`${t(`od.ds_${ds}`)} – ${t(`an.dim_${by}`)}`}>
          {d.data.rows.slice(0, 15).map((r: any) => <div key={r[by]} className="hbar">
            <span className="hbar-label">{lbl(r[by])}</span>
            <span className="hbar-track"><span className="hbar-fill" style={{ width: `${Math.max(0.5, Math.abs(r[m0]) / max * 100)}%` }} /></span>
            <span className="hbar-value">{money(r[m0])}</span>
          </div>)}
        </div>
        <div className="tbl" tabIndex={0} role="region" aria-label={t(`od.ds_${ds}`)}><table data-testid="od-table">
          <caption className="sr-only">{t(`od.ds_${ds}`)}</caption>
          <thead><tr><th>{t(`an.dim_${by}`)}</th>{d.data.measures.map((m: string) => <th key={m} className="n">{t(`an.m_${m}`)}</th>)}</tr></thead>
          <tbody>{d.data.rows.map((r: any) => <tr key={r[by]}><td>{lbl(r[by])}</td>{d.data.measures.map((m: string) => <td key={m} className="n">{money(r[m])}</td>)}</tr>)}</tbody>
          <tfoot><tr><th>{t("fr.total")}</th>{d.data.measures.map((m: string) => <th key={m} className="n">{money(d.data.totals[m])}</th>)}</tr></tfoot>
        </table></div>
        <p className="small muted">{t("od.licence")} · <span className="chip quiet">{t("app.sample")}</span></p>
      </>}
    </section>
  );
}

export function RegionsMap() {
  const { t, money, name } = useI18n();
  const [measure, setMeasure] = useState<"budget" | "paid" | "revenue">("revenue");
  const [sel, setSel] = useState<string | null>(null);
  const r = useAsync(() => get<any>(`/api/public/regions?year=${Y}`), []);
  const regions = r.data?.regions ?? [];
  const max = Math.max(1, ...regions.map((x: any) => x[measure]));
  const step = (v: number) => v <= 0 ? -1 : Math.min(RAMP.length - 1, Math.floor(v / max * RAMP.length - 1e-9));
  const one = regions.find((x: any) => x.code === sel);
  return (
    <section className="view" data-testid="regions-map" aria-labelledby="map-h">
      <h2 id="map-h">{t("od.map_title", { year: String(Y) })}</h2>
      <p className="muted">{t("od.map_help")}</p>
      <div className="row-end ctrl">
        <Field label={t("od.map_measure")}><select value={measure} onChange={e => setMeasure(e.target.value as any)}>{["revenue", "budget", "paid"].map(m => <option key={m} value={m}>{t(`od.map_${m}`)}</option>)}</select></Field>
      </div>
      {!r.data ? <Loading /> : <div className="grid2">
        <div className="stack">
          <div className="tilemap" role="group" aria-label={t("od.map_title", { year: String(Y) })}>
            {Array.from({ length: 25 }, (_, i) => {
              const tile = TILES.find(([, cx, cy]) => cy * 5 + cx === i);
              if (!tile) return <span key={i} aria-hidden="true" />;
              const g = regions.find((x: any) => x.code === tile[0]);
              const s = g ? step(g[measure]) : -1;
              const bg = s < 0 ? "var(--sunk)" : RAMP[s], fg = s >= 3 ? "#FFFFFF" : "#10302C";
              return <button key={i} type="button" className={`tile${sel === tile[0] ? " on" : ""}`} style={{ background: bg, color: s < 0 ? undefined : fg }}
                aria-pressed={sel === tile[0]} onClick={() => setSel(tile[0])} title={g ? `${name(g)}: ${money(g[measure])}` : tile[0]}>
                <b>{g ? name(g) : tile[0]}</b><span>{g && g[measure] ? money(g[measure]) : "—"}</span>
              </button>;
            })}
          </div>
          <div className="row-end ctrl small"><span>{t("od.less")}</span><span className="legend-ramp" aria-hidden="true">{RAMP.map(c => <span key={c} style={{ background: c }} />)}</span><span>{t("od.more")}</span></div>
          <p className="small muted">{t("od.map_note")}</p>
        </div>
        <div className="panel stack" aria-live="polite">
          {!one ? <p className="muted">{t("od.map_pick")}</p> : <>
            <h3>{name(one)}</h3>
            <dl className="kv">
              <dt>{t("od.map_budget")}</dt><dd>{money(one.budget)}</dd>
              <dt>{t("od.map_paid")}</dt><dd>{money(one.paid)}</dd>
              <dt>{t("od.map_revenue")}</dt><dd>{money(one.revenue)}</dd>
            </dl>
          </>}
        </div>
      </div>}
    </section>
  );
}

export function Indicators() {
  const { t, pct } = useI18n();
  const ind = useAsync(() => get<any[]>("/api/public/indicators"), []);
  return (
    <section className="view" data-testid="public-indicators" aria-labelledby="me-h">
      <h2 id="me-h">{t("od.me_title")}</h2>
      <p className="muted">{t("od.me_help")}</p>
      {!ind.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("od.me_title")}><table>
        <thead><tr><th>{t("od.indicator")}</th><th className="n">{t("od.value")}</th><th className="n">{t("od.target")}</th></tr></thead>
        <tbody>{ind.data.map((i: any) => <tr key={i.id}><td>{t(i.key)}</td>
          <td className="n">{i.value === null ? "—" : i.unit === "ratio" ? pct(i.value) : i.unit === "boolean" ? (i.value ? t("od.yes") : t("od.no")) : i.value}</td>
          <td className="n">{i.target === null || i.target === undefined ? "—" : i.unit === "ratio" ? pct(i.target) : i.unit === "boolean" ? (i.target ? t("od.yes") : t("od.no")) : i.target}</td></tr>)}</tbody>
      </table></div>}
    </section>
  );
}
