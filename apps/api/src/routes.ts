import { AppError, Router, badRequest, forbidden, send } from "./lib/http.js";
import { db, tx } from "./db/index.js";
import { demoUsers, profile } from "./modules/auth/auth.service.js";
import { listLines } from "./modules/budget/budget.service.js";
import { actOnDocument, amendDocument, createDocument, getDocument, listDocuments, submitDocument, Action } from "./modules/documents/documents.service.js";
import { listNotifications, markRead } from "./modules/notifications/notifications.service.js";
import { audit, listAudit, verifyChain } from "./modules/audit/audit.service.js";
import { exportPdf, printForm, printHistory, printSubWarrantBatch, verifyPrinted } from "./modules/print/print.service.js";
import { listRules, setRule, RULE_KEYS } from "./modules/rules/rules.service.js";
import { computeIndicators } from "./modules/indicators/indicators.service.js";
import { API_VERSION, clientFromKey, getMessage, idempotentInbound, issueToken, listClients, listMessages, rotateKey, setCertificate, summary } from "./modules/integration/gateway.service.js";
import { ingestPersonnel, payrollMatch } from "./modules/moad/moad.service.js";
import { getPaymentOrder, listPaymentOrders, pollReturns, reissuePaymentOrder, sendPaymentOrder } from "./modules/payments/payments.service.js";
import { completeReconciliation, explainLine, getReconciliation, importStatement, listBankAccounts, quarterOf } from "./modules/reconciliation/reconciliation.service.js";
import { cbsUrl } from "./modules/payments/cbs.client.js";

import { createUser, listOrgs, listUsers, login, updateUser } from "./modules/users/users.service.js";
import { accessReview, adminResetMfa, changePassword, disableMfa, enableMfa, loginSecondStep, mySecurity, newRecoveryCodes, setupMfa, signOutEverywhere } from "./modules/security/security.service.js";
import { createDelegation, listDelegations, revokeDelegation } from "./modules/delegation/delegation.service.js";
import { auditSearch, budgetExecution, exceptions, paymentsReport, toCsv } from "./modules/reports/reports.service.js";
import { cancelReceipt, issueReceipt, listReceipts, revenueSharing, revenueCodes, verifyReceipt } from "./modules/receipts/receipts.service.js";
import { answerTicket, listTickets, publicBudget, publicRateLimit, questionStatus, submitQuestion } from "./modules/helpdesk/helpdesk.service.js";
import { approveRun, calculateRun, confirmCashPaid, earningsStatement, getRun, listEmployees, employeeSummary, listRuns, listTransfers, payHistory, runEmployee, runReport, sendTransfer, transferDetail } from "./modules/payroll/payroll.service.js";
import { addStation, decideCase, employeeBiometrics, ingestEnrolment, ingestVerification, listCases, listStations, overview as biometricOverview, recentActivity as biometricActivity, recordManual, setStationActive } from "./modules/biometrics/biometrics.service.js";
import { simulateStation } from "./modules/biometrics/station.sim.js";
import * as pensions from "./modules/pensions/pensions.service.js";
import * as payMore from "./modules/payroll/payroll.more.js";
import { printPayrollReport } from "./modules/payroll/payroll.print.js";
import * as hrCases from "./modules/hr/hr.cases.js";
import { printHrDoc } from "./modules/hr/hr.docs.js";
import * as hrTalent from "./modules/hr/hr.talent.js";
import * as portal from "./modules/hr/hr.portal.js";
import * as hrLeave from "./modules/hr/hr.leave.js";
import * as att from "./modules/hr/hr.attendance.js";
import * as bioAppt from "./modules/biometrics/appointments.js";
import * as hrOrg from "./modules/hr/hr.org.js";
import * as debtReg from "./modules/debt/debt.register.js";
import * as debt from "./modules/debt/debt.service.js";
import * as debtRep from "./modules/debt/debt.reports.js";
import * as revenue from "./modules/revenue/revenue.service.js";
import * as revenueSetup from "./modules/revenue/revenue.setup.js";
import { reportList as revenueReportList, runReport as revenueReport } from "./modules/revenue/revenue.reports.js";
import * as revenueFees from "./modules/revenue/revenue.fees.js";
import * as revenueYears from "./modules/revenue/revenue.years.js";
import * as outbox from "./modules/messaging/outbox.service.js";
import { assignElement, calendar as payrollCalendar, channels as payrollChannels, createElement, createVariation, decideVariation as decidePayVariation, employeeElements, endElement, listElements, listVariations, setCalendar, setElementActive, setPayDetails, setRate } from "./modules/payroll/payroll.setup.js";
import { deepHealth, metrics } from "./modules/ops/ops.service.js";
import { decideVirement, listVirements, requestVirement } from "./modules/virements/virements.service.js";
import { verifyAllSignatures, verifyDocumentSignatures } from "./modules/esign/esign.service.js";
import { rateTable, redenomination } from "./modules/currency/currency.service.js";
import { load } from "./modules/loaders/loaders.service.js";
import { packInfo } from "./packs/index.js";
import { createPosition, decideAction, decideLeave, employee, employees, grades, listActions, listLeave, positions, requestLeave, submitAction } from "./modules/hr/hr.service.js";
import { cashPlanReport, createWarrant, decideWarrant, listWarrants, releasePosition, releaseMinistries, saveCashPlan } from "./modules/releases/releases.service.js";
import { accountEntries, addAccount, closePeriod, createVoucher, decideVoucher, deleteAccount, listAccounts, listPeriods, listVouchers, reverseVoucher, trialBalance, updateAccount } from "./modules/ledger/ledger.service.js";
import * as cal from "./modules/accounting/calendar.service.js";
import * as regional from "./modules/accounting/regional.service.js";
import * as daily from "./modules/accounting/daily.service.js";
import * as glYears from "./modules/accounting/years.service.js";
import * as fiscal from "./modules/fiscal/reports.service.js";
import * as sec from "./modules/security/sessions.service.js";
import * as sso from "./modules/security/sso.service.js";
import * as matrices from "./modules/security/matrices.service.js";
import * as templates from "./modules/messaging/templates.service.js";
import * as calendar from "./modules/users/calendar.service.js";
import * as pki from "./modules/security/pki.service.js";
import * as edm from "./modules/edm/edm.service.js";
import * as sd from "./modules/helpdesk/servicedesk.service.js";
import * as codemaps from "./modules/fiscal/codemaps.service.js";
import * as reference from "./modules/integration/reference.service.js";
import * as masking from "./modules/security/masking.service.js";
import * as analytics from "./modules/fiscal/analytics.service.js";
import * as openPortal from "./modules/fiscal/portal.service.js";
import { createCall, decide as decideSubmission, enact, getSubmission, listCalls, ministries, saveLines, submit as submitBudget, units, setFramework, approveFramework, prefillFromBaseline, mtefReport } from "./modules/budgetprep/budgetprep.service.js";
import { bridge, referenceCodes, setMapping, cashStatement as gfsStatement, economic as gfsEconomic, functional as gfsFunctional, matrix as gfsMatrix, GFS_READERS } from "./modules/gfs/gfs.service.js";
import { closeCommitment, createCommitment, decideVisa, getCommitment, listCommitments } from "./modules/commitments/commitments.service.js";
import { buildOpenApi } from "./api-docs/openapi.js";
import { acceptMilestone, closeContract, createContract, decideVariation, getContract, listAlerts, listContracts, proposeVariation, publicContracts, raisePayment, recordGuarantee, registrable, releaseGuarantee, terminateContract, cancelContract, reregisterContract } from "./modules/contracts/contracts.service.js";
import { cancelProcurement, createSupplier, decideAward, getProcurement, listProcurements, listSuppliers, openProcurement, proposeAward, recordBid, requestProcurement, setSupplierStatus } from "./modules/procurement/procurement.service.js";
import { assetRule, candidates, capitalise, decideDisposal, depreciationRuns, listAssets, registerLegacy, requestDisposal, runDepreciation } from "./modules/assets/assets.service.js";
import { adjust, createItem, issue, issueUnits, itemMoves, listItems, receive } from "./modules/assets/stores.service.js";
import * as assetSvc from "./modules/assets/assets.service.js";
import * as stores from "./modules/assets/stores.service.js";
import * as stockRep from "./modules/assets/stores.reports.js";
import * as assetTxn from "./modules/assets/assets.transactions.js";
import * as assetRep from "./modules/assets/assets.reports.js";
import { budgetStatement, cashStatement, closeYear, notes, yearEnd, years } from "./modules/statements/statements.service.js";
import { batches as migrationBatches, kinds as migrationKinds, migrate, rollbackBatch, template as migrationTemplate } from "./modules/migration/migration.service.js";
import http from "node:http";
import * as groups from "./modules/users/groups.service.js";
import * as bcCodes from "./modules/budget/codes.service.js";
import * as plan from "./modules/budget/plan.service.js";
import * as versions from "./modules/budgetprep/versions.service.js";
import * as apportion from "./modules/budget/apportion.service.js";
import * as funds from "./modules/budget/funds.service.js";
import * as reqs from "./modules/commitments/requisitions.service.js";
import * as items from "./modules/expenditure/items.service.js";
import * as inv from "./modules/expenditure/invoices.service.js";
import * as ap from "./modules/expenditure/payables.service.js";
import * as ye from "./modules/expenditure/yearend.service.js";
import * as cash from "./modules/cash/plans.service.js";
import { cashReport } from "./modules/cash/reports.service.js";
import { budgetBook } from "./modules/budget/book.js";
import * as offline from "./modules/offline/offline.service.js";
import { isExportFormat, MIME, toDocx, toHtml, toJson, toXlsx, toXml } from "./lib/export.js";

const MONITOR = ["ADMIN", "AUDITOR", "TREASURY_HQ"];
const clientIp = (req: http.IncomingMessage) =>
  (process.env.TRUST_PROXY === "1" ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "") || req.socket.remoteAddress || "?";
/** True when the caller asked for a download (?format=csv|xlsx|docx|html|xml|json|pdf). */
const wantsExport = (ctx: any) => isExportFormat(ctx.query.get("format"));
/**
 * Sends rows as JSON, or as a download in the format asked for (RFP 2.1.5): CSV, Excel, Word,
 * HTML, XML, JSON, or PDF/A-1b (printed and logged with a verification code, like any form).
 */
async function maybeCsv(ctx: any, rows: any[], name: string, columns: string[]) {
  const format = ctx.query.get("format");
  if (!isExportFormat(format)) return rows;
  const lang = ctx.query.get("lang") ?? "en";
  const user = ctx.user ? `${ctx.user.username}` : undefined;
  const meta = { name, title: ctx.query.get("title")?.slice(0, 120) || name, lang, generatedBy: user, generatedAt: new Date() };
  let body: Buffer | string;
  if (format === "csv") body = toCsv(rows, columns);
  else if (format === "xlsx") body = toXlsx(rows, columns, meta);
  else if (format === "docx") body = toDocx(rows, columns, meta);
  else if (format === "html") body = toHtml(rows, columns, meta);
  else if (format === "xml") body = toXml(rows, columns, meta);
  else if (format === "json") body = toJson(rows, columns, meta);
  else body = (await exportPdf(ctx.user!, rows, columns, { name, title: meta.title, lang, base: process.env.PUBLIC_URL ?? `http://${ctx.req.headers.host ?? "localhost"}` })).pdf;
  if (ctx.user) await audit(db(), { actor: ctx.user.username, action: "data.exported", entity: "export", entityId: name, data: { format, rows: rows.length } });
  ctx.res.writeHead(200, { "content-type": MIME[format], "content-disposition": `attachment; filename="${name}.${format}"` });
  ctx.res.end(body);
}

const ACTIONS: Action[] = ["approve", "reject", "grant_visa", "refuse_visa", "authorise"];
const id = (s: string) => { const n = Number(s); if (!Number.isInteger(n) || n <= 0) throw badRequest("request.invalid_id"); return n; };

