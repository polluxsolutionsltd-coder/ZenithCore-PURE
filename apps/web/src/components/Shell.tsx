import { systemTabs } from "../pages/System";
import { payablesTabs } from "../pages/Payables";
import { cashTabs } from "../pages/Cash";
import { accountingTabs } from "../pages/Accounting";
import React, { useEffect, useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { Lang } from "../i18n/messages";
import { onOutboxChange, outbox, showingSavedCopy, syncOutbox } from "../offline";
import { Brand } from "./Brand";
import { FindReplace } from "./FindReplace";

function Outbox() {
  const { t } = useI18n();
  const [n, setN] = useState(outbox().length);
  useEffect(() => onOutboxChange(() => setN(outbox().length)), []);
  if (!n) return null;
  return <button className="btn outbox" onClick={() => syncOutbox()} title={t("offline.sync_now")}>⇅ {t("offline.waiting", { n })}</button>;
}

export interface Me { id: number; username: string; role: string; org_id?: string; employee_no?: string | null; is_manager?: boolean; full_name_en: string; full_name_ar: string; org_en: string; org_ar: string; org_fr: string;
  /** read-only roles (RFP 2.1.7): the role signed in with, and for a development partner the screens open to them */
  real_role?: string; read_as?: string | null; read_paths?: string[] | null; read_only?: boolean; user_group?: string | null; group_en?: string; group_ar?: string; group_fr?: string }
/** The screens a development partner may open: externally financed projects, public debt and fiscal reports. */
const PARTNER_ROUTES = ["/debt", "/gfs", "/statements", "/reports", "/budget-prep", "/help"];

function Notifications({ role }: { role: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const load = () => get("/api/notifications").then(setItems).catch(() => undefined);
  useEffect(() => { load(); const h = setInterval(load, 15000); return () => clearInterval(h); }, []);
  const unread = items.filter(n => !n.read).length;
  const openDoc = async (n: any) => {
    await post(`/api/notifications/${n.id}/read`).catch(() => undefined);
    setOpen(false); load();
    if (n.document_id) window.location.hash = `/documents/${n.document_id}`;
    else if (String(n.key).startsWith("virement.")) window.location.hash = "/virements";
    else if (String(n.key).startsWith("budgetprep.") || String(n.key).startsWith("mtef.")) window.location.hash = "/budget-prep";
    else if (String(n.key).startsWith("ledger.")) window.location.hash = "/ledger";
    else if (String(n.key).startsWith("regional.")) window.location.hash = "/accounting/regional";
    else if (String(n.key).startsWith("release.")) window.location.hash = "/releases";
    else if (String(n.key).startsWith("funds.") || String(n.key).startsWith("apportion.")) window.location.hash = "/budget";
    else if (String(n.key).startsWith("portal.") || (String(n.key).startsWith("hr.") && role === "EMPLOYEE")) window.location.hash = "/portal";
    else if (String(n.key).startsWith("hr.")) window.location.hash = "/hr";
    else if (String(n.key).startsWith("proc.")) window.location.hash = "/procurement";
    else if (String(n.key).startsWith("req.")) window.location.hash = "/procurement/requisitions";
    else if (String(n.key).startsWith("inv.")) window.location.hash = role === "SUPPLIER" ? "/supplier" : "/payables/invoices";
    else if (String(n.key).startsWith("inc.")) window.location.hash = "/payables/increases";
    else if (["po.cheque", "cash.released", "pay.frozen"].includes(String(n.key))) window.location.hash = "/payables";
    else if (String(n.key) === "commit.frozen") window.location.hash = "/procurement/freezes";
    else if (String(n.key).startsWith("asset.")) window.location.hash = "/assets";
    else if (String(n.key).startsWith("stock.")) window.location.hash = "/stores/docs";
    else if (String(n.key).startsWith("commit.")) window.location.hash = "/procurement/commitments";
    else if (String(n.key).startsWith("contract.")) window.location.hash = n.params?.contractId ? `/contracts/${n.params.contractId}` : "/contracts";
  };
  return (
    <div className="notif">
      <button className="btn ghost" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={unread > 0 ? `${t("notif.title")} ${unread}` : t("notif.title")}>
        <span aria-hidden="true">🔔</span>{unread > 0 && <span className="badge">{unread}</span>}
      </button>
      {open && (
        <div className="notif-panel" role="dialog" aria-label={t("notif.title")}>
          <div className="eyebrow">{t("notif.title")}</div>
          {items.length === 0 && <p className="muted">{t("notif.empty")}</p>}
          {items.map(n => (
            <button key={n.id} className={`notif-item ${n.read ? "" : "unread"}`} onClick={() => openDoc(n)}>
              {t(`notif.${n.key}`, n.params)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Shell({ me, route, onLogout, children }: { me: Me; route: string; onLogout: () => void; children: React.ReactNode }) {
  const { t, lang, setLang, name } = useI18n();
  const [build, setBuild] = useState<string | null>(null);
  useEffect(() => { get<any>("/api/health").then(h => setBuild(h.build ?? null)).catch(() => undefined); }, []);
  const links: [string, string, boolean][] = [
    ["/inbox", "nav.inbox", ["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER", "REGIONAL_TREASURY", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/documents", "nav.requests", ["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER", "REGIONAL_TREASURY", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/documents/new", "nav.new", me.role === "SPENDING_UNIT"],
    ["/procurement", "nav.procurement", ["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER", "PROCUREMENT_OFFICER", "TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/contracts", "nav.contracts", ["SPENDING_UNIT", "MINISTRY_APPROVER", "FIN_CONTROLLER", "PROCUREMENT_OFFICER", "TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/assets", "nav.assets", ["STORES_OFFICER", "MINISTRY_APPROVER", "ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN"].includes(me.role)],
    ["/stores", "nav.stores", ["STORES_OFFICER", "MINISTRY_APPROVER", "ACCOUNTANT", "TREASURY_HQ", "AUDITOR", "ADMIN", "PROCUREMENT_OFFICER", "FIN_CONTROLLER", "SPENDING_UNIT"].includes(me.role)],
    ["/statements", "nav.statements", ["ACCOUNTANT", "TREASURY_HQ", "BUDGET_DIRECTOR", "AUDITOR", "ADMIN"].includes(me.role)],
    ["/gfs", "nav.gfs", ["ACCOUNTANT", "TREASURY_HQ", "BUDGET_DIRECTOR", "AUDITOR", "ADMIN"].includes(me.role)],
    ["/ledger", "nav.ledger", ["ACCOUNTANT", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/accounting", "nav.accounting", accountingTabs(me.role).length > 0],
    ["/fiscal", "nav.fiscal", ["TREASURY_HQ", "BUDGET_DIRECTOR", "ACCOUNTANT", "AUDITOR", "ADMIN", "TOP_MANAGEMENT", "REVENUE_OFFICER", "MINISTRY_APPROVER", "FIN_CONTROLLER", "SPENDING_UNIT", "DEBT_OFFICER", "PROCUREMENT_OFFICER", "HR_OFFICER", "PENSION_OFFICER", "STORES_OFFICER"].includes(me.role)],
    ["/hr", "nav.hr", ["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/releases", "nav.releases", ["BUDGET_DIRECTOR", "TREASURY_HQ", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/budget", "nav.budget", ["BUDGET_DIRECTOR", "TREASURY_HQ", "MINISTRY_APPROVER", "ADMIN", "AUDITOR", "SPENDING_UNIT"].includes(me.role)],
    ["/budget-prep", "nav.budget_prep", ["BUDGET_DIRECTOR", "MINISTRY_APPROVER", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/virements", "nav.virements", ["SPENDING_UNIT", "MINISTRY_APPROVER", "BUDGET_DIRECTOR", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/payments", "nav.payments", ["TREASURY_HQ", "REGIONAL_TREASURY", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/cash", "nav.cash", cashTabs(me.role).length > 0],
    ["/payables", "nav.payables", payablesTabs(me.real_role === "SUPER_USER" ? "SUPER_USER" : me.role).length > 0],
    ["/reconciliation", "nav.reconciliation", ["TREASURY_HQ", "REGIONAL_TREASURY", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/integration", "nav.integration", ["TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/receipts", "nav.receipts", ["REVENUE_OFFICER", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/revenue", "nav.revenue", ["REVENUE_OFFICER", "TREASURY_HQ", "BUDGET_DIRECTOR", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/payroll", "nav.payroll", ["HR_OFFICER", "TREASURY_HQ", "ADMIN", "AUDITOR", "BUDGET_DIRECTOR", "MINISTRY_APPROVER"].includes(me.role)],
    ["/debt", "nav.debt", ["DEBT_OFFICER", "TREASURY_HQ", "BUDGET_DIRECTOR", "ACCOUNTANT", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/pensions", "nav.pensions", ["PENSION_OFFICER", "HR_OFFICER", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/helpdesk", "nav.helpdesk", ["HELPDESK", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/servicedesk", "nav.servicedesk", !["EMPLOYEE", "SUPPLIER"].includes(me.role)],
    ["/edm", "nav.edm", ["ADMIN", "AUDITOR", "TREASURY_HQ", "BUDGET_DIRECTOR", "ACCOUNTANT", "TOP_MANAGEMENT", "MINISTRY_APPROVER", "SPENDING_UNIT", "FIN_CONTROLLER", "REGIONAL_TREASURY", "PROCUREMENT_OFFICER", "REVENUE_OFFICER", "STORES_OFFICER", "HR_OFFICER", "DEBT_OFFICER"].includes(me.real_role ?? me.role) || me.role === "AUDITOR"],
    ["/system", "nav.system", systemTabs(me.role).length > 0],
    ["/reports", "nav.reports", !["HELPDESK", "REVENUE_OFFICER", "HR_OFFICER", "PENSION_OFFICER", "DEBT_OFFICER", "EMPLOYEE", "SUPPLIER"].includes(me.role)],
    ["/portal", "nav.portal", me.role === "EMPLOYEE"],
    ["/supplier", "nav.supplier_portal", me.role === "SUPPLIER"],
    ["/dashboard", "nav.dashboard", !["EMPLOYEE", "SUPPLIER"].includes(me.role)],
    ["/help", "nav.help", true],
    ["/audit", "nav.audit", ["AUDITOR", "ADMIN"].includes(me.role)],
    ["/delegations", "nav.delegations", ["MINISTRY_APPROVER", "FIN_CONTROLLER", "REGIONAL_TREASURY", "TREASURY_HQ", "ADMIN", "AUDITOR"].includes(me.role)],
    ["/users", "nav.users", ["ADMIN", "AUDITOR"].includes(me.role)],
    ["/rules", "nav.rules", ["ADMIN", "AUDITOR"].includes(me.role)],
    ["/data-load", "nav.data_load", me.role === "ADMIN"],
    ["/migration", "nav.migration", ["ADMIN", "AUDITOR"].includes(me.role)],
  ];
  const [online, setOnline] = useState(navigator.onLine);
  // sign-out deletes what the device keeps (RFP 2.18.4): say so first if items are still queued
  const [leaving, setLeaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(showingSavedCopy());
  useEffect(() => onOutboxChange(() => setSaved(showingSavedCopy())), []);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  return (
    <div className="app">
      <a className="skip" href="#main">{t("a11y.skip")}</a>
      <header className="top">
        <div className="wrap bar">
          <a className="brand" href={me.role === "EMPLOYEE" ? "#/portal" : me.role === "SUPPLIER" ? "#/supplier" : "#/inbox"}>
            <Brand sub={t("app.edition")} />
          </a>
          <nav className="nav" aria-label="main">
            {links.filter(l => l[2] && (!me.read_paths || PARTNER_ROUTES.includes(l[0]))).map(([href, key]) => (
              <a key={href} href={`#${href}`} aria-current={route === href || (href === "/documents" && route.startsWith("/documents/") && route !== "/documents/new") || (href !== "/documents" && href.length > 1 && route.startsWith(href + "/")) ? "page" : undefined}>{t(key)}</a>
            ))}
          </nav>
          <div className="tools">
            <div className="langs" role="group" aria-label="Language">
              {(["ar", "en", "fr"] as Lang[]).map(l => (
                <button key={l} lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>{t(`lang.${l}`)}</button>
              ))}
            </div>
            <button className="btn ghost" title={t("find.shortcuts")} aria-label={t("find.button")} data-testid="find-button" onClick={() => window.dispatchEvent(new Event("zc:find"))}>{t("find.button")}</button>
            <Outbox />
            <Notifications role={me.role} />
            <div className="who">
              <b>{lang === "ar" ? me.full_name_ar : me.full_name_en}</b>
              <small>{t(`role.${me.real_role ?? me.role}`)} · {name(me, "org_")}{me.real_role && <> · <span className="chip quiet" data-testid="read-only">{t("ug.read_only")}</span></>}</small>
            </div>
            <a className="btn ghost" href="#/security">{t("nav.security")}</a>
            <button className="btn ghost" onClick={() => (outbox().length ? setLeaving(true) : onLogout())}>{t("nav.logout")}</button>
          </div>
        </div>
      </header>
      {!online && <div className="offline-banner" role="status">{t("offline.banner")}</div>}
      {saved && <div className="offline-banner" role="status" data-testid="saved-copy">{t("offline.saved_copy", { at: new Date(saved).toLocaleString() })}</div>}
      {leaving && <div className="wrap"><div className="note warn" role="alertdialog" aria-label={t("offline.logout_title")} data-testid="logout-pending">
        <p>{t("offline.logout_pending", { n: outbox().length })}</p>
        <div className="ctrl"><button className="btn" onClick={() => { setLeaving(false); syncOutbox(); }}>{t("offline.stay")}</button>
          <button className="btn danger" onClick={() => { setLeaving(false); onLogout(); }}>{t("offline.logout_anyway")}</button></div>
      </div></div>}
      <FindReplace />
      <main id="main" className="wrap main" tabIndex={-1}>{children}</main>
      <footer className="wrap foot"><img src="logo-mark.png" alt="" width={18} height={17} /> <span dir="ltr">ZenithCore FMIS 4.0{build && build !== "dev" ? ` · build ${build}` : ""}</span> · Millenium Instrumentation Ltd · <span className="chip quiet">{t("app.sample")}</span></footer>
    </div>
  );
}
