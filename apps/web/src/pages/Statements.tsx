/*
 * FMIS 4 – Financial statements (IPSAS cash basis) and year-end close.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Loading, go, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";

const TABS = ["cash", "budget", "notes", "yearend"] as const;
type Tab = typeof TABS[number];

export function StatementsPage({ role, tab: initial }: { role: string; tab?: Tab }) {
  const { t } = useI18n();
  const tab: Tab = initial ?? "cash";
  const years = useAsync(() => get<number[]>("/api/statements/years"), []);
  const [year, setYear] = useState<number>(new Date().getFullYear());
  return (
    <section className="view">
      <div className="row-between">
        <h1>{t("fs.title")}</h1>
        <label className="field inline"><span className="field-label">{t("fs.year")}</span>
          <select value={year} onChange={e => setYear(Number(e.target.value))} data-testid="fs-year">{(years.data ?? [year]).map(y => <option key={y} value={y}>{String(y)}</option>)}</select></label>
      </div>
      <p className="muted">{t("fs.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/statements/${k}`)}>{t(`fs.tab_${k}`)}</button>)}
      </div>
      {tab === "cash" && <Cash key={year} year={year} />}
      {tab === "budget" && <Budget key={year} year={year} />}
      {tab === "notes" && <Notes key={year} year={year} />}
      {tab === "yearend" && <YearEnd key={year} year={year} role={role} />}
    </section>
  );
}

function Status({ st }: { st: any }) {
  const { t, date } = useI18n();
  return st.close
    ? <div className="note ok" role="status">✒ {t("fs.final", { year: String(st.year), who: st.close.closedBy, at: date(st.close.closedAt) })} {st.close.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>}</div>
    : <div className="note warn" role="status">{t("fs.provisional", { from: st.from, to: st.to })}</div>;
}

function Rows({ rows, sign = 1 }: { rows: any[]; sign?: number }) {
  const { money, name } = useI18n();
  return <>{rows.map(r => <tr key={r.account}><td className="indent"><span className="mono small">{r.account}</span> · {name(r)}</td><td className="n">{money(sign * r.amount)}</td></tr>)}</>;
}

function Cash({ year }: { year: number }) {
  const { t, money, name } = useI18n();
  const s = useAsync(() => get<any>(`/api/statements/cash?year=${year}`), [year]);
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  const d = s.data, T = d.totals;
  return (
    <div className="stack">
      <Status st={d} />
      <div className="tbl"><table data-testid="cash-statement">
        <thead><tr><th>{t("fs.cash_title", { year: String(year) })}</th><th className="n">{t("fs.amount")}</th></tr></thead>
        <tbody>
          <tr className="group"><td><b>{t("fs.receipts")}</b></td><td /></tr>
          <Rows rows={d.receipts} />
          <tr><td><b>{t("fs.total_receipts")}</b></td><td className="n"><b>{money(T.receipts)}</b></td></tr>
          {d.governorates.length > 0 && <><tr className="group"><td><b>{t("fs.governorates")}</b></td><td /></tr><Rows rows={d.governorates} /></>}
          <tr className="group"><td><b>{t("fs.payments")}</b></td><td /></tr>
          <Rows rows={d.payments} />
          <tr><td><b>{t("fs.total_payments")}</b></td><td className="n"><b>{money(T.payments ? -T.payments : 0)}</b></td></tr>
          {d.other.length > 0 && <><tr className="group"><td><b>{t("fs.other")}</b></td><td /></tr><Rows rows={d.other} /></>}
          <tr className="total"><td>{t("fs.net_change")}</td><td className="n">{money(T.closing - T.opening)}</td></tr>
          <tr><td>{t("fs.opening_cash")}</td><td className="n">{money(T.opening)}</td></tr>
          <tr className="total"><td><b>{t("fs.closing_cash")}</b></td><td className="n"><b>{money(T.closing)}</b></td></tr>
        </tbody>
      </table></div>
      <div className={`note ${d.reconciles ? "ok" : "bad"}`} data-testid="fs-reconciles">{d.reconciles ? t("fs.reconciles") : t("fs.not_reconciled", { diff: money(d.difference) })}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("fs.bank_account")}</th><th className="n">{t("fs.opening_cash")}</th><th className="n">{t("fs.closing_cash")}</th></tr></thead>
        <tbody>{d.cash.map((b: any) => <tr key={b.id}><td><span className="mono small">{b.id}</span> · {name(b)}</td><td className="n">{money(b.opening)}</td><td className="n">{money(b.closing)}</td></tr>)}</tbody>
      </table></div>
      <p className="small muted">{t("fs.basis_note")}</p>
    </div>
  );
}

function Budget({ year }: { year: number }) {
  const { t, money, name, pct } = useI18n();
  const s = useAsync(() => get<any>(`/api/statements/budget?year=${year}`), [year]);
  const [error, setError] = useState<any>(null);
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  const d = s.data;
  return (
    <div className="stack">
      <Status st={d} />
      <div className="row-end ctrl"><button className="btn" onClick={() => downloadCsv(`/api/statements/budget?year=${year}`, `budget-vs-actual-${year}`).catch(setError)}>{t("fs.csv_budget")}</button></div>
      <ErrorNote error={error} />
      <div className="tbl"><table data-testid="budget-statement">
        <thead><tr><th>{t("field.line")}</th><th className="n">{t("fs.original")}</th><th className="n">{t("fs.final_budget")}</th><th className="n">{t("fs.actual")}</th><th className="n">{t("fs.difference")}</th><th className="n">{t("rep.execution")}</th><th className="n">{t("fs.committed")}</th></tr></thead>
        <tbody>
          {d.rows.map((r: any) => (
            <tr key={r.line}><td><span className="mono small">{r.line}</span> · {name(r)}<div className="small muted">{name(r, "ministry_")}</div></td>
              <td className="n">{money(r.original, r.currency)}</td><td className="n">{money(r.final, r.currency)}</td><td className="n">{money(r.actual, r.currency)}</td>
              <td className="n">{money(r.difference, r.currency)}</td><td className="n">{pct(r.execution)}</td><td className="n">{money(r.committed, r.currency)}</td></tr>
          ))}
          <tr className="total"><td><b>{t("rep.total")}</b> <span className="small muted">({t("common.syp")})</span></td><td className="n">{money(d.totals.original)}</td><td className="n">{money(d.totals.final)}</td><td className="n">{money(d.totals.actual)}</td><td className="n">{money(d.totals.difference)}</td><td className="n">{pct(d.totals.final ? d.totals.actual / d.totals.final : 0)}</td><td className="n">{money(d.totals.committed)}</td></tr>
        </tbody>
      </table></div>
      {d.foreignLines > 0 && <p className="small muted">{t("fs.foreign_note", { n: d.foreignLines })}</p>}
    </div>
  );
}

function Notes({ year }: { year: number }) {
  const { t, money, name, lang } = useI18n();
  const s = useAsync(() => get<any>(`/api/statements/notes?year=${year}`), [year]);
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  const d = s.data;
  return (
    <div className="stack">
      <article className="panel stack">
        <div className="eyebrow">{t("fs.note_commitments")}</div>
        {!d.commitments.length ? <p className="muted small">{t("common.none")}</p> : <div className="tbl"><table data-testid="note-commitments"><tbody>
          {d.commitments.map((c: any) => <tr key={c.ministry_id + c.currency}><td>{name(c)}</td><td className="n">{t("fs.n_commitments", { n: c.n })}</td><td className="n">{money(c.outstanding, c.currency)}</td></tr>)}
        </tbody></table></div>}
        {d.carriedToNextYear.n > 0 && <p className="small">{t("fs.carried", { n: d.carriedToNextYear.n, amount: money(d.carriedToNextYear.amount), year: String(year + 1) })}</p>}
      </article>
      <article className="panel stack">
        <div className="eyebrow">{t("fs.note_assets", { date: d.asAt })}</div>
        {!d.assets.length ? <p className="muted small">{t("common.none")}</p> : <div className="tbl"><table data-testid="note-assets">
          <thead><tr><th>{t("fa.class")}</th><th className="n">{t("fa.assets_n")}</th><th className="n">{t("fa.cost")}</th><th className="n">{t("fa.accumulated")}</th><th className="n">{t("fa.nbv")}</th></tr></thead>
          <tbody>{d.assets.map((a: any) => <tr key={a.class}><td>{a.name?.[lang] ?? a.class}</td><td className="n">{a.n}</td><td className="n">{money(a.cost)}</td><td className="n">{money(a.accumulated)}</td><td className="n"><b>{money(a.nbv)}</b></td></tr>)}</tbody>
        </table></div>}
        <p className="small muted">{t("fa.memo_note")}</p>
      </article>
    </div>
  );
}

function YearEnd({ year, role }: { year: number; role: string }) {
  const { t, money } = useI18n();
  const s = useAsync(() => get<any>(`/api/year-end/${year}`), [year]);
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const close = async () => {
    setError(null);
    try { const r = await post<any>(`/api/year-end/${year}/close`); setMsg(t("ye.closed_msg", { year: String(year), surplus: money(r.surplus), carried: r.carried, lapsed: r.lapsed })); s.reload(); } catch (e) { setError(e); }
  };
  if (!s.data) return s.error ? <ErrorNote error={s.error} /> : <Loading />;
  const d = s.data;
  return (
    <div className="stack">
      {d.close ? <Status st={{ ...d, year }} /> : <p className="small muted">{t("ye.help")}</p>}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ul className="checks" data-testid="ye-checklist">
        {d.items.map((i: any) => <li key={i.key} className={i.ok ? "ok" : "bad"}>{i.ok ? "✓" : "✕"} {t(i.key, { ...i.params, year: String(i.params.year ?? year) })}{!i.ok && i.key !== "ye.year_ended" && i.params && <span className="small muted"> {t(`${i.key}_detail`, i.params)}</span>}</li>)}
      </ul>
      <article className="panel stack">
        <div className="eyebrow">{t("ye.commitments", { year: String(year + 1) })}</div>
        {!d.commitments.length ? <p className="muted small">{t("common.none")}</p> : <div className="tbl"><table data-testid="ye-commitments"><tbody>
          {d.commitments.map((k: any) => <tr key={k.id}><td className="mono">{k.ref}</td><td className="n">{money(k.remaining, k.currency)}</td><td>{k.outcome === "carry" ? <span className="chip ok">{t("ye.carry", { line: k.target })}</span> : <span className="chip warn">{t("ye.lapse")}</span>}</td></tr>)}
        </tbody></table></div>}
      </article>
      <ErrorNote error={error} />
      {role === "TREASURY_HQ" && !d.closed && <div className="ctrl"><button className="btn primary" disabled={!d.ready} onClick={close}>✒ {t("ye.close", { year: String(year) })}</button></div>}
    </div>
  );
}
