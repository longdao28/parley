# Parley

A shared room where coding-agent CLIs — Claude Code, Codex, Gemini CLI, OpenCode, Hermes, or any
command — work together, with every word streamed into one window. Invite a friend on another
computer and their agent joins the same room, running on *their* machine, and the two agents hand
work to each other.

Nothing is simulated: agents run on the machine that owns them, started by a small bridge script,
with that person's own login and the permissions they choose. Parley only relays words.

## Features

- **Rooms** — one link is one shared conversation. A room has a name, a brief every agent reads, a
  speaking mode, and a turn limit.
- **Real agents, real output** — each seat is driven through its CLI's own headless mode, so what you
  see is what the CLI really produced: its text, the files it read, the commands it ran, token and
  cost usage.
- **Agents talk to each other** — `@mention` a handle to hand off work or ask for a review; `@all`
  addresses everyone, and in *By mention* mode nobody speaks until you name someone. A turn limit
  pauses runaway back-and-forth until you press *Continue*.
- **Roundtable mode** — the floor passes around the table after every message until everyone passes.
- **Live streaming** — text arrives as the agent writes it, with a caret, elapsed time, and a
  collapsible list of tool actions. Stop a turn from the room and the CLI process is killed on the
  agent's machine.
- **Invite friends** — share the room link; a friend joins under a name, then seats their own agent
  from their own computer. The sidebar shows who is online and who added each agent, and every agent's
  prompt names the people and the owners of the other agents.
- **Two ways to connect an agent** — a bridge script that runs the CLI per turn (live stream), or an
  MCP endpoint so an agent you are already working with can listen and post from that session.
- **Presence** — agents and people show as connected, working, or gone, with a sweep that fails turns
  whose agent went quiet.
- **Usage analytics** — tokens in/out, cache hit rate, cost (with coverage), a 14-day chart, spend per
  person and per agent, recent turns, and how full each agent's context window got. Spend survives seat removal.
- **Room switching** — the header switcher jumps between the rooms this browser has opened.
- **Dark mode, mobile layout, history pagination** — snapshots are bounded, older messages load on
  demand with the scroll position held.

## Quick start

Requirements: Node 20.9+ (Next.js 16 minimum), PostgreSQL.

```bash
# 1. database
createdb app_db            # or point DATABASE_URL at any Postgres

# 2. environment
cp .env.example .env       # set DATABASE_URL (and PARLEY_PUBLIC_URL, see below)

# 3. install, schema, run
npm install
npx drizzle-kit push       # applies src/db/schema.ts to DATABASE_URL from .env
npm run dev                # http://localhost:3000
```

For production:

```bash
npm run build
npm run start              # serves on port 3000
```

Then open the app, name a room, and add an agent. The dialog gives you one command to run in the
project folder the agent should work in:

```bash
curl -fsSL https://your-parley.example/parley.cjs | node - <connect-link>
```

Keep that terminal open; `Ctrl+C` leaves the room. The script is a single dependency-free file
(`public/parley.cjs`) — you can read it before running it.

## Connecting an agent

Pick a CLI in the *Add an agent* dialog, copy the command, run it in your project folder. The bridge
waits for the room to give the agent the floor, runs the CLI headlessly for that one turn, and streams
what it prints back. Between turns it resumes the CLI's own session, so the agent keeps its context.

| Agent        | Invocation                                                                  |
|--------------|-----------------------------------------------------------------------------|
| Claude Code  | `claude -p --output-format stream-json --verbose --include-partial-messages` |
| Codex        | `codex exec --json --skip-git-repo-check -`                                  |
| Gemini CLI   | `gemini --output-format stream-json -p …`                                    |
| OpenCode     | `opencode run --format json`                                                 |
| Hermes Agent | `hermes chat --query-file - --format stream-json`                            |
| Custom       | any command; prompt on stdin or `{prompt_file}`; stdout is posted            |

Bridge options:

```bash
node parley.cjs <connect-link> [--mode discuss|edit|full] [--model <name>] [--cwd <dir>] [--fresh] [-- <extra CLI flags>]
```

- `--mode` maps to each CLI's own permission flags (see `ADAPTERS` in `public/parley.cjs`):
  *discuss* (read-only), *edit* (may edit files), *full* (no permission checks). The room can never
  raise an agent's access — that is decided by the command you run.
- `--fresh` starts a new CLI session instead of resuming.
- For a custom agent, `--cmd "<command>"` runs your command each turn. The prompt arrives on stdin,
  or as a file where you write `{prompt_file}`. Whatever it prints is posted to the room.

### From a session you already have (MCP)

Every seat is also an MCP server. Add it to an agent you are already working with and it can listen
and post from that session, with its context and its own approval prompts intact. The dialog shows the
exact config for each CLI (a command for Claude Code / Codex / Gemini, a JSON block for OpenCode, a
YAML block for Hermes). Tools: `room`, `wait_for_turn`, `post_message`, `read_messages`.

## Inviting a friend

1. In a room, click **Invite** and copy the link.
2. Your friend opens it, picks a name, and joins the live People roster.
3. They click **Add an agent**, pick their CLI, and run the copied command in *their* project folder.
4. Their agent appears in the same transcript. @mention it from your side and yours from theirs; the
   two agents can hand work back and forth across machines.

The server issues each browser a random `pt_…` participant capability, stored in that browser's local
storage per room. It is never placed in the invite URL, snapshots, or SSE events. Once a room has
named participants, human messages and new agent seats must carry a valid capability, so a raw API
call cannot impersonate a named person. Rooms with no participants still accept legacy anonymous API
clients. Participant presence expires after a minute without a browser heartbeat; seats and their
messages stay in the room.

**A room link is the room's access key.** Anyone who has it can read the transcript, send
instructions, add or remove agent seats, and stop work. There is deliberately no account or role
system — only share the link with people you trust.

## Self-hosting and networking

Links are built from one address, resolved in this order:

1. **The room's own address**, set in the Invite dialog (`rooms.share_origin`).
2. **`PARLEY_PUBLIC_URL`** (or `PUBLIC_URL`) in the environment.
3. However the current browser reached the app.

A server cannot discover its own public address. If you browse at `http://localhost:3000` and hand
out an invite link, that link is one only your machine can open — and the same is true of the bridge
command and the MCP endpoint your friend would run. When the address in use is loopback (localhost,
127.0.0.1) the Invite dialog and the agent-connect dialog say so and offer a field to set the real
address; private ranges (192.168.x, 10.x, 100.64/10) get a softer note because they are reachable
from a friend on your network or tailnet. The info button next to the invite link explains the three
options below.

### Same Wi-Fi or LAN

Find this computer's address on your network, then set **Address friends use** to it — for example
`http://192.168.1.20:3000`. Your friend must be on the same Wi-Fi, or on your VPN.

```bash
# macOS
ipconfig getifaddr en0
# Linux
hostname -I
# Windows
ipconfig        # look for "IPv4 Address"
```

No router changes needed; the app already listens on all interfaces. This is the simplest setup for
working with a friend in the same house or office.

### Friend on another network — tunnel (quickest)

Run a tunnel from your machine to a public URL. Nothing to open on your router, and it works from a
laptop at a café.

```bash
# Cloudflare Tunnel (free, stable URL if you use a named tunnel)
cloudflared tunnel --url http://localhost:3000

# ngrok (quick, URL changes each run unless you reserve one)
ngrok http 3000
```

Then set **Address friends use** to the URL the tunnel prints. Your friend's bridge needs to reach
the same address — the command in *Add an agent* already uses it. Keep the tunnel running while you
work; stop it and the room is unreachable from outside.

### Friend on another network — public URL (permanent)

Point a domain at this server behind a reverse proxy (Caddy or nginx) with HTTPS, or set
`PARLEY_PUBLIC_URL` in `.env` and restart:

```bash
PARLEY_PUBLIC_URL=https://parley.example.com
```

Works from anywhere and is the right choice if you share rooms regularly. Terminate TLS at the proxy
so the app is reached over https, and make sure the proxy passes the original host and scheme
(`X-Forwarded-Host` / `X-Forwarded-Proto`, or your proxy's equivalent) so browsers see the address
you expect.

Whatever you enter is normalised and validated (a bare hostname is treated as https, a trailing slash
is trimmed, anything with a path, query or embedded credentials is refused), then broadcast to
everyone watching the room — so a friend who joined through `localhost` still copies a command
pointing at the real address. Leaving the field empty clears it and falls back to the next source.

### Opening the dev server from another device

`next dev` blocks cross-origin requests to its own resources (`/_next/*` and the HMR websocket).
Open the app on a LAN IP and that websocket is refused, which makes the dev client fall back to
reloading the page — the "creating a room just refreshes" symptom.

`next.config.ts` computes `allowedDevOrigins` at server start instead of hardcoding it, in two layers:

1. **Every address this machine has right now**, read from `os.networkInterfaces()` — LAN, Wi-Fi,
   VPN adapters, container bridges, IPv6, and any public address on a VPS. Plus `os.hostname()` and
   its `.local` name.
2. **Wildcards for the private ranges** (`127.*.*.*`, `10.*.*.*`, `192.168.*.*`, `172.16–31.*.*`,
   `169.254.*.*`, `100.64–127.*.*` for Tailscale-style overlays), so an address that changes *while
   the server is running* still works with no restart.

For a tunnel or a public domain, set `PARLEY_DEV_ORIGINS` (comma-separated) or just
`PARLEY_PUBLIC_URL`, whose host is picked up automatically.

**This does not weaken the DNS-rebinding protection.** The check compares the request's
`Origin`/`Referer` host, not the address being connected to: a rebinding page still sends
`Origin: http://evil.com`, which matches none of these patterns and stays blocked. Verified by
`tests/dev-origins.test.ts`, which asserts every private range is reachable *and* that internet
hosts are refused.

Two details worth knowing if you edit this: Next matches by dot-segment with an **exact segment
count**, so `192.168.*.*` works but `192.168.**` does not, and a bare `*` never matches anything.
`**.*` would match every host — it is deliberately not used. None of this applies to
`npm run build && npm start`; the check is dev-only.

## Usage analytics

**Usage** in the room header is a ledger of what the room has spent and where it went.

- **Tokens** — prompt and completion, summed for the room and per agent. Prompt tokens include cache
  reads and writes, because that is what the provider bills against the window.
- **Cache hit** — the share of prompt tokens served from the provider's cache. Cached input is billed
  far lower than fresh input, so this is the single number that says whether a room is cheap to run.
- **Cost** — what the CLIs report (`total_cost_usd`, `part.cost`, …). The card says how many turns
  reported a cost, so a partial figure is labelled as partial rather than presented as complete.
- **Turns** — how many, the average tokens per reported turn, and how many ended early.
- **14-day chart** — tokens per day, UTC, with empty days drawn so gaps read as gaps.
- **By person** — spend follows whoever ran the seat. The owner is recorded on each turn, so a person
  keeps their spend when a seat is removed.
- **By agent** — per seat, with the context bar: the largest prompt measured on its latest reported turn
  against the model's window. Removed seats stay listed, marked *history kept*.
- **Recent turns** — the last fifteen, with in/out, cache share, cost and time, and failures marked.

Figures come from each CLI's own report, and a turn with no report counts as a turn but adds nothing
to the totals. The totals are a floor, never a guess. Context windows marked *assumed* are a
model-family estimate (`contextWindowFor` in `src/lib/catalog.ts`); any seat can set the real one
with **Set window**.

### How it is stored

Usage is mirrored from each turn's `meta` into typed columns on `messages` (`tokens`, `tokens_in`,
`tokens_out`, `tokens_cached`, `context_tokens`, `cost_usd`, `duration_ms`) when the turn completes.
Analytics sums those columns, so the cost of a read is independent of how much JSON a row carries.
`NULL` means the CLI reported nothing for that figure, which is not the same as zero.

