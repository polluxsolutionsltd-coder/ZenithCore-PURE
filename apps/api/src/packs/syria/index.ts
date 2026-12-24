/**
 * Syria country pack (SIFMIS, project P512516).
 *
 * Reference data, rule values and legal references for the Syrian Arab Republic,
 * plus the demonstration data used in the bid rehearsals.
 *
 * Status of values: the new pound (Decree 293/2025) is as publicly reported; every
 * other rule value is a SAMPLE until confirmed by a Syrian legal / PFM adviser.
 * Organisation, people and amount values are sample data, not real figures.
 */
import { seedBudgetStage3 } from "./budget3.js";
import { seedExpenditureStage5 } from "./expenditure5.js";
import { seedCashStage6 } from "./cash6.js";
import { seedAccountingStage7 } from "./accounting7.js";
import { seedFiscalStage8 } from "./fiscal8.js";
import { seedSystemStage9 } from "./system9.js";
import { seedAssetsStage10 } from "./assets10.js";
import { seedStoresStage11 } from "./stores11.js";
import crypto from "node:crypto";
import { sha256 } from "../../lib/security.js";
import { computePension } from "../../modules/pensions/pensions.service.js";
import { lastQuarters } from "../../modules/reconciliation/reconciliation.service.js";
import { regenerateIn } from "../../modules/debt/debt.register.js";
import { addMonths } from "../../modules/debt/debt.engine.js";
import type { CountryPack, SeedContext } from "../types.js";

/** Builds a mod-97-valid IBAN for sample suppliers. */
export function makeIban(country: string, bban: string): string {
  const s = bban + country + "00";
  let rem = 0;
  for (const ch of s) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return country + String(98 - rem).padStart(2, "0") + bban;
}

const ORGS: [string, string, string | null, string | null, string, string, string][] = [
  // id, kind, parent, governorate, en, ar, fr
  ["MOF", "MOF", null, "DAM", "Ministry of Finance", "وزارة المالية", "Ministère des Finances"],
  ["TRE-HQ", "TREASURY_HQ", "MOF", "DAM", "MoF Treasury HQ", "الإدارة العامة للخزينة", "Trésor central (MdF)"],
  ["RTO-DAM", "REGIONAL_TREASURY", "TRE-HQ", "DAM", "Damascus Regional Treasury Office", "مكتب الخزينة في محافظة دمشق", "Trésorerie régionale de Damas"],
  ["RTO-ALE", "REGIONAL_TREASURY", "TRE-HQ", "ALE", "Aleppo Regional Treasury Office", "مكتب الخزينة في محافظة حلب", "Trésorerie régionale d’Alep"],
  ["MIN-0203", "MINISTRY", null, "DAM", "Ministry of Health", "وزارة الصحة", "Ministère de la Santé"],
  ["MIN-0410", "MINISTRY", null, "DAM", "Ministry of Education", "وزارة التربية", "Ministère de l’Éducation"],
  ["FC-0203", "CONTROLLER", "MIN-0203", "DAM", "Financial Controller – Ministry of Health", "المراقب المالي – وزارة الصحة", "Contrôleur financier – Santé"],
  ["FC-0410", "CONTROLLER", "MIN-0410", "DAM", "Financial Controller – Ministry of Education", "المراقب المالي – وزارة التربية", "Contrôleur financier – Éducation"],
  ["SU-0203-01", "SPENDING_UNIT", "MIN-0203", "DAM", "Damascus Health Directorate", "مديرية صحة دمشق", "Direction de la santé de Damas"],
  ["SU-0410-05", "SPENDING_UNIT", "MIN-0410", "ALE", "Aleppo Education Directorate", "مديرية تربية حلب", "Direction de l’éducation d’Alep"],
  ["COFC", "AUDIT", null, "DAM", "Central Organisation for Financial Control", "الجهاز المركزي للرقابة المالية", "Organisme central de contrôle financier"],
  ["DP-SAMPLE", "EXTERNAL", null, null, "SAMPLE – Development partner (project supervision)", "عينة – شريك تنمية (الإشراف على المشاريع)", "EXEMPLE – Partenaire au développement (supervision)"],
];

const USERS: [string, string, string, string, string][] = [
  // username, role, org, name en, name ar
  ["su.health", "SPENDING_UNIT", "SU-0203-01", "Rana Haddad", "رنا حداد"],
  ["su.education", "SPENDING_UNIT", "SU-0410-05", "Omar Kassab", "عمر قصاب"],
  ["su2.education", "SPENDING_UNIT", "SU-0410-05", "Nour Halabi", "نور حلبي"],
  ["min.health", "MINISTRY_APPROVER", "MIN-0203", "Dr Samer Khoury", "د. سامر خوري"],
  ["dep.health", "MINISTRY_APPROVER", "MIN-0203", "Dr Lina Haddad", "د. لينا حداد"],
  ["asst.health", "MINISTRY_APPROVER", "MIN-0203", "Mr Fadi Nasser", "أ. فادي ناصر"],
  ["min.education", "MINISTRY_APPROVER", "MIN-0410", "Lina Saleh", "لينا صالح"],
  ["dep.education", "MINISTRY_APPROVER", "MIN-0410", "Karim Hamdan", "كريم حمدان"],
  ["fc.health", "FIN_CONTROLLER", "FC-0203", "Maher Al-Ali", "ماهر العلي"],
  ["fc.education", "FIN_CONTROLLER", "FC-0410", "Hiba Darwish", "هبة درويش"],
  ["rto.damascus", "REGIONAL_TREASURY", "RTO-DAM", "Khaled Mansour", "خالد منصور"],
  ["rto.aleppo", "REGIONAL_TREASURY", "RTO-ALE", "Nour Hamwi", "نور حموي"],
  ["treasury.hq", "TREASURY_HQ", "TRE-HQ", "Bassam Youssef", "بسام يوسف"],
  ["admin", "ADMIN", "MOF", "System Administrator", "مدير النظام"],
  ["auditor.cofc", "AUDITOR", "COFC", "Ahmad Shami", "أحمد شامي"],
  // user groups of RFP 2.1.7: read-only partner, oversight and support accounts, and a project implementation unit
  ["dp.partner", "DEV_PARTNER", "DP-SAMPLE", "Sample Partner Supervisor", "مشرف شريك التنمية (عينة)"],
  ["top.mof", "TOP_MANAGEMENT", "MOF", "Sample Senior Manager", "مدير أول (عينة)"],
  ["super.support", "SUPER_USER", "MOF", "Rami Aziz", "رامي عزيز"],
  ["piu.health", "SPENDING_UNIT", "SU-0203-01", "Sawsan Halabi", "سوسن حلبي"],
  ["cashier.damascus", "REVENUE_OFFICER", "RTO-DAM", "Yara Nassar", "يارا نصار"],
  ["helpdesk.mof", "HELPDESK", "MOF", "Dima Haddad", "ديما حداد"],
  ["hr.mof", "HR_OFFICER", "MOF", "Fadi Sabbagh", "فادي صباغ"],
  ["hr.health", "HR_OFFICER", "MIN-0203", "Lina Kassab", "لينا قصاب"],
  ["hr.head", "HR_OFFICER", "MOF", "Maya Shami", "مايا الشامي"],
  ["budget.mof", "BUDGET_DIRECTOR", "MOF", "Rami Atassi", "رامي الأتاسي"],
  ["budget.head", "BUDGET_DIRECTOR", "MOF", "Mouna Sabbagh", "منى صباغ"],
  ["gl.mof", "ACCOUNTANT", "TRE-HQ", "Salma Hijazi", "سلمى حجازي"],
  ["proc.health", "PROCUREMENT_OFFICER", "MIN-0203", "Tarek Sayegh", "طارق صايغ"],
  ["proc.education", "PROCUREMENT_OFFICER", "MIN-0410", "Reem Jabri", "ريم جابري"],
  ["stores.health", "STORES_OFFICER", "MIN-0203", "Hani Mardini", "هاني مارديني"],
  // stage 11: the stores reviewer and the chief store officer (their duties are in store_duties)
  ["stores.review.health", "STORES_OFFICER", "MIN-0203", "Rasha Darwish", "رشا درويش"],
  ["chief.stores.health", "STORES_OFFICER", "MIN-0203", "Omar Haddad", "عمر حداد"],
  ["pension.mof", "PENSION_OFFICER", "MOF", "Nadia Halabi", "نادية حلبي"],
  ["debt.mof", "DEBT_OFFICER", "MOF", "Hala Khatib", "هالة الخطيب"],
  ["debt.head", "DEBT_OFFICER", "MOF", "Ziad Moualem", "زياد المعلم"],
];

const LINES: [string, string, string, string, string, string, string, string, string, number][] = [
  // id, ministry, unit, economic, functional, programme, en, ar, fr, allotment (new SYP)
  ["0203-01-2221", "MIN-0203", "SU-0203-01", "2221", "0731", "P07", "Medicines and medical supplies", "أدوية ومستلزمات طبية", "Médicaments et fournitures médicales", 6_000_000],
  ["0203-01-2231", "MIN-0203", "SU-0203-01", "2231", "0731", "P07", "Maintenance of medical equipment", "صيانة التجهيزات الطبية", "Entretien du matériel médical", 2_500_000],
  ["0203-01-3121", "MIN-0203", "SU-0203-01", "3121", "0731", "P07", "Medical equipment (capital)", "تجهيزات طبية (استثمارية)", "Équipement médical (investissement)", 18_000_000],
  ["0410-05-2211", "MIN-0410", "SU-0410-05", "2211", "0912", "P12", "School supplies", "لوازم مدرسية", "Fournitures scolaires", 3_000_000],
  ["0410-05-3112", "MIN-0410", "SU-0410-05", "3112", "0912", "P12", "School rehabilitation works", "أعمال إعادة تأهيل المدارس", "Réhabilitation des écoles", 25_000_000],
];

/** Demo API key for the MoAD interface. Override with MOAD_API_KEY; never use the default outside a demo. */
export const DEMO_MOAD_KEY = process.env.MOAD_API_KEY ?? "zc-demo-moad-7f3a9c2e51b84d06";
/** Demo key for the Budget Transparency Portal feed. Override with TRANSPARENCY_API_KEY. */
export const DEMO_TRANSPARENCY_KEY = process.env.TRANSPARENCY_API_KEY ?? "zc-demo-transparency-4b1e8d27a9c3";
export const DEMO_ABIS_KEY = process.env.BIOMETRIC_API_KEY ?? "zc-demo-abis-4c81e0b7a29f5d13";
export const DEMO_PAYSYS_KEY = process.env.PAYMENT_SYSTEM_API_KEY ?? "zc-demo-paysys-91d2e6a07c3b48f5";
export const DEMO_DMS_KEY = process.env.DEBT_SYSTEM_API_KEY ?? "zc-demo-dmfas-5be27c19d04a83f6";

export const SAMPLE_SUPPLIER = { name: "Al-Sham Medical Supplies", iban: makeIban("SY", "0010000000123456789012") };

export const syria: CountryPack = {
  code: "sy",
  name: { en: "Syrian Arab Republic", ar: "الجمهورية العربية السورية", fr: "République arabe syrienne" },
  currency: { code: "SYP", name: { en: "Syrian pound", ar: "ليرة سورية", fr: "livre syrienne" }, decimals: 2 },
  defaultLanguage: "ar",
  legal: {
    virements: { ref: "Legislative Decree 54/2006", title: { en: "Basic Finance Law", ar: "القانون المالي الأساسي", fr: "Loi financière de base" }, status: "under_revision", note: "Limits are samples; the law is being revised." },
    income_tax: { ref: "New Income Tax Law (draft)", title: { en: "Income Tax Law", ar: "قانون ضريبة الدخل", fr: "Loi sur l’impôt sur le revenu" }, status: "draft", note: "Bands are samples until the law is enacted." },
    revenue_sharing: { ref: "Local administration framework", title: { en: "Revenue sharing with governorates", ar: "تقاسم الإيرادات مع المحافظات", fr: "Partage des recettes avec les gouvernorats" }, status: "sample", note: "Shares per revenue code to confirm." },
    e_signature: { ref: "Law 3/2014", title: { en: "Electronic Signature and Network Services Law", ar: "قانون التوقيع الإلكتروني وخدمات الشبكة", fr: "Loi sur la signature électronique" }, status: "in_force", note: "Production keys need certificates from the accredited Syrian authority." },
    redenomination: { ref: "Decree 293/2025", title: { en: "New Syrian pound (100 old = 1 new)", ar: "الليرة السورية الجديدة", fr: "Nouvelle livre syrienne" }, status: "in_force" },
    foreign_currency: { ref: "Central Bank of Syria rate", title: { en: "Donor funds in foreign currency", ar: "أموال المانحين بالعملة الأجنبية", fr: "Fonds des bailleurs en devises" }, status: "sample", note: "Rate source to confirm." },
    budget_preparation: { ref: "Legislative Decree 54/2006", title: { en: "Budget preparation and approval", ar: "إعداد الموازنة وإقرارها", fr: "Préparation et adoption du budget" }, status: "sample", note: "Calendar and ceiling rules to confirm." },
    procurement: { ref: "Law 51/2004", title: { en: "Public contracts system", ar: "نظام العقود للجهات العامة", fr: "Régime des marchés publics" }, status: "sample", note: "Method thresholds are samples; World Bank rules apply to Bank-financed contracts." },
    payroll: { ref: "Social insurance and payroll regulations", title: { en: "Allowances, deductions and contributions", ar: "التعويضات والحسميات والاشتراكات", fr: "Indemnités, retenues et cotisations" }, status: "sample", note: "Pay elements and rates are samples until confirmed with the Ministry of Finance and the social insurance organisation." },
    civil_service: { ref: "Law 50/2004", title: { en: "Basic Law for State Employees", ar: "القانون الأساسي للعاملين في الدولة", fr: "Statut général des fonctionnaires" }, status: "sample", note: "Leave entitlements are samples." },
    fixed_assets: { ref: "Government accounting rules", title: { en: "Fixed assets and stores", ar: "الأصول الثابتة والمستودعات", fr: "Immobilisations et magasins" }, status: "sample", note: "Useful lives are samples." },
  },
  async seed(c, ctx: SeedContext) {
    const year = ctx.year, pw = ctx.passwordHash;
    for (const o of ORGS) await c.query("INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5,$6,$7)", o);
    if (ctx.demo) for (const u of USERS) await c.query("INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash) VALUES ($1,$2,$3,$4,$5,$6)", [...u, pw]);
    // the titles that decide which leave steps each approver signs (RFP 3.10.6)
    // central administration (P1) gives definitive approval of sovereign data and transfers between ministries (RFP 3.10.2)
    if (ctx.demo) await c.query("UPDATE users SET hr_authority = 'P1' WHERE username = 'hr.head'");
    // user groups and sample CRUD profiles (RFP 2.1.7)
    await c.query(`INSERT INTO access_profiles (code, name_en, name_ar, name_fr, rights, updated_by) VALUES
      ('READ_ONLY', 'Read only', 'قراءة فقط', 'Lecture seule', '{"*":"R"}', 'seed'),
      ('PIU_OFFICER', 'Project implementation unit officer', 'موظف وحدة تنفيذ المشاريع', 'Agent d’unité de projet', '{"documents":"CRU","commitments":"CR","procurements":"CRU","*":"R"}', 'seed')
      ON CONFLICT (code) DO NOTHING`);
    await c.query("UPDATE users u SET user_group = (SELECT g.code FROM user_groups g WHERE u.role = ANY(g.roles) ORDER BY g.sort LIMIT 1) WHERE user_group IS NULL");
    if (ctx.demo) await c.query("UPDATE users SET user_group = 'PIU', access_profile = 'PIU_OFFICER' WHERE username = 'piu.health'");
    if (ctx.demo) await c.query("UPDATE users SET user_group = 'TOP_MANAGEMENT' WHERE username LIKE 'min.%' OR username IN ('dep.health', 'asst.health', 'dep.education')");
    if (ctx.demo) await c.query(`UPDATE users SET approval_title = CASE username WHEN 'dep.health' THEN 'DEPUTY_MINISTER' WHEN 'dep.education' THEN 'DEPUTY_MINISTER' WHEN 'asst.health' THEN 'ASSISTANT_MINISTER' ELSE 'MINISTER' END
                                  WHERE role = 'MINISTRY_APPROVER'`);
    else await c.query("INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash) VALUES ('admin','ADMIN','MOF','System Administrator','مدير النظام',$1)", [pw]);
    for (const l of LINES) {
      await c.query(`INSERT INTO budget_lines (id, ministry_id, spending_unit_id, economic, functional, programme, name_en, name_ar, name_fr, allotment, year, fund)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'01')`, [...l, year]);
    }
    const rules: [string, string | null, any, string][] = [
      ["VISA_THRESHOLD", null, { amount: 500_000 }, `${year}-01-01`],
      ["CASH_LIMIT_MONTHLY", "SU-0203-01", { amount: 20_000_000 }, `${year}-01-01`],
      ["CASH_LIMIT_MONTHLY", "SU-0410-05", { amount: 15_000_000 }, `${year}-01-01`],
      ["TSA_DEBIT_ACCOUNT", null, { account: "SY-CBS-TSA-0001" }, `${year}-01-01`],
      ["REJECTION_REASON_MIN", null, { chars: 10 }, `${year}-01-01`],
      ["REC_DEADLINE_DAYS", null, { days: 30 }, `${year - 1}-01-01`],
      ["HELPDESK_SLA_DAYS", null, { days: 5 }, `${year - 1}-01-01`],
      // Illustrative factors for the demonstration; the real ones are agreed with the Ministry and the World Bank
      ["GHG_FACTORS", null, { kgPerDocument: 0.03, kgPerTrip: 0.4, tripsPerDocument: 0.5 }, `${year - 1}-01-01`],
    ];
    for (const r of rules) await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ($1,$2,$3,$4,'Initial configuration','seed')", r);
    const refs: [string, number][] = [
      ["TOTAL_EXECUTION", 100_000_000], ["PAID_TOTAL_BASELINE", 80_000_000], ["PAID_VIA_TSA_BASELINE", 52_000_000],
      ["SIFMIS_EXECUTION_BASELINE", 30_000_000], ["TARGET_IND_1", 0.9], ["TARGET_IND_2", 0.8],
      ["TARGET_IND_3", 0.9], ["TARGET_IND_5", 0.95], ["TARGET_IND_4", 0.9], ["TARGET_IND_7", 0.95],
      ["PAYROLL_HEADCOUNT", 48],
    ];
    for (const [k, v] of refs) await c.query("INSERT INTO reference_figures (key, period, value, source) VALUES ($1,$2,$3,'Sample data for demonstration')", [k, String(year), v]);
    await seedBanking(c, ctx.demo);
    await seedRevenue(c, ctx.demo);
    await c.query("UPDATE budget_lines SET original_allotment = allotment WHERE original_allotment IS NULL");
    await seedEstablishment(c, year);
    // SAMPLE: capital spending on medical equipment is under quarterly release control; 40% released so far
    await c.query("UPDATE budget_lines SET released = round(allotment * 0.4, 2), warranted = round(allotment * 0.4, 2) WHERE id = '0203-01-3121'");
    await seedSyrianRules(c, year, ctx.demo);
    if (ctx.demo) await seedPortalUsers(c, pw);
    // SAMPLE bridge from the national chart to GFSM 2014, to confirm with the Ministry and the IMF.
    // Functional codes already follow COFOG classes (0731 = 07.3.1), so they need no entries.
    const gfs: [string, string, string, string][] = [
      ["EXPENSE", "2111", "2111", "Salaries and wages"], ["EXPENSE", "2121", "212", "Employer social contributions"], ["EXPENSE", "2731", "273", "Civil service pensions"], ["EXPENSE", "2211", "22", "Supplies"], ["EXPENSE", "2221", "22", "Medicines and medical supplies"],
      ["EXPENSE", "2224", "22", "Vaccines"], ["EXPENSE", "2231", "22", "Maintenance"],
      ["EXPENSE", "3112", "3111", "Buildings and works"], ["EXPENSE", "3121", "3112", "Medical equipment"], ["EXPENSE", "3131", "3112", "Vehicles"], ["EXPENSE", "3141", "3112", "IT equipment"],
      ["REVENUE", "1101", "1151", "Customs duties"], ["REVENUE", "1201", "111", "Income tax (individuals and companies)"], ["REVENUE", "1401", "1422", "Administrative fees"], ["REVENUE", "1501", "1422", "Municipal fees"], ["REVENUE", "9999", "144", "Unclassified receipts – until reclassified"],
    ];
    for (const [scheme, nat, code, note] of gfs) await c.query("INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ($1,$2,$3,$4,$5,'seed')", [scheme, nat, code, `${year - 1}-01-01`, `Sample: ${note}`]);
    // accounts for manual entries (the rest of the chart comes from the budget, bank accounts and revenue codes)
    const accounts: [string, string, string, string, string][] = [
      ["ADV:STAFF", "ASSET", "Staff advances", "سلف العاملين", "Avances au personnel"],
      ["REC:SUSPENSE", "ASSET", "Suspense – items to clear", "حساب معلق – بنود قيد التسوية", "Compte d’attente"],
      ["PAY:TAX-WITHHELD", "LIABILITY", "Income tax withheld on salaries", "ضريبة الدخل المقتطعة من الرواتب", "Impôt retenu sur les salaires"],
      ["NET:ACCUMULATED", "NET_ASSETS", "State Consolidated Fund (accumulated surplus or deficit)", "الصندوق الموحد للدولة (الفائض أو العجز المتراكم)", "Fonds consolidé de l’État (excédent ou déficit cumulé)"],
    ];
    for (const a of accounts) await c.query("INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5)", a);
    if (ctx.demo) {
      // SAMPLE opening balances brought over from the legacy system, dated the first day of last month,
      // so the ledger has a past period to review and close in a demonstration
      const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
      const vd = d.toISOString().slice(0, 10);
      const ob: [string, number, number][] = [["BANK:SY-CBS-TSA-0001", 1_200_000_000, 0], ["BANK:SY-CBS-COL-0001", 85_000_000, 0], ["ADV:STAFF", 3_500_000, 0], ["NET:ACCUMULATED", 0, 1_288_500_000]];
      for (const [acct, dr, cr] of ob) await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ('OB-LEGACY',$1,$2,$3,'opening_balance','OB-LEGACY','Opening balance from the legacy system (sample)',$4)", [acct, dr, cr, vd]);
    }
    if (ctx.demo) await seedSuppliers(c);
    if (ctx.demo) await seedAssetsAndStores(c, year);
    await seedBudgetStage3(c, year, ctx.demo);
    await seedExpenditureStage5(c, year, ctx.demo);
    await seedCashStage6(c, year, ctx.demo);
    await seedAccountingStage7(c, year, ctx.demo);
    await seedFiscalStage8(c, year, ctx.demo);
    await seedSystemStage9(c, ctx.demo);
    await seedAssetsStage10(c, ctx.demo);
    await seedStoresStage11(c, ctx.demo);
    return { orgs: ORGS.length, users: ctx.demo ? USERS.length : 1, lines: LINES.length + 2 };
  },
};