export function buildRoutes(): Router {
  const r = new Router();

  r.get("/api/health", () => ({ ok: true, product: "ZenithCore FMIS", version: process.env.npm_package_version ?? "4.0.0-dev", build: process.env.GIT_SHA ?? "dev" }), { auth: false });

  // Auth
  r.post("/api/auth/login", async ctx => login(ctx.body.username, ctx.body.password, await sec.clientInfo(ctx.req)), { auth: false });
  r.post("/api/auth/login/second-step", async ctx => loginSecondStep(ctx.body.mfaToken, ctx.body.code, await sec.clientInfo(ctx.req)), { auth: false });
  r.post("/api/auth/logout", async ctx => {
    const method = ctx.user!.sid ? (await db().query("SELECT method FROM sessions WHERE sid = $1", [ctx.user!.sid])).rows[0]?.method : null;
    await sec.signOut(ctx.user!);
    return { ok: true, ssoLogout: method === "SSO" ? await sso.ssoLogoutUrl(ctx.req) : null };
  });
  // single sign-on (GS 1.5.3): the browser is sent to the identity provider and back; the token returns in the address fragment
  r.get("/api/auth/sso/start", async ctx => {
    const to = await sso.ssoStart(ctx.req);
    ctx.res.writeHead(302, { location: to, "cache-control": "no-store" }); ctx.res.end();
  }, { auth: false });
  r.get("/api/auth/sso/callback", async ctx => {
    let frag: string;
    try {
      const s = await sso.ssoCallback(ctx.req, ctx.query);
      frag = `sso=${encodeURIComponent(s.token)}${s.mustEnrollMfa ? "&enrol=1" : ""}`;
    } catch (e: any) { frag = `sso_error=${encodeURIComponent(e instanceof AppError ? e.code : "sso.failed")}`; }
    ctx.res.writeHead(302, { location: `/#${frag}`, "cache-control": "no-store", "referrer-policy": "no-referrer" }); ctx.res.end();
  }, { auth: false });
  r.get("/api/security/sessions", ctx => sec.listSessions(ctx.user!, { active: ctx.query.get("active") ?? undefined }));
  r.post("/api/security/sessions/:sid/end", ctx => sec.endSession(ctx.user!, ctx.params.sid));
  r.get("/api/security/workstations", ctx => sec.listWorkstations(ctx.user!));
  r.post("/api/security/workstations/:id/unlock", ctx => sec.unlockWorkstation(ctx.user!, decodeURIComponent(ctx.params.id), ctx.body?.reason));
  r.get("/api/security/trail", async ctx => {
    await sec.flushAccess();
    const q = Object.fromEntries([...ctx.query.entries()]);
    const x = await sec.trail(ctx.user!, q);
    const cols: Record<string, string[]> = { access: ["ts", "username", "role", "workstation", "ip", "function", "mode", "status", "ms"], changes: ["ts", "actor", "workstation", "ip", "function", "table_name", "row_key", "op", "before", "after"], events: ["ts", "actor", "action", "entity", "entity_id", "data"] };
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows.map((r: any) => ({ ...r, before: r.before ? JSON.stringify(r.before) : "", after: r.after ? JSON.stringify(r.after) : "", data: r.data ? JSON.stringify(r.data) : "" })), `audit-trail-${x.kind}-${x.from}-${x.to}`, cols[x.kind]) : x;
  });
  r.get("/api/me", ctx => profile(ctx.user!.id));
  r.get("/api/me/security", ctx => mySecurity(ctx.user!));
  r.post("/api/me/mfa/setup", ctx => setupMfa(ctx.user!));
  r.post("/api/me/mfa/enable", ctx => enableMfa(ctx.user!, ctx.body.code));
  r.post("/api/me/mfa/disable", ctx => disableMfa(ctx.user!, ctx.body));
  r.post("/api/me/mfa/recovery-codes", ctx => newRecoveryCodes(ctx.user!, ctx.body.code));
  r.post("/api/me/sign-out-everywhere", ctx => signOutEverywhere(ctx.user!));
  r.get("/api/security/access-review", async ctx => {
    const rv = await accessReview(ctx.user!);
    return wantsExport(ctx) ? maybeCsv(ctx, rv.rows, "access-review", ["username", "full_name_en", "role", "org_id", "active", "mfa_status", "last_login_at", "failed_logins", "locked_until", "password_changed_at", "password_age_days", "delegations_held", "flags"]) : rv;
  });
  r.post("/api/users/:id/mfa-reset", ctx => adminResetMfa(ctx.user!, id(ctx.params.id), ctx.body.reason));
  r.get("/api/demo-users", () => {
    if (process.env.DEMO_MODE !== "1") throw forbidden();
    return demoUsers();
  }, { auth: false });

  // Budget
  r.get("/api/budget-lines", ctx => listLines(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));

  // FMIS 1 – General ledger
  r.get("/api/ledger/accounts", ctx => listAccounts(ctx.user!));
  r.post("/api/ledger/accounts", ctx => addAccount(ctx.user!, ctx.body));
  r.get("/api/ledger/accounts/:code/entries", ctx => accountEntries(ctx.user!, decodeURIComponent(ctx.params.code), ctx.query.get("from") ?? undefined, ctx.query.get("to") ?? undefined));
  r.get("/api/ledger/trial-balance", async ctx => {
    const tb = await trialBalance(ctx.user!, ctx.query.get("from") ?? undefined, ctx.query.get("to") ?? undefined, ctx.query.get("level") ?? undefined);
    return maybeCsv(ctx, tb.rows, `trial-balance-${tb.from}-${tb.to}`, ["code", "class", "name_en", "name_ar", "opening", "debits", "credits", "closing"]) === undefined ? undefined : tb;
  });
  r.post("/api/ledger/accounts/:code", ctx => updateAccount(ctx.user!, decodeURIComponent(ctx.params.code), ctx.body ?? {}));
  r.post("/api/ledger/accounts/:code/delete", ctx => deleteAccount(ctx.user!, decodeURIComponent(ctx.params.code)));
  r.get("/api/ledger/periods", ctx => listPeriods(ctx.user!));

  // Stage 7 – accounting core (GS 1.1, 1.2, 1.4)
  r.get("/api/accounting/calendar", ctx => cal.getCalendar(ctx.user!, ctx.query.get("year") ?? undefined));
  r.post("/api/accounting/calendar/preview", ctx => cal.previewCalendar(ctx.user!, ctx.body));
  r.post("/api/accounting/calendar", ctx => cal.confirmCalendar(ctx.user!, ctx.body));
  r.get("/api/accounting/days", ctx => daily.listDays(ctx.user!, { from: ctx.query.get("from") ?? undefined, to: ctx.query.get("to") ?? undefined }));
  r.post("/api/accounting/days/close", ctx => daily.closeDays(ctx.user!, ctx.body ?? {}));
  r.get("/api/accounting/daily-trial-balance", async ctx => {
    const x = await daily.dailyTrialBalance(ctx.user!, ctx.query.get("date") ?? undefined);
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `daily-trial-balance-${x.date}`, ["code", "class", "category", "name_en", "name_ar", "opening", "debits", "credits", "day_debits", "day_credits", "balance"]) : x;
  });
  r.get("/api/accounting/budget-execution", async ctx => {
    const x = await daily.budgetExecution(ctx.user!, ctx.query.get("month") ?? undefined);
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `budget-execution-${x.month}`, ["section", "code", "class", "name_en", "name_ar", "opening", "debits", "credits", "closing"]) : x;
  });
  r.get("/api/accounting/regional/batches", ctx => regional.listBatches(ctx.user!, { governorate: ctx.query.get("governorate") ?? undefined, status: ctx.query.get("status") ?? undefined }));
  r.post("/api/accounting/regional/batches", ctx => regional.receiveBatch(ctx.user!, ctx.body));
  r.get("/api/accounting/regional/batches/:id", ctx => regional.getBatch(ctx.user!, id(ctx.params.id)));
  r.get("/api/accounting/regional/batches/:id/exceptions", async ctx => {
    const b = await regional.getBatch(ctx.user!, id(ctx.params.id));
    return wantsExport(ctx) ? maybeCsv(ctx, b.exceptions ?? [], `regional-exceptions-${b.ref}`, ["section", "line", "account", "check", "amount", "warrants", "excess"]) : { ref: b.ref, exceptions: b.exceptions ?? [] };
  });
  r.post("/api/accounting/regional/batches/:id/post", ctx => regional.postBatch(ctx.user!, id(ctx.params.id)));
  r.get("/api/accounting/regional/local-ledger", async ctx => {
    const x = await regional.localLedger(ctx.user!, { governorate: ctx.query.get("governorate") ?? undefined, from: ctx.query.get("from") ?? undefined, to: ctx.query.get("to") ?? undefined });
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `local-ledger-${x.governorate}-${x.to}`, ["account", "class", "name_en", "name_ar", "opening", "debits", "credits", "closing"]) : x;
  });
  r.get("/api/accounting/regional/sample", async ctx => ({ csv: await regional.sampleBatch(ctx.user!, { date: ctx.query.get("date") ?? undefined, governorate: ctx.query.get("governorate") ?? undefined, batchNo: ctx.query.get("batchNo") ?? undefined }) }));
  // Stage 8 – fiscal reports (FP 7)
  r.get("/api/fiscal/reports", ctx => fiscal.REPORTS.filter(k => fiscal.rolesOf(k).includes(ctx.user!.role)));
  r.get("/api/fiscal/reports/:report", async ctx => {
    const p = Object.fromEntries([...ctx.query.entries()]);
    const x = await fiscal.fiscalReport(ctx.user!, ctx.params.report, p);
    if (!wantsExport(ctx)) return x;
    const sec = x.sections.find(s => s.key === p.section) ?? x.sections[0];
    const rows = fiscal.flatRows(sec, p.lang ?? "en");
    return maybeCsv(ctx, rows, `fiscal-${x.report}-${Object.values(x.params).filter(v => typeof v === "string" || typeof v === "number").join("-")}`, ["kind", ...sec.columns.map(c => c.key)]);
  });
  r.get("/api/analytics", ctx => analytics.datasets(ctx.user!));
  r.get("/api/analytics/:dataset", async ctx => {
    const x = await analytics.analyse(ctx.user!, ctx.params.dataset, { by: ctx.query.get("by") ?? undefined, by2: ctx.query.get("by2") ?? undefined, measures: ctx.query.get("measures") ?? undefined, filters: ctx.query.get("filters") ?? undefined });
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `analytics-${x.dataset}-${x.by}${x.by2 ? `-${x.by2}` : ""}`, [x.by, ...(x.by2 ? [x.by2] : []), ...x.measures]) : x;
  });
  r.get("/api/fiscal/units", ctx => fiscal.listUnits(ctx.user!));
  r.get("/api/fiscal/watchlist", ctx => fiscal.listWatch(ctx.user!));
  r.post("/api/fiscal/watchlist", ctx => fiscal.addWatch(ctx.user!, ctx.body ?? {}));
  r.post("/api/fiscal/watchlist/:code/delete", ctx => fiscal.removeWatch(ctx.user!, decodeURIComponent(ctx.params.code)));
  r.get("/api/fiscal/code-map", ctx => fiscal.listCodeMap(ctx.user!, ctx.query.get("year") ?? undefined));
  r.post("/api/fiscal/code-map", ctx => fiscal.addCodeMap(ctx.user!, ctx.body ?? {}));
  r.get("/api/accounting/years", ctx => glYears.listYears(ctx.user!));
  r.post("/api/accounting/years/:year/prepare", ctx => glYears.prepareYear(ctx.user!, ctx.params.year, ctx.body ?? {}));
  r.get("/api/accounting/years/:year/revenue-months", async ctx => {
    const x = await glYears.revenueMonths(ctx.user!, ctx.params.year);
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `revenue-months-${x.year}`, ["code", "name_en", "name_ar", "month", "collected", "refunded", "net"]) : x;
  });
  r.get("/api/accounting/years/:year/opening-balances", ctx => glYears.openingBalances(ctx.user!, ctx.params.year));
  r.post("/api/accounting/years/:year/purge", ctx => glYears.purgeYear(ctx.user!, ctx.params.year));
  r.post("/api/accounting/years/:year/restore", ctx => glYears.restoreYear(ctx.user!, ctx.params.year));
  r.post("/api/ledger/periods/:period/close", ctx => closePeriod(ctx.user!, ctx.params.period));
  r.get("/api/ledger/vouchers", ctx => listVouchers(ctx.user!));
  r.post("/api/ledger/vouchers", ctx => createVoucher(ctx.user!, ctx.body));
  r.post("/api/ledger/vouchers/:id/decision", ctx => decideVoucher(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/ledger/vouchers/:id/reverse", ctx => reverseVoucher(ctx.user!, id(ctx.params.id), ctx.body));

  // FMIS 2 – Allotment release and cash plan
  r.get("/api/warrants", ctx => listWarrants(ctx.user!));
  r.post("/api/warrants", ctx => createWarrant(ctx.user!, ctx.body));
  r.post("/api/warrants/:id/decision", ctx => decideWarrant(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/releases/position", ctx => releasePosition(ctx.user!, ctx.query.get("ministry") ?? undefined));
  r.get("/api/releases/ministries", ctx => releaseMinistries(ctx.user!));
  r.get("/api/cash-plan", ctx => cashPlanReport(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/cash-plan", ctx => saveCashPlan(ctx.user!, ctx.body));

  // FP 1 – stage 3: classification register, planning dimensions, versions, apportionment, three-tier release, Budget Book
  const printBase = (ctx: any) => {
    const proto = process.env.TRUST_PROXY === "1" ? String(ctx.req.headers["x-forwarded-proto"] ?? "http").split(",")[0] : "http";
    return process.env.PUBLIC_URL ?? `${proto}://${ctx.req.headers.host ?? "localhost"}`;
  };
  const sendPdfOut = (ctx: any, out: { pdf: Buffer; filename: string; code: string; copyNo: number }) => {
    ctx.res.writeHead(200, { "content-type": "application/pdf", "content-length": out.pdf.length, "content-disposition": `inline; filename="${out.filename}"`, "cache-control": "no-store",
      "x-zc-verify-code": out.code, "x-zc-copy": String(out.copyNo) });
    ctx.res.end(out.pdf);
  };
  r.get("/api/bc-codes", ctx => bcCodes.listCodes(ctx.user!, ctx.query.get("segment") ?? undefined));
  r.post("/api/bc-codes", ctx => bcCodes.createCode(ctx.user!, ctx.body));
  r.get("/api/bc-codes/:segment/:code/usage", ctx => bcCodes.codeUsage(ctx.user!, ctx.params.segment, ctx.params.code));
  r.post("/api/bc-codes/:segment/:code", ctx => bcCodes.updateCode(ctx.user!, ctx.params.segment, ctx.params.code, ctx.body));
  r.post("/api/bc-codes/:segment/:code/delete", ctx => bcCodes.deleteCode(ctx.user!, ctx.params.segment, ctx.params.code));
  r.get("/api/plan/elements", ctx => plan.listElements(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/plan/elements", ctx => plan.saveElement(ctx.user!, null, ctx.body));
  r.post("/api/plan/elements/:id", ctx => plan.saveElement(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/plan/kpis", ctx => plan.saveKpi(ctx.user!, ctx.body));
  r.post("/api/plan/kpis/:id/values", ctx => plan.setKpiValue(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/plan/missions/:org", ctx => plan.setMission(ctx.user!, ctx.params.org, ctx.body));
  r.get("/api/budget-calls/:id/multi-year", ctx => plan.multiYear(ctx.user!, id(ctx.params.id), ctx.query.get("version") ? Number(ctx.query.get("version")) : undefined));
  r.get("/api/budget-calls/:id/versions", ctx => versions.listVersions(ctx.user!, id(ctx.params.id)));
  r.post("/api/budget-calls/:id/versions", ctx => versions.createVersion(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/budget-versions/compare", ctx => versions.compareVersions(ctx.user!, Number(ctx.query.get("a")), Number(ctx.query.get("b"))));
  r.get("/api/budget-versions/:id", ctx => versions.getVersion(ctx.user!, id(ctx.params.id)));
  r.post("/api/budget-versions/:id/lines", ctx => versions.changeLines(ctx.user!, id(ctx.params.id), ctx.body?.changes));
  r.post("/api/budget-versions/:id/freeze", ctx => versions.freezeVersion(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.get("/api/apportionment", ctx => apportion.listApportionment(ctx.user!, { ministryId: ctx.query.get("ministry") ?? undefined, year: ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined }));
  r.post("/api/apportionment/:line", ctx => apportion.setMonths(ctx.user!, ctx.params.line, ctx.body?.months));
  r.get("/api/budget-revisions", ctx => apportion.listRevisions(ctx.user!));
  r.post("/api/budget-revisions", ctx => apportion.prepareRevision(ctx.user!, ctx.body));
  r.post("/api/budget-revisions/:id/decision", ctx => apportion.decideRevision(ctx.user!, id(ctx.params.id), ctx.body));
  // FP 2 – stage 4: requisitions, commitments awaiting funds, purchase orders, deleting commitments, freezes
  r.get("/api/requisitions", ctx => reqs.listRequisitions(ctx.user!, { status: ctx.query.get("status") ?? undefined, kind: ctx.query.get("kind") ?? undefined }));
  r.post("/api/requisitions", ctx => reqs.createRequisition(ctx.user!, ctx.body));
  r.post("/api/requisitions/commit", ctx => reqs.commitWaiting(ctx.user!, ctx.body?.ids));
  r.post("/api/requisitions/:id/delete", ctx => reqs.deleteRequisition(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/purchase-orders/:id/advance", ctx => reqs.requestAdvance(ctx.user!, id(ctx.params.id)));
  r.get("/api/commitments/:id/deletion", ctx => reqs.deletionCheck(ctx.user!, id(ctx.params.id)));
  r.post("/api/commitments/:id/delete", ctx => reqs.deleteCommitment(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/commitment-freezes", ctx => reqs.listFreezes(ctx.user!));
  r.post("/api/commitment-freezes", ctx => reqs.freeze(ctx.user!, ctx.body));
  r.post("/api/commitment-freezes/:id/lift", ctx => reqs.lift(ctx.user!, id(ctx.params.id), ctx.body));

  // Expenditure and accounts payable – stage 5 (FP 4)
  const q = (ctx: any, k: string) => ctx.query.get(k) ?? undefined;
  r.get("/api/items", async ctx => maybeCsv(ctx, await items.listItems(ctx.user!, { search: q(ctx, "search"), segment: q(ctx, "segment"), all: ctx.query.get("all") === "1" }), "item-master",
    ["code", "segment", "family", "class", "name_en", "name_ar", "name_fr", "unit", "economic", "indicative_price", "currency", "active", "price_set_at"]));
  r.post("/api/items", ctx => items.saveItem(ctx.user!, ctx.body));
  r.post("/api/items/costing", ctx => items.costItems(ctx.user!, ctx.body?.items));
  r.get("/api/items/variance", async ctx => maybeCsv(ctx, await items.priceVariance(ctx.user!, { from: q(ctx, "from"), ministryId: q(ctx, "ministry") }), "price-variance",
    ["code", "name_en", "unit", "indicative_price", "purchases", "quantity", "average_price", "lowest", "highest", "variance", "variance_pct"]));
  r.get("/api/items/:code/history", ctx => items.itemHistory(ctx.user!, ctx.params.code));
  r.post("/api/items/:code/deactivate", ctx => items.deactivateItem(ctx.user!, ctx.params.code));
  r.get("/api/invoices", async ctx => maybeCsv(ctx, await inv.listInvoices(ctx.user!, { status: q(ctx, "status"), commitmentId: ctx.query.get("commitment") ? Number(ctx.query.get("commitment")) : undefined }), "invoices",
    ["ref", "invoice_no", "supplier_name", "invoice_date", "due_date", "payment_method", "po_ref", "requisition_ref", "commitment_ref", "amount", "advance_offset", "net", "status", "document_ref", "payment_order_ref", "payment_order_status"]));
  r.post("/api/invoices", ctx => inv.registerInvoice(ctx.user!, ctx.body));
  r.post("/api/invoices/:id/reject", ctx => inv.rejectClaim(ctx.user!, id(ctx.params.id), ctx.body?.reason));
  r.get("/api/portal/orders", ctx => inv.portalOrders(ctx.user!));
  r.post("/api/portal/claims", ctx => inv.lodgeClaim(ctx.user!, ctx.body));
  r.get("/api/commitment-increases", ctx => inv.listIncreases(ctx.user!));
  r.post("/api/commitment-increases", ctx => inv.proposeIncrease(ctx.user!, ctx.body));
  r.post("/api/commitment-increases/:id/decision", ctx => inv.decideIncrease(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/suppliers/enquiry", ctx => inv.vendorEnquiry(ctx.user!, { q: q(ctx, "q"), field: q(ctx, "field") }));
  r.get("/api/suppliers/:id/history", ctx => inv.vendorHistory(ctx.user!, id(ctx.params.id)));
  r.post("/api/documents/:id/reverse-authorisation", ctx => ap.reverseAuthorisation(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/payment-orders/:id/cancel", ctx => ap.cancelPaymentOrder(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/payment-orders/:id/manual-cheque", ctx => ap.recordManualCheque(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/payables/sub-warrants", async ctx => maybeCsv(ctx, await ap.subWarrantBalances(ctx.user!, { ministryId: q(ctx, "ministry"), unitId: q(ctx, "unit") }), "sub-warrant-balances",
    ["line", "agency", "name_en", "currency", "limit", "in_payment", "paid", "balance"]));
  r.get("/api/payables/awaiting", ctx => ap.awaitingPayment(ctx.user!, String(ctx.query.get("method") ?? "")));
  r.get("/api/payables/analysis", async ctx => {
    const a = await ap.paymentAnalysis(ctx.user!, { by: q(ctx, "by"), from: q(ctx, "from"), to: q(ctx, "to") });
    return wantsExport(ctx) ? maybeCsv(ctx, a.rows, `payments-by-${a.by}`, ["key", "name_en", "payments", "amount_syp", "eft", "cheques", "cash"]) : a;
  });
  r.get("/api/cheque-registers", ctx => ap.listChequeRegisters(ctx.user!));
  r.post("/api/cheque-registers", ctx => ap.createChequeRegister(ctx.user!, ctx.body));
  r.get("/api/cheques", async ctx => maybeCsv(ctx, await ap.listCheques(ctx.user!, { status: q(ctx, "status"), batchId: ctx.query.get("batch") ? Number(ctx.query.get("batch")) : undefined, account: q(ctx, "account") }), "cheques",
    ["cheque_no", "bank_account", "bank_code", "payee", "amount", "currency", "status", "issued_at", "cleared_on", "payment_order_ref", "batch_ref", "manual"]));
  r.post("/api/cheques/print", ctx => ap.printCheques(ctx.user!, ctx.body));
  r.post("/api/cheques/clear", ctx => ap.clearCheques(ctx.user!, ctx.body));
  r.get("/api/cheque-batches/:id", ctx => ap.chequeBatch(ctx.user!, id(ctx.params.id)));
  r.get("/api/bank-branches", ctx => ap.listBranches(ctx.user!));
  r.get("/api/cash-advices", ctx => ap.listCashAdvices(ctx.user!));
  r.post("/api/cash-advices", ctx => ap.prepareCashAdvice(ctx.user!, ctx.body));
  r.post("/api/cash-advices/:id/send", ctx => ap.sendCashAdvice(ctx.user!, id(ctx.params.id), ctx.correlationId));
  r.get("/api/payment-freezes", ctx => ap.listPaymentFreezes(ctx.user!));
  r.post("/api/payment-freezes", ctx => ap.freezePayments(ctx.user!, ctx.body));
  r.post("/api/payment-freezes/:id/lift", ctx => ap.liftPaymentFreeze(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/year-end/status", ctx => ye.yearEndStatus(ctx.user!, q(ctx, "year")));
  r.get("/api/year-end/reports/:report", async ctx => {
    const x = await ye.yearEndReport(ctx.user!, ctx.params.report, q(ctx, "year"));
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `year-end-${x.report}-${x.year}`, x.columns) : x;
  });
  r.get("/api/year-end/purge-report", async ctx => maybeCsv(ctx, await ye.purgeReport(ctx.user!, q(ctx, "year")), "purge-audit-report",
    ["invoice", "invoice_no", "supplier", "status", "amount", "unit", "archived_at", "archived_by"]));
  r.get("/api/year-end/opening-balances", ctx => ye.openingBalances(ctx.user!, q(ctx, "year")));
  r.post("/api/year-end/mark", ctx => ye.markCompleted(ctx.user!, ctx.body?.year));
  r.post("/api/year-end/purge", ctx => ye.purgeInvoices(ctx.user!, ctx.body?.year));
  r.post("/api/year-end/carry-forward", ctx => ye.carryForward(ctx.user!, ctx.body?.year));

  // Cash management and the TSA – stage 6 (FP 5)
  const n = (ctx: any, k: string) => ctx.query.get(k) ? Number(ctx.query.get(k)) : undefined;
  r.get("/api/cash/expenditure-plans", ctx => cash.listExpenditurePlans(ctx.user!, { year: n(ctx, "year"), ministryId: q(ctx, "ministry") }));
  r.post("/api/cash/expenditure-plans", ctx => cash.saveExpenditurePlan(ctx.user!, ctx.body));
  r.get("/api/cash/forecast", ctx => cash.forecastCash(ctx.user!, { year: n(ctx, "year"), ministryId: q(ctx, "ministry") }));
  r.get("/api/cash/revenue-forecasts", ctx => cash.listRevenueForecasts(ctx.user!, { year: n(ctx, "year"), source: q(ctx, "source") }));
  r.post("/api/cash/revenue-forecasts", ctx => cash.saveRevenueForecast(ctx.user!, ctx.body));
  r.post("/api/cash/revenue-forecasts/import-plans", ctx => cash.importRevenuePlans(ctx.user!, ctx.body ?? {}));
  r.post("/api/cash/rollover", ctx => cash.rollover(ctx.user!, ctx.body ?? {}));
  r.get("/api/cash/history", ctx => cash.cashHistory(ctx.user!));
  r.get("/api/cash/reports/:report", async ctx => {
    const x = await cashReport(ctx.user!, ctx.params.report, { year: q(ctx, "year"), month: q(ctx, "month"), source: q(ctx, "source"), ministryId: q(ctx, "ministry"), regions: q(ctx, "regions"), lang: q(ctx, "lang") });
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `cash-${x.report}-${x.year}${x.month ? `-${String(x.month).padStart(2, "0")}` : ""}`, x.columns) : x;
  });
  r.get("/api/sub-warrants/recipients", ctx => funds.recipients(ctx.user!));
  r.get("/api/sub-warrants", ctx => funds.listSubWarrants(ctx.user!, { tier: ctx.query.get("tier") ? Number(ctx.query.get("tier")) : undefined, status: ctx.query.get("status") ?? undefined }));
  r.post("/api/sub-warrants", ctx => funds.createSubWarrant(ctx.user!, ctx.body));
  r.post("/api/sub-warrants/prepare", ctx => funds.prepare(ctx.user!, ctx.body));
  r.post("/api/sub-warrants/batch", ctx => funds.issueBatch(ctx.user!, ctx.body));
  r.post("/api/sub-warrants/:id/decision", ctx => funds.decideSubWarrant(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/sub-warrants/batch/:batch/print", async ctx => sendPdfOut(ctx, await printSubWarrantBatch(ctx.user!, ctx.params.batch, ctx.query.get("lang") ?? "ar", printBase(ctx))));
  r.post("/api/forecasts/:line", ctx => funds.setForecast(ctx.user!, ctx.params.line, ctx.body?.months));
  r.get("/api/funds-register", async ctx => {
    const out = await funds.register(ctx.user!, { ministryId: ctx.query.get("ministry") ?? undefined, year: ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined });
    return wantsExport(ctx) ? maybeCsv(ctx, out.lines, "funds-control-register", ["line", "ministry_id", "spending_unit_id", "fund", "programme", "economic", "name_en", "allotment", "warranted", "released", "to_agencies", "committed", "requested", "paid", "available"]) : out;
  });
  r.get("/api/budget-book", async ctx => sendPdfOut(ctx, await budgetBook(ctx.user!, { year: ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined,
    versionId: ctx.query.get("version") ? Number(ctx.query.get("version")) : undefined, lang: ctx.query.get("lang") ?? "ar", base: printBase(ctx) })));

  // GRP 2 – HR management
  r.get("/api/suppliers", ctx => listSuppliers(ctx.user!));
  r.post("/api/suppliers", ctx => createSupplier(ctx.user!, ctx.body));
  r.post("/api/suppliers/:id/status", ctx => setSupplierStatus(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/procurements", ctx => listProcurements(ctx.user!));
  r.post("/api/procurements", ctx => requestProcurement(ctx.user!, ctx.body));
  r.get("/api/procurements/:id", ctx => getProcurement(ctx.user!, id(ctx.params.id)));
  r.post("/api/procurements/:id/open", ctx => openProcurement(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/procurements/:id/bids", ctx => recordBid(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/procurements/:id/propose", ctx => proposeAward(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/procurements/:id/award", ctx => decideAward(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/procurements/:id/cancel", ctx => cancelProcurement(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/commitments", async ctx => maybeCsv(ctx, await listCommitments(ctx.user!, { status: ctx.query.get("status") ?? undefined, line: ctx.query.get("line") ?? undefined, supplier: ctx.query.get("supplier") ? Number(ctx.query.get("supplier")) : undefined }), "commitments",
    ["ref", "budget_line_id", "spending_unit_id", "supplier_ref", "supplier_name", "procurement_ref", "description", "currency", "amount", "drawn", "paid", "remaining", "status", "created_at", "visa_at", "closed_at"]));
  r.post("/api/commitments", ctx => createCommitment(ctx.user!, ctx.body));
  r.get("/api/commitments/:id", ctx => getCommitment(ctx.user!, id(ctx.params.id)));
  r.post("/api/commitments/:id/visa", ctx => decideVisa(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/contracts", async ctx => maybeCsv(ctx, await listContracts(ctx.user!, { status: ctx.query.get("status") ?? undefined, supplier: ctx.query.get("supplier") ? Number(ctx.query.get("supplier")) : undefined }), "contracts",
    ["ref", "title", "kind", "status", "supplier_ref", "supplier_name", "procurement_ref", "commitment_ref", "currency", "original_amount", "current_amount", "accepted", "paid", "progress_pct", "signed_on", "start_date", "end_date", "next_due"]));
  r.post("/api/contracts", ctx => createContract(ctx.user!, ctx.body));
  r.get("/api/contracts/alerts", ctx => listAlerts(ctx.user!));
  r.get("/api/contracts/registrable", ctx => registrable(ctx.user!));
  r.get("/api/contracts/:id", ctx => getContract(ctx.user!, id(ctx.params.id)));
  r.post("/api/contracts/:id/guarantees", ctx => recordGuarantee(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/contracts/:id/guarantees/:gid/release", ctx => releaseGuarantee(ctx.user!, id(ctx.params.id), id(ctx.params.gid)));
  r.post("/api/contracts/:id/milestones/:mid/accept", ctx => acceptMilestone(ctx.user!, id(ctx.params.id), id(ctx.params.mid), ctx.body));
  r.post("/api/contracts/:id/payments", ctx => raisePayment(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/contracts/:id/variations", ctx => proposeVariation(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/contracts/:id/variations/:vid/decision", ctx => decideVariation(ctx.user!, id(ctx.params.id), id(ctx.params.vid), ctx.body));
  r.post("/api/contracts/:id/close", ctx => closeContract(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/contracts/:id/terminate", ctx => terminateContract(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/contracts/:id/cancel", ctx => cancelContract(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/contracts/:id/reregister", ctx => reregisterContract(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/commitments/:id/close", ctx => closeCommitment(ctx.user!, id(ctx.params.id), ctx.body));
  // GRP 4 – Fixed assets and stores
  r.get("/api/assets", async ctx => maybeCsv(ctx, await listAssets(ctx.user!), "asset-register",
    ["tag", "class", "description", "ministry_id", "location", "governorate", "custodian", "condition", "qty", "unit", "model", "serial_no", "supplier_name", "source", "document_ref", "acquired_on", "life_years", "method", "cost", "gross", "accumulated", "nbv", "status", "disposed_on", "memorandum"]));
  r.get("/api/assets/classes", () => assetRule());
  r.get("/api/assets/candidates", ctx => candidates(ctx.user!));
  r.post("/api/assets/capitalise", ctx => capitalise(ctx.user!, ctx.body));
  r.post("/api/assets/legacy", ctx => registerLegacy(ctx.user!, ctx.body));
  r.post("/api/assets/:id/dispose", ctx => requestDisposal(ctx.user!, id(ctx.params.id), ctx.body));
  // stage 10 (FP 9): the full record, templates, transactions with approval and reversal, reports
  r.get("/api/assets/templates", ctx => assetSvc.listTemplates(ctx.user!));
  r.get("/api/assets/ministries", ctx => assetSvc.ministries(ctx.user!));
  r.post("/api/assets/templates", ctx => assetSvc.saveTemplate(ctx.user!, ctx.body ?? {}));
  r.get("/api/assets/transactions", async ctx => {
    const rows = await assetTxn.listTxns(ctx.user!, Object.fromEntries([...ctx.query.entries()]));
    return maybeCsv(ctx, rows.map((t: any) => ({ ...t, params: JSON.stringify(t.params) })), "asset-transactions", ["ref", "kind", "status", "tag", "description", "effective_date", "gross_delta", "acc_delta", "qty_delta", "related_tag", "requested_by", "decided_by", "params"]);
  });
  r.post("/api/assets/transactions/:id/decision", ctx => assetTxn.decideTxn(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.get("/api/assets/reports/:report", async ctx => {
    const x = await assetRep.assetReport(ctx.user!, ctx.params.report, { from: ctx.query.get("from") ?? undefined, to: ctx.query.get("to") ?? undefined });
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `assets-${x.report}`, x.columns) : x;
  });
  r.get("/api/assets/:id", ctx => assetSvc.getAsset(ctx.user!, id(ctx.params.id)));
  r.post("/api/assets/:id/details", ctx => assetSvc.updateDetails(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.post("/api/assets/:id/transactions", ctx => assetTxn.requestTxn(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.post("/api/assets/:id/disposal-decision", ctx => decideDisposal(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/depreciation", ctx => depreciationRuns(ctx.user!));
  r.post("/api/depreciation/:period/run", ctx => runDepreciation(ctx.user!, ctx.params.period));
  r.get("/api/stock/items", ctx => listItems(ctx.user!));
  r.post("/api/stock/items", ctx => createItem(ctx.user!, ctx.body));
  r.get("/api/stock/units", ctx => issueUnits(ctx.user!));
  r.get("/api/stock/items/:id/moves", ctx => itemMoves(ctx.user!, id(ctx.params.id)));
  r.post("/api/stock/receipts", ctx => receive(ctx.user!, ctx.body));
  r.post("/api/stock/issues", ctx => issue(ctx.user!, ctx.body));
  r.post("/api/stock/adjustments", ctx => adjust(ctx.user!, ctx.body));
  // stage 11 (FP 10): stores, duties, store documents through their workflow, purchase orders to receive, reports
  r.get("/api/stock/stores", ctx => stores.listStores(ctx.user!));
  r.post("/api/stock/stores", ctx => stores.saveStore(ctx.user!, ctx.body ?? {}));
  r.get("/api/stock/duties", ctx => stores.listDuties(ctx.user!));
  r.post("/api/stock/duties", ctx => stores.setDuty(ctx.user!, ctx.body ?? {}));
  r.get("/api/stock/workflow", async () => stores.workflow());
  r.get("/api/stock/purchase-orders", ctx => stores.openPurchaseOrders(ctx.user!));
  r.get("/api/stock/docs", async ctx => {
    const rows = await stores.listDocs(ctx.user!, Object.fromEntries([...ctx.query.entries()]));
    return maybeCsv(ctx, wantsExport(ctx) ? rows.map((d: any) => ({ ...d, awaiting: d.awaiting?.step ?? "" })) : rows, "store-documents", ["ref", "kind", "status", "store_code", "to_store_code", "unit_id", "po_ref", "delivery_note", "lines", "value", "awaiting", "created_by_name", "created_at", "finalized_at"]);
  });
  r.post("/api/stock/docs", ctx => stores.createDoc(ctx.user!, ctx.body ?? {}));
  r.get("/api/stock/docs/:id", ctx => stores.getDoc(ctx.user!, id(ctx.params.id)));
  r.post("/api/stock/docs/:id", ctx => stores.updateDoc(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.post("/api/stock/docs/:id/submit", ctx => stores.submitDoc(ctx.user!, id(ctx.params.id)));
  r.post("/api/stock/docs/:id/act", ctx => stores.actDoc(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.post("/api/stock/docs/:id/cancel", ctx => stores.cancelDoc(ctx.user!, id(ctx.params.id)));
  r.get("/api/stock/reports/:report", async ctx => {
    const x = await stockRep.stockReport(ctx.user!, ctx.params.report, Object.fromEntries([...ctx.query.entries()]));
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `stores-${x.report}`, x.columns) : x;
  });

  // FMIS 4 – Financial statements and year-end close
  r.get("/api/statements/years", ctx => years(ctx.user!));
  r.get("/api/statements/cash", ctx => cashStatement(ctx.user!, ctx.query.get("year")));
  r.get("/api/statements/budget", async ctx => {
    const st = await budgetStatement(ctx.user!, ctx.query.get("year"));
    return wantsExport(ctx) ? maybeCsv(ctx, st.rows, `budget-vs-actual-${st.year}`, ["line", "ministry_id", "economic", "name_en", "name_ar", "currency", "original", "final", "actual", "difference", "committed"]) : st;
  });
  r.get("/api/statements/notes", ctx => notes(ctx.user!, ctx.query.get("year")));
  r.get("/api/year-end/:year", ctx => yearEnd(ctx.user!, ctx.params.year));
  r.post("/api/year-end/:year/close", ctx => closeYear(ctx.user!, ctx.params.year));
  r.get("/api/hr/grades", ctx => grades(ctx.user!));
  r.get("/api/hr/positions", ctx => positions(ctx.user!));
  r.post("/api/hr/positions", ctx => createPosition(ctx.user!, ctx.body));
  r.get("/api/hr/employees", ctx => employees(ctx.user!));
  r.get("/api/hr/employees/:no", ctx => employee(ctx.user!, ctx.params.no));
  r.get("/api/hr/actions", ctx => listActions(ctx.user!));
  r.post("/api/hr/actions", ctx => submitAction(ctx.user!, ctx.body));
  r.post("/api/hr/actions/:id/decision", ctx => decideAction(ctx.user!, id(ctx.params.id), ctx.body));
  // HR stage 1: organisation, jobs and skills, staff record, documents, workforce
  r.get("/api/hr/cases", ctx => hrCases.listCases(ctx.user!, { status: ctx.query.get("status") ?? undefined, employeeNo: ctx.query.get("employeeNo") ?? undefined }));
  r.post("/api/hr/cases", ctx => hrCases.createCase(ctx.user!, ctx.body));
  r.get("/api/hr/cases/:id", ctx => hrCases.getCase(ctx.user!, id(ctx.params.id)));
  r.post("/api/hr/cases/:id/step", ctx => hrCases.stepCase(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/retirements", ctx => hrCases.retirements(ctx.user!, { months: ctx.query.get("months") ? Number(ctx.query.get("months")) : undefined, ministry: ctx.query.get("ministry") ?? undefined, unit: ctx.query.get("unit") ?? undefined }));
  r.get("/api/hr/leavers", ctx => hrCases.leavers(ctx.user!, { archived: ctx.query.get("archived") === "1" }));
  r.get("/api/hr/print/:doc", async ctx => {
    const proto = process.env.TRUST_PROXY === "1" ? String(ctx.req.headers["x-forwarded-proto"] ?? "http").split(",")[0] : "http";
    const base = process.env.PUBLIC_URL ?? `${proto}://${ctx.req.headers.host ?? "localhost"}`;
    const { pdf, filename, code, copyNo } = await printHrDoc(ctx.user!, ctx.params.doc, ctx.query, ctx.query.get("lang") ?? "ar", base);
    ctx.res.writeHead(200, { "content-type": "application/pdf", "content-length": pdf.length, "content-disposition": `inline; filename="${filename}"`, "cache-control": "no-store",
      "x-zc-verify-code": code, "x-zc-copy": String(copyNo) });
    ctx.res.end(pdf);
  });
  // recruitment
  r.get("/api/hr/recruitment/plans", ctx => hrTalent.listPlans(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/hr/recruitment/plans", ctx => hrTalent.savePlan(ctx.user!, ctx.body));
  r.post("/api/hr/recruitment/plans/approve", ctx => hrTalent.approvePlan(ctx.user!, ctx.body));
  r.get("/api/hr/recruitment/requests", ctx => hrTalent.listRequests(ctx.user!));
  r.post("/api/hr/recruitment/requests", ctx => hrTalent.createRequest(ctx.user!, ctx.body));
  r.post("/api/hr/recruitment/requests/:id/decision", ctx => hrTalent.decideRequest(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/recruitment/offers", ctx => hrTalent.listOffers(ctx.user!));
  r.post("/api/hr/recruitment/offers", ctx => hrTalent.createOffer(ctx.user!, ctx.body));
  r.post("/api/hr/recruitment/offers/:id/status", ctx => hrTalent.offerStatus(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/recruitment/offers/:id/candidates", ctx => hrTalent.candidates(ctx.user!, id(ctx.params.id)));
  r.post("/api/hr/recruitment/offers/:id/candidates", ctx => hrTalent.addCandidate(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/hr/recruitment/candidates/:id/score", ctx => hrTalent.scoreCandidate(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/hr/recruitment/candidates/:id/hire", ctx => hrTalent.hireCandidate(ctx.user!, id(ctx.params.id), ctx.body));
  // careers and appraisal
  r.get("/api/hr/careers/paths", ctx => hrTalent.listPaths(ctx.user!));
  r.post("/api/hr/careers/paths", ctx => hrTalent.savePath(ctx.user!, ctx.body));
  r.post("/api/hr/careers/assign", ctx => hrTalent.assignPath(ctx.user!, ctx.body));
  r.get("/api/hr/careers/seniority", ctx => hrTalent.seniority(ctx.user!));
  r.get("/api/hr/careers/advancement", ctx => hrTalent.advancement(ctx.user!));
  r.get("/api/hr/careers/aptitude", ctx => hrTalent.aptitude(ctx.user!));
  r.get("/api/hr/careers/appraisals", ctx => hrTalent.listAppraisals(ctx.user!, { period: ctx.query.get("period") ?? undefined, employeeNo: ctx.query.get("employeeNo") ?? undefined }));
  r.post("/api/hr/careers/appraisals", ctx => hrTalent.saveAppraisal(ctx.user!, ctx.body));
  r.post("/api/hr/careers/appraisals/:id/decision", ctx => hrTalent.validateAppraisal(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/careers/mobility", ctx => hrTalent.mobility(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/hr/careers/mobility", ctx => hrTalent.addMobility(ctx.user!, ctx.body));
  r.post("/api/hr/careers/mobility/:id/approve", ctx => hrTalent.approveMobility(ctx.user!, id(ctx.params.id)));
  r.get("/api/hr/careers/succession", ctx => hrTalent.succession(ctx.user!));
  r.post("/api/hr/careers/succession", ctx => hrTalent.addSuccessor(ctx.user!, ctx.body));
  // training
  r.get("/api/hr/training/needs", ctx => hrTalent.listNeeds(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/hr/training/needs", ctx => hrTalent.submitNeed(ctx.user!, ctx.body));
  r.get("/api/hr/training/plan", ctx => hrTalent.trainingPlan(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/hr/training/courses", ctx => hrTalent.saveCourse(ctx.user!, ctx.body));
  r.post("/api/hr/training/plan/:year/approve", ctx => hrTalent.approveTrainingPlan(ctx.user!, id(ctx.params.year), ctx.body));
  r.post("/api/hr/training/courses/:id/enrol", ctx => hrTalent.enrol(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/training/enrolments", ctx => hrTalent.enrolments(ctx.user!, { courseId: ctx.query.get("courseId") ? Number(ctx.query.get("courseId")) : undefined, employeeNo: ctx.query.get("employeeNo") ?? undefined, year: ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined }));
  r.post("/api/hr/training/enrolments/:id/result", ctx => hrTalent.recordResult(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/leave/monitor", ctx => hrTalent.leaveMonitor(ctx.user!));
  r.get("/api/hr/leave/kinds", ctx => hrLeave.leaveKinds(ctx.user!));

  // HR stage 5 – the self-service portal (FP 8.27, 8.25.8)
  const pdfOut = (ctx: any, out: { pdf: Buffer; filename: string; code: string; copyNo: number }) => {
    ctx.res.writeHead(200, { "content-type": "application/pdf", "content-length": out.pdf.length, "content-disposition": `inline; filename="${out.filename}"`, "cache-control": "no-store",
      "x-zc-verify-code": out.code, "x-zc-copy": String(out.copyNo) });
    ctx.res.end(out.pdf);
  };
  const baseOf = (ctx: any) => process.env.PUBLIC_URL ?? `${process.env.TRUST_PROXY === "1" ? String(ctx.req.headers["x-forwarded-proto"] ?? "http").split(",")[0] : "http"}://${ctx.req.headers.host ?? "localhost"}`;
  r.get("/api/portal/home", ctx => portal.home(ctx.user!));
  r.get("/api/portal/record", ctx => portal.record(ctx.user!));
  r.post("/api/portal/appraisals/:id/comment", ctx => portal.commentAppraisal(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/portal/paths/:code/agree", ctx => portal.agreePath(ctx.user!, ctx.params.code));
  r.get("/api/portal/leave", ctx => portal.myLeave(ctx.user!));
  r.post("/api/portal/leave", ctx => portal.requestLeave(ctx.user!, ctx.body));
  r.post("/api/portal/leave/:id/withdraw", ctx => portal.withdrawLeave(ctx.user!, id(ctx.params.id)));
  r.get("/api/portal/payslips", ctx => portal.payslips(ctx.user!));
  r.get("/api/portal/payslips/:run/print", async ctx => pdfOut(ctx, await printForm(ctx.user!, "payslip", await portal.ownPayslip(ctx.user!, id(ctx.params.run)), ctx.query.get("lang") ?? "ar", baseOf(ctx))));
  r.get("/api/portal/pay-rules", ctx => portal.payRules(ctx.user!));
  r.get("/api/portal/opportunities", ctx => portal.opportunities(ctx.user!));
  r.get("/api/portal/requests", ctx => portal.myRequests(ctx.user!));
  r.post("/api/portal/requests", ctx => portal.fileRequest(ctx.user!, ctx.body));
  r.post("/api/portal/requests/:id/withdraw", ctx => portal.withdrawRequest(ctx.user!, id(ctx.params.id)));
  r.get("/api/portal/requests/:id/print", async ctx => pdfOut(ctx, await portal.printRequestDoc(ctx.user!, id(ctx.params.id), ctx.query.get("lang") ?? "ar", baseOf(ctx))));
  r.get("/api/portal/news", ctx => portal.news(ctx.user!));
  r.get("/api/portal/attendance", ctx => portal.myAttendance(ctx.user!, ctx.query.get("period") ?? undefined));
  r.get("/api/portal/enrolment", ctx => bioAppt.myEnrolment(ctx.user!));
  r.post("/api/portal/enrolment/appointments", ctx => bioAppt.bookOwn(ctx.user!, ctx.body));
  r.post("/api/portal/enrolment/appointments/:id/cancel", ctx => bioAppt.cancelOwn(ctx.user!, id(ctx.params.id)));
  r.get("/api/portal/team", ctx => portal.team(ctx.user!));
  r.get("/api/portal/team/schedule", ctx => portal.teamSchedule(ctx.user!, ctx.query.get("period") ?? undefined));
  r.get("/api/portal/team/requests", ctx => portal.teamRequests(ctx.user!));
  r.post("/api/portal/team/leave/:id/endorse", ctx => portal.endorseLeave(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/portal/team/requests/:id/decide", ctx => portal.managerDecide(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/portal/team/interviews", ctx => portal.interview(ctx.user!, ctx.body));
  r.get("/api/portal/team/evaluations", ctx => portal.teamEvaluations(ctx.user!));
  r.get("/api/portal/team/development", ctx => portal.teamDevelopment(ctx.user!));
  r.post("/api/portal/team/memos", ctx => portal.publishMemo(ctx.user!, ctx.body));
  r.post("/api/portal/team/attendance", ctx => portal.teamSheet(ctx.user!, ctx.body));
  r.get("/api/hr/portal/requests", ctx => portal.hrRequests(ctx.user!, ctx.query.get("status") ?? undefined));
  r.post("/api/hr/portal/requests/:id/decide", ctx => portal.hrDecide(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/portal/news", ctx => portal.hrNews(ctx.user!));
  r.post("/api/hr/portal/news", ctx => portal.publishNews(ctx.user!, ctx.body));
  r.post("/api/hr/portal/news/:id/withdraw", ctx => portal.withdrawNews(ctx.user!, id(ctx.params.id)));
  r.get("/api/hr/portal/accounts", ctx => portal.accounts(ctx.user!, ctx.query.get("ministry") ?? undefined));
  r.post("/api/hr/portal/accounts", ctx => portal.openAccounts(ctx.user!, ctx.body));
  // attendance (FP 8.3)
  r.get("/api/hr/attendance/months", ctx => att.months(ctx.user!, { period: ctx.query.get("period") ?? undefined, ministryId: ctx.query.get("ministry") ?? undefined }));
  r.post("/api/hr/attendance/months/compute", ctx => att.computeMonth(ctx.user!, ctx.body));
  r.post("/api/hr/attendance/months/validate", ctx => att.validateMonth(ctx.user!, ctx.body));
  r.get("/api/hr/attendance/employees/:no", ctx => att.employeeMonth(ctx.user!, ctx.params.no, ctx.query.get("period") ?? new Date().toISOString().slice(0, 7)));
  r.get("/api/hr/attendance/clockings", ctx => att.clockings(ctx.user!, { employeeNo: ctx.query.get("employee") ?? undefined, period: ctx.query.get("period") ?? undefined }));
  r.post("/api/hr/attendance/import", ctx => att.importClockings(ctx.user!, ctx.body));
  r.post("/api/hr/attendance/manual", ctx => att.manualClocking(ctx.user!, ctx.body));
  // remote enrolment (FP 8.2.1)
  r.get("/api/biometrics/appointments", ctx => bioAppt.appointments(ctx.user!, ctx.query.get("status") ?? undefined));
  r.post("/api/biometrics/appointments", ctx => bioAppt.bookFor(ctx.user!, ctx.body));
  r.post("/api/biometrics/appointments/:id/schedule", ctx => bioAppt.schedule(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/biometrics/appointments/:id/cancel", ctx => bioAppt.cancel(ctx.user!, id(ctx.params.id)));
  r.get("/api/biometrics/startup", ctx => bioAppt.startup(ctx.user!));
  r.post("/api/biometrics/startup/validate", ctx => bioAppt.validateStartup(ctx.user!, ctx.body));
  r.post("/api/hr/positions/:id/abolish", ctx => hrOrg.abolishPosition(ctx.user!, ctx.params.id, ctx.body));
  r.get("/api/hr/ceilings", ctx => hrOrg.ceilings(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/hr/ceilings", ctx => hrOrg.setCeiling(ctx.user!, ctx.body));
  r.get("/api/hr/units", ctx => hrOrg.listUnits(ctx.user!));
  r.post("/api/hr/units", ctx => hrOrg.saveUnit(ctx.user!, ctx.body));
  r.get("/api/hr/job-families", ctx => hrOrg.listFamilies(ctx.user!));
  r.post("/api/hr/job-families", ctx => hrOrg.saveFamily(ctx.user!, ctx.body));
  r.get("/api/hr/jobs", ctx => hrOrg.listJobs(ctx.user!));
  r.post("/api/hr/jobs", ctx => hrOrg.saveJob(ctx.user!, ctx.body));
  r.get("/api/hr/jobs/:code", ctx => hrOrg.getJob(ctx.user!, ctx.params.code));
  r.post("/api/hr/job-bridges", ctx => hrOrg.saveBridge(ctx.user!, ctx.body));
  r.get("/api/hr/skills", ctx => hrOrg.listSkills(ctx.user!));
  r.post("/api/hr/skills", ctx => hrOrg.saveSkill(ctx.user!, ctx.body));
  r.get("/api/hr/skills/search", ctx => hrOrg.searchBySkill(ctx.user!, ctx.query));
  r.post("/api/hr/positions/:id", ctx => hrOrg.updatePosition(ctx.user!, ctx.params.id, ctx.body));
  r.get("/api/hr/positions/:id/history", ctx => hrOrg.positionHistory(ctx.user!, ctx.params.id));
  r.get("/api/hr/status-codes", ctx => hrOrg.statusCodes(ctx.user!));
  r.get("/api/hr/employees/:no/record", ctx => hrOrg.record(ctx.user!, ctx.params.no));
  r.post("/api/hr/employees/:no/record", ctx => hrOrg.updateRecord(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/hr/employees/:no/record-requests", ctx => hrOrg.requestRecordChange(ctx.user!, ctx.params.no, ctx.body));
  r.get("/api/hr/record-requests", ctx => hrOrg.recordRequests(ctx.user!, ctx.query.get("status") ?? undefined));
  r.post("/api/hr/record-requests/:id/decision", ctx => hrOrg.decideRecordRequest(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/hr/data-groups", ctx => hrOrg.dataGroups(ctx.user!));
  r.post("/api/hr/employees/:no/skills", ctx => hrOrg.setSkill(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/hr/employees/:no/experiences", ctx => hrOrg.addExperience(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/hr/employees/:no/documents", ctx => hrOrg.addDocument(ctx.user!, ctx.params.no, ctx.body));
  r.get("/api/hr/documents/:id", ctx => hrOrg.viewDocument(ctx.user!, id(ctx.params.id)));
  r.get("/api/hr/documents/:id/print", async ctx => {
    const { pdf, filename } = await hrOrg.printDocument(ctx.user!, id(ctx.params.id));
    ctx.res.writeHead(200, { "content-type": "application/pdf", "content-length": pdf.length, "content-disposition": `inline; filename="${filename}"`, "cache-control": "no-store" });
    ctx.res.end(pdf);
  });
  r.get("/api/hr/workforce", ctx => hrOrg.workforce(ctx.user!));
  r.get("/api/hr/workforce/forecast", ctx => hrOrg.jobsForecast(ctx.user!, Number(ctx.query.get("years") ?? 5)));
  r.get("/api/hr/reports/employees", async ctx => { const rows = await hrOrg.employeeListing(ctx.user!, ctx.query); return maybeCsv(ctx, rows, "employee-listing", rows.length ? Object.keys(rows[0]) : ["empty"]); });
  r.get("/api/hr/reports/positions", async ctx => { const rows = await hrOrg.positionsListing(ctx.user!, ctx.query); return maybeCsv(ctx, rows, "position-listing", rows.length ? Object.keys(rows[0]) : ["empty"]); });
  r.get("/api/hr/leave", ctx => listLeave(ctx.user!));
  r.post("/api/hr/leave", ctx => requestLeave(ctx.user!, ctx.body));
  r.post("/api/hr/leave/:id/decision", ctx => decideLeave(ctx.user!, id(ctx.params.id), ctx.body));

  // GRP 1 – Budget preparation
  r.get("/api/budget-calls", ctx => listCalls(ctx.user!));
  r.post("/api/budget-calls", ctx => createCall(ctx.user!, ctx.body));
  r.get("/api/budget-calls/ministries", ctx => ministries(ctx.user!));
  r.get("/api/budget-calls/units", ctx => units(ctx.user!));
  r.post("/api/budget-calls/:id/enact", ctx => enact(ctx.user!, id(ctx.params.id), ctx.body));
  // three-year budget (MTEF)
  r.post("/api/budget-calls/:id/framework", ctx => setFramework(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/budget-calls/:id/framework/approve", ctx => approveFramework(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/budget-calls/:id/mtef", ctx => mtefReport(ctx.user!, id(ctx.params.id)));
  r.post("/api/budget-submissions/:id/prefill", ctx => prefillFromBaseline(ctx.user!, id(ctx.params.id)));
  // GFS 2014 and COFOG: the bridge from the national chart, and the reports
  const GFS_COLS = ["code", "gfs", "en", "ar", "fr", "budget", "actual", "rate"];
  r.get("/api/gfs/codes", () => referenceCodes(), { roles: GFS_READERS });
  r.get("/api/gfs/bridge", ctx => bridge(ctx.user!));
  r.post("/api/gfs/map", ctx => setMapping(ctx.user!, ctx.body));
  r.get("/api/gfs/statement", async ctx => { const s = await gfsStatement(ctx.user!, ctx.query.get("year")); return wantsExport(ctx) ? maybeCsv(ctx, s.rows, `gfs-cash-statement-${s.year}`, GFS_COLS) : s; });
  r.get("/api/gfs/economic", async ctx => { const s = await gfsEconomic(ctx.user!, ctx.query.get("year")); return wantsExport(ctx) ? maybeCsv(ctx, s.rows, `gfs-economic-${s.year}`, GFS_COLS) : s; });
  r.get("/api/gfs/functional", async ctx => { const s = await gfsFunctional(ctx.user!, ctx.query.get("year")); return wantsExport(ctx) ? maybeCsv(ctx, s.rows, `cofog-${s.year}`, GFS_COLS) : s; });
  r.get("/api/gfs/matrix", ctx => gfsMatrix(ctx.user!, ctx.query.get("year"), ctx.query.get("measure")));
  r.get("/api/budget-submissions/:id", ctx => getSubmission(ctx.user!, id(ctx.params.id)));
  r.post("/api/budget-submissions/:id/lines", ctx => saveLines(ctx.user!, id(ctx.params.id), ctx.body.lines));
  r.post("/api/budget-submissions/:id/submit", ctx => submitBudget(ctx.user!, id(ctx.params.id)));
  r.post("/api/budget-submissions/:id/decision", ctx => decideSubmission(ctx.user!, id(ctx.params.id), ctx.body));

  // Payment requests (D1)
  r.get("/api/documents", ctx => listDocuments(ctx.user!, ctx.query.get("scope") ?? "all"));
  r.post("/api/documents", ctx => createDocument(ctx.user!, ctx.body));
  r.get("/api/documents/:id", ctx => getDocument(ctx.user!, id(ctx.params.id)));
  r.post("/api/documents/:id/submit", ctx => submitDocument(ctx.user!, id(ctx.params.id), ctx.body.version));
  r.post("/api/documents/:id/amend", ctx => amendDocument(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/documents/:id/actions/:action", ctx => {
    const action = ctx.params.action as Action;
    if (!ACTIONS.includes(action)) throw badRequest("document.unknown_action");
    return actOnDocument(ctx.user!, id(ctx.params.id), action, ctx.body);
  });

  // Notifications
  r.get("/api/notifications", ctx => listNotifications(ctx.user!));
  r.post("/api/notifications/:id/read", async ctx => { await markRead(ctx.user!, id(ctx.params.id)); return { ok: true }; });

  // Audit (auditors and admins see all; others see the trail of a document they can open)
  r.get("/api/audit", async ctx => {
    const u = ctx.user!;
    const entity = ctx.query.get("entity") ?? undefined, entityId = ctx.query.get("entityId") ?? undefined;
    if (!["AUDITOR", "ADMIN"].includes(u.role)) {
      if (entity !== "document" || !entityId) throw forbidden();
      await getDocument(u, id(entityId)); // throws if not visible
    }
    return listAudit(entity, entityId);
  });
  r.get("/api/audit/verify", () => verifyChain(), { roles: ["AUDITOR", "ADMIN"] });

  // Syria-specific: electronic signatures (Law 3/2014), virements (Decree 54/2006), currencies, legacy data in old pounds
  r.get("/api/signatures/verify", () => verifyAllSignatures(), { roles: ["AUDITOR", "ADMIN"] });
  r.get("/api/documents/:id/signatures", async ctx => { await getDocument(ctx.user!, id(ctx.params.id)); return verifyDocumentSignatures(id(ctx.params.id)); });
  r.get("/api/virements", ctx => listVirements(ctx.user!));
  r.post("/api/virements", ctx => requestVirement(ctx.user!, ctx.body));
  r.post("/api/virements/:id/decision", ctx => decideVirement(ctx.user!, id(ctx.params.id), ctx.body));
  // the configured country: name, currency, and the legal basis of each configurable feature
  r.get("/api/pack", () => packInfo(), { auth: false });
  r.get("/api/currency", async () => ({ redenomination: await redenomination(), rates: await rateTable() }));
  r.post("/api/loaders/:kind", ctx => {
    if (!["budget", "employees"].includes(ctx.params.kind)) throw badRequest("load.unknown_kind");
    if (typeof ctx.body.csv !== "string" || ctx.body.csv.length > 5_000_000) throw badRequest("load.csv_required");
    return load(ctx.params.kind as any, ctx.body.csv, { commit: !!ctx.body.commit, oldPounds: !!ctx.body.oldPounds, actor: ctx.user!.username });
  }, { roles: ["ADMIN"] });

  // Data migration from the legacy systems (CSV or Excel, dry run, batches, reconciliation, rollback)
  // official printed forms (PDF); the record's own permissions apply
  r.get("/api/print/:form/:id", async ctx => {
    const proto = process.env.TRUST_PROXY === "1" ? String(ctx.req.headers["x-forwarded-proto"] ?? "http").split(",")[0] : "http";
    const base = process.env.PUBLIC_URL ?? `${proto}://${ctx.req.headers.host ?? "localhost"}`;
    const { pdf, filename, code, copyNo } = await printForm(ctx.user!, ctx.params.form, ctx.params.id, ctx.query.get("lang") ?? "ar", base);
    ctx.res.writeHead(200, { "content-type": "application/pdf", "content-length": pdf.length, "content-disposition": `inline; filename="${filename}"`, "cache-control": "no-store",
      "x-zc-verify-code": code, "x-zc-copy": String(copyNo) });
    ctx.res.end(pdf);
  });
  r.get("/api/print/:form/:id/history", ctx => printHistory(ctx.params.form, ctx.params.id), { roles: ["ADMIN", "AUDITOR", "TREASURY_HQ"] });
  r.get("/api/migration/kinds", ctx => migrationKinds(ctx.user!));
  r.get("/api/migration/batches", ctx => migrationBatches(ctx.user!));
  r.get("/api/migration/templates/:kind", ctx => {
    const csv = migrationTemplate(ctx.params.kind);
    ctx.res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="zenithcore-${ctx.params.kind}-template.csv"` });
    ctx.res.end(csv);
  }, { roles: ["ADMIN", "AUDITOR"] });
  r.post("/api/migration/:kind", ctx => migrate(ctx.user!, ctx.params.kind, ctx.body));
  r.post("/api/migration/batches/:id/rollback", ctx => rollbackBatch(ctx.user!, id(ctx.params.id), ctx.body));

  // Rules (configuration)
  r.get("/api/rules", async () => ({ keys: Object.fromEntries(Object.entries(RULE_KEYS).map(([k, v]) => [k, v.describe])), rules: await listRules() }));
  r.post("/api/rules", ctx => tx(c => setRule(c, ctx.user!.username, ctx.body)), { roles: ["ADMIN"] });

  // clockings from the attendance terminals (partner API)
  r.post("/api/v1/attendance/clockings", async ctx => {
    const client = await clientFromKey(ctx.req, "attendance.write");
    const out = await idempotentInbound({
      client, msgType: "attendance.clockings", key: ctx.req.headers["idempotency-key"] as string | undefined, body: ctx.body,
      correlationId: ctx.correlationId, res: ctx.res, run: () => att.ingestClockings(client.id, ctx.correlationId, ctx.body),
    });
    send(ctx.res, out.status, out.body);
  }, { auth: false });
  // D2 – inbound partner API (API key + Idempotency-Key + correlation ID; no user session)
  r.post("/api/v1/moad/personnel", async ctx => {
    const client = await clientFromKey(ctx.req, "moad.personnel.write");
    const out = await idempotentInbound({
      client, msgType: "moad.personnel", key: ctx.req.headers["idempotency-key"] as string | undefined, body: ctx.body,
      correlationId: ctx.correlationId, res: ctx.res, run: () => ingestPersonnel(client.id, ctx.correlationId, ctx.body),
    });
    send(ctx.res, out.status, out.body);
  }, { auth: false });

  // FMIS – revenue management
  r.get("/api/revenue/classification", ctx => revenueSetup.listCodes(ctx.user!));
  r.post("/api/revenue/classification", ctx => revenueSetup.saveCode(ctx.user!, ctx.body));
  r.get("/api/revenue/governorates", ctx => revenueSetup.listGovernorates(ctx.user!));
  r.post("/api/revenue/governorates", ctx => revenueSetup.saveGovernorate(ctx.user!, ctx.body));
  r.get("/api/revenue/tax-offices", ctx => revenueSetup.listTaxOffices(ctx.user!));
  r.get("/api/revenue/collectors", ctx => revenueSetup.listCollectors(ctx.user!));
  r.post("/api/revenue/collectors", ctx => revenueSetup.saveCollector(ctx.user!, ctx.body));
  r.post("/api/revenue/collectors/:no/remove", ctx => revenueSetup.removeCollector(ctx.user!, ctx.params.no, ctx.body));
  r.get("/api/revenue/banks", ctx => revenueSetup.listBanks(ctx.user!));
  r.post("/api/revenue/banks", ctx => revenueSetup.saveBank(ctx.user!, ctx.body));
  r.post("/api/revenue/banks/:code/delete", ctx => revenueSetup.deleteBank(ctx.user!, ctx.params.code));
  r.get("/api/revenue/control-accounts", ctx => revenueSetup.controlAccounts(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.get("/api/revenue/plans", ctx => revenueSetup.listPlans(ctx.user!, Number(ctx.query.get("year") ?? new Date().getUTCFullYear())));
  r.post("/api/revenue/plans", ctx => revenueSetup.setPlan(ctx.user!, ctx.body));
  r.post("/api/revenue/plans/import", ctx => revenueSetup.importPlans(ctx.user!, ctx.body));
  r.get("/api/revenue/plans/history", ctx => revenueSetup.planHistory(ctx.user!, Number(ctx.query.get("year")), ctx.query.get("code") ?? "", ctx.query.get("governorate") ?? undefined));
  r.get("/api/revenue/taxpayers", ctx => revenueSetup.listTaxpayers(ctx.user!, ctx.query.get("q") ?? undefined));
  r.post("/api/revenue/taxpayers", ctx => revenueSetup.registerTaxpayer(ctx.user!, ctx.body));
  r.get("/api/revenue/taxpayers/:tin", ctx => revenueSetup.taxpayerAccount(ctx.user!, ctx.params.tin));
  r.post("/api/revenue/taxpayers/:tin/assessments", ctx => revenueSetup.assess(ctx.user!, ctx.params.tin, ctx.body));
  r.get("/api/revenue/files", ctx => revenue.listFiles(ctx.user!));
  r.post("/api/revenue/files", ctx => revenue.uploadPaymentOrders(ctx.user!, ctx.body));
  r.get("/api/revenue/files/:id/orders", ctx => revenue.fileOrders(ctx.user!, id(ctx.params.id)));
  r.post("/api/revenue/files/:id/post", ctx => revenue.postFile(ctx.user!, id(ctx.params.id)));
  r.get("/api/revenue/statements", ctx => revenue.listStatements(ctx.user!));
  r.post("/api/revenue/statements", ctx => revenue.enterStatement(ctx.user!, ctx.body));
  r.post("/api/revenue/statements/:id/banked", ctx => revenue.confirmBanking(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/revenue/fx-advices", ctx => revenue.recordFxAdvice(ctx.user!, ctx.body));
  r.get("/api/revenue/pending", ctx => revenue.pending(ctx.user!));
  r.post("/api/revenue/sharing", ctx => revenue.runSharing(ctx.user!, ctx.body));
  r.post("/api/revenue/sharing/manual", ctx => revenue.shareManually(ctx.user!, ctx.body));
  r.post("/api/revenue/reclassify", ctx => revenue.reclassify(ctx.user!, ctx.body));
  r.post("/api/revenue/office-transfer", ctx => revenue.transferOffice(ctx.user!, ctx.body));
  r.get("/api/revenue/refunds", ctx => revenue.listRefunds(ctx.user!));
  r.post("/api/revenue/refunds", ctx => revenue.requestRefund(ctx.user!, ctx.body));
  r.post("/api/revenue/refunds/:id/decision", ctx => revenue.decideRefund(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/revenue/year-end/:year", ctx => revenue.yearEndCheck(ctx.user!, Number(ctx.params.year)));
  r.get("/api/revenue/years", ctx => revenueYears.listYears(ctx.user!));
  r.post("/api/revenue/years", ctx => revenueYears.openYear(ctx.user!, ctx.body));
  r.post("/api/revenue/years/:year/close", ctx => revenueYears.closeYear(ctx.user!, Number(ctx.params.year), ctx.body));
  r.get("/api/revenue/districts", ctx => revenueSetup.listDistricts(ctx.user!, ctx.query.get("governorate") ?? undefined));
  r.post("/api/revenue/districts", ctx => revenueSetup.saveDistrict(ctx.user!, ctx.body));
  r.post("/api/revenue/tax-offices/:code/district", ctx => revenueSetup.setOfficeDistrict(ctx.user!, ctx.params.code, ctx.body));
  r.get("/api/revenue/fee-services", ctx => revenueFees.listServices(ctx.user!));
  r.post("/api/revenue/fee-services", ctx => revenueFees.saveService(ctx.user!, ctx.body));
  r.get("/api/revenue/fee-documents", ctx => revenueFees.listDocuments(ctx.user!, ctx.query.get("q") ?? undefined));
  r.post("/api/revenue/fee-documents", ctx => revenueFees.issueDocument(ctx.user!, ctx.body));
  r.post("/api/revenue/fee-documents/:id/send", ctx => revenueFees.resend(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/revenue/fee-documents/:id/revoke", ctx => revenueFees.revoke(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/revenue/fee-documents/:id/print", async ctx => pdfOut(ctx, await revenueFees.printDocument(ctx.user!, id(ctx.params.id), ctx.query.get("lang") ?? "ar", baseOf(ctx))));
  r.get("/api/messages", ctx => outbox.listMessages(ctx.user!, { status: ctx.query.get("status") ?? undefined, entityRef: ctx.query.get("ref") ?? undefined }));
  r.post("/api/messages/:id/retry", ctx => outbox.retryMessage(ctx.user!, id(ctx.params.id)));
  r.get("/api/revenue/reports", ctx => revenueReportList());
  r.get("/api/revenue/reports/:key", async ctx => { const rows = await revenueReport(ctx.user!, ctx.params.key, ctx.query); return maybeCsv(ctx, rows, `revenue-${ctx.params.key}`, rows.length ? Object.keys(rows[0]) : ["empty"]); });
  // payment orders sent by the payment system (API key, Idempotency-Key)
  r.post("/api/v1/revenue/payment-orders", async ctx => {
    const client = await clientFromKey(ctx.req, "revenue.write");
    const out = await idempotentInbound({
      client, msgType: "revenue.payment_orders", key: ctx.req.headers["idempotency-key"] as string | undefined, body: ctx.body, correlationId: ctx.correlationId, res: ctx.res,
      run: async (): Promise<any> => ({ status: 200, body: await revenue.importPaymentOrders(client.id, { ...ctx.body, raw: JSON.stringify(ctx.body) }, "PAYMENT_SYSTEM", ctx.correlationId), businessRef: ctx.body?.bankCode }),
    });
    send(ctx.res, out.status, out.body);
  }, { auth: false });

  // FMIS 6 – debt and aid management
  r.get("/api/debt/overview", ctx => debtRep.overview(ctx.user!));
  r.get("/api/debt/reference", ctx => debtReg.reference(ctx.user!));
  r.get("/api/debt/lenders", ctx => debtReg.listLenders(ctx.user!));
  r.post("/api/debt/lenders", ctx => debtReg.saveLender(ctx.user!, ctx.body));
  r.get("/api/debt/instruments", ctx => debtReg.listInstruments(ctx.user!, ctx.query));
  r.post("/api/debt/instruments", ctx => debtReg.createInstrument(ctx.user!, ctx.body));
  r.post("/api/debt/instruments/import", ctx => debtReg.importInstruments(ctx.user!, ctx.body));
  r.get("/api/debt/instruments/:id", ctx => debtReg.getInstrument(ctx.user!, id(ctx.params.id)));
  r.post("/api/debt/instruments/:id", ctx => debtReg.updateInstrument(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/instruments/:id/tranches", ctx => debtReg.addTranche(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/instruments/:id/validate", ctx => debtReg.validateInstrument(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/instruments/:id/close", ctx => debtReg.closeInstrument(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/instruments/:id/drawdowns", ctx => debtReg.saveDrawdowns(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/instruments/:id/schedule", ctx => debtReg.regenerate(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/instruments/:id/aid-lines", ctx => debtReg.setAidLines(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/instruments/:id/calls", ctx => debt.recordCall(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/tranches/:id/amend", ctx => debtReg.amendTranche(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/tranches/:id/obligations", ctx => debtReg.addObligation(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/tranches/:id/disbursements", ctx => debt.recordDisbursement(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/tranches/:id/loan-disbursement", ctx => debt.requestLoanDisbursement(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/debt/obligations", async ctx => { const rows = await debtReg.listObligations(ctx.user!, ctx.query); return maybeCsv(ctx, rows, "debt-obligations", rows.length ? Object.keys(rows[0]) : ["empty"]); });
  r.post("/api/debt/obligations/:id/billing", ctx => debtReg.recordBilling(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/obligations/:id/payment-request", ctx => debt.requestPayment(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/obligations/:id/payments", ctx => debt.recordPayment(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/obligations/:id/repayment", ctx => debt.recordRepayment(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/billing/import", ctx => debtReg.importBilling(ctx.user!, ctx.body));
  r.post("/api/debt/disbursements/:id/reverse", ctx => debt.reverseDisbursement(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/disbursements/:id/match", ctx => debt.matchDisbursement(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/debt/bank-credits", ctx => debt.unmatchedCredits(ctx.user!));
  r.get("/api/debt/payment-requests", ctx => debt.listRequests(ctx.user!, ctx.query.get("status") ?? undefined));
  r.post("/api/debt/payment-requests/:id/decision", ctx => debt.decideRequest(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/payment-requests/:id/cancel", ctx => debt.cancelRequest(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/payment-requests/:id/send", ctx => debt.sendRequest(ctx.user!, id(ctx.params.id), ctx.correlationId));
  r.post("/api/debt/arrears", ctx => debt.registerArrears(ctx.user!, ctx.body));
  r.get("/api/debt/calls", ctx => debt.listCalls(ctx.user!));
  r.post("/api/debt/calls/:id/verify", ctx => debt.verifyCall(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/debt/invoices", ctx => debt.issueInvoices(ctx.user!, ctx.body));
  r.get("/api/debt/receivables", ctx => debt.listReceivables(ctx.user!, ctx.query.get("status") ?? undefined));
  r.post("/api/debt/receivables/transfer", ctx => debt.transferSchedules(ctx.user!, ctx.body));
  r.get("/api/debt/aid-memo", ctx => debtReg.listMemoItems(ctx.user!));
  r.post("/api/debt/aid-memo", ctx => debtReg.addMemoItem(ctx.user!, ctx.body));
  r.post("/api/debt/aid-assets", ctx => debtReg.reportAidAssets(ctx.user!, ctx.body));
  r.get("/api/debt/special-accounts", ctx => debtReg.specialAccounts(ctx.user!));
  r.post("/api/debt/special-accounts", ctx => debtReg.openSpecialAccount(ctx.user!, ctx.body));
  r.get("/api/debt/ceilings", ctx => debtReg.listCeilings(ctx.user!));
  r.post("/api/debt/ceilings", ctx => debtReg.setCeiling(ctx.user!, ctx.body));
  r.get("/api/debt/macro", ctx => debtReg.listMacro(ctx.user!));
  r.post("/api/debt/macro", ctx => debtReg.setMacro(ctx.user!, ctx.body));
  r.get("/api/debt/proposals", ctx => debt.listProposals(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/debt/proposals", ctx => debt.sendProposals(ctx.user!, ctx.body, debtRep.budgetForecast));
  r.post("/api/debt/proposals/:id/decision", ctx => debt.decideProposal(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/debt/reports", () => debtRep.reportList());
  r.get("/api/debt/reports/:key", async ctx => { const rows = await debtRep.runReport(ctx.user!, ctx.params.key, ctx.query); return maybeCsv(ctx, rows, `debt-${ctx.params.key}`, rows.length ? Object.keys(rows[0]) : ["empty"]); });
  r.post("/api/debt/analysis/new-borrowing", ctx => debtRep.newBorrowing(ctx.user!, ctx.body));
  r.get("/api/debt/analysis/sensitivity", ctx => debtRep.sensitivity(ctx.user!, ctx.query));
  r.get("/api/debt/query", () => debtRep.queryCatalogue());
  r.post("/api/debt/query", async ctx => { const rows = await debtRep.adHocQuery(ctx.user!, ctx.body); return maybeCsv(ctx, rows, "debt-query", rows.length ? Object.keys(rows[0]) : ["empty"]); });
  // the external debt management system (DMFAS at the Ministry or the Central Bank): online and batch, API key
  r.post("/api/v1/debt/instruments", async ctx => {
    const client = await clientFromKey(ctx.req, "debt.write");
    const out = await idempotentInbound({
      client, msgType: "debt.instruments", key: ctx.req.headers["idempotency-key"] as string | undefined, body: ctx.body, correlationId: ctx.correlationId, res: ctx.res,
      run: async (): Promise<any> => ({ status: 200, body: await debtReg.inboundFromDms(client.id, ctx.body), businessRef: ctx.body?.instrument?.externalRef ?? `batch:${ctx.body?.instruments?.length ?? 0}` }),
    });
    send(ctx.res, out.status, out.body);
  }, { auth: false });
  r.get("/api/v1/debt/transactions", async ctx => {
    await clientFromKey(ctx.req, "debt.read");
    return debt.transactionsSince(ctx.query.get("since") ?? "");
  }, { auth: false });

  // GRP 8 – pensions
  r.get("/api/pensions/cases", ctx => pensions.listCases(ctx.user!));
  r.post("/api/pensions/cases", ctx => pensions.prepareCase(ctx.user!, ctx.body));
  r.post("/api/pensions/cases/:id/verify", ctx => pensions.verifyCase(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/pensions/cases/:id/approve", ctx => pensions.approveCase(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/pensions/pensioners", ctx => pensions.listPensioners(ctx.user!));
  r.get("/api/pensions/pensioners/:no", ctx => pensions.pensionerDetail(ctx.user!, ctx.params.no));
  r.post("/api/pensions/pensioners/:no/finalise", ctx => pensions.finalise(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/pensions/pensioners/:no/death", ctx => pensions.recordDeath(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/pensions/pensioners/:no/status", ctx => pensions.setStatus(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/pensions/pensioners/:no/life-certificate", ctx => pensions.lifeCertificate(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/pensions/pensioners/:no/overpayments", ctx => pensions.createOverpayment(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/pensions/overpayments/:ref/refund", ctx => pensions.recordRefund(ctx.user!, ctx.params.ref, ctx.body));
  r.post("/api/pensions/overpayments/:ref/write-off", ctx => pensions.writeOff(ctx.user!, ctx.params.ref, ctx.body));
  r.get("/api/pensions/runs", ctx => pensions.listRuns(ctx.user!));
  r.post("/api/pensions/runs", ctx => pensions.calculateRun(ctx.user!, ctx.body));
  r.get("/api/pensions/runs/:id", ctx => pensions.getRun(ctx.user!, id(ctx.params.id)));
  r.post("/api/pensions/runs/:id/approve", ctx => pensions.approveRun(ctx.user!, id(ctx.params.id)));
  r.get("/api/pensions/transfers/:id/detail", async ctx => { const rows = await transferDetail(ctx.user!, id(ctx.params.id), "pension"); return maybeCsv(ctx, rows, `pension-transfer-${ctx.params.id}`, rows.length ? Object.keys(rows[0]) : ["empty"]); });
  r.post("/api/pensions/transfers/:id/send", ctx => sendTransfer(ctx.user!, id(ctx.params.id), ctx.correlationId, "pension"));
  r.post("/api/pensions/transfers/:id/cash-paid", ctx => confirmCashPaid(ctx.user!, id(ctx.params.id), ctx.body, "pension"));
  r.get("/api/pensions/forecast", ctx => pensions.forecast(ctx.user!, Number(ctx.query.get("years") ?? 5)));
  r.get("/api/pensions/report", ctx => pensions.report(ctx.user!, ctx.query.get("from") ?? "", ctx.query.get("to") ?? ""));

  // GRP 7 – results from the biometric identification system (no session; API key + Idempotency-Key)
  for (const [path, msgType, run] of [["/api/v1/biometrics/enrolments", "biometric.enrolment", ingestEnrolment], ["/api/v1/biometrics/verifications", "biometric.verification", ingestVerification]] as const) {
    r.post(path, async ctx => {
      const client = await clientFromKey(ctx.req, "biometric.write");
      const out = await idempotentInbound({
        client, msgType, key: ctx.req.headers["idempotency-key"] as string | undefined, body: ctx.body,
        correlationId: ctx.correlationId, res: ctx.res, run: (): Promise<any> => run(client.id, ctx.correlationId, ctx.body),
      });
      send(ctx.res, out.status, out.body);
    }, { auth: false });
  }
  r.get("/api/biometrics/overview", ctx => biometricOverview(ctx.user!));
  r.get("/api/biometrics/cases", ctx => listCases(ctx.user!, ctx.query.get("status") ?? undefined));
  r.post("/api/biometrics/cases/:id/decision", ctx => decideCase(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/biometrics/activity", ctx => biometricActivity(ctx.user!));
  r.get("/api/biometrics/employees/:no", ctx => employeeBiometrics(ctx.user!, ctx.params.no));
  r.get("/api/biometrics/stations", ctx => listStations(ctx.user!));
  r.post("/api/biometrics/stations", ctx => addStation(ctx.user!, ctx.body));
  r.post("/api/biometrics/stations/:id/active", ctx => setStationActive(ctx.user!, ctx.params.id, ctx.body));
  // demonstration only: a simulated enrolment station sending through the same partner interface
  r.post("/api/demo/biometric-station", async ctx => {
    if (process.env.DEMO_MODE !== "1") throw forbidden();
    return simulateStation(ctx.user!, ctx.body, ctx.correlationId, ctx.res);
  });

  // D2 – monitoring console
  r.get("/api/integration/messages", ctx => listMessages({
    status: ctx.query.get("status") ?? undefined, partner: ctx.query.get("partner") ?? undefined,
    direction: ctx.query.get("direction") ?? undefined, correlationId: ctx.query.get("correlationId") ?? undefined,
  }), { roles: MONITOR });
  r.get("/api/integration/messages/:id", ctx => getMessage(id(ctx.params.id)), { roles: MONITOR });
  r.get("/api/integration/summary", () => summary(), { roles: MONITOR });
  // RFP 2.17: OAuth 2.0 client credentials, key rotation, client certificates, versioning
  r.post("/api/oauth/token", async ctx => {
    ctx.res.setHeader("cache-control", "no-store");
    try { return await issueToken(ctx.req, ctx.body); }
    catch (e: any) { if (e instanceof AppError) { send(ctx.res, e.status, { error: e.code }, { "cache-control": "no-store" }); return; } throw e; }
  }, { auth: false });
  r.get("/api/v1/meta", () => ({ ...API_VERSION, auth: ["oauth2-client-credentials", "api-key"], tokenUrl: "/api/oauth/token", formats: { text: "UTF-8", dates: "ISO 8601", amounts: "ISO 4217 currency codes" } }), { auth: false });
  // RFP 2.18: offline devices, their queues and the exception queue
  r.post("/api/me/offline-sync", ctx => offline.reportSync(ctx.user!, ctx.body, String(ctx.req.headers["user-agent"] ?? "")));
  r.post("/api/me/offline-exceptions", ctx => offline.reportException(ctx.user!, ctx.body));
  r.get("/api/offline/status", ctx => offline.status(ctx.user!));
  r.post("/api/offline/exceptions/:id/decision", ctx => offline.decideException(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/integration/clients", () => listClients(), { roles: MONITOR });
  r.post("/api/integration/clients/:id/rotate", ctx => tx(async c => {
    const out = await rotateKey(c, ctx.params.id);
    await audit(c, { actor: ctx.user!.username, action: "integration.key_rotated", entity: "api_client", entityId: ctx.params.id, data: { keyVersion: out.keyVersion } });
    return out;
  }), { roles: ["ADMIN"] });
  r.post("/api/integration/clients/:id/certificate", ctx => tx(async c => {
    const out = await setCertificate(c, ctx.params.id, ctx.body?.fingerprint ?? null);
    await audit(c, { actor: ctx.user!.username, action: "integration.certificate_set", entity: "api_client", entityId: ctx.params.id, data: out });
    return out;
  }), { roles: ["ADMIN"] });
  // Syria Budget Transparency Portal: budget execution by ministry and economic classification
  r.get("/api/v1/transparency/budget-execution", async ctx => {
    const client = await clientFromKey(ctx.req, "transparency.read");
    const rows = await budgetExecution({ id: 0, username: `client:${client.id}`, role: "AUDITOR", orgId: "COFC", name: client.name, iat: Date.now() } as any);
    const by = new Map<string, any>();
    for (const r of rows) {
      const k = `${r.ministry_id}|${String(r.economic).slice(0, 2)}|${r.currency}`;
      const a = by.get(k) ?? { ministry: r.ministry_id, economicChapter: String(r.economic).slice(0, 2), currency: r.currency, originalBudget: 0, revisedBudget: 0, committed: 0, paid: 0 };
      a.originalBudget += r.original_allotment; a.revisedBudget += r.allotment; a.committed += r.committed + r.authorised; a.paid += r.paid;
      by.set(k, a);
    }
    await db().query(`INSERT INTO integration_messages (direction, partner, msg_type, correlation_id, status, http_status, request, business_ref) VALUES ('OUT', $1, 'transparency.budget_execution', $2, 'PROCESSED', 200, '{}', $3)`,
      [client.id, ctx.correlationId, String(by.size)]);
    return { asOf: new Date().toISOString(), sample: process.env.DEMO_MODE === "1", lines: [...by.values()] };
  }, { auth: false });
  r.post("/api/integration/messages/:id/retry", async ctx => {
    const m = await getMessage(id(ctx.params.id));
    if (m.status !== "DEAD_LETTER" || m.msg_type !== "pacs.008") throw badRequest("integration.not_retryable");
    const po = (await listPaymentOrders(ctx.user!)).find((p: any) => p.ref === m.business_ref);
    if (!po) throw badRequest("integration.not_retryable");
    return sendPaymentOrder(ctx.user!, po.id, ctx.correlationId);
  }, { roles: ["ADMIN", "TREASURY_HQ"] });
  r.get("/api/moad/match", () => payrollMatch(), { roles: ["ADMIN", "AUDITOR", "TREASURY_HQ"] });
  r.get("/api/config", async () => {
    const cfg = sso.ssoConfig(), pol = await sec.policy();
    return { demoMode: process.env.DEMO_MODE === "1", cbsSandboxUrl: process.env.DEMO_MODE === "1" ? (process.env.CBS_PUBLIC_URL ?? cbsUrl()) + "/sandbox" : null,
      sso: cfg ? { label: cfg.label, sandbox: cfg.sandbox } : null, idleMinutes: pol.idleMinutes };
  }, { auth: false }); // read by the sign-in screen (single sign-on button)

  // D3 – payment execution and reconciliation
  r.get("/api/payment-orders", ctx => listPaymentOrders(ctx.user!, ctx.query.get("status") ?? undefined));
  r.get("/api/payment-orders/:id", ctx => getPaymentOrder(ctx.user!, id(ctx.params.id)));
  r.post("/api/payment-orders/:id/send", ctx => sendPaymentOrder(ctx.user!, id(ctx.params.id), ctx.correlationId));
  r.post("/api/payment-orders/:id/reissue", ctx => reissuePaymentOrder(ctx.user!, id(ctx.params.id), ctx.body));
  r.post("/api/payments/poll-returns", ctx => pollReturns(ctx.user!.username, ctx.correlationId), { roles: ["ADMIN", "TREASURY_HQ"] });
  r.get("/api/bank-accounts", () => listBankAccounts(), { roles: ["ADMIN", "AUDITOR", "TREASURY_HQ", "REGIONAL_TREASURY"] });
  r.post("/api/reconciliation/import", ctx => importStatement(ctx.user!, ctx.body, ctx.correlationId));
  r.get("/api/reconciliation", ctx => getReconciliation(ctx.user!, ctx.query.get("accountId") ?? "", ctx.query.get("period") ?? quarterOf(new Date().toISOString().slice(0, 10)).period));
  r.post("/api/reconciliation/lines/:id/explain", ctx => explainLine(ctx.user!, id(ctx.params.id), ctx.body.note));
  r.post("/api/reconciliation/complete", ctx => completeReconciliation(ctx.user!, ctx.body.accountId, ctx.body.period));

  // D4 – users, roles and delegation
  r.post("/api/me/password", ctx => changePassword(ctx.user!, ctx.body.current, ctx.body.next));
  r.get("/api/users", () => listUsers(), { roles: ["ADMIN", "AUDITOR"] });
  r.get("/api/orgs", () => listOrgs(), { roles: ["ADMIN", "AUDITOR"] });
  r.post("/api/users", ctx => createUser(ctx.user!, ctx.body), { roles: ["ADMIN"] });
  r.post("/api/users/:id", ctx => updateUser(ctx.user!, id(ctx.params.id), ctx.body), { roles: ["ADMIN"] });
  r.post("/api/users/:id/access", ctx => groups.setAccess(ctx.user!, id(ctx.params.id), ctx.body), { roles: ["ADMIN"] });
  r.get("/api/user-groups", ctx => groups.listGroups(ctx.user!), { roles: ["ADMIN", "AUDITOR"] });
  r.get("/api/access-profiles", ctx => groups.listProfiles(ctx.user!), { roles: ["ADMIN", "AUDITOR"] });
  r.post("/api/access-profiles", ctx => groups.saveProfile(ctx.user!, null, ctx.body), { roles: ["ADMIN"] });
  r.post("/api/access-profiles/:code", ctx => groups.saveProfile(ctx.user!, ctx.params.code, ctx.body), { roles: ["ADMIN"] });
  r.post("/api/access-profiles/:code/delete", ctx => groups.deleteProfile(ctx.user!, ctx.params.code), { roles: ["ADMIN"] });
  r.get("/api/delegations", ctx => listDelegations(ctx.user!));
  r.post("/api/delegations", ctx => createDelegation(ctx.user!, ctx.body));
  r.post("/api/delegations/:id/revoke", ctx => revokeDelegation(ctx.user!, id(ctx.params.id)));

  // D4 – reports and the auditor's workspace
  r.get("/api/reports/budget-execution", async ctx => maybeCsv(ctx, await budgetExecution(ctx.user!), "budget-execution",
    ["line", "ministry_id", "spending_unit_id", "economic", "programme", "name_en", "name_ar", "allotment", "in_approval", "authorised", "committed", "paid", "available", "execution"]));
  r.get("/api/reports/payments", async ctx => {
    const today = new Date().toISOString().slice(0, 10);
    return maybeCsv(ctx, await paymentsReport(ctx.user!, ctx.query.get("from") ?? `${today.slice(0, 4)}-01-01`, ctx.query.get("to") ?? today), "payments",
      ["ref", "request", "spending_unit_id", "budget_line_id", "beneficiary_name", "beneficiary_iban", "amount", "status", "cbs_status", "cbs_reason", "end_to_end_id", "created_at", "settled_at", "returned_at"]);
  });
  r.get("/api/audit/search", async ctx => maybeCsv(ctx, await auditSearch({
    actor: ctx.query.get("actor") ?? undefined, action: ctx.query.get("action") ?? undefined, entity: ctx.query.get("entity") ?? undefined,
    from: ctx.query.get("from") ?? undefined, to: ctx.query.get("to") ?? undefined, limit: Number(ctx.query.get("limit")) || undefined,
  }), "audit-trail", ["id", "ts", "actor", "action", "entity", "entity_id", "data", "hash"]), { roles: ["AUDITOR", "ADMIN"] });
  r.get("/api/audit/exceptions", () => exceptions(), { roles: ["AUDITOR", "ADMIN"] });

  // Official receipts
  r.get("/api/revenue-codes", () => revenueCodes());
  r.get("/api/receipts/sharing", ctx => revenueSharing(ctx.user!));
  r.get("/api/receipts", ctx => listReceipts(ctx.user!));
  r.post("/api/receipts", ctx => issueReceipt(ctx.user!, ctx.body));
  r.post("/api/receipts/:id/cancel", ctx => cancelReceipt(ctx.user!, id(ctx.params.id), ctx.body.reason));

  // Citizen's Budget Helpdesk – staff side
  r.get("/api/helpdesk/tickets", ctx => listTickets(ctx.user!, ctx.query.get("status") ?? undefined));
  r.post("/api/helpdesk/tickets/:id/answer", ctx => answerTicket(ctx.user!, id(ctx.params.id), ctx.body.answer));

  // Public portal (no sign-in): budget data, helpdesk, receipt verification
  r.get("/api/public/contracts", () => publicContracts(), { auth: false });
  r.get("/api/public/budget", () => publicBudget(), { auth: false });
  // Budget Transparency Portal – open data (FP 7.3): aggregates only, machine-readable
  r.get("/api/public/open-data", async ctx => {
    const x = await openPortal.openData({ dataset: ctx.query.get("dataset") ?? undefined, by: ctx.query.get("by") ?? undefined, by2: ctx.query.get("by2") ?? undefined, year: ctx.query.get("year") ?? undefined, filters: ctx.query.get("filters") ?? undefined });
    const f = ctx.query.get("format");
    if (!f) return x;
    if (!["csv", "xml", "json"].includes(f)) throw badRequest("portal.format_not_offered");
    const rows = x.rows.map((r: any) => ({ ...r, ...Object.fromEntries([x.by, ...(x.by2 ? [x.by2] : [])].map(k => [`${k}_name`, x.names[k]?.[r[k]]?.en ?? ""])) }));
    return maybeCsv(ctx, rows, `open-data-${x.dataset}-${x.by}${x.by2 ? `-${x.by2}` : ""}`, [x.by, `${x.by}_name`, ...(x.by2 ? [x.by2, `${x.by2}_name`] : []), ...x.measures]);
  }, { auth: false });
  r.get("/api/public/regions", ctx => openPortal.regions(ctx.query.get("year") ?? undefined), { auth: false });
  r.get("/api/public/indicators", () => openPortal.publicIndicators(), { auth: false });
  r.get("/api/public/iati.xml", async ctx => {
    const xml = await openPortal.iati();
    ctx.res.writeHead(200, { "content-type": "application/xml; charset=utf-8", "content-disposition": "attachment; filename=\"iati-activities-SY-MOF.xml\"" });
    ctx.res.end(xml);
  }, { auth: false });
  r.post("/api/public/forms/verify", ctx => { publicRateLimit("verify:" + clientIp(ctx.req), 60); return verifyPrinted(ctx.body.code); }, { auth: false });
  r.post("/api/public/helpdesk", ctx => { publicRateLimit(clientIp(ctx.req)); return submitQuestion(ctx.body); }, { auth: false });
  r.post("/api/public/helpdesk/status", ctx => { publicRateLimit("status:" + clientIp(ctx.req), 60); return questionStatus(ctx.body.ref, ctx.body.accessCode); }, { auth: false });
  r.post("/api/public/receipts/verify", ctx => {
    publicRateLimit("verify:" + clientIp(ctx.req), 60);
    // the same check serves certificates and licences issued for administrative fees
    return /^(CRT|LIC)-/i.test(String(ctx.body?.ref ?? "").trim()) ? revenueFees.verifyDocument(ctx.body.ref, ctx.body.code) : verifyReceipt(ctx.body.ref, ctx.body.code);
  }, { auth: false });

  // Payroll (lean) and biometric enrolment
  r.get("/api/payroll/runs", ctx => listRuns(ctx.user!));
  r.post("/api/payroll/runs", ctx => calculateRun(ctx.user!, ctx.body));
  r.get("/api/payroll/runs/:id", ctx => getRun(ctx.user!, id(ctx.params.id)));
  r.post("/api/payroll/runs/:id/approve", ctx => approveRun(ctx.user!, id(ctx.params.id)));
  r.get("/api/payroll/employees", ctx => listEmployees(ctx.user!, Number(ctx.query.get("limit") ?? 1000)));
  r.get("/api/payroll/employees/summary", ctx => employeeSummary(ctx.user!));
  r.post("/api/payroll/employees/:no/biometric", ctx => recordManual(ctx.user!, ctx.params.no, ctx.body));
  r.get("/api/payroll/runs/:id/employees/:no", ctx => runEmployee(ctx.user!, id(ctx.params.id), ctx.params.no));
  r.get("/api/payroll/runs/:id/reports/:kind", ctx => {
    const rows = runReport(ctx.user!, id(ctx.params.id), ctx.params.kind);
    return rows.then(r => maybeCsv(ctx, r, `payroll-${ctx.params.id}-${ctx.params.kind}`, r.length ? Object.keys(r[0]) : ["empty"]));
  });
  r.get("/api/payroll/transfers", ctx => listTransfers(ctx.user!, ctx.query.get("run") ? id(ctx.query.get("run")!) : undefined));
  r.get("/api/payroll/transfers/:id/detail", async ctx => { const rows = await transferDetail(ctx.user!, id(ctx.params.id)); return maybeCsv(ctx, rows, `payroll-transfer-${ctx.params.id}`, rows.length ? Object.keys(rows[0]) : ["empty"]); });
  r.post("/api/payroll/transfers/:id/send", ctx => sendTransfer(ctx.user!, id(ctx.params.id), ctx.correlationId));
  r.post("/api/payroll/transfers/:id/cash-paid", ctx => confirmCashPaid(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/payroll/employees/:no/history", ctx => payHistory(ctx.user!, ctx.params.no, ctx.query.get("from") ?? undefined, ctx.query.get("to") ?? undefined));
  r.get("/api/payroll/employees/:no/earnings/:year", ctx => earningsStatement(ctx.user!, ctx.params.no, Number(ctx.params.year)));
  r.get("/api/payroll/employees/:no/elements", ctx => employeeElements(ctx.user!, ctx.params.no));
  r.post("/api/payroll/employees/:no/elements", ctx => assignElement(ctx.user!, ctx.params.no, ctx.body));
  r.post("/api/payroll/employees/:no/elements/:eid/end", ctx => endElement(ctx.user!, ctx.params.no, id(ctx.params.eid), ctx.body));
  r.post("/api/payroll/employees/:no/pay-details", ctx => setPayDetails(ctx.user!, ctx.params.no, ctx.body));
  r.get("/api/payroll/elements", ctx => listElements(ctx.user!));
  r.post("/api/payroll/elements", ctx => createElement(ctx.user!, ctx.body));
  r.post("/api/payroll/elements/:code/rates", ctx => setRate(ctx.user!, ctx.params.code, ctx.body));
  r.post("/api/payroll/elements/:code/active", ctx => setElementActive(ctx.user!, ctx.params.code, ctx.body));
  r.get("/api/payroll/variations", ctx => listVariations(ctx.user!, { period: ctx.query.get("period") ?? undefined, status: ctx.query.get("status") ?? undefined }));
  r.post("/api/payroll/variations", ctx => createVariation(ctx.user!, ctx.body));
  r.post("/api/payroll/variations/:id/decision", ctx => decidePayVariation(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/payroll/calendar", ctx => payrollCalendar(ctx.user!, ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined));
  r.post("/api/payroll/calendar/:period", ctx => setCalendar(ctx.user!, ctx.params.period, ctx.body));
  r.get("/api/payroll/channels", ctx => payrollChannels(ctx.user!));
  // payroll, stage 2
  const qlist = (ctx: any, k: string) => String(ctx.query.get(k) ?? "").split(",").map((x: string) => x.trim()).filter(Boolean);
  const csv = (ctx: any, name: string) => (rows: any[]) => maybeCsv(ctx, rows, name, rows.length ? Object.keys(rows[0]) : ["empty"]);
  r.get("/api/payroll/reference", ctx => payMore.reference(ctx.user!));
  r.post("/api/payroll/centres", ctx => payMore.saveCentre(ctx.user!, ctx.body));
  r.post("/api/payroll/leave-types", ctx => payMore.saveLeaveType(ctx.user!, ctx.body));
  r.post("/api/payroll/calendar/:period/runs", ctx => payMore.setRunsAllowed(ctx.user!, ctx.params.period, ctx.body));
  r.get("/api/payroll/consistency", ctx => payMore.checkConsistency(ctx.user!, { ministryId: ctx.query.get("ministryId") ?? undefined, period: ctx.query.get("period") ?? undefined, units: qlist(ctx, "units"), employees: qlist(ctx, "employees") }));
  r.get("/api/payroll/changes", async ctx => { const res = await payMore.changesSince(ctx.user!, { ministryId: ctx.query.get("ministryId") ?? undefined, since: ctx.query.get("since") ?? undefined });
    return wantsExport(ctx) ? csv(ctx, "payroll-changes")(res.changes) : res; });
  r.get("/api/payroll/alerts/contract-end", ctx => payMore.contractEndAlerts(ctx.user!).then(csv(ctx, "contract-ends")));
  r.get("/api/payroll/variation-batches", ctx => payMore.listBatches(ctx.user!));
  r.post("/api/payroll/variation-batches", ctx => payMore.createBatch(ctx.user!, ctx.body));
  r.post("/api/payroll/variation-batches/:id/decision", ctx => payMore.decideBatch(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/payroll/reports/pay-by-period", ctx => payMore.byPeriod(ctx.user!, "EARNING", { from: ctx.query.get("from") ?? undefined, to: ctx.query.get("to") ?? undefined, ministries: qlist(ctx, "ministries") }).then(csv(ctx, "pay-by-period")));
  r.get("/api/payroll/reports/deductions-by-period", ctx => payMore.byPeriod(ctx.user!, "DEDUCTION", { from: ctx.query.get("from") ?? undefined, to: ctx.query.get("to") ?? undefined, ministries: qlist(ctx, "ministries") }).then(csv(ctx, "deductions-by-period")));
  r.get("/api/payroll/reports/centres", ctx => payMore.centresListing(ctx.user!).then(csv(ctx, "disbursement-centres")));
  r.get("/api/payroll/reports/cost-codes", ctx => payMore.costCodes(ctx.user!, { year: ctx.query.get("year") ? Number(ctx.query.get("year")) : undefined, ministries: qlist(ctx, "ministries") }).then(csv(ctx, "cost-codes")));
  r.get("/api/payroll/runs/:id/variance", ctx => payMore.variance(ctx.user!, id(ctx.params.id)));
  r.get("/api/payroll/analysis/wage-bill", async ctx => { const res = await payMore.wageBill(ctx.user!, { from: ctx.query.get("from") ?? undefined, to: ctx.query.get("to") ?? undefined, groupBy: ctx.query.get("groupBy") ?? undefined,
    ministry: ctx.query.get("ministry") ?? undefined, unit: ctx.query.get("unit") ?? undefined, category: ctx.query.get("category") ?? undefined, employees: qlist(ctx, "employees") });
    return wantsExport(ctx) ? csv(ctx, "wage-bill")(res.rows) : res; });
  r.get("/api/payroll/models", ctx => payMore.listModels(ctx.user!));
  r.post("/api/payroll/models", ctx => payMore.saveModel(ctx.user!, ctx.body));
  r.post("/api/payroll/models/:code/apply", ctx => payMore.applyModel(ctx.user!, ctx.params.code, ctx.body));
  r.get("/api/payroll/simulations", ctx => payMore.listSimulations(ctx.user!));
  r.post("/api/payroll/simulations", ctx => payMore.simulate(ctx.user!, ctx.body));
  r.get("/api/payroll/simulations/compare", ctx => payMore.compareSimulations(ctx.user!, qlist(ctx, "ids").map(Number)));
  r.get("/api/payroll/increases", ctx => payMore.listIncreases(ctx.user!));
  r.post("/api/payroll/increases", ctx => payMore.createIncrease(ctx.user!, ctx.body));
  r.post("/api/payroll/increases/:id/step", ctx => payMore.stepIncrease(ctx.user!, id(ctx.params.id), ctx.body));
  r.get("/api/payroll/print/:report", async ctx => {
    const proto = process.env.TRUST_PROXY === "1" ? String(ctx.req.headers["x-forwarded-proto"] ?? "http").split(",")[0] : "http";
    const base = process.env.PUBLIC_URL ?? `${proto}://${ctx.req.headers.host ?? "localhost"}`;
    const { pdf, filename, code, copyNo } = await printPayrollReport(ctx.user!, ctx.params.report, ctx.query, ctx.query.get("lang") ?? "ar", base);
    ctx.res.writeHead(200, { "content-type": "application/pdf", "content-length": pdf.length, "content-disposition": `inline; filename="${filename}"`, "cache-control": "no-store",
      "x-zc-verify-code": code, "x-zc-copy": String(copyNo) });
    ctx.res.end(pdf);
  });

  // D5 – operations
  r.get("/api/health/deep", async ctx => {
    const h = await deepHealth();
    if (!h.ready) ctx.res.statusCode = 503;
    send(ctx.res, h.ready ? 200 : 503, h);
  }, { auth: false });
  r.get("/api/metrics", async ctx => {
    const token = process.env.METRICS_TOKEN;
    if (token && ctx.req.headers.authorization !== `Bearer ${token}`) throw forbidden();
    if (!token && process.env.NODE_ENV === "production") throw forbidden();
    ctx.res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
    ctx.res.end(await metrics());
  }, { auth: false });

  /* ---------------- stage 9: system-wide requirements (GS 1.5.x, 1.6.1, IN 1.1.16) ---------------- */
  const qa = (ctx: any) => Object.fromEntries([...ctx.query.entries()]) as Record<string, string>;
  // GS 1.5.9: the matrices, generated from configuration
  r.get("/api/security/role-matrix", async ctx => {
    const m = await matrices.roleMatrix(ctx.user!, qa(ctx));
    if (!wantsExport(ctx)) return m;
    const rows = m.rows.map(x => ({ module: x.module, routes: x.routes, ...Object.fromEntries(m.roles.map(r => [r.role, x.rights[r.role] || ""])) }));
    return maybeCsv(ctx, rows, "role-permission-matrix", ["module", "routes", ...m.roles.map(r => r.role)]);
  });
  r.get("/api/security/threshold-matrix", async ctx => {
    const m = await matrices.thresholdMatrix(ctx.user!, qa(ctx));
    return wantsExport(ctx) ? maybeCsv(ctx, m.rows.map(x => ({ ...x, detail: x.detail ? JSON.stringify(x.detail) : "" })), `approval-threshold-matrix-${m.date}`,
      ["area", "rule", "scope", "effective_from", "from_amount", "to_amount", "authority", "detail"]) : m;
  });
  // GS 1.5.6: message templates and each user's addresses
  r.get("/api/messaging/templates", ctx => templates.listTemplates(ctx.user!));
  r.post("/api/messaging/templates", ctx => templates.saveTemplate(ctx.user!, ctx.body ?? {}));
  r.post("/api/messaging/templates/preview", ctx => templates.previewTemplate(ctx.user!, ctx.body ?? {}));
  r.get("/api/me/contact", ctx => templates.myContact(ctx.user!));
  r.post("/api/me/contact", ctx => templates.saveMyContact(ctx.user!, ctx.body ?? {}));
  // GS 1.5.7: calendar feed
  r.get("/api/me/calendar", ctx => calendar.calendarStatus(ctx.user!));
  r.post("/api/me/calendar", ctx => calendar.newCalendarFeed(ctx.user!));
  r.post("/api/me/calendar/stop", ctx => calendar.stopCalendarFeed(ctx.user!));
  r.get("/api/public/calendar/:token", async ctx => {
    const tok = ctx.params.token.replace(/\.ics$/, "");
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(tok)) throw badRequest("request.invalid_id");
    const ics = await calendar.calendarFeed(tok);
    ctx.res.writeHead(200, { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="sifmis.ics"', "cache-control": "private, max-age=300" });
    ctx.res.end(ics);
  }, { auth: false });
  // GS 1.5.14: PKI
  r.get("/api/me/signing-key", ctx => pki.mySigningKey(ctx.user!));
  r.post("/api/security/users/:id/signing-key/retire", ctx => pki.retireKey(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.get("/api/security/certificates", ctx => pki.listCertificates(ctx.user!, qa(ctx)));
  r.post("/api/security/certificates", ctx => pki.registerCertificate(ctx.user!, ctx.body ?? {}));
  r.post("/api/security/certificates/:id/retire", ctx => pki.retireCertificate(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  for (const [path, run, type] of [["/api/public/pki/ca.pem", () => pki.caCertificate(), "application/x-pem-file"], ["/api/public/pki/crl.pem", () => pki.crl(), "application/x-pem-file"]] as const)
    r.get(path, async ctx => { const pem = await run(); ctx.res.writeHead(200, { "content-type": type, "cache-control": "max-age=300" }); ctx.res.end(pem); }, { auth: false });
  // GS 1.5.13: document management
  r.get("/api/edm/documents", ctx => edm.search(ctx.user!, qa(ctx)));
  r.post("/api/edm/documents", ctx => edm.upload(ctx.user!, ctx.body ?? {}));
  r.get("/api/edm/documents/:id/content", async ctx => {
    const f = await edm.content(ctx.user!, id(ctx.params.id));
    ctx.res.writeHead(200, { "content-type": f.mime, "content-length": f.bytes.length, "content-disposition": `${ctx.query.get("download") ? "attachment" : "inline"}; filename="${f.filename.replace(/"/g, "")}"`,
      "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
    ctx.res.end(f.bytes);
  });
  r.get("/api/edm/meta", () => ({ types: edm.DOC_TYPES, entities: edm.entities() }));
  // GS 1.6.1: service desk
  r.get("/api/servicedesk/kb", ctx => sd.searchKb(ctx.user!, qa(ctx)));
  r.post("/api/servicedesk/kb", ctx => sd.saveKb(ctx.user!, null, ctx.body ?? {}));
  r.post("/api/servicedesk/kb/:id", ctx => sd.saveKb(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.post("/api/servicedesk/kb/:id/feedback", ctx => sd.kbFeedback(ctx.user!, id(ctx.params.id), String(ctx.body?.kind ?? "")));
  r.get("/api/servicedesk/tickets", ctx => sd.listTickets(ctx.user!, qa(ctx)));
  r.post("/api/servicedesk/tickets", ctx => sd.createTicket(ctx.user!, ctx.body ?? {}));
  r.get("/api/servicedesk/tickets/:id", ctx => sd.getTicket(ctx.user!, id(ctx.params.id)));
  r.post("/api/servicedesk/tickets/:id/act", ctx => sd.act(ctx.user!, id(ctx.params.id), ctx.body ?? {}));
  r.get("/api/servicedesk/dashboard", ctx => sd.dashboard(ctx.user!));
  r.post("/api/servicedesk/sweep", async ctx => { if (ctx.user!.role !== "ADMIN") throw forbidden(); return sd.slaSweep(); });
  // GS 1.5.8: code maps and prior-year restatement
  r.get("/api/fiscal/code-maps", ctx => codemaps.listMaps(ctx.user!, qa(ctx)));
  r.post("/api/fiscal/code-maps", ctx => codemaps.addMap(ctx.user!, ctx.body ?? {}));
  r.post("/api/fiscal/code-maps/:id/delete", ctx => codemaps.removeMap(ctx.user!, id(ctx.params.id)));
  r.get("/api/fiscal/restatement", async ctx => {
    const x = await codemaps.restatement(ctx.user!, qa(ctx));
    return wantsExport(ctx) ? maybeCsv(ctx, x.rows, `restatement-${x.segment}-${x.year}`, ["code", "from_codes", "current", "previous_restated", "change", "change_pct"]) : x;
  });
  // GS 1.5.5: reference data, webhooks, interface catalogue
  r.get("/api/v1/reference", async ctx => { await clientFromKey(ctx.req, "reference.read"); return { datasets: reference.datasetNames().map(n => ({ name: n, url: `/api/v1/reference/${n}` })) }; }, { auth: false });
  r.get("/api/v1/reference/:dataset", async ctx => {
    await clientFromKey(ctx.req, "reference.read");
    const d = await reference.dataset(ctx.params.dataset);
    const etag = `"${d.version}"`;
    if (ctx.req.headers["if-none-match"] === etag) { ctx.res.writeHead(304, { etag }); ctx.res.end(); return; }
    ctx.res.setHeader("etag", etag);
    return d;
  }, { auth: false });
  r.get("/api/integration/webhooks", ctx => reference.listSubscriptions(ctx.user!));
  r.post("/api/integration/webhooks", ctx => reference.subscribe(ctx.user!, ctx.body ?? {}));
  r.post("/api/integration/webhooks/:id/stop", ctx => reference.unsubscribe(ctx.user!, id(ctx.params.id)));
  r.post("/api/integration/webhooks/run", async ctx => { if (ctx.user!.role !== "ADMIN") throw forbidden(); const changed = await reference.announceReferenceChanges(); return { changed, ...(await reference.deliverDue()) }; });
  r.get("/api/integration/interfaces", ctx => reference.interfaces(ctx.user!));
  // IN 1.1.16: masking status and access reviews
  r.get("/api/security/masking", ctx => masking.maskingStatus(ctx.user!));
  r.get("/api/security/access-reviews", ctx => masking.listReviews(ctx.user!));
  r.post("/api/security/access-reviews", ctx => masking.signReview(ctx.user!, ctx.body ?? {}));

  // Results indicators
  r.get("/api/indicators", () => computeIndicators());

  // The API description, built from the routes above (cached: they do not change while running)
  let spec: any = null;
  r.get("/api/openapi.json", () => (spec ??= buildOpenApi(r.routes, process.env.npm_package_version ?? "4.0.0-dev")), { auth: false });
  return r;
}
