/*
 * FMIS 1 – General ledger: trial balance, journal vouchers, chart of accounts, periods.
 * Accountant prepares vouchers; Treasury HQ posts them and closes periods; auditors read.
 */
import React, { useState } from "react";
import { get, post, session } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";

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
  const tb = useAsync(() => get<any>(`/api/ledger/trial-balance?from=${range.from}&to=${range.to}`), [range.from, range.to]);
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
        <button className="btn" onClick={csv}>{t("gl.csv")}</button>
      </div>
      <ErrorNote error={tb.error} />
      {!d ? <Loading /> : <>
        <div className={`note ${d.balanced ? "ok" : "bad"}`} role="status" data-testid="tb-status">
          {d.balanced ? t("gl.balanced", { debits: money(d.totals.debits), from: day(d.from), to: day(d.to) }) : t("gl.unbalanced", { debits: money(d.totals.debits), credits: money(d.totals.credits) })}
        </div>
        <div className="tbl"><table data-testid="tb">
          <thead><tr><th>{t("gl.account")}</th><th className="n">{t("gl.opening")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th className="n">{t("gl.closing")}</th></tr></thead>
          {CLASSES.map(cls => {
            const rows = d.rows.filter((r: any) => r.class === cls);
            if (!rows.length) return null;
            return <tbody key={cls}>
              <tr className="group"><th colSpan={5}>{t(`gl.class_${cls}`)}</th></tr>
              {rows.map((r: any) => (
                <tr key={r.code}>
                  <td><button className="link" onClick={() => setAcct(r.code)}><span className="mono">{r.code}</span> · {name(r)}</button></td>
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
  const [f, setF] = useState({ valueDate: new Date().toISOString().slice(0, 10), description: "" });
  const [lines, setLines] = useState<L[]>([{ account: "", debit: "", credit: "", memo: "" }, { account: "", debit: "", credit: "", memo: "" }]);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0), cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const set = (i: number, k: keyof L, v: string) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setError(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); list.reload(); } catch (e) { setError(e); } };
  const submit = (e: React.FormEvent) => { e.preventDefault(); act(async () => {
    const r = await post<any>("/api/ledger/vouchers", { ...f, lines: lines.map(l => ({ account: l.account, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, memo: l.memo })) });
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
            <Field label={t("gl.value_date")}><input type="date" required value={f.valueDate} onChange={e => setF({ ...f, valueDate: e.target.value })} /></Field>
            <Field label={t("gl.description")}><input required value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
          </div>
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
  const [error, setError] = useState<any>(null);
  const add = async (e: React.FormEvent) => { e.preventDefault(); setError(null); try { await post("/api/ledger/accounts", f); setF({ code: "", class: "ASSET", nameEn: "", nameAr: "", nameFr: "" }); list.reload(); } catch (err) { setError(err); } };
  return (
    <div className="stack">
      {["ACCOUNTANT", "ADMIN"].includes(role) && (
        <form className="panel form" onSubmit={add}>
          <div className="eyebrow">{t("gl.add_account")}</div>
          <div className="grid4">
            <Field label={t("gl.code")} hint={t("gl.code_hint")}><input required dir="ltr" value={f.code} onChange={e => setF({ ...f, code: e.target.value })} /></Field>
            <Field label={t("gl.class")}><select value={f.class} onChange={e => setF({ ...f, class: e.target.value })}>{CLASSES.map(c => <option key={c} value={c}>{t(`gl.class_${c}`)}</option>)}</select></Field>
            <Field label={t("bp.name_ar")}><input required lang="ar" dir="rtl" value={f.nameAr} onChange={e => setF({ ...f, nameAr: e.target.value })} /></Field>
            <Field label={t("bp.name_en")}><input required value={f.nameEn} onChange={e => setF({ ...f, nameEn: e.target.value })} /></Field>
            <Field label={t("bp.name_fr")}><input required value={f.nameFr} onChange={e => setF({ ...f, nameFr: e.target.value })} /></Field>
          </div>
          <ErrorNote error={error} />
          <div className="ctrl"><button className="btn primary">{t("common.save")}</button></div>
        </form>
      )}
      {!list.data ? <Loading /> : <div className="tbl"><table>
        <thead><tr><th>{t("gl.code")}</th><th>{t("gl.account")}</th><th>{t("gl.class")}</th><th className="n">{t("gl.balance")}</th></tr></thead>
        <tbody>{list.data.map(a => <tr key={a.code}><td className="mono">{a.code}</td><td>{name(a)}</td><td>{t(`gl.class_${a.class}`)}</td><td className="n">{money(a.balance)}</td></tr>)}</tbody>
      </table></div>}
    </div>
  );
}

function Periods({ role }: { role: string }) {
  const { t, money, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/ledger/periods"), []);
  const [error, setError] = useState<any>(null);
  const close = async (p: string) => { setError(null); try { await post(`/api/ledger/periods/${p}/close`); list.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack">
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : <div className="tbl"><table data-testid="periods">
        <thead><tr><th>{t("gl.period")}</th><th className="n">{t("gl.entries")}</th><th className="n">{t("gl.debits")}</th><th className="n">{t("gl.credits")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{list.data.map(p => (
          <tr key={p.period}>
            <td className="mono">{p.period}</td><td className="n">{p.entries}</td><td className="n">{money(p.debits)}</td><td className="n">{money(p.credits)}</td>
            <td>{p.status === "CLOSED" ? <span className="chip ok">{t("gl.closed_by", { who: p.closed.closed_by, at: date(p.closed.closed_at) })}</span>
              : p.current ? <span className="chip quiet">{t("gl.current")}</span> : <span className="chip warn">{t("gl.open")}{p.pendingVouchers ? ` · ${t("gl.pending", { n: p.pendingVouchers })}` : ""}</span>}</td>
            <td>{role === "TREASURY_HQ" && p.status === "OPEN" && !p.current && <button className="btn" onClick={() => close(p.period)}>✒ {t("gl.close")}</button>}</td>
          </tr>
        ))}</tbody>
      </table></div>}
    </div>
  );
}
