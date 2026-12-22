/**
 * Stage 3 seed (FP 1): the classification code register, planning dimensions with KPIs, mission
 * statements, and – in a demonstration – a second education directorate, a school complex under the
 * Aleppo directorate (an agency for sub-sub-warrants), and the Ministry of Education working in three
 * tiers of release. SAMPLE values throughout, to replace with the Ministry's.
 */
type Row = [string, string, string, string];

/** SAMPLE descriptions; the codes follow the national chart used in the demonstration. */
const ECONOMIC: Row[] = [
  ["2111", "Salaries and wages", "الرواتب والأجور", "Traitements et salaires"],
  ["2121", "Employer social contributions", "اشتراكات أرباب العمل الاجتماعية", "Cotisations sociales employeur"],
  ["2211", "Office and school supplies", "اللوازم المكتبية والمدرسية", "Fournitures de bureau et scolaires"],
  ["2212", "Teaching materials", "المواد التعليمية", "Matériel pédagogique"],
  ["2221", "Medicines and medical supplies", "الأدوية والمستلزمات الطبية", "Médicaments et fournitures médicales"],
  ["2224", "Vaccines", "اللقاحات", "Vaccins"],
  ["2231", "Maintenance of equipment", "صيانة التجهيزات", "Entretien du matériel"],
  ["2241", "Utilities", "المرافق العامة (كهرباء ومياه)", "Services publics (eau, électricité)"],
  ["2411", "Interest on external debt", "فوائد الدين الخارجي", "Intérêts de la dette extérieure"],
  ["2412", "Interest on domestic debt", "فوائد الدين الداخلي", "Intérêts de la dette intérieure"],
  ["2731", "Civil service pensions", "معاشات التقاعد المدنية", "Pensions de la fonction publique"],
  ["2821", "Commitment and other debt fees", "عمولات الالتزام ورسوم الدين الأخرى", "Commissions d’engagement et autres frais de dette"],
  ["2822", "Calls on government guarantees", "الكفالات الحكومية المستحقة", "Appels de garanties de l’État"],
  ["3112", "Buildings and works", "الأبنية والأشغال", "Bâtiments et travaux"],
  ["3121", "Machinery and equipment", "الآلات والتجهيزات", "Machines et équipements"],
  ["3214", "Loans to public enterprises", "قروض للمؤسسات العامة", "Prêts aux entreprises publiques"],
  ["3314", "Repayment of domestic debt (principal)", "سداد أصل الدين الداخلي", "Remboursement du principal de la dette intérieure"],
  ["3324", "Repayment of external loans (principal)", "سداد أصل القروض الخارجية", "Remboursement du principal des prêts extérieurs"],
];
const FUNCTIONAL: Row[] = [
  ["0170", "Transactions related to public debt", "معاملات الدين العام", "Opérations concernant la dette publique"],
  ["0411", "General economic and commercial affairs", "الشؤون الاقتصادية والتجارية العامة", "Affaires économiques et commerciales générales"],
  ["0731", "General hospital services", "خدمات المستشفيات العامة", "Services hospitaliers généraux"],
  ["0912", "Primary education", "التعليم الأساسي", "Enseignement primaire"],
  ["1020", "Old age", "الشيخوخة", "Vieillesse"],
];
const PROGRAMME: Row[] = [
  ["P07", "Hospital and preventive health services", "خدمات المستشفيات والصحة الوقائية", "Services hospitaliers et de santé préventive"],
  ["P12", "Basic education", "التعليم الأساسي", "Éducation de base"],
  ["P20", "Public debt and pensions", "الدين العام والمعاشات", "Dette publique et pensions"],
];
const FUND: Row[] = [
  ["01", "General budget", "الموازنة العامة", "Budget général"],
  ["DON", "Donor-financed (grants)", "ممول من المانحين (منح)", "Financé par les bailleurs (dons)"],
];

