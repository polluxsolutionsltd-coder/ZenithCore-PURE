import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, StatusChip, go, useAsync } from "../components/common";
import { outbox, sendOrQueue } from "../offline";

export function DocumentList({ scope }: { scope: "inbox" | "all" }) {
  const { t, money, date, name } = useI18n();
  const { data, error, loading } = useAsync(() => get<any[]>(`/api/documents?scope=${scope}`), [scope]);
  return (
    <section className="view">
      <h1>{t(scope === "inbox" ? "nav.inbox" : "nav.requests")}</h1>
      <ErrorNote error={error} />
      {loading ? <Loading /> : !data?.length ? <p className="muted">{t("common.none")}</p> : (
        <div className="tbl">
          <table>
            <thead><tr><th>{t("field.ref")}</th><th>{t("field.unit")}</th><th>{t("field.supplier")}</th><th className="n">{t("field.amount")}</th><th>{t("field.status")}</th><th>{t("field.updated")}</th></tr></thead>
            <tbody>
              {data.map(d => (
                <tr key={d.id} className="clickable" onClick={() => go(`/documents/${d.id}`)}>
                  <td className="mono"><a href={`#/documents/${d.id}`}>{d.ref}</a></td>
                  <td>{name(d, "unit_")}</td>
                  <td>{d.supplier_name}</td>
                  <td className="n">{money(d.amount)}</td>
                  <td><StatusChip status={d.status} /></td>
                  <td>{date(d.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function NewDocument({ commitmentId }: { commitmentId?: number }) {
  const { t, money, name } = useI18n();
  const lines = useAsync(() => get<any[]>("/api/budget-lines"), []);
  const k = useAsync(() => commitmentId ? get<any>(`/api/commitments/${commitmentId}`) : Promise.resolve(null), [commitmentId]);
  const [f, setF] = useState({ budgetLineId: "", supplierName: "", supplierIban: "", description: "", amount: "", paymentMethod: "EFT" });
  const [error, setError] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const line = lines.data?.find(l => l.id === f.budgetLineId);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const body = commitmentId ? { commitmentId, description: f.description, amount: Number(f.amount), paymentMethod: f.paymentMethod } : { ...f, amount: Number(f.amount) };
      const r = await sendOrQueue("document", "/api/documents", body);
      if (r) go(`/documents/${r.id}`);
      else { setQueued(true); setF({ budgetLineId: f.budgetLineId, supplierName: "", supplierIban: "", description: "", amount: "", paymentMethod: "EFT" }); }
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <section className="view narrow">
      <h1>{t("doc.new_title")}</h1>
      <form className="form panel" onSubmit={save}>
        {commitmentId ? (!k.data ? <><ErrorNote error={k.error} />{!k.error && <Loading />}</> : (
          <div className="panel stack" data-testid="draw-commitment">
            <div className="eyebrow">{t("cm.drawing_on")}</div>
            <div><b className="mono">{k.data.ref}</b> · {k.data.supplier_name}</div>
            <div className="small muted"><span className="mono">{k.data.budget_line_id}</span> · {name({ name_en: k.data.line_en, name_ar: k.data.line_ar, name_fr: k.data.line_fr })}</div>
            <div className="kpis">
              <div><b>{money(k.data.amount, k.data.currency)}</b><span>{t("cm.amount")}</span></div>
              <div><b>{money(k.data.drawn, k.data.currency)}</b><span>{t("cm.drawn")}</span></div>
              <div><b>{money(k.data.remaining, k.data.currency)}</b><span>{t("cm.remaining")}</span></div>
            </div>
            <p className="small muted">{t("cm.drawing_help")}</p>
          </div>)) : <>
        <Field label={t("field.line")}>
          <select value={f.budgetLineId} onChange={set("budgetLineId")} required>
            <option value="" />
            {lines.data?.map(l => <option key={l.id} value={l.id}>{l.id} · {name(l)}</option>)}
          </select>
        </Field>
        {line && (
          <div className="kpis">
            <div><b>{money(line.allotment)}</b><span>{t("field.allotment")}</span></div>
            <div><b>{money(line.reserved)}</b><span>{t("field.reserved")}</span></div>
            <div><b>{money(line.available)}</b><span>{t("field.available")}</span></div>
          </div>
        )}
        <Field label={t("field.supplier")}><input value={f.supplierName} onChange={set("supplierName")} required /></Field>
        <Field label={t("field.iban")}><input value={f.supplierIban} onChange={set("supplierIban")} required dir="ltr" className="mono" /></Field>
        </>}
        <Field label={t("field.description")}><textarea value={f.description} onChange={set("description")} required rows={2} /></Field>
        <Field label={t("field.amount")}><input type="number" min="1" step="1" value={f.amount} onChange={set("amount")} required dir="ltr" /></Field>
        <Field label={t("ap.method")} hint={t("ap.method_hint")}><select value={f.paymentMethod} onChange={set("paymentMethod")}>
          {["EFT", "CHEQUE", "CASH"].map(m => <option key={m} value={m}>{t(`ap.m_${m}`)}</option>)}</select></Field>
        {queued && <div className="note warn" role="status">{t("offline.queued")} ({t("offline.waiting", { n: outbox().length })})</div>}
        <ErrorNote error={error} />
        <div className="ctrl"><button className="btn primary" disabled={busy}>{t("doc.create")}</button></div>
      </form>
    </section>
  );
}
