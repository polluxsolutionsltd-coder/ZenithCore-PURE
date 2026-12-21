import React, { useState } from "react";
import { PrintButton } from "../components/PrintButton";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { sendOrQueue } from "../offline";
import { OfflineSync } from "./Treasury";

/* ---------------- Official receipts ---------------- */
function PrintableReceipt({ r, onClose }: { r: any; onClose: () => void }) {
  const { t, money, date, name } = useI18n();
  return (
    <div className="receipt panel" role="region" aria-label={t("rc.receipt")}>
      <div className="receipt-head">
        <img src="logo-mark.png" alt="" width={42} height={40} />
        <div><b>{t("rc.official")}</b><div className="small">{name(r, "office_")}</div></div>
        <b className="mono">{r.ref}</b>
      </div>
      <dl className="facts">
        <dt>{t("rc.payer")}</dt><dd>{r.payer_name}{r.payer_id && <span className="mono"> · {r.payer_id}</span>}</dd>
        <dt>{t("rc.code")}</dt><dd><span className="mono">{r.revenue_code}</span> · {name(r, "code_")}</dd>
        <dt>{t("pay.amount")}</dt><dd><b>{money(r.amount)}</b></dd>
        {Number(r.governorate_amount) > 0 && <><dt>{t("rc.split")}</dt><dd>{t("rc.split_value", { central: money(r.central_amount), gov: money(r.governorate_amount), g: t(`gov.${r.governorate}`) })}</dd></>}
        <dt>{t("rc.method")}</dt><dd>{t(`rc.${r.method}`)}</dd>
        <dt>{t("rc.issued")}</dt><dd>{date(r.issued_at)} · <span className="mono">{r.issued_by}</span></dd>
        <dt>{t("rc.verify_code")}</dt><dd><b className="mono" dir="ltr">{r.verify_code}</b></dd>
      </dl>
      <p className="small muted">{t("rc.verify_hint")}</p>
      {r.status === "CANCELLED" && <div className="note bad">{t("rc.cancelled")}: {r.cancel_reason}</div>}
      <div className="ctrl no-print"><button className="btn primary" onClick={() => window.print()}>{t("rc.print")}</button><button className="btn ghost" onClick={onClose}>{t("int.close")}</button></div>
    </div>
  );
}