const FIRST = ["محمد", "أحمد", "علي", "خالد", "سامر", "يوسف", "مريم", "فاطمة", "ريم", "هالة", "نادين", "سلمى"];
const LAST = ["الحلبي", "الشامي", "العلي", "حداد", "خوري", "درويش", "قصاب", "منصور", "صالح", "حموي"];

/** Sample national ID (11 digits) for employee `i`. */
export const sampleNid = (i: number) => String(30_000_000_000 + i * 7919);

async function seedBanking(c: any, demo: boolean) {
  const accounts: [string, string, string, string, string][] = [
    ["SY-CBS-TSA-0001", "TSA_MAIN", "Treasury Single Account – main", "حساب الخزينة الموحد – الرئيسي", "Compte unique du Trésor – principal"],
    ["SY-CBS-TSA-0002", "TSA_SUB", "TSA sub-account – Aleppo", "حساب فرعي للخزينة – حلب", "Sous-compte du CUT – Alep"],
    ["SY-CBS-FX-0001", "TSA_SUB", "Treasury foreign-currency account – debt service", "حساب الخزينة بالعملات الأجنبية – خدمة الدين", "Compte en devises du Trésor – service de la dette"],
    ["SY-CBS-COL-0001", "COLLECTION", "Revenue collection account", "حساب تحصيل الإيرادات", "Compte de recouvrement des recettes"],
  ];
  for (const [id, kind, en, ar, fr] of accounts) await c.query("INSERT INTO bank_accounts (id, kind, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5)", [id, kind, en, ar, fr]);

  // the default key is for demonstrations only; outside a demo the client exists only if MOAD_API_KEY is set
  if (demo || process.env.MOAD_API_KEY) await c.query("INSERT INTO api_clients (id, name, key_hash, scopes, rate_per_minute) VALUES ('MOAD', 'Ministry of Administrative Development – HR registry', $1, $2, $3)",
    [sha256(DEMO_MOAD_KEY), ["moad.personnel.write"], Number(process.env.MOAD_RATE_PER_MINUTE ?? 120)]);
  // the Syria Budget Transparency Portal reads published budget execution (RFP 2.17.4 g); demo key only in a demo
  if (demo || process.env.TRANSPARENCY_API_KEY) await c.query("INSERT INTO api_clients (id, name, key_hash, scopes, rate_per_minute) VALUES ('TRANSPARENCY', 'Syria Budget Transparency Portal', $1, $2, 60)",
    [sha256(DEMO_TRANSPARENCY_KEY), ["transparency.read"]]);

  if (!demo) return;
  // 40 payroll employees; the MoAD registry matches 36 of them (sample data)
  for (let i = 1; i <= 40; i++) {
    const ministry = i % 2 ? "MIN-0203" : "MIN-0410";
    const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 3) % LAST.length]}`;
    await c.query("INSERT INTO payroll_employees (employee_no, national_id, full_name_ar, ministry_id, position_id, monthly_net, monthly_gross, biometric_enrolled) VALUES ($1,$2,$3,$4,$5,$6,$6,$7)",
      [`EMP-${String(i).padStart(5, "0")}`, sampleNid(i), name, ministry, `POS-${ministry.slice(4)}-${String(i).padStart(3, "0")}`, 850_000 + (i % 7) * 65_000, i % 3 !== 0]);
    if (i === 39 || i === 40) continue; // not yet in the registry
    const status = i === 37 ? "RETIRED" : "ACTIVE";
    const regMinistry = i === 38 ? (ministry === "MIN-0203" ? "MIN-0410" : "MIN-0203") : ministry;
    await c.query("INSERT INTO moad_registry (national_id, full_name_ar, position_id, ministry_id, grade, status, correlation_id) VALUES ($1,$2,$3,$4,$5,$6,'seed')",
      [sampleNid(i), name, `POS-${ministry.slice(4)}-${String(i).padStart(3, "0")}`, regMinistry, `${1 + (i % 5)}A`, status]);
  }

  // Reconciliation history for the three previous quarters (sample): 9 on time, 1 late, 2 missing
  const today = new Date().toISOString().slice(0, 10);
  const past = lastQuarters(today, 4).slice(0, 3);
  const plan: Record<string, (number | null)[]> = { "SY-CBS-TSA-0001": [12, 9, 15], "SY-CBS-TSA-0002": [21, 48, 18], "SY-CBS-COL-0001": [null, 25, 28], "SY-CBS-FX-0001": [10, 14, 12] };
  for (const [acct, lags] of Object.entries(plan)) {
    for (const [k, q] of past.entries()) {
      const lag = lags[k];
      if (acct === "SY-CBS-TSA-0002" && k === 0) continue; // missing reconciliation
      if (lag === null) continue;
      const done = new Date(Date.parse(q.periodEnd + "T12:00:00Z") + lag * 86_400_000).toISOString();
      await c.query("INSERT INTO reconciliations (account_id, period, period_end, completed_at, matched, completed_by, started_at) VALUES ($1,$2,$3,$4,$5,'seed',$4)",
        [acct, q.period, q.periodEnd, done, 40 + lag]);
    }
  }
}

async function seedRevenue(c: any, demo: boolean) {
  const codes: [string, string, string, string][] = [
    ["1101", "Customs duties", "الرسوم الجمركية", "Droits de douane"],
    ["1201", "Income tax", "ضريبة الدخل", "Impôt sur le revenu"],
    ["1401", "Administrative fees and service charges", "الرسوم الإدارية وبدلات الخدمات", "Frais administratifs et redevances"],
  ];
  for (const [code, en, ar, fr] of codes) await c.query("INSERT INTO revenue_codes (code, name_en, name_ar, name_fr, account_id) VALUES ($1,$2,$3,$4,'SY-CBS-COL-0001')", [code, en, ar, fr]);

  if (!demo) return;
  // Helpdesk history (sample): 6 answered on time, 1 late, 2 open
  const staff = (await c.query("SELECT id FROM users WHERE username = 'helpdesk.mof'")).rows[0].id;
  const day = 86_400_000, now = Date.now();
  const tickets: [string, string, string, number, number | null][] = [
    // category, lang, question, created (days ago), answered after (days) or null
    ["BUDGET", "ar", "كم تبلغ الاعتمادات المخصصة لوزارة الصحة هذا العام؟", 80, 2],
    ["PAYMENT", "ar", "متى يتم صرف مستحقات المورد بعد اعتماد أمر الدفع؟", 70, 3],
    ["REVENUE", "en", "How can I check that my customs receipt is genuine?", 60, 1],
    ["PORTAL", "fr", "Où trouver l’exécution du budget par ministère ?", 45, 4],
    ["BUDGET", "ar", "هل تُنشر الموازنة المبسطة للمواطن على البوابة؟", 30, 2],
    ["OTHER", "en", "Is there an English version of the citizen budget?", 20, 3],
    ["PAYMENT", "ar", "تأخر صرف دفعة لمقاول في حلب، كيف أتابع الطلب؟", 40, 9],
    ["BUDGET", "ar", "ما هي نسبة تنفيذ موازنة التربية حتى الآن؟", 1, null],
    ["REVENUE", "en", "Which revenue codes apply to municipal service fees?", 0, null],
  ];
  let n = 0;
  for (const [cat, lang, q, ago, after] of tickets) {
    const created = new Date(now - ago * day), due = new Date(created.getTime() + 5 * day);
    const answered = after === null ? null : new Date(created.getTime() + after * day);
    await c.query(
      `INSERT INTO helpdesk_tickets (ref, access_code, category, lang, question, status, answer, answered_by, created_at, answered_at, due_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [`HD-${created.getFullYear()}-S${String(++n).padStart(4, "0")}`, "SAMPLE" + n, cat, lang, q, answered ? "ANSWERED" : "OPEN",
       answered ? "Answered by the helpdesk (sample data)." : null, answered ? staff : null, created, answered, due]);
  }

  // Last month's payroll, approved (sample), so indicator 4 has a baseline
  const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  const period = d.toISOString().slice(0, 7);
  for (const ministry of ["MIN-0203", "MIN-0410"]) {
    const emps = (await c.query(
      `SELECT p.employee_no, p.monthly_net, p.monthly_gross, (m.status = 'ACTIVE' AND m.ministry_id = p.ministry_id) AS ok,
              CASE WHEN m.national_id IS NULL THEN 'NOT_IN_REGISTRY' WHEN m.status <> 'ACTIVE' THEN 'NOT_ACTIVE_IN_REGISTRY' WHEN m.ministry_id <> p.ministry_id THEN 'DIFFERENT_MINISTRY' END AS why
         FROM payroll_employees p LEFT JOIN moad_registry m ON m.national_id = p.national_id WHERE p.ministry_id = $1`, [ministry])).rows;
    const inc = emps.filter((e: any) => e.ok);
    const run = (await c.query(
      `INSERT INTO payroll_runs (period, ministry_id, status, employees, excluded, total_net, created_by, approved_by, approved_at)
       VALUES ($1,$2,'APPROVED',$3,$4,$5,'seed','seed',now()) RETURNING id`,
      [period, ministry, inc.length, emps.length - inc.length, inc.reduce((s: number, e: any) => s + Number(e.monthly_net), 0)])).rows[0];
    // history as migrated from the old system: gross, net and the difference as deductions (no element detail)
    for (const e of emps) await c.query("INSERT INTO payroll_run_lines (run_id, employee_no, basic, gross, deductions, tax, net, employer, included, exclusion) VALUES ($1,$2,$3,$3,$4,0,$5,0,$6,$7)",
      [run.id, e.employee_no, e.monthly_gross, Math.max(0, Number(e.monthly_gross) - Number(e.monthly_net)), e.monthly_net, !!e.ok, e.ok ? null : e.why]);
  }
}

/**
 * Syria-specific configuration and data.
 * REDENOMINATION is from Decree 293/2025 as reported (1 Jan 2026, 100 old = 1 new; old notes legal tender until 31 Jul 2026).
 * Every other value below is a SAMPLE to be replaced once confirmed by a Syrian legal / PFM adviser.
 */
async function seedSyrianRules(c: any, year: number, demo: boolean) {
  const rule = (key: string, scope: string | null, value: any, from: string, note: string) =>
    c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ($1,$2,$3,$4,$5,'seed')", [key, scope, value, from, note]);
  await rule("REDENOMINATION", null, { decree: "293/2025", effectiveDate: "2026-01-01", factor: 100, oldNotesLegalTenderUntil: "2026-07-31" }, "2026-01-01", "Decree 293/2025 as reported by the Central Bank of Syria");
  await rule("INCOME_TAX", null, { exemption: 300_000, brackets: [{ upTo: 500_000, rate: 0.05 }, { upTo: 1_000_000, rate: 0.10 }, { upTo: null, rate: 0.15 }] }, `${year}-01-01`, "SAMPLE brackets – replace with the New Income Tax Law");
  await rule("VIREMENT_LIMITS", null, { ministryMaxAmount: 1_000_000, ministryMaxShare: 0.10, protectedChapters: ["21"] }, `${year}-01-01`, "SAMPLE limits – to confirm under Decree 54/2006 and its revision");
  for (const [code, share] of [["1101", 0], ["1201", 0.2], ["1401", 0.5]] as const) {
    await rule("REVENUE_SHARING", code, { governorateShare: share }, `${year}-01-01`, "SAMPLE share – to confirm");
  }
  await rule("PROCUREMENT_METHOD", null, { bands: [
    { upTo: 1_000_000, method: "DIRECT", minBids: 1, minDays: 0 },
    { upTo: 15_000_000, method: "RFQ", minBids: 3, minDays: 0 },
    { upTo: null, method: "OPEN_TENDER", minBids: 1, minDays: 21 },
  ] }, `${year}-01-01`, "SAMPLE thresholds in new pounds – to confirm under Law 51/2004; World Bank Procurement Regulations apply to Bank-financed contracts");
  await rule("CONTRACT_MANAGEMENT", null, { variationLimitPct: 15, maxAdvancePct: 20, maxRetentionPct: 10, maxPerformancePct: 10, guaranteeWarningDays: 30 },
    `${year}-01-01`, "SAMPLE limits – to confirm with the Ministry; for Bank-financed contracts the World Bank's prior-review and variation rules apply");
  // demo: two-step sign-in available to everyone but required of no role, so rehearsals run unattended;
  // production: required of the roles that move or account for money and of administrators
  await rule("SECURITY", null, demo
    ? { passwordMinLength: 10, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: [] }
    : { passwordMinLength: 12, passwordHistory: 5, passwordMaxAgeDays: 90, mfaRequiredRoles: ["ADMIN", "TREASURY_HQ", "REGIONAL_TREASURY", "FIN_CONTROLLER", "ACCOUNTANT", "BUDGET_DIRECTOR"] },
    `${year}-01-01`, demo ? "Demonstration policy: two-step sign-in optional" : "Production policy");
  await rule("FIXED_ASSETS", null, { threshold: 500_000, classes: [
    { code: "MED_EQUIP", economic: ["3121"], lifeYears: 8, name: { en: "Medical equipment", ar: "التجهيزات الطبية", fr: "Équipement médical" } },
    { code: "BUILDINGS", economic: ["3112"], lifeYears: 40, name: { en: "Buildings and works", ar: "المباني والأعمال", fr: "Bâtiments et ouvrages" } },
    { code: "VEHICLES", economic: ["3131"], lifeYears: 5, name: { en: "Vehicles", ar: "المركبات", fr: "Véhicules" } },
    { code: "IT_EQUIP", economic: ["3141"], lifeYears: 4, name: { en: "IT equipment", ar: "تجهيزات المعلوماتية", fr: "Matériel informatique" } },
  ] }, `${year}-01-01`, "SAMPLE classes, useful lives and threshold – to confirm with the Ministry of Finance accounting rules");
  await rule("FX_RATE", "USD", { sypPerUnit: 110 }, `${year}-01-01`, "SAMPLE rate in new pounds – use the Central Bank of Syria rate");
  await rule("TSA_DEBIT_ACCOUNT", "CUR:USD", { account: "SY-CBS-USD-0001" }, `${year}-01-01`, "Donor designated account (USD)");
  await c.query("INSERT INTO bank_accounts (id, kind, name_en, name_ar, name_fr, currency, central_government) VALUES ($1,'DONOR',$2,$3,$4,'USD',FALSE)",
    ["SY-CBS-USD-0001", "Donor designated account (USD) – health grant", "الحساب المخصص للمانحين (دولار) – منحة الصحة", "Compte désigné bailleur (USD) – don santé"]);
  // a donor-funded line in USD and a salaries line (chapter 21, protected from virements)
  await c.query(`INSERT INTO budget_lines (id, ministry_id, spending_unit_id, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, year, fund, currency)
    VALUES ('0203-01-2224','MIN-0203','SU-0203-01','2224','0731','P07','Vaccines (donor grant, USD)','لقاحات (منحة مانحين، دولار)','Vaccins (don, USD)',250000,250000,$1,'DON','USD'),
           ('0203-01-2111','MIN-0203','SU-0203-01','2111','0731','P07','Salaries and wages','الرواتب والأجور','Salaires et traitements',300000000,300000000,$1,'01','SYP'),
           ('0203-01-2121','MIN-0203','SU-0203-01','2121','0731','P07','Employer social contributions','اشتراكات التأمينات الاجتماعية (حصة الجهة)','Cotisations sociales employeur',45000000,45000000,$1,'01','SYP'),
           ('0410-05-2111','MIN-0410','SU-0410-05','2111','0912','P12','Salaries and wages','الرواتب والأجور','Salaires et traitements',300000000,300000000,$1,'01','SYP'),
           ('0410-05-2121','MIN-0410','SU-0410-05','2121','0912','P12','Employer social contributions','اشتراكات التأمينات الاجتماعية (حصة الجهة)','Cotisations sociales employeur',45000000,45000000,$1,'01','SYP')`, [year]);
  await seedPayroll(c, year, demo);
  await seedBiometrics(c, year, demo);
  await seedPensions(c, year, demo);
  await seedRevenueManagement(c, year, demo);
  await seedRevenueStage1(c, year);
  await seedDebt(c, year, demo);
  await seedHrOrganisation(c, year, demo);
  await seedPayrollStage2(c, year, demo);
  await seedHrCases(c, year, demo);
  await seedHrTalent(c, year, demo);
  await seedHrPortal(c, year, demo);
}

