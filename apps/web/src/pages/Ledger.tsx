/*
 * FMIS 1 – General ledger: trial balance, journal vouchers, chart of accounts, periods.
 * Accountant prepares vouchers; Treasury HQ posts them and closes periods; auditors read.
 */
import React, { useState } from "react";
import { get, post, session } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { ExportMenu } from "./Governance";

const TABS = ["tb", "vouchers", "accounts", "periods"] as const;
type Tab = typeof TABS[number];
const CLASSES = ["ASSET", "LIABILITY", "NET_ASSETS", "REVENUE", "EXPENSE"];

export function LedgerPage({ role }: { role: string }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>(role === "ACCOUNTANT" ? "vouchers" : "tb");
  return (
    <section className="view">
      <h1>{t("gl.title")}</h1>
      <p className="muted">{t("gl.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`gl.tab_${k}`)}</button>)}
      </div>
      {tab === "tb" && <TrialBalance />}
      {tab === "vouchers" && <Vouchers role={role} />}
      {tab === "accounts" && <Accounts role={role} />}
      {tab === "periods" && <Periods role={role} />}
    </section>
  );
}

function TrialBalance() {
  const { t, money, name, day } = useI18n();
  const y = new Date().toISOString().slice(0, 4);
  const [range, setRange] = useState({ from: `${y}-01-01`, to: new Date().toISOString().slice(0, 10) });
  const [level, setLevel] = useState("0");
  const tb = useAsync(() => get<any>(`/api/ledger/trial-balance?from=${range.from}&to=${range.to}&level=${level}`), [range.from, range.to, level]);
  const [acct, setAcct] = useState<string | null>(null);
  const csv = async () => {
    const r = await fetch(`/api/ledger/trial-balance?from=${range.from}&to=${range.to}&format=csv`, { headers: { authorization: `Bearer ${session.token}` } });
    const url = URL.createObjectURL(await r.blob()); const a = document.createElement("a"); a.href = url; a.download = `trial-balance-${range.from}-${range.to}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const d = tb.data;
  return (
    <div className="stack">
      <div className="panel row-end ctrl">
        <Field label={t("gl.from")}><input type="date" value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} /></Field>
        <Field label={t("gl.to")}><input type="date" value={range.to} onChange={e => setRange({ ...range, to: e.target.value })} /></Field>
        <Field label={t("gl.level")}><select value={level} onChange={e => setLevel(e.target.value)} data-testid="tb-level">
          {["0", "1", "2", "3"].map(l => <option key={l} value={l}>{t(`gl.level_${l}`)}</option>)}</select></Field>
        <button className="btn" onClick={csv}>{t("gl.csv")}</button>
        <ExportMenu path={`/api/ledger/trial-balance?from=${range.from}&to=${range.to}&level=${level}`} name={`trial-balance-${range.from}-${range.to}`} title={t("gl.tab_tb")} />
      </div>
      <ErrorNote error={tb.error} />
      {!d ? <Loading /> : <>
        <div className={`note ${d.balanced ? "ok" : "bad"}`} role="status" data-testid="tb-status">
          {d.balanced ? t("gl.balanced", { debits: money(d.totals.debits), from: day(d.from), to: day(d.to) }) : t("gl.unbalanced", { debits: money(d.totals.debits), credits: money(d.totals.credits) })}
        </div>
        <div className="tbl" tabIndex={0} role="region" aria-label={t("gl.tab_tb")}><table data-testid="tb">
          <thead><tr><th>{t("gl.account")}</th><th className="n">{t("gl.opening")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th className="n">{t("gl.closing")}</th></tr></thead>
          {CLASSES.map(cls => {
            const rows = d.rows.filter((r: any) => r.class === cls);
            if (!rows.length) return null;
            return <tbody key={cls}>
              <tr className="group"><th colSpan={5}>{t(`gl.class_${cls}`)}</th></tr>
              {rows.map((r: any) => (
                <tr key={r.code}>
                  <td>{d.level ? <><span className="mono">{r.code}</span> · {name(r)} <span className="small muted">({t("gl.n_accounts", { n: r.accounts })})</span></> : <button className="link" onClick={() => setAcct(r.code)}><span className="mono">{r.code}</span> · {name(r)}</button>}</td>
                  <td className="n">{money(r.opening)}</td><td className="n">{money(r.debits)}</td><td className="n">{money(r.credits)}</td><td className="n"><b>{money(r.closing)}</b></td>
                </tr>
              ))}
            </tbody>;
          })}
          <tfoot><tr><th>{t("bp.total")}</th><th className="n">{money(d.totals.opening)}</th><th className="n">{money(d.totals.debits)}</th><th className="n">{money(d.totals.credits)}</th><th className="n">{money(d.totals.closing)}</th></tr></tfoot>
        </table></div>
        {acct && <AccountEntries code={acct} from={range.from} to={range.to} onClose={() => setAcct(null)} />}
      </>}
    </div>
  );
}

function AccountEntries({ code, from, to, onClose }: { code: string; from: string; to: string; onClose: () => void }) {
  const { t, money, name } = useI18n();
  const e = useAsync(() => get<any>(`/api/ledger/accounts/${encodeURIComponent(code)}/entries?from=${from}&to=${to}`), [code, from, to]);
  if (!e.data) return <Loading />;
  return (
    <div className="panel stack" data-testid="account-entries">
      <div className="row-between"><b><span className="mono">{code}</span> · {name(e.data.account)}</b><button className="btn" onClick={onClose}>{t("common.close")}</button></div>
      <div className="tbl"><table>
        <thead><tr><th>{t("gl.value_date")}</th><th>{t("gl.journal")}</th><th>{t("gl.memo")}</th><th className="n">{t("gl.debit")}</th><th className="n">{t("gl.credit")}</th><th className="n">{t("gl.balance")}</th></tr></thead>
        <tbody>
          <tr><td colSpan={5} className="muted">{t("gl.opening")}</td><td className="n">{money(e.data.opening)}</td></tr>
          {e.data.entries.map((x: any) => <tr key={x.id}><td className="nowrap">{x.value_date}</td><td className="mono">{x.journal}</td><td>{x.memo ?? ""}</td><td className="n">{x.debit ? money(x.debit) : ""}</td><td className="n">{x.credit ? money(x.credit) : ""}</td><td className="n">{money(x.balance)}</td></tr>)}
        </tbody>
      </table></div>
    </div>
  );
}

type L = { account: string; debit: string; credit: string; memo: string };
function Vouchers({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/ledger/vouchers"), []);
  const accounts = useAsync(() => get<any[]>("/api/ledger/accounts"), []);
  const [f, setF] = useState({ valueDate: new Date().toISOString().slice(0, 10), description: "", adjustment: false, year: new Date().getFullYear() - 1 });
  const [lines, setLines] = useState<L[]>([{ account: "", debit: "", credit: "", memo: "" }, { account: "", debit: "", credit: "", memo: "" }]);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0), cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const set = (i: number, k: keyof L, v: string) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setError(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); list.reload(); } catch (e) { setError(e); } };
  const submit = (e: React.FormEvent) => { e.preventDefault(); act(async () => {
    const r = await post<any>("/api/ledger/vouchers", { ...f, valueDate: f.adjustment ? undefined : f.valueDate, lines: lines.map(l => ({ account: l.account, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, memo: l.memo })) });
    setF({ ...f, description: "" }); setLines([{ account: "", debit: "", credit: "", memo: "" }, { account: "", debit: "", credit: "", memo: "" }]); return r;
  }, r => t("gl.submitted", { ref: r.ref })); };
  const rowErr: Record<string, string> = {};
  for (const e of (error?.details?.errors ?? [])) rowErr[e.row] = t(`error.${e.code}`);
  const manual = (accounts.data ?? []).filter(a => a.manual && a.active);
  return (
    <div className="stack">
      {role === "ACCOUNTANT" && (
        <form className="panel form" onSubmit={submit} data-testid="new-voucher">
          <div className="eyebrow">{t("gl.new_voucher")}</div>
          <div className="grid2">
            {f.adjustment
              ? <Field label={t("gl.adjustment_year")} hint={t("gl.adjustment_hint")}><select value={f.year} onChange={e => setF({ ...f, year: Number(e.target.value) })}>
                  {[1, 2, 3].map(k => new Date().getFullYear() - k).map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
              : <Field label={t("gl.value_date")}><input type="date" required value={f.valueDate} onChange={e => setF({ ...f, valueDate: e.target.value })} /></Field>}
            <Field label={t("gl.description")}><input required value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
          </div>
          <label className="check"><input type="checkbox" checked={f.adjustment} onChange={e => setF({ ...f, adjustment: e.target.checked })} data-testid="jv-adjustment" /> {t("gl.adjustment_voucher")}</label>
          <div className="tbl"><table>
            <thead><tr><th>{t("gl.account")}</th><th className="n">{t("gl.debit")}</th><th className="n">{t("gl.credit")}</th><th>{t("gl.memo")}</th><th></th></tr></thead>
            <tbody>{lines.map((l, i) => (
              <tr key={i} data-testid={`jv-line-${i + 1}`}>
                <td><select aria-label={`${t("gl.account")} ${i + 1}`} value={l.account} onChange={e => set(i, "account", e.target.value)}><option value="" />
                  {CLASSES.map(cls => <optgroup key={cls} label={t(`gl.class_${cls}`)}>{manual.filter(a => a.class === cls).map(a => <option key={a.code} value={a.code}>{a.code} · {name(a)}</option>)}</optgroup>)}
                </select>{rowErr[i + 1] && <div className="neg small">{rowErr[i + 1]}</div>}</td>
                <td><input aria-label={`${t("gl.debit")} ${i + 1}`} className="n" dir="ltr" inputMode="decimal" value={l.debit} onChange={e => set(i, "debit", e.target.value)} /></td>
                <td><input aria-label={`${t("gl.credit")} ${i + 1}`} className="n" dir="ltr" inputMode="decimal" value={l.credit} onChange={e => set(i, "credit", e.target.value)} /></td>
                <td><input aria-label={`${t("gl.memo")} ${i + 1}`} value={l.memo} onChange={e => set(i, "memo", e.target.value)} /></td>
                <td>{lines.length > 2 && <button type="button" className="btn" onClick={() => setLines(lines.filter((_, j) => j !== i))}>{t("bp.remove")}</button>}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr><th>{t("bp.total")}</th><th className="n">{money(dr)}</th><th className="n">{money(cr)}</th><th colSpan={2} className={Math.abs(dr - cr) > 0.001 ? "neg" : ""}>{Math.abs(dr - cr) > 0.001 ? t("gl.difference", { d: money(Math.abs(dr - cr)) }) : t("gl.in_balance")}</th></tr></tfoot>
          </table></div>
          <div className="ctrl">
            <button type="button" className="btn" onClick={() => setLines([...lines, { account: "", debit: "", credit: "", memo: "" }])}>{t("bp.add_line")}</button>
            <button className="btn primary">{t("gl.submit_voucher")}</button>
          </div>
        </form>
      )}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : list.data.map(v => (
        <article key={v.id} className="panel stack" data-testid={`jv-${v.ref}`}>
          <div className="row-between">
            <div><b className="mono">{v.ref}</b> · {v.value_date} · <b>{money(v.total)}</b> · {v.description}</div>
            <div className="ctrl">
              <span className={`chip ${v.status === "POSTED" ? "ok" : v.status === "REJECTED" ? "bad" : "warn"}`}>{t(`gl.status_${v.status}`)}</span>
              {v.signed && (v.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>)}
              {v.reversed_by && <span className="chip quiet">{t("gl.reversed_by", { ref: v.reversed_by })}</span>}
              {v.adjustment && <span className="chip warn">{t("gl.adjustment_chip", { year: v.value_date.slice(0, 4) })}</span>}
            </div>
          </div>
          <div className="tbl"><table>
            <tbody>{v.lines.map((l: any, i: number) => <tr key={i}><td><span className="mono">{l.account}</span> · {name(l)}</td><td className="n">{l.debit ? money(l.debit) : ""}</td><td className="n">{l.credit ? money(l.credit) : ""}</td><td className="small muted">{l.memo ?? ""}</td></tr>)}</tbody>
          </table></div>
          <div className="small muted">{t("gl.prepared_by", { who: v.created_by_name, at: date(v.created_at) })}{v.decided_by_name && ` · ${t("gl.decided_by", { who: v.decided_by_name, at: date(v.decided_at) })}`}{v.decision_reason && ` · ${v.decision_reason}`}</div>
          {v.actions.length > 0 && <div className="row-end ctrl">
            <Field label={t("gl.reason")}><input value={reasons[v.id] ?? ""} onChange={e => setReasons({ ...reasons, [v.id]: e.target.value })} /></Field>
            {v.actions.includes("post") && <button className="btn primary" onClick={() => act(() => post(`/api/ledger/vouchers/${v.id}/decision`, { decision: "post", reason: reasons[v.id] }), () => t("gl.posted", { ref: v.ref }))}>✒ {t("gl.post")}</button>}
            {v.actions.includes("reject") && <button className="btn danger" onClick={() => act(() => post(`/api/ledger/vouchers/${v.id}/decision`, { decision: "reject", reason: reasons[v.id] }), () => t("gl.rejected", { ref: v.ref }))}>{t("gl.reject")}</button>}
            {v.actions.includes("reverse") && <button className="btn" onClick={() => act(() => post<any>(`/api/ledger/vouchers/${v.id}/reverse`, { reason: reasons[v.id] }), r => t("gl.submitted", { ref: r.ref }))}>{t("gl.reverse")}</button>}
          </div>}
        </article>
      ))}
    </div>
  );
}

function Accounts({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const list = useAsync(() => get<any[]>("/api/ledger/accounts"), []);
  const [f, setF] = useState({ code: "", class: "ASSET", nameEn: "", nameAr: "", nameFr: "" });
  const [edit, setEdit] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const can = ["ACCOUNTANT", "ADMIN"].includes(role);
  const act = async (fn: () => Promise<any>, ok: string) => { setError(null); setMsg(null); try { await fn(); setMsg(ok); setEdit(null); list.reload(); } catch (err) { setError(err); } };
  const add = (e: React.FormEvent) => { e.preventDefault(); act(async () => { await post("/api/ledger/accounts", f); setF({ code: "", class: "ASSET", nameEn: "", nameAr: "", nameFr: "" }); }, t("gl.account_added", { code: f.code.toUpperCase() })); };
  return (
    <div className="stack">
      {can && (
        <form className="panel form" onSubmit={add}>
          <div className="eyebrow">{t("gl.add_account")}</div>
          <div className="grid4">
            <Field label={t("gl.code")} hint={t("gl.code_hint")}><input required dir="ltr" value={f.code} onChange={e => setF({ ...f, code: e.target.value })} /></Field>
            <Field label={t("gl.class")}><select value={f.class} onChange={e => setF({ ...f, class: e.target.value })}>{CLASSES.map(c => <option key={c} value={c}>{t(`gl.class_${c}`)}</option>)}</select></Field>
            <Field label={t("bp.name_ar")}><input required lang="ar" dir="rtl" value={f.nameAr} onChange={e => setF({ ...f, nameAr: e.target.value })} /></Field>
            <Field label={t("bp.name_en")}><input required value={f.nameEn} onChange={e => setF({ ...f, nameEn: e.target.value })} /></Field>
            <Field label={t("bp.name_fr")}><input required value={f.nameFr} onChange={e => setF({ ...f, nameFr: e.target.value })} /></Field>
          </div>
          <div className="ctrl"><button className="btn primary">{t("common.save")}</button></div>
        </form>
      )}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
      {edit && (
        <div className="panel form stack" data-testid="account-edit">
          <div className="eyebrow"><span className="mono">{edit.code}</span> · {t("gl.edit_account")}</div>
          <div className="grid4">
            <Field label={t("bp.name_ar")}><input lang="ar" dir="rtl" value={edit.nameAr} onChange={e => setEdit({ ...edit, nameAr: e.target.value })} /></Field>
            <Field label={t("bp.name_en")}><input value={edit.nameEn} onChange={e => setEdit({ ...edit, nameEn: e.target.value })} /></Field>
            <Field label={t("bp.name_fr")}><input value={edit.nameFr} onChange={e => setEdit({ ...edit, nameFr: e.target.value })} /></Field>
            <Field label={t("gl.retired_from")} hint={t("gl.retired_hint")}><input dir="ltr" inputMode="numeric" value={edit.retiredFrom} onChange={e => setEdit({ ...edit, retiredFrom: e.target.value })} /></Field>
          </div>
          <div className="ctrl">
            <label className="check"><input type="checkbox" checked={edit.active} onChange={e => setEdit({ ...edit, active: e.target.checked })} /> {t("gl.active")}</label>
            <label className="check"><input type="checkbox" checked={edit.manual} onChange={e => setEdit({ ...edit, manual: e.target.checked })} /> {t("gl.manual")}</label>
          </div>
          <div className="ctrl">
            <button className="btn primary" onClick={() => act(() => post(`/api/ledger/accounts/${encodeURIComponent(edit.code)}`, { nameEn: edit.nameEn, nameAr: edit.nameAr, nameFr: edit.nameFr, active: edit.active, manual: edit.manual, retiredFrom: edit.retiredFrom === "" ? null : Number(edit.retiredFrom) }), t("gl.account_saved", { code: edit.code }))}>{t("common.save")}</button>
            {!edit.used && <button className="btn danger" onClick={() => act(() => post(`/api/ledger/accounts/${encodeURIComponent(edit.code)}/delete`), t("gl.account_deleted", { code: edit.code }))}>{t("gl.delete_account")}</button>}
            <button className="btn" onClick={() => setEdit(null)}>{t("common.cancel")}</button>
          </div>
        </div>
      )}
      {!list.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("gl.tab_accounts")}><table data-testid="accounts">
        <thead><tr><th>{t("gl.code")}</th><th>{t("gl.account")}</th><th>{t("gl.class")}</th><th>{t("gl.summary_levels")}</th><th className="n">{t("gl.balance")}</th><th /></tr></thead>
        <tbody>{list.data.map(a => <tr key={a.code} className={a.active ? "" : "muted"}>
          <td className="mono">{a.code}</td>
          <td>{name(a)}{!a.active && <span className="chip quiet"> {t("gl.inactive")}</span>}{a.retired_from && <span className="chip warn"> {t("gl.retired_chip", { year: String(a.retired_from) })}</span>}</td>
          <td>{t(`gl.class_${a.class}`)}</td><td className="mono small">{(a.summary ?? []).join(" ‹ ")}</td><td className="n">{money(a.balance)}</td>
          <td>{can && <button className="btn small" onClick={() => setEdit({ code: a.code, nameEn: a.name_en, nameAr: a.name_ar, nameFr: a.name_fr, active: a.active, manual: a.manual, used: a.used, retiredFrom: a.retired_from ?? "" })}>{t("gl.edit")}</button>}</td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  );
}

function Periods({ role }: { role: string }) {
  const { t, money, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/ledger/periods"), []);
  const [error, setError] = useState<any>(null);
  const close = async (p: string) => { setError(null); try { await post(`/api/ledger/periods/${p}/close`); list.reload(); } catch (e) { setError(e); } };
  // periods close in order: the earliest open period that has ended (adjustment periods close with their year)
  const nextToClose = [...(list.data ?? [])].reverse().find((p: any) => p.status === "OPEN" && !p.current && !p.adjustment)?.period;
  return (
    <div className="stack">
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("gl.tab_periods")}><table data-testid="periods">
        <thead><tr><th>{t("gl.period")}</th><th>{t("gl.dates")}</th><th className="n">{t("gl.entries")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{list.data.map(p => (
          <tr key={p.period}>
            <td className="mono">{p.period}{p.adjustment && <span className="chip warn"> {t("gl.adjustment_period")}</span>}</td><td className="nowrap small">{p.start} … {p.end ?? t("gl.open_ended")}</td><td className="n">{p.entries}</td><td className="n">{money(p.debits)}</td><td className="n">{money(p.credits)}</td>
            <td>{p.status === "CLOSED" ? <span className="chip ok">{t("gl.closed_by", { who: p.closed.closed_by, at: date(p.closed.closed_at) })}</span>
              : p.current ? <span className="chip quiet">{t("gl.current")}</span> : <span className="chip warn">{t("gl.open")}{p.pendingVouchers ? ` · ${t("gl.pending", { n: p.pendingVouchers })}` : ""}</span>}</td>
            <td>{role === "TREASURY_HQ" && p.period === nextToClose && <button className="btn" onClick={() => close(p.period)}>✒ {t("gl.close")}</button>}</td>
          </tr>
        ))}</tbody>
      </table></div>}
    </div>
  );
}