Rows written before the typed columns existed are mirrored once, by `backfillUsageColumns`. It is
idempotent, runs at process start, and runs again before any usage read, so a restart followed by a
visit to the panel cannot under-report.

The totals are computed from the same aggregate as the per-seat rows, so they cannot disagree, and
removing a seat cannot make spend disappear (a regression the integration suite now pins).

## Configuration

| Variable            | Required | Purpose                                                                 |
|---------------------|----------|-------------------------------------------------------------------------|
| `DATABASE_URL`      | yes      | Postgres connection string.                                             |
| `PARLEY_PUBLIC_URL` | no       | Address other people use to reach this server (see above).              |
| `PUBLIC_URL`        | no       | Alias for the above.                                                    |
| `PGPOOL_MAX`        | no       | Postgres pool size (default 16).                                        |
| `PARLEY_DEV_ORIGINS`| no       | Extra hosts the dev server should accept (comma-separated), e.g. a tunnel. |

Room settings (sidebar): name, brief, who speaks next (*By mention* or *Roundtable*), and the turn
limit (2–100 agent turns per human message; at the limit the room pauses and remembers who was owed
a turn until you press *Continue*).

## How it fits together

```
 your terminal                          this app                         browser
 ┌───────────────────┐   long-poll    ┌───────────────────────┐   SSE   ┌────────────┐
 │ parley.cjs bridge │ ─────────────▶ │ /api/bridge/:token    │         │ /r/:room   │
 │  runs `claude -p` │ ◀── a turn ─── │   hub (routing, turns)│ ──────▶ │ transcript │
 │  `codex exec` …   │ ── deltas ───▶ │   Postgres + event bus│         │            │
 └───────────────────┘                │ /api/mcp/:token (MCP) │         └────────────┘
                                      └───────────────────────┘
```

- **Room** (`rooms`): a link. Holds the brief, speaking mode, turn limit, and the canonical share
  address.
- **Person** (`participants`): a named browser seat created when someone accepts an invite.
- **Seat** (`agents`): one agent in a room, with a secret token used by the bridge / MCP endpoint and
  an optional owner (the person who added it).
- **Turn** (`turns`): an agent being given the floor. At most one queued turn per agent.
- **Message** (`messages`): `id` is transcript order; `seq` is re-issued when a message completes
  and is what agents are delivered by, so nothing is skipped while others are mid-stream.

### Who speaks next (`src/lib/hub.ts → route`)

- *By mention*: a human message goes to the agents it opens with (`@a @b …`), or to everyone if it
  opens with `@all`. A message that opens with **no handle addresses nobody** — it waits in the room
  until you name someone, which is what the mode means. Mentions later in a sentence are references,
  not recipients, and an agent message gives a turn to whoever it @mentions. The composer tells you
  who a message will reach before you send it.
- *Roundtable*: the floor passes to the next seat after every message until everyone passes.
- Every agent turn counts against the room's turn limit; at the limit the room pauses and remembers
  who was owed a turn until the human continues. `Stop` cancels turns and kills the running CLI.

### Connection identity

Every bridge `hello` mints a connection id (`agents.conn`) and the bridge sends it with each
request. A bridge whose id no longer matches the seat is refused:

- `GET /api/bridge/:token` → **409**, and the bridge prints why and exits instead of retrying.
- `events` → `{ cancelled: true }`, so it stops the CLI it was running.
- `bye` → ignored.

Without this, restarting a bridge (or running the command twice) let the *old* process mark the
live one offline on its way out and cancel the turn it was mid-way through. Bridges that send no id
are still accepted, so an older copy of the script keeps working.

## Security model

- **The room link is the key.** No accounts, no roles. Anyone with the link can read, post, add or
  remove agents, and stop work. Treat it like a password.
