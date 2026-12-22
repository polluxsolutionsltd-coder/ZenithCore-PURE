/**
 * Stage 5 seed (FP 4): rules for accounts payable everywhere; in a demonstration also SAMPLE data –
 * an Item Master on UNSPSC codes with indicative prices, vendor details for the enquiry, a supplier
 * portal account, a cheque register, bank branches for cash advices, and last year's records: a
 * contract not complete at the end of the year (to re-register) and a paid invoice (to move off line).
 */
type Q = { query: (sql: string, vals?: any[]) => Promise<{ rows: any[] }> };

/** SAMPLE items. Codes are UNSPSC commodity codes as understood for the demonstration; check them against the UNSPSC edition MoF adopts. */
const ITEMS: [string, string, string, string, string, string, number][] = [
  ["14111507", "Printer or copier paper (A4, ream)", "ورق طباعة وتصوير (A4، رزمة)", "Papier pour imprimante ou copieur (A4, rame)", "ream", "2211", 65_000],
  ["44103103", "Toner cartridge for laser printers", "خرطوشة حبر لطابعات الليزر", "Cartouche de toner pour imprimantes laser", "each", "2211", 450_000],
  ["44121706", "Wooden pencils (box of 12)", "أقلام رصاص خشبية (علبة 12)", "Crayons en bois (boîte de 12)", "box", "2211", 18_000],
  ["43211503", "Notebook computer", "حاسوب محمول", "Ordinateur portable", "each", "3121", 9_500_000],
  ["43211507", "Desktop computer", "حاسوب مكتبي", "Ordinateur de bureau", "each", "3121", 7_200_000],
  ["15101505", "Diesel fuel", "وقود ديزل (مازوت)", "Gazole", "litre", "2241", 12_000],
  ["42132203", "Medical examination gloves (box of 100)", "قفازات فحص طبي (علبة 100)", "Gants d’examen médical (boîte de 100)", "box", "2221", 30_000],
  ["50202301", "Bottled drinking water (1.5 l)", "مياه شرب معبأة (1.5 ل)", "Eau potable en bouteille (1,5 l)", "bottle", "2211", 4_000],
];