export function ReceiptsPage({ role }: { role: string }) {
  const { t, money, date, name } = useI18n();
  const codes = useAsync(() => get<any[]>("/api/revenue-codes"), []);
  const list = useAsync(() => get<any[]>("/api/receipts"), []);
  const [f, setF] = useState({ revenueCode: "1101", payerName: "", payerId: "", amount: "", method: "CASH" });
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState<any>(null);
  const [cancelling, setCancelling] = useState<{ id: number; reason: string } | null>(null);
  const issue = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setMsg(null);
    try {
      const r = await sendOrQueue("receipt", "/api/receipts", { ...f, amount: Number(f.amount) });
      setMsg(r ? t("rc.issued_ok", { ref: r.ref }) : t("offline.queued"));
      setF({ ...f, payerName: "", payerId: "", amount: "" });
      list.reload();
    } catch (err) { setError(err); }
  };
  const cancel = async () => {
    if (!cancelling) return;
    setError(null);
    try { await post(`/api/receipts/${cancelling.id}/cancel`, { reason: cancelling.reason }); setCancelling(null); list.reload(); } catch (err) { setError(err); }
  };
  return (
    <section className="view">
      <h1>{t("rc.title")}</h1>
      <p className="muted">{t("rc.help")}</p>
      {role === "REVENUE_OFFICER" && (
        <form className="panel form no-print" onSubmit={issue}>
          <div className="eyebrow">{t("rc.new")}</div>
          <div className="grid2">
            <Field label={t("rc.code")}><select value={f.revenueCode} onChange={e => setF({ ...f, revenueCode: e.target.value })}>{(codes.data ?? []).map(c => <option key={c.code} value={c.code}>{c.code} · {name(c)}</option>)}</select></Field>
            <Field label={t("rc.method")}><select value={f.method} onChange={e => setF({ ...f, method: e.target.value })}>{["CASH", "BANK_TRANSFER", "CHEQUE"].map(m => <option key={m} value={m}>{t(`rc.${m}`)}</option>)}</select></Field>
            <Field label={t("rc.payer")}><input required value={f.payerName} onChange={e => setF({ ...f, payerName: e.target.value })} /></Field>
            <Field label={t("rc.payer_id")}><input dir="ltr" value={f.payerId} onChange={e => setF({ ...f, payerId: e.target.value })} /></Field>
            <Field label={t("pay.amount")}><input required inputMode="decimal" dir="ltr" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>
          </div>
          {msg && <div className="note ok" role="status">{msg}</div>}
          <ErrorNote error={error} />
          <div className="ctrl"><button className="btn primary">{t("rc.issue")}</button></div>
        </form>
      )}
      {open && <PrintableReceipt r={open} onClose={() => setOpen(null)} />}
      {cancelling && (
        <div className="panel stack no-print">
          <Field label={t("rc.cancel_reason")}><textarea value={cancelling.reason} onChange={e => setCancelling({ ...cancelling, reason: e.target.value })} /></Field>
          <div className="ctrl"><button className="btn danger" onClick={cancel}>{t("rc.cancel")}</button><button className="btn ghost" onClick={() => setCancelling(null)}>{t("common.cancel")}</button></div>
        </div>
      )}
      {list.loading && !list.data ? <Loading /> : (
        <div className="tbl no-print"><table>
          <thead><tr><th>{t("rc.receipt")}</th><th>{t("rc.payer")}</th><th>{t("rc.code")}</th><th className="n">{t("pay.amount")}</th><th className="n">{t("rc.gov_share")}</th><th>{t("rc.issued")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
          <tbody>{(list.data ?? []).map(r => (
            <tr key={r.id}>
              <td className="mono">{r.ref}</td><td>{r.payer_name}</td><td><span className="mono">{r.revenue_code}</span></td><td className="n">{money(r.amount)}</td>
              <td className="n">{Number(r.governorate_amount) > 0 ? money(r.governorate_amount) : "—"}</td>
              <td className="nowrap">{date(r.issued_at)}</td>
              <td><span className={`chip ${r.status === "ISSUED" ? "ok" : "bad"}`}>{t(`rc.status_${r.status}`)}</span></td>
              <td className="ctrl"><button className="btn" onClick={() => setOpen(r)}>{t("rc.view")}</button><PrintButton form="receipt" id={r.id} compact />
                {r.status === "ISSUED" && ["REVENUE_OFFICER", "ADMIN"].includes(role) && <button className="btn" onClick={() => setCancelling({ id: r.id, reason: "" })}>{t("rc.cancel")}</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {role !== "REVENUE_OFFICER" && <SharingReport />}
    </section>
  );
}

/** Revenue sharing with the governorates (REVENUE_SHARING rule, by revenue code). */
function SharingReport() {
  const { t, money, name } = useI18n();
  const rep = useAsync(() => get<any[]>("/api/receipts/sharing"), []);
  if (!rep.data) return null;
  return (
    <div className="panel stack no-print" data-testid="sharing">
      <div className="row-between"><div className="eyebrow">{t("rc.sharing_title")}</div><span className="chip syria">{t("sy.badge")}</span></div>
      <p className="small muted">{t("rc.sharing_help")}</p>
      <div className="tbl"><table>
        <thead><tr><th>{t("rc.governorate")}</th><th>{t("rc.code")}</th><th className="n">{t("rc.count")}</th><th className="n">{t("rc.collected")}</th><th className="n">{t("rc.central")}</th><th className="n">{t("rc.gov_share")}</th></tr></thead>
        <tbody>{rep.data.map(r => (
          <tr key={`${r.governorate}-${r.revenue_code}`}><td>{r.governorate ? t(`gov.${r.governorate}`) : "—"}</td><td><span className="mono">{r.revenue_code}</span> · {name(r)}</td><td className="n">{r.receipts}</td>
            <td className="n">{money(r.collected)}</td><td className="n">{money(r.central)}</td><td className="n"><b>{money(r.governorate_share)}</b></td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

/* ---------------- Citizen's Budget Helpdesk (staff) ---------------- */
export function HelpdeskPage({ canAnswer }: { canAnswer: boolean }) {
  const { t, date } = useI18n();
  const [status, setStatus] = useState("OPEN");
  const list = useAsync(() => get<any[]>(`/api/helpdesk/tickets${status ? "?status=" + status : ""}`), [status]);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const answer = async (id: number) => {
    setError(null);
    try { await post(`/api/helpdesk/tickets/${id}/answer`, { answer: answers[id] ?? "" }); list.reload(); } catch (err) { setError(err); }
  };
  return (
    <section className="view">
      <h1>{t("hd.title")}</h1>
      <p className="muted">{t("hd.help")}</p>
      <OfflineSync />
      <div className="ctrl">
        <select aria-label={t("pay.status")} value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">{t("pay.all")}</option>{["OPEN", "ANSWERED"].map(s => <option key={s} value={s}>{t(`hd.status_${s}`)}</option>)}
        </select>
      </div>
      <ErrorNote error={error || list.error} />
      {list.loading && !list.data ? <Loading /> : !(list.data ?? []).length ? <p className="muted">{t("common.none")}</p> : (
        <div className="stack">
          {(list.data ?? []).map(q => (
            <article key={q.id} className="panel stack">
              <div className="row-between">
                <div><b className="mono">{q.ref}</b> · {t(`hd.cat_${q.category}`)} · <span className="chip quiet">{q.lang}</span></div>
                <span className={`chip ${q.status !== "OPEN" ? "ok" : q.overdue ? "bad" : "warn"}`}>{q.status === "OPEN" ? (q.overdue ? t("hd.overdue") : t("hd.due", { date: date(q.due_at) })) : t(`hd.status_${q.status}`)}</span>
              </div>
              <p lang={q.lang} dir={q.lang === "ar" ? "rtl" : "ltr"}>{q.question}</p>
              {q.answer && <div className="note ok"><b>{t("hd.answer")}:</b> {q.answer}<div className="small muted">{q.answered_by} · {date(q.answered_at)}</div></div>}
              {q.status === "OPEN" && canAnswer && <>
                <Field label={t("hd.answer")}><textarea value={answers[q.id] ?? ""} onChange={e => setAnswers({ ...answers, [q.id]: e.target.value })} /></Field>
                <div className="ctrl"><button className="btn primary" onClick={() => answer(q.id)}>{t("hd.send")}</button></div>
              </>}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

