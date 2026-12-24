import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { get, post, session } from "./api";
import { I18nProvider } from "./i18n";
import { Shell, Me } from "./components/Shell";
import { Loading } from "./components/common";
import { Login } from "./pages/Login";
import { DocumentList, NewDocument } from "./pages/Documents";
import { DocumentDetail } from "./pages/DocumentDetail";
import { Dashboard, RulesPage } from "./pages/Admin";
import { IntegrationPage, PaymentsPage, ReconciliationPage } from "./pages/Treasury";
import { AuditWorkspace, ChangePassword, DelegationsPage, ReportsPage, UsersPage } from "./pages/Governance";
import { HelpdeskPage, ReceiptsPage } from "./pages/Services";
import { PayrollPage } from "./pages/Payroll";
import { PensionsPage } from "./pages/Pensions";
import { DebtPage } from "./pages/Debt";
import { RevenuePage } from "./pages/Revenue";
import { PublicPortal } from "./pages/Public";
import { DataLoadPage, VirementsPage } from "./pages/Syria";
import { BudgetPrepPage, SubmissionPage, MtefReportPage } from "./pages/BudgetPrep";
import { GfsPage } from "./pages/GFS";
import { LedgerPage } from "./pages/Ledger";
import { ReleasesPage } from "./pages/Releases";
import { BudgetMorePage } from "./pages/BudgetMore";
import { HRPage } from "./pages/HR";
import { ProcurementPage } from "./pages/Procurement";
import { PayablesPage } from "./pages/Payables";
import { SupplierPortalPage } from "./pages/SupplierPortal";
import { CashPage } from "./pages/Cash";
import { AccountingPage } from "./pages/Accounting";
import { FiscalPage } from "./pages/Fiscal";
import { ContractPage, ContractsPage } from "./pages/Contracts";
import { HelpPage } from "./pages/Help";
import { StoresRoute } from "./pages/Stores";
import { AssetsPage } from "./pages/Assets";
import { StatementsPage } from "./pages/Statements";
import { MigrationPage } from "./pages/Migration";
import { EnrolMfa, SecurityPage } from "./pages/Security";
import { EdmPage, ServiceDeskPage, SystemPage } from "./pages/System";
import { PortalPage } from "./pages/Portal";
import { purgeOffline, registerServiceWorker, setOfflineUser, syncOutbox } from "./offline";