export async function seedBudgetStage3(c: any, year: number, demo: boolean) {
  for (const [segment, rows] of [["FUND", FUND], ["ECONOMIC", ECONOMIC], ["FUNCTIONAL", FUNCTIONAL], ["PROGRAMME", PROGRAMME]] as [string, Row[]][])
    for (const [code, en, ar, fr] of rows)
      await c.query("INSERT INTO bc_codes (segment, code, name_en, name_ar, name_fr, updated_by) VALUES ($1,$2,$3,$4,$5,'seed') ON CONFLICT DO NOTHING", [segment, code, en, ar, fr]);
  // every code a budget line already uses is in the register
  for (const [segment, col] of [["FUND", "fund"], ["ECONOMIC", "economic"], ["FUNCTIONAL", "functional"], ["PROGRAMME", "programme"]])
    await c.query(`INSERT INTO bc_codes (segment, code, name_en, name_ar, name_fr, updated_by)
                   SELECT DISTINCT ON (${col}) $1, ${col}, name_en, name_ar, name_fr, 'seed' FROM budget_lines ORDER BY ${col}, id ON CONFLICT DO NOTHING`, [segment]);
  await c.query("INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ('EXPENSE','2212','22',$1,'Sample: teaching materials','seed') ON CONFLICT DO NOTHING", [`${year - 1}-01-01`]);
  await c.query("INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ('EXPENSE','2241','22',$1,'Sample: utilities','seed') ON CONFLICT DO NOTHING", [`${year - 1}-01-01`]);
  if (!demo) return;

  // planning dimensions (SAMPLE): NDP pillars > MTSS themes > programmes > projects > components > activities
  const el = async (kind: string, code: string, parent: number | null, ministry: string | null, en: string, ar: string, fr: string, obj?: [string, string, string]) =>
    (await c.query(`INSERT INTO plan_elements (kind, code, parent_id, ministry_id, name_en, name_ar, name_fr, objective_en, objective_ar, objective_fr, start_year, end_year, updated_by)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'seed') RETURNING id`,
      [kind, code, parent, ministry, en, ar, fr, obj?.[0] ?? null, obj?.[1] ?? null, obj?.[2] ?? null, year, year + 2])).rows[0].id;
  const p1 = await el("PILLAR", "NDP-1", null, null, "Human capital", "رأس المال البشري", "Capital humain");
  const p2 = await el("PILLAR", "NDP-2", null, null, "Sound public finances", "مالية عامة سليمة", "Finances publiques saines");
  const tH = await el("THEME", "MTSS-H", p1, null, "Access to quality health care", "الوصول إلى رعاية صحية جيدة", "Accès à des soins de qualité");
  const tE = await el("THEME", "MTSS-E", p1, null, "Every child in school", "كل طفل في المدرسة", "Chaque enfant à l’école");
  const tF = await el("THEME", "MTSS-F", p2, null, "Sustainable debt and pensions", "دين ومعاشات مستدامة", "Dette et pensions soutenables");
  const pH = await el("PROGRAMME", "P07", tH, "MIN-0203", "Hospital and preventive health services", "خدمات المستشفيات والصحة الوقائية", "Services hospitaliers et de santé préventive",
    ["Reduce preventable deaths by keeping hospitals supplied and equipped and children vaccinated", "خفض الوفيات التي يمكن تجنبها بتزويد المستشفيات وتجهيزها وتلقيح الأطفال", "Réduire les décès évitables en approvisionnant et équipant les hôpitaux et en vaccinant les enfants"]);
  const pE = await el("PROGRAMME", "P12", tE, "MIN-0410", "Basic education", "التعليم الأساسي", "Éducation de base",
    ["Bring every child back to a safe, equipped classroom", "إعادة كل طفل إلى صف آمن ومجهز", "Ramener chaque enfant dans une classe sûre et équipée"]);
  await el("PROGRAMME", "P20", tF, "MOF", "Public debt and pensions", "الدين العام والمعاشات", "Dette publique et pensions",
    ["Service debt and pensions on time, within the ceilings", "خدمة الدين والمعاشات في مواعيدها ضمن السقوف", "Assurer le service de la dette et des pensions à temps, dans les plafonds"]);
  const prjH = await el("PROJECT", "PRJ-H1", pH, "MIN-0203", "Hospital supply and equipment", "تزويد المستشفيات وتجهيزها", "Approvisionnement et équipement des hôpitaux");
  const cH1 = await el("COMPONENT", "CMP-H1.1", prjH, "MIN-0203", "Medicines and maintenance", "الأدوية والصيانة", "Médicaments et maintenance");
  const cH2 = await el("COMPONENT", "CMP-H1.2", prjH, "MIN-0203", "Equipment renewal", "تجديد التجهيزات", "Renouvellement des équipements");
  const aMed = await el("ACTIVITY", "ACT-H1.1.1", cH1, "MIN-0203", "Supply medicines to Damascus hospitals", "تزويد مستشفيات دمشق بالأدوية", "Approvisionner les hôpitaux de Damas en médicaments");
  const aMnt = await el("ACTIVITY", "ACT-H1.1.2", cH1, "MIN-0203", "Maintain imaging and laboratory equipment", "صيانة أجهزة التصوير والمخابر", "Entretenir l’imagerie et les laboratoires");
  const aEq = await el("ACTIVITY", "ACT-H1.2.1", cH2, "MIN-0203", "Replace intensive-care equipment", "استبدال تجهيزات العناية المركزة", "Remplacer les équipements de soins intensifs");
  const prjE = await el("PROJECT", "PRJ-E1", pE, "MIN-0410", "Back to school", "العودة إلى المدرسة", "Retour à l’école");
  const cE1 = await el("COMPONENT", "CMP-E1.1", prjE, "MIN-0410", "Classrooms and materials", "الصفوف والمواد", "Classes et matériel");
  const aSup = await el("ACTIVITY", "ACT-E1.1.1", cE1, "MIN-0410", "School supplies and teaching materials", "اللوازم المدرسية والمواد التعليمية", "Fournitures et matériel pédagogique");
  const aReh = await el("ACTIVITY", "ACT-E1.1.2", cE1, "MIN-0410", "Rehabilitate damaged schools", "إعادة تأهيل المدارس المتضررة", "Réhabiliter les écoles endommagées");
  for (const [line, act] of [["0203-01-2221", aMed], ["0203-01-2231", aMnt], ["0203-01-3121", aEq], ["0410-05-2211", aSup], ["0410-05-3112", aReh]] as [string, number][])
    await c.query("UPDATE budget_lines SET activity_id = $2 WHERE id = $1", [line, act]);
  const kpi = async (element: number, code: string, en: string, ar: string, fr: string, unit: string, baseline: number, target: number, actualPrev: number | null) => {
    const id = (await c.query("INSERT INTO plan_kpis (element_id, code, name_en, name_ar, name_fr, unit, baseline, baseline_year) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [element, code, en, ar, fr, unit, baseline, year - 2])).rows[0].id;
    await c.query("INSERT INTO plan_kpi_values (kpi_id, year, target, updated_by) VALUES ($1,$2,$3,'seed')", [id, year, target]);
    await c.query("INSERT INTO plan_kpi_values (kpi_id, year, target, updated_by) VALUES ($1,$2,$3,'seed')", [id, year + 1, target + (target - baseline) / 2]);
    if (actualPrev !== null) await c.query("INSERT INTO plan_kpi_values (kpi_id, year, actual, updated_by) VALUES ($1,$2,$3,'seed')", [id, year - 1, actualPrev]);
  };
  await kpi(pH, "KPI-P07-01", "Hospital beds with essential medicines in stock", "أسرّة المستشفيات المتوفرة فيها الأدوية الأساسية", "Lits d’hôpital disposant des médicaments essentiels", "%", 62, 80, 68);
  await kpi(pH, "KPI-P07-02", "Imaging and laboratory equipment in working order", "أجهزة التصوير والمخابر العاملة", "Équipements d’imagerie et de laboratoire en état de marche", "%", 55, 75, 61);
  await kpi(pE, "KPI-P12-01", "Net enrolment rate, basic education", "معدل الالتحاق الصافي بالتعليم الأساسي", "Taux net de scolarisation, éducation de base", "%", 74, 82, 77);
  await kpi(pE, "KPI-P12-02", "Classrooms rehabilitated", "الصفوف المعاد تأهيلها", "Salles de classe réhabilitées", "classrooms", 0, 420, 180);
  for (const [org, en, ar, fr] of [
    ["MIN-0203", "Protect and improve the health of everyone living in Syria through accessible public hospitals and preventive care.", "حماية صحة جميع المقيمين في سوريا وتحسينها عبر مستشفيات عامة متاحة ورعاية وقائية.", "Protéger et améliorer la santé de toute la population en Syrie par des hôpitaux publics accessibles et la prévention."],
    ["MIN-0410", "Give every child a place in a safe school and the materials to learn.", "تأمين مقعد لكل طفل في مدرسة آمنة مع المواد اللازمة للتعلّم.", "Offrir à chaque enfant une place dans une école sûre et le matériel pour apprendre."],
    ["MOF", "Manage public money, debt and pensions transparently and within the law.", "إدارة المال العام والدين والمعاشات بشفافية ووفق القانون.", "Gérer les deniers publics, la dette et les pensions avec transparence et dans le respect de la loi."]])
    await c.query("INSERT INTO org_missions (org_id, year, mission_en, mission_ar, mission_fr, updated_by) VALUES ($1,$2,$3,$4,$5,'seed')", [org, year, en, ar, fr]);

  // three tiers of release at the Ministry of Education (SAMPLE): a second directorate and a school complex (agency)
  await c.query(`INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr) VALUES
    ('SU-0410-06','SPENDING_UNIT','MIN-0410','DAM','Damascus Education Directorate','مديرية تربية دمشق','Direction de l’éducation de Damas'),
    ('SU-0410-05-01','SPENDING_UNIT','SU-0410-05','ALE','Aleppo East School Complex (agency)','مجمع مدارس حلب الشرقية (جهة تابعة)','Complexe scolaire d’Alep-Est (organisme)')`);
  await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ('FUNDS_RELEASE_TIERS','MIN-0410','{\"tiers\":3}',$1,'SAMPLE: Treasury warrants, ministry sub-warrants, unit sub-sub-warrants','seed')", [`${year}-01-01`]);
  for (const [id, unit, eco, en, ar, fr, amt] of [
    ["0410-05-2212", "SU-0410-05", "2212", "Teaching materials – Aleppo", "مواد تعليمية – حلب", "Matériel pédagogique – Alep", 4_000_000],
    ["0410-06-2212", "SU-0410-06", "2212", "Teaching materials – Damascus", "مواد تعليمية – دمشق", "Matériel pédagogique – Damas", 3_000_000],
    ["0410-06-2241", "SU-0410-06", "2241", "School utilities – Damascus", "مرافق المدارس – دمشق", "Services publics des écoles – Damas", 1_200_000],
  ] as [string, string, string, string, string, string, number][])
    await c.query(`INSERT INTO budget_lines (id, ministry_id, spending_unit_id, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, year, fund, currency, released, warranted, activity_id)
                   VALUES ($1,'MIN-0410',$2,$3,'0912','P12',$4,$5,$6,$7,$7,$8,'01','SYP',0,0,$9)`, [id, unit, eco, en, ar, fr, amt, year, aSup]);
  // the Aleppo directorate's forecast for its teaching materials (SAMPLE)
  for (let m = 1; m <= 12; m++)
    await c.query("INSERT INTO expenditure_forecasts (budget_line_id, month, amount, updated_by) VALUES ('0410-05-2212', $1, $2, 'seed')", [m, [500_000, 500_000, 400_000, 300_000, 200_000, 200_000, 200_000, 600_000, 500_000, 300_000, 200_000, 100_000][m - 1]]);
}