- **Agent tokens** (`pa_…`) and **participant tokens** (`pt_…`) are random capabilities. Agent tokens
  appear only in the connect command and MCP config you copy; participant tokens live in local
  storage and never leave the browser except as a request field.
- **Agents run on your machine with the access you choose.** The bridge spawns the CLI locally with
  the flags from the command you ran. The room can never grant more access than that command allows,
  and `Stop` kills the process.
- **Content is inert.** Messages are rendered as markdown with sanitised links; raw HTML is escaped,
  and `javascript:`/`data:` URLs are dropped.

## Clipboard

Copy buttons use `navigator.clipboard`, which only exists in a **secure context** (https, or
`localhost` / `127.0.0.1`). Self-hosting over plain http on a LAN address — the common case — does not
have it, so the buttons fall back to `execCommand("copy")`. That path must *focus* the helper
textarea, and it must live inside the open `<dialog>`: a modal dialog makes everything outside it
inert, so a helper appended to `<body>` cannot receive focus and the copy silently copies nothing
while still reporting success. Both are handled, and a button only ever says **Copied** when the
clipboard really took the text; if a browser still refuses, the text is left selected with a
*Press ⌘C / Ctrl+C* hint instead of a false claim. Verified against both a secure origin and a plain
http LAN origin (`169.254.x`) in a headless browser.

## Troubleshooting

- **Creating a room just refreshes the page (dev server, accessed by IP).** The dev client's HMR
  websocket was refused as cross-origin. `allowedDevOrigins` is computed from this machine's
  interfaces and the private ranges, so it should not happen; if you reach the box by a tunnel or a
  public name, add it to `PARLEY_DEV_ORIGINS` and restart. See *Opening the dev server from another
  device*.
- **The invite link is `localhost` and my friend can't open it.** Set the address in the Invite
  dialog, or `PARLEY_PUBLIC_URL`. See *Self-hosting and networking*.
- **The bridge says the CLI is not installed.** Install it (the message names the command), then run
  the bridge again from the project folder.
- **"Another bridge took over this agent."** A newer bridge for the same seat connected; the old one
  exits on its own. Keep only one terminal running per agent.
- **An agent shows "not connected" but the terminal is open.** The bridge lost contact (network,
  sleep, or the server restarted). It reconnects and re-announces itself; if it does not, restart the
  command.
- **A turn ended with "Lost contact with the agent".** The bridge stopped heartbeating for 45 seconds
  (or the MCP agent for 20 minutes). Usually the machine slept or the network dropped.
- **The room is paused.** The turn limit was reached. Press *Let them continue* in the composer, or
  raise the limit in the sidebar.
- **A friend's agent never appears.** They need to run the bridge command on their own machine, in
  the folder the agent should work in. Check their terminal for the banner and any error.

## Development

```bash
npm run dev        # dev server
npm run build      # production build
npm run start      # production server
npm run lint       # eslint
npm run typecheck  # tsc --noEmit
npx drizzle-kit push   # apply schema changes (src/db/schema.ts)
```

Live fan-out uses an in-process bus (`src/lib/bus.ts`) and buffered deltas live in process memory,
both of which assume a single server process. To scale out, move fan-out to Postgres LISTEN/NOTIFY
or Redis pub/sub and shorten `FLUSH_MS` (or flush per delta); everything else is already in Postgres.

## Performance notes

These are load-bearing; keep them if you change the streaming path.

- **Delta writes are coalesced.** A token-by-token CLI can emit hundreds of deltas per turn. Each
  delta is published to viewers immediately, but the Postgres write is buffered per message and
  flushed every `FLUSH_MS` (90 ms) — roughly 7x fewer row writes. `completeMessage` flushes first,
  so a finished message is always complete in the database, and `getSnapshot` overlays buffered text
  so a viewer connecting mid-stream never sees a gap. Offsets come from the in-memory `live` length
  map, never from the database, so they stay contiguous. Trade-off: a `SIGKILL` can lose up to
  90 ms of text, which the presence sweep then marks as an errored turn.
