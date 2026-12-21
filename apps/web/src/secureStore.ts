/*
 * Encrypted local store for offline work (RFP 2.18.4).
 *  - AES-256-GCM through the browser's WebCrypto; the key is generated on the device, cannot be
 *    exported, and is kept in IndexedDB next to the encrypted records – it never leaves the device
 *    and is never seen by scripts as raw bytes.
 *  - Only the minimum data for the user's role is kept (the cacheable reads listed in offline.ts
 *    and the outbox).
 *  - Everything – key and records – is deleted on sign-out, when another user signs in, and after
 *    72 hours without a connection to the server.
 */
const DB = "zc-secure", STORE = "kv", KEY_ID = "__key";
export const PURGE_AFTER_MS = 72 * 3600 * 1000;
const LAST_ONLINE = "zc.lastOnline";

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((res, rej) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => res(req.result as T);
      req.onerror = () => rej(req.error);
    });
  } finally { db.close(); }
}

let keyPromise: Promise<CryptoKey> | null = null;
async function key(): Promise<CryptoKey> {
  return keyPromise ??= (async () => {
    const k = await idb<CryptoKey | undefined>("readonly", s => s.get(KEY_ID));
    if (k) return k;
    const fresh = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await idb("readwrite", s => s.put(fresh, KEY_ID));
    return fresh;
  })();
}

export const available = () => typeof indexedDB !== "undefined" && !!globalThis.crypto?.subtle;

/** Encrypts and keeps a value under a name, for the signed-in user. */
export async function put(name: string, value: unknown, user: number | string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ user, savedAt: new Date().toISOString(), value }));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), plain);
  await idb("readwrite", s => s.put({ iv, data }, name));
}
/** The value kept under a name for this user, with when it was saved; null if none (or another user's). */
export async function getItem<T>(name: string, user: number | string): Promise<{ value: T; savedAt: string } | null> {
  const rec = await idb<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer } | undefined>("readonly", s => s.get(name));
  if (!rec) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, await key(), rec.data);
    const o = JSON.parse(new TextDecoder().decode(plain));
    return String(o.user) === String(user) ? { value: o.value, savedAt: o.savedAt } : null;
  } catch { return null; }
}

/** Deletes the key and every record (sign-out, another user, or 72 hours offline). */
export async function purge() {
  keyPromise = null;
  try { await new Promise<void>((res) => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = () => res(); }); } catch { /* nothing kept */ }
  try { localStorage.removeItem("zc.outbox"); } catch { /* ignore */ }
}

export function markOnline() { try { localStorage.setItem(LAST_ONLINE, String(Date.now())); } catch { /* ignore */ } }
/** Purges when the device has not reached the server for 72 hours. Returns true if it did. */
export async function purgeIfStale(): Promise<boolean> {
  let last = 0;
  try { last = Number(localStorage.getItem(LAST_ONLINE) ?? 0); } catch { /* ignore */ }
  if (last && Date.now() - last > PURGE_AFTER_MS) { await purge(); return true; }
  return false;
}
