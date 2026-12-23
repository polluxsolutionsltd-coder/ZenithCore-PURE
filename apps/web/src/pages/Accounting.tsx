/*
 * Stage 7 – accounting core (GS 1.1, 1.2, 1.4): the daily close and daily trial balance, regional batches,
 * the monthly balance of budget execution, the accounting calendar and the fiscal years.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { ExportMenu } from "./Governance";

const TABS: Record<string, string[]> = {
  TREASURY_HQ: ["daily", "regional", "execution", "calendar", "years"],
  ACCOUNTANT: ["daily", "execution", "calendar", "years", "regional"],
  AUDITOR: ["daily", "regional", "execution", "calendar", "years"],
  ADMIN: ["daily", "regional", "execution", "calendar", "years"],
  BUDGET_DIRECTOR: ["execution", "daily"],
  REGIONAL_TREASURY: ["regional"],
};
export const accountingTabs = (role: string) => TABS[role] ?? [];
const CLASSES = ["ASSET", "LIABILITY", "NET_ASSETS", "REVENUE", "EXPENSE"];
const YEAR = new Date().getFullYear();
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const TODAY = new Date().toISOString().slice(0, 10);

export function AccountingPage({ role, tab: initial }: { role: string; tab?: string }) {
  const { t } = useI18n();
  const tabs = accountingTabs(role);
  const tab = initial && tabs.includes(initial) ? initial : tabs[0];
  return (
    <section className="view">
      <h1>{t("acc.title")}</h1>
      <p className="muted">{t("acc.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/accounting/${k}`)}>{t(`acc.tab_${k}`)}</button>)}
      </div>
      {tab === "daily" && <Daily role={role} />}
      {tab === "regional" && <Regional role={role} />}
      {tab === "execution" && <Execution />}
      {tab === "calendar" && <Calendar role={role} />}
      {tab === "years" && <Years role={role} />}
    </section>
  );
}

/* ---------------- daily close and daily trial balance ---------------- */

