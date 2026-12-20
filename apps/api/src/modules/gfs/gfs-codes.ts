/**
 * Reference classifications for international fiscal reporting, in Arabic, English and French:
 *  - the IMF Government Finance Statistics Manual 2014 (GFSM 2014) economic classification
 *    of revenue (1), expense (2), transactions in nonfinancial assets (31), and the top
 *    codes for financial assets (32) and liabilities (33);
 *  - the UN Classification of the Functions of Government (COFOG): 10 divisions and their
 *    groups, written 07.3, which GFSM 2014 codes as 7073 (and 707 for the division).
 *
 * The national chart of the country pack is bridged to these by the effective-dated table
 * gfs_map; the codes here are fixed by the manuals, not by the country.
 */
export type GfsKind = "revenue" | "expense" | "nfa" | "fa" | "liab";
export interface GfsCode { code: string; kind: GfsKind; en: string; ar: string; fr: string }
type Row = [string, string, string, string]; // code, en, ar, fr

const kindOf = (c: string): GfsKind => c.startsWith("1") ? "revenue" : c.startsWith("2") ? "expense" : c.startsWith("31") ? "nfa" : c.startsWith("32") ? "fa" : "liab";

const ECON: Row[] = [
  ["1", "Revenue", "الإيرادات", "Recettes"],
  ["11", "Taxes", "الضرائب", "Impôts"],
  ["111", "Taxes on income, profits, and capital gains", "ضرائب على الدخل والأرباح والمكاسب الرأسمالية", "Impôts sur le revenu, les bénéfices et les gains en capital"],
  ["1111", "Payable by individuals", "مستحقة على الأفراد", "À la charge des particuliers"],
  ["1112", "Payable by corporations and other enterprises", "مستحقة على الشركات والمؤسسات الأخرى", "À la charge des sociétés et autres entreprises"],
  ["1113", "Other taxes on income, profits, and capital gains", "ضرائب أخرى على الدخل والأرباح والمكاسب الرأسمالية", "Autres impôts sur le revenu, les bénéfices et les gains en capital"],
  ["112", "Taxes on payroll and workforce", "ضرائب على الرواتب والقوى العاملة", "Impôts sur les salaires et la main-d’œuvre"],
  ["113", "Taxes on property", "ضرائب على الممتلكات", "Impôts sur le patrimoine"],
  ["114", "Taxes on goods and services", "ضرائب على السلع والخدمات", "Impôts sur les biens et services"],
  ["1141", "General taxes on goods and services", "ضرائب عامة على السلع والخدمات", "Impôts généraux sur les biens et services"],
  ["1142", "Excises", "ضرائب انتقائية", "Accises"],
  ["1144", "Taxes on specific services", "ضرائب على خدمات محددة", "Impôts sur des services déterminés"],
  ["1145", "Taxes on use of goods and on permission to use goods or perform activities", "ضرائب على استخدام السلع وعلى الترخيص باستخدامها أو بممارسة الأنشطة", "Impôts sur l’utilisation de biens ou l’autorisation d’utiliser des biens ou d’exercer des activités"],
  ["115", "Taxes on international trade and transactions", "ضرائب على التجارة والمعاملات الدولية", "Impôts sur le commerce extérieur et les transactions internationales"],
  ["1151", "Customs and other import duties", "الرسوم الجمركية ورسوم الاستيراد الأخرى", "Droits de douane et autres droits à l’importation"],
  ["1152", "Taxes on exports", "ضرائب على الصادرات", "Taxes à l’exportation"],
  ["116", "Other taxes", "ضرائب أخرى", "Autres impôts"],
  ["12", "Social contributions", "المساهمات الاجتماعية", "Cotisations sociales"],
  ["121", "Social security contributions", "مساهمات الضمان الاجتماعي", "Cotisations de sécurité sociale"],
  ["122", "Other social contributions", "مساهمات اجتماعية أخرى", "Autres cotisations sociales"],
  ["13", "Grants", "المنح", "Dons"],
  ["131", "From foreign governments", "من حكومات أجنبية", "De gouvernements étrangers"],
  ["132", "From international organizations", "من منظمات دولية", "D’organisations internationales"],
  ["133", "From other general government units", "من وحدات حكومية عامة أخرى", "D’autres unités d’administration publique"],
  ["14", "Other revenue", "إيرادات أخرى", "Autres recettes"],
  ["141", "Property income", "دخل الملكية", "Revenus de la propriété"],
  ["1411", "Interest", "الفائدة", "Intérêts"],
  ["1412", "Dividends", "توزيعات الأرباح", "Dividendes"],
  ["1415", "Rent", "الريع", "Loyers"],
  ["142", "Sales of goods and services", "مبيعات السلع والخدمات", "Ventes de biens et services"],
  ["1421", "Sales by market establishments", "مبيعات المنشآت السوقية", "Ventes des établissements marchands"],
  ["1422", "Administrative fees", "الرسوم الإدارية", "Droits administratifs"],
  ["1423", "Incidental sales by nonmarket establishments", "المبيعات العرضية للمنشآت غير السوقية", "Ventes résiduelles des établissements non marchands"],
  ["143", "Fines, penalties, and forfeits", "الغرامات والجزاءات والمصادرات", "Amendes, pénalités et confiscations"],
  ["144", "Transfers not elsewhere classified", "تحويلات غير مصنفة في موضع آخر", "Transferts non classés ailleurs"],
  ["145", "Premiums, fees, and claims related to nonlife insurance and standardized guarantee schemes", "أقساط ورسوم ومطالبات التأمين على غير الحياة وخطط الضمانات الموحدة", "Primes, frais et indemnités liés à l’assurance dommages et aux systèmes de garanties standard"],
  ["2", "Expense", "المصروفات", "Charges"],
  ["21", "Compensation of employees", "تعويضات العاملين", "Rémunération des salariés"],
  ["211", "Wages and salaries", "الأجور والرواتب", "Salaires et traitements"],
  ["2111", "Wages and salaries in cash", "الأجور والرواتب النقدية", "Salaires et traitements en espèces"],
  ["2112", "Wages and salaries in kind", "الأجور والرواتب العينية", "Salaires et traitements en nature"],
  ["212", "Employers' social contributions", "المساهمات الاجتماعية لأصحاب العمل", "Cotisations sociales des employeurs"],
  ["2121", "Actual social contributions", "مساهمات اجتماعية فعلية", "Cotisations sociales effectives"],
  ["2122", "Imputed social contributions", "مساهمات اجتماعية محتسبة", "Cotisations sociales imputées"],
  ["22", "Use of goods and services", "استخدام السلع والخدمات", "Utilisation de biens et services"],
  ["23", "Consumption of fixed capital", "استهلاك رأس المال الثابت", "Consommation de capital fixe"],
  ["24", "Interest", "الفائدة", "Intérêts"],
  ["241", "To nonresidents", "لغير المقيمين", "Aux non-résidents"],
  ["242", "To residents other than general government", "للمقيمين بخلاف الحكومة العامة", "Aux résidents autres que les administrations publiques"],
  ["243", "To other general government units", "لوحدات حكومية عامة أخرى", "Aux autres unités d’administration publique"],
  ["25", "Subsidies", "الإعانات", "Subventions"],
  ["251", "To public corporations", "للشركات العامة", "Aux sociétés publiques"],
  ["252", "To private enterprises", "للمؤسسات الخاصة", "Aux entreprises privées"],
  ["253", "To other sectors", "لقطاعات أخرى", "Aux autres secteurs"],
  ["26", "Grants", "المنح", "Dons"],
  ["261", "To foreign governments", "لحكومات أجنبية", "Aux gouvernements étrangers"],
  ["262", "To international organizations", "لمنظمات دولية", "Aux organisations internationales"],
  ["263", "To other general government units", "لوحدات حكومية عامة أخرى", "Aux autres unités d’administration publique"],
  ["27", "Social benefits", "المنافع الاجتماعية", "Prestations sociales"],
  ["271", "Social security benefits", "منافع الضمان الاجتماعي", "Prestations de sécurité sociale"],
  ["272", "Social assistance benefits", "منافع المساعدة الاجتماعية", "Prestations d’assistance sociale"],
  ["273", "Employment-related social benefits", "المنافع الاجتماعية المرتبطة بالعمل", "Prestations sociales liées à l’emploi"],
  ["28", "Other expense", "مصروفات أخرى", "Autres charges"],
  ["281", "Property expense other than interest", "مصروفات الملكية بخلاف الفائدة", "Charges de propriété autres que les intérêts"],
  ["282", "Miscellaneous other expense", "مصروفات أخرى متنوعة", "Autres charges diverses"],
  ["31", "Net acquisition of nonfinancial assets", "صافي حيازة الأصول غير المالية", "Acquisitions nettes d’actifs non financiers"],
  ["311", "Fixed assets", "الأصول الثابتة", "Actifs fixes"],
  ["3111", "Buildings and structures", "المباني والإنشاءات", "Bâtiments et ouvrages de génie civil"],
  ["3112", "Machinery and equipment", "الآلات والمعدات", "Machines et équipements"],
  ["3113", "Other fixed assets", "أصول ثابتة أخرى", "Autres actifs fixes"],
  ["3114", "Weapons systems", "منظومات الأسلحة", "Systèmes d’armes"],
  ["312", "Inventories", "المخزونات", "Stocks"],
  ["313", "Valuables", "النفائس", "Objets de valeur"],
  ["314", "Nonproduced assets", "الأصول غير المنتَجة", "Actifs non produits"],
  ["3141", "Land", "الأراضي", "Terrains"],
  ["32", "Net acquisition of financial assets", "صافي حيازة الأصول المالية", "Acquisitions nettes d’actifs financiers"],
  ["321", "Domestic", "محلية", "Intérieures"],
  ["322", "Foreign", "خارجية", "Extérieures"],
  ["33", "Net incurrence of liabilities", "صافي تحمّل الخصوم", "Accroissement net des passifs"],
  ["331", "Domestic", "محلية", "Intérieurs"],
  ["332", "Foreign", "خارجية", "Extérieurs"],
];