/**
 * HR establishment (SAMPLE values to confirm under the Basic Law for State Employees, Law 50/2004):
 * grade salary ranges, one position per employee on the payroll plus vacancies, and leave entitlements.
 */
async function seedEstablishment(c: any, year: number) {
  const grades: [string, string, string, string, number, number][] = [
    ["1A", "Grade 1 (senior)", "الفئة الأولى", "Catégorie 1", 700_000, 1_000_000],
    ["2A", "Grade 2", "الفئة الثانية", "Catégorie 2", 800_000, 1_150_000],
    ["3A", "Grade 3", "الفئة الثالثة", "Catégorie 3", 900_000, 1_300_000],
    ["4A", "Grade 4", "الفئة الرابعة", "Catégorie 4", 1_000_000, 1_450_000],
    ["5A", "Grade 5", "الفئة الخامسة", "Catégorie 5", 1_150_000, 1_600_000],
  ];
  for (const g of grades) await c.query("INSERT INTO hr_grades (code, name_en, name_ar, name_fr, min_gross, max_gross) VALUES ($1,$2,$3,$4,$5,$6)", g);
  const titles: Record<string, [string, string, string]> = {
    "MIN-0203": ["Health officer", "موظف صحي", "Agent de santé"],
    "MIN-0410": ["Teacher", "مدرّس", "Enseignant"],
  };
  const emps = (await c.query("SELECT employee_no, ministry_id, position_id, national_id FROM payroll_employees ORDER BY employee_no")).rows;
  for (const e of emps) {
    const grade = (await c.query("SELECT grade FROM moad_registry WHERE national_id = $1", [e.national_id])).rows[0]?.grade ?? "3A";
    const [en, ar, fr] = titles[e.ministry_id] ?? ["Officer", "موظف", "Agent"];
    await c.query("INSERT INTO hr_positions (id, ministry_id, title_en, title_ar, title_fr, grade, created_by) VALUES ($1,$2,$3,$4,$5,$6,'seed')", [e.position_id, e.ministry_id, en, ar, fr, grade]);
    await c.query("UPDATE payroll_employees SET grade = $2, hire_date = $3 WHERE employee_no = $1", [e.employee_no, grade, `${year - 1 - (Number(e.employee_no.slice(4)) % 9)}-09-01`]);
  }
  const vacancies: [string, string, string | null, string, string, string, string][] = [
    ["POS-0203-V01", "MIN-0203", "SU-0203-01", "Nurse, intensive care", "ممرض/ة عناية مشددة", "Infirmier·ère, soins intensifs", "3A"],
    ["POS-0203-V02", "MIN-0203", "SU-0203-01", "Pharmacist", "صيدلاني/ة", "Pharmacien·ne", "2A"],
    ["POS-0203-V03", "MIN-0203", "SU-0203-01", "Biomedical engineer", "مهندس/ة طبي حيوي", "Ingénieur·e biomédical·e", "2A"],
    ["POS-0410-V01", "MIN-0410", "SU-0410-05", "Mathematics teacher", "مدرّس/ة رياضيات", "Enseignant·e de mathématiques", "3A"],
  ];
  for (const v of vacancies) await c.query("INSERT INTO hr_positions (id, ministry_id, unit_id, title_en, title_ar, title_fr, grade, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'seed')", v);
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('LEAVE', $1, $2, 'Leave kinds, limits and approval chain as set out in the RFP (section 3.10.6); maternity days, permissions and step time limits are SAMPLE values to confirm; weekend Friday and Saturday', 'seed')",
    [SYRIA_LEAVE, `${year - 1}-01-01`]);
}

/** SAMPLE supplier register for demonstrations (invented companies, valid test IBANs). */
async function seedSuppliers(c: any) {
  const by = (await c.query("SELECT id FROM users WHERE username = 'proc.health'")).rows[0].id;
  const suppliers: [string, string, string][] = [
    [SAMPLE_SUPPLIER.name, "TX-0100231", SAMPLE_SUPPLIER.iban],
    ["Barada Medical Equipment", "TX-0100877", makeIban("SY", "0010000000555000111222")],
    ["Orontes Healthcare Trading", "TX-0201450", makeIban("SY", "0020000000777000333444")],
    ["Qasioun Engineering and Contracting", "TX-0300912", makeIban("SY", "0030000000999000555666")],
  ];
  for (const [i, [name, tax, iban]] of suppliers.entries()) {
    await c.query("INSERT INTO suppliers (ref, name, tax_id, iban, created_by) VALUES ($1,$2,$3,$4,$5)", [`SUP-${String(i + 1).padStart(6, "0")}`, name, tax, iban, by]);
  }
  await c.query("SELECT setval('supplier_ref_seq', $1)", [suppliers.length]);
}

/**
 * SAMPLE asset register and stores for demonstrations: assets brought from the legacy
 * register with depreciation to the end of last year, and a few stock items with
 * opening receipts. Invented values.
 */
async function seedAssetsAndStores(c: any, year: number) {
  const { insertAsset, assetRule } = await import("../../modules/assets/assets.service.js");
  const by = (await c.query("SELECT id, username FROM users WHERE username = 'stores.health'")).rows[0];
  const rule = await assetRule(c);
  const cls = (code: string) => rule.classes.find((k: any) => k.code === code)!;
  const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  const vd = d.toISOString().slice(0, 10); // brought over with the opening balances
  d.setUTCMonth(d.getUTCMonth() - 1);
  const before = d.toISOString().slice(0, 7); // accumulated depreciation is to the end of the month before
  const assets: [string, string, string, number, string, number][] = [
    ["MED_EQUIP", "X-ray unit, digital radiography", "Al-Mouwasat Hospital, radiology", 9_600_000, `${year - 3}-03-15`, 3_300_000],
    ["MED_EQUIP", "Anaesthesia workstation", "Al-Mujtahed Hospital, theatre 2", 4_800_000, `${year - 2}-06-01`, 1_050_000],
    ["VEHICLES", "Ambulance, 4x4", "Damascus Health Directorate, garage", 7_200_000, `${year - 1}-02-10`, 1_320_000],
    ["BUILDINGS", "Primary health centre, Mezzeh", "Mezzeh, Damascus", 60_000_000, `${year - 6}-01-01`, 9_000_000],
  ];
  for (const [k, desc, loc, cost, acq, acc] of assets) await insertAsset(c, by, {
    class: cls(k), description: desc, ministryId: "MIN-0203", unitId: "SU-0203-01", location: loc, cost, acquiredOn: acq,
    openingDepreciation: acc, depreciatedTo: before, source: "LEGACY", valueDate: vd,
  });
  const items: [string, string, string, number, number, number][] = [
    ["MED-INS-10", "Insulin, 10 ml vial", "vial", 200, 600, 42_000],
    ["MED-GLV-100", "Surgical gloves, box of 100", "box", 50, 140, 38_500],
    ["MED-SYR-5", "Syringe 5 ml, sterile", "piece", 2_000, 5_000, 350],
  ];
  const store = (await c.query(`INSERT INTO stores (ministry_id, code, name_en, name_ar, name_fr, location, governorate) VALUES ('MIN-0203','MAIN','Main store','المستودع الرئيسي','Magasin principal','Medical stores, Damascus','DAM') RETURNING id`)).rows[0].id;
  const itemCodes: Record<string, string> = { "MED-GLV-100": "42132203" };
  for (const [code, name, unit, reorder, qty, cost] of items) {
    const it = (await c.query("INSERT INTO stock_items (ministry_id, code, name, unit, reorder_level, created_by, item_code, category) VALUES ('MIN-0203',$1,$2,$3,$4,$5,$6,'MEDICAL') RETURNING id", [code, name, unit, reorder, by.id, itemCodes[code] ?? null])).rows[0];
    const n = (await c.query("SELECT nextval('stock_ref_seq') AS n")).rows[0].n;
    await c.query("INSERT INTO stock_moves (ref, item_id, store_id, kind, qty, value, note, created_by) VALUES ($1,$2,$3,'RECEIPT',$4,$5,'Opening stock count (sample)',$6)",
      [`OPN-${year}-${String(n).padStart(6, "0")}`, it.id, store, qty, qty * cost, by.id]);
  }
}

/**
 * Payroll reference data. SAMPLE elements and rates for demonstration, to replace with the
 * Syrian allowances, social insurance rates and deductions once confirmed: cost-of-living and
 * family allowances, a remote-area allowance, social insurance (employee and employer shares),
 * union dues and salary-advance recovery. Banks and a wallet salaries are paid through; each
 * employee's pay details; the calendar of the year.
 */
async function seedPayroll(c: any, year: number, demo: boolean) {
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('PAYROLL', $1, $2, 'Salaries on economic code 2111; income tax withheld goes to revenue code 1201', 'seed')",
    [{ salaryEconomic: "2111", taxRevenueCode: "1201" }, `${year - 1}-01-01`]);
  const gosi = makeIban("SY", "0010000000900000000001"), union = makeIban("SY", "0010000000900000000002");
  const els: any[] = [
    ["COLA", "EARNING", "Cost-of-living allowance", "تعويض غلاء المعيشة", "Indemnité de vie chère", "FIXED", true, false, false, false, null, null, null, { amount: 75_000 }],
    ["FAMILY", "EARNING", "Family allowance", "التعويض العائلي", "Allocations familiales", "PER_EMPLOYEE", false, false, false, false, null, null, null, null],
    ["REMOTE", "EARNING", "Remote-area allowance", "تعويض المناطق النائية", "Indemnité de zone éloignée", "PCT_BASIC", false, true, true, false, null, null, null, { rate: 0.10 }],
    ["SOCIAL_EE", "DEDUCTION", "Social insurance – employee share", "التأمينات الاجتماعية – حصة العامل", "Assurance sociale – part salariale", "PCT_PENSIONABLE", true, false, false, false, null,
      "General Organisation for Social Insurance", gosi, { rate: 0.07 }],
    ["UNION", "DEDUCTION", "Union dues", "اشتراك النقابة", "Cotisation syndicale", "FIXED", false, false, false, false, null, "General Federation of Trade Unions", union, { amount: 1_500 }],
    ["ADVANCE", "DEDUCTION", "Salary advance recovery", "استرداد سلفة على الراتب", "Remboursement d’avance sur salaire", "PER_EMPLOYEE", false, false, false, false, null, null, null, null],
    ["SOCIAL_ER", "EMPLOYER", "Social insurance – employer share", "التأمينات الاجتماعية – حصة الجهة", "Assurance sociale – part patronale", "PCT_PENSIONABLE", true, false, false, false, "2121",
      "General Organisation for Social Insurance", gosi, { rate: 0.14 }],
  ];
  for (const [code, kind, en, ar, fr, method, all, taxable, pensionable, preTax, economic, payee, iban, rate] of els) {
    await c.query(`INSERT INTO pay_elements (code, kind, name_en, name_ar, name_fr, method, applies_to_all, taxable, pensionable, pre_tax, economic, payee_name, payee_iban, created_by)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'seed')`, [code, kind, en, ar, fr, method, all, taxable, pensionable, preTax, economic, payee, iban]);
    if (rate) await c.query("INSERT INTO pay_element_rates (element, effective_from, amount, rate, note, created_by) VALUES ($1,$2,$3,$4,'SAMPLE rate – to confirm','seed')",
      [code, `${year - 1}-01-01`, rate.amount ?? null, rate.rate ?? null]);
  }
  const channels: [string, string, string, string, string, string][] = [
    ["CBOS", "BANK", "Commercial Bank of Syria", "المصرف التجاري السوري", "Banque commerciale de Syrie", makeIban("SY", "0010000000800000000001")],
    ["REB", "BANK", "Real Estate Bank", "المصرف العقاري", "Banque immobilière", makeIban("SY", "0020000000800000000001")],
    ["SHAMCASH", "WALLET", "ShamCash wallet", "محفظة شام كاش", "Portefeuille ShamCash", makeIban("SY", "0030000000800000000001")],
  ];
  for (const ch of channels) await c.query("INSERT INTO payroll_channels (code, kind, name_en, name_ar, name_fr, settlement_iban) VALUES ($1,$2,$3,$4,$5,$6)", ch);
  for (let m = 1; m <= 12; m++) {
    const p = `${year}-${String(m).padStart(2, "0")}`;
    await c.query("INSERT INTO payroll_calendar (period, cutoff_date, pay_date, updated_by) VALUES ($1,$2,$3,'seed')", [p, `${p}-20`, `${p}-25`]);
  }
  await c.query("UPDATE payroll_employees SET spending_unit_id = CASE ministry_id WHEN 'MIN-0203' THEN 'SU-0203-01' WHEN 'MIN-0410' THEN 'SU-0410-05' END");
  if (!demo) return;
  // disbursement centres where paymasters pay in cash, each under a treasury office (governorates added later)
  for (const d of [
    ["DC-DAM-HLT", "Damascus Health Directorate – pay office", "مديرية صحة دمشق – مكتب الصرف", "Direction de la santé de Damas – bureau de paie", "Damascus, Al-Mujtahid Street (sample address)", "RTO-DAM", "Paymaster: Samir Haddad (sample)"],
    ["DC-ALE-EDU", "Aleppo Education Directorate – pay office", "مديرية تربية حلب – مكتب الصرف", "Direction de l’éducation d’Alep – bureau de paie", "Aleppo, Al-Aziziyeh (sample address)", "RTO-ALE", "Paymaster: Rana Kayali (sample)"],
  ]) await c.query("INSERT INTO payroll_disbursement_centres (code, name_en, name_ar, name_fr, address, treasury_office, paymaster, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'seed')", d);
  const emps = (await c.query("SELECT employee_no FROM payroll_employees ORDER BY employee_no")).rows;
  for (const [k, e] of emps.entries()) {
    const i = k + 1;
    if (i % 7 === 0) await c.query("UPDATE payroll_employees SET pay_method = 'CASH', disbursement_centre = $2 WHERE employee_no = $1",
      [e.employee_no, i % 2 ? "DC-DAM-HLT" : "DC-ALE-EDU"]);
    else if (i % 5 === 0) await c.query("UPDATE payroll_employees SET pay_method = 'WALLET', pay_channel = 'SHAMCASH', account_no = $2 WHERE employee_no = $1", [e.employee_no, `0944${String(100000 + i * 37).slice(-6)}`]);
    else await c.query("UPDATE payroll_employees SET pay_method = 'BANK', pay_channel = $2, account_no = $3 WHERE employee_no = $1",
      [e.employee_no, i % 2 ? "CBOS" : "REB", makeIban("SY", `${i % 2 ? "001" : "002"}0000000${String(700000000000 + i).slice(-12)}`)]);
    // samples: family allowance for every third employee, remote-area allowance in Aleppo, union dues for some
    if (i % 3 === 0) await c.query("INSERT INTO employee_pay_elements (employee_no, element, amount, from_period, reference, created_by) VALUES ($1,'FAMILY',$2,$3,'Sample – 2 children','seed')", [e.employee_no, 20_000, `${year - 1}-01`]);
    if (i % 2 === 0 && i % 4 === 0) await c.query("INSERT INTO employee_pay_elements (employee_no, element, from_period, reference, created_by) VALUES ($1,'REMOTE',$2,'Sample – remote school','seed')", [e.employee_no, `${year - 1}-01`]);
    if (i % 4 === 1) await c.query("INSERT INTO employee_pay_elements (employee_no, element, from_period, created_by) VALUES ($1,'UNION',$2,'seed')", [e.employee_no, `${year - 1}-01`]);
  }
  await c.query("INSERT INTO employee_pay_elements (employee_no, element, amount, total_limit, from_period, reference, created_by) VALUES ('EMP-00001','ADVANCE',50000,150000,$1,'Sample – salary advance of 150,000 in three months','seed')", [`${year}-01`]);
}

/**
 * Biometrics: the BIOMETRIC rule (enrolment not yet required this year; required for pay from
 * next year with a proof of life every 12 months – a SAMPLE policy), the identification system
 * as a partner client, and two enrolment stations. Demo: the staff marked enrolled get their
 * enrolment record, some a recent proof of life, and one enrolment matched another employee
 * (an open duplicate case to investigate).
 */
async function seedBiometrics(c: any, year: number, demo: boolean) {
  const base = { proofOfLifeMonths: 12, minQuality: 40, allowManual: false };
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('BIOMETRIC', $1, $2, 'Enrolment campaign under way: not yet a condition of pay', 'seed')",
    [{ ...base, requiredForPay: false }, `${year - 1}-01-01`]);
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('BIOMETRIC', $1, $2, 'SAMPLE policy: enrolment and a yearly proof of life required to be paid', 'seed')",
    [{ ...base, requiredForPay: true }, `${year + 1}-01-01`]);
  if (demo || process.env.BIOMETRIC_API_KEY) await c.query("INSERT INTO api_clients (id, name, key_hash, scopes, rate_per_minute) VALUES ('ABIS', 'Biometric identification system (ABIS)', $1, $2, 600)",
    [sha256(DEMO_ABIS_KEY), ["biometric.write"]]);
  if (!demo) return;
  await c.query(`INSERT INTO biometric_stations (id, name, org_id, location, created_by) VALUES
    ('ST-DAM-HLT-01', 'Enrolment station 1 – Health Directorate', 'MIN-0203', 'Damascus, Health Directorate HR office', 'seed'),
    ('ST-ALP-EDU-01', 'Enrolment station 1 – Education Directorate', 'MIN-0410', 'Aleppo, Education Directorate HR office', 'seed')`);
  const enrolled = (await c.query("SELECT employee_no, ministry_id FROM payroll_employees WHERE biometric_enrolled ORDER BY employee_no")).rows;
  for (const [k, e] of enrolled.entries()) {
    const st = e.ministry_id === "MIN-0203" ? "ST-DAM-HLT-01" : "ST-ALP-EDU-01";
    const ref = `ABIS-${year - 1}-${String(1000 + k)}`;
    await c.query(`INSERT INTO biometric_enrolments (enrolment_ref, employee_no, station_id, source, modalities, quality, captured_at, status, recorded_by, correlation_id)
                   VALUES ($1,$2,$3,'ABIS',$4,$5,now() - make_interval(days => $6),'ENROLLED','ABIS','seed')`, [ref, e.employee_no, st, ["FINGER", "FACE"], 62 + (k * 7) % 35, 200 + k * 9]);
    await c.query("UPDATE payroll_employees SET biometric_ref = $2, biometric_at = now() - make_interval(days => $3) WHERE employee_no = $1", [e.employee_no, ref, 200 + k * 9]);
    if (k % 3 === 0) await c.query(`INSERT INTO biometric_verifications (verification_ref, employee_no, station_id, purpose, result, score, verified_at, recorded_by, correlation_id)
                   VALUES ($1,$2,$3,'PROOF_OF_LIFE','MATCH',0.97,now() - make_interval(days => $4),'ABIS','seed')`, [`VER-${year}-${String(100 + k)}`, e.employee_no, st, 20 + k]);
  }
  // sample: EMP-00012 enrolled and matched EMP-00004's fingerprints – one of the two records may be a ghost
  const en = (await c.query(`INSERT INTO biometric_enrolments (enrolment_ref, employee_no, station_id, source, modalities, quality, captured_at, status, recorded_by, correlation_id)
                VALUES ($1,'EMP-00012','ST-ALP-EDU-01','ABIS',$2,81,now() - interval '3 days','DUPLICATE_SUSPECTED','ABIS','seed') RETURNING id`, [`ABIS-${year}-2001`, ["FINGER", "FACE"]])).rows[0];
  await c.query("INSERT INTO biometric_cases (ref, enrolment_id, employee_no, matched_employee_no, score) VALUES ('BC-' || lpad(nextval('biometric_case_seq')::text, 6, '0'), $1, 'EMP-00012', 'EMP-00004', 0.982)", [en.id]);
}

