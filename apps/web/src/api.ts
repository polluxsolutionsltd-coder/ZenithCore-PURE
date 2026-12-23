/* Thin API client. Errors carry the server's stable code so the UI can translate them. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, public details?: any, public correlationId?: string) { super(code); }
}

const TOKEN_KEY = "zc.token";
export const session: { token: string | null; mustChange: boolean; mustEnroll: boolean } = {
  get token() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } },
  set token(v: string | null) { try { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } },
  /** set after signing in with a temporary password, until it is changed */
  get mustChange() { try { return localStorage.getItem("zc.mustChange") === "1"; } catch { return false; } },
  set mustChange(v: boolean) { try { v ? localStorage.setItem("zc.mustChange", "1") : localStorage.removeItem("zc.mustChange"); } catch { /* ignore */ } },
  /** set when the user's role requires two-step sign-in and it is not set up yet */
  get mustEnroll() { try { return localStorage.getItem("zc.mustEnroll") === "1"; } catch { return false; } },
  set mustEnroll(v: boolean) { try { v ? localStorage.setItem("zc.mustEnroll", "1") : localStorage.removeItem("zc.mustEnroll"); } catch { /* ignore */ } },
};

/** Offline support plugs in here (offline.ts): an encrypted copy of some reads, used when the network is down. */
export const readCache: { save?: (path: string, data: any) => void; load?: (path: string) => Promise<any | undefined>; online?: () => void } = {};

/** This browser's workstation identifier, sent with every request for the access trail and the workstation lock (GS 1.5.10). */
export function workstationId() {
  try {
    let d = localStorage.getItem("zc.device");
    if (!d || !/^[A-Za-z0-9_-]{8,80}$/.test(d)) { d = (crypto.randomUUID?.() ?? String(Math.random()).slice(2) + Date.now()).replace(/[^A-Za-z0-9]/g, ""); localStorage.setItem("zc.device", d); }
    return d;
  } catch { return ""; }
}

export async function api<T = any>(method: string, path: string, body?: any, extra: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  const ws = workstationId();
  if (ws) headers["x-workstation-id"] = ws;
  if (session.token) headers.authorization = `Bearer ${session.token}`;
  let r: Response;
  try { r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch (e) {
    // no connection: a saved copy of this read, if the role may keep one (RFP 2.18.1 c)
    const saved = method === "GET" && readCache.load ? await readCache.load(path) : undefined;
    if (saved !== undefined) return saved as T;
    throw e;
  }
  readCache.online?.();
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) {
    if (r.status === 401) { session.token = null; window.dispatchEvent(new CustomEvent("zc:logout", { detail: data?.error })); }
    throw new ApiError(r.status, data?.error ?? "error.generic", data?.details, r.headers.get("x-correlation-id") ?? undefined);
  }
  if (method === "GET") readCache.save?.(path, data);
  return data as T;
}

export const get = <T = any>(p: string) => api<T>("GET", p);
export const post = <T = any>(p: string, b: any = {}) => api<T>("POST", p, b);
