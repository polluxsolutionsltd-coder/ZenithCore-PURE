/**
 * Stage 6 seed (FP 5): cash management rules everywhere; in a demonstration also SAMPLE data – five years of
 * monthly cash actuals as if taken over from the legacy system (to train the forecasting model), this year's
 * expenditure plans for some lines, and revenue forecasts from the three sources.
 */
type Q = { query: (sql: string, vals?: any[]) => Promise<{ rows: any[] }> };

const CATEGORIES = {
  "11": { group: "TAX", name_en: "Taxes on international trade", name_ar: "الضرائب على التجارة الدولية", name_fr: "Impôts sur le commerce international" },
  "12": { group: "TAX", name_en: "Taxes on income and profits", name_ar: "الضرائب على الدخل والأرباح", name_fr: "Impôts sur le revenu et les bénéfices" },
  "13": { group: "GRANT", name_en: "Grants", name_ar: "المنح", name_fr: "Dons" },
  "14": { group: "NON_TAX", name_en: "Other revenue (property income, fees)", name_ar: "إيرادات أخرى (دخل الملكية، الرسوم)", name_fr: "Autres recettes (revenus de la propriété, redevances)" },
  "15": { group: "NON_TAX", name_en: "Municipal fees", name_ar: "الرسوم البلدية", name_fr: "Redevances municipales" },
  "16": { group: "CAPITAL", name_en: "Sales of non-financial assets", name_ar: "بيع الأصول غير المالية", name_fr: "Ventes d’actifs non financiers" },
  "99": { group: "NON_TAX", name_en: "Unclassified", name_ar: "غير مصنف", name_fr: "Non classé" },
};

