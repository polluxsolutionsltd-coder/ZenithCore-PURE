import { Db, db } from "../../db/index.js";
import { currentContext } from "../../lib/context.js";
import { canonical, sha256 } from "../../lib/security.js";

const GENESIS = "0".repeat(64);
const AUDIT_LOCK = 4207001; // advisory lock id serialising the hash chain

export interface AuditEntry {
  actor: string;
  action: string;
  entity: string;
  entityId: string | number;
  data?: Record<string, any>;
}

export function entryHash(prev: string, ts: string, e: { actor: string; action: string; entity: string; entity_id: string; data: any }) {
  return sha256(prev + "|" + ts + "|" + canonical({ actor: e.actor, action: e.action, entity: e.entity, entity_id: e.entity_id, data: e.data }));
}

type Pending = { ts: string; actor: string; action: string; entity: string; entity_id: string; data: any };

/** Writes entries to the chain: takes the chain lock, then links each to the one before. */
async function append(c: Db, rows: Pending[]) {
  await c.query("SELECT pg_advisory_xact_lock($1)", [AUDIT_LOCK]);
  const last = await c.query("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1");
  let prev = last.rows[0]?.hash ?? GENESIS;
  for (const row of rows) {
    const hash = entryHash(prev, row.ts, row);
    await c.query(
      "INSERT INTO audit_log (ts, actor, action, entity, entity_id, data, prev_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [row.ts, row.actor, row.action, row.entity, row.entity_id, row.data, prev, hash],
    );
    prev = hash;
  }
}

/**
 * Records an entry in the hash-chained audit log, in the caller's transaction. Inside tx()
 * the entries are linked into the chain just before COMMIT, so the chain lock is held only
 * for that moment; they commit or roll back with the rest of the transaction either way.
 */
export async function audit(c: Db, e: AuditEntry) {
  // an item captured offline is recorded with its flag, original time, device and client reference (RFP 2.18.5)
  const off = currentContext()?.offline;
  const row: Pending = { ts: new Date().toISOString(), actor: e.actor, action: e.action, entity: e.entity, entity_id: String(e.entityId), data: off ? { ...(e.data ?? {}), offline: off } : e.data ?? {} };
  const hook = (c as any).beforeCommit as ((h: () => Promise<void>) => void) | undefined;
  if (!hook) return append(c, [row]);
  const queue: Pending[] = (c as any).auditQueue ??= [];
  if (!queue.length) hook(async () => { const q = queue.splice(0); delete (c as any).auditQueue; await append(c, q); });
  queue.push(row);
}

export async function listAudit(entity?: string, entityId?: string, limit = 200) {
  const where: string[] = [];
  const vals: any[] = [];
  if (entity) { vals.push(entity); where.push(`entity = $${vals.length}`); }
  if (entityId) { vals.push(entityId); where.push(`entity_id = $${vals.length}`); }
  vals.push(Math.min(limit, 1000));
  const r = await db().query(
    `SELECT id, ts, actor, action, entity, entity_id, data, hash FROM audit_log ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT $${vals.length}`,
    vals,
  );
  return r.rows;
}

/**
 * Recomputes the whole chain; reports the first broken entry if any. Reads the log in
 * pages, so memory stays flat at national volumes (millions of entries a year).
 */
export async function verifyChain() {
  let prev = GENESIS, after = 0, entries = 0;
  for (;;) {
    const r = await db().query("SELECT id, ts, actor, action, entity, entity_id, data, prev_hash, hash FROM audit_log WHERE id > $1 ORDER BY id LIMIT 5000", [after]);
    if (!r.rows.length) break;
    for (const row of r.rows) {
      entries++;
      const ts = new Date(row.ts).toISOString();
      if (row.prev_hash !== prev || entryHash(prev, ts, row) !== row.hash) return { valid: false, entries, brokenAt: Number(row.id) };
      prev = row.hash;
    }
    after = Number(r.rows[r.rows.length - 1].id);
    await new Promise(res => setImmediate(res)); // let other requests through between pages
  }
  return { valid: true, entries, lastHash: prev };
}
