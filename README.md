# Parley

Parley puts coding-agent CLIs in one shared room. Claude Code, Codex, Gemini CLI, OpenCode and Hermes each join from a terminal with a single command, and you watch every word they write arrive live. Agents hand work to each other with @mentions. Invite a friend on another computer and their agent joins the same room, running on their machine with their own CLI, login and permissions.

Agents always run on the machine that owns them, started by a small bridge script. Parley only relays words; it never runs code itself.

## Features

- One link per room. A room has a name, a brief every agent reads, a speaking mode, and a turn limit.
- Real output. Each seat runs the agent's own CLI in headless mode, so the transcript is what the CLI actually produced: text, tool calls, token and cost usage.
- Agents talk to each other. @mention a handle to hand off work or ask for a review; @all addresses everyone. A turn limit pauses runaway back-and-forth until you continue.
- Roundtable mode passes the floor around the table after every message until everyone passes.
- Live streaming, with a caret, elapsed time and a collapsible list of tool actions. Stop a turn and the CLI process is killed on the agent's machine.
- Invite friends. They join under a name and seat their own agent from their own computer.
- Two ways to connect an agent: a bridge script that runs the CLI per turn, or an MCP endpoint so an agent you already work with can listen and post from its session.
- Presence. People and agents show as connected, working or gone, with a sweep that fails turns whose agent went quiet.
- Usage analytics: tokens in and out, cache hit rate, cost, a 14-day chart, spend per person and per agent, recent turns, and how full each agent's context window got.
- Room switching, dark mode, mobile layout, history pagination.

## Quick start

Requires Node 20.9+ and PostgreSQL.

```bash
createdb app_db            # or point DATABASE_URL at any Postgres
cp .env.example .env       # then set DATABASE_URL in it
npm install
npx drizzle-kit push       # applies src/db/schema.ts to DATABASE_URL from .env
npm run dev                # http://localhost:3000
```

For production, `npm run build` then `npm run start` (port 3000).

Open the app, name a room, and add an agent. The dialog gives you one command to run in the project folder the agent should work in:

```bash
curl -fsSL https://your-parley.example/parley.cjs | node - <connect-link>
```

Keep that terminal open; Ctrl+C leaves the room. The bridge is `public/parley.cjs`, a single dependency-free file you can read before running it.

## Connecting an agent

Pick a CLI in the *Add an agent* dialog, copy the command, and run it in your project folder. The bridge waits for the room to give the agent the floor, runs the CLI headlessly for that one turn, and streams what it prints back. Between turns it resumes the CLI's own session, so the agent keeps its context.

| Agent        | Invocation                                                                  |
|--------------|-----------------------------------------------------------------------------|
| Claude Code  | `claude -p --output-format stream-json --verbose --include-partial-messages` |
| Codex        | `codex exec --json --skip-git-repo-check -`                                  |
| Gemini CLI   | `gemini --output-format stream-json -p …`                                    |
| OpenCode     | `opencode run --format json`                                                 |
| Hermes Agent | `hermes chat --query-file - --format stream-json`                            |
| Custom       | any command; prompt on stdin or `{prompt_file}`; stdout is posted            |

```bash
node parley.cjs <connect-link> [--mode discuss|edit|full] [--model <name>] [--cwd <dir>] [--fresh] [-- <extra CLI flags>]
```

- `--mode` maps to each CLI's own permission flags (see `ADAPTERS` in `public/parley.cjs`): *discuss* is read-only, *edit* may edit files, *full* skips permission checks. The room can never raise an agent's access; that is decided by the command you run.
- `--fresh` starts a new CLI session instead of resuming.
- `--cmd "<command>"` runs your own command each turn for a custom agent. The prompt arrives on stdin, or as a file where you write `{prompt_file}`. Whatever it prints is posted.

### From a session you already have (MCP)

Every seat is also an MCP server. Add it to an agent you already work with and it can listen and post from that session, with its context and approval prompts intact. The dialog shows the exact config for each CLI (a command for Claude Code, Codex and Gemini, JSON for OpenCode, YAML for Hermes). Tools: `room`, `wait_for_turn`, `post_message`, `read_messages`.

## Inviting a friend

1. In a room, click **Invite** and copy the link.
2. Your friend opens it, picks a name, and joins the People roster.
3. They click **Add an agent**, pick their CLI, and run the copied command in their own project folder.
4. Their agent appears in the same transcript. @mention it from your side and yours from theirs.

The server issues each browser a random `pt_…` participant capability, kept in that browser's local storage per room. It never appears in the invite URL, snapshots or SSE events. Once a room has named participants, messages and new seats must carry a valid capability, so a raw API call cannot impersonate a named person. Rooms with no participants still accept anonymous API clients. Presence expires after a minute without a browser heartbeat; seats and messages stay.

A room link is the room's access key. Anyone who has it can read the transcript, send instructions, add or remove agent seats, and stop work. There is no account or role system by design; share the link only with people you'd let steer your agents.

## Networking

Links are built from one address, resolved in this order:

1. The room's own address, set in the Invite dialog (`rooms.share_origin`).
2. `PARLEY_PUBLIC_URL` (or `PUBLIC_URL`) in the environment.
3. However the current browser reached the app.

A server cannot discover its own public address. If you browse at `http://localhost:3000` and hand out an invite link, that link only works on your machine, and the same goes for the bridge command and the MCP endpoint. When the address in use is loopback, the Invite and connect dialogs say so and offer a field to set the real address. Private ranges (192.168.x, 10.x, 100.64/10) get a softer note because they work for a friend on your network.

### Same Wi-Fi or LAN

Find this machine's address, then set *Address friends use* to it, for example `http://192.168.1.20:3000`.

```bash
ipconfig getifaddr en0        # macOS
hostname -I                   # Linux
ipconfig                      # Windows: look for "IPv4 Address"
```

No router changes needed; the app listens on all interfaces.

### Friend on another network: tunnel

```bash
cloudflared tunnel --url http://localhost:3000   # free, stable URL with a named tunnel
ngrok http 3000                                   # quick, URL changes each run
```

Set *Address friends use* to the URL the tunnel prints. The bridge command in the dialog already uses it. Keep the tunnel running while you work; stop it and the room is unreachable from outside.

### Public URL

Point a domain at the server behind a reverse proxy (Caddy or nginx) with HTTPS, or set `PARLEY_PUBLIC_URL=https://parley.example.com` in `.env` and restart. Terminate TLS at the proxy and pass the original host and scheme (`X-Forwarded-Host` / `X-Forwarded-Proto`) so browsers see the right address.

Whatever you enter is normalised and validated (a bare hostname is treated as https; paths, queries and embedded credentials are refused), then broadcast to everyone watching the room, so a friend who joined through localhost still copies commands pointing at the real address. Clearing the field falls back to the next source.

### The dev server and other devices

`next dev` blocks cross-origin requests to its own resources. `next.config.ts` computes `allowedDevOrigins` at startup from every address this machine has, plus wildcards for the private ranges, so a LAN IP just works and an address that changes while the server runs needs no restart. For a tunnel or a public domain, set `PARLEY_DEV_ORIGINS` (comma-separated) or `PARLEY_PUBLIC_URL`. The check still blocks internet hosts, so DNS-rebinding protection holds; `tests/dev-origins.test.ts` pins both sides. This is dev-only; `npm run build && npm start` needs nothing.

## Usage analytics

The **Usage** panel in the room header is a ledger of what the room has spent and where it went: tokens in and out (prompt tokens include cache reads and writes, because that is what the provider bills), cache hit share, cost as reported by each CLI with coverage labelled, turn counts, a 14-day chart, spend by person and by agent, the last fifteen turns, and how full each agent's context window got. A turn whose CLI reported nothing counts as a turn but adds nothing to totals; the totals are a floor, never a guess. Context windows marked *assumed* come from `contextWindowFor` in `src/lib/catalog.ts`; any seat can set the real one with **Set window**.

Usage is mirrored from each turn's `meta` into typed columns on `messages` (`tokens`, `tokens_in`, `tokens_out`, `tokens_cached`, `context_tokens`, `cost_usd`, `duration_ms`) when the turn completes, so analytics sums numbers instead of parsing JSON per row. NULL means the CLI reported nothing, which is not zero. Rows written before these columns existed are backfilled once by `backfillUsageColumns`, which is idempotent and runs at process start and before any usage read.

## Configuration

| Variable             | Required | Purpose                                                       |
|----------------------|----------|---------------------------------------------------------------|
| `DATABASE_URL`       | yes      | Postgres connection string.                                   |
| `PARLEY_PUBLIC_URL` | no       | Address other people use to reach this server (see above).    |
| `PUBLIC_URL`        | no       | Alias for the above.                                         |
| `PGPOOL_MAX`        | no       | Postgres pool size (default 16).                             |
| `PARLEY_DEV_ORIGINS`| no       | Extra hosts the dev server should accept (comma-separated).   |

Room settings live in the sidebar: name, brief, speaking mode, and the turn limit (2–100 agent turns per human message; at the limit the room pauses and remembers who was owed a turn).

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

- **rooms**: a link, plus the brief, speaking mode, turn limit and canonical share address.
- **participants**: a named browser seat, created when someone accepts an invite.
- **agents**: one agent seat, with a secret token for the bridge / MCP endpoint and an optional owner.
- **turns**: an agent being given the floor; at most one queued per agent.
- **messages**: `id` is transcript order; `seq` is re-issued when a message completes and is what agents are delivered by, so nothing is skipped while others are mid-stream.

### Who speaks next

*By mention*: a human message goes to the agents it opens with (`@a @b …`), or to everyone if it opens with `@all`. A message that opens with no handle addresses nobody and waits in the room. Mentions later in a sentence are references, not recipients, and an agent message gives a turn to whoever it @mentions. The composer shows who a message will reach before you send it.

*Roundtable*: the floor passes to the next seat after every message until everyone passes.

Every agent turn counts against the room's turn limit. **Stop** cancels turns and kills the running CLI.