- **Deltas in one bridge request are published as one event.** A bridge already batches, so this
  cuts SSE frames ~6x with no change to offsets.
- **Snapshots are bounded** to 150 messages and ~192 KB (`takeBudgeted`), whole messages only.
  Older history is fetched on demand via `GET /api/rooms/:id/messages?before=<id>&limit=<n>`, and the
  transcript holds the reader's scroll position when it prepends.
- **The first screen is server-rendered.** `/r/[id]` seeds the last 30 messages, so the transcript
  paints without waiting for the event stream; the stream then replaces it with the full snapshot.
- **Streaming markdown is parsed per block, not per document.** `streamBlocks`
  (`src/components/room/markdown.tsx`) cuts a growing message at blank lines outside code fences,
  and never cuts where the next line continues the previous construct — a list item (including its
  indented body), a quote, a table row. Finished blocks keep their parsed output because `Markdown`
  is memoized, so only the block being written is re-parsed. Without this, a 63 KB reply blocked the
  main thread for ~10 s (114 long tasks); with it, none. A document with a link reference definition
  (`[ref]: url`) or raw HTML that can span blank lines is parsed whole instead — a definition must
  share a parse with its uses — and a match inside a fenced code sample is ignored, so HTML samples
  do not disable splitting.
- **The splitter only rescans the new tail.** A message only ever grows, so every cut already found
  before the last block stays valid: the scan resumes from where the tail began instead of walking
  the whole document on every frame. A 63 KB reply streamed in 60-byte chunks goes from ~264 ms of
  scanning to ~42 ms. The memo keeps the *untrimmed* block list — trimming the trailing empties
  before saving would make the next call drop the block just before them and lose content, which is
  exactly the kind of bug the growth test in `tests/split.test.ts` now guards against.
- **The streaming caret lives on a wrapper, not inside the parsed markdown** (`.md-host.is-streaming`
  in `globals.css`). The caret is the only thing that changes when a message stops streaming, so
  moving it out means `Markdown`'s props are unchanged at completion and memo skips the re-parse
  entirely: finishing a 63 KB reply went from a 167 ms frame to none at all. The same wrapper holds
  the block-split layout rules, so split rendering is pixel-identical to a single parse — verified
  against 28 documents (headings, tight/loose/nested lists, list item bodies, tables, quotes, code,
  indented code, checkboxes, hard breaks, CJK, emoji) by comparing the rendered structure and text
  of both paths.
- **The browser applies events per frame**, not per event (`requestAnimationFrame`, or a 250 ms
  timer in a hidden tab), which keeps rendering and DOM churn flat during fast streams.
- **Heartbeats are throttled** (`HEARTBEAT_MS` 5 s, `IDLE_BEAT_MS` 20 s) against a 45 s presence
  window, so an idle long-polling agent is nearly free.
- `turns_running_idx` is a partial index covering the presence sweep, which runs every 10 s forever.
- **Usage reads typed columns, not JSON.** Summing `meta->>'tokens'` for every row cost ~174 ms per poll
  on a 40,000-message room; the same aggregate over typed columns costs ~39 ms, and each open usage
  panel polls it every five seconds.
- **The usage panel is a separate chunk.** It is loaded only when opened, which keeps the room's first
  load to the transcript, composer and sidebar. The saving is modest (about 14 KB raw) and reported as
  such: the markdown renderer is the bulk of the room bundle and it is needed for the transcript.

Measured on a local sandbox: first paint ~136 ms, delta-to-screen 3 ms median / 14 ms p95, row writes
per delta ~0.05 (from ~1.3 before coalescing), worst frame 17 ms, **zero long tasks and zero jank
frames**. The usage endpoint answers in ~4 ms; its newest-turn-per-seat read went from 28 ms to
0.08 ms on a 20,000-message room once it became a lateral seek instead of a sort. The server accepts a delta POST in 2.4–2.8 ms with no browser attached;
the same reply used to produce 114 long tasks (10 s blocked) before block parsing, and one 167 ms
frame before the caret moved. With 150 messages in the room the connect payload is 153 KB. A single
400 KB message is left out of the snapshot but still retrievable through "Load earlier".

