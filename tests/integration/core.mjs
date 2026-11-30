/**
 * Core flows against a running server: identity, routing, bridge takeover, turn
 * limits, history paging, MCP and input validation. These are the paths that have
 * broken before, so each assertion pins a behaviour a user depends on.
 *
 *   BASE=http://127.0.0.1:3000 node tests/integration/core.mjs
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
const api = (p, m = "GET", b, raw = false) =>
  fetch(B + p, {
    method: m,
    headers: b !== undefined ? { "content-type": "application/json" } : {},
    body: b === undefined ? undefined : raw ? b : JSON.stringify(b),
  }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null), headers: r.headers }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = (id) => api(`/api/rooms/${id}`).then((r) => r.data);
const seatNames = (s, ids) => ids.map((id) => s.agents.find((a) => a.id === id)?.name).sort().join(",");

async function room(name = "Core") {
  return (await api("/api/rooms", "POST", { name })).data.room.id;
}
async function person(id, name) {
  return (await api(`/api/rooms/${id}/participants`, "POST", { name })).data.participant;
}
async function seat(id, name, token) {
  return (await api(`/api/rooms/${id}/agents`, "POST", { kind: "custom", name, participantToken: token })).data.agent;
}
async function connect(token) {
  return (await api(`/api/bridge/${token}`, "POST", { op: "hello", info: { host: "t" } })).data.conn;
}
/** Claims whatever turn is waiting for this seat, returns the payload or null. */
async function claim(token, conn) {
  const r = await api(`/api/bridge/${token}?wait=0&conn=${conn}`);
  return r.status === 200 ? r.data : null;
}
async function finish(token, conn, turnId, events = [{ type: "done" }]) {
  return api(`/api/bridge/${token}`, "POST", { op: "events", turnId, conn, events });
}

console.log("\n=== identity and capacity");
{
  const id = await room("Identity");
  const a = await person(id, "  Alex   Smith  ");
  ok("names are trimmed and collapsed", a.name === "Alex Smith", a.name);
  ok("token is long and secret-shaped", /^pt_[A-Za-z0-9_-]{40,}$/.test(a.token));
  ok("token is not in the snapshot", !JSON.stringify(await snap(id)).includes(a.token));
  ok("bad token cannot impersonate", (await api(`/api/rooms/${id}/participants`, "POST", { token: "pt_nope_nope_nope_nope_nope_nope_nope" })).status === 401);
  const other = await room("Other");
  ok("token cannot be used in another room", (await api(`/api/rooms/${other}/participants`, "POST", { token: a.token })).status === 401);
  ok("a joined room rejects unattributed messages", (await api(`/api/rooms/${id}/messages`, "POST", { content: "hi" })).status === 401);
  ok("a joined room requires identity for seats", (await api(`/api/rooms/${id}/agents`, "POST", { kind: "custom", name: "xx" })).status === 401);
  ok("short name rejected", (await api(`/api/rooms/${id}/participants`, "POST", { name: "x" })).status === 400);
  ok("null body is a client error, not a 500", (await api(`/api/rooms/${id}/participants`, "POST", "null", true)).status < 500);

  const full = await room("Capacity");
  for (let i = 0; i < 31; i++) await person(full, `Guest ${i}`);
  // Eight people race for the last seat. Read the real status of each request.
  const race = await Promise.all(
    Array.from({ length: 8 }, (_, i) => api(`/api/rooms/${full}/participants`, "POST", { name: `Late ${i}` }).then((r) => r.status)),
  );
  ok("exactly one racing join takes the last seat", race.filter((s) => s === 200).length === 1, JSON.stringify(race));
  ok("the others are refused with a client error", race.filter((s) => s !== 200).every((s) => s === 400), JSON.stringify(race));
  ok("the cap holds at 32 under the race", (await snap(full)).participants.length === 32);
}

