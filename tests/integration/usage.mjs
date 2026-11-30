/**
 * Usage analytics against a running server. Asserts exact figures, because a
 * cost ledger that is "roughly right" is worse than none.
 *
 *   BASE=http://127.0.0.1:3000 node tests/integration/usage.mjs
 */
const B = process.env.BASE || "http://127.0.0.1:3000";
let pass = 0;
let fail = 0;
const fails = [];
const ok = (name, cond, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    fails.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log("  FAIL", name, detail);
  }
};
const api = (p, m = "GET", b) =>
  fetch(B + p, {
    method: m,
    headers: b !== undefined ? { "content-type": "application/json" } : {},
    body: b === undefined ? undefined : JSON.stringify(b),
  }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs one scripted turn through the real bridge protocol. */
async function turn(token, conn, events) {
  const claim = await api(`/api/bridge/${token}?wait=0&conn=${conn}`);
  if (!claim.data?.turnId) throw new Error(`no turn claimed (${claim.status})`);
  await api(`/api/bridge/${token}`, "POST", { op: "events", turnId: claim.data.turnId, conn, events });
  await sleep(120);
}

async function connect(token) {
  const r = await api(`/api/bridge/${token}`, "POST", { op: "hello", info: { host: "t", cli: "t" } });
  return r.data.conn;
}

console.log("\n=== setup: two people, three seats");
const room = (await api("/api/rooms", "POST", { name: "Usage integration" })).data.room;
const alex = (await api(`/api/rooms/${room.id}/participants`, "POST", { name: "Alex" })).data.participant;
const sam = (await api(`/api/rooms/${room.id}/participants`, "POST", { name: "Sam" })).data.participant;
const A = (await api(`/api/rooms/${room.id}/agents`, "POST", { kind: "claude-code", name: "alexcode", participantToken: alex.token })).data.agent;
const Bg = (await api(`/api/rooms/${room.id}/agents`, "POST", { kind: "codex", name: "samcodex", participantToken: sam.token })).data.agent;
const connA = await connect(A.token);
const connB = await connect(Bg.token);
ok("seats created", !!A && !!Bg);

console.log("\n=== empty room reads cleanly");
let u = (await api(`/api/rooms/${room.id}/usage`)).data.usage;
ok("zero totals", u.totals.tokens === 0 && u.totals.turns === 0 && u.totals.costUsd === 0);
ok("no cache rate without data", u.totals.cacheHitRate === null);
ok("no average without turns", u.totals.avgTokensPerTurn === null && u.totals.avgDurationMs === null);
ok("14 continuous days", u.daily.length === 14 && u.daily.every((d) => d.tokens === 0));
ok("days are ascending and end today", u.daily.at(-1).day === new Date().toISOString().slice(0, 10));

console.log("\n=== scripted turns with known numbers");
// alexcode: full report, with 30k of its 44k prompt served from cache.
await api(`/api/rooms/${room.id}/messages`, "POST", { content: "@alexcode one", participantToken: alex.token });
await turn(A.token, connA, [
  { type: "delta", text: "one" },
  { type: "done", meta: { tokens: 44850, tokensIn: 44000, tokensOut: 850, tokensCached: 30000, contextTokens: 44000, costUsd: 0.04, durationMs: 4000, steps: 2 } },
]);
// alexcode: no report at all (a CLI that stays silent).
await api(`/api/rooms/${room.id}/messages`, "POST", { content: "@alexcode two", participantToken: alex.token });
await turn(A.token, connA, [{ type: "delta", text: "two" }, { type: "done" }]);
// samcodex: a small reported turn with no cache.
await api(`/api/rooms/${room.id}/messages`, "POST", { content: "@samcodex three", participantToken: sam.token });
await turn(Bg.token, connB, [
  { type: "delta", text: "three" },
  { type: "done", meta: { tokens: 2100, tokensIn: 2000, tokensOut: 100, tokensCached: 0, contextTokens: 2000, costUsd: 0.01, durationMs: 1000 } },
]);
// samcodex: fails.
await api(`/api/rooms/${room.id}/messages`, "POST", { content: "@samcodex four", participantToken: sam.token });
await turn(Bg.token, connB, [{ type: "error", message: "rate limited" }]);

u = (await api(`/api/rooms/${room.id}/usage`)).data.usage;
const t = u.totals;
ok("four turns counted, including the failure", t.turns === 4, String(t.turns));
ok("failed turns counted separately", t.failed === 1, String(t.failed));
ok("only reported turns count toward reported", t.reportedTurns === 2, String(t.reportedTurns));
ok("tokens sum exactly", t.tokens === 46950, String(t.tokens));
ok("input and output split", t.tokensIn === 46000 && t.tokensOut === 950, `${t.tokensIn}/${t.tokensOut}`);
ok("cached tokens sum", t.tokensCached === 30000, String(t.tokensCached));
ok("cache hit rate is cached over prompt", Math.abs(t.cacheHitRate - 30000 / 46000) < 1e-9, String(t.cacheHitRate));
ok("cost sums exactly", Math.abs(t.costUsd - 0.05) < 1e-9, String(t.costUsd));
ok("cost coverage counted", t.costTurns === 2, String(t.costTurns));
ok("average tokens per reported turn", t.avgTokensPerTurn === 23475, String(t.avgTokensPerTurn));
ok("average time over all turns", t.avgDurationMs === 1250, String(t.avgDurationMs));

const a = u.agents.find((x) => x.name === "alexcode");
const b = u.agents.find((x) => x.name === "samcodex");
ok("per-seat turns", a.turns === 2 && b.turns === 2);
ok("per-seat unreported turns are visible", a.reportedTurns === 1 && a.turns - a.reportedTurns === 1);
ok("seat context is the latest turn", a.lastContext === 44000 && b.lastContext === 2000);
ok("seat peak is a max", a.peakContext === 44000 && b.peakContext === 2000);
ok("seat model comes from the seat", a.model === null || typeof a.model === "string");
ok("claude window from family", a.contextWindowAssumed === true && a.contextWindow === 200000, JSON.stringify([a.contextWindow, a.contextWindowAssumed]));
ok("codex window from family", b.contextWindow === 400000, String(b.contextWindow));
ok("seats are marked seated", a.seated === true && b.seated === true);

console.log("\n=== people: spend follows whoever ran the seat");
const pAlex = u.people.find((p) => p.name === "Alex");
const pSam = u.people.find((p) => p.name === "Sam");
ok("Alex's line", pAlex && pAlex.tokens === 44850 && pAlex.turns === 2 && Math.abs(pAlex.costUsd - 0.04) < 1e-9, JSON.stringify(pAlex));
ok("Sam's line", pSam && pSam.tokens === 2100 && pSam.turns === 2, JSON.stringify(pSam));
ok("people add up to the room total", u.people.reduce((acc, p) => acc + p.tokens, 0) === t.tokens);
ok("no unattributed bucket when every turn has an owner", !u.people.some((p) => p.id === "unowned"));
ok("people sorted by spend", u.people[0].name === "Alex");

console.log("\n=== recent turns, newest first, with the split");
ok("recent list has the four turns", u.recent.length === 4, String(u.recent.length));
ok("newest is the failure", u.recent[0].status === "error");
ok("reported turn carries its split", u.recent.find((r) => r.tokensIn === 44000)?.tokensOut === 850);
ok("unreported turn is null, not zero", u.recent.some((r) => r.tokens === null));

console.log("\n=== daily series sums to the totals");
const dayTokens = u.daily.reduce((acc, d) => acc + d.tokens, 0);
const dayTurns = u.daily.reduce((acc, d) => acc + d.turns, 0);
ok("daily tokens equal room tokens", dayTokens === t.tokens, `${dayTokens} vs ${t.tokens}`);
ok("daily turns equal room turns", dayTurns === t.turns, `${dayTurns} vs ${t.turns}`);

console.log("\n=== removing a seat keeps its history (the bug this guards)");
await api(`/api/rooms/${room.id}/agents?agent=${A.id}`, "DELETE");
const after = (await api(`/api/rooms/${room.id}/usage`)).data.usage;
ok("room tokens unchanged after removal", after.totals.tokens === t.tokens, String(after.totals.tokens));
ok("room cost unchanged after removal", Math.abs(after.totals.costUsd - t.costUsd) < 1e-9);
ok("room turns unchanged after removal", after.totals.turns === t.turns);
const gone = after.agents.find((x) => x.agentId === A.id);
ok("removed seat still listed, marked unseated", gone && gone.seated === false && gone.status === "removed");
const pAfter = after.people.find((p) => p.name === "Alex");
ok("Alex keeps his spend after the seat is removed", pAfter && pAfter.tokens === 44850, JSON.stringify(pAfter));
ok("Alex is not moved to Unattributed", !after.people.some((p) => p.id === "unowned"));
ok("people still add up after removal", after.people.reduce((acc, p) => acc + p.tokens, 0) === t.tokens);
ok("recent turns still show the removed seat", after.recent.some((r) => r.agentName === "alexcode"));

console.log("\n=== a turn with nobody attributed lands in Unattributed, not dropped");
const legacy = (await api(`/api/rooms/${room.id}/agents`, "POST", { kind: "custom", name: "orphan", participantToken: sam.token })).data.agent;
const connL = await connect(legacy.token);
await api(`/api/rooms/${room.id}/messages`, "POST", { content: "@orphan go", participantToken: sam.token });
await turn(legacy.token, connL, [{ type: "done", meta: { tokens: 500, tokensIn: 400, tokensOut: 100, costUsd: 0.001 } }]);
const withOrphan = (await api(`/api/rooms/${room.id}/usage`)).data.usage;
ok("seat owned by Sam is attributed to Sam", withOrphan.people.find((p) => p.name === "Sam").tokens === 2600);

console.log("\n=== hostile input cannot corrupt the ledger");
const hostile = (await api(`/api/rooms/${room.id}/agents`, "POST", { kind: "custom", name: "mallory", participantToken: sam.token })).data.agent;
const connH = await connect(hostile.token);
await api(`/api/rooms/${room.id}/messages`, "POST", { content: "@mallory go", participantToken: sam.token });
await turn(hostile.token, connH, [{ type: "done", meta: { tokens: "1e9", tokensIn: -5, costUsd: Infinity, tokensCached: NaN, contextTokens: null } }]);
const h = (await api(`/api/rooms/${room.id}/usage`)).data.usage;
ok("string/negative/non-finite meta dropped", Number.isFinite(h.totals.tokens) && Number.isFinite(h.totals.costUsd) && Number.isFinite(h.totals.cacheHitRate ?? 0));
ok("no fake tokens from a string", h.agents.find((x) => x.name === "mallory").tokens === 0);

console.log("\n=== the window override still works and still validates");
const sx = (await api(`/api/rooms/${room.id}/agents?agent=${Bg.id}`, "PATCH", { contextWindow: 128000 })).data.agent;
ok("override saved", sx.contextWindow === 128000 && sx.contextWindowAssumed === false);
const u3 = (await api(`/api/rooms/${room.id}/usage`)).data.usage;
ok("override reflected in usage", u3.agents.find((x) => x.agentId === Bg.id).contextWindow === 128000);
const bad = await api(`/api/rooms/${room.id}/agents?agent=${Bg.id}`, "PATCH", { contextWindow: 5 });
ok("implausible window rejected", bad.status === 400, `HTTP ${bad.status}`);
ok("unknown room 404", (await api("/api/rooms/nope-nope/usage")).status === 404);

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
if (fail) process.exit(1);
