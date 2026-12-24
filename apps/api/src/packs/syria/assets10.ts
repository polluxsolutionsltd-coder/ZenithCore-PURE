/**
 * Stage 10 seed (FP 9): asset templates the Ministry starts from; in a demonstration, the record details of
 * the SAMPLE assets (model, serial number, insurance, condition) and one memorandum asset.
 */
type Q = { query: (sql: string, vals?: any[]) => Promise<{ rows: any[] }> };

const TEMPLATES: [string, string, string, string, string, string, string, number | null, string, number | null, string | null, string | null][] = [
  // code, en, ar, fr, class, description, unit, life, method, rate, model, insurer
  ["AMBULANCE", "Ambulance", "سيارة إسعاف", "Ambulance", "VEHICLES", "Ambulance, 4x4", "EA", null, "RB", 30, null, "Syrian Insurance Company (SAMPLE)"],
  ["LAPTOP", "Laptop computer", "حاسوب محمول", "Ordinateur portable", "IT_EQUIP", "Laptop computer", "EA", null, "SL", null, null, null],
  ["HOSP-BED", "Hospital bed", "سرير مستشفى", "Lit d’hôpital", "MED_EQUIP", "Hospital bed, electric", "EA", 10, "SL", null, null, null],
  ["HERITAGE", "Heritage item (memorandum)", "مقتنى تراثي (حساب نظامي)", "Bien patrimonial (pour mémoire)", "BUILDINGS", "Heritage item", "EA", null, "SL", null, null, null],
];

export async function seedAssetsStage10(c: Q, demo: boolean) {
  for (const [code, en, ar, fr, cls, desc, unit, life, method, rate, model, insurer] of TEMPLATES)
    await c.query(`INSERT INTO asset_templates (code, name_en, name_ar, name_fr, class, description, unit, life_years, method, rb_rate, model, insurer, memorandum, updated_by)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8::int,$9,$10::numeric,$11::text,$12::text,$13,'seed')`, [code, en, ar, fr, cls, desc, unit, life, method, rate, model, insurer, code === "HERITAGE"]);
  if (!demo) return;
  const y = new Date().getFullYear();
  const details: [string, string, string, string, string | null, number | null][] = [
    ["X-ray unit, digital radiography", "Digital DR system (SAMPLE)", "DR-2024-00871", "GOOD", "Syrian Insurance Company (SAMPLE)", 9_000_000],
    ["Anaesthesia workstation", "Anaesthesia workstation (SAMPLE)", "AW-55-1093", "FAIR", null, null],
    ["Ambulance, 4x4", "4x4 ambulance (SAMPLE)", "VIN-SAMPLE-00031", "GOOD", "Syrian Insurance Company (SAMPLE)", 6_500_000],
    ["Primary health centre, Mezzeh", "", "", "GOOD", "Syrian Insurance Company (SAMPLE)", 55_000_000],
  ];
  for (const [desc, model, serial, cond, insurer, value] of details)
    await c.query(`UPDATE assets SET model = NULLIF($2,''), serial_no = NULLIF($3,''), condition = $4, insurer = $5::text, policy_no = CASE WHEN $5::text IS NULL THEN NULL ELSE 'POL-' || tag END,
                   insured_value = $6::numeric, insured_from = CASE WHEN $5::text IS NULL THEN NULL ELSE make_date($7::int, 1, 1) END, insured_to = CASE WHEN $5::text IS NULL THEN NULL ELSE make_date($7::int, 12, 31) END
                   WHERE description = $1`, [desc, model, serial, cond, insurer, value, y]);
}
