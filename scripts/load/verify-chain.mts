// Verifies the audit hash chain of the database in DATABASE_URL (used after generating load data).
import { verifyChain } from "../../apps/api/src/modules/audit/audit.service.js";
import { closeDb } from "../../apps/api/src/db/index.js";
const t = Date.now();
console.log(await verifyChain(), `${Date.now() - t} ms`);
await closeDb();