function useRoute() {
  const read = () => window.location.hash.replace(/^#/, "") || "/inbox";
  const [route, setRoute] = useState(read());
  useEffect(() => {
    const h = () => setRoute(read());
    window.addEventListener("hashchange", h);
    return () => window.removeEventListener("hashchange", h);
  }, []);
  return route;
}

/** Returning from the government sign-in: the session token arrives in the address fragment (GS 1.5.3). */
function takeSsoReturn(): string | null {
  const h = window.location.hash;
  const m = /^#sso=([^&]+)(&enrol=1)?$/.exec(h), e = /^#sso_error=([a-z_.]+)$/.exec(h);
  if (!m && !e) return null;
  history.replaceState(null, "", window.location.pathname + "#/inbox");
  if (m) { session.token = decodeURIComponent(m[1]); session.mustChange = false; session.mustEnroll = !!m[2]; return null; }
  return e![1];
}
const ssoNotice = takeSsoReturn();

function App() {
  const route = useRoute();
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(true);
  const [notice, setNotice] = useState<string | null>(ssoNotice);

  const loadMe = () => {
    if (!session.token) { setMe(null); setChecking(false); return; }
    // a read-only role (RFP 2.1.7) sees the screens of the role it reads as
    get<Me>("/api/me").then(async m => {
      // the encrypted offline store belongs to the signed-in user (RFP 2.18.4)
      await setOfflineUser(m).catch(() => undefined);
      setMe(m.read_as ? { ...m, real_role: m.role, role: m.read_as } : m);
      syncOutbox();
    }).catch(() => setMe(null)).finally(() => setChecking(false));
  };
  useEffect(() => {
    loadMe();
    const out = (e: Event) => {
      const code = (e as CustomEvent).detail;
      if (code === "auth.session_idle" || code === "auth.session_ended") setNotice(code);
      setMe(null);
    };
    window.addEventListener("zc:logout", out);
    return () => window.removeEventListener("zc:logout", out);
  }, []);

  // automatic sign-out after the inactivity time set by the Ministry (SECURITY.idleMinutes); the server enforces it too
  useEffect(() => {
    if (!me) return;
    let last = Date.now(), limit = 0;
    get("/api/config").then(c => { limit = (c?.idleMinutes ?? 0) * 60_000; }).catch(() => undefined);
    const seen = () => { last = Date.now(); };
    const evs = ["pointerdown", "keydown", "wheel", "touchstart"];
    evs.forEach(e => window.addEventListener(e, seen, { passive: true }));
    const timer = setInterval(() => {
      if (limit > 0 && Date.now() - last > limit) {
        post("/api/auth/logout").catch(() => undefined);
        purgeOffline(); session.token = null; setNotice("auth.session_idle"); setMe(null);
      }
    }, 20_000);
    return () => { evs.forEach(e => window.removeEventListener(e, seen)); clearInterval(timer); };
  }, [me]);

  if (route.split("?")[0] === "/public") return <PublicPortal />;
  if (checking) return <Loading />;
  if (!me) return <Login onLogin={() => { setNotice(null); loadMe(); }} notice={notice} />;
  if (session.mustEnroll) return <Shell me={me} route={route} onLogout={() => { session.mustEnroll = false; session.token = null; setMe(null); }}><EnrolMfa onDone={() => { session.mustEnroll = false; loadMe(); window.location.hash = "/inbox"; }} /></Shell>;
  if (session.mustChange) return <Shell me={me} route={route} onLogout={() => { session.mustChange = false; session.token = null; setMe(null); }}><ChangePassword onDone={() => { session.mustChange = false; loadMe(); }} /></Shell>;

  const logout = async () => {
    // the session ends on the server too; after a government sign-in, the provider's session ends as well (single logout)
    const r = await post("/api/auth/logout").catch(() => null);
    purgeOffline(); session.token = null; session.mustChange = false; session.mustEnroll = false; setMe(null); window.location.hash = "/inbox";
    if (r?.ssoLogout) window.location.href = r.ssoLogout;
  };
  const docMatch = /^\/documents\/(\d+)$/.exec(route);
  const subMatch = /^\/budget-prep\/(\d+)$/.exec(route);
  const mtefMatch = /^\/budget-prep\/mtef\/(\d+)$/.exec(route);
  const gfsMatch = /^\/gfs(?:\/(statement|economic|functional|matrix|bridge))?$/.exec(route);
  const drawMatch = /^\/documents\/new\/commitment\/(\d+)$/.exec(route);
  const assetMatch = /^\/assets(?:\/(register|capitalise|depreciation|transactions|reports|templates|stores))?(?:\/([a-z]+))?$/.exec(route);
  const storesMatch = /^\/stores(?:\/([a-z]+))?$/.exec(route);
  const fsMatch = /^\/statements(?:\/(cash|budget|notes|yearend))?$/.exec(route);
  const contractMatch = /^\/contracts\/(\d+)$/.exec(route);
  const procMatch = /^\/procurement(?:\/(procurements|requisitions|commitments|freezes|suppliers))?$/.exec(route);
  const apMatch = /^\/payables(?:\/([a-z]+))?$/.exec(route);
  const cashMatch = /^\/cash(?:\/([a-z]+))?$/.exec(route);
  const accMatch = /^\/accounting(?:\/([a-z]+))?$/.exec(route);
  const fiscalMatch = /^\/fiscal(?:\/([a-z]+))?$/.exec(route);
  const sysMatch = /^\/system(?:\/([a-z]+))?$/.exec(route);
  let page: React.ReactNode;
  if ((route === "/inbox" || route === "/portal") && me.role === "EMPLOYEE") page = <PortalPage me={me} />;
  else if (me.role === "SUPPLIER") page = <SupplierPortalPage />; // the claims portal is all a supplier's account reaches
  else if (route === "/inbox" && me.read_paths) page = <DebtPage role={me.role} />;
  else if (route === "/inbox" && me.real_role) page = <Dashboard />;
  else if (route === "/inbox" && me.role === "BUDGET_DIRECTOR") page = <BudgetPrepPage role={me.role} />;
  else if (route === "/inbox" && me.role === "ACCOUNTANT") page = <LedgerPage role={me.role} />;
  else if (route === "/inbox" && me.role === "PROCUREMENT_OFFICER") page = <ProcurementPage role={me.role} />;
  else if (route === "/inbox" && me.role === "STORES_OFFICER") page = <AssetsPage role={me.role} />;
  else if (route === "/inbox" && me.role === "PENSION_OFFICER") page = <PensionsPage role={me.role} />;
  else if (route === "/inbox" && me.role === "DEBT_OFFICER") page = <DebtPage role={me.role} />;
  else if (assetMatch) page = <AssetsPage key={route} role={me.role} tab={assetMatch[1] as any} sub={assetMatch[2]} />;
  else if (storesMatch) page = <StoresRoute key={route} role={me.role} tab={storesMatch[1]} />;
  else if (fsMatch) page = <StatementsPage key={route} role={me.role} tab={fsMatch[1] as any} />;
  else if (route === "/contracts") page = <ContractsPage role={me.role} />;
  else if (contractMatch) page = <ContractPage key={route} id={Number(contractMatch[1])} role={me.role} />;
  else if (procMatch) page = <ProcurementPage key={route} role={me.role} tab={procMatch[1] as any} />;
  else if (cashMatch) page = <CashPage key={route} role={me.role} tab={cashMatch[1]} />;
  else if (accMatch) page = <AccountingPage key={route} role={me.role} tab={accMatch[1]} />;
  else if (fiscalMatch) page = <FiscalPage key={route} role={me.role} tab={fiscalMatch[1]} />;
  else if (apMatch) page = <PayablesPage key={route} role={me.real_role === "SUPER_USER" ? "SUPER_USER" : me.role} tab={apMatch[1]} />;
  else if (drawMatch) page = <NewDocument key={route} commitmentId={Number(drawMatch[1])} />;
  else if (route === "/ledger") page = <LedgerPage role={me.role} />;
  else if (route === "/releases") page = <ReleasesPage role={me.role} />;
  else if (route === "/budget") page = <BudgetMorePage role={me.role} />;
  else if (route === "/hr") page = <HRPage role={me.role} orgId={me.org_id} />;
  else if (route === "/inbox") page = <DocumentList scope="inbox" />;
  else if (route === "/documents") page = <DocumentList scope="all" />;
  else if (route === "/documents/new") page = <NewDocument />;
  else if (docMatch) page = <DocumentDetail id={Number(docMatch[1])} role={me.role} />;
  else if (route === "/dashboard") page = <Dashboard />;
  else if (route === "/audit") page = <AuditWorkspace />;
  else if (route === "/reports") page = <ReportsPage role={me.role} />;
  else if (route === "/delegations") page = <DelegationsPage me={me} />;
  else if (route === "/users") page = <UsersPage canEdit={me.role === "ADMIN"} />;
  else if (route === "/receipts") page = <ReceiptsPage role={me.role} />;
  else if (route === "/helpdesk") page = <HelpdeskPage canAnswer={me.role === "HELPDESK"} />;
  else if (route === "/payroll") page = <PayrollPage role={me.role} orgId={me.org_id} />;
  else if (route === "/pensions") page = <PensionsPage role={me.role} />;
  else if (route === "/debt") page = <DebtPage role={me.role} />;
  else if (route === "/revenue") page = <RevenuePage role={me.role} />;
  else if (route === "/password") page = <ChangePassword onDone={() => { window.location.hash = "/inbox"; }} />;
  else if (route === "/virements") page = <VirementsPage role={me.role} />;
  else if (route === "/budget-prep") page = <BudgetPrepPage role={me.role} />;
  else if (subMatch) page = <SubmissionPage id={Number(subMatch[1])} role={me.role} />;
  else if (mtefMatch) page = <MtefReportPage id={Number(mtefMatch[1])} />;
  else if (gfsMatch) page = <GfsPage role={me.role} tab={(gfsMatch[1] as any) ?? undefined} />;
  else if (route === "/data-load") page = <DataLoadPage />;
  else if (route === "/security") page = <SecurityPage role={me.role} />;
  else if (sysMatch) page = <SystemPage key={route} role={me.role} tab={sysMatch[1]} />;
  else if (route === "/servicedesk") page = <ServiceDeskPage role={me.role} />;
  else if (route === "/edm") page = <EdmPage canAdd={me.role !== "AUDITOR" && !me.real_role} />;
  else if (route === "/help") page = <HelpPage role={me.role} />;
  else if (route === "/migration") page = <MigrationPage role={me.role} />;
  else if (route === "/rules") page = <RulesPage canEdit={me.role === "ADMIN"} />;
  else if (route === "/payments") page = <PaymentsPage />;
  else if (route === "/reconciliation") page = <ReconciliationPage canEdit={["TREASURY_HQ", "ADMIN"].includes(me.role)} />;
  else if (route === "/integration") page = <IntegrationPage canRetry={["TREASURY_HQ", "ADMIN"].includes(me.role)} canRotate={me.role === "ADMIN"} />;
  else page = <DocumentList scope="inbox" />;

  return <Shell me={me} route={route} onLogout={logout}>{page}</Shell>;
}

registerServiceWorker();
createRoot(document.getElementById("root")!).render(<I18nProvider><App /></I18nProvider>);
