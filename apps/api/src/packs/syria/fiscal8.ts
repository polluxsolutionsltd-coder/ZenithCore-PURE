/**
 * Stage 8 seed (FP 7): the working calendar for the daily reports, the financing scheme, and – in a
 * demonstration – SAMPLE activity so the fiscal reports have something to show:
 *   - the revenue book for last year and this year to date, as if taken over from the legacy system at go-live
 *     (monthly totals for past months, daily totals in the current month, a few refunds), with the matching
 *     ledger postings to the TSA and the central and governorate shares;
 *   - payments for this year to date on the budget lines (ledger), likewise taken over;
 *   - a revised revenue plan for income tax, a changed revenue classification with its correspondence to last
 *     year's code, and a watch list.
 * Unit tests run without this activity unless SEED_FISCAL_SAMPLE=1.
 */
type Q = { query: (sql: string, vals?: any[]) => Promise<{ rows: any[] }> };

const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function seedFiscalStage8(c: Q, year: number, demo: boolean) {
  const rule = (key: string, value: any, note: string) => c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ($1, NULL, $2, $3, $4, 'seed')",
    [key, JSON.stringify(value), `${year - 6}-01-01`, note]);
  await rule("FISCAL_CALENDAR", { weekend: [5, 6], holidays: [`${year}-01-01`, `${year}-05-01`, `${year}-12-25`, `${year - 1}-12-25`] }, "SAMPLE – working week (Friday and Saturday off) and holidays for the daily fiscal reports (FP 7.1); to confirm");
  // financial transactions of the budget mapped to GFSM 2014 (lending: financial assets; principal repaid: liabilities)
  for (const [nat, gfs, note] of [["3214", "321", "loans to public enterprises – domestic financial assets"], ["3314", "331", "repayment of domestic debt – domestic liabilities"], ["3324", "332", "repayment of external loans – foreign liabilities"]])
    await c.query("INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ('EXPENSE',$1,$2,$3,$4,'seed') ON CONFLICT DO NOTHING", [nat, gfs, `${year - 1}-01-01`, `Sample: ${note}`]);
  await rule("FINANCING_SCHEME", { byLender: { RDF: "FOR_IFI", HGD: "FOR_IDO" } }, "Lender categories in the financing of the deficit (FP 7.1.13): by lender code, otherwise by lender kind and residency");
  if (!demo || process.env.SEED_FISCAL_SAMPLE === "0") return;

  const hq = (await c.query("SELECT id FROM users WHERE username = 'treasury.hq'")).rows[0]?.id;
  // a classification changed this year: last year's 1402 is this year's 1401 (comparisons pair them)
  await c.query(`INSERT INTO revenue_codes (code, name_en, name_ar, name_fr, account_id, kind, budget, sharing, active) VALUES
    ('1402','Fees and service charges (classification until last year)','الرسوم وبدلات الخدمات (التصنيف حتى العام الماضي)','Redevances et droits de service (classification jusqu’à l’an dernier)','SY-CBS-COL-0001','NON_TAX','SHARED','AUTO',FALSE)
    ON CONFLICT (code) DO NOTHING`);
  await c.query("INSERT INTO gfs_map (scheme, national_code, gfs_code, effective_from, note, created_by) VALUES ('REVENUE','1402','1422',$1,'Sample: former code of 1401','seed')", [`${year - 1}-01-01`]);
  await c.query("INSERT INTO code_maps (segment, year, code, previous_code, kind, note, created_by) VALUES ('REVENUE',$1,'1401','1402','RENAMED','SAMPLE – reclassification of fees and service charges','treasury.hq')", [year]);
  for (const code of ["REV:1101", "REV:1201", "EXP:2111", "EXP:2221"]) await c.query("INSERT INTO fiscal_watchlist (code, added_by) VALUES ($1,$2)", [code, hq]);
  // income tax plan revised upwards from July (version 2)
  const it = (await c.query("SELECT months FROM revenue_plans WHERE year = $1 AND revenue_code = '1201' AND governorate IS NULL AND current", [year])).rows[0];
  if (it) {
    const months = (Array.isArray(it.months) ? it.months : String(it.months).replace(/[{}]/g, "").split(",")).map(Number).map((m: number, i: number) => i >= 6 ? m * 1.1 : m);
    await c.query("UPDATE revenue_plans SET current = FALSE WHERE year = $1 AND revenue_code = '1201' AND governorate IS NULL", [year]);
    await c.query("INSERT INTO revenue_plans (year, revenue_code, governorate, version, current, annual, months, reason, created_by) VALUES ($1,'1201',NULL,2,TRUE,$2,$3,'SAMPLE – mid-year revision','seed')",
      [year, r2(months.reduce((s: number, m: number) => s + m, 0)), months]);
  }

  const shares: Record<string, number> = { "1101": 0, "1201": 0.2, "1401": 0.5, "1402": 0.5, "1501": 1 };
  const monthly: Record<string, number> = { "1101": 200_000_000, "1201": 150_000_000, "1401": 30_000_000, "1501": 12_000_000 };
  const govs: [string, number][] = [["DAM", 0.7], ["ALE", 0.3]];
  const today = new Date().toISOString().slice(0, 10), cm = Number(today.slice(5, 7));
  const working = (d: string) => ![5, 6].includes(new Date(d + "T00:00:00Z").getUTCDay());
  let n = 0;
  const revenue = async (d: string, code: string, gov: string, amount: number, refund = false) => {
    const share = shares[code] ?? 0, local = r2(amount * share), central = r2(amount - local);
    const ref = `SAMPLE-${refund ? "RF" : "RV"}-${d.replace(/-/g, "")}-${code}-${gov}-${++n}`;
    await c.query(`INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, amount, central, local, share_status, shared_at, note, created_by)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'SHARED',now(),$9,'seed')`,
      [refund ? "REFUND" : "MIGRATED", ref, d, code, gov, amount, central, local, refund ? "SAMPLE refund" : "SAMPLE – taken over from the legacy system at go-live"]);
    const j = `SMP-${ref}`, put = (acc: string, dr: number, cr: number) => c.query(
      "INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'migration',$1,'SAMPLE revenue taken over',$5)", [j, acc, dr, cr, d]);
    if (amount > 0) { await put("BANK:SY-CBS-TSA-0001", amount, 0); await put(`REV:${code}`, 0, central); if (local) await put(`GOV:${gov}:${code}`, 0, local); }
    else { await put(`REV:${code}`, -central, 0); if (local) await put(`GOV:${gov}:${code}`, -local, 0); await put("BANK:SY-CBS-TSA-0001", 0, -amount); }
  };
  const noise = (k: number) => 0.92 + ((k * 37) % 17) / 100;   // 0.92 – 1.08, deterministic
  // last year: monthly totals (fees and service charges under their former code 1402)
  for (let m = 1; m <= 12; m++) for (const [code0, base] of Object.entries(monthly)) for (const [gov, part] of govs) {
    const code = code0 === "1401" ? "1402" : code0;
    await revenue(`${year - 1}-${pad(m)}-15`, code, gov, Math.round(base * 0.88 * part * noise(m + code.length + part * 10)));
  }
  // this year: monthly totals for past months, daily in the current month up to yesterday
  for (let m = 1; m < cm; m++) for (const [code, base] of Object.entries(monthly)) for (const [gov, part] of govs)
    await revenue(`${year}-${pad(m)}-15`, code, gov, Math.round(base * part * noise(m * 3 + part * 10)));
  const days: string[] = [];
  for (let d = `${today.slice(0, 7)}-01`; d < today; d = addDays(d, 1)) if (working(d)) days.push(d);
  for (const [k, d] of days.entries()) for (const [code, base] of Object.entries(monthly)) for (const [gov, part] of govs)
    await revenue(d, code, gov, Math.round(base / 22 * part * noise(k + code.length)));
  if (days.length) await revenue(days[Math.max(0, days.length - 3)], "1201", "DAM", -1_850_000, true);
  if (cm > 2) await revenue(`${year}-${pad(cm - 1)}-20`, "1201", "ALE", -2_400_000, true);

  // this year's debt register flows, as the debt module posts them: disbursements into the TSA (grants as revenue),
  // principal repaid from it
  const flows = (await c.query(
    `SELECT d.ref, d.value_date::text AS d, d.amount_syp::float8 AS syp, i.kind, i.borrower_no, i.receipt_class FROM debt_disbursements d JOIN debt_tranches t ON t.id = d.tranche_id
       JOIN debt_instruments i ON i.id = t.instrument_id WHERE d.side = 'BORROWING' AND d.record_type = 'ACTUAL' AND i.kind <> 'GUARANTEE' AND d.value_date BETWEEN $1 AND $2`, [`${year}-01-01`, today])).rows;
  for (const f of flows) {
    const j = `SMP-DD-${f.ref}`, put = (acc: string, dr: number, cr: number) => c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,'migration',$1,'SAMPLE debt register flow taken over',$5)", [j, acc, dr, cr, f.d]);
    await put("BANK:SY-CBS-TSA-0001", f.syp, 0); await put(f.kind === "GRANT" ? `REV:${f.receipt_class ?? "1321"}` : `DEBT:${f.borrower_no}`, 0, f.syp);
  }
  const repaid = (await c.query(
    `SELECT p.ref, p.value_date::text AS d, (p.principal * p.amount_syp / NULLIF(p.amount, 0))::float8 AS syp, i.borrower_no FROM debt_payments p JOIN debt_obligations o ON o.id = p.obligation_id
       JOIN debt_tranches t ON t.id = o.tranche_id JOIN debt_instruments i ON i.id = t.instrument_id
      WHERE p.type = 'PAID' AND o.side = 'BORROWING' AND i.kind NOT IN ('GUARANTEE','GRANT') AND p.principal > 0 AND p.value_date BETWEEN $1 AND $2`, [`${year}-01-01`, today])).rows;
  for (const f of repaid) {
    const amt = Math.round(f.syp * 100) / 100, j = `SMP-DP-${f.ref}`;
    await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,0,'migration',$1,'SAMPLE debt register flow taken over',$4)", [j, `DEBT:${f.borrower_no}`, amt, f.d]);
    await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,'BANK:SY-CBS-TSA-0001',0,$2,'migration',$1,'SAMPLE debt register flow taken over',$3)", [j, amt, f.d]);
  }

  // payments taken over: past months on the 25th, and daily in the current month
  // lines under release control are left to the live demonstrations (their payments follow the releases)
  const lines = (await c.query("SELECT id, economic, allotment::float8 AS a FROM budget_lines WHERE year = $1 AND currency = 'SYP' AND released IS NULL ORDER BY id", [year])).rows;
  const pay = async (d: string, l: any, amount: number) => {
    if (amount <= 0) return;
    const j = `SMP-PAY-${d.replace(/-/g, "")}-${l.id}`;
    await c.query("INSERT INTO ledger_entries (journal, account, budget_line_id, debit, credit, source, source_ref, memo, value_date) VALUES ($1,$2,$3,$4,0,'migration',$1,'SAMPLE payments taken over from the legacy system',$5)", [j, `EXP:${l.economic}`, l.id, amount, d]);
    await c.query("INSERT INTO ledger_entries (journal, account, debit, credit, source, source_ref, memo, value_date) VALUES ($1,'BANK:SY-CBS-TSA-0001',0,$2,'migration',$1,'SAMPLE payments taken over from the legacy system',$3)", [j, amount, d]);
  };
  for (let m = 1; m < cm; m++) for (const l of lines) await pay(`${year}-${pad(m)}-25`, l, Math.round(l.a * 0.04 * noise(m + l.economic.length)));
  for (const [k, d] of days.entries()) for (const l of lines.filter((x: any) => /^2[12]/.test(x.economic))) await pay(d, l, Math.round(l.a * 0.04 / 22 * noise(k)));
}