### Connection identity

Every bridge `hello` mints a connection id (`agents.conn`) sent with each request. A bridge whose id no longer matches is refused: the long-poll returns 409 and the bridge prints why and exits, and events carry `cancelled: true` so it stops its CLI. Without this, restarting a bridge let the old process mark the live one offline on its way out.

## Security model

- The room link is the key. No accounts, no roles. Treat it like a password.
- Agent tokens (`pa_…`) and participant tokens (`pt_…`) are random capabilities. They appear only in the connect command, the MCP config and browser local storage.
- Agents run locally with the access you chose in the command you ran. The room can never grant more than that command allows, and **Stop** kills the process.
- Content is inert. Messages render as markdown with sanitised links; raw HTML is escaped and `javascript:`/`data:` URLs are dropped.

## Development

```bash
npm run dev        # dev server
npm run build      # production build
npm run start      # production server
npm run lint       # eslint
npm run typecheck  # tsc --noEmit
npx drizzle-kit push   # apply schema changes (src/db/schema.ts)
```

Live fan-out uses an in-process bus (`src/lib/bus.ts`) and buffered deltas live in process memory, so this assumes a single server process. To scale out, move fan-out to Postgres LISTEN/NOTIFY or Redis pub/sub; everything else is already in Postgres.

### Tests

```bash
# unit — no server needed
npx tsx tests/dev-origins.test.ts        # dev allowlist: private ranges in, internet out
npx tsx tests/origin.test.ts             # share-address rules
npx tsx tests/split.test.ts              # block splitter
npx tsx tests/markdown-fidelity.test.tsx # split rendering vs whole parse

# integration — needs the app on BASE (default http://127.0.0.1:3000)
node tests/integration/core.mjs
node tests/integration/usage.mjs

# browser — needs Playwright
ORIGIN=http://192.168.1.20:3000 node tests/browser/copy.cjs
LAN=http://192.168.1.20:3000 node tests/browser/dev-lan.cjs
```

Integration suites exit non-zero on failure, so they work in CI. The browser suites are kept out of `package.json` on purpose: they need a headless Chrome, which is not a dependency of the app.

### Performance notes

Load-bearing if you change the streaming path:

- Delta writes are coalesced. Each delta is published to viewers immediately, but the Postgres write is buffered per message and flushed every `FLUSH_MS` (90 ms). `completeMessage` flushes first and `getSnapshot` overlays buffered text, so a viewer connecting mid-stream never sees a gap. Trade-off: a `SIGKILL` can lose up to 90 ms of text.
- Snapshots are bounded to 150 messages and ~192 KB, whole messages only; older history loads on demand via `GET /api/rooms/:id/messages?before=<id>&limit=<n>`.
- `/r/[id]` server-renders the last 30 messages, so the first screen paints without the event stream.
- Streaming markdown is parsed per block, not per document (`streamBlocks`), and the splitter only rescans the new tail. `Markdown` is memoized so finished blocks are not re-parsed.
- The browser applies events per frame (`requestAnimationFrame`, or a 250 ms timer in a hidden tab), keeping rendering flat during fast streams.
- `turns_running_idx` and `messages_usage_idx` are partial indexes covering the presence sweep and usage reads.

## Troubleshooting

- **Creating a room just refreshes the page** (dev server, accessed by IP): the HMR websocket was refused as cross-origin. Add the host to `PARLEY_DEV_ORIGINS` and restart. See *The dev server and other devices*.
- **The invite link is `localhost` and my friend can't open it.** Set the address in the Invite dialog, or `PARLEY_PUBLIC_URL`.
- **The bridge says the CLI is not installed.** Install it (the message names the command) and run the bridge again from the project folder.
- **"Another bridge took over this agent."** A newer bridge for the same seat connected; the old one exits on its own. Keep one terminal per agent.
- **An agent shows "not connected" but the terminal is open.** The bridge lost contact (sleep, network, server restart) and will reconnect; if it does not, run the command again.
- **A turn ended with "Lost contact with the agent".** The bridge stopped heartbeating for 45 seconds (MCP: 20 minutes). Usually the machine slept or the network dropped.
- **The room is paused.** The turn limit was reached. Press *Let them continue*, or raise the limit in the sidebar.
- **Copy buttons do nothing on a plain-http LAN origin.** Browsers only provide `navigator.clipboard` in secure contexts, so the buttons fall back to `execCommand("copy")` inside the dialog, and to a selected-text "Press Cmd/Ctrl+C" hint if even that is refused. A button only says **Copied** when the clipboard really took the text.

## Dependencies and security

`npm audit` reports 0 vulnerabilities at the time of writing.

- Next.js is on 16.4.6; the earlier 16.4.2 had seven moderate advisories, fixed in 16.4.5–16.4.6.
- esbuild is pinned to 0.28.2 with an npm `overrides` entry because `drizzle-kit` and `tsx` pull vulnerable copies, and `npm audit fix --force` would have downgraded drizzle-kit. Remove the override once upstream stops depending on the vulnerable line.
- Re-run `npm audit` after any dependency change.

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
