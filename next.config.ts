import os from "node:os";
import type { NextConfig } from "next";

/**
 * Next blocks cross-origin requests to dev resources (`/_next/*`, the HMR
 * websocket) unless the request's Origin host is allowlisted. Open the app on a
 * LAN IP and that websocket is refused, which makes the dev client fall back to
 * reloading the page — the "creating a room just refreshes" symptom.
 *
 * The list is computed at server start rather than hardcoded, so it follows the
 * machine: DHCP renewals, a different Wi-Fi, VPN adapters, a container bridge.
 *
 * Two layers, because they cover different failures:
 *   1. Every address this machine has right now (exact, including IPv6 and any
 *      public address on a VPS).
 *   2. Wildcards for the private ranges, so an address that changes *while the
 *      server is running* still works without a restart.
 *
 * What this does NOT weaken: the check compares the **Origin/Referer host**, not
 * the address being connected to. A DNS-rebinding page still sends
 * `Origin: http://evil.com`, which matches none of these, so it stays blocked.
 * The patterns below only ever name addresses on your own machine or network.
 *
 * Note: Next matches these by dot-segment with an exact segment count, so
 * `192.168.*.*` works but `192.168.**` does not, and a bare `*` never matches.
 * `**.*` would match every host — it is deliberately not used.
 */
function privateRangePatterns(): string[] {
  const patterns = [
    "127.*.*.*", // loopback
    "10.*.*.*", // RFC1918 /8
    "192.168.*.*", // RFC1918 /16
    "169.254.*.*", // link-local
  ];
  // RFC1918 172.16/12 — one pattern per second octet, since segments are exact.
  for (let i = 16; i <= 31; i++) patterns.push(`172.${i}.*.*`);
  // CGNAT 100.64/10, which is what Tailscale and similar overlays hand out.
  for (let i = 64; i <= 127; i++) patterns.push(`100.${i}.*.*`);
  return patterns;
}

/** Hosts from the environment: a public domain, or a tunnel that changes each run. */
function envOrigins(): string[] {
  const out: string[] = [];
  for (const raw of (process.env.PARLEY_DEV_ORIGINS ?? "").split(",")) {
    const value = raw.trim();
    if (!value) continue;
    try {
      out.push(new URL(value.includes("://") ? value : `https://${value}`).hostname);
    } catch {
      out.push(value);
    }
  }
  // The address friends already use is a good default for the dev allowlist too.
  const shared = process.env.PARLEY_PUBLIC_URL ?? process.env.PUBLIC_URL;
  if (shared) {
    try {
      out.push(new URL(shared.includes("://") ? shared : `https://${shared}`).hostname);
    } catch {
      // A malformed setting is not worth failing the build over.
    }
  }
  return out;
}

export function devOrigins(): string[] {
  const hosts = new Set<string>(["localhost", ...privateRangePatterns(), ...envOrigins()]);

  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address?.address) hosts.add(address.address);
    }
  }

  // People also reach a dev box by name: `my-mac`, `my-mac.local`.
  try {
    const name = os.hostname();
    if (name) {
      hosts.add(name);
      if (!name.includes(".")) hosts.add(`${name}.local`);
    }
  } catch {
    // Some sandboxes refuse hostname lookups; the addresses above still cover it.
  }

  return [...hosts].filter(Boolean);
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  allowedDevOrigins: devOrigins(),

  async headers() {
    return [
      {
        // The bridge script: readable in a browser, and never served stale.
        source: "/parley.cjs",
        headers: [
          { key: "Content-Type", value: "text/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
