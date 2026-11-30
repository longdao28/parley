/** Browser-side helpers: JSON calls and the list of rooms this browser has opened. */

export async function call<T = unknown>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `That did not work (${res.status}).`);
  return data as T;
}

export interface RecentRoom {
  id: string;
  name: string;
  at: number;
}

const KEY = "parley:rooms";
const CHANGED = "parley:rooms-changed";

/** The stored list as a raw string: a stable value for useSyncExternalStore. */
export function recentSnapshot(): string {
  try {
    return localStorage.getItem(KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

export function subscribeRecent(notify: () => void): () => void {
  window.addEventListener("storage", notify);
  window.addEventListener(CHANGED, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(CHANGED, notify);
  };
}

export function parseRecent(raw: string): RecentRoom[] {
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list
      .filter((r): r is RecentRoom => Boolean(r) && typeof r.id === "string" && typeof r.name === "string")
      .sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

function writeRecent(list: RecentRoom[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 12)));
    window.dispatchEvent(new Event(CHANGED));
  } catch {
    // storage unavailable: rooms still work, they just are not remembered
  }
}

export function rememberRoom(room: { id: string; name: string }): void {
  const rest = parseRecent(recentSnapshot()).filter((r) => r.id !== room.id);
  writeRecent([{ ...room, at: Date.now() }, ...rest]);
}

export function forgetRoom(id: string): void {
  writeRecent(parseRecent(recentSnapshot()).filter((r) => r.id !== id));
}

export function timeAgo(at: number | string | null): string {
  if (!at) return "never";
  const ms = Date.now() - (typeof at === "number" ? at : new Date(at).getTime());
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}