/**
 * Pensions: the PENSION rule (SAMPLE rates, to confirm with the pension law), the pensions
 * budget line, and in the demo six retired civil servants already on pension (bank, wallet,
 * cash; one disability; one provisional), their biometric records (one with an overdue proof
 * of life), an overpayment being recovered, and a retirement case prepared for EMP-00037 –
 * whom the MoAD registry already shows as retired – waiting for verification.
 */
async function seedPensions(c: any, year: number, demo: boolean) {
  const rule = { accrualRate: 0.025, maxReplacement: 0.75, minServiceYears: 15, referenceMonths: 12, gratuityMonthsPerYear: 0.5, gratuityMaxMonths: 15,
    disabilityMinRate: 0.4, survivorShare: 0.5, provisionalShare: 0.8, proofOfLifeMonths: 12, economic: "2731", minPension: 300_000 };
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('PENSION', $1, $2, 'SAMPLE rates – to replace with the pension law in force', 'seed')", [rule, `${year - 1}-01-01`]);
  await c.query(`INSERT INTO budget_lines (id, ministry_id, spending_unit_id, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, year, fund, currency)
                 VALUES ('0001-01-2731','MOF','TRE-HQ','2731','1020','P20','Civil service pensions','معاشات التقاعد المدنية','Pensions de la fonction publique',120000000,120000000,$1,'01','SYP')`, [year]);
  if (!demo) return;
  // birth dates for the active staff (forecast); EMP-00037 is 60 and has served since 1989
  await c.query(`UPDATE payroll_employees SET birth_date = make_date(1968 + (substring(employee_no, 5)::int * 7) % 27, 1 + substring(employee_no, 5)::int % 12, 10)`);
  await c.query("UPDATE payroll_employees SET birth_date = $1, hire_date = '1989-09-01' WHERE employee_no = 'EMP-00037'", [`${year - 60}-05-10`]);
  const retirees: [number, string, string, string, number, string, string | null, string | null, boolean][] = [
    // n, name, ministry, kind, basic, method, channel, centre, provisional
    [1, "محمود السباعي", "MIN-0203", "RETIREMENT", 1_350_000, "BANK", "CBOS", null, false],
    [2, "سعاد الأيوبي", "MIN-0410", "RETIREMENT", 1_180_000, "BANK", "REB", null, false],
    [3, "عادل كيالي", "MIN-0410", "RETIREMENT", 990_000, "WALLET", "SHAMCASH", null, false],
    [4, "منى الخطيب", "MIN-0203", "RETIREMENT", 1_050_000, "CASH", null, "Damascus Health Directorate – pay office", false],
    [5, "يوسف عرنوس", "MIN-0203", "DISABILITY", 920_000, "BANK", "CBOS", null, false],
    [6, "رياض المصري", "MIN-0410", "RETIREMENT", 1_420_000, "BANK", "REB", null, true],
  ];
  for (const [n, name, ministry, kind, basic, method, channel, centre, provisional] of retirees) {
    const no = `EMP-9000${n}`, nid = sampleNid(900 + n), service = kind === "DISABILITY" ? 12 : 30 + n;
    const exit = `${year - 1}-${String(n + 3).padStart(2, "0")}-01`;
    const start = `${exit.slice(0, 4)}-${String(n + 4).padStart(2, "0")}`;
    await c.query(`INSERT INTO payroll_employees (employee_no, national_id, full_name_ar, ministry_id, monthly_net, monthly_gross, active, exit_date, exit_reason, exit_kind, hire_date, birth_date, biometric_enrolled)
                   VALUES ($1,$2,$3,$4,$5,$5,FALSE,$6,'Retirement at the statutory age (sample)',$7,$8,$9,TRUE)`,
      [no, nid, name, ministry, basic, exit, kind === "DISABILITY" ? "DISABILITY" : "RETIREMENT", `${Number(exit.slice(0, 4)) - service}-${exit.slice(5)}`, `${Number(exit.slice(0, 4)) - (kind === "DISABILITY" ? 48 : 60)}-03-15`]);
    await c.query("INSERT INTO moad_registry (national_id, full_name_ar, position_id, ministry_id, grade, status, correlation_id) VALUES ($1,$2,$3,$4,'1A','RETIRED','seed')", [nid, name, `POS-${ministry.slice(4)}-R0${n}`, ministry]);
    const calc = computePension(kind, service, basic, rule);
    const account = method === "BANK" ? makeIban("SY", `${channel === "CBOS" ? "001" : "002"}0000000${String(790000000000 + n).slice(-12)}`) : method === "WALLET" ? `09445500${n}0` : null;
    const k = (await c.query(
      `INSERT INTO pension_cases (ref, kind, employee_no, beneficiary_name, beneficiary_national_id, effective_date, provisional, service_years, reference_salary, monthly_amount, lump_sum, calculation,
                                  pay_method, pay_channel, account_no, disbursement_centre, status, prepared_by, verified_by, approved_by, prepared_at, verified_at, approved_at)
       VALUES ('PC-' || lpad(nextval('pension_case_seq')::text, 6, '0'),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'APPROVED','hr.mof','pension.mof','treasury.hq',$16,$16,$16) RETURNING id`,
      [kind, no, name, nid, `${start}-01`, provisional, service, basic, calc.monthly, calc.lumpSum, JSON.stringify({ rule, serviceYears: service, reference: { amount: basic, basis: "sample" }, ...calc }),
       method, channel, account, centre, `${exit}T09:00:00Z`])).rows[0];
    const p = (await c.query(
      `INSERT INTO pensioners (pension_no, case_id, kind, employee_no, name, national_id, start_period, provisional, pay_method, pay_channel, account_no, disbursement_centre)
       VALUES ('PEN-' || lpad(nextval('pensioner_seq')::text, 6, '0'),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [k.id, kind, no, name, nid, start, provisional, method, channel, account, centre])).rows[0];
    await c.query("INSERT INTO pension_amounts (pensioner_id, from_period, amount, reason, created_by) VALUES ($1,$2,$3,$4,'treasury.hq')",
      [p.id, start, provisional ? Math.round(calc.monthly * rule.provisionalShare * 100) / 100 : calc.monthly, provisional ? "Provisional pension (80% of the calculated amount)" : "Pension awarded"]);
    // biometric record kept from service; EMP-90004 has not shown proof of life for over a year
    const st = ministry === "MIN-0203" ? "ST-DAM-HLT-01" : "ST-ALP-EDU-01";
    await c.query(`INSERT INTO biometric_enrolments (enrolment_ref, employee_no, station_id, source, modalities, quality, captured_at, status, recorded_by, correlation_id)
                   VALUES ($1,$2,$3,'ABIS',$4,74,$5,'ENROLLED','ABIS','seed')`, [`ABIS-${year - 2}-90${n}`, no, st, ["FINGER", "FACE"], `${year - 2}-06-01T10:00:00Z`]);
    if (n !== 4) await c.query(`INSERT INTO biometric_verifications (verification_ref, employee_no, station_id, purpose, result, score, verified_at, recorded_by, correlation_id)
                   VALUES ($1,$2,$3,'PROOF_OF_LIFE','MATCH',0.95,now() - make_interval(days => $4),'ABIS','seed')`, [`VER-PEN-${year}-${n}`, no, st, 30 + n * 11]);
    if (n === 2) await c.query(`INSERT INTO pension_overpayments (ref, pensioner_id, reason, amount, monthly_recovery, note, created_by)
                   VALUES ('PO-' || lpad(nextval('pension_overpayment_seq')::text, 6, '0'), $1, 'CALCULATION_ERROR', 120000, 40000, 'Sample: service counted twice for one year; recovered at 40,000 a month', 'pension.mof')`, [p.id]);
  }
  // a retirement case waiting for verification: EMP-00037, still on the payroll, already retired in the MoAD registry
  const e = (await c.query("SELECT * FROM payroll_employees WHERE employee_no = 'EMP-00037'")).rows[0];
  const service = Math.round((year - 1989 - 0.67) * 100) / 100;
  const calc = computePension("RETIREMENT", service, Number(e.monthly_gross), rule);
  await c.query(
    `INSERT INTO pension_cases (ref, kind, employee_no, beneficiary_name, beneficiary_national_id, effective_date, service_years, reference_salary, monthly_amount, lump_sum, calculation,
                                pay_method, pay_channel, account_no, prepared_by)
     VALUES ('PC-' || lpad(nextval('pension_case_seq')::text, 6, '0'),'RETIREMENT','EMP-00037',$1,$2,$3,$4,$5,$6,$7,$8,'BANK','CBOS',$9,'hr.mof')`,
    [e.full_name_ar, e.national_id, `${year + 1}-01-01`, service, Number(e.monthly_gross), calc.monthly, calc.lumpSum,
     JSON.stringify({ rule, serviceYears: service, priorServiceYears: 0, reference: { amount: Number(e.monthly_gross), basis: "current basic salary (sample)" }, ...calc }),
     makeIban("SY", "0010000000790000000037")]);
}

/**
 * Revenue management: governorates and tax offices, the revenue control accounts, the
 * "unclassified receipts" code, code attributes (customs central, income tax and fees shared,
 * municipal fees local and shared by hand), revenue-collecting banks and the payment system as
 * a partner client. Demo: collectors, annual plans spread over the months, taxpayers with
 * assessments (one in arrears), and today's payment-order file from the Commercial Bank of
 * Syria imported but not yet posted – one line with an unknown code, one to a wrong account.
 */
async function seedRevenueManagement(c: any, year: number, demo: boolean) {
  const govs: [string, string, string, string][] = [
    ["DAM", "Damascus", "دمشق", "Damas"], ["RDM", "Rural Damascus", "ريف دمشق", "Rif Dimachq"], ["ALE", "Aleppo", "حلب", "Alep"], ["HMS", "Homs", "حمص", "Homs"],
    ["HAM", "Hama", "حماة", "Hama"], ["LAT", "Lattakia", "اللاذقية", "Lattaquié"], ["TAR", "Tartous", "طرطوس", "Tartous"], ["IDL", "Idlib", "إدلب", "Idleb"],
    ["DEZ", "Deir ez-Zor", "دير الزور", "Deir ez-Zor"], ["RAQ", "Raqqa", "الرقة", "Raqqa"], ["HAS", "Al-Hasakah", "الحسكة", "Hassaké"], ["DAR", "Daraa", "درعا", "Deraa"],
    ["SWE", "As-Suwayda", "السويداء", "Soueïda"], ["QUN", "Quneitra", "القنيطرة", "Kuneitra"],
  ];
  for (const g of govs) await c.query("INSERT INTO governorates (code, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", g);
  await c.query(`INSERT INTO tax_offices (code, name_en, name_ar, name_fr, governorate) VALUES
    ('TX-DAM-01','Damascus Finance Directorate – income tax','مديرية مالية دمشق – ضريبة الدخل','Direction des finances de Damas – impôt sur le revenu','DAM'),
    ('TX-ALE-01','Aleppo Finance Directorate','مديرية مالية حلب','Direction des finances d’Alep','ALE'),
    ('TX-HMS-01','Homs Finance Directorate','مديرية مالية حمص','Direction des finances de Homs','HMS')`);
  const ctl: [string, string, string, string, string][] = [
    ["CASH_CONTROL", "BANK:SY-CBS-COL-0001", "Cash control account (revenue collection account)", "حساب مراقبة النقد (حساب تحصيل الإيرادات)", "Compte de contrôle de caisse (compte de recettes)"],
    ["SHARED_RECEIPTS", "DEP:SHARED_RECEIPTS", "Shared revenue – receipts awaiting sharing", "الإيرادات المشتركة – مقبوضات بانتظار التوزيع", "Recettes partagées – encaissements à répartir"],
    ["SHARED_REFUNDS", "DEP:SHARED_REFUNDS", "Shared revenue – refunds awaiting sharing", "الإيرادات المشتركة – مبالغ مردودة بانتظار التوزيع", "Recettes partagées – remboursements à répartir"],
    ["INTER_SETTLEMENT", "GOV:", "Revenue inter-settlement with local budgets", "حساب التسوية مع الموازنات المحلية", "Compte de règlement avec les budgets locaux"],
    ["TSA_REGIONAL", "BANK:SY-CBS-TSA-0001", "Regional revenues deposited in the TSA", "إيرادات المحافظات المودعة في حساب الخزينة الموحد", "Recettes régionales déposées au CUT"],
    ["INCORRECT", "DEP:INCORRECT_RECEIPTS", "Incorrect receipts", "مقبوضات خاطئة", "Encaissements erronés"],
    ["TSA_CONTROL", "BANK:SY-CBS-TSA-0001", "TSA control account", "حساب مراقبة حساب الخزينة الموحد", "Compte de contrôle du CUT"],
  ];
  for (const [code, account, en, ar, fr] of ctl) await c.query("INSERT INTO revenue_control_accounts (code, account, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5)", [code, account, en, ar, fr]);
  await c.query("UPDATE revenue_codes SET kind = 'TAX', budget = 'CENTRAL' WHERE code = '1101'");
  await c.query("UPDATE revenue_codes SET kind = 'TAX', budget = 'SHARED' WHERE code = '1201'");
  await c.query("UPDATE revenue_codes SET kind = 'NON_TAX', budget = 'SHARED' WHERE code = '1401'");
  await c.query(`INSERT INTO revenue_codes (code, name_en, name_ar, name_fr, account_id, kind, budget, sharing) VALUES
    ('1501','Municipal fees and charges','الرسوم والبدلات البلدية','Taxes et redevances municipales','SY-CBS-COL-0001','NON_TAX','SHARED','MANUAL')`);
  await c.query(`INSERT INTO revenue_codes (code, name_en, name_ar, name_fr, account_id, kind, budget, sharing, unclassified) VALUES
    ('9999','Unclassified receipts','مقبوضات غير مصنفة','Encaissements non classés','SY-CBS-COL-0001','NON_TAX','CENTRAL','AUTO',TRUE)`);
  await c.query(`INSERT INTO revenue_banks (code, name_en, name_ar, name_fr, address, created_by) VALUES
    ('CBOS','Commercial Bank of Syria','المصرف التجاري السوري','Banque commerciale de Syrie','Yousef Al-Azmeh Square, Damascus','seed'),
    ('REB','Real Estate Bank','المصرف العقاري','Banque immobilière','Al-Tajhiz Street, Damascus','seed'),
    ('INDB','Industrial Bank','المصرف الصناعي','Banque industrielle','Al-Mutanabbi Street, Damascus','seed'),
    ('PCB','Popular Credit Bank','مصرف التسليف الشعبي','Banque de crédit populaire','Al-Thawra Street, Damascus','seed')`);
  if (demo || process.env.PAYMENT_SYSTEM_API_KEY) await c.query("INSERT INTO api_clients (id, name, key_hash, scopes, rate_per_minute) VALUES ('PAYSYS', 'Central Bank payment system', $1, $2, 120)",
    [sha256(DEMO_PAYSYS_KEY), ["revenue.write"]]);
  if (!demo) return;
  await c.query(`INSERT INTO revenue_collectors (collector_no, name, national_id, office_id, governorate, appointed_on, created_by) VALUES
    ('COL-DAM-001','خالد الدروبي',$1,'RTO-DAM','DAM',$4,'seed'), ('COL-DAM-002','ريم الحكيم',$2,'RTO-DAM','DAM',$4,'seed'), ('COL-ALE-001','أنس شهابي',$3,'RTO-ALE','ALE',$4,'seed')`,
    [sampleNid(701), sampleNid(702), sampleNid(703), `${year - 1}-03-01`]);
  // plans: central, Damascus and Aleppo, spread evenly
  const plans: [string, string | null, number][] = [["1101", null, 2_400_000_000], ["1201", null, 1_800_000_000], ["1201", "DAM", 300_000_000], ["1201", "ALE", 180_000_000],
    ["1401", null, 360_000_000], ["1401", "DAM", 120_000_000], ["1401", "ALE", 96_000_000], ["1501", "DAM", 60_000_000]];
  for (const [code, gov, annual] of plans) {
    const m = Math.floor(annual / 12 * 100) / 100, months = Array(12).fill(m); months[11] = Math.round((annual - m * 11) * 100) / 100;
    await c.query("INSERT INTO revenue_plans (year, revenue_code, governorate, version, annual, months, reason, created_by) VALUES ($1,$2,$3,1,$4,$5,'Budget law (sample figures)','seed')", [year, code, gov, annual, months]);
  }
  // taxpayers (TIN with check digit) and assessments
  const check = (nine: string) => String((11 - (nine.split("").reduce((a, d, k) => a + Number(d) * (10 - k), 0) % 11)) % 11 % 10);
  const tps: [string, string, string, string, string][] = [["COMPANY", "شركة الشام للأدوية المساهمة", "CR-DAM-55102", "DAM", "TX-DAM-01"], ["COMPANY", "مؤسسة حلب للنسيج", "CR-ALE-22871", "ALE", "TX-ALE-01"],
    ["INDIVIDUAL", "سامر العلي", sampleNid(711), "DAM", "TX-DAM-01"], ["SOLE_TRADER", "مكتبة النور", "CR-HMS-90314", "HMS", "TX-HMS-01"]];
  const tins: string[] = [];
  for (const [cls, name, id, gov, office] of tps) {
    const n = String((await c.query("SELECT nextval('tin_seq') AS n")).rows[0].n).padStart(9, "0"), tin = n + check(n);
    tins.push(tin);
    await c.query("INSERT INTO taxpayers (tin, class, name, identity_no, governorate, tax_office, registered_by) VALUES ($1,$2,$3,$4,$5,$6,'seed')", [tin, cls, name, id, gov, office]);
  }
  await c.query("INSERT INTO tax_assessments (tin, revenue_code, period, amount, due_date, reference, created_by) VALUES ($1,'1201',$2,45000000,$3,'Assessment 2219 (sample)','seed'), ($4,'1201',$2,12000000,$5,'Assessment 2240 (sample)','seed')",
    [tins[0], String(year - 1), `${year}-04-30`, tins[1], `${year + 1}-04-30`]);
  // today's file from the Commercial Bank of Syria, imported, not yet posted
  const d = new Date().toISOString().slice(0, 10);
  const rows = [
    ["CB-PO-24001", "FT24001", d, "شركة الشام للأدوية المساهمة", tins[0], "CBOS", "SY-CBOS-1100245", "CBS", "SY-CBS-COL-0001", "1201", "DAM", "TX-DAM-01", "15000000"],
    ["CB-PO-24002", "FT24002", d, "سامر العلي", tins[2], "CBOS", "SY-CBOS-1100877", "CBS", "SY-CBS-COL-0001", "1201", "DAM", "TX-DAM-01", "1250000"],
    ["CB-PO-24003", "FT24003", d, "مؤسسة حلب للنسيج", tins[1], "CBOS", "SY-CBOS-2200511", "CBS", "SY-CBS-COL-0001", "1401", "ALE", "TX-ALE-01", "820000"],
    ["CB-PO-24004", "FT24004", d, "مطعم الياسمين", "", "CBOS", "SY-CBOS-1100903", "CBS", "SY-CBS-COL-0001", "1199", "DAM", "TX-DAM-01", "430000"],
    ["CB-PO-24005", "FT24005", d, "مكتبة النور", tins[3], "CBOS", "SY-CBOS-3300120", "CBS", "SY-CBS-TSA-0099", "1401", "HMS", "TX-HMS-01", "260000"],
    ["CB-PO-24006", "FT24006", d, "بلدية المزة", "", "CBOS", "SY-CBOS-1100114", "CBS", "SY-CBS-COL-0001", "1501", "DAM", "", "2400000"],
  ];
  const total = rows.reduce((s, r) => s + Number(r[12]), 0);
  const text = [`#BANK,CBOS,${d},${rows.length},${total}`, "po_number,bank_ref,value_date,payer_name,payer_tin,payer_bank,payer_account,recipient_bank,recipient_account,revenue_code,governorate,tax_office,amount", ...rows.map(r => r.join(","))].join("\n");
  const f = (await c.query(`INSERT INTO revenue_po_files (ref, bank_code, source, file_date, file_name, sha256, records, total, imported_by) VALUES ($1,'CBOS','DIRECT',$2,$3,$4,$5,$6,'cashier.damascus') RETURNING id`,
    [`RPF-${d.replace(/-/g, "")}-CBOS-0000`, d, `CBOS-${d}.csv`, crypto.createHash("sha256").update(text).digest("hex"), rows.length, total])).rows[0];
  for (const r of rows) {
    const known = ["1201", "1401", "1501"].includes(r[9]), wrong = r[8] !== "SY-CBS-COL-0001";
    await c.query(`INSERT INTO revenue_payment_orders (file_id, po_number, bank_ref, value_date, payer_name, payer_tin, payer_bank, payer_account, recipient_bank, recipient_account, revenue_code, given_code, governorate, tax_office, amount, bank_code, status)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'CBOS',$16)`,
      [f.id, r[0], r[1], r[2], r[3], r[4] || null, r[5], r[6], r[7], r[8], known ? r[9] : "9999", r[9], r[10], r[11] || null, Number(r[12]), wrong ? "INCORRECT_RECIPIENT" : known ? "VALID" : "UNCLASSIFIED"]);
  }
}

/**
 * Debt and aid management: the DEBT rule (sample thresholds and strategy targets), rates of the
 * currencies the debt is in, the Treasury's foreign-currency account, the Ministry of Finance
 * debt budget lines (interest, fees, principal, loans to enterprises, calls on guarantees), the
 * grants and interest-received revenue codes, and the external debt management system as an
 * interface client. Demo: SAMPLE lenders (not real institutions) and agreements of every kind –
 * a loan with a fixed and a variable tranche being disbursed, a fully disbursed euro loan with an
 * instalment billed and due in three weeks, domestic treasury bonds, a health grant with aid in
 * kind, a guarantee, a loan to a public company with an instalment in arrears, and a loan
 * recorded but not yet validated. Ceilings and macro figures are samples. The history before
 * today (disbursements, payments) is taken on in the register as from the legacy debt records,
 * without ledger postings: the ledger starts from its opening balances.
 */
async function seedDebt(c: any, year: number, demo: boolean) {
  const from = `${year - 1}-01-01`;
  const rule = async (key: string, scope: string | null, value: any, note: string) =>
    c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ($1,$2,$3,$4,$5,'seed')", [key, scope, value, from, note]);
  await rule("DEBT", null, { tsaAccount: "SY-CBS-TSA-0001", fxAccount: "SY-CBS-FX-0001", interestRevenueCode: "1411", discountRate: 5, termYears: { short: 1, medium: 5 },
    thresholds: { debtToGdp: 55, pvDebtToGdp: 40, debtServiceToRevenue: 18, externalDebtToExports: 150, interestToRevenue: 10 },
    strategy: { maxFxShare: 0.6, maxVariableShare: 0.3, maxShortTermShare: 0.15, minAtmYears: 6, maxMaturingIn1Year: 0.15 } },
    "SAMPLE thresholds and strategy targets – to be set by the Ministry of Finance (medium-term debt strategy)");
  for (const [cur, v] of [["EUR", 120], ["SAR", 29.3], ["KWD", 358], ["AED", 30], ["CNY", 15.2], ["XDR", 146]] as [string, number][])
    await rule("FX_RATE", cur, { sypPerUnit: v }, "SAMPLE rate in new pounds – use the Central Bank of Syria rate");
  await rule("DEBT_BASE_RATE", "SOFR_6M", { rate: 4.2 }, "SAMPLE reference rate – use the published rate");
  await c.query("UPDATE bank_accounts SET currency = 'USD' WHERE id = 'SY-CBS-FX-0001'");
  const lines: [string, string, string, string, string, number][] = [
    ["2411", "Interest on external debt", "فوائد الدين الخارجي", "Intérêts de la dette extérieure", "0170", 400_000_000],
    ["2412", "Interest on domestic debt", "فوائد الدين الداخلي", "Intérêts de la dette intérieure", "0170", 250_000_000],
    ["2821", "Commitment and other debt fees", "عمولات الالتزام والرسوم الأخرى على الدين", "Commissions d’engagement et autres frais de la dette", "0170", 40_000_000],
    ["2822", "Calls on government guarantees", "طلبات تنفيذ الكفالات الحكومية", "Appels de garanties de l’État", "0170", 150_000_000],
    ["3324", "Repayment of external loans (principal)", "سداد أصل القروض الخارجية", "Remboursement du principal des emprunts extérieurs", "0170", 900_000_000],
    ["3314", "Repayment of domestic debt (principal)", "سداد أصل الدين الداخلي", "Remboursement du principal de la dette intérieure", "0170", 600_000_000],
    ["3214", "Loans to public enterprises", "قروض للمؤسسات العامة", "Prêts aux entreprises publiques", "0411", 300_000_000],
  ];
  for (const [eco, en, ar, fr, fn, amt] of lines) await c.query(
    `INSERT INTO budget_lines (id, ministry_id, spending_unit_id, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, year, fund, currency)
     VALUES ($1,'MOF','TRE-HQ',$2,$3,'P20',$4,$5,$6,$7,$7,$8,'01','SYP')`, [`0001-01-${eco}`, eco, fn, en, ar, fr, amt, year]);
  for (const [scheme, nat, code, note] of [["EXPENSE", "2411", "241", "Interest to nonresidents"], ["EXPENSE", "2412", "242", "Interest to residents"], ["EXPENSE", "2821", "282", "Debt fees"],
    ["EXPENSE", "2822", "282", "Calls on guarantees"], ["REVENUE", "1321", "132", "Grants from international organisations"], ["REVENUE", "1411", "1411", "Interest received"]])
    await c.query("INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ($1,$2,$3,$4,$5,'seed')", [scheme, nat, code, `${year - 1}-01-01`, `Sample: ${note}`]);
  await c.query(`INSERT INTO revenue_codes (code, name_en, name_ar, name_fr, account_id, kind, budget, sharing) VALUES
    ('1321','Grants from international organisations','منح من المنظمات الدولية','Dons d’organisations internationales','SY-CBS-TSA-0001','GRANT','CENTRAL','AUTO'),
    ('1411','Interest on loans given by the government','فوائد القروض الممنوحة من الحكومة','Intérêts des prêts accordés par l’État','SY-CBS-TSA-0001','NON_TAX','CENTRAL','AUTO')`);
  if (demo || process.env.DEBT_SYSTEM_API_KEY) await c.query("INSERT INTO api_clients (id, name, key_hash, scopes, rate_per_minute) VALUES ('DMFAS', 'External debt management system (DMFAS)', $1, $2, 60)",
    [sha256(DEMO_DMS_KEY), ["debt.write", "debt.read"]]);
  if (!demo) return;

  const today = new Date().toISOString().slice(0, 10);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const rate: Record<string, number> = { SYP: 1, USD: 110, EUR: 120 };
  // a project's designated account, like the donor account: outside the central-government accounts of indicator 3
  await c.query("INSERT INTO bank_accounts (id, kind, name_en, name_ar, name_fr, currency, central_government) VALUES ('SY-CBS-SA-0001','TSA_SUB',$1,$2,$3,'USD',FALSE)",
    ["Special account – water network loan (sample)", "الحساب الخاص – قرض شبكة المياه (مثال)", "Compte spécial – prêt réseau d’eau (exemple)"]);
  const lenders: [string, string, string, string, string, string | null][] = [
    ["RDF", "SAMPLE – Regional Development Fund", "MULTILATERAL", "EXTERNAL", "KW", makeIban("KW", "RDFK0000000000001234567890")],
    ["ECA", "SAMPLE – Bilateral Export Credit Agency", "BILATERAL", "EXTERNAL", "DE", makeIban("DE", "500105175407324931")],
    ["DBC", "SAMPLE – Domestic Bank Consortium", "DOMESTIC_BANK", "DOMESTIC", "SY", makeIban("SY", "0010000000770000000001")],
    ["HGD", "SAMPLE – Health Grant Donor", "MULTILATERAL", "EXTERNAL", "CH", makeIban("CH", "0483500000000123456")],
  ];
  for (const [code, name, kind, res, country, iban] of lenders) await c.query(
    "INSERT INTO debt_lenders (code, name, kind, residency, country, particulars, pay_name, pay_iban, created_by) VALUES ($1,$2,$3,$4,$5,'Sample lender for demonstration – not a real institution',$2,$6,'seed')",
    [code, name, kind, res, country, iban]);
  const ins = async (x: any) => (await c.query(
    `INSERT INTO debt_instruments (borrower_no, lender_no, kind, lender_code, borrower_name, beneficiary, beneficiary_iban, signed_on, effective_on, currency, amount, syp_rate, amount_syp, purpose,
                                   economic_purpose, term, residency, receipt_class, principal_line, interest_line, fees_line, guaranteed_share, call_probability, status, recorded_by, validated_by, validated_at, description)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,'debt.mof',$25,$26,'SAMPLE agreement for demonstration') RETURNING id`,
    [x.no, x.lenderNo ?? null, x.kind, x.lender ?? null, x.borrower ?? "Ministry of Finance", x.beneficiary ?? null, x.beneficiaryIban ?? null, x.signed, x.effective ?? x.signed, x.cur, x.amount,
     rate[x.cur], r2(x.amount * rate[x.cur]), x.purpose, x.eco ?? null, x.term, x.res, x.receipt ?? null, x.pl ?? null, x.il ?? null, x.fl ?? null, x.share ?? null, x.prob ?? null,
     x.status ?? "VALIDATED", x.status === "DRAFT" ? null : "debt.head", x.status === "DRAFT" ? null : `${x.signed}T10:00:00Z`])).rows[0].id;
  const tr = async (iid: number, t: any) => (await c.query(
    `INSERT INTO debt_tranches (instrument_id, tranche_no, currency, disb_from, disb_to, commitment, purpose, amount_allocated, special_account, interest_model, interest_rate, base_rate, day_count,
                                repayment_method, first_repayment, instalments, frequency_months, payment_type, status_changed_on)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$8,$9,$10,$11,$12,$13,$14,$15,6,$16,$4) RETURNING id`,
    [iid, t.no, t.cur, t.from, t.to ?? null, t.amount, t.purpose ?? null, t.account ?? null, t.model ?? "FIXED", t.rate ?? 0, t.base ?? null, t.dc ?? "30_360", t.method ?? "EQUAL_PRINCIPAL",
     t.first ?? null, t.n ?? null, t.ptype ?? "PRINCIPAL_AND_INTEREST"])).rows[0].id;
  let dsb = 0;
  const disb = async (tid: number, no: string, date: string, cur: string, amount: number, o: { side?: string; account?: string | null; post?: [string, string] | null; line?: string | null } = {}) => {
    const ref = `DSB-${date.slice(0, 4)}-${String(++dsb).padStart(6, "0")}`, syp = r2(amount * rate[cur]);
    await c.query("SELECT setval('debt_disb_seq', $1)", [dsb]);
    await c.query(`INSERT INTO debt_disbursements (ref, tranche_id, side, value_date, currency, amount, amount_outstanding, amount_received, rate_domestic, amount_syp, special_account, journal, created_by, request_no)
                   VALUES ($1,$2,$3,$4,$5,$6,$6,$6,$7,$8,$9,$10,'debt.mof',$11)`, [ref, tid, o.side ?? "BORROWING", date, cur, amount, rate[cur], syp, o.account ?? null, null, `WA-${no}-${dsb}`]);
    return ref;
  };
  const drawdowns = async (iid: number, plan: [number, string, number][]) => {
    const rev = (await c.query("INSERT INTO debt_revisions (instrument_id, kind, rev_no, reason, source, created_by) VALUES ($1,'DRAWDOWN',1,'Drawdown plan from the agreement (sample)','MANUAL','debt.mof') RETURNING id", [iid])).rows[0].id;
    for (const [tid, d, a] of plan) await c.query("INSERT INTO debt_drawdowns (revision_id, tranche_id, due_date, amount) VALUES ($1,$2,$3,$4)", [rev, tid, d, a]);
  };
  let pay = 0;
  /** Past obligations of the government settled (sample history). */
  const settlePast = async (iid: number, no: string, account: string, upTo = today) => {
    const obs = (await c.query(
      `SELECT o.*, t.currency FROM debt_obligations o JOIN debt_tranches t ON t.id = o.tranche_id WHERE t.instrument_id = $1 AND o.side = 'BORROWING' AND o.current AND o.due_date < $2 ORDER BY o.due_date`, [iid, upTo])).rows;
    for (const o of obs) {
      const total = r2(Number(o.principal) + Number(o.interest) + Number(o.fees)), syp = r2(total * rate[o.currency]);
      const ref = `DPY-${String(o.due_date instanceof Date ? o.due_date.toISOString() : o.due_date).slice(0, 4)}-${String(++pay).padStart(6, "0")}`, vd = String(o.due_date instanceof Date ? o.due_date.toISOString() : o.due_date).slice(0, 10);
      await c.query("SELECT setval('debt_pay_seq', $1)", [pay]);
      await c.query(`INSERT INTO debt_payments (ref, obligation_id, value_date, type, principal, interest, fees, currency, amount, amount_syp, po_no, po_date, bank_account, created_by, note)
                     VALUES ($1,$2,$3,'PAID',$4,$5,$6,$7,$8,$9,$10,$3,$11,'seed','Settled before the system went live – taken on from the legacy debt records (sample)')`,
        [ref, o.id, vd, o.principal, o.interest, o.fees, o.currency, total, syp, `LEGACY-${pay}`, account]);
    }
  };
  const ad = (n: number) => addMonths(today, n);
  const day = (d: string, dd: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + dd); return x.toISOString().slice(0, 10); };

  // 1. a loan being disbursed: tranche A fixed, tranche B variable, special account; commitment and front-end fees
  const rdf = await ins({ no: "LN-RDF-0101", lenderNo: "RDF/SY/2024/07", kind: "BUDGET_LOAN", lender: "RDF", signed: ad(-26), effective: ad(-24), cur: "USD", amount: 50_000_000,
    purpose: "Water network rehabilitation (sample)", eco: "3112", term: "LONG", res: "EXTERNAL", pl: "0001-01-3324", il: "0001-01-2411", fl: "0001-01-2821" });
  const rdfA = await tr(rdf, { no: "A", cur: "USD", from: ad(-24), to: ad(24), amount: 40_000_000, purpose: "Works", account: "SY-CBS-SA-0001", rate: 1.5, first: ad(48), n: 30 });
  const rdfB = await tr(rdf, { no: "B", cur: "USD", from: ad(-24), to: ad(24), amount: 10_000_000, purpose: "Equipment", account: "SY-CBS-SA-0001", model: "VARIABLE", rate: 0.8, base: "SOFR_6M", dc: "ACT_360", first: ad(48), n: 24 });
  for (const t of [rdfA, rdfB]) {
    await c.query("INSERT INTO debt_fees (tranche_id, name, charge, calculation, rate) VALUES ($1,'Commitment fee','COMMITMENT','PCT_UNDISBURSED_PA',0.5),($1,'Front-end fee','FRONT_END','PCT_OF_COMMITMENT',0.25)", [t]);
  }
  await disb(rdfA, "LN-RDF-0101", ad(-21), "USD", 6_000_000, { account: "SY-CBS-SA-0001", post: ["BANK:SY-CBS-SA-0001", "DEBT:LN-RDF-0101"] });
  await disb(rdfA, "LN-RDF-0101", ad(-15), "USD", 8_000_000, { account: "SY-CBS-SA-0001", post: ["BANK:SY-CBS-SA-0001", "DEBT:LN-RDF-0101"] });
  await disb(rdfB, "LN-RDF-0101", ad(-9), "USD", 3_000_000, { account: "SY-CBS-SA-0001", post: ["BANK:SY-CBS-SA-0001", "DEBT:LN-RDF-0101"] });
  await drawdowns(rdf, [[rdfA, ad(2), 8_000_000], [rdfA, ad(8), 10_000_000], [rdfA, ad(14), 8_000_000], [rdfB, ad(4), 4_000_000], [rdfB, ad(10), 3_000_000]]);

  // 2. a fully disbursed euro loan: an annuity, the next instalment billed and due in three weeks
  const nextDue = day(today, 21);
  const eca = await ins({ no: "LN-ECA-0102", lenderNo: "ECA-2021-0447", kind: "BUDGET_LOAN", lender: "ECA", signed: addMonths(nextDue, -58), cur: "EUR", amount: 12_000_000,
    purpose: "Power station spare parts (sample)", eco: "3121", term: "LONG", res: "EXTERNAL", pl: "0001-01-3324", il: "0001-01-2411", fl: "0001-01-2821" });
  const ecaA = await tr(eca, { no: "1", cur: "EUR", from: addMonths(nextDue, -56), to: addMonths(nextDue, -50), amount: 12_000_000, rate: 3.2, dc: "ACT_360", method: "ANNUITY", first: addMonths(nextDue, -24), n: 16 });
  await disb(ecaA, "LN-ECA-0102", addMonths(nextDue, -54), "EUR", 12_000_000, { post: ["BANK:SY-CBS-FX-0001", "DEBT:LN-ECA-0102"] });
  await c.query("UPDATE debt_tranches SET status = 'FULLY_DISBURSED' WHERE id = $1", [ecaA]);

  // 3. domestic treasury bonds: three years, interest every six months, repaid at maturity
  const tb = await ins({ no: "TB-DOM-0103", lenderNo: "TB-36M-0003", kind: "SECURITY", lender: "DBC", signed: ad(-10), cur: "SYP", amount: 2_000_000_000,
    purpose: "Three-year treasury bonds, third issue (sample)", term: "MEDIUM", res: "DOMESTIC", pl: "0001-01-3314", il: "0001-01-2412" });
  const tbA = await tr(tb, { no: "S3", cur: "SYP", from: ad(-10), to: ad(-10), amount: 2_000_000_000, rate: 9, dc: "ACT_365", method: "BULLET", first: ad(-4), n: 6 });
  await disb(tbA, "TB-DOM-0103", ad(-10), "SYP", 2_000_000_000, { post: ["BANK:SY-CBS-TSA-0001", "DEBT:TB-DOM-0103"] });
  await c.query("UPDATE debt_tranches SET status = 'FULLY_DISBURSED' WHERE id = $1", [tbA]);

  // 4. a health grant: one tranche received in the donor account, two to come; equipment given in kind
  const gr = await ins({ no: "GR-HGD-0104", lenderNo: "HGD-G-118", kind: "GRANT", lender: "HGD", signed: ad(-14), cur: "USD", amount: 3_000_000, purpose: "Vaccination programme support (sample)",
    eco: "2224", term: "MEDIUM", res: "EXTERNAL", receipt: "1321" });
  const grA = await tr(gr, { no: "G1", cur: "USD", from: ad(-13), to: ad(18), amount: 3_000_000, model: "NONE", account: "SY-CBS-USD-0001" });
  const gref = await disb(grA, "GR-HGD-0104", ad(-6), "USD", 1_200_000, { account: "SY-CBS-USD-0001", post: ["BANK:SY-CBS-USD-0001", "REV:1321"] });
  await drawdowns(gr, [[grA, ad(3), 900_000], [grA, ad(9), 900_000]]);
  await c.query("INSERT INTO debt_instrument_lines (instrument_id, budget_line_id) VALUES ($1,'0203-01-2224')", [gr]);
  await c.query(`INSERT INTO debt_aid_memo (instrument_id, donor, kind, value_date, description, ministry_id, currency, amount, amount_syp, created_by)
                 VALUES ($1,'SAMPLE – Health Grant Donor','IN_KIND',$2,'Cold-chain refrigerators delivered to the Ministry of Health (sample)','MIN-0203','USD',250000,27500000,'debt.mof')`, [gr, ad(-5)]);

  // 5. a guarantee: the government guarantees a public establishment's loan; a guarantee fee is charged
  const gt = await ins({ no: "GT-PEE-0105", lenderNo: "RDF/PEE/2023/02", kind: "GUARANTEE", lender: "RDF", borrower: "SAMPLE – Public Electricity Establishment", beneficiary: "SAMPLE – Public Electricity Establishment",
    signed: ad(-30), cur: "USD", amount: 20_000_000, purpose: "Transmission line repair (sample)", term: "LONG", res: "EXTERNAL", pl: "0001-01-2822", share: 1, prob: 0.15 });
  const gtA = await tr(gt, { no: "1", cur: "USD", from: ad(-28), to: ad(6), amount: 20_000_000, rate: 2.5, first: ad(-6), n: 20 });
  await c.query("INSERT INTO debt_fees (tranche_id, name, charge, calculation, rate, side) VALUES ($1,'Guarantee fee','GUARANTEE','PCT_OUTSTANDING_PA',0.5,'LENDING')", [gtA]);
  await disb(gtA, "GT-PEE-0105", ad(-27), "USD", 12_000_000);

  // 6. a loan given to a public company: an instalment paid, one invoiced and in arrears
  const gl = await ins({ no: "GL-PCC-0106", kind: "GOVERNMENT_LOAN", borrower: "Ministry of Finance", beneficiary: "SAMPLE – Public Cement Company", beneficiaryIban: makeIban("SY", "0010000000880000000106"),
    signed: ad(-20), cur: "SYP", amount: 600_000_000, purpose: "Kiln modernisation (sample)", term: "MEDIUM", res: "DOMESTIC", pl: "0001-01-3214" });
  const glA = await tr(gl, { no: "1", cur: "SYP", from: ad(-20), to: ad(-18), amount: 600_000_000, rate: 5, dc: "ACT_365", first: ad(-8), n: 8 });
  await disb(glA, "GL-PCC-0106", ad(-19), "SYP", 600_000_000, { side: "LENDING", post: ["LOAN:GL-PCC-0106", "BANK:SY-CBS-TSA-0001"] });

  for (const id of [rdf, eca, tb, gt, gl]) await regenerateIn(c, "seed", id, "Schedule calculated from the agreement terms (sample)", "CALCULATED");
  await settlePast(eca, "LN-ECA-0102", "SY-CBS-FX-0001");
  await settlePast(rdf, "LN-RDF-0101", "SY-CBS-SA-0001");
  await settlePast(tb, "TB-DOM-0103", "SY-CBS-TSA-0001");
  // the beneficiary of the guarantee has paid its lender so far
  for (const o of (await c.query("SELECT o.* FROM debt_obligations o WHERE o.tranche_id = $1 AND o.side = 'BORROWING' AND o.current AND o.due_date < $2", [gtA, today])).rows)
    await c.query(`INSERT INTO debt_payments (ref, obligation_id, value_date, type, principal, interest, fees, currency, amount, created_by, note) VALUES ($1,$2,$3,'PAID',$4,$5,$6,'USD',$7,'seed','Paid by the beneficiary to its lender (sample)')`,
      [`DPY-G-${o.id}`, o.id, o.due_date, o.principal, o.interest, o.fees, r2(Number(o.principal) + Number(o.interest) + Number(o.fees))]);
  // the euro loan's next instalment: the lender's bill (a small difference on the interest)
  const nb = (await c.query("SELECT * FROM debt_obligations WHERE tranche_id = $1 AND side = 'BORROWING' AND current AND due_date = $2", [ecaA, nextDue])).rows[0];
  if (nb) await c.query("UPDATE debt_obligations SET invoice_no = 'ECA-INV-2027-0119', invoice_date = $2, billed_principal = principal, billed_interest = interest + 12.40, billed_fees = fees, billing_source = 'FILE' WHERE id = $1", [nb.id, day(today, -10)]);
  // the public company: first instalment invoiced and paid, the second invoiced and unpaid
  const lob = (await c.query("SELECT * FROM debt_obligations WHERE tranche_id = $1 AND side = 'LENDING' AND current AND due_date < $2 ORDER BY due_date", [glA, today])).rows;
  for (const [n, o] of lob.entries()) {
    await c.query("UPDATE debt_obligations SET invoice_no = $2, invoice_date = $3, billed_principal = principal, billed_interest = interest, billed_fees = fees, billing_source = 'ISSUED' WHERE id = $1",
      [o.id, `INV-${year}-${String(n + 1).padStart(6, "0")}`, day(String(o.due_date instanceof Date ? o.due_date.toISOString() : o.due_date).slice(0, 10), -30)]);
    await c.query("SELECT setval('debt_invoice_seq', $1)", [n + 1]);
    const total = r2(Number(o.principal) + Number(o.interest) + Number(o.fees));
    await c.query(`INSERT INTO debt_receivables (kind, instrument_id, obligation_id, due_date, currency, amount, received, status, transferred_by) VALUES ('LOAN_INSTALMENT',$1,$2,$3,'SYP',$4,$5,$6,'debt.mof')`,
      [gl, o.id, o.due_date, total, n === 0 ? total : 0, n === 0 ? "RECEIVED" : "OPEN"]);
    if (n === 0) {
      const vd = String(o.due_date instanceof Date ? o.due_date.toISOString() : o.due_date).slice(0, 10);
      await c.query(`INSERT INTO debt_payments (ref, obligation_id, value_date, type, principal, interest, fees, currency, amount, amount_syp, po_no, bank_account, created_by, note)
                     VALUES ($1,$2,$3,'PAID',$4,$5,0,'SYP',$6,$6,'ADV-0001','SY-CBS-TSA-0001','seed','Repayment received before the system went live – taken on from the legacy records (sample)')`, [`DPY-L-${o.id}`, o.id, vd, o.principal, o.interest, total]);
    }
  }
  // 7. a loan recorded by one officer, waiting for another to validate it
  const dr = await ins({ no: "LN-RDF-0107", lenderNo: "RDF/SY/2026/11", kind: "BUDGET_LOAN", lender: "RDF", signed: day(today, -12), cur: "USD", amount: 25_000_000, purpose: "School reconstruction (sample)",
    eco: "3112", term: "LONG", res: "EXTERNAL", pl: "0001-01-3324", il: "0001-01-2411", fl: "0001-01-2821", status: "DRAFT" });
  const drA = await tr(dr, { no: "A", cur: "USD", from: day(today, 30), to: ad(36), amount: 25_000_000, rate: 1.25, first: ad(60), n: 30 });
  await c.query("INSERT INTO debt_fees (tranche_id, name, charge, calculation, rate) VALUES ($1,'Commitment fee','COMMITMENT','PCT_UNDISBURSED_PA',0.5)", [drA]);
  await drawdowns(dr, [[drA, ad(2), 5_000_000], [drA, ad(8), 10_000_000], [drA, ad(14), 10_000_000]]);

  for (const [cat, amt] of [["EXTERNAL", 9_000_000_000], ["DOMESTIC", 5_000_000_000], ["GUARANTEES", 3_000_000_000]] as [string, number][])
    await c.query("INSERT INTO debt_ceilings (year, category, amount_syp, law_ref, set_by) VALUES ($1,$2,$3,'Budget law – article on borrowing (SAMPLE reference)','budget.mof')", [year, cat, amt]);
  for (let y = year - 1; y <= year + 10; y++) {
    const g = Math.pow(1.03, y - year);
    await c.query("INSERT INTO debt_macro (year, gdp, exports, revenue, reserves, source, set_by) VALUES ($1,$2,$3,$4,$5,$6,'debt.mof')",
      [y, r2(20_000_000_000 * g), r2(3_000_000_000 * g), r2(3_200_000_000 * g), r2(1_500_000_000 * g),
       y <= year ? "SAMPLE figures scaled to the demonstration portfolio – not Syria's national accounts; replace with the Central Bureau of Statistics and the Central Bank" : "SAMPLE projection (3% a year) scaled to the demonstration portfolio"]);
  }
}

/**
 * HR organisation (SAMPLE structure, jobs and skills to be replaced with the State's): the
 * statutory retirement age, employee status codes, units from the Government down to sections
 * for the two demonstration ministries and the Ministry of Finance, job families and jobs with
 * their job sheets and required skills, the skills repository. Demo: every position given its
 * job, unit and category; occupancy history from the hire dates; personal data, education,
 * employment type (some non-tenured staff and contracts ending soon), line managers, skills held,
 * an experience and one scanned document.
 */
async function seedHrOrganisation(c: any, year: number, demo: boolean) {
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('RETIREMENT', $1, $2, 'SAMPLE – statutory retirement age to confirm (Law 50/2004)', 'seed')", [{ age: 60 }, `${year - 1}-01-01`]);
  const statuses: [string, string, string, string, boolean][] = [
    ["ACTIVE", "Active", "على رأس العمل", "En activité", true], ["ON_LEAVE", "On paid leave", "في إجازة مأجورة", "En congé payé", true],
    ["UNPAID_LEAVE", "On unpaid leave", "في إجازة بلا أجر", "En congé sans solde", false], ["SECONDED", "Seconded", "منتدب", "Détaché", false],
    ["AVAILABILITY", "On availability", "في الاستيداع", "En disponibilité", false], ["SUSPENDED", "Suspended", "موقوف عن العمل", "Suspendu", false],
    ["INTERNSHIP", "Intern", "متدرب", "Stagiaire", true],
  ];
  for (const st of statuses) await c.query("INSERT INTO hr_status_codes (code, name_en, name_ar, name_fr, paid) VALUES ($1,$2,$3,$4,$5)", st);
  const units: [string, string | null, string, string | null, string, string, string, string | null, boolean][] = [
    ["GOV", null, "INSTITUTION", null, "Government of the Syrian Arab Republic", "حكومة الجمهورية العربية السورية", "Gouvernement de la République arabe syrienne", "DAM", false],
    ["U-MOF", "GOV", "MINISTRY", "MOF", "Ministry of Finance", "وزارة المالية", "Ministère des Finances", "DAM", true],
    ["U-MOF-HR", "U-MOF", "DIRECTORATE", null, "Directorate of Human Resources", "مديرية الموارد البشرية", "Direction des ressources humaines", "DAM", true],
    ["U-MOF-DMD", "U-MOF", "DIRECTORATE", null, "Debt Management Directorate", "مديرية إدارة الدين العام", "Direction de la gestion de la dette", "DAM", false],
    ["U-0203", "GOV", "MINISTRY", "MIN-0203", "Ministry of Health", "وزارة الصحة", "Ministère de la Santé", "DAM", true],
    ["U-0203-DH", "U-0203", "DIRECTORATE", "SU-0203-01", "Damascus Health Directorate", "مديرية صحة دمشق", "Direction de la santé de Damas", "DAM", true],
    ["U-0203-DH-HOSP", "U-0203-DH", "DEPARTMENT", null, "Department of Hospitals", "دائرة المشافي", "Département des hôpitaux", "DAM", false],
    ["U-0203-DH-ICU", "U-0203-DH-HOSP", "SECTION", null, "Intensive Care Section", "شعبة العناية المشددة", "Section des soins intensifs", "DAM", false],
    ["U-0203-DH-PH", "U-0203-DH", "DEPARTMENT", null, "Department of Pharmacy", "دائرة الصيدلة", "Département de pharmacie", "DAM", false],
    ["U-0410", "GOV", "MINISTRY", "MIN-0410", "Ministry of Education", "وزارة التربية", "Ministère de l’Éducation", "DAM", true],
    ["U-0410-AE", "U-0410", "DIRECTORATE", "SU-0410-05", "Aleppo Education Directorate", "مديرية تربية حلب", "Direction de l’éducation d’Alep", "ALE", true],
    ["U-0410-AE-SEC", "U-0410-AE", "DEPARTMENT", null, "Department of Secondary Schools", "دائرة التعليم الثانوي", "Département de l’enseignement secondaire", "ALE", false],
  ];
  for (const u of units) await c.query(
    "INSERT INTO hr_units (id, parent_id, level, org_id, name_en, name_ar, name_fr, governorate, hr_entity, created_by, location) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'seed',$10)",
    [...u, u[7] === "ALE" ? "Aleppo" : "Damascus"]);
  const fams: [string, string, string, string][] = [
    ["HEALTH", "Health professions", "المهن الصحية", "Professions de santé"], ["EDUCATION", "Teaching", "التعليم", "Enseignement"],
    ["FINANCE", "Public finance", "المالية العامة", "Finances publiques"], ["ENGINEERING", "Engineering", "الهندسة", "Ingénierie"],
  ];
  for (const f of fams) await c.query("INSERT INTO hr_job_families (code, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4)", f);
  const skills: [string, string, string, string, string][] = [
    ["CLIN-CARE", "TECHNICAL", "Clinical care", "الرعاية السريرية", "Soins cliniques"], ["ICU", "TECHNICAL", "Intensive care", "العناية المشددة", "Soins intensifs"],
    ["PHARMA", "TECHNICAL", "Pharmacology", "علم الأدوية", "Pharmacologie"], ["MED-DEVICES", "TECHNICAL", "Medical devices maintenance", "صيانة الأجهزة الطبية", "Maintenance des dispositifs médicaux"],
    ["PEDAGOGY", "TECHNICAL", "Pedagogy", "طرائق التدريس", "Pédagogie"], ["MATHS", "TECHNICAL", "Mathematics", "الرياضيات", "Mathématiques"],
    ["PUB-ACC", "TECHNICAL", "Public sector accounting", "المحاسبة الحكومية", "Comptabilité publique"], ["DEBT-AN", "TECHNICAL", "Debt analysis", "تحليل الدين", "Analyse de la dette"],
    ["LEADERSHIP", "MANAGERIAL", "Team leadership", "قيادة الفرق", "Direction d’équipe"], ["TEAMWORK", "BEHAVIOURAL", "Teamwork", "العمل الجماعي", "Travail en équipe"],
    ["ENGLISH", "LANGUAGE", "English", "اللغة الإنكليزية", "Anglais"], ["SPREADSHEETS", "DIGITAL", "Spreadsheets", "جداول البيانات", "Tableurs"],
  ];
  for (const sk of skills) await c.query("INSERT INTO hr_skills (code, category, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5)", sk);
  const jobs: [string, string, string, string, string, string, string, string, string, string, boolean, [string, number][]][] = [
    ["HLT-OFF", "HEALTH", "Health officer", "موظف صحي", "Agent de santé", "C", "3A", "4A", "Provide primary health services in a health facility.", "Patient reception and triage; health education; vaccination sessions; records.", false, [["CLIN-CARE", 2], ["TEAMWORK", 2]]],
    ["NURSE-ICU", "HEALTH", "Nurse, intensive care", "ممرض/ة عناية مشددة", "Infirmier·ère, soins intensifs", "B", "3A", "4A", "Care for critically ill patients in intensive care.", "Monitoring; ventilation support; medication; handover; infection control.", true, [["CLIN-CARE", 3], ["ICU", 3], ["TEAMWORK", 2]]],
    ["PHARMACIST", "HEALTH", "Pharmacist", "صيدلاني/ة", "Pharmacien·ne", "A", "2A", "3A", "Manage medicines in a hospital pharmacy.", "Dispensing; stock and expiry control; advice to prescribers; pharmacovigilance.", false, [["PHARMA", 3], ["SPREADSHEETS", 2]]],
    ["BIOMED-ENG", "ENGINEERING", "Biomedical engineer", "مهندس/ة طبي حيوي", "Ingénieur·e biomédical·e", "A", "2A", "3A", "Keep medical equipment safe and working.", "Preventive maintenance; repairs; acceptance tests; supplier liaison.", true, [["MED-DEVICES", 3], ["ENGLISH", 2]]],
    ["TEACHER", "EDUCATION", "Teacher", "مدرّس", "Enseignant", "B", "3A", "4A", "Teach pupils the national curriculum.", "Lesson preparation; teaching; assessment; parent meetings.", false, [["PEDAGOGY", 2], ["TEAMWORK", 2]]],
    ["MATH-TEACH", "EDUCATION", "Mathematics teacher", "مدرّس/ة رياضيات", "Enseignant·e de mathématiques", "B", "3A", "4A", "Teach mathematics in secondary schools.", "Lesson preparation; teaching; examinations; remedial classes.", false, [["PEDAGOGY", 2], ["MATHS", 3]]],
    ["DEBT-ANALYST", "FINANCE", "Debt analyst", "محلل/ة دين", "Analyste de la dette", "A", "2A", "3A", "Record and analyse the public debt.", "Register agreements; check bills; prepare forecasts and debt indicators.", true, [["DEBT-AN", 3], ["PUB-ACC", 2], ["ENGLISH", 2]]],
  ];
  for (const j of jobs) {
    await c.query(`INSERT INTO hr_jobs (code, family, title_en, title_ar, title_fr, category, grade_min, grade_max, mission, activities, key_job, qualifications, created_by)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'SAMPLE – to complete from the job classification','seed')`, j.slice(0, 11));
    for (const [sk, lv] of j[11]) await c.query("INSERT INTO hr_job_skills (job, skill, level) VALUES ($1,$2,$3)", [j[0], sk, lv]);
  }
  await c.query("INSERT INTO hr_job_bridges (from_job, to_job, condition) VALUES ('HLT-OFF','NURSE-ICU','Nursing diploma and 6-month ICU training'), ('TEACHER','MATH-TEACH','Degree in mathematics')");
  // positions: job, unit, category from their title
  await c.query(`UPDATE hr_positions SET job_code = CASE WHEN title_en = 'Health officer' THEN 'HLT-OFF' WHEN title_en LIKE 'Nurse%' THEN 'NURSE-ICU' WHEN title_en = 'Pharmacist' THEN 'PHARMACIST'
                   WHEN title_en LIKE 'Biomedical%' THEN 'BIOMED-ENG' WHEN title_en = 'Teacher' THEN 'TEACHER' WHEN title_en LIKE 'Mathematics%' THEN 'MATH-TEACH' END,
                 hr_unit = CASE WHEN ministry_id = 'MIN-0203' AND title_en LIKE 'Nurse%' THEN 'U-0203-DH-ICU' WHEN ministry_id = 'MIN-0203' AND title_en = 'Pharmacist' THEN 'U-0203-DH-PH'
                   WHEN ministry_id = 'MIN-0203' THEN 'U-0203-DH-HOSP' WHEN ministry_id = 'MIN-0410' THEN 'U-0410-AE-SEC' END`);
  await c.query("UPDATE hr_positions p SET category = j.category FROM hr_jobs j WHERE j.code = p.job_code");
  if (!demo) return;
  // one more vacancy, unfunded (cannot be filled until funded)
  await c.query(`INSERT INTO hr_positions (id, ministry_id, unit_id, title_en, title_ar, title_fr, grade, created_by, job_code, hr_unit, category, funded)
                 VALUES ('POS-0203-V04','MIN-0203','SU-0203-01','Nurse, intensive care','ممرض/ة عناية مشددة','Infirmier·ère, soins intensifs','3A','seed','NURSE-ICU','U-0203-DH-ICU','B',FALSE)`);
  await c.query("INSERT INTO hr_position_occupancy (position_id, employee_no, start_date, action_ref) SELECT position_id, employee_no, hire_date, 'migrated' FROM payroll_employees WHERE active AND position_id IS NOT NULL AND hire_date IS NOT NULL");
  await c.query("UPDATE payroll_employees SET position_since = hire_date WHERE active");
  const emps = (await c.query("SELECT employee_no, ministry_id, full_name_ar FROM payroll_employees WHERE active AND employee_no LIKE 'EMP-000%' ORDER BY employee_no")).rows;
  const female = (name: string) => FIRST.slice(6).includes(String(name ?? "").split(" ")[0]);
  const edu = ["SECONDARY", "VOCATIONAL", "BACHELOR", "BACHELOR", "MASTER", "BACHELOR", "DOCTORATE"];
  for (const [i, e] of emps.entries()) {
    const n = Number(e.employee_no.slice(4));
    const gov = e.ministry_id === "MIN-0410" ? "ALE" : "DAM";
    await c.query(`UPDATE payroll_employees SET gender = $2, marital_status = $3, children = $4, education = $5, address = $6, governorate = $7, phone = $8, nationality = 'SY',
                     taxpayer_no = $9, civil_service_no = $10, employment_type = $11, contract_end = $12 WHERE employee_no = $1`,
      [e.employee_no, female(e.full_name_ar) ? "F" : "M", n % 5 === 0 ? "SINGLE" : "MARRIED", n % 4, edu[n % edu.length], `${gov === "ALE" ? "Aleppo" : "Damascus"}, sample address ${n}`, gov,
       `+963 9${String(30000000 + n * 7919).slice(-8)}`, `TIN-${String(100000 + n)}`, `CS-${String(500000 + n)}`,
       n % 13 === 0 ? "CONTRACT" : n % 9 === 0 ? "NON_TENURED" : "TENURED", n % 13 === 0 ? new Date(Date.UTC(year, new Date().getUTCMonth() + 1, 20)).toISOString().slice(0, 10) : null]);
    if (i > 1) await c.query("UPDATE payroll_employees SET line_manager = $2 WHERE employee_no = $1", [e.employee_no, e.ministry_id === "MIN-0203" ? "EMP-00001" : "EMP-00002"]);
  }
  for (const e of emps) {
    const n = Number(e.employee_no.slice(4));
    const held: [string, number][] = e.ministry_id === "MIN-0203" ? [["CLIN-CARE", 2 + (n % 2)], ["TEAMWORK", 2], ...(n % 3 === 0 ? [["ICU", 3] as [string, number]] : [])] : [["PEDAGOGY", 2 + (n % 2)], ["TEAMWORK", 2], ...(n % 4 === 0 ? [["MATHS", 3] as [string, number]] : [])];
    for (const [sk, lv] of held) await c.query("INSERT INTO hr_employee_skills (employee_no, skill, level, source, assessed_on, recorded_by) VALUES ($1,$2,$3,'ASSESSMENT',$4,'seed')", [e.employee_no, sk, lv, `${year - 1}-11-15`]);
  }
  await c.query(`INSERT INTO hr_experiences (employee_no, kind, title, organisation, date_from, date_to, description, skills, recorded_by)
                 VALUES ('EMP-00003','INTERNAL_PROJECT','Vaccination campaign coordination (sample)','Damascus Health Directorate',$1,$2,'Coordinated 12 vaccination teams',ARRAY['CLIN-CARE','LEADERSHIP'],'seed')`, [`${year - 2}-03-01`, `${year - 2}-06-30`]);
  // a scanned document (sample page)
  const fs = await import("node:fs"), path = await import("node:path"), url = await import("node:url");
  const jpg = fs.readFileSync(path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../../assets/logo-mark.jpg"));
  const d = (await c.query("INSERT INTO hr_documents (ref, employee_no, kind, title, storage, pages, sha256, uploaded_by) VALUES ('DOC-000001','EMP-00003','EMPLOYMENT_LETTER','Employment letter (SAMPLE scan)','DATABASE',1,$1,'hr.health') RETURNING id",
    [crypto.createHash("sha256").update(jpg).digest("hex")])).rows[0];
  await c.query("SELECT setval('hr_document_seq', 1)");
  await c.query("INSERT INTO hr_document_pages (document_id, page_no, jpeg_b64) VALUES ($1,1,$2)", [d.id, jpg.toString("base64")]);
}

/**
 * Payroll, stage 2: leave codes, disbursement centres' governorates, manpower ceilings, a
 * sample compensation model and a sample member of staff paid from a chargeable services account.
 */
async function seedPayrollStage2(c: any, year: number, demo: boolean) {
  for (const t of [
    ["ANNUAL", "Annual leave", "إجازة سنوية", "Congé annuel", true], ["SICK", "Sick leave", "إجازة مرضية", "Congé de maladie", true],
    ["MATERNITY", "Maternity leave", "إجازة أمومة", "Congé de maternité", true], ["UNPAID", "Unpaid leave", "إجازة بلا أجر", "Congé sans solde", false],
    ["PERMISSION", "Permission (short absence)", "إذن مغادرة", "Autorisation d’absence", true],
  ]) await c.query("INSERT INTO hr_leave_types (code, name_en, name_ar, name_fr, paid) VALUES ($1,$2,$3,$4,$5)", t);
  await c.query("UPDATE payroll_disbursement_centres SET governorate = CASE treasury_office WHEN 'RTO-DAM' THEN 'DAM' WHEN 'RTO-ALE' THEN 'ALE' END WHERE governorate IS NULL");
  for (const m of (await c.query("SELECT ministry_id, COUNT(*)::int AS n FROM hr_positions WHERE active GROUP BY ministry_id")).rows)
    await c.query("INSERT INTO hr_manpower_ceilings (ministry_id, year, ceiling, reference, set_by) VALUES ($1,$2,$3,'SAMPLE ceiling – budget law to confirm','seed')", [m.ministry_id, year, m.n + 5]);
  if (!demo) return;
  // SAMPLE salaries inside their grade's range, except one left above it for the consistency check to report
  await c.query(`UPDATE payroll_employees e SET monthly_gross = LEAST(GREATEST(e.monthly_gross, g.min_gross), g.max_gross)
                   FROM hr_grades g WHERE g.code = e.grade AND e.employee_no <> 'EMP-00020'`);
  await c.query("INSERT INTO pay_models (code, name_en, name_ar, name_fr, description, created_by) VALUES ('REMOTE-SCHOOL','Teacher in a remote school (sample)','مدرّس في مدرسة نائية (مثال)','Enseignant en école éloignée (exemple)','Remote-area allowance and union dues','seed')");
  await c.query("INSERT INTO pay_model_elements (model, element, rate) VALUES ('REMOTE-SCHOOL','REMOTE',0.10)");
  await c.query("INSERT INTO pay_model_elements (model, element) VALUES ('REMOTE-SCHOOL','UNION')");
  await c.query("UPDATE payroll_employees SET chargeable_services = TRUE WHERE employee_no = (SELECT MIN(employee_no) FROM payroll_employees WHERE pay_method = 'CASH' AND ministry_id = 'MIN-0203')");
}

/**
 * HR, stage 3: the rules of separations, deadlines and retention, the elements that pay the
 * rights on separation, the lay-off status, and SAMPLE staff close to retirement.
 */
async function seedHrCases(c: any, year: number, demo: boolean) {
  await c.query("INSERT INTO hr_status_codes (code, name_en, name_ar, name_fr, paid) VALUES ('LAID_OFF','Laid off','مسرّح مؤقتاً','Licencié(e)',FALSE) ON CONFLICT DO NOTHING");
  const rule = (key: string, value: any, note: string) => c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ($1,$2,$3,$4,'seed')", [key, value, `${year - 1}-01-01`, note]);
  await rule("SEPARATION", { premiumMonthsPerYear: { RETIREMENT: 1, DEATH: 1, DISABILITY: 1, END_OF_CONTRACT: 0.5, RESIGNATION: 0, DISMISSAL: 0 }, maxPremiumMonths: 12, leaveIndemnity: true },
    "SAMPLE – separation rights to confirm with the Basic Law of State Employees");
  await rule("HR_CASE_DEADLINES", { reviewDays: 5, approveDays: 5 }, "SAMPLE – deadlines to confirm");
  await rule("RETENTION", { leaverYears: 3 }, "Leavers' records on line for three years (FP 8.19.16)");
  for (const [code, en, ar, fr, taxable] of [
    ["SEP_PREMIUM", "Separation premium", "تعويض نهاية الخدمة", "Prime de départ", false],
    ["LEAVE_INDEMNITY", "Indemnity for leave not taken", "بدل الإجازات غير المستنفدة", "Indemnité de congés non pris", true],
  ]) await c.query(`INSERT INTO pay_elements (code, kind, name_en, name_ar, name_fr, method, applies_to_all, taxable, pensionable, pre_tax, created_by)
                    VALUES ($1,'EARNING',$2,$3,$4,'PER_EMPLOYEE',FALSE,$5,FALSE,FALSE,'seed')`, [code, en, ar, fr, taxable]);
  if (!demo) return;
  // SAMPLE: two members of staff reaching the retirement age within the year (one within six months)
  const at = (months: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - 60); d.setUTCMonth(d.getUTCMonth() + months); return d.toISOString().slice(0, 10); };
  await c.query("UPDATE payroll_employees SET birth_date = $2 WHERE employee_no = $1", ["EMP-00012", at(4)]);
  await c.query("UPDATE payroll_employees SET birth_date = $2 WHERE employee_no = $1", ["EMP-00025", at(10)]);
}

/**
 * HR, stage 4: the advancement rule and SAMPLE recruitment plan, career path, appraisals,
 * training plan and courses, and a successor for a key post.
 */
async function seedHrTalent(c: any, year: number, demo: boolean) {
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('ADVANCEMENT', $1, $2, 'SAMPLE – advancement conditions to confirm', 'seed')", [{ minYearsInGrade: 2, minRating: 3 }, `${year - 1}-01-01`]);
  if (!demo) return;
  await c.query(`INSERT INTO hr_recruitment_plans (year, ministry_id, job_code, posts, employment_type, monthly_cost, justification, status, created_by, approved_by, approved_at)
                 SELECT $1, 'MIN-0203', 'NURSE-ICU', 2, 'TENURED', 2 * g.min_gross, 'SAMPLE – two intensive-care nurses for the new ICU beds', 'APPROVED', 'hr.health', 'hr.mof', now()
                   FROM hr_grades g WHERE g.code = '3A'`, [year]);
  await c.query(`INSERT INTO hr_career_paths (code, name_en, name_ar, name_fr, description, created_by) VALUES ('HEALTH-CARE','Health care path (sample)','مسار الرعاية الصحية (مثال)','Parcours soins (exemple)',
                 'From health officer to intensive-care nurse','seed')`);
  await c.query("INSERT INTO hr_career_steps (path, seq, job_code, min_years, min_rating, training) VALUES ('HEALTH-CARE',1,'HLT-OFF',0,NULL,NULL), ('HEALTH-CARE',2,'NURSE-ICU',3,3,'ICU-101')");
  // last year's appraisals, validated (SAMPLE)
  const staff = (await c.query("SELECT employee_no FROM payroll_employees WHERE active AND ministry_id = 'MIN-0203' ORDER BY employee_no")).rows;
  for (const [i, e] of staff.entries()) {
    const obj = [4, 3.5, 3, 4.5, 2.5][i % 5], comp = [4, 4, 3, 5, 3][i % 5];
    await c.query(`INSERT INTO hr_appraisals (employee_no, period, objectives, competencies, rating, potential, appraiser, status, validated_by, validated_at)
                   VALUES ($1,$2,$3,$4,$5,$6,'EMP-00001','VALIDATED','min.health',now())`, [e.employee_no, `${year - 1}-Y`, obj, comp, (obj + comp) / 2, (obj + comp) / 2 >= 4.5 ? "HIGH" : (obj + comp) / 2 >= 3.5 ? "MEDIUM" : "LOW"]);
  }
  await c.query("INSERT INTO hr_training_plans (year, status, budget, approved_by, approved_at) VALUES ($1,'APPROVED',12000000,'hr.mof',now())", [year]);
  await c.query(`INSERT INTO hr_courses (code, year, title_en, title_ar, title_fr, skill, skill_level, provider, starts_on, ends_on, days, seats, cost_per_seat, pass_mark, location, created_by) VALUES
                 ('ICU-101',$1,'Intensive care nursing (sample)','تمريض العناية المشددة (مثال)','Soins infirmiers intensifs (exemple)','ICU',3,'Damascus University Hospital',$2,$3,10,12,450000,60,'Damascus','seed'),
                 ('DIG-201',$1,'Digital skills for public servants (sample)','المهارات الرقمية للعاملين (مثال)','Compétences numériques (exemple)','SPREADSHEETS',2,'National Institute of Public Administration',$4,$5,5,20,150000,50,'Damascus','seed')`,
    [year, `${year}-03-01`, `${year}-03-12`, `${year}-05-04`, `${year}-05-08`]);
  await c.query(`INSERT INTO hr_training_needs (year, ministry_id, skill, topic, staff, priority, justification, status, course_id, submitted_by)
                 SELECT $1, 'MIN-0203', 'ICU', 'Intensive care for the new ICU beds', 6, 'HIGH', 'SAMPLE – new beds open in the second quarter', 'PLANNED', id, 'hr.health' FROM hr_courses WHERE code = 'ICU-101'`, [year]);
  // a successor named for a key post (SAMPLE)
  const key = (await c.query(`SELECT p.id FROM hr_positions p WHERE p.job_code = 'NURSE-ICU' AND p.ministry_id = 'MIN-0203' AND p.active ORDER BY p.id LIMIT 1`)).rows[0];
  const next = (await c.query(`SELECT e.employee_no FROM payroll_employees e JOIN hr_positions p ON p.id = e.position_id WHERE e.active AND p.job_code = 'HLT-OFF' AND e.ministry_id = 'MIN-0203' ORDER BY e.employee_no LIMIT 1`)).rows[0];
  if (key && next) await c.query("INSERT INTO hr_successors (position_id, employee_no, readiness, note, added_by) VALUES ($1,$2,'ONE_TWO_YEARS','SAMPLE – after the ICU course','seed')", [key.id, next.employee_no]);
}

/**
 * HR stage 5: the ATTENDANCE and STAFF_CREDIT rules (SAMPLE values), the payroll elements for
 * attendance, advances and loans, the terminals' scope, and in the demo the MoAD enrolment desk,
 * a month and a half of clockings for the Ministry of Health, news, and requests in the portal.
 */
async function seedHrPortal(c: any, year: number, demo: boolean) {
  const from = `${year - 1}-01-01`;
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('ATTENDANCE', $1, $2, 'SAMPLE – working hours, tolerances and overtime to confirm with the civil service regulations; covered: Ministry of Health', 'seed')",
    [{ ministries: ["MIN-0203"], start: "08:00", end: "15:30", graceMinutes: 10, utcOffsetMinutes: 180, lateToleranceMinutes: 60, overtimeMinMinutes: 30, overtimeRate: 1.5, overtimeMaxHours: 40,
       holidays: [`${year}-01-01`, `${year}-04-17`, `${year}-05-01`, `${year}-12-25`] }, from]);
  await c.query("INSERT INTO rules (key, value, effective_from, note, created_by) VALUES ('STAFF_CREDIT', $1, $2, 'SAMPLE – advance and loan limits to confirm', 'seed')",
    [{ advanceMaxMonths: 1, advanceRecoveryMonths: 3, loanMaxMonths: 60, loanMaxShare: 0.4, exitAuthMaxHours: 3 }, from]);
  for (const [code, kind, en, ar, fr, taxable, payee] of [
    ["ATT_ABSENCE", "DEDUCTION", "Unjustified absence", "حسم الغياب غير المبرر", "Retenue pour absence injustifiée", false, null],
    ["ATT_LATE", "DEDUCTION", "Lateness above the tolerance", "حسم التأخير", "Retenue pour retards", false, null],
    ["ATT_OVERTIME", "EARNING", "Overtime", "أجر الساعات الإضافية", "Heures supplémentaires", true, null],
    ["ADVANCE_PAY", "EARNING", "Advance on premium", "سلفة على المكافأة", "Avance sur prime", false, null],
    ["LOAN", "DEDUCTION", "Staff loan repayment", "قسط القرض", "Remboursement de prêt", false, "Staff loan fund (sample)"],
  ] as [string, string, string, string, string, boolean, string | null][])
    await c.query(`INSERT INTO pay_elements (code, kind, name_en, name_ar, name_fr, method, applies_to_all, taxable, pensionable, pre_tax, payee_name, created_by)
                   VALUES ($1,$2,$3,$4,$5,'PER_EMPLOYEE',FALSE,$6,FALSE,FALSE,$7,'seed')`, [code, kind, en, ar, fr, taxable, payee]);
  // the biometric terminals also send clockings
  await c.query("UPDATE api_clients SET scopes = array_append(scopes, 'attendance.write') WHERE id = 'ABIS' AND NOT ('attendance.write' = ANY(scopes))");
  if (!demo) return;
  await c.query(`INSERT INTO biometric_stations (id, name, org_id, location, created_by) VALUES
    ('ST-DAM-MOAD-01', 'Enrolment desk – new recruits (MoAD)', 'MOF', 'Damascus, Ministry of Administrative Development (sample)', 'seed')`);
  // SAMPLE clockings at the Damascus Health Directorate terminal, last month and this month to yesterday
  const staff = (await c.query("SELECT employee_no FROM payroll_employees WHERE active AND ministry_id = 'MIN-0203' ORDER BY employee_no")).rows.map((r: any) => r.employee_no);
  const t0 = new Date(); t0.setUTCDate(1); t0.setUTCMonth(t0.getUTCMonth() - 1);
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const at = (day: string, m: number) => new Date(Date.parse(`${day}T00:00:00Z`) + (m - 180) * 60_000).toISOString();
  let k = 0;
  for (let t = t0.getTime(); new Date(t).toISOString().slice(0, 10) <= yesterday; t += 864e5) {
    const day = new Date(t).toISOString().slice(0, 10), dow = new Date(t).getUTCDay();
    if (dow === 5 || dow === 6) continue;
    for (const [i, no] of staff.entries()) {
      const dn = new Date(t).getUTCDate();
      if ((i + dn) % 23 === 0) continue;                       // an unjustified absence now and then
      const late = (i + dn) % 9 === 0 ? 25 + (i % 4) * 10 : (i * 7 + dn) % 11;   // mostly on time, sometimes late
      const extra = i % 5 === 0 && dn % 3 === 0 ? 90 : (i * 3 + dn) % 15;        // some stay on (overtime)
      k++;
      await c.query(`INSERT INTO att_clockings (ref, employee_no, station_id, clocked_at, direction, source, recorded_by) VALUES ($1,$2,'ST-DAM-HLT-01',$3,'IN','TERMINAL','ABIS'),($4,$2,'ST-DAM-HLT-01',$5,'OUT','TERMINAL','ABIS')`,
        [`T-${day}-${no}-I`, no, at(day, 470 + late), `T-${day}-${no}-O`, at(day, 930 + extra)]);
    }
  }
  // SAMPLE: two health officers on the health-care career path (step 1)
  await c.query(`INSERT INTO hr_employee_paths (employee_no, path, step, since, agreed_by_employee)
                 SELECT e.employee_no, 'HEALTH-CARE', 1, (now() - interval '3 years')::date, e.employee_no = 'EMP-00007' FROM payroll_employees e
                  WHERE e.employee_no IN ('EMP-00003','EMP-00007') AND EXISTS (SELECT 1 FROM hr_career_paths WHERE code = 'HEALTH-CARE') ON CONFLICT DO NOTHING`);
  // SAMPLE news, memos and events
  await c.query(`INSERT INTO hr_news (kind, title, body, ministry_id, team_of, event_on, expires_on, published_by) VALUES
    ('NEWS', 'بوابة الخدمة الذاتية متاحة لجميع العاملين (عينة)', 'يمكنكم الآن الاطلاع على قسائم الرواتب ورصيد الإجازات والسجل الوظيفي وتقديم طلباتكم إلكترونياً. راجعوا مكتب الموارد البشرية للحصول على حسابكم.', NULL, NULL, NULL, NULL, 'hr.mof'),
    ('MEMO', 'التقييم السنوي – المقابلات قبل نهاية الشهر (عينة)', 'يجري الرؤساء المباشرون المقابلات السنوية مع كل عضو في فرقهم ويسجلونها في البوابة، ثم تصادق عليها الوزارة.', 'MIN-0203', NULL, NULL, NULL, 'hr.health'),
    ('EVENT', 'يوم الصحة والسلامة المهنية في مديرية صحة دمشق (عينة)', 'تدريب على السلامة من الحرائق والإسعافات الأولية لجميع العاملين في المديرية، في القاعة الرئيسية.', 'MIN-0203', NULL, $1, NULL, 'hr.health')`,
    [new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10)]);
}

