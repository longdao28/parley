/**
 * How to turn "where I am looking at this app" into "where someone else can
 * reach it". A self-hoster often opens the app at localhost, which produces
 * links and bridge commands that only work on their own machine.
 *
 * Pure functions, safe on the server and in the browser.
 */

/** Hostnames that are reachable from this machine only. */
const LOOPBACK_HOST = /^(?:localhost|0|127(?:\.\d{1,3}){3}|\[::1\]|\[::\])$/i;
/** Hostnames reachable only from the same network or VPN (Tailscale, home lab). */
const PRIVATE_HOST =
  /^(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})$/;

export type OriginKind = "public" | "private" | "loopback";

/**
 * A bare address on a local network is almost always plain http (a self-hosted
 * server with no TLS), while a bare public hostname is almost always https.
 */
const PLAIN_HTTP_ADDRESS =
  /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]|[a-z0-9-]+\.local)(?::\d{1,5})?$/i;

/**
 * Accepts what a person actually types — "parley.example.com",
 * "https://parley.example.com/", "http://192.168.1.5:3000" — and returns a
 * canonical origin, or null if it can never work as a share address.
 *
 * A bare hostname is treated as https; a bare IP address or localhost (with or
 * without a port) is treated as http, which is what a LAN self-host actually is.
 */
export function normalizeShareOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 200) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  const scheme = PLAIN_HTTP_ADDRESS.test(value.split("/")[0]) ? "http" : "https";
  const candidate = hasScheme ? value : `${scheme}://${value}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  // A path, query or fragment means the person pasted a full link, not an address.
  if (url.pathname !== "/" || url.search || url.hash) return null;
  if (!url.hostname) return null;
  return `${url.protocol}//${url.host}`;
}

/** True when a bare address would be filled in with http rather than https. */
export function prefersPlainHttp(address: string): boolean {
  return PLAIN_HTTP_ADDRESS.test(address.trim().split("/")[0]);
}

/** Whether an address can be reached by someone on another machine. */
export function classifyOrigin(origin: string): OriginKind {
  let hostname: string;
  try {
    hostname = new URL(origin).hostname;
  } catch {
    return "public";
  }
  if (LOOPBACK_HOST.test(hostname)) return "loopback";
  if (PRIVATE_HOST.test(hostname)) return "private";
  return "public";
}

/**
 * The address used to build everything that leaves this browser: the invite
 * link, the bridge command, the MCP endpoint.
 *
 * An address the host set on the room always wins, then a deployment-wide
 * `PARLEY_PUBLIC_URL`, then however this browser reached the app.
 */
export function resolveShareOrigin(
  saved: string | null | undefined,
  fallback: string | null | undefined,
  browserOrigin: string,
): string {
  if (saved) return saved;
  if (fallback) return fallback;
  return browserOrigin;
}

export const ORIGIN_INPUT_HINT =
  "The address your friend types into their browser, for example https://parley.example.com — not localhost.";