function Daily({ role }: { role: string }) {
  const { t, money, name, date: dt, lang } = useI18n();
  const li = lang === "ar" ? 1 : lang === "fr" ? 2 : 0;
  const [date, setDate] = useState(addDays(TODAY, -1));
  const tb = useAsync(() => get<any>(`/api/accounting/daily-trial-balance?date=${date}`), [date]);
  const days = useAsync(() => get<any>("/api/accounting/days"), []);
  const [cbs, setCbs] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const close = async () => {
    setError(null); setMsg(null);
    try {
      const r = await post<any>("/api/accounting/days/close", { through: date, cbsBalance: cbs === "" ? null : Number(cbs) });
      setMsg(t("acc.days_closed", { n: r.closed.length, day: date })); tb.reload(); days.reload();
    } catch (e) { setError(e); }
  };
  const d = tb.data;
  return (
    <div className="stack">
      <div className="panel row-end ctrl">
        <Field label={t("acc.day")}><input type="date" max={TODAY} value={date} onChange={e => setDate(e.target.value)} /></Field>
        <ExportMenu path={`/api/accounting/daily-trial-balance?date=${date}`} name={`daily-trial-balance-${date}`} title={t("acc.daily_tb")} />
      </div>
      <ErrorNote error={tb.error} />
      {!d ? <Loading /> : <>
        <div className={`note ${d.balanced ? "ok" : "bad"}`} role="status" data-testid="dtb-status">
          {d.balanced ? t("acc.dtb_balanced", { debits: money(d.totals.debits), day: d.date }) : t("acc.dtb_unbalanced", { debits: money(d.totals.debits), credits: money(d.totals.credits) })}
          {d.closed && <> · {t("acc.closed_by", { who: d.closed.by, at: dt(d.closed.at) })} · {d.closed.unchanged ? t("acc.unchanged") : <b className="neg">{t("acc.changed_since_close")}</b>}</>}
        </div>
        <div className="panel stack" data-testid="cash-control">
          <div className="eyebrow">{t("acc.cash_control")}</div>
          <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.cash_control")}><table>
            <thead><tr><th>{t("gl.account")}</th><th>{t("acc.kind")}</th><th className="n">{t("acc.day_movement")}</th><th className="n">{t("gl.balance")}</th></tr></thead>
            <tbody>{d.cashControl.accounts.map((a: any) => <tr key={a.code}><td><span className="mono">{a.code}</span> · {name(a)}</td><td>{t(`acc.kind_${a.kind}`)}</td><td className="n">{money(a.day)}</td><td className="n">{money(a.balance)}</td></tr>)}</tbody>
            <tfoot>
              <tr><th colSpan={3}>{t("acc.tsa_books")}</th><th className="n" data-testid="tsa-books">{money(d.cashControl.tsaBalance)}</th></tr>
              <tr><th colSpan={3}>{t("acc.tsa_cbs")}</th><th className="n">{d.cashControl.cbsBalance === null ? "—" : money(d.cashControl.cbsBalance)}</th></tr>
              <tr><th colSpan={3}>{t("acc.difference")}</th><th className={`n ${d.cashControl.difference ? "neg" : ""}`} data-testid="tsa-diff">{d.cashControl.difference === null ? "—" : money(d.cashControl.difference)}</th></tr>
            </tfoot>
          </table></div>
          <div className="small muted">{d.cashControl.statement.lines
            ? t("acc.statement_movement", { n: d.cashControl.statement.lines, movement: money(d.cashControl.statement.movement), books: money(d.cashControl.bookMovementCentral), diff: money(d.cashControl.statement.difference) })
            : t("acc.no_statement")}</div>
        </div>
        {role === "TREASURY_HQ" && !d.closed && date < TODAY && (
          <div className="panel row-end ctrl" data-testid="close-days">
            <Field label={t("acc.cbs_balance")} hint={t("acc.cbs_balance_hint")}><input dir="ltr" inputMode="decimal" className="n" value={cbs} onChange={e => setCbs(e.target.value)} /></Field>
            <button className="btn primary" onClick={close}>✒ {t("acc.close_through", { day: date })}</button>
          </div>
        )}
        {msg && <div className="note ok" role="status">{msg}</div>}
        <ErrorNote error={error} />
        <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.daily_tb")}><table data-testid="dtb">
          <thead><tr><th>{t("gl.account")}</th><th>{t("acc.category")}</th><th className="n">{t("gl.opening")}</th><th className="n">{t("acc.ytd_debits")}</th><th className="n">{t("acc.ytd_credits")}</th><th className="n">{t("acc.day_debits")}</th><th className="n">{t("acc.day_credits")}</th><th className="n">{t("gl.balance")}</th></tr></thead>
          {CLASSES.map(cls => {
            const rows = d.rows.filter((r: any) => r.class === cls);
            if (!rows.length) return null;
            return <tbody key={cls}>
              <tr className="group"><th colSpan={8}>{t(`gl.class_${cls}`)}</th></tr>
              {rows.map((r: any) => <tr key={r.code}>
                <td><span className="mono">{r.code}</span> · {name(r)}</td>
                <td className="small">{r.names ? <><span className="mono">{r.category}</span> · {r.names[li]}</> : <span className="mono">{r.category}</span>}</td>
                <td className="n">{money(r.opening)}</td><td className="n">{money(r.debits)}</td><td className="n">{money(r.credits)}</td>
                <td className="n">{r.day_debits ? money(r.day_debits) : ""}</td><td className="n">{r.day_credits ? money(r.day_credits) : ""}</td><td className="n"><b>{money(r.balance)}</b></td>
              </tr>)}
            </tbody>;
          })}
          <tfoot><tr><th colSpan={2}>{t("bp.total")}</th><th className="n">{money(d.totals.opening)}</th><th className="n">{money(d.totals.debits)}</th><th className="n">{money(d.totals.credits)}</th><th className="n">{money(d.totals.dayDebits)}</th><th className="n">{money(d.totals.dayCredits)}</th><th /></tr></tfoot>
        </table></div>
      </>}
      <div className="panel stack">
        <div className="eyebrow">{t("acc.days")}</div>
        {!days.data ? <Loading /> : !days.data.days.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.days")}><table data-testid="days">
          <thead><tr><th>{t("acc.day")}</th><th className="n">{t("gl.entries")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th className="n">{t("acc.tsa_books")}</th><th className="n">{t("acc.difference")}</th><th>{t("pay.status")}</th></tr></thead>
          <tbody>{days.data.days.map((x: any) => <tr key={x.day}>
            <td><button className="link" onClick={() => setDate(x.day)}>{x.day}</button></td><td className="n">{x.entries}</td><td className="n">{money(x.debits)}</td><td className="n">{money(x.credits)}</td>
            <td className="n">{x.tsa_balance == null ? "" : money(x.tsa_balance)}</td><td className={`n ${x.difference ? "neg" : ""}`}>{x.difference == null ? "" : money(x.difference)}</td>
            <td>{x.status === "CLOSED" ? <span className="chip ok">{t("acc.closed")}</span> : <span className={`chip ${x.balanced ? "warn" : "bad"}`}>{x.balanced ? t("gl.open") : t("acc.unbalanced")}</span>}</td>
          </tr>)}</tbody>
        </table></div>}
      </div>
    </div>
  );
}

/* ---------------- regional batches ---------------- */

function Regional({ role }: { role: string }) {
  const { t, money } = useI18n();
  const list = useAsync(() => get<any[]>("/api/accounting/regional/batches"), []);
  const [csv, setCsv] = useState("");
  const [date, setDate] = useState(addDays(TODAY, -1));
  const [result, setResult] = useState<any>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState<any>(null);
  const [gov, setGov] = useState("DAM");
  const [bump, setBump] = useState(0);
  const canSend = ["REGIONAL_TREASURY", "TREASURY_HQ"].includes(role);
  const sample = async () => { setError(null); try { setCsv((await get<any>(`/api/accounting/regional/sample?date=${date}${role === "TREASURY_HQ" ? `&governorate=${gov}` : ""}`)).csv); } catch (e) { setError(e); } };
  const send = async () => { setError(null); setResult(null); try { const r = await post<any>("/api/accounting/regional/batches", { csv }); setResult(r); list.reload(); if (r.status === "VALID") setCsv(""); } catch (e) { setError(e); } };
  const file = async (f: File | undefined) => { if (f) setCsv(await f.text()); };
  return (
    <div className="stack">
      {canSend && (
        <div className="panel form stack" data-testid="batch-upload">
          <div className="eyebrow">{t("acc.send_batch")}</div>
          <p className="small muted">{t("acc.batch_format")}</p>
          <div className="row-end ctrl">
            <Field label={t("acc.batch_file")}><input type="file" accept=".csv,text/csv,text/plain" onChange={e => file(e.target.files?.[0])} /></Field>
            {role === "TREASURY_HQ" && <Field label={t("acc.governorate")}><input dir="ltr" value={gov} onChange={e => setGov(e.target.value.toUpperCase())} /></Field>}
            <Field label={t("acc.posting_date")}><input type="date" max={TODAY} value={date} onChange={e => setDate(e.target.value)} /></Field>
            <button className="btn" type="button" onClick={sample}>{t("acc.sample_batch")}</button>
          </div>
          <Field label={t("acc.batch_text")}><textarea rows={8} dir="ltr" className="mono small" value={csv} onChange={e => setCsv(e.target.value)} data-testid="batch-text" /></Field>
          <div className="ctrl"><button className="btn primary" disabled={!csv.trim()} onClick={send}>{t("acc.check_and_send")}</button></div>
          {result && <div className={`note ${result.status === "VALID" ? "ok" : "bad"}`} role="status" data-testid="batch-result">
            {result.status === "VALID" ? t("acc.batch_valid", { ref: result.ref }) : t("acc.batch_rejected", { ref: result.ref, n: result.errors.length })}
          </div>}
          {result?.errors?.length > 0 && <ErrorsTable errors={result.errors} />}
        </div>
      )}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.batches")}><table data-testid="batches">
        <thead><tr><th>{t("acc.batch")}</th><th>{t("acc.governorate")}</th><th>{t("acc.posting_date")}</th><th className="n">{t("acc.records")}</th><th className="n">{t("acc.central")}</th><th className="n">{t("acc.local")}</th><th className="n">{t("acc.exceptions")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{list.data.map(b => <tr key={b.id}>
          <td><button className="link mono" onClick={() => setOpen(open === b.id ? null : b.id)}>{b.ref}</button></td><td>{b.governorate}</td><td className="nowrap">{b.posting_date}</td><td className="n">{b.records ?? ""}</td>
          <td className="n">{b.central_debits == null ? "" : money(b.central_debits)}</td><td className="n">{b.local_debits == null ? "" : money(b.local_debits)}</td>
          <td className="n">{b.status === "POSTED" ? b.exceptions : ""}</td>
          <td><span className={`chip ${b.status === "POSTED" ? "ok" : b.status === "VALID" ? "warn" : "bad"}`}>{t(`acc.bstatus_${b.status}`)}</span></td>
        </tr>)}</tbody>
      </table></div>}
      {open && <BatchDetail id={open} role={role} onChange={() => { list.reload(); setBump(bump + 1); }} />}
      <LocalLedger key={bump} own={role === "REGIONAL_TREASURY"} />
    </div>
  );
}

function ErrorsTable({ errors }: { errors: any[] }) {
  const { t } = useI18n();
  return <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.errors")}><table data-testid="batch-errors">
    <thead><tr><th>{t("acc.section")}</th><th className="n">{t("acc.line")}</th><th>{t("acc.error")}</th></tr></thead>
    <tbody>{errors.map((e: any, i: number) => <tr key={i}><td>{e.section ? t(`acc.section_${e.section}`) : "—"}</td><td className="n">{e.line ?? ""}</td><td>{t(`error.${e.code}`, e.params ?? {})}</td></tr>)}</tbody>
  </table></div>;
}

function BatchDetail({ id, role, onChange }: { id: number; role: string; onChange: () => void }) {
  const { t, money, name, date } = useI18n();
  const b = useAsync(() => get<any>(`/api/accounting/regional/batches/${id}`), [id]);
  const [error, setError] = useState<any>(null);
  const [posted, setPosted] = useState<any>(null);
  const postIt = async () => { setError(null); try { setPosted(await post<any>(`/api/accounting/regional/batches/${id}/post`)); b.reload(); onChange(); } catch (e) { setError(e); } };
  if (!b.data) return <Loading />;
  const x = b.data;
  return (
    <div className="panel stack" data-testid="batch-detail">
      <div className="row-between"><b className="mono">{x.ref}</b><span className="small muted">{t("acc.hash")}: <span className="mono">{String(x.hash).slice(0, 16)}…</span></span></div>
      <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.control")}><table data-testid="batch-control">
        <thead><tr><th>{t("acc.section")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th className="n">{t("acc.records")}</th><th>{t("acc.hash")}</th></tr></thead>
        <tbody>{x.sections.map((s: any) => <tr key={s.section}><td>{t(`acc.section_${s.section}`)}</td><td className="n">{money(s.debits)}</td><td className="n">{money(s.credits)}</td><td className="n">{s.count}</td><td className="mono small">{String(s.hash).slice(0, 16)}…</td></tr>)}</tbody>
      </table></div>
      {x.errors?.length > 0 && <ErrorsTable errors={x.errors} />}
      <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.records")}><table data-testid="batch-records">
        <thead><tr><th>{t("acc.section")}</th><th className="n">{t("acc.line")}</th><th>{t("acc.code")}</th><th className="n">{t("gl.debit")}</th><th className="n">{t("gl.credit")}</th><th className="n">{t("acc.ytd_commitments")}</th><th>{t("acc.doc_ref")}</th></tr></thead>
        <tbody>{x.records.map((r: any) => <tr key={`${r.section}-${r.line_no}`}>
          <td>{t(`acc.section_${r.section}`)}</td><td className="n">{r.line_no}</td><td><span className="mono">{r.code}</span>{r.account && r.account !== r.code ? <span className="small muted"> → <span className="mono">{r.account}</span> · {name(r)}</span> : r.account ? <span className="small muted"> · {name(r)}</span> : ""}</td>
          <td className="n">{r.debit ? money(r.debit) : ""}</td><td className="n">{r.credit ? money(r.credit) : ""}</td><td className="n">{r.ytd_commitments == null ? "" : money(r.ytd_commitments)}</td><td className="mono small">{r.doc_ref}</td>
        </tr>)}</tbody>
      </table></div>
      {x.status === "POSTED" && <div className="small muted">{t("acc.posted_info", { at: date(x.posted_at), cd: money(x.central_debits), ld: money(x.local_debits) })}</div>}
      {x.status === "POSTED" && <Exceptions list={(posted?.exceptions ?? x.exceptions) || []} id={id} refName={x.ref} />}
      <ErrorNote error={error} />
      {x.actions.includes("post") && role === "TREASURY_HQ" && <div className="ctrl"><button className="btn primary" onClick={postIt}>{t("acc.post_batch")}</button></div>}
    </div>
  );
}

function Exceptions({ list, id, refName }: { list: any[]; id: number; refName: string }) {
  const { t, money } = useI18n();
  return <div className="stack" data-testid="batch-exceptions">
    <div className="row-between"><div className="eyebrow">{t("acc.exception_report")}</div><ExportMenu path={`/api/accounting/regional/batches/${id}/exceptions`} name={`regional-exceptions-${refName}`} title={t("acc.exception_report")} /></div>
    {!list.length ? <div className="note ok">{t("acc.no_exceptions")}</div> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.exception_report")}><table>
      <thead><tr><th>{t("acc.section")}</th><th>{t("gl.account")}</th><th>{t("acc.check")}</th><th className="n">{t("acc.amount")}</th><th className="n">{t("acc.warrants")}</th><th className="n">{t("acc.excess")}</th></tr></thead>
      <tbody>{list.map((e, i) => <tr key={i}><td>{t(`acc.section_${e.section}`)}</td><td className="mono">{e.account}</td><td>{t(`acc.check_${e.check}`)}</td><td className="n">{money(e.amount)}</td><td className="n">{money(e.warrants)}</td><td className="n neg">{money(e.excess)}</td></tr>)}</tbody>
    </table></div>}
  </div>;
}

function LocalLedger({ own }: { own?: boolean }) {
  const { t, money, name } = useI18n();
  const [gov, setGov] = useState("DAM");
  const l = useAsync(() => get<any>(`/api/accounting/regional/local-ledger${own ? "" : `?governorate=${gov}`}`), [gov]);
  return <div className="panel stack" data-testid="local-ledger">
    <div className="row-between">
      <div className="eyebrow">{t("acc.local_ledger")}{l.data ? ` · ${l.data.governorate}` : ""}</div>
      {!own && <Field label={t("acc.governorate")}><input dir="ltr" value={gov} onChange={e => setGov(e.target.value.toUpperCase())} /></Field>}
    </div>
    <ErrorNote error={l.error} />
    {!l.data ? <Loading /> : !l.data.rows.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.local_ledger")}><table>
      <thead><tr><th>{t("gl.account")}</th><th className="n">{t("gl.opening")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th className="n">{t("gl.closing")}</th></tr></thead>
      <tbody>{l.data.rows.map((r: any) => <tr key={r.account}><td><span className="mono">{r.account}</span>{r.name_en ? ` · ${name(r)}` : ""}</td><td className="n">{money(r.opening)}</td><td className="n">{money(r.debits)}</td><td className="n">{money(r.credits)}</td><td className="n"><b>{money(r.closing)}</b></td></tr>)}</tbody>
    </table></div>}
  </div>;
}

/* ---------------- balance of budget execution ---------------- */

function Execution() {
  const { t, money, name } = useI18n();
  const [month, setMonth] = useState(TODAY.slice(0, 7));
  const be = useAsync(() => get<any>(`/api/accounting/budget-execution?month=${month}`), [month]);
  const d = be.data;
  const block = (section: string, rows: any[], tot: any) => <tbody key={section}>
    <tr className="group"><th colSpan={5}>{t(`acc.section_${section}`)}</th></tr>
    {rows.map((r: any) => <tr key={r.code}><td><span className="mono">{r.code}</span> · {name(r)}</td><td className="n">{money(r.opening)}</td><td className="n">{money(r.debits)}</td><td className="n">{money(r.credits)}</td><td className="n"><b>{money(r.closing)}</b></td></tr>)}
    <tr className="subtotal"><th>{t("acc.subtotal")}</th><th className="n">{money(tot.opening)}</th><th className="n">{money(tot.debits)}</th><th className="n">{money(tot.credits)}</th><th className="n">{money(tot.closing)}</th></tr>
  </tbody>;
  return (
    <div className="stack">
      <div className="panel row-end ctrl">
        <Field label={t("acc.month")}><input type="month" value={month} onChange={e => setMonth(e.target.value)} /></Field>
        <ExportMenu path={`/api/accounting/budget-execution?month=${month}`} name={`budget-execution-${month}`} title={t("acc.execution_title")} />
      </div>
      <p className="small muted">{t("acc.execution_help")}</p>
      <ErrorNote error={be.error} />
      {!d ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.execution_title")}><table data-testid="execution">
        <thead><tr><th>{t("gl.account")}</th><th className="n">{t("gl.opening")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th className="n">{t("gl.closing")}</th></tr></thead>
        {block("BALANCE", d.rows.filter((r: any) => r.section === "BALANCE"), d.totals.balance)}
        {block("EXTRA", d.rows.filter((r: any) => r.section === "EXTRA"), d.totals.extra)}
        <tfoot><tr><th>{t("bp.total")}</th><th className="n">{money(d.totals.all.opening)}</th><th className="n">{money(d.totals.all.debits)}</th><th className="n">{money(d.totals.all.credits)}</th><th className="n">{money(d.totals.all.closing)}</th></tr></tfoot>
      </table></div>}
    </div>
  );
}

/* ---------------- accounting calendar ---------------- */

type P = { name: string; start: string; end: string };
function Calendar({ role }: { role: string }) {
  const { t, date } = useI18n();
  const [year, setYear] = useState(YEAR + 1);
  const cal = useAsync(() => get<any>(`/api/accounting/calendar?year=${year}`), [year]);
  const [frequency, setFrequency] = useState("QUARTER");
  const [periods, setPeriods] = useState<P[]>([{ name: "", start: `${YEAR + 1}-01-01`, end: "" }]);
  const [preview, setPreview] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const body = () => ({ year, frequency, periods: frequency === "CUSTOM" ? periods : undefined });
  const doPreview = async () => { setError(null); setMsg(null); try { setPreview(await post<any>("/api/accounting/calendar/preview", body())); } catch (e) { setError(e); } };
  const confirm = async () => { setError(null); try { const r = await post<any>("/api/accounting/calendar", body()); setMsg(t("acc.calendar_confirmed", { year: String(r.year), n: r.periods })); setPreview(null); cal.reload(); } catch (e) { setError(e); } };
  const set = (i: number, k: keyof P, v: string) => setPeriods(periods.map((p, j) => j === i ? { ...p, [k]: v } : p));
  const rowErr: Record<number, string[]> = {};
  for (const e of preview?.errors ?? error?.details?.errors ?? []) (rowErr[e.row] ??= []).push(t(`error.${e.code}`, e.params ?? {}));
  const can = ["ACCOUNTANT", "TREASURY_HQ"].includes(role);
  return (
    <div className="stack">
      <div className="panel row-end ctrl">
        <Field label={t("acc.year")}><select value={year} onChange={e => { setYear(Number(e.target.value)); setPreview(null); setPeriods([{ name: "", start: `${e.target.value}-01-01`, end: "" }]); }}>
          {[YEAR - 1, YEAR, YEAR + 1].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
      </div>
      <ErrorNote error={cal.error} />
      {!cal.data ? <Loading /> : <div className="panel stack">
        <div className="eyebrow">{cal.data.confirmed ? t("acc.calendar_of", { year: String(year), f: t(`acc.freq_${cal.data.frequency}`) }) : t("acc.calendar_default", { year: String(year) })}</div>
        {cal.data.confirmed && <div className="small muted">{t("acc.confirmed_by", { who: cal.data.confirmedBy, at: date(cal.data.confirmedAt) })}</div>}
        <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.periods")}><table data-testid="calendar-periods">
          <thead><tr><th>{t("acc.period_no")}</th><th>{t("acc.period_key")}</th><th>{t("acc.period_name")}</th><th>{t("acc.start")}</th><th>{t("acc.end")}</th><th className="n">{t("gl.entries")}</th><th>{t("pay.status")}</th></tr></thead>
          <tbody>{cal.data.periods.map((p: any) => <tr key={p.key} className={p.adjustment ? "subtotal" : ""}>
            <td>{p.adjustment ? "—" : p.no}</td><td className="mono">{p.key}</td><td>{p.adjustment ? t("acc.adjustment_period") : p.name}</td><td className="nowrap">{p.start}</td><td className="nowrap">{p.end ?? t("acc.open_ended")}</td><td className="n">{p.entries}</td>
            <td><span className={`chip ${p.status === "CLOSED" ? "ok" : "quiet"}`}>{p.status === "CLOSED" ? t("acc.closed") : t("gl.open")}</span></td>
          </tr>)}</tbody>
        </table></div>
      </div>}
      {can && cal.data?.editable && (
        <div className="panel form stack" data-testid="calendar-form">
          <div className="eyebrow">{t("acc.define_calendar", { year: String(year) })}</div>
          <p className="small muted">{t("acc.calendar_help")}</p>
          <Field label={t("acc.frequency")}><select value={frequency} onChange={e => { setFrequency(e.target.value); setPreview(null); }}>
            {["MONTH", "QUARTER", "WEEK", "CUSTOM"].map(f => <option key={f} value={f}>{t(`acc.freq_${f}`)}</option>)}</select></Field>
          {frequency === "CUSTOM" && <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.periods")}><table data-testid="custom-periods">
            <thead><tr><th>{t("acc.period_no")}</th><th>{t("acc.period_name")}</th><th>{t("acc.start")}</th><th>{t("acc.end")}</th><th /></tr></thead>
            <tbody>{periods.map((p, i) => <tr key={i}>
              <td>{i + 1}</td>
              <td><input aria-label={`${t("acc.period_name")} ${i + 1}`} value={p.name} onChange={e => set(i, "name", e.target.value)} />{rowErr[i + 1] && <div className="neg small">{rowErr[i + 1].join(" · ")}</div>}</td>
              <td><input aria-label={`${t("acc.start")} ${i + 1}`} type="date" value={p.start} onChange={e => set(i, "start", e.target.value)} /></td>
              <td><input aria-label={`${t("acc.end")} ${i + 1}`} type="date" value={p.end} onChange={e => set(i, "end", e.target.value)} /></td>
              <td>{periods.length > 1 && <button type="button" className="btn" onClick={() => setPeriods(periods.filter((_, j) => j !== i))}>{t("bp.remove")}</button>}</td>
            </tr>)}</tbody>
          </table></div>}
          <div className="ctrl">
            {frequency === "CUSTOM" && <button type="button" className="btn" onClick={() => setPeriods([...periods, { name: "", start: periods.at(-1)?.end ? addDays(periods.at(-1)!.end, 1) : "", end: "" }])}>{t("acc.add_period")}</button>}
            <button type="button" className="btn" onClick={doPreview}>{t("acc.check_periods")}</button>
            {role === "TREASURY_HQ" && <button type="button" className="btn primary" disabled={!preview?.valid} onClick={confirm}>✒ {t("acc.confirm_calendar")}</button>}
          </div>
          {preview && <div className={`note ${preview.valid ? "ok" : "bad"}`} role="status" data-testid="calendar-preview">
            {preview.valid ? t("acc.calendar_valid", { n: preview.periods.length }) : t("acc.calendar_invalid", { n: preview.errors.length })}
          </div>}
          {preview && frequency !== "CUSTOM" && preview.valid && <p className="small muted">{preview.periods.slice(0, 6).map((p: any) => `${p.name} ${p.start}…${p.end}`).join(" · ")}{preview.periods.length > 6 ? " …" : ""} · {t("acc.adjustment_period")} {preview.adjustment.start}…</p>}
          {preview && !preview.valid && frequency !== "CUSTOM" && <ul className="small neg">{preview.errors.map((e: any, i: number) => <li key={i}>{t(`error.${e.code}`, e.params ?? {})}</li>)}</ul>}
        </div>
      )}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
    </div>
  );
}

/* ---------------- fiscal years ---------------- */

function Years({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/accounting/years"), []);
  const [retire, setRetire] = useState("");
  const [show, setShow] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setError(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); list.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack">
      <p className="small muted">{t("acc.years_help")}</p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.tab_years")}><table data-testid="years">
        <thead><tr><th>{t("acc.year")}</th><th>{t("pay.status")}</th><th>{t("acc.frequency")}</th><th>{t("acc.adjustment_period")}</th><th className="n">{t("gl.entries")}</th><th>{t("acc.archive")}</th><th /></tr></thead>
        <tbody>{list.data.map(y => <tr key={y.year}>
          <td><b>{y.year}</b></td>
          <td><span className={`chip ${y.status === "CLOSED" ? "ok" : y.status === "OPEN" ? (y.former ? "warn" : "quiet") : "quiet"}`}>{t(`acc.ystatus_${y.status}`)}{y.former ? ` · ${t("acc.former_year")}` : ""}</span>
            {y.closed && <div className="small muted">{t("acc.closed_by", { who: y.closed.closed_by, at: date(y.closed.closed_at) })}</div>}
            {y.opened && <div className="small muted">{t("acc.prepared_by", { who: y.opened.opened_by, at: date(y.opened.opened_at) })}{y.opened.retired?.length ? ` · ${t("acc.retired", { codes: y.opened.retired.join(", ") })}` : ""}</div>}</td>
          <td>{t(`acc.freq_${y.frequency}`)}{y.calendarConfirmed ? "" : ` (${t("acc.default")})`}</td>
          <td className="small"><span className="mono">{y.adjustment.key}</span> · {y.adjustment.status === "CLOSED" ? t("acc.closed") : t("gl.open")}{y.adjustment.entries ? ` · ${t("acc.n_entries", { n: y.adjustment.entries })}` : ""}</td>
          <td className="n">{y.entries}</td>
          <td className="small">{y.archive ? <>{t(`acc.archive_${y.archive.status}`, { n: y.archive.rows, s: y.archive.summary_rows })}<div className="mono muted">{String(y.archive.sha256).slice(0, 16)}…</div></> : ""}</td>
          <td className="ctrl">
            {y.closed && <button className="btn" onClick={() => setShow(show === y.year ? null : y.year)}>{t("acc.year_reports")}</button>}
            {y.actions.includes("prepare") && <><input aria-label={t("acc.retire_codes")} placeholder={t("acc.retire_codes")} dir="ltr" value={retire} onChange={e => setRetire(e.target.value)} />
              <button className="btn primary" onClick={() => act(() => post<any>(`/api/accounting/years/${y.year}/prepare`, { retire: retire.split(/[\s,]+/).filter(Boolean) }), r => t("acc.year_prepared", { year: String(r.year) }))}>✒ {t("acc.prepare_year")}</button></>}
            {y.actions.includes("purge") && <button className="btn danger" onClick={() => act(() => post<any>(`/api/accounting/years/${y.year}/purge`), r => t("acc.year_purged", { year: String(r.year), n: r.rows, s: r.summaryRows }))}>{t("acc.purge")}</button>}
            {y.actions.includes("restore") && <button className="btn" onClick={() => act(() => post<any>(`/api/accounting/years/${y.year}/restore`), r => t("acc.year_restored", { year: String(r.year), n: r.rows }))}>{t("acc.restore")}</button>}
          </td>
        </tr>)}</tbody>
      </table></div>}
      {show && <YearReports year={show} />}
      {role === "TREASURY_HQ" && <p className="small muted">{t("acc.close_year_where")} <button className="link" onClick={() => go("/statements/yearend")}>{t("acc.go_year_end")}</button></p>}
    </div>
  );
}

function YearReports({ year }: { year: number }) {
  const { t, money, name } = useI18n();
  const rm = useAsync(() => get<any>(`/api/accounting/years/${year}/revenue-months`), [year]);
  const ob = useAsync(() => get<any>(`/api/accounting/years/${year + 1}/opening-balances`), [year]);
  return <div className="grid2">
    <div className="panel stack" data-testid="revenue-months">
      <div className="row-between"><div className="eyebrow">{t("acc.revenue_months", { year: String(year) })}</div><ExportMenu path={`/api/accounting/years/${year}/revenue-months`} name={`revenue-months-${year}`} title={t("acc.revenue_months", { year: String(year) })} /></div>
      {!rm.data ? <Loading /> : !rm.data.rows.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.revenue_months", { year: String(year) })}><table>
        <thead><tr><th>{t("acc.code")}</th><th className="n">{t("acc.month")}</th><th className="n">{t("acc.collected")}</th><th className="n">{t("acc.refunded")}</th><th className="n">{t("acc.net")}</th></tr></thead>
        <tbody>{rm.data.rows.map((r: any) => <tr key={`${r.code}-${r.month}`}><td><span className="mono">{r.code}</span>{r.name_en ? ` · ${name(r)}` : ""}</td><td className="n">{r.month}</td><td className="n">{money(r.collected)}</td><td className="n">{money(r.refunded)}</td><td className="n">{money(r.net)}</td></tr>)}</tbody>
      </table></div>}
    </div>
    <div className="panel stack" data-testid="opening-balances">
      <div className="eyebrow">{t("acc.opening_balances", { year: String(year + 1) })}</div>
      {!ob.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("acc.opening_balances", { year: String(year + 1) })}><table>
        <thead><tr><th>{t("gl.account")}</th><th className="n">{t("gl.balance")}</th></tr></thead>
        <tbody>{ob.data.rows.map((r: any) => <tr key={r.account}><td><span className="mono">{r.account}</span> · {name(r)}</td><td className="n">{money(r.balance)}</td></tr>)}</tbody>
        <tfoot><tr><th>{t("bp.total")}</th><th className="n">{money(ob.data.total)}</th></tr></tfoot>
      </table></div>}
    </div>
  </div>;
}