/** Demo portal accounts: an official of the Ministry of Health and their line manager. */
async function seedPortalUsers(c: any, pw: string) {
  for (const [username, no] of [["emp.00001", "EMP-00001"], ["emp.00003", "EMP-00003"]]) {
    const e = (await c.query("SELECT full_name_ar, full_name_en, ministry_id FROM payroll_employees WHERE employee_no = $1", [no])).rows[0];
    if (!e) continue;
    await c.query("INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash, employee_no) VALUES ($1,'EMPLOYEE',$2,$3,$4,$5,$6)",
      [username, e.ministry_id, e.full_name_en || e.full_name_ar, e.full_name_ar, pw, no]);
  }
  // SAMPLE requests: a leave request waiting for the manager, a salary certificate issued
  const emp = (await c.query("SELECT id FROM users WHERE username = 'emp.00003'")).rows[0];
  if (emp) {
    const lf = new Date(Date.now() + 14 * 864e5), lt = new Date(Date.now() + 18 * 864e5);
    if (lf.getUTCFullYear() === lt.getUTCFullYear())
      await c.query(`INSERT INTO leave_requests (ref, employee_no, kind, from_date, to_date, days, note, created_by, filed_via, manager_status, steps, current_step)
                     VALUES ('LV-' || $1 || '-' || lpad(nextval('leave_ref_seq')::text, 5, '0'), 'EMP-00003', 'ANNUAL', $2, $3, $5, 'Family visit (sample)', $4, 'SELF', 'PENDING',
                             '[{"step":"LINE_MANAGER","status":"PENDING"}]', 0)`,
        [lf.getUTCFullYear(), lf.toISOString().slice(0, 10), lt.toISOString().slice(0, 10), emp.id,
         [0, 1, 2, 3, 4].filter(i => ![5, 6].includes(new Date(lf.getTime() + i * 864e5).getUTCDay())).length]);
    await c.query(`INSERT INTO hr_requests (ref, employee_no, kind, details, status, filed_by, decided_by, decided_at, result)
                   VALUES ('RQ-' || $1 || '-' || lpad(nextval('hr_request_seq')::text, 5, '0'), 'EMP-00003', 'DOCUMENT', $2, 'DONE', 'emp.00003', 'hr.health', now(), $3)`,
      [new Date().getUTCFullYear(), { document: "SALARY", purpose: "Bank loan application (sample)" }, { issued: new Date().toISOString().slice(0, 10) }]);
  }
}