export async function seedExpenditureStage5(c: Q, year: number, demo: boolean) {
  // payments from donor funds count as extra-budgetary in the payment analysis; invoices stay on line one year
  await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ('EXTRA_BUDGETARY_FUNDS', NULL, $1, $2, 'Funds analysed as extra-budgetary (FP 4.5.12)', 'seed')",
    [JSON.stringify({ funds: ["DON"] }), `${year - 1}-01-01`]);
  await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ('EXPENDITURE_ONLINE_YEARS', NULL, $1, $2, 'Years of invoices kept on line before they can be moved to the archive (FP 4.6.2)', 'seed')",
    [JSON.stringify({ years: 1 }), `${year - 1}-01-01`]);
  if (!demo) return;
  const by = async (u: string) => (await c.query("SELECT id FROM users WHERE username = $1", [u])).rows[0].id as number;
  const budget = await by("budget.mof");
  for (const [code, en, ar, fr, unit, eco, price] of ITEMS) {
    await c.query("INSERT INTO item_master (code, name_en, name_ar, name_fr, unit, economic, indicative_price, price_set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [code, en, ar, fr, unit, eco, price, budget]);
    await c.query("INSERT INTO item_price_history (code, price, set_by, reason) VALUES ($1,$2,$3,'SAMPLE indicative price')", [code, price, budget]);
  }
  // vendor details searched by the enquiry (SAMPLE)
  const details: [number, string, string, string, string][] = [
    [1, "AL-SHAM MED", "CR-DAM-2014-11872", "Baramkeh, Damascus (SAMPLE)", "+963 944 100 201"],
    [2, "BARADA EQ", "CR-DAM-2009-07731", "Mezzeh Highway, Damascus (SAMPLE)", "+963 933 200 302"],
    [3, "ORONTES HC", "CR-HMS-2016-02291", "Al-Hamra Street, Homs (SAMPLE)", "+963 955 300 403"],
    [4, "QASIOUN ENG", "CR-DAM-2011-05510", "Kafr Sousa, Damascus (SAMPLE)", "+963 988 400 504"],
  ];
  for (const [id, short, reg, addr, mob] of details) await c.query("UPDATE suppliers SET short_name = $2, registration_no = $3, address = $4, mobile = $5 WHERE id = $1", [id, short, reg, addr, mob]);
  // the supplier portal: an organisation for outside users and one supplier's account
  await c.query("INSERT INTO orgs (id, kind, parent_id, governorate, name_en, name_ar, name_fr) VALUES ('EXT-SUPPLIERS','EXTERNAL',NULL,NULL,'Suppliers (claims portal)','الموردون (بوابة المطالبات)','Fournisseurs (portail des réclamations)')");
  const hash = (await c.query("SELECT password_hash FROM users WHERE username = 'su.health'")).rows[0].password_hash;
  await c.query(`INSERT INTO users (username, role, org_id, full_name_en, full_name_ar, password_hash, supplier_id, user_group)
                 VALUES ('sup.alsham','SUPPLIER','EXT-SUPPLIERS','Hadi Barakat (Al-Sham Medical Supplies)','هادي بركات (الشام للمستلزمات الطبية)',$1,1,'SUPPLIERS')`, [hash]);
  // cheque numbers for the year on the main TSA account, from a starting number (SAMPLE)
  await c.query("INSERT INTO cheque_registers (bank_account, year, first_no, next_no, bank_code, created_by) VALUES ('SY-CBS-TSA-0001',$1,700001,700001,'CBS',$2)", [year, await by("treasury.hq")]);
  // bank branches for cash released to remote units: some links are not reliable (SAMPLE)
  const branches: [string, string, string, string, boolean][] = [
    ["CBS-DAM-01", "Central Bank of Syria", "Al-Sabaa Bahrat Square, Damascus (SAMPLE)", "DAM", true],
    ["CBS-ALE-01", "Central Bank of Syria", "Aleppo branch (SAMPLE address)", "ALE", true],
    ["CBOS-DEZ-03", "Commercial Bank of Syria", "Deir ez-Zor branch (SAMPLE address)", "DEZ", false],
    ["CBOS-HAS-02", "Commercial Bank of Syria", "Al-Hasakah branch (SAMPLE address)", "HAS", false],
  ];
  for (const b of branches) await c.query("INSERT INTO bank_branches (code, bank_name, address, governorate, link_reliable) VALUES ($1,$2,$3,$4,$5)", b);

  // ---- last year: a contract not complete at the end of the year, and a paid invoice (SAMPLE) ----
  const prev = year - 1, su = await by("su.health"), proc = await by("proc.health"), hq = await by("treasury.hq");
  const sup = (await c.query("SELECT id, name, iban FROM suppliers WHERE id = 2")).rows[0];
  const sup3 = (await c.query("SELECT id, name, iban FROM suppliers WHERE id = 3")).rows[0];
  await c.query(`INSERT INTO budget_lines (id, ministry_id, spending_unit_id, economic, functional, programme, name_en, name_ar, name_fr, allotment, original_allotment, year, fund)
                 VALUES ($1,'MIN-0203','SU-0203-01','2231','0731','P07','Maintenance of medical equipment','صيانة التجهيزات الطبية','Entretien du matériel médical',5000000,5000000,$2,'01')`,
    [`${prev}-0203-01-2231`, prev]);
  const at = (m: number, d: number) => `${prev}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T09:00:00Z`;
  const k = (await c.query(
    `INSERT INTO commitments (ref, year, budget_line_id, spending_unit_id, ministry_id, supplier_id, description, amount, currency, status, created_by, created_at)
     VALUES ($1,$2,$3,'SU-0203-01','MIN-0203',$4,'SAMPLE: maintenance of the imaging equipment of Al-Mujtahid hospital',3000000,'SYP','ACTIVE',$5,$6) RETURNING id`,
    [`CM-${prev}-900001`, prev, `${prev}-0203-01-2231`, sup.id, su, at(3, 10)])).rows[0].id;
  const ct = (await c.query(
    `INSERT INTO contracts (ref, commitment_id, supplier_id, ministry_id, spending_unit_id, title, kind, signed_on, start_date, end_date, original_amount, currency,
                           retention_pct, created_by, created_at, funding_type, total_value)
     VALUES ($1,$2,$3,'MIN-0203','SU-0203-01','SAMPLE: maintenance of the imaging equipment, Al-Mujtahid hospital','SERVICES',$4,$4,$5,3000000,'SYP',0,$6,$7,'YEARLY',3000000) RETURNING id`,
    [`CT-${prev}-900001`, k, sup.id, `${prev}-03-15`, `${prev}-12-31`, proc, at(3, 15)])).rows[0].id;
  await c.query("INSERT INTO contract_years (contract_id, year, amount) VALUES ($1,$2,3000000)", [ct, prev]);
  const m1 = (await c.query(`INSERT INTO contract_milestones (contract_id, seq, description, due_date, amount, status, accepted_on, accepted_by, acceptance_note)
                             VALUES ($1,1,'Preventive maintenance, first half',$2,1000000,'ACCEPTED',$2,$3,'Service reports checked') RETURNING id`, [ct, `${prev}-06-30`, su])).rows[0].id;
  await c.query("INSERT INTO contract_milestones (contract_id, seq, description, due_date, amount) VALUES ($1,2,'Preventive and corrective maintenance, second half',$2,2000000)", [ct, `${prev}-12-15`]);
  const doc = async (ref: string, line: string, s: any, desc: string, amount: number, when: string, commitment: number | null) => (await c.query(
    `INSERT INTO documents (ref, spending_unit_id, ministry_id, rto_id, budget_line_id, supplier_name, supplier_iban, description, amount, status, created_by, created_at, updated_at, commitment_id)
     VALUES ($1,'SU-0203-01','MIN-0203','RTO-DAM',$2,$3,$4,$5,$6,'AUTHORISED',$7,$8,$8,$9) RETURNING id`, [ref, line, s.name, s.iban, desc, amount, su, when, commitment])).rows[0].id;
  const po = async (ref: string, d: number, s: any, amount: number, when: string) => c.query(
    `INSERT INTO payment_orders (ref, document_id, amount, debit_account, via_tsa, beneficiary_name, beneficiary_iban, status, created_at, sent_at, settled_at, paid_at)
     VALUES ($1,$2,$3,'SY-CBS-TSA-0001',TRUE,$4,$5,'SETTLED',$6,$6,$6,$6)`, [ref, d, amount, s.name, s.iban, when]);
  const d1 = await doc(`PR-${prev}-900001`, `${prev}-0203-01-2231`, sup, `Contract CT-${prev}-900001 – milestone 1`, 1_000_000, at(7, 5), k);
  await po(`PO-${prev}-900001`, d1, sup, 1_000_000, at(7, 20));
  await c.query("INSERT INTO contract_payments (contract_id, kind, milestone_id, gross, net, document_id, created_by, created_at) VALUES ($1,'MILESTONE',$2,1000000,1000000,$3,$4,$5)", [ct, m1, d1, su, at(7, 5)]);
  // a general expense of last year, invoiced and paid: its invoice can be moved off line
  const k2 = (await c.query(
    `INSERT INTO commitments (ref, year, budget_line_id, spending_unit_id, ministry_id, supplier_id, description, amount, currency, status, created_by, created_at, claim_registered_at)
     VALUES ($1,$2,$3,'SU-0203-01','MIN-0203',$4,'SAMPLE: servicing of the sterilisers',850000,'SYP','CLOSED',$5,$6,$7) RETURNING id`,
    [`CM-${prev}-900002`, prev, `${prev}-0203-01-2231`, sup3.id, su, at(9, 1), at(10, 2)])).rows[0].id;
  const rq = (await c.query(
    `INSERT INTO requisitions (ref, kind, year, budget_line_id, spending_unit_id, ministry_id, supplier_id, description, amount, currency, status, commitment_id, created_by, created_at)
     VALUES ($1,'GENERAL',$2,$3,'SU-0203-01','MIN-0203',$4,'SAMPLE: servicing of the sterilisers',850000,'SYP','FUNDS_COMMITTED',$5,$6,$7) RETURNING id`,
    [`RQ-${prev}-900001`, prev, `${prev}-0203-01-2231`, sup3.id, k2, su, at(9, 1)])).rows[0].id;
  const d2 = await doc(`PR-${prev}-900002`, `${prev}-0203-01-2231`, sup3, "Invoice OHT-2291 – servicing of the sterilisers", 850_000, at(10, 2), k2);
  await po(`PO-${prev}-900002`, d2, sup3, 850_000, at(10, 15));
  const iv = (await c.query(
    `INSERT INTO invoices (ref, year, supplier_id, invoice_no, invoice_date, due_date, payment_method, commitment_id, requisition_id, spending_unit_id, amount, net, status, document_id, lodged_by, lodged_at, registered_by, registered_at)
     VALUES ($1,$2,$3,'OHT-2291',$4,$5,'EFT',$6,$7,'SU-0203-01',850000,850000,'REGISTERED',$8,$9,$10,$9,$10) RETURNING id`,
    [`INV-${prev}-900001`, prev, sup3.id, `${prev}-09-28`, `${prev}-10-28`, k2, rq, d2, su, at(10, 2)])).rows[0].id;
  await c.query("UPDATE documents SET invoice_id = $2 WHERE id = $1", [d2, iv]);
  void hq;
}
