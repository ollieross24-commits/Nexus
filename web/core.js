// Shared state, HTTP and settings. Features subscribe with on() and never import each other in a cycle.
export const store = { state: { vault: "", notes: [], raw: [], jobs: [], ai: { provider: null }, access: { sections: {}, others: true }, tracker: null }, byPath: new Map(), body: null };

const listeners = {};
export const on = (name, fn) => (listeners[name] ||= []).push(fn);
export const emit = (name, data) => listeners[name]?.forEach((fn) => fn(data));

export const pref = (key, value) => {
  if (value === undefined) return localStorage.getItem("nexus." + key);
  localStorage.setItem("nexus." + key, value);
};

export async function api(method, url, body, opts) {
  const raw = body instanceof Blob;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { "X-Nexus": "1", ...(body !== undefined && !raw && { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      ...opts,
    });
  } catch {
    emit("down", true);
    throw new Error("Nexus is not reachable");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

let loading = null;
let again = false;
// Coalesced: a burst of SSE "state" events costs at most two fetches.
export function refresh() {
  if (loading) { again = true; return loading; }
  return (loading = (async () => {
    try {
      do {
        again = false;
        store.state = await api("GET", "/api/state");
        store.byPath = new Map(store.state.notes.map((n) => [n.path, n]));
        emit("down", false);
        emit("state");
      } while (again);
    } finally { loading = null; }
  })());
}

export const topFolder = (path) => (path.includes("/") ? path.slice(0, path.indexOf("/")) : "");
export const enc = encodeURIComponent;
export const rawUrl = (path) => "/raw-file/" + path.split("/").map(enc).join("/");
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
