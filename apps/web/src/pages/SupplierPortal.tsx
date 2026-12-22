/*
 * FP 4.2.1 – the supplier claims portal: a supplier's own user sees its purchase orders and general
 * expense requisitions, lodges invoices against them, and follows each claim to payment.
 */
import React from "react";
import { get } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Loading, useAsync } from "../components/common";
import { InvoiceForm } from "./Payables";

export function SupplierPortalPage() {
  const { t, money, day, name } = useI18n();
  const orders = useAsync(() => get<any>("/api/portal/orders"), []);
  const invoices = useAsync(() => get<any[]>("/api/invoices"), []);
  const s = orders.data?.supplier;
  const hist = useAsync(() => s ? get<any>(`/api/suppliers/${s.id}/history`) : Promise.resolve(null), [s?.id]);
  return (
    <section className="view">
      <h1>{t("sp.title")}</h1>
      <p className="muted">{t("sp.help")}</p>
      {s && <p><b>{s.name}</b> <span className="mono small">{s.ref}</span> · <span className="mono small" dir="ltr">{s.iban}</span></p>}
      <ErrorNote error={orders.error || invoices.error} />
      <div className="eyebrow">{t("sp.orders")}</div>
      {!orders.data ? <Loading /> : !orders.data.orders.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="portal-orders">
        <thead><tr><th>{t("ap.order")}</th><th>{t("field.description")}</th><th>{t("fz.unit")}</th><th className="n">{t("cm.amount")}</th><th className="n">{t("ap.invoiced")}</th><th className="n">{t("sp.open")}</th></tr></thead>
        <tbody>{orders.data.orders.map((o: any) => <tr key={o.ref}><td className="mono">{o.ref}</td><td>{o.description}</td><td>{name({ name_en: o.unit_en, name_ar: o.unit_ar, name_fr: o.unit_fr })}</td>
          <td className="n">{money(o.amount, o.currency)}</td><td className="n">{money(o.invoiced, o.currency)}</td><td className="n"><b>{money(o.open, o.currency)}</b></td></tr>)}</tbody></table></div>}
      {orders.data && orders.data.orders.length > 0 && <InvoiceForm portal orders={orders.data.orders} onDone={() => { invoices.reload(); orders.reload(); }} />}
      <div className="eyebrow">{t("sp.claims")}</div>
      {!invoices.data ? <Loading /> : !invoices.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="portal-claims">
        <thead><tr><th>{t("ap.invoice")}</th><th>{t("ap.order")}</th><th className="n">{t("field.amount")}</th><th className="n">{t("ap.net")}</th><th>{t("field.status")}</th></tr></thead>
        <tbody>{invoices.data.map(i => <tr key={i.id}><td><b className="mono">{i.invoice_no}</b><div className="small muted">{day(i.invoice_date)} · {t("ap.due")} {day(i.due_date)}</div></td>
          <td className="mono small">{i.po_ref ?? i.requisition_ref}</td><td className="n">{money(i.amount, i.currency)}</td><td className="n">{money(i.net, i.currency)}</td>
          <td><span className={`chip ${i.status === "REGISTERED" ? "ok" : i.status === "REJECTED" ? "bad" : "warn"}`}>{t(`ap.inv_${i.status}`)}</span>
            {i.payment_order_status === "SETTLED" && <> <span className="chip ok">{t("sp.paid")}</span></>}{i.reject_reason && <div className="small muted">{i.reject_reason}</div>}</td></tr>)}</tbody></table></div>}
      {hist.data && <><div className="eyebrow">{t("ap.history")}</div>
        <ul className="small">{hist.data.years.map((y: any) => <li key={y.year}>{y.year}: {t("sp.year_line", { orders: y.orders, invoices: y.invoices, paid: money(y.paid) })}</li>)}</ul></>}
    </section>
  );
}