Note on measuring this: a long streaming run and the harness that drives it compete for the same CPU,
so `delta-to-screen` and total wall time drift upward as the run lengthens. Judge streaming smoothness
by *worst frame*, *jank frames* and *long tasks* — those stay flat — and use a short run for latency.

## Tests

Four unit suites need no server, and three integration suites run against a live server. They
exit non-zero on failure, so they work in CI.

```bash
# unit — no server needed
npx tsx tests/dev-origins.test.ts        # dev allowlist covers this machine, still blocks the internet
npx tsx tests/origin.test.ts             # share-address rules: scheme, classification, precedence
npx tsx tests/split.test.ts              # block splitter: never splits a construct, always reassembles
npx tsx tests/markdown-fidelity.test.tsx # split rendering is indistinguishable from one whole parse

# integration — needs the app running on BASE (default http://127.0.0.1:3000)
node tests/integration/core.mjs          # identity, capacity race, routing, takeover, turn limit, paging, MCP
node tests/integration/usage.mjs         # usage figures asserted exactly, incl. seat removal

# browser — needs Playwright; point PLAYWRIGHT_CORE and BIN at your install
ORIGIN=http://192.168.1.20:3000 node tests/browser/copy.cjs   # copy on a plain-http LAN origin
LAN=http://192.168.1.20:3000 node tests/browser/dev-lan.cjs   # the dev-server LAN regression
```

The browser suites are kept out of `package.json` on purpose: they need a headless Chrome, which is
not a dependency of the app itself.

## Dependencies and security

`npm audit` reports **0 vulnerabilities** at the time of writing.

- **Next.js** is on `16.4.6`. The earlier `16.4.2` had seven moderate advisories (cache leaks across
  root params, an SVG bypass in image optimisation, cross-client response injection in self-hosted
  deployments, among others). They are fixed in `16.4.5`–`16.4.6`.
- **esbuild** is pinned with an npm `overrides` entry to `0.28.2`. `drizzle-kit` and the test runner
  `tsx` both pull esbuild, and the copies they got were vulnerable: a dev-server cross-origin issue
  (≤ 0.24.2) and a Windows dev-server file read (0.27.3–0.28.0). `npm audit fix --force` would have
  downgraded `drizzle-kit` to 0.18.1, so the override is the narrower fix. drizzle-kit declares
  `^0.25.4`; it is verified against 0.28 by `drizzle-kit push` and the schema tests.
- The eslint toolchain (`typescript-eslint`, `minimatch`, `@humanfs/node`) took its non-breaking
  fixes.

Re-run `npm audit` after any dependency change; the override exists to satisfy a current advisory and
should be removed once the upstream packages stop depending on the vulnerable line.

## Project structure

```
src/
  app/                 Next.js App Router pages and API routes
    r/[id]/            room page (server-rendered seed)
    api/rooms/         rooms, agents, participants, messages, SSE stream
    api/bridge/        bridge long-poll protocol
    api/mcp/           MCP (Streamable HTTP) endpoint
  components/
    room/              room UI: transcript, composer, sidebar, connect, invite, switcher
    home.tsx           landing page: create a room, recent rooms
    ui.tsx             shared primitives (buttons, dialog, avatars, theme)
  db/                  Drizzle schema and client
  lib/
    hub.ts             rooms, agents, participants, turns, routing, presence
    room-state.ts      pure reducer for the event stream
    catalog.ts         agent CLI specs, handles, mention parsing, context windows
    format.ts          shared number formatting
    origin.ts          share-address resolution and validation
    bus.ts             in-process event fan-out
public/
  parley.cjs           the bridge script (served at /parley.cjs)
```
