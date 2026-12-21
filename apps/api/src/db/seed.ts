/**
 * Seeds the database for the active country pack (COUNTRY_PACK, default "sy").
 * Recreates the schema. With SEED_DEMO=0 only reference data, rules and an
 * administrator are loaded; otherwise the pack's demonstration data is added.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, tx } from "./index.js";
import { migrate } from "./migrate.js";
import { hashPassword } from "../lib/security.js";
import { audit } from "../modules/audit/audit.service.js";
import { activePack } from "../packs/index.js";

// Re-exported for tests and scripts that use the Syria demonstration data
export { makeIban, DEMO_MOAD_KEY, DEMO_ABIS_KEY, DEMO_PAYSYS_KEY, DEMO_DMS_KEY, SAMPLE_SUPPLIER, sampleNid } from "../packs/syria/index.js";

export async function seed(opts: { password?: string; demo?: boolean } = {}) {
  await migrate({ reset: true, quiet: true });
  const pack = activePack();
  const ctx = {
    year: new Date().getFullYear(),
    passwordHash: hashPassword(opts.password ?? process.env.SEED_PASSWORD ?? "Demo@2027"),
    demo: opts.demo ?? process.env.SEED_DEMO !== "0",
  };
  await tx(async c => {
    const counts = await pack.seed(c, ctx);
    // every account belongs to a user group (RFP 2.1.7): the first that allows its role
    await c.query("UPDATE users u SET user_group = (SELECT g.code FROM user_groups g WHERE u.role = ANY(g.roles) ORDER BY g.sort LIMIT 1) WHERE user_group IS NULL");
    await audit(c, { actor: "seed", action: "system.seed", entity: "system", entityId: "demo", data: { pack: pack.code, demo: ctx.demo, ...counts } });
  });
  return pack;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  seed().then(async pack => {
    console.log(`Seeded country pack "${pack.code}" (${pack.name.en}).`);
    await closeDb();
  }).catch(e => { console.error(e); process.exit(1); });
}
