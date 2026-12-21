/*
 * Low-connectivity support (D5; RFP 2.18).
 *
 *  - What may be done offline (2.18.1): drafts of payment requests and receipts are queued with a
 *    client reference; reads of reference data, reports and the employee's own payslips, leave and
 *    letters are served from an encrypted copy. Payment release, commitments, payroll finalisation
 *    and master-data changes are never queued – the server also refuses them if replayed offline.
 *  - Synchronisation (2.18.2): when the connection returns, and every 15 minutes while it lasts. The
 *    device reports its queue to the server, where administrators see it on the sync dashboard.
 *  - Conflicts (2.18.3): an item the server refuses stays queued with the reason and is reported to
 *    the server's exception queue with both versions; nothing is dropped silently, not even when
 *    the user discards it.
 *  - Local cache (2.18.4): AES-256 encrypted (secureStore.ts), minimum data for the role, purged on
 *    sign-out, on a change of user and after 72 hours without a connection.
 *  - Audit (2.18.5): each queued item is sent with its original time, device and client reference,
 *    which the server writes into the audit trail with an offline flag.
 */
import { ApiError, api, post, readCache } from "./api";
import * as secure from "./secureStore";

export interface QueuedItem { clientRef: string; kind: "document" | "receipt"; path: string; body: any; queuedAt: string; lastError?: string; reported?: boolean }

export const SYNC_EVERY_MS = 15 * 60 * 1000;
const listeners = new Set<() => void>();
let items: QueuedItem[] = [];
let user: { id: number; role: string } | null = null;
let savedCopy: string | null = null;    // when a screen shows a saved copy: the time it was saved

/** The minimum data kept for offline reading, by role (RFP 2.18.4). */
function cacheable(path: string, role: string): boolean {
  const p = path.split("?")[0];
  if (p === "/api/me" || p === "/api/orgs" || p === "/api/help") return true;
  if (role === "EMPLOYEE") return ["/api/portal/home", "/api/portal/record", "/api/portal/leave", "/api/portal/payslips", "/api/portal/requests", "/api/portal/pay-rules"].includes(p);
  if (role === "SPENDING_UNIT") return ["/api/documents", "/api/reports/budget-execution"].includes(p);
  if (role === "REVENUE_OFFICER") return ["/api/receipts", "/api/revenue-codes"].includes(p);
  return p === "/api/reports/budget-execution";
}

const deviceId = () => {
  try {
    let d = localStorage.getItem("zc.device");
    if (!d) { d = newClientRef(); localStorage.setItem("zc.device", d); }
    return d;
  } catch { return "unknown"; }
};

function changed() { listeners.forEach(f => f()); }
async function persist() {
  changed();
  if (!user || !secure.available()) return;
  try { await secure.put("outbox", items, user.id); } catch { /* the queue stays in memory for this page */ }
}

export const outbox = () => items;
export const showingSavedCopy = () => savedCopy;
export function onOutboxChange(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }

export const newClientRef = () =>
  "zc-" + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/** A network failure (as opposed to an answer from the server). */
export const isOffline = (e: any) => !navigator.onLine || (e instanceof TypeError) || (e instanceof ApiError && e.status === 0);

/**
 * Called when a user is signed in: binds the local store to them (another user's data is purged),
 * loads their encrypted queue, and moves any old plain-text queue into the encrypted store.
 */
export async function setOfflineUser(me: { id: number; role: string; [k: string]: any } | null) {
  if (!me) { user = null; items = []; changed(); return; }
  if (!secure.available()) { user = me; return; }
  await secure.purgeIfStale();
  let stored: string | null = null;
  try { stored = localStorage.getItem("zc.offlineUser"); } catch { /* ignore */ }
  if (stored && stored !== String(me.id)) await secure.purge();
  try { localStorage.setItem("zc.offlineUser", String(me.id)); } catch { /* ignore */ }
  user = { id: me.id, role: me.role };
  // the profile, so a reload without a connection still knows who is signed in
  await secure.put("get:/api/me", me, me.id).catch(() => undefined);
  const saved = await secure.getItem<QueuedItem[]>("outbox", me.id).catch(() => null);
  items = saved?.value ?? [];
  try { // a queue left by an older version in plain text
    const legacy = JSON.parse(localStorage.getItem("zc.outbox") ?? "[]");
    if (Array.isArray(legacy) && legacy.length) items = [...items, ...legacy.filter((x: any) => !items.some(i => i.clientRef === x.clientRef))];
    localStorage.removeItem("zc.outbox");
  } catch { /* ignore */ }
  await persist();
}