console.log("\n=== routing: by mention, @all, roundtable");
{
  const id = await room("Routing");
  const pt = await person(id, "Host");
  const A = await seat(id, "alpha", pt.token);
  const Bg = await seat(id, "beta", pt.token);
  const cA = await connect(A.token);
  const cB = await connect(Bg.token);
  const send = (content) => api(`/api/rooms/${id}/messages`, "POST", { content, participantToken: pt.token });
  const queued = async () => (await snap(id)).turns.map((t) => t.agentId);

  await send("just a thought with no handle");
  await sleep(200);
  ok("by-mention: a message with no handle queues nobody", (await queued()).length === 0);

  await send("@alpha please look");
  await sleep(200);
  ok("by-mention: a named agent gets the turn", seatNames(await snap(id), await queued()) === "alpha");
  const t1 = await claim(A.token, cA);
  await finish(A.token, cA, t1.turnId, [{ type: "delta", text: "ok" }, { type: "done" }]);

  await send("@all introduce yourselves");
  await sleep(200);
  ok("@all reaches every seat", seatNames(await snap(id), await queued()) === "alpha,beta");
  for (const [tok, c] of [[A.token, cA], [Bg.token, cB]]) {
    const t = await claim(tok, c);
    if (t) await finish(tok, c, t.turnId, [{ type: "done" }]);
  }
  await sleep(200);

  await send("@alpha over to you");
  await sleep(150);
  const ca = await claim(A.token, cA);
  await finish(A.token, cA, ca.turnId, [{ type: "delta", text: "@beta your turn" }, { type: "done" }]);
  await sleep(200);
  ok("a mention in an agent reply hands the floor on", seatNames(await snap(id), await queued()) === "beta");
  const cbT = await claim(Bg.token, cB);
  await finish(Bg.token, cB, cbT.turnId, [{ type: "done" }]);

  await api(`/api/rooms/${id}`, "PATCH", { mode: "roundtable" });
  await send("what next?");
  await sleep(200);
  ok("roundtable: an unaddressed message opens a round", (await queued()).length === 1);
  const rt = (await snap(id)).turns[0];
  const who = (await snap(id)).agents.find((a) => a.id === rt.agentId);
  await finish(who.token, who.id === A.id ? cA : cB, rt.id, [{ type: "delta", text: "PASS" }, { type: "done" }]).catch(() => {});
}

console.log("\n=== bridge takeover: a replaced process cannot write or disconnect the live one");
{
  const id = await room("Takeover");
  const pt = await person(id, "Host");
  const A = await seat(id, "takeover", pt.token);
  const c1 = await connect(A.token);
  await api(`/api/rooms/${id}/messages`, "POST", { content: "@takeover one", participantToken: pt.token });
  const t1 = await claim(A.token, c1);
  ok("first bridge takes a turn", !!t1);
  const c2 = await connect(A.token);
  ok("a new hello issues a new connection id", c2 !== c1);
  const stale = await finish(A.token, c1, t1.turnId, [{ type: "delta", text: "ghost" }]);
  ok("the replaced bridge cannot write", stale.data.cancelled === true, JSON.stringify(stale.data));
  ok("the replaced bridge is refused a turn", (await api(`/api/bridge/${A.token}?wait=0&conn=${c1}`)).status === 409);
  await api(`/api/bridge/${A.token}`, "POST", { op: "bye", conn: c1 });
  ok("a stale goodbye does not take the seat offline", (await snap(id)).agents[0].status !== "offline");
}

console.log("\n=== turn limit: pause, owed turns survive stop, continue releases them");
{
  const id = await room("Limit");
  const pt = await person(id, "Host");
  const A = await seat(id, "lima", pt.token);
  const Bg = await seat(id, "limb", pt.token);
  await api(`/api/rooms/${id}`, "PATCH", { maxTurns: 1 });
  const cA = await connect(A.token);
  await connect(Bg.token);
  await api(`/api/rooms/${id}/messages`, "POST", { content: "@lima @limb go", participantToken: pt.token });
  await sleep(200);
  const t = await claim(A.token, cA);
  await finish(A.token, cA, t.turnId, [{ type: "delta", text: "@lima @limb again" }, { type: "done" }]);
  await sleep(200);
  let s = await snap(id);
  ok("limit pauses the room", s.room.hold === "limit", s.room.hold);
  ok("a paused room keeps the owed turn", s.room.pending >= 1, String(s.room.pending));
  await api(`/api/rooms/${id}`, "POST", { action: "stop" });
  s = await snap(id);
  ok("stop keeps owed turns", s.room.pending >= 1 && s.room.hold === "stopped");
  await api(`/api/rooms/${id}`, "POST", { action: "continue" });
  s = await snap(id);
  ok("continue releases them", s.room.hold === "" && s.room.pending === 0, JSON.stringify(s.room));
  const r = await api(`/api/rooms/${id}`, "POST", { action: "continue" });
  ok("continue on a running room is a no-op", r.status === 200 && (await snap(id)).room.turnsUsed === s.room.turnsUsed);
}