const COFOG: Row[] = [
  ["01", "General public services", "الخدمات العمومية العامة", "Services généraux des administrations publiques"],
  ["01.1", "Executive and legislative organs, financial and fiscal affairs, external affairs", "الأجهزة التنفيذية والتشريعية والشؤون المالية والضريبية والشؤون الخارجية", "Organes exécutifs et législatifs, affaires financières et fiscales, affaires étrangères"],
  ["01.2", "Foreign economic aid", "المعونة الاقتصادية الخارجية", "Aide économique extérieure"],
  ["01.3", "General services", "الخدمات العامة", "Services généraux"],
  ["01.4", "Basic research", "البحوث الأساسية", "Recherche fondamentale"],
  ["01.5", "R&D General public services", "البحث والتطوير – الخدمات العمومية العامة", "R-D concernant des services généraux des administrations publiques"],
  ["01.6", "General public services n.e.c.", "خدمات عمومية عامة غير مصنفة في موضع آخر", "Services généraux des administrations publiques n.c.a."],
  ["01.7", "Public debt transactions", "معاملات الدين العام", "Opérations concernant la dette publique"],
  ["01.8", "Transfers of a general character between different levels of government", "التحويلات ذات الطابع العام بين مستويات الحكومة", "Transferts de caractère général entre administrations publiques"],
  ["02", "Defence", "الدفاع", "Défense"],
  ["02.1", "Military defence", "الدفاع العسكري", "Défense militaire"],
  ["02.2", "Civil defence", "الدفاع المدني", "Défense civile"],
  ["02.3", "Foreign military aid", "المعونة العسكرية الخارجية", "Aide militaire à des pays étrangers"],
  ["02.4", "R&D Defence", "البحث والتطوير – الدفاع", "R-D concernant la défense"],
  ["02.5", "Defence n.e.c.", "الدفاع غير المصنف في موضع آخر", "Défense n.c.a."],
  ["03", "Public order and safety", "النظام العام وشؤون السلامة العامة", "Ordre et sécurité publics"],
  ["03.1", "Police services", "خدمات الشرطة", "Services de police"],
  ["03.2", "Fire-protection services", "خدمات الحماية من الحرائق", "Services de protection civile"],
  ["03.3", "Law courts", "المحاكم", "Tribunaux"],
  ["03.4", "Prisons", "السجون", "Administration pénitentiaire"],
  ["03.5", "R&D Public order and safety", "البحث والتطوير – النظام العام والسلامة العامة", "R-D concernant l’ordre et la sécurité publics"],
  ["03.6", "Public order and safety n.e.c.", "النظام العام والسلامة العامة غير المصنفة في موضع آخر", "Ordre et sécurité publics n.c.a."],
  ["04", "Economic affairs", "الشؤون الاقتصادية", "Affaires économiques"],
  ["04.1", "General economic, commercial and labour affairs", "الشؤون الاقتصادية والتجارية وشؤون العمل العامة", "Tutelle de l’économie générale, des échanges et de l’emploi"],
  ["04.2", "Agriculture, forestry, fishing and hunting", "الزراعة والحراجة وصيد الأسماك والصيد", "Agriculture, sylviculture, pêche et chasse"],
  ["04.3", "Fuel and energy", "الوقود والطاقة", "Combustibles et énergie"],
  ["04.4", "Mining, manufacturing and construction", "التعدين والصناعة التحويلية والتشييد", "Industries extractives et manufacturières, construction"],
  ["04.5", "Transport", "النقل", "Transports"],
  ["04.6", "Communication", "الاتصالات", "Communications"],
  ["04.7", "Other industries", "صناعات أخرى", "Autres branches d’activité"],
  ["04.8", "R&D Economic affairs", "البحث والتطوير – الشؤون الاقتصادية", "R-D concernant les affaires économiques"],
  ["04.9", "Economic affairs n.e.c.", "شؤون اقتصادية غير مصنفة في موضع آخر", "Affaires économiques n.c.a."],
  ["05", "Environmental protection", "حماية البيئة", "Protection de l’environnement"],
  ["05.1", "Waste management", "إدارة النفايات", "Gestion des déchets"],
  ["05.2", "Waste water management", "إدارة المياه المستعملة", "Gestion des eaux usées"],
  ["05.3", "Pollution abatement", "مكافحة التلوث", "Lutte contre la pollution"],
  ["05.4", "Protection of biodiversity and landscape", "حماية التنوع البيولوجي والمناظر الطبيعية", "Préservation de la diversité biologique et protection de la nature"],
  ["05.5", "R&D Environmental protection", "البحث والتطوير – حماية البيئة", "R-D dans le domaine de la protection de l’environnement"],
  ["05.6", "Environmental protection n.e.c.", "حماية البيئة غير المصنفة في موضع آخر", "Protection de l’environnement n.c.a."],
  ["06", "Housing and community amenities", "الإسكان ومرافق المجتمع", "Logements et équipements collectifs"],
  ["06.1", "Housing development", "تنمية الإسكان", "Logement"],
  ["06.2", "Community development", "تنمية المجتمع", "Équipements collectifs"],
  ["06.3", "Water supply", "إمدادات المياه", "Alimentation en eau"],
  ["06.4", "Street lighting", "إنارة الشوارع", "Éclairage public"],
  ["06.5", "R&D Housing and community amenities", "البحث والتطوير – الإسكان ومرافق المجتمع", "R-D dans le domaine du logement et des équipements collectifs"],
  ["06.6", "Housing and community amenities n.e.c.", "الإسكان ومرافق المجتمع غير المصنفة في موضع آخر", "Logements et équipements collectifs n.c.a."],
  ["07", "Health", "الصحة", "Santé"],
  ["07.1", "Medical products, appliances and equipment", "المنتجات والأجهزة والمعدات الطبية", "Produits, appareils et matériels médicaux"],
  ["07.2", "Outpatient services", "خدمات العيادات الخارجية", "Services ambulatoires"],
  ["07.3", "Hospital services", "خدمات المستشفيات", "Services hospitaliers"],
  ["07.4", "Public health services", "خدمات الصحة العامة", "Services de santé publique"],
  ["07.5", "R&D Health", "البحث والتطوير – الصحة", "R-D dans le domaine de la santé"],
  ["07.6", "Health n.e.c.", "الصحة غير المصنفة في موضع آخر", "Santé n.c.a."],
  ["08", "Recreation, culture and religion", "الترفيه والثقافة والدين", "Loisirs, culture et culte"],
  ["08.1", "Recreational and sporting services", "الخدمات الترفيهية والرياضية", "Services récréatifs et sportifs"],
  ["08.2", "Cultural services", "الخدمات الثقافية", "Services culturels"],
  ["08.3", "Broadcasting and publishing services", "خدمات البث والنشر", "Services de radiodiffusion, de télévision et d’édition"],
  ["08.4", "Religious and other community services", "الخدمات الدينية والخدمات المجتمعية الأخرى", "Culte et autres services communautaires"],
  ["08.5", "R&D Recreation, culture and religion", "البحث والتطوير – الترفيه والثقافة والدين", "R-D dans le domaine des loisirs, de la culture et du culte"],
  ["08.6", "Recreation, culture and religion n.e.c.", "الترفيه والثقافة والدين غير المصنفة في موضع آخر", "Loisirs, culture et culte n.c.a."],
  ["09", "Education", "التعليم", "Enseignement"],
  ["09.1", "Pre-primary and primary education", "التعليم قبل الابتدائي والابتدائي", "Enseignement préélémentaire et primaire"],
  ["09.2", "Secondary education", "التعليم الثانوي", "Enseignement secondaire"],
  ["09.3", "Post-secondary non-tertiary education", "التعليم ما بعد الثانوي غير العالي", "Enseignement postsecondaire non supérieur"],
  ["09.4", "Tertiary education", "التعليم العالي", "Enseignement supérieur"],
  ["09.5", "Education not definable by level", "التعليم غير المحدد المستوى", "Enseignement non défini par niveau"],
  ["09.6", "Subsidiary services to education", "الخدمات المساعدة للتعليم", "Services annexes à l’enseignement"],
  ["09.7", "R&D Education", "البحث والتطوير – التعليم", "R-D dans le domaine de l’enseignement"],
  ["09.8", "Education n.e.c.", "التعليم غير المصنف في موضع آخر", "Enseignement n.c.a."],
  ["10", "Social protection", "الحماية الاجتماعية", "Protection sociale"],
  ["10.1", "Sickness and disability", "المرض والعجز", "Maladie et invalidité"],
  ["10.2", "Old age", "الشيخوخة", "Vieillesse"],
  ["10.3", "Survivors", "الورثة", "Survivants"],
  ["10.4", "Family and children", "الأسرة والأطفال", "Famille et enfants"],
  ["10.5", "Unemployment", "البطالة", "Chômage"],
  ["10.6", "Housing", "الإسكان", "Logement"],
  ["10.7", "Social exclusion n.e.c.", "الإقصاء الاجتماعي غير المصنف في موضع آخر", "Exclusion sociale n.c.a."],
  ["10.8", "R&D Social protection", "البحث والتطوير – الحماية الاجتماعية", "R-D dans le domaine de la protection sociale"],
  ["10.9", "Social protection n.e.c.", "الحماية الاجتماعية غير المصنفة في موضع آخر", "Protection sociale n.c.a."],
];

