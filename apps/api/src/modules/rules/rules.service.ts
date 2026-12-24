import { Db, db } from "../../db/index.js";
import { badRequest } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";

/** Known rule keys and how to validate their values. Configuration, not code. */
/** Called when a rule is set, for services that keep a rule in memory for a few seconds. */
export const ruleChanged: ((key: string) => void)[] = [];
const intIn = (x: any, lo: number, hi: number) => x === undefined || (Number.isInteger(x) && x >= lo && x <= hi);
const secOk = (v: any) => intIn(v?.maxFailedLogins, 1, 20) && intIn(v?.workstationLockAfter, 1, 50) && intIn(v?.idleMinutes, 0, 1440) && intIn(v?.accessLogDays, 90, 3650)
  && (v?.lockByAddress === undefined || typeof v.lockByAddress === "boolean") && (v?.remoteSecondStep === undefined || typeof v.remoteSecondStep === "boolean")
  && (v?.internalNetworks === undefined || (Array.isArray(v.internalNetworks) && v.internalNetworks.every((n: any) => typeof n === "string" && /^[0-9a-fA-F.:]+\/\d{1,3}$/.test(n))));
export const RULE_KEYS: Record<string, { describe: string; validate: (v: any) => boolean }> = {
  VISA_THRESHOLD: { describe: "Amount (SYP) at or above which the Financial Controller visa is required", validate: v => typeof v?.amount === "number" && v.amount >= 0 },
  CASH_LIMIT_MONTHLY: { describe: "Monthly cash limit (SYP) for a spending unit, checked by the Regional Treasury Office", validate: v => typeof v?.amount === "number" && v.amount >= 0 },
  TSA_DEBIT_ACCOUNT: { describe: "TSA account debited for payment orders", validate: v => typeof v?.account === "string" && v.account.length > 3 },
  WORKFLOW_ROUTE: { describe: "Approval steps for a ministry, in order: MINISTRY, VISA, RTO, HQ (HQ required, last). Applies to requests submitted from the effective date", validate: v => Array.isArray(v?.steps) && v.steps.length > 0 && v.steps[v.steps.length - 1] === "HQ" && v.steps.every((x: string, i: number) => ["MINISTRY", "VISA", "RTO", "HQ"].indexOf(x) > (i ? ["MINISTRY", "VISA", "RTO", "HQ"].indexOf(v.steps[i - 1]) : -1)) },
  HELPDESK_SLA_DAYS: { describe: "Working days within which a Citizen's Budget Helpdesk question must be answered (indicator 6)", validate: v => Number.isInteger(v?.days) && v.days > 0 },
  GHG_FACTORS: { describe: "Emission factors (kg CO2e) used to estimate the reduction from paperless processing (indicator 8): per paper document avoided and per office trip avoided", validate: v => typeof v?.kgPerDocument === "number" && typeof v?.kgPerTrip === "number" && typeof v?.tripsPerDocument === "number" },
  REC_DEADLINE_DAYS: { describe: "Days after period end within which a bank reconciliation counts as timely (indicator 3)", validate: v => Number.isInteger(v?.days) && v.days >= 0 },
  // Syria-specific (values are samples until confirmed by a Syrian legal / PFM adviser, except where a source is noted)
  REDENOMINATION: { describe: "New Syrian pound (Decree 293/2025): date, factor (old pounds per new pound) and last day old notes were legal tender. Used to convert legacy data recorded in old pounds", validate: v => /^\d{4}-\d{2}-\d{2}$/.test(v?.effectiveDate ?? "") && typeof v?.factor === "number" && v.factor > 1 },
  INCOME_TAX: { describe: "Income tax on salaries: monthly exemption and progressive brackets (upTo in SYP per month, rate as a fraction; last bracket upTo null). Applies to payroll periods from the effective date", validate: v => typeof v?.exemption === "number" && v.exemption >= 0 && Array.isArray(v?.brackets) && v.brackets.length > 0 && v.brackets.every((b: any, i: number, a: any[]) => typeof b.rate === "number" && b.rate >= 0 && b.rate < 1 && (i === a.length - 1 ? b.upTo === null : typeof b.upTo === "number" && b.upTo > (i ? a[i - 1].upTo : 0))) },
  VIREMENT_LIMITS: { describe: "Virement authority: the ministry may approve a transfer within the same chapter up to this amount and share of the source line; anything larger, across chapters or across ministries goes to the Ministry of Finance. Transfers out of protected chapters are refused", validate: v => typeof v?.ministryMaxAmount === "number" && typeof v?.ministryMaxShare === "number" && v.ministryMaxShare > 0 && v.ministryMaxShare <= 1 && Array.isArray(v?.protectedChapters) },
  SEPARATION: { describe: "Rights on separation: premium months per year of service by kind of separation, the most months, and whether leave not taken is paid", validate: v => typeof v?.premiumMonthsPerYear === "object" && Object.values(v.premiumMonthsPerYear).every((n: any) => typeof n === "number" && n >= 0 && n <= 3) && Number(v.maxPremiumMonths) >= 0 && Number(v.maxPremiumMonths) <= 60 },
  HR_CASE_DEADLINES: { describe: "Days allowed for each step of an HR case: review by MoF HR, approval by the ministry", validate: v => Number.isInteger(v?.reviewDays) && Number.isInteger(v?.approveDays) && v.reviewDays > 0 && v.approveDays > 0 && v.reviewDays <= 60 && v.approveDays <= 60 },
  ADVANCEMENT: { describe: "Eligibility for advancement: years in the grade and the last appraisal rating at least", validate: v => typeof v?.minYearsInGrade === "number" && v.minYearsInGrade >= 0 && v.minYearsInGrade <= 10 && typeof v.minRating === "number" && v.minRating >= 1 && v.minRating <= 5 },
  ATTENDANCE: { describe: "Attendance: ministries covered (terminals or sheets in place), working hours (HH:MM, local time = UTC + utcOffsetMinutes), grace minutes, monthly tolerance for lateness (minutes), overtime counted from (minutes), overtime rate and monthly cap (hours), holidays (dates)",
    validate: v => Array.isArray(v?.ministries) && /^\d\d:\d\d$/.test(v?.start ?? "") && /^\d\d:\d\d$/.test(v?.end ?? "") && v.end > v.start && Number.isInteger(v.graceMinutes) && v.graceMinutes >= 0 && v.graceMinutes <= 60
      && Number.isInteger(v.utcOffsetMinutes) && Number.isInteger(v.lateToleranceMinutes) && v.lateToleranceMinutes >= 0 && Number.isInteger(v.overtimeMinMinutes) && typeof v.overtimeRate === "number" && v.overtimeRate >= 1 && v.overtimeRate <= 3
      && typeof v.overtimeMaxHours === "number" && v.overtimeMaxHours >= 0 && Array.isArray(v.holidays) && v.holidays.every((d: any) => /^\d{4}-\d{2}-\d{2}$/.test(d)) },
  STAFF_CREDIT: { describe: "Staff requests in the portal: largest advance on premium (months of basic salary) and the months to recover it; loans: longest term (months) and largest monthly repayment (share of basic salary); longest exit authorisation (hours)",
    validate: v => typeof v?.advanceMaxMonths === "number" && v.advanceMaxMonths > 0 && v.advanceMaxMonths <= 6 && Number.isInteger(v.advanceRecoveryMonths) && v.advanceRecoveryMonths >= 1 && v.advanceRecoveryMonths <= 24
      && Number.isInteger(v.loanMaxMonths) && v.loanMaxMonths >= 1 && v.loanMaxMonths <= 120 && typeof v.loanMaxShare === "number" && v.loanMaxShare > 0 && v.loanMaxShare <= 0.6 && typeof v.exitAuthMaxHours === "number" && v.exitAuthMaxHours > 0 && v.exitAuthMaxHours <= 8 },
  RETENTION: { describe: "Years leavers' records stay on line before they are archived", validate: v => Number.isInteger(v?.leaverYears) && v.leaverYears >= 1 && v.leaverYears <= 50 },
  RETIREMENT: { describe: "Statutory retirement age (years): retirement statements, notices and the workforce forecast", validate: v => Number.isInteger(v?.age) && v.age >= 50 && v.age <= 75 },
  DEBT: { describe: "Debt and aid management: Treasury accounts debited for debt service (SYP and foreign currency), revenue code for interest received on loans given, discount rate (%) for present values, term limits (years), sustainability thresholds (%) and borrowing strategy targets (shares as fractions, years)",
    validate: v => typeof v?.tsaAccount === "string" && typeof v?.fxAccount === "string" && typeof v?.interestRevenueCode === "string" && typeof v?.discountRate === "number" && v.discountRate >= 0
      && typeof v?.termYears?.short === "number" && typeof v?.termYears?.medium === "number" && typeof v?.thresholds === "object" && typeof v?.strategy === "object" },
  DEBT_BASE_RATE: { describe: "Reference rate (% a year) of variable-rate loans, scope = the reference (e.g. SOFR_6M); applies to interest periods starting on or after the date", validate: v => typeof v?.rate === "number" && v.rate >= -5 && v.rate < 50 },
  REVENUE_SHARING: { describe: "Share of a revenue type that goes to the governorate where it is collected (the rest is central). Scope = revenue code", validate: v => typeof v?.governorateShare === "number" && v.governorateShare >= 0 && v.governorateShare <= 1 },
  FX_RATE: { describe: "Exchange rate used to value foreign-currency budget lines and payments in Syrian pounds. Scope = currency code", validate: v => typeof v?.sypPerUnit === "number" && v.sypPerUnit > 0 },
  LEAVE: { describe: "Leave: weekend days (0 = Sunday … 6 = Saturday); the kinds of leave with their basis (year, career, once, event, hours, child), days, documents and other limits; administrative leave by years of service and age; hourly leave limits; the approval chain by kind and length (LINE_MANAGER, LINE_MANAGER_OPINION, INFORM_LINE_MANAGER, DEPUTY_MINISTER, ASSISTANT_MINISTER, MINISTER) and the working days each step may take; kinds listed in 'unpaid' take the employee off payroll for any month they cover entirely. The simple form (days a year per kind in 'entitlements') is also accepted",
    validate: (v: any) => {
      if (!Array.isArray(v?.weekend) || !v.weekend.every((d: any) => Number.isInteger(d) && d >= 0 && d <= 6) || !Array.isArray(v?.unpaid)) return false;
      if (v.kinds === undefined) return !!v?.entitlements && typeof v.entitlements === "object" && Object.values(v.entitlements).every((n: any) => Number.isInteger(n) && n >= 0);
      const STEPS = ["LINE_MANAGER", "LINE_MANAGER_OPINION", "INFORM_LINE_MANAGER", "DEPUTY_MINISTER", "ASSISTANT_MINISTER", "MINISTER"];
      const kindsOk = Object.entries(v.kinds).every(([k, x]: [string, any]) => /^[A-Z_]{3,30}$/.test(k) && ["year", "career", "once", "event", "hours", "child"].includes(x?.basis)
        && (x.days === undefined || (Number.isInteger(x.days) && x.days >= 0) || (typeof x.days === "object" && Object.values(x.days).every((n: any) => Number.isInteger(n) && n > 0))));
      const bandsOk = !v.approval || Object.values(v.approval).every((bands: any) => Array.isArray(bands) && bands.length > 0 && bands.every((b: any, i: number) =>
        Array.isArray(b.steps) && b.steps.every((s: any) => STEPS.includes(s)) && (i === bands.length - 1 ? b.upTo === null : Number.isInteger(b.upTo))));
      const adminOk = !v.adminDays || (Array.isArray(v.adminDays) && v.adminDays.every((b: any) => Number.isInteger(b.minYears) && Number.isInteger(b.days)));
      return kindsOk && bandsOk && adminOk;
    } },
  CONTRACT_MANAGEMENT: { describe: "Contract management: cumulative limit on variations that increase a contract (% of the original amount), maximum advance, retention and performance-guarantee percentages, and how many days before expiry a guarantee is flagged", validate: v => ["variationLimitPct", "maxAdvancePct", "maxRetentionPct", "maxPerformancePct"].every(k => typeof v?.[k] === "number" && v[k] >= 0 && v[k] <= 100) && Number.isInteger(v?.guaranteeWarningDays) && v.guaranteeWarningDays >= 0 },
  PROCUREMENT_METHOD: { describe: "Procurement method by estimated value (SYP): bands in increasing order, each with the method, the minimum number of bids and the minimum days between opening and closing; last band upTo null. Commitments without procurement are allowed only in the DIRECT band", validate: v => Array.isArray(v?.bands) && v.bands.length > 0 && v.bands.every((b: any, i: number, a: any[]) => typeof b.method === "string" && /^[A-Z_]{3,20}$/.test(b.method) && Number.isInteger(b.minBids) && b.minBids >= 1 && Number.isInteger(b.minDays) && b.minDays >= 0 && (i === a.length - 1 ? b.upTo === null : typeof b.upTo === "number" && b.upTo > (i ? a[i - 1].upTo : 0))) },
  FIXED_ASSETS: { describe: "Fixed-asset classes: the economic codes whose payments buy assets of the class, the useful life in years, the depreciation method (SL straight line by default, or RB reducing balance with an annual rate %) and names; and the capitalisation threshold (SYP) below which purchases are not registered as assets", validate: v => typeof v?.threshold === "number" && v.threshold >= 0 && Array.isArray(v?.classes) && v.classes.every((k: any) => /^[A-Z_]{2,20}$/.test(k.code) && Array.isArray(k.economic) && k.economic.every((e: any) => typeof e === "string") && Number.isInteger(k.lifeYears) && k.lifeYears > 0 && (k.method === undefined || k.method === "SL" || (k.method === "RB" && typeof k.rate === "number" && k.rate > 0 && k.rate <= 100)) && k.name?.en && k.name?.ar && k.name?.fr) },
  STORES_WORKFLOW: { describe: "Stores workflow (FP 10.1–10.5): for each store document (RECEIPT, REQUEST, ISSUE, TRANSFER, ADJUSTMENT), the steps after submission – REVIEW, APPROVE, FINALIZE – and the store duty that does each (STORES_REVIEWER, STORES_APPROVER, HEAD_ADMIN, PROCUREMENT_HEAD, CHIEF_STORES, FINANCE_CONTROLLER); stock moves only at the last step", validate: v =>
    v && typeof v === "object" && Object.entries(v).every(([k, steps]: [string, any]) => ["RECEIPT", "REQUEST", "ISSUE", "TRANSFER", "ADJUSTMENT"].includes(k) && Array.isArray(steps) && steps.length <= 6
      && steps.every((x: any) => ["REVIEW", "APPROVE", "FINALIZE"].includes(x?.step) && ["STORES_REVIEWER", "STORES_APPROVER", "HEAD_ADMIN", "PROCUREMENT_HEAD", "CHIEF_STORES", "FINANCE_CONTROLLER"].includes(x?.duty))) },
  STORES_AUTO_RECEIPT: { describe: "Automatic entry into stores from purchasing (FP 10.1.1): when a purchase order is issued, its lines that meet the criteria – economic codes, item master code prefixes, minimum line amount – open a draft goods receipt in the ministry's main store", validate: v =>
    typeof v?.enabled === "boolean" && (v.economic === undefined || (Array.isArray(v.economic) && v.economic.every((x: any) => typeof x === "string")))
      && (v.itemCodes === undefined || (Array.isArray(v.itemCodes) && v.itemCodes.every((x: any) => typeof x === "string"))) && (v.minAmount === undefined || (typeof v.minAmount === "number" && v.minAmount >= 0)) },
  SERVICE_DESK: { describe: "Service desk (GS 1.6.1): response and resolution targets by priority (P1–P4: respondMinutes, resolveHours), routing of tickets to support groups by module and category, the default group, and the share of the resolution time after which the assignee is reminded", validate: v => {
    const t = v?.targets;
    if (!t || !["P1", "P2", "P3", "P4"].every(p => Number.isInteger(t[p]?.respondMinutes) && t[p].respondMinutes > 0 && Number(t[p]?.resolveHours) > 0)) return false;
    if (!Array.isArray(v?.routes) || !v.routes.every((r: any) => typeof r?.module === "string" && typeof r?.group === "string" && (r.category === undefined || typeof r.category === "string"))) return false;
    return typeof v?.defaultGroup === "string" && typeof v?.remindAtShare === "number" && v.remindAtShare > 0 && v.remindAtShare < 1;
  } },
  SECURITY: { describe: "Sign-in and password policy: minimum password length, how many earlier passwords cannot be reused, password age in days before a change is required (0 = no expiry), and the roles that must use two-step sign-in; optionally (GS 1.5.10) failed sign-ins before an account locks (maxFailedLogins), consecutive failures before a workstation is disabled (workstationLockAfter), whether workstations without an identifier are disabled by address (lockByAddress), minutes of inactivity before automatic sign-out (idleMinutes, 0 = never), the internal networks (internalNetworks, CIDR), whether remote users need the separate access code (remoteSecondStep) and days the access trail is kept (accessLogDays)", validate: v => secOk(v) && Number.isInteger(v?.passwordMinLength) && v.passwordMinLength >= 8 && v.passwordMinLength <= 64 && Number.isInteger(v?.passwordHistory) && v.passwordHistory >= 0 && v.passwordHistory <= 24 && Number.isInteger(v?.passwordMaxAgeDays) && v.passwordMaxAgeDays >= 0 && Array.isArray(v?.mfaRequiredRoles) && v.mfaRequiredRoles.every((r: any) => typeof r === "string") },
  PAYROLL: { describe: "Payroll: economic code basic salaries are charged to, and the revenue code income tax withheld from salaries is credited to (none = kept as owed)", validate: v => typeof v?.salaryEconomic === "string" && /^\d{3,8}$/.test(v.salaryEconomic) && (v.taxRevenueCode === undefined || v.taxRevenueCode === null || typeof v.taxRevenueCode === "string") },
  BIOMETRIC: { describe: "Biometrics: whether enrolment is a condition of pay, how many months a proof of life stays valid (none = no proof of life), the lowest capture quality accepted, and whether HR may record an enrolment by hand", validate: v => typeof v?.requiredForPay === "boolean" && (v.proofOfLifeMonths === null || (Number.isInteger(v.proofOfLifeMonths) && v.proofOfLifeMonths >= 1 && v.proofOfLifeMonths <= 60)) && Number.isInteger(v.minQuality) && v.minQuality >= 0 && v.minQuality <= 100 && typeof v.allowManual === "boolean" },
  PENSION: { describe: "Pensions: accrual rate per year of service, highest replacement rate, minimum service, months averaged for the reference salary, gratuity months per year (and most), disability minimum rate, survivor share, provisional share, proof-of-life interval in months, economic code charged, minimum pension", validate: v => ["accrualRate", "maxReplacement", "disabilityMinRate", "survivorShare", "provisionalShare"].every(k => typeof v?.[k] === "number" && v[k] >= 0 && v[k] <= 1) && ["minServiceYears", "referenceMonths", "gratuityMonthsPerYear", "gratuityMaxMonths", "minPension"].every(k => typeof v?.[k] === "number" && v[k] >= 0) && (v.proofOfLifeMonths === null || (Number.isInteger(v.proofOfLifeMonths) && v.proofOfLifeMonths > 0)) && typeof v.economic === "string" && /^\d{3,8}$/.test(v.economic) },
  REJECTION_REASON_MIN: { describe: "Minimum length of a rejection reason", validate: v => Number.isInteger(v?.chars) && v.chars >= 0 },
};

