/**
 * Share-address rules: how a typed address becomes the origin that links,
 * bridge commands and MCP endpoints are built from.
 *
 *   npx tsx tests/origin.test.ts
 */
import { classifyOrigin, normalizeShareOrigin, prefersPlainHttp, resolveShareOrigin } from "../src/lib/origin";

let pass = 0;
let fail = 0;
const fails: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    fails.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log("  FAIL", name, detail);
  }
};

console.log("\n=== normalizeShareOrigin");
const cases: Array<[string, string | null]> = [
  // Bare public hostnames are https.
  ["parley.example.com", "https://parley.example.com"],
  ["https://parley.example.com", "https://parley.example.com"],
  ["https://parley.example.com/", "https://parley.example.com"],
  ["parley.example.com:8443", "https://parley.example.com:8443"],
  // Bare local addresses are http: a self-hosted server has no TLS.
  ["192.168.1.5:3000", "http://192.168.1.5:3000"],
  ["10.0.0.5", "http://10.0.0.5"],
  ["100.64.0.3:3000", "http://100.64.0.3:3000"],
  ["localhost:3000", "http://localhost:3000"],
  ["localhost", "http://localhost"],
  ["[::1]:8080", "http://[::1]:8080"],
  ["myhost.local:3000", "http://myhost.local:3000"],
  // An explicit scheme always wins.
  ["  http://192.168.1.5:3000  ", "http://192.168.1.5:3000"],
  ["https://192.168.1.5:3000", "https://192.168.1.5:3000"],
  ["https://x.com/ ", "https://x.com"],
  // Refused: not an address someone else could open.
  ["user:pass@x.com", null],
  ["https://user:pass@x.com", null],
  ["https://x.com/room", null],
  ["https://x.com?a=1", null],
  ["https://x.com#frag", null],
  ["ftp://x.com", null],
  ["javascript:alert(1)", null],
  ["", null],
  ["   ", null],
  ["not a url at all", null],
  ["http://", null],
  ["x".repeat(300), null],
];
for (const [input, want] of cases) {
  const got = normalizeShareOrigin(input);
  ok(`normalize ${JSON.stringify(input)}`, got === want, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
}

console.log("\n=== prefersPlainHttp");
for (const [input, want] of [
  ["192.168.1.5:3000", true],
  ["localhost", true],
  ["[::1]:3000", true],
  ["box.local", true],
  ["10.0.0.5/path", true],
  ["parley.example.com", false],
  ["example.com:3000", false],
] as Array<[string, boolean]>) {
  ok(`prefersPlainHttp ${input}`, prefersPlainHttp(input) === want, String(prefersPlainHttp(input)));
}

console.log("\n=== classifyOrigin");
for (const [input, want] of [
  ["http://localhost:3000", "loopback"],
  ["http://127.0.0.1:3000", "loopback"],
  ["http://[::1]:3000", "loopback"],
  ["http://192.168.1.5:3000", "private"],
  ["http://10.0.0.5:3000", "private"],
  ["http://100.64.0.3:3000", "private"],
  ["http://172.16.0.1:3000", "private"],
  ["http://169.254.1.1", "private"],
  ["https://parley.example.com", "public"],
  ["https://1.2.3.4", "public"],
  ["garbage", "public"],
] as Array<[string, "loopback" | "private" | "public"]>) {
  ok(`classify ${input}`, classifyOrigin(input) === want, classifyOrigin(input));
}

console.log("\n=== resolveShareOrigin");
ok("saved beats env", resolveShareOrigin("https://a.com", "https://b.com", "http://localhost:3000") === "https://a.com");
ok("env beats browser", resolveShareOrigin(null, "https://b.com", "http://localhost:3000") === "https://b.com");
ok("browser is the last resort", resolveShareOrigin(null, null, "http://localhost:3000") === "http://localhost:3000");
ok("empty string counts as unset", resolveShareOrigin("", "https://b.com", "x") === "https://b.com");

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
if (fail) process.exit(1);