export async function seedCashStage6(c: Q, year: number, demo: boolean) {
  const rule = (key: string, value: any, note: string) => c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ($1, NULL, $2, $3, $4, 'seed')",
    [key, JSON.stringify(value), `${year - 6}-01-01`, note]);
  await rule("OVERSEAS_ECONOMIC", { economic: ["2411", "2821", "3324"] }, "Classifications for overseas transactions, planned in foreign currency (FP 5.1.1)");
  await rule("FOREIGN_REVENUE_CODES", { codes: ["1321"] }, "Revenue classifications received from overseas, forecast in foreign currency (FP 5.1.3)");
  await rule("REVENUE_CATEGORIES", { categories: CATEGORIES }, "Revenue categories (first two digits) and their group for the receipts reports (FP 5.4)");
  await rule("CASH_RETENTION_YEARS", { years: 5 }, "Years of plans, forecasts, actuals and bank summaries kept (FP 5.3.5)");
  if (!demo) return;
  const by = async (u: string) => (await c.query("SELECT id FROM users WHERE username = $1", [u])).rows[0].id as number;

  // five past years of monthly cash, SAMPLE: salaries flat, goods and services rising towards the year end, capital late
  const base: Record<string, Record<string, number>> = {
    "MIN-0203": { "21": 2_400_000, "22": 1_100_000, "31": 900_000 },
    "MIN-0410": { "21": 3_100_000, "22": 800_000, "31": 700_000 },
    "MOF": { "24": 1_500_000, "27": 2_000_000, "33": 1_200_000 },
  };
  const season: Record<string, number[]> = {
    "21": [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.15],
    "22": [0.5, 0.7, 0.9, 1, 1, 1, 0.9, 0.8, 1.1, 1.2, 1.3, 1.6],
    "31": [0.1, 0.2, 0.4, 0.6, 0.8, 1, 1, 0.9, 1.2, 1.5, 1.8, 2.5],
    "24": [0.6, 0.6, 2.2, 0.6, 0.6, 1.4, 0.6, 0.6, 2.2, 0.6, 0.6, 1.4],
    "27": [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    "33": [0, 0, 3, 0, 0, 3, 0, 0, 3, 0, 0, 3],
  };
  for (let y = year - 5; y <= year - 1; y++) {
    const growth = Math.pow(1.11, y - (year - 5)); // about 11% a year in nominal terms
    for (const [m, cats] of Object.entries(base)) for (const [cat, b] of Object.entries(cats)) for (let i = 0; i < 12; i++) {
      const noise = 1 + (((y * 31 + i * 17 + cat.charCodeAt(1)) % 13) - 6) / 100; // ±6%, deterministic
      await c.query("INSERT INTO cash_history (year, ministry_id, category, month, cash) VALUES ($1,$2,$3,$4,$5)", [y, m, cat, i + 1, Math.round(b * season[cat][i] * growth * noise)]);
    }
  }

  // this year's plans for the Health lines (SAMPLE): funds ahead of cash
  const su = await by("min.health");
  const plan = async (line: string, funds: number[], cash: number[], fc?: { currency: string; rate: number }) => {
    for (let i = 0; i < 12; i++) await c.query(
      `INSERT INTO expenditure_plans (budget_line_id, month, funds, cash, fc_currency, fc_funds, fc_cash, fx_rate, rate_date, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [line, i + 1, Math.round(funds[i] * (fc?.rate ?? 1)), Math.round(cash[i] * (fc?.rate ?? 1)), fc?.currency ?? null, fc ? funds[i] : null, fc ? cash[i] : null, fc?.rate ?? null, fc ? `${year}-01-10` : null, su]);
  };
  await plan("0203-01-2221", [800_000, 600_000, 500_000, 500_000, 400_000, 400_000, 400_000, 400_000, 500_000, 500_000, 500_000, 500_000],
                             [300_000, 500_000, 500_000, 500_000, 450_000, 400_000, 400_000, 400_000, 450_000, 500_000, 600_000, 1_000_000]);
  await plan("0203-01-2231", Array(12).fill(200_000), [100_000, 150_000, 200_000, 200_000, 200_000, 200_000, 200_000, 200_000, 200_000, 250_000, 250_000, 250_000]);
  await plan("0203-01-3121", [0, 0, 6_000_000, 0, 0, 4_000_000, 0, 0, 4_000_000, 0, 2_000_000, 2_000_000], [0, 0, 0, 1_500_000, 1_500_000, 1_500_000, 1_500_000, 2_000_000, 2_000_000, 2_000_000, 2_000_000, 4_000_000]);
  await plan("0203-01-2224", Array(12).fill(1_500), Array(12).fill(1_200), { currency: "USD", rate: 110 });

  // revenue forecasts (SAMPLE): the Revenue Department's from its plans; Damascus treasury; the Central Treasury
  const tsa = "SY-CBS-TSA-0001", hq = await by("treasury.hq"), rev = hq, rto = await by("rto.damascus");
  const plans = (await c.query("SELECT revenue_code, months FROM revenue_plans WHERE year = $1 AND current AND governorate IS NULL", [year])).rows;
  const arr = (m: any): number[] => Array.isArray(m) ? m.map(Number) : String(m).replace(/[{}]/g, "").split(",").map(Number);
  for (const p of plans) for (let i = 0; i < 12; i++)
    await c.query("INSERT INTO revenue_forecasts (year, source, revenue_code, month, amount, bank_account, updated_by) VALUES ($1,'REVENUE_DEPT',$2,$3,$4,$5,$6)", [year, p.revenue_code, i + 1, arr(p.months)[i], tsa, rev]);
  const central: [string, number, string][] = [["1101", 190_000_000, tsa], ["1201", 140_000_000, tsa], ["1401", 28_000_000, tsa], ["1501", 9_000_000, "SY-CBS-COL-0001"]];
  for (const [code, monthly, acct] of central) for (let i = 0; i < 12; i++)
    await c.query("INSERT INTO revenue_forecasts (year, source, revenue_code, month, amount, bank_account, updated_by) VALUES ($1,'CENTRAL_TREASURY',$2,$3,$4,$5,$6)",
      [year, code, i + 1, Math.round(monthly * (i === 11 ? 1.3 : i < 2 ? 0.85 : 1)), acct, hq]);
  for (let i = 0; i < 12; i++) await c.query(
    "INSERT INTO revenue_forecasts (year, source, revenue_code, month, amount, fc_currency, fc_amount, fx_rate, bank_account, updated_by) VALUES ($1,'CENTRAL_TREASURY','1321',$2,$3,'USD',$4,110,'SY-CBS-USD-0001',$5)",
    [year, i + 1, (i % 3 === 2 ? 50_000 : 0) * 110, i % 3 === 2 ? 50_000 : 0, hq]);
  for (const [code, monthly] of [["1201", 24_000_000], ["1401", 4_500_000]] as [string, number][]) for (let i = 0; i < 12; i++)
    await c.query("INSERT INTO revenue_forecasts (year, source, governorate, revenue_code, month, amount, bank_account, updated_by) VALUES ($1,'GOVERNORATE','DAM',$2,$3,$4,$5,$6)", [year, code, i + 1, monthly, tsa, rto]);
}