/** Sign-out: everything kept on the device is deleted (RFP 2.18.4). */
export async function purgeOffline() {
  items = []; user = null; savedCopy = null;
  try { localStorage.removeItem("zc.offlineUser"); } catch { /* ignore */ }
  await secure.purge();
  changed();
}

/* the encrypted read cache behind api.get */
readCache.save = (path, data) => {
  savedCopy = null;
  if (user && secure.available() && cacheable(path, user.role)) secure.put(`get:${path}`, data, user.id).catch(() => undefined);
};
readCache.load = async path => {
  if (!secure.available()) return undefined;
  // before the profile is known (a reload without a connection) only the profile itself is read back
  let uid: string | number | null = user?.id ?? null;
  if (!user) { try { uid = path === "/api/me" ? localStorage.getItem("zc.offlineUser") : null; } catch { uid = null; } }
  if (uid === null || (user && !cacheable(path, user.role))) return undefined;
  if (await secure.purgeIfStale()) return undefined;
  const hit = await secure.getItem<any>(`get:${path}`, uid).catch(() => null);
  if (!hit) return undefined;
  savedCopy = hit.savedAt; changed();
  return hit.value;
};
readCache.online = () => secure.markOnline();

/** Sends now if possible; otherwise queues. Returns the server answer, or null when queued. */
export async function sendOrQueue(kind: QueuedItem["kind"], path: string, body: any): Promise<any | null> {
  const item = { ...body, clientRef: body.clientRef ?? newClientRef() };
  if (navigator.onLine) {
    try { return await post(path, item); } catch (e) { if (!isOffline(e)) throw e; }
  }
  items = [...items, { clientRef: item.clientRef, kind, path, body: item, queuedAt: new Date().toISOString() }];
  await persist();
  return null;
}

let syncing = false;
/** Sends everything queued, oldest first. Items the server refuses stay queued with the reason, and go to the exception queue. */
export async function syncOutbox(): Promise<{ sent: number; failed: number }> {
  if (syncing || !navigator.onLine || !user) return { sent: 0, failed: 0 };
  syncing = true;
  let sent = 0, failed = 0;
  try {
    for (const item of [...items]) {
      try {
        await api("POST", item.path, item.body, { "x-offline-captured-at": item.queuedAt, "x-client-ref": item.clientRef, "x-device-id": deviceId() });
        items = items.filter(x => x.clientRef !== item.clientRef);
        sent++;
      } catch (e: any) {
        if (isOffline(e)) break;
        const error = e.code ?? "error.generic";
        if (!item.reported) await reportException(item, error).catch(() => undefined);
        items = items.map(x => (x.clientRef === item.clientRef ? { ...x, lastError: error, reported: true } : x));
        failed++;
      }
    }
    await persist();
    await heartbeat(sent, failed).catch(() => undefined);
  } finally { syncing = false; }
  return { sent, failed };
}

function reportException(item: QueuedItem, error: string, reason = "REFUSED") {
  return post("/api/me/offline-exceptions", { deviceId: deviceId(), clientRef: item.clientRef, path: item.path, body: item.body, error, capturedAt: item.queuedAt, reason });
}
/** Tells the server how this device's queue stands (sync dashboard). */
function heartbeat(sent = 0, failed = 0) {
  if (!user) return Promise.resolve();
  return post("/api/me/offline-sync", { deviceId: deviceId(), pending: items.length, sent, failed, oldestQueuedAt: items[0]?.queuedAt ?? null });
}

/** The user drops a queued item: it is still recorded centrally, so nothing disappears unseen. */
export async function discard(clientRef: string) {
  const item = items.find(x => x.clientRef === clientRef);
  if (item && navigator.onLine) await reportException(item, item.lastError ?? "offline.discarded", "DISCARDED").catch(() => undefined);
  items = items.filter(x => x.clientRef !== clientRef);
  await persist();
}

/** Registers the service worker that keeps the application shell available offline, and the sync schedule. */
export function registerServiceWorker() {
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => undefined);
  }
  window.addEventListener("online", () => { syncOutbox(); });
  setInterval(() => { secure.purgeIfStale().then(gone => { if (gone) { items = []; changed(); } }); if (navigator.onLine) syncOutbox(); }, SYNC_EVERY_MS);
}
