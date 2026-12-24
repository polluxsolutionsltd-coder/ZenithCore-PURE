/**
 * Stage 11 seed (FP 10): the stores workflow the Ministry starts from; in a demonstration, the duties of the
 * Ministry of Health's stores staff, a second store, and automatic receipts from purchasing for medicines.
 */
import { DEFAULT_WORKFLOW } from "../../modules/assets/stores.service.js";
type Q = { query: (sql: string, vals?: any[]) => Promise<{ rows: any[] }> };

export async function seedStoresStage11(c: Q, demo: boolean) {
  await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ('STORES_WORKFLOW', NULL, $1, '2020-01-01', 'Stores workflow of RFP FP 10.1–10.5', 'seed')", [JSON.stringify(DEFAULT_WORKFLOW)]);
  if (!demo) {
    await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ('STORES_AUTO_RECEIPT', NULL, $1, '2020-01-01', 'Off until the Ministry sets the criteria', 'seed')", [JSON.stringify({ enabled: false })]);
    return;
  }
  await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ('STORES_AUTO_RECEIPT', NULL, $1, '2020-01-01', 'SAMPLE criteria: medicines and school supplies', 'seed')",
    [JSON.stringify({ enabled: true, economic: ["2221", "2211"] })]);
  await c.query(`INSERT INTO stores (ministry_id, code, name_en, name_ar, name_fr, location, governorate) VALUES ('MIN-0203','PHARM','Hospital pharmacy store','مستودع صيدلية المشفى','Magasin de la pharmacie hospitalière','Al-Mouwasat Hospital','DAM')`);
  const duties: [string, string][] = [["STORES_REVIEWER", "stores.review.health"], ["STORES_APPROVER", "asst.health"], ["HEAD_ADMIN", "dep.health"],
    ["PROCUREMENT_HEAD", "proc.health"], ["CHIEF_STORES", "chief.stores.health"], ["FINANCE_CONTROLLER", "fc.health"]];
  for (const [duty, user] of duties)
    await c.query("INSERT INTO store_duties (ministry_id, duty, user_id, assigned_by) SELECT 'MIN-0203', $1, id, 'seed' FROM users WHERE username = $2", [duty, user]);
}