/**
 * Revenue, stage 1 of the remaining build: the districts of each governorate (reference list
 * of 64 districts, to be confirmed with the Central Bureau of Statistics), the tax offices placed
 * in their district, SAMPLE fee services with the certificate or licence they give, and the
 * revenue years – the previous year still open for late postings beside the current one.
 */
async function seedRevenueStage1(c: any, year: number) {
  const districts: (string | null)[][] = [
    ["DAM-01", "DAM", "Damascus", "دمشق", "Damas", "Damascus", "دمشق"],
    ["RDM-01", "RDM", "Markaz Rif Dimashq", "مركز ريف دمشق", "Markaz Rif Dimachq", null, null],
    ["RDM-02", "RDM", "Douma", "دوما", "Douma", "Douma", "دوما"],
    ["RDM-03", "RDM", "Al-Qutayfah", "القطيفة", "Al-Qutayfah", "Al-Qutayfah", "القطيفة"],
    ["RDM-04", "RDM", "Al-Tall", "التل", "Al-Tall", "Al-Tall", "التل"],
    ["RDM-05", "RDM", "Yabroud", "يبرود", "Yabroud", "Yabroud", "يبرود"],
    ["RDM-06", "RDM", "An-Nabk", "النبك", "An-Nabk", "An-Nabk", "النبك"],
    ["RDM-07", "RDM", "Qudsaya", "قدسيا", "Qudsaya", "Qudsaya", "قدسيا"],
    ["RDM-08", "RDM", "Az-Zabadani", "الزبداني", "Zabadani", "Az-Zabadani", "الزبداني"],
    ["RDM-09", "RDM", "Darayya", "داريا", "Daraya", "Darayya", "داريا"],
    ["RDM-10", "RDM", "Qatana", "قطنا", "Qatana", "Qatana", "قطنا"],
    ["ALE-01", "ALE", "Jabal Sem'an", "جبل سمعان", "Djebel Siméon", "Aleppo", "حلب"],
    ["ALE-02", "ALE", "Afrin", "عفرين", "Afrin", "Afrin", "عفرين"],
    ["ALE-03", "ALE", "Azaz", "أعزاز", "Azaz", "Azaz", "أعزاز"],
    ["ALE-04", "ALE", "Al-Bab", "الباب", "Al-Bab", "Al-Bab", "الباب"],
    ["ALE-05", "ALE", "Manbij", "منبج", "Manbij", "Manbij", "منبج"],
    ["ALE-06", "ALE", "Jarabulus", "جرابلس", "Jarablus", "Jarabulus", "جرابلس"],
    ["ALE-07", "ALE", "Ayn al-Arab", "عين العرب", "Aïn al-Arab", "Ayn al-Arab", "عين العرب"],
    ["ALE-08", "ALE", "As-Safirah", "السفيرة", "As-Safira", "As-Safirah", "السفيرة"],
    ["ALE-09", "ALE", "Al-Atarib", "الأتارب", "Al-Atarib", "Al-Atarib", "الأتارب"],
    ["ALE-10", "ALE", "Dayr Hafir", "دير حافر", "Deir Hafer", "Dayr Hafir", "دير حافر"],
    ["HMS-01", "HMS", "Homs", "حمص", "Homs", "Homs", "حمص"],
    ["HMS-02", "HMS", "Al-Rastan", "الرستن", "Rastane", "Al-Rastan", "الرستن"],
    ["HMS-03", "HMS", "Talkalakh", "تلكلخ", "Tall Kalakh", "Talkalakh", "تلكلخ"],
    ["HMS-04", "HMS", "Al-Qusayr", "القصير", "Qousseir", "Al-Qusayr", "القصير"],
    ["HMS-05", "HMS", "Al-Mukharram", "المخرم", "Al-Moukharram", "Al-Mukharram", "المخرم"],
    ["HMS-06", "HMS", "Tadmur", "تدمر", "Palmyre", "Tadmur", "تدمر"],
    ["HAM-01", "HAM", "Hama", "حماة", "Hama", "Hama", "حماة"],
    ["HAM-02", "HAM", "As-Suqaylabiyah", "السقيلبية", "Squelbiyé", "As-Suqaylabiyah", "السقيلبية"],
    ["HAM-03", "HAM", "Masyaf", "مصياف", "Masyaf", "Masyaf", "مصياف"],
    ["HAM-04", "HAM", "Mahardah", "محردة", "Mhardé", "Mahardah", "محردة"],
    ["HAM-05", "HAM", "Salamiyah", "السلمية", "Salamiyé", "Salamiyah", "السلمية"],
    ["LAT-01", "LAT", "Lattakia", "اللاذقية", "Lattaquié", "Lattakia", "اللاذقية"],
    ["LAT-02", "LAT", "Jableh", "جبلة", "Jablé", "Jableh", "جبلة"],
    ["LAT-03", "LAT", "Al-Haffah", "الحفة", "Al-Haffa", "Al-Haffah", "الحفة"],
    ["LAT-04", "LAT", "Al-Qardahah", "القرداحة", "Qardaha", "Al-Qardahah", "القرداحة"],
    ["TAR-01", "TAR", "Tartous", "طرطوس", "Tartous", "Tartous", "طرطوس"],
    ["TAR-02", "TAR", "Baniyas", "بانياس", "Banias", "Baniyas", "بانياس"],
    ["TAR-03", "TAR", "Safita", "صافيتا", "Safita", "Safita", "صافيتا"],
    ["TAR-04", "TAR", "Duraykish", "الدريكيش", "Dreikiche", "Duraykish", "الدريكيش"],
    ["TAR-05", "TAR", "Ash-Shaykh Badr", "الشيخ بدر", "Cheikh Badr", "Ash-Shaykh Badr", "الشيخ بدر"],
    ["IDL-01", "IDL", "Idlib", "إدلب", "Idleb", "Idlib", "إدلب"],
    ["IDL-02", "IDL", "Ariha", "أريحا", "Ariha", "Ariha", "أريحا"],
    ["IDL-03", "IDL", "Jisr ash-Shughur", "جسر الشغور", "Jisr al-Choghour", "Jisr ash-Shughur", "جسر الشغور"],
    ["IDL-04", "IDL", "Maarrat al-Nu'man", "معرة النعمان", "Maarrat al-Nouman", "Maarrat al-Nu'man", "معرة النعمان"],
    ["IDL-05", "IDL", "Harem", "حارم", "Harem", "Harem", "حارم"],
    ["DAR-01", "DAR", "Daraa", "درعا", "Deraa", "Daraa", "درعا"],
    ["DAR-02", "DAR", "Izra", "إزرع", "Izraa", "Izra", "إزرع"],
    ["DAR-03", "DAR", "As-Sanamayn", "الصنمين", "Sanamein", "As-Sanamayn", "الصنمين"],
    ["SWE-01", "SWE", "As-Suwayda", "السويداء", "Soueïda", "As-Suwayda", "السويداء"],
    ["SWE-02", "SWE", "Shahba", "شهبا", "Chahba", "Shahba", "شهبا"],
    ["SWE-03", "SWE", "Salkhad", "صلخد", "Salkhad", "Salkhad", "صلخد"],
    ["QUN-01", "QUN", "Quneitra", "القنيطرة", "Kuneitra", "Quneitra", "القنيطرة"],
    ["QUN-02", "QUN", "Fiq", "فيق", "Fiq", "Fiq", "فيق"],
    ["DEZ-01", "DEZ", "Deir ez-Zor", "دير الزور", "Deir ez-Zor", "Deir ez-Zor", "دير الزور"],
    ["DEZ-02", "DEZ", "Al-Mayadin", "الميادين", "Mayadine", "Al-Mayadin", "الميادين"],
    ["DEZ-03", "DEZ", "Abu Kamal", "البوكمال", "Abou Kamal", "Abu Kamal", "البوكمال"],
    ["RAQ-01", "RAQ", "Raqqa", "الرقة", "Raqqa", "Raqqa", "الرقة"],
    ["RAQ-02", "RAQ", "Tell Abyad", "تل أبيض", "Tall Abyad", "Tell Abyad", "تل أبيض"],
    ["RAQ-03", "RAQ", "Ath-Thawrah", "الثورة", "Al-Thawra", "Ath-Thawrah", "الثورة"],
    ["HAS-01", "HAS", "Al-Hasakah", "الحسكة", "Hassaké", "Al-Hasakah", "الحسكة"],
    ["HAS-02", "HAS", "Qamishli", "القامشلي", "Qamichli", "Qamishli", "القامشلي"],
    ["HAS-03", "HAS", "Al-Malikiyah", "المالكية", "Al-Malikiyah", "Al-Malikiyah", "المالكية"],
    ["HAS-04", "HAS", "Ras al-Ayn", "رأس العين", "Ras al-Aïn", "Ras al-Ayn", "رأس العين"],
  ];
  for (const d of districts) await c.query("INSERT INTO districts (code, governorate, name_en, name_ar, name_fr, seat_en, seat_ar) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", d);
  await c.query("UPDATE tax_offices SET district = substr(governorate, 1, 3) || '-01' WHERE district IS NULL AND EXISTS (SELECT 1 FROM districts WHERE code = substr(tax_offices.governorate, 1, 3) || '-01')");
  await c.query(`INSERT INTO fee_services (code, name_en, name_ar, name_fr, revenue_code, fee, document_kind, validity_months, created_by) VALUES
    ('FS-CLEARANCE', 'Tax clearance certificate (sample)', 'شهادة براءة ذمة مالية (عينة)', 'Certificat de quitus fiscal (exemple)', '1401', 5000, 'CERTIFICATE', 3, 'seed'),
    ('FS-PRACTICE', 'Professional practice licence (sample)', 'ترخيص مزاولة مهنة (عينة)', 'Licence d’exercice professionnel (exemple)', '1401', 50000, 'LICENCE', 12, 'seed'),
    ('FS-SHOP', 'Shop operating licence (sample)', 'ترخيص فتح محل تجاري (عينة)', 'Licence d’exploitation de commerce (exemple)', '1501', 25000, 'LICENCE', 12, 'seed'),
    ('FS-COPY', 'Certified copy of a financial record (sample)', 'صورة مصدقة عن قيد مالي (عينة)', 'Copie certifiée d’un enregistrement financier (exemple)', '1401', 1000, 'CERTIFICATE', NULL, 'seed')`);
  await c.query("INSERT INTO revenue_years (year, opened_by, carried) VALUES ($1, 'seed', NULL), ($2, 'seed', NULL)", [year - 1, year]);
}

