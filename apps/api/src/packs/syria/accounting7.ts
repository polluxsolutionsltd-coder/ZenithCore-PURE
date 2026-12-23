/**
 * Stage 7 seed (GS 1.1, 1.2, 1.4): who may change the chart of accounts, which accounts are the Treasury's
 * extra-balance accounts, and the accounts the regional batches and the Treasury's off-budget books use:
 * the cash control account of each governorate treasury, deposits to the Government and the government
 * reserve. No ledger entries are seeded here: in a demonstration the regional batches and vouchers are
 * entered on screen.
 */
type Q = { query: (sql: string, vals?: any[]) => Promise<{ rows: any[] }> };

const GOV_NAMES: Record<string, [string, string, string]> = {
  DAM: ["Damascus", "دمشق", "Damas"], ALE: ["Aleppo", "حلب", "Alep"], RDM: ["Rural Damascus", "ريف دمشق", "Rif Dimachq"],
};

export async function seedAccountingStage7(c: Q, year: number, _demo: boolean) {
  const rule = (key: string, value: any, note: string) => c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ($1, NULL, $2, $3, $4, 'seed')",
    [key, JSON.stringify(value), `${year - 6}-01-01`, note]);
  await rule("COA_MAINTAINERS", { roles: ["ACCOUNTANT", "ADMIN"], orgs: ["MOF", "TRE-HQ"] }, "Who may create, change or delete chart of accounts codes: roles and organisational levels (GS 1.1.2)");
  await rule("EXTRA_BALANCE_ACCOUNTS", { prefixes: ["DEP", "LOAN", "DEBT", "RES"] }, "Extra-balance accounts of the Treasury shown apart in the balance of budget execution (GS 1.2.7)");
  const govs = (await c.query("SELECT DISTINCT governorate FROM orgs WHERE kind = 'REGIONAL_TREASURY' AND governorate IS NOT NULL ORDER BY 1")).rows.map((r: any) => r.governorate as string);
  const accounts: [string, string, string, string, string][] = [
    ...govs.map((g): [string, string, string, string, string] => {
      const n = GOV_NAMES[g] ?? [g, g, g];
      return [`CC:${g}`, "ASSET", `Cash control account – ${n[0]} treasury`, `حساب مراقبة النقد – خزينة ${n[1]}`, `Compte de contrôle de trésorerie – trésor de ${n[2]}`];
    }),
    ["DEP:GOV-DEPOSITS", "LIABILITY", "Deposits to the Government (guarantees, court and customs deposits)", "الأمانات لدى الحكومة (الكفالات وأمانات المحاكم والجمارك)", "Dépôts auprès de l’État (cautions, consignations judiciaires et douanières)"],
    ["RES:GOV-RESERVE", "LIABILITY", "Government reserve", "الاحتياطي الحكومي", "Réserve de l’État"],
  ];
  for (const a of accounts) await c.query("INSERT INTO gl_accounts (code, class, name_en, name_ar, name_fr) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING", a);
}
