/**
 * IN 1.1.16: masks personal and payroll data in a COPY of the production database (training, testing,
 * development). Refuses a database marked as production; the database's name must be given as confirmation.
 *
 *   DATABASE_URL=postgresql://…/sifmis_training npm run -s mask -- --confirm sifmis_training [--by "name of operator"]
 */
import { maskDatabase } from "../apps/api/src/modules/security/masking.service.js";
import { db } from "../apps/api/src/db/index.js";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
try {
  const r = await maskDatabase({ confirm: arg("--confirm") ?? "", runBy: arg("--by") ?? process.env.USER ?? "operator" });
  console.log(JSON.stringify(r, null, 2));
  console.log(r.verified ? "Masking verified: no original value or unmasked pattern found." : "MASKING NOT VERIFIED – see findings above.");
  process.exitCode = r.verified ? 0 : 2;
} catch (e: any) {
  console.error("Masking refused:", e?.code ?? e?.message ?? e, e?.details ? JSON.stringify(e.details) : "");
  process.exitCode = 1;
} finally { await db().end(); }