/** The leave rules of the RFP, section 3.10.6 (maternity days, permissions and time limits are samples). */
export const SYRIA_LEAVE = {
  weekend: [5, 6], unpaid: ["UNPAID", "EXTENDED_MATERNITY"], unusedAlertDays: 10, stepDays: 2,
  adminDays: [{ minYears: 0, days: 15 }, { minYears: 5, days: 21 }, { minYears: 10, days: 26 }, { minYears: 20, days: 30 }], adminDaysAge: 50, adminDaysAtAge: 30,
  hourly: { maxHoursPerDay: 2, hoursPerDay: 7 },
  kinds: {
    ANNUAL: { basis: "year" },
    HOURLY: { basis: "hours" },
    UNPAID: { basis: "career", days: 1800 },
    MARRIAGE: { basis: "once", days: 7, calendar: true, document: "MARRIAGE_CERTIFICATE" },
    BEREAVEMENT: { basis: "event", days: 5, calendar: true, document: "DEATH_CERTIFICATE", relations: ["FATHER", "MOTHER", "BROTHER", "SISTER", "SPOUSE", "SON", "DAUGHTER"] },
    SICK: { basis: "year", days: 200, maxConsecutive: 180, calendar: true, document: "MEDICAL_REPORT" },
    MATERNITY: { basis: "event", days: 120, calendar: true, document: "BIRTH_CERTIFICATE", gender: "F" },
    EXTENDED_MATERNITY: { basis: "event", days: 30, calendar: true, afterKind: "MATERNITY", gender: "F" },
    NURSING: { basis: "child", document: "BIRTH_CERTIFICATE" },
    HAJJ: { basis: "once", days: { HAJJ: 30, CHRISTIAN: 7 }, calendar: true, document: "HAJJ_DOCUMENT" },
    PERMISSION: { basis: "year", days: 5 },
  },
  approval: {
    ANNUAL: [{ upTo: 3, steps: ["LINE_MANAGER"] }, { upTo: 7, steps: ["LINE_MANAGER", "DEPUTY_MINISTER"] }, { upTo: null, steps: ["LINE_MANAGER", "ASSISTANT_MINISTER", "MINISTER"] }],
    HOURLY: [{ upTo: null, steps: ["LINE_MANAGER"] }],
    MARRIAGE: [{ upTo: null, steps: ["LINE_MANAGER_OPINION", "ASSISTANT_MINISTER"] }],
    BEREAVEMENT: [{ upTo: null, steps: ["LINE_MANAGER_OPINION", "ASSISTANT_MINISTER"] }],
    SICK: [{ upTo: null, steps: ["LINE_MANAGER_OPINION", "ASSISTANT_MINISTER"] }],
    MATERNITY: [{ upTo: null, steps: ["LINE_MANAGER_OPINION", "ASSISTANT_MINISTER"] }],
    EXTENDED_MATERNITY: [{ upTo: null, steps: ["DEPUTY_MINISTER"] }],
    HAJJ: [{ upTo: null, steps: ["DEPUTY_MINISTER"] }],
    NURSING: [{ upTo: null, steps: ["INFORM_LINE_MANAGER"] }],
    OTHER: [{ upTo: 1, steps: ["LINE_MANAGER"] }, { upTo: 3, steps: ["LINE_MANAGER", "ASSISTANT_MINISTER"] }, { upTo: null, steps: ["LINE_MANAGER", "MINISTER"] }],
  },
};