const today = () => new Date().toISOString().slice(0, 10);

/** Value of `key` on `date`, preferring the most specific scope among `scopes` (most specific first). */
export async function getRule(key: string, scopes: (string | null)[] = [null], date = today(), c: Db = db()): Promise<any | null> {
  const r = await c.query(
    `SELECT scope, value FROM rules
      WHERE key = $1 AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)
      ORDER BY effective_from DESC, id DESC`,
    [key, date],
  );
  for (const s of [...scopes, null]) {
    const hit = r.rows.find(x => (x.scope ?? null) === s);
    if (hit) return hit.value;
  }
  return null;
}

export async function listRules() {
  return (await db().query("SELECT * FROM rules ORDER BY key, scope NULLS FIRST, effective_from")).rows;
}

/** Adds a new version of a rule from `effective_from`; the previous open version is closed the day before. */
export async function setRule(c: Db, actor: string, input: { key: string; scope?: string | null; value: any; effectiveFrom: string; note?: string }) {
  const def = RULE_KEYS[input.key];
  if (!def) throw badRequest("rules.unknown_key");
  if (!def.validate(input.value)) throw badRequest("rules.invalid_value");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom)) throw badRequest("rules.invalid_date");
  const scope = input.scope ?? null;
  await c.query(
    `UPDATE rules SET effective_to = ($3::date - 1)
      WHERE key = $1 AND scope IS NOT DISTINCT FROM $2 AND effective_to IS NULL AND effective_from < $3::date`,
    [input.key, scope, input.effectiveFrom],
  );
  const r = await c.query(
    "INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
    [input.key, scope, input.value, input.effectiveFrom, input.note ?? null, actor],
  );
  await audit(c, { actor, action: "rule.set", entity: "rule", entityId: r.rows[0].id, data: { key: input.key, scope, value: input.value, effectiveFrom: input.effectiveFrom } });
  ruleChanged.forEach(f => f(input.key));
  return r.rows[0];
}