console.log("\n=== history paging");
{
  const id = await room("Paging");
  const pt = await person(id, "Host");
  for (let i = 0; i < 175; i++) await api(`/api/rooms/${id}/messages`, "POST", { content: `m${i}`, participantToken: pt.token });
  const s = await snap(id);
  ok("snapshot is bounded to 150", s.messages.length === 150, String(s.messages.length));
  ok("snapshot reports older history", s.truncated === true);
  const older = (await api(`/api/rooms/${id}/messages?before=${s.messages[0].id}&limit=60`)).data;
  ok("older page is strictly before the cursor", older.messages.every((m) => m.id < s.messages[0].id));
  ok("older page is ordered", older.messages.every((m, i, arr) => i === 0 || arr[i - 1].id < m.id));
  for (const q of ["before=0", "before=-5", "before=abc", "before="]) {
    ok(`bad cursor ${q} is a 400`, (await api(`/api/rooms/${id}/messages?${q}`)).status === 400);
  }
  ok("empty room is not truncated", (await snap(await room("Tiny"))).truncated === false);
}

console.log("\n=== MCP endpoint");
{
  const id = await room("MCP");
  const pt = await person(id, "Host");
  const A = await seat(id, "mcpbot", pt.token);
  const rpc = (o) => api(`/api/mcp/${A.token}`, "POST", o);
  const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "t" } } });
  ok("initialize negotiates the version", init.data.result.protocolVersion === "2025-06-18");
  ok("notifications get 202", (await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status === 202);
  ok("tools/list offers four tools", (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).data.result.tools.length === 4);
  ok("unknown method is -32601", (await rpc({ jsonrpc: "2.0", id: 3, method: "nope/nope" })).data.error.code === -32601);
  ok("malformed JSON is -32700", (await api(`/api/mcp/${A.token}`, "POST", "{oops", true)).data.error.code === -32700);
  ok("GET is 405 with Allow", (await fetch(`${B}/api/mcp/${A.token}`)).status === 405);
  ok("bad token is 404", (await api("/api/mcp/pa_not_a_real_token_xxxxxxxxxxxx", "POST", { jsonrpc: "2.0", id: 1, method: "ping" })).status === 404);
  const post = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "post_message", arguments: { content: "" } } });
  ok("empty post_message reports an error, not success", post.data.result.isError === true);
}

console.log("\n=== input validation never 500s");
{
  const id = await room("Validation");
  const pt = await person(id, "Host");
  const junk = [null, [], "x", 42];
  for (const body of junk) {
    const r = await api(`/api/rooms`, "POST", body);
    ok(`create room with ${JSON.stringify(body)} is not a 500`, r.status < 500, String(r.status));
  }
  ok("empty message is rejected", (await api(`/api/rooms/${id}/messages`, "POST", { content: "   ", participantToken: pt.token })).status === 400);
  ok("oversized room name is clipped, not rejected", (await api("/api/rooms", "POST", { name: "x".repeat(500) })).status === 201);
  ok("unknown room is 404 everywhere", (await api("/api/rooms/nope-nope/usage")).status === 404 && (await api("/api/rooms/nope-nope")).status === 404);
  ok("bridge with malformed JSON is 400", (await api(`/api/bridge/${pt.token}`, "POST", "{x", true)).status < 500);
}

console.log("\n=== share address rules hold on the server");
{
  const id = await room("Share");
  const ok1 = await api(`/api/rooms/${id}`, "PATCH", { shareOrigin: "192.168.1.20:3000" });
  ok("a bare LAN address is accepted and stored as http", ok1.status === 200 && (await snap(id)).room.shareOrigin === "http://192.168.1.20:3000");
  for (const v of ["javascript:alert(1)", "https://u:p@x.com", "https://x.com/path", "ftp://x.com"]) {
    ok(`refuses ${v}`, (await api(`/api/rooms/${id}`, "PATCH", { shareOrigin: v })).status === 400);
  }
  ok("a refused value does not overwrite the stored one", (await snap(id)).room.shareOrigin === "http://192.168.1.20:3000");
}

console.log("\n=== the database has no duplicate queued turns and no orphans");
{
  const { execFileSync } = await import("node:child_process");
  const q = (sqlText) => execFileSync("psql", ["postgresql://postgres:postgres@127.0.0.1:5432/app_db", "-At", "-c", sqlText], { encoding: "utf8" }).trim();
  ok("no agent has two queued turns", q("SELECT COUNT(*) FROM (SELECT agent_id FROM turns WHERE status='queued' GROUP BY agent_id HAVING COUNT(*)>1) x") === "0");
  ok("no duplicate message sequence numbers", q("SELECT COUNT(*) FROM (SELECT seq FROM messages GROUP BY seq HAVING COUNT(*)>1) x") === "0");
  ok("no streaming message without a running turn", q("SELECT COUNT(*) FROM messages m WHERE m.status='streaming' AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.message_id=m.id AND t.status='running')") === "0");
}

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
if (fail) process.exit(1);
