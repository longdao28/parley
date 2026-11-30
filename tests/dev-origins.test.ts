/**
 * The dev-origin allowlist must cover however this machine is reached, without
 * ever allowlisting an arbitrary internet host (that is the DNS-rebinding hole).
 *
 *   npx tsx tests/dev-origins.test.ts
 */
import os from "node:os";
import { isCsrfOriginAllowed } from "next/dist/server/app-render/csrf-protection.js";
import { devOrigins } from "../next.config";

let pass = 0;
let fail = 0;
const fails: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else { fail++; fails.push(`${name}${detail ? ` — ${detail}` : ""}`); console.log("  FAIL", name, detail); }
};

const allowed = devOrigins();
const permits = (host: string) => isCsrfOriginAllowed(host, allowed);

console.log(`computed ${allowed.length} dev origins`);

console.log("\n=== every address this machine has is allowed");
for (const addresses of Object.values(os.networkInterfaces())) {
  for (const a of addresses ?? []) {
    if (a?.address) ok(`own address ${a.address}`, permits(a.address), "not allowed");
  }
}

console.log("\n=== local and private addresses work without a restart");
for (const host of [
  "localhost", "127.0.0.1", "127.5.5.5",
  "192.168.0.7", "192.168.1.20", "192.168.250.250",
  "10.0.0.3", "10.255.1.9",
  "172.16.0.1", "172.20.5.9", "172.31.255.254",
  "169.254.0.21",
  "100.64.0.1", "100.100.50.25", "100.127.1.1",
]) {
  ok(`private ${host}`, permits(host), "not allowed");
}

console.log("\n=== internet hosts stay blocked (DNS rebinding)");
for (const host of [
  "evil.com", "attacker.example.com", "evil.com.", "8.8.8.8", "1.1.1.1",
  "172.15.0.1", "172.32.0.1", "100.63.0.1", "100.128.0.1", "11.0.0.1",
  "192.169.1.1", "169.253.0.1", "sub.evil.com",
]) {
  ok(`blocks ${host}`, !permits(host), "was allowed");
}

console.log("\n=== shape");
ok("no bare wildcard (would match nothing)", !allowed.includes("*"));
ok("no catch-all pattern", !allowed.some((p) => p === "**" || p === "**.*" || p === "*.*"));
ok("no empty entries", allowed.every((p) => typeof p === "string" && p.length > 0));
ok("no duplicates", new Set(allowed).size === allowed.length);
ok("localhost always present", allowed.includes("localhost"));

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
if (fail) process.exit(1);