export const GFS_ECON: GfsCode[] = ECON.map(([code, en, ar, fr]) => ({ code, kind: kindOf(code), en, ar, fr }));
// GFSM 2014 writes COFOG with a leading 7: division 07 is 707, group 07.3 is 7073
export const COFOG_CODES = COFOG.map(([code, en, ar, fr]) => ({ code, en, ar, fr, gfs: "7" + code.replace(".", "") }));
const ECON_BY = new Map(GFS_ECON.map(c => [c.code, c]));
const COFOG_BY = new Map(COFOG_CODES.map(c => [c.code, c]));

export const gfsCode = (code: string) => ECON_BY.get(code);
export const cofogCode = (code: string) => COFOG_BY.get(code);

/** The chain of codes from the top: 2111 → [2, 21, 211, 2111]. */
export function gfsAncestors(code: string): string[] {
  const out: string[] = [];
  for (let n = 1; n <= code.length; n++) if (ECON_BY.has(code.slice(0, n))) out.push(code.slice(0, n));
  return out;
}

/** Which GFS codes a national code of each scheme may map to. */
export function validTarget(scheme: "EXPENSE" | "REVENUE" | "FUNCTION", code: string): boolean {
  if (scheme === "FUNCTION") return COFOG_BY.has(code) && code.includes(".");
  const c = ECON_BY.get(code);
  if (!c) return false;
  return scheme === "REVENUE" ? c.kind === "revenue" && code !== "1" : (c.kind === "expense" || c.kind === "nfa") && code !== "2";
}

/**
 * The COFOG group of a national functional code when the country's codes already follow
 * COFOG classes (four digits, as in the Syria pack: 0731 = class 07.3.1, so group 07.3).
 */
export function cofogFromNational(functional: string): string | null {
  const m = /^(0[1-9]|10)(\d)\d?$/.exec(functional ?? "");
  if (!m) return null;
  const g = `${m[1]}.${m[2]}`;
  return COFOG_BY.has(g) ? g : null;
}
