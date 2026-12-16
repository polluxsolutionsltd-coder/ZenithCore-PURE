/**
 * Template country pack: the smallest pack that runs ZenithCore.
 *
 * Copy this folder to start a new country. It proves the core names no country:
 * one finance ministry, one line ministry with a spending unit, a treasury, an
 * auditor, a handful of budget lines and the generic rules. Every value is a
 * placeholder ("Republic of Example", currency XXX).
 */
import type { CountryPack, SeedContext } from "../types.js";

const ORGS: [string, string, string | null, string | null, string, string, string][] = [
  ["MOF", "MOF", null, "CAP", "Ministry of Finance", "وزارة المالية", "Ministère des Finances"],
  ["TRE-HQ", "TREASURY_HQ", "MOF", "CAP", "Treasury", "الخزينة", "Trésor"],
  ["RTO-CAP", "REGIONAL_TREASURY", "TRE-HQ", "CAP", "Capital Treasury Office", "مكتب خزينة العاصمة", "Trésorerie de la capitale"],
  ["MIN-01", "MINISTRY", null, "CAP", "Ministry of Works", "وزارة الأشغال", "Ministère des Travaux"],
  ["FC-01", "CONTROLLER", "MIN-01", "CAP", "Financial Controller – Works", "المراقب المالي – الأشغال", "Contrôleur financier – Travaux"],
  ["SU-01-01", "SPENDING_UNIT", "MIN-01", "CAP", "Roads Directorate", "مديرية الطرق", "Direction des routes"],
  ["AUD", "AUDIT", null, "CAP", "Supreme Audit Institution", "ديوان المحاسبة", "Cour des comptes"],
];
const USERS: [string, string, string, string, string][] = [
  ["su.works", "SPENDING_UNIT", "SU-01-01", "Spending unit officer", "موظف الوحدة"],
  ["min.works", "MINISTRY_APPROVER", "MIN-01", "Ministry approver", "معتمد الوزارة"],
  ["fc.works", "FIN_CONTROLLER", "FC-01", "Financial controller", "المراقب المالي"],
  ["rto.capital", "REGIONAL_TREASURY", "RTO-CAP", "Treasury officer", "موظف الخزينة"],
  ["treasury.hq", "TREASURY_HQ", "TRE-HQ", "Treasury HQ", "الخزينة المركزية"],
  ["budget.mof", "BUDGET_DIRECTOR", "MOF", "Budget director", "مدير الموازنة"],
  ["hr.mof", "HR_OFFICER", "MOF", "HR officer", "موظف الموارد البشرية"],
  ["gl.mof", "ACCOUNTANT", "TRE-HQ", "Accountant", "المحاسب"],
  ["auditor", "AUDITOR", "AUD", "Auditor", "المدقق"],
];

export const template: CountryPack = {
  code: "template",
  name: { en: "Republic of Example", ar: "جمهورية المثال", fr: "République d’Exemple" },
  currency: { code: "XXX", name: { en: "unit", ar: "وحدة", fr: "unité" }, decimals: 2 },
  defaultLanguage: "en",
  legal: {},
  async seed(c, ctx: SeedContext) {
    for (const o of ORGS) await c.query("INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5,$6,$7)", o);
    await c.query("INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash) VALUES ('admin','ADMIN','MOF','System Administrator','مدير النظام',$1)", [ctx.passwordHash]);
    if (ctx.demo) for (const u of USERS) await c.query("INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash) VALUES ($1,$2,$3,$4,$5,$6)", [...u, ctx.passwordHash]);
    const lines: [string, string, number][] = [["01-01-2211", "Road maintenance materials", 5_000_000], ["01-01-3112", "Road rehabilitation works", 40_000_000]];
    for (const [id, name, amount] of lines) {
      await c.query(`INSERT INTO budget_lines (id, ministry_id, spending_unit_id, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, year, fund)
                     VALUES ($1,'MIN-01','SU-01-01',$2,'0451','P01',$3,$3,$3,$4,$4,$5,'01')`, [id, id.slice(-4), name, amount, ctx.year]);
    }
    await c.query("INSERT INTO bank_accounts (id, kind, name_en, name_ar, name_fr) VALUES ('TSA-0001','TSA_MAIN','Treasury Single Account','حساب الخزينة الموحد','Compte unique du Trésor')");
    const rules: [string, any][] = [
      ["VISA_THRESHOLD", { amount: 1_000_000 }], ["TSA_DEBIT_ACCOUNT", { account: "TSA-0001" }], ["REJECTION_REASON_MIN", { chars: 10 }],
      ["REC_DEADLINE_DAYS", { days: 30 }], ["HELPDESK_SLA_DAYS", { days: 5 }],
    ];
    await c.query("INSERT INTO hr_grades (code, name_en, name_ar, name_fr, min_gross, max_gross) VALUES ('G1','Grade 1','الفئة 1','Catégorie 1',1000,5000)");
    rules.push(["PROCUREMENT_METHOD", { bands: [{ upTo: 100_000, method: "DIRECT", minBids: 1, minDays: 0 }, { upTo: null, method: "OPEN_TENDER", minBids: 1, minDays: 14 }] }]);
    rules.push(["CONTRACT_MANAGEMENT", { variationLimitPct: 15, maxAdvancePct: 20, maxRetentionPct: 10, maxPerformancePct: 10, guaranteeWarningDays: 30 }]);
    rules.push(["FIXED_ASSETS", { threshold: 1_000, classes: [{ code: "ROADS", economic: ["3112"], lifeYears: 20, name: { en: "Roads", ar: "الطرق", fr: "Routes" } }] }]);
    rules.push(["SECURITY", ctx.demo ? { passwordMinLength: 10, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: [] } : { passwordMinLength: 12, passwordHistory: 5, passwordMaxAgeDays: 90, mfaRequiredRoles: ["ADMIN", "TREASURY_HQ"] }]);
    rules.push(["LEAVE", { weekend: [0, 6], entitlements: { ANNUAL: 25, SICK: 10 }, unpaid: [] }]);
    for (const [key, value] of rules) await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ($1,$2,$3,'Template value','seed')", [key, value, `${ctx.year}-01-01`]);
    for (const [nat, code] of [["2211", "22"], ["3112", "3111"]]) await c.query("INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ('EXPENSE',$1,$2,$3,'Template value','seed')", [nat, code, `${ctx.year}-01-01`]);
    return { orgs: ORGS.length, users: ctx.demo ? USERS.length + 1 : 1, lines: lines.length };
  },
};
