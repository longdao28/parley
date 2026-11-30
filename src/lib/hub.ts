import { and, asc, desc, eq, gt, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { randomBytes, randomInt } from "node:crypto";
import { db } from "@/db";
import { agents, messages, participants, rooms, turns } from "@/db/schema";
import { bus } from "./bus";
import { KINDS, PALETTE, addressedHandles, contextWindowFor, findMentions, handleProblem, isAgentKind, normalizeHandle } from "./catalog";
import { normalizeShareOrigin } from "./origin";
import type {
  ActivityItem,
  AgentInfo,
  AgentKind,
  AgentView,
  BridgeEvent,
  MessageMeta,
  MessageView,
  ParticipantSession,
  ParticipantView,
  RoomView,
  Snapshot,
  TurnPayload,
  TurnView,
} from "./types";

export type RoomRow = typeof rooms.$inferSelect;
export type AgentRow = typeof agents.$inferSelect;
export type ParticipantRow = typeof participants.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type TurnRow = typeof turns.$inferSelect;

export class HubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/* ───────────────────────── helpers ───────────────────────── */

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const code = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
const uid = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\u0000/g, "").trim().slice(0, max) : "");
const iso = (d: Date | null) => (d ? d.toISOString() : null);

const MAX_MESSAGE_CHARS = 400_000;
const PRESENCE_WINDOW = "45 seconds";
const PARTICIPANT_PRESENCE = "60 seconds";
const PARTICIPANT_HEARTBEAT_MS = 20_000;

const g = globalThis as typeof globalThis & {
  __parleyLive?: Map<number, number>;
  __parleyLocks?: Map<number, Promise<void>>;
  __parleyBuffers?: Map<number, DeltaBuffer>;
  __parleyJanitor?: ReturnType<typeof setInterval>;
};
/** Length (in JS chars) of every message currently being streamed, so deltas carry exact offsets. */
const live = g.__parleyLive ?? (g.__parleyLive = new Map<number, number>());
const locks = g.__parleyLocks ?? (g.__parleyLocks = new Map<number, Promise<void>>());

interface DeltaBuffer {
  /** Text accepted from the agent but not yet written to Postgres. */
  text: string;
  timer: ReturnType<typeof setTimeout> | null;
  fails: number;
}
const buffers = g.__parleyBuffers ?? (g.__parleyBuffers = new Map<number, DeltaBuffer>());

/**
 * A token-by-token CLI produces hundreds of small deltas per turn. Writing each
 * one is a separate committed transaction, so deltas are published to viewers
 * immediately and their database writes are coalesced into one per interval.
 */
const FLUSH_MS = 90;

/**
 * Postgres rewrites the whole row on every append, so the longer the message the
 * more a write costs. Viewers still see every delta immediately; only how long a
 * crash could lose grows with the message.
 */
function flushDelay(messageId: number): number {
  const len = live.get(messageId) ?? 0;
  if (len > 200_000) return 400;
  if (len > 60_000) return 250;
  if (len > 20_000) return 150;
  return FLUSH_MS;
}
/** Heartbeats only need to be fresh enough for the 45 second presence sweep. */
const HEARTBEAT_MS = 5_000;
const IDLE_BEAT_MS = 20_000;

/** Text a viewer must add to the stored content to see the whole message. */
export function pendingText(messageId: number): string {
  return buffers.get(messageId)?.text ?? "";
}

function scheduleFlush(messageId: number): void {
  const buf = buffers.get(messageId);
  if (!buf || buf.timer) return;
  buf.timer = setTimeout(() => {
    buf.timer = null;
    void flushDelta(messageId);
  }, flushDelay(messageId));
  buf.timer.unref?.();
}

/** The typed mirror of a meta object. Only figures actually present are written. */
function usageColumns(meta: MessageMeta): Partial<typeof messages.$inferInsert> {
  const out: Partial<typeof messages.$inferInsert> = {};
  if (typeof meta.tokens === "number") out.tokens = Math.round(meta.tokens);
  if (typeof meta.tokensIn === "number") out.tokensIn = Math.round(meta.tokensIn);
  if (typeof meta.tokensOut === "number") out.tokensOut = Math.round(meta.tokensOut);
  if (typeof meta.tokensCached === "number") out.tokensCached = Math.round(meta.tokensCached);
  if (typeof meta.contextTokens === "number") out.contextTokens = Math.round(meta.contextTokens);
  if (typeof meta.costUsd === "number") out.costUsd = meta.costUsd;
  if (typeof meta.durationMs === "number") out.durationMs = Math.round(meta.durationMs);
  return out;
}

/**
 * Copies usage from `meta` into the typed columns for rows written before those
 * columns existed. Idempotent: it only touches rows that have a report and no
 * mirror yet, so after the first pass it is a single cheap scan.
 */
let backfilled: Promise<void> | null = null;
export function backfillUsageColumns(): Promise<void> {
  if (!backfilled) {
    backfilled = (async () => {
      await db.execute(sql`
        UPDATE messages SET
          tokens = (meta->>'tokens')::numeric::bigint,
          tokens_in = (meta->>'tokensIn')::numeric::bigint,
          tokens_out = (meta->>'tokensOut')::numeric::bigint,
          tokens_cached = (meta->>'tokensCached')::numeric::bigint,
          context_tokens = (meta->>'contextTokens')::numeric::bigint,
          cost_usd = (meta->>'costUsd')::double precision,
          duration_ms = (meta->>'durationMs')::numeric::bigint
        WHERE tokens IS NULL AND meta ?| array['tokens','tokensIn','tokensOut','tokensCached','contextTokens','costUsd','durationMs']`);
    })().catch((e) => {
      console.error("usage backfill failed; will retry on next start", e);
      backfilled = null;
    });
  }
  return backfilled;
}

/** Must be called with the message lock held. */
async function flushDeltaNow(messageId: number): Promise<void> {
  const buf = buffers.get(messageId);
  if (!buf) return;
  if (buf.timer) {
    clearTimeout(buf.timer);
    buf.timer = null;
  }
  const text = buf.text;
  buf.text = "";
  if (!text) {
    buffers.delete(messageId);
    return;
  }
  try {
    const updated = await db
      .update(messages)
      .set({ content: sql`${messages.content} || ${text}` })
      .where(and(eq(messages.id, messageId), eq(messages.status, "streaming")))
      .returning({ id: messages.id });
    if (updated.length === 0) {
      buffers.delete(messageId);
      live.delete(messageId);
    }
  } catch (e) {
    // Keep the text and try again; a dropped fragment is worse than a late write.
    const cur = buffers.get(messageId);
    if (cur && cur.fails < 8) {
      cur.text = text + cur.text;
      cur.fails += 1;
      scheduleFlush(messageId);
    } else {
      buffers.delete(messageId);
    }
    console.error(e);
  }
}

function flushDelta(messageId: number): Promise<void> {
  return withMessageLock(messageId, () => flushDeltaNow(messageId));
}

/**
 * Serialize writes to one streaming message. Without this, two concurrent
 * /events calls both read the same offset and publish two deltas at the same
 * position: Postgres keeps both fragments but a live subscriber drops one.
 */
async function withMessageLock<T>(id: number, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  locks.set(id, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(id) === tail) locks.delete(id);
  }
}

export function roomView(r: RoomRow): RoomView {
  return {
    id: r.id,
    name: r.name,
    brief: r.brief,
    mode: r.mode === "roundtable" ? "roundtable" : "directed",
    maxTurns: r.maxTurns,
    turnsUsed: r.turnsUsed,
    hold: r.hold === "limit" || r.hold === "stopped" ? r.hold : "",
    pending: r.pending.length,
    shareOrigin: r.shareOrigin,
    createdAt: r.createdAt.toISOString(),
  };
}

export function participantView(p: ParticipantRow): ParticipantView {
  return {
    id: p.id,
    name: p.name,
    color: p.color,
    status: p.status === "online" ? "online" : "offline",
    lastSeenAt: iso(p.lastSeenAt),
    createdAt: p.createdAt.toISOString(),
  };
}

function participantSession(p: ParticipantRow): ParticipantSession {
  return { ...participantView(p), token: p.token };
}

export function agentView(a: AgentRow): AgentView {
  return {
    id: a.id,
    name: a.name,
    kind: (isAgentKind(a.kind) ? a.kind : "custom") as AgentKind,
    ownerId: a.ownerId,
    connection: a.connection === "mcp" ? "mcp" : "bridge",
    color: a.color,
    token: a.token,
    status: a.status === "idle" || a.status === "working" ? a.status : "offline",
    position: a.position,
    info: a.info ?? {},
    contextWindow: a.contextWindow ?? contextWindowFor(a.info?.model, isAgentKind(a.kind) ? a.kind : "custom"),
    contextWindowAssumed: a.contextWindow == null,
    hasSession: Boolean(a.sessionRef),
    lastSeenAt: iso(a.lastSeenAt),
  };
}

export function messageView(m: MessageRow, pending = ""): MessageView {
  return {
    id: m.id,
    role: m.role === "human" || m.role === "system" ? m.role : "agent",
    participantId: m.participantId,
    agentId: m.agentId,
    author: m.author,
    kind: isAgentKind(m.kind) ? m.kind : null,
    color: m.color,
    content: m.status === "streaming" && pending ? m.content + pending : m.content,
    status: m.status === "streaming" || m.status === "error" || m.status === "cancelled" ? m.status : "done",
    passed: m.passed,
    activity: m.activity ?? [],
    meta: m.meta ?? {},
    createdAt: m.createdAt.toISOString(),
    completedAt: iso(m.completedAt),
  };
}

export function turnView(t: TurnRow): TurnView {
  return {
    id: t.id,
    agentId: t.agentId,
    status: t.status as TurnView["status"],
    messageId: t.messageId,
  };
}

const publishRoom = (r: RoomRow) => bus.publish(r.id, { type: "room", room: roomView(r) });
const publishAgent = (a: AgentRow) => bus.publish(a.roomId, { type: "agent", agent: agentView(a) });
const publishParticipant = (p: ParticipantRow) => bus.publish(p.roomId, { type: "participant", participant: participantView(p) });
const publishTurn = (t: TurnRow) => bus.publish(t.roomId, { type: "turn", turn: turnView(t) });

async function insertMessage(values: typeof messages.$inferInsert): Promise<MessageRow> {
  const [row] = await db.insert(messages).values(values).returning();
  bus.publish(row.roomId, { type: "message", message: messageView(row) });
  return row;
}

const isPass = (text: string) => /^[\s"'`*_.[(]*pass[\s"'`*_.!\])]*$/i.test(text);

/* ───────────────────────── rooms ───────────────────────── */

export async function createRoom(input: { name?: unknown; brief?: unknown }): Promise<RoomView> {
  const [row] = await db
    .insert(rooms)
    .values({
      id: `${code(4)}-${code(4)}-${code(4)}`,
      name: clean(input.name, 80) || "Untitled room",
      brief: clean(input.brief, 4000),
    })
    .returning();
  return roomView(row);
}

export async function getRoom(id: string): Promise<RoomRow | null> {
  const [row] = await db.select().from(rooms).where(eq(rooms.id, id)).limit(1);
  return row ?? null;
}

async function participantByToken(roomId: string, token: string): Promise<ParticipantRow | null> {
  if (!token || token.length < 30 || token.length > 100) return null;
  const [row] = await db
    .select()
    .from(participants)
    .where(and(eq(participants.roomId, roomId), eq(participants.token, token)))
    .limit(1);
  return row ?? null;
}

/**
 * Join a room from its invite link, or refresh the presence of this browser's
 * existing participant session. The per-browser capability never goes in the URL.
 */
export async function joinParticipant(
  roomId: string,
  input: { name?: unknown; token?: unknown },
): Promise<ParticipantSession> {
  ensureJanitor();
  const room = await getRoom(roomId);
  if (!room) throw new HubError(404, "Room not found.");
  const token = typeof input.token === "string" ? input.token : "";
  const name = clean(input.name, 32).replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ");

  if (token) {
    const current = await participantByToken(roomId, token);
    if (!current) throw new HubError(401, "This participant link has expired. Join the room again.");
    const rename = Boolean(name && name !== current.name);
    const fresh = current.lastSeenAt && Date.now() - current.lastSeenAt.getTime() < PARTICIPANT_HEARTBEAT_MS;
    if (!rename && current.status === "online" && fresh) return participantSession(current);
    const [updated] = await db
      .update(participants)
      .set({ ...(rename ? { name } : {}), status: "online", lastSeenAt: new Date() })
      .where(eq(participants.id, current.id))
      .returning();
    if (updated) publishParticipant(updated);
    return participantSession(updated ?? current);
  }

  if (name.length < 2) throw new HubError(400, "Choose a name with at least 2 characters.");
  // Serialize joins against the room row so parallel invite opens cannot exceed
  // the 32-person cap or accidentally assign the same participant colour.
  const row = await db.transaction(async (tx) => {
    const locked = await tx.execute(sql`SELECT id FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    if (locked.rows.length === 0) throw new HubError(404, "Room not found.");
    const existing = await tx.select({ id: participants.id, color: participants.color }).from(participants).where(eq(participants.roomId, roomId));
    if (existing.length >= 32) throw new HubError(400, "This room has reached its 32-person limit.");
    const used = new Set(existing.map((p) => p.color));
    const color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[existing.length % PALETTE.length];
    const [created] = await tx
      .insert(participants)
      .values({
        id: uid("p"),
        roomId,
        name,
        token: `pt_${randomBytes(32).toString("base64url")}`,
        color,
        status: "online",
        lastSeenAt: new Date(),
      })
      .returning();
    return created;
  });
  publishParticipant(row);
  return participantSession(row);
}

async function participantFromToken(roomId: string, token: unknown): Promise<ParticipantRow | null> {
  if (typeof token !== "string" || !token) {
    // Keep old API clients working for rooms with no named participants, but
    // once someone joins, every new action must carry a verified seat token.
    const [existing] = await db
      .select({ id: participants.id })
      .from(participants)
      .where(eq(participants.roomId, roomId))
      .limit(1);
    if (existing) throw new HubError(401, "Join this room before taking part.");
    return null;
  }
  const row = await participantByToken(roomId, token);
  if (!row) throw new HubError(401, "Join this room before taking part.");
  return row;
}

async function agentsOf(roomId: string): Promise<AgentRow[]> {
  return db.select().from(agents).where(eq(agents.roomId, roomId)).orderBy(asc(agents.position), asc(agents.createdAt));
}

/**
 * Snapshots go to every viewer on connect and reconnect, so they are bounded by
 * message count *and* size. Anything older is fetched on demand by the transcript.
 */
const SNAPSHOT_MESSAGES = 150;
const SNAPSHOT_BYTES = 192_000;

function rowSize(m: MessageRow): number {
  return m.content.length + m.activity.length * 64 + 220;
}

/** Newest rows first, whole messages only, until the count or byte budget runs out. */
function takeBudgeted(rows: MessageRow[], limit: number, budget = SNAPSHOT_BYTES): MessageRow[] {
  const kept: MessageRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    if (kept.length >= limit) break;
    const size = rowSize(row);
    // Always keep the newest message, however large it is.
    if (kept.length > 0 && bytes + size > budget) break;
    kept.push(row);
    bytes += size;
  }
  return kept;
}

export async function getSnapshot(roomId: string, limit = SNAPSHOT_MESSAGES): Promise<Snapshot | null> {
  const room = await getRoom(roomId);
  if (!room) return null;
  const take = Math.min(SNAPSHOT_MESSAGES, Math.max(1, limit));
  const [agentRows, people, recent, active] = await Promise.all([
    agentsOf(roomId),
    db.select().from(participants).where(eq(participants.roomId, roomId)).orderBy(asc(participants.createdAt)),
    // Always read one past the *stream's* window, not the caller's display limit,
    // so "are there older messages?" is the same answer for a seeded page and a
    // reconnecting viewer. Otherwise the "load earlier" button appears on first
    // paint and disappears the moment the stream fills the transcript in.
    db
      .select()
      .from(messages)
      .where(eq(messages.roomId, roomId))
      .orderBy(desc(messages.id))
      .limit(SNAPSHOT_MESSAGES + 1),
    db
      .select()
      .from(turns)
      .where(and(eq(turns.roomId, roomId), inArray(turns.status, ["queued", "running"]))),
  ]);
  const window = takeBudgeted(recent, SNAPSHOT_MESSAGES);
  const kept = takeBudgeted(recent, take);
  kept.reverse();
  return {
    room: roomView(room),
    agents: agentRows.map(agentView),
    participants: people.map(participantView),
    messages: kept.map((m) => messageView(m, pendingText(m.id))),
    turns: active.map(turnView),
    truncated: window.length < recent.length,
  };
}

/** Older messages for "load earlier", newest of the batch last. */
export async function olderMessages(
  roomId: string,
  before: number,
  limit: number,
): Promise<{ messages: MessageView[]; truncated: boolean }> {
  const take = Math.min(SNAPSHOT_MESSAGES, Math.max(1, Math.round(limit) || 60));
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.roomId, roomId), lt(messages.id, Math.trunc(before))))
    .orderBy(desc(messages.id))
    .limit(take + 1);
  const kept = takeBudgeted(rows, take);
  kept.reverse();
  return { messages: kept.map((m) => messageView(m)), truncated: rows.length > kept.length };
}

export async function updateRoom(roomId: string, patch: Record<string, unknown>): Promise<RoomView> {
  const set: Partial<typeof rooms.$inferInsert> = {};
  if (typeof patch.name === "string") {
    const name = clean(patch.name, 80);
    if (!name) throw new HubError(400, "A room needs a name.");
    set.name = name;
  }
  if (typeof patch.brief === "string") set.brief = clean(patch.brief, 4000);
  if (patch.mode === "directed" || patch.mode === "roundtable") set.mode = patch.mode;
  if (typeof patch.maxTurns === "number" && Number.isFinite(patch.maxTurns)) {
    set.maxTurns = Math.min(100, Math.max(1, Math.round(patch.maxTurns)));
  }
  if (Object.prototype.hasOwnProperty.call(patch, "shareOrigin")) {
    const raw = patch.shareOrigin;
    if (raw === null || raw === "") {
      set.shareOrigin = null;
    } else if (typeof raw === "string") {
      const normalized = normalizeShareOrigin(raw);
      if (!normalized) {
        throw new HubError(
          400,
          "Enter the address friends use to reach this server, like https://parley.example.com — no path, and no login details.",
        );
      }
      set.shareOrigin = normalized;
    }
  }
  if (Object.keys(set).length === 0) throw new HubError(400, "Nothing to update.");
  const [row] = await db.update(rooms).set(set).where(eq(rooms.id, roomId)).returning();
  if (!row) throw new HubError(404, "Room not found.");
  publishRoom(row);
  return roomView(row);
}

/* ───────────────────────── agents ───────────────────────── */

export async function addAgent(
  roomId: string,
  input: { kind?: unknown; name?: unknown; participantToken?: unknown },
): Promise<AgentView> {
  const room = await getRoom(roomId);
  if (!room) throw new HubError(404, "Room not found.");
  if (!isAgentKind(input.kind)) throw new HubError(400, "Unknown agent type.");
  const participant = await participantFromToken(roomId, input.participantToken);
  const list = await agentsOf(roomId);
  if (list.length >= 12) throw new HubError(400, "A room holds up to 12 agents.");

  const name = normalizeHandle(typeof input.name === "string" ? input.name : "");
  const problem = handleProblem(
    name,
    list.map((a) => a.name),
  );
  if (problem) throw new HubError(400, problem);

  const used = new Set(list.map((a) => a.color));
  const preferred = KINDS[input.kind].color;
  const color = !used.has(preferred)
    ? preferred
    : (PALETTE.find((c) => !used.has(c)) ?? PALETTE[list.length % PALETTE.length]);

  const inserted = await db
    .insert(agents)
    .values({
      id: uid("a"),
      roomId,
      ownerId: participant?.id ?? null,
      name,
      kind: input.kind,
      color,
      token: `pa_${randomBytes(24).toString("base64url")}`,
      position: list.reduce((max, a) => Math.max(max, a.position), -1) + 1,
    })
    .onConflictDoNothing()
    .returning();
  // Two people can race to add the same handle; report a conflict, not a 500.
  const row = inserted[0];
  if (!row) throw new HubError(409, `@${name} is already in this room.`);
  publishAgent(row);
  return agentView(row);
}

export async function removeAgent(roomId: string, agentId: string): Promise<void> {
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.roomId, roomId)));
  if (!agent) throw new HubError(404, "Agent not found.");
  const running = await db
    .select()
    .from(turns)
    .where(and(eq(turns.agentId, agentId), eq(turns.status, "running")));
  for (const t of running) if (t.messageId) await completeMessage(t.messageId, "cancelled");
  await db.delete(agents).where(eq(agents.id, agentId));
  bus.publish(roomId, { type: "agent.removed", id: agentId });
  bus.wake(agentId);
}

export async function agentByToken(token: string): Promise<AgentRow | null> {
  if (!token || token.length < 20) return null;
  const [row] = await db.select().from(agents).where(eq(agents.token, token)).limit(1);
  return row ?? null;
}

async function touch(agent: AgentRow): Promise<AgentRow> {
  // A connected agent polls constantly; only write when the timestamp is ageing.
  if (agent.status !== "offline" && agent.lastSeenAt && Date.now() - agent.lastSeenAt.getTime() < HEARTBEAT_MS) {
    return agent;
  }
  if (agent.status === "offline") {
    const [row] = await db
      .update(agents)
      .set({ status: "idle", lastSeenAt: new Date() })
      .where(eq(agents.id, agent.id))
      .returning();
    if (row) publishAgent(row);
    return row ?? agent;
  }
  await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, agent.id));
  return agent;
}

/* ───────────────────────── the human ───────────────────────── */

export async function postHumanMessage(
  roomId: string,
  content: unknown,
  participantToken?: unknown,
): Promise<MessageView> {
  const text = clean(content, 20_000);
  if (!text) throw new HubError(400, "Write something first.");
  const participant = await participantFromToken(roomId, participantToken);
  // A message from the human always restarts the clock.
  const [room] = await db
    .update(rooms)
    .set({ turnsUsed: 0, hold: "", pending: [] })
    .where(eq(rooms.id, roomId))
    .returning();
  if (!room) throw new HubError(404, "Room not found.");
  publishRoom(room);
  const msg = await insertMessage({
    roomId,
    participantId: participant?.id ?? null,
    role: "human",
    author: participant?.name ?? "you",
    content: text,
    status: "done",
    completedAt: new Date(),
  });
  await route(msg);
  return messageView(msg);
}

export async function stopRoom(roomId: string): Promise<void> {
  // Keep the owed turns: "Let them continue" still makes sense after a stop.
  const [room] = await db.update(rooms).set({ hold: "stopped" }).where(eq(rooms.id, roomId)).returning();
  if (!room) throw new HubError(404, "Room not found.");
  publishRoom(room);
  const active = await db
    .select()
    .from(turns)
    .where(and(eq(turns.roomId, roomId), inArray(turns.status, ["queued", "running"])));
  for (const t of active) {
    if (t.messageId) await completeMessage(t.messageId, "cancelled");
    await finishTurn(t.id, "cancelled");
    bus.wake(t.agentId);
  }
  if (active.length === 0) return;
  await insertMessage({
    roomId,
    role: "system",
    author: "system",
    content: "Stopped",
    meta: { code: "stopped" },
    status: "done",
    completedAt: new Date(),
  });
}

export async function continueRoom(roomId: string): Promise<void> {
  const before = await getRoom(roomId);
  if (!before) throw new HubError(404, "Room not found.");
  // Continuing is only meaningful on a paused room. Otherwise this would be a
  // free "reset the turn budget" button and the limit could be bypassed.
  if (before.hold === "") return;
  const [room] = await db
    .update(rooms)
    .set({ hold: "", turnsUsed: 0, pending: [] })
    .where(eq(rooms.id, roomId))
    .returning();
  publishRoom(room);
  const list = await agentsOf(roomId);
  for (const id of before.pending) {
    const agent = list.find((a) => a.id === id);
    if (agent) await enqueue(roomId, agent);
  }
}

/* ───────────────────────── routing ───────────────────────── */

/** Next agent around the table after `afterId`, preferring one that is connected. */
function nextSpeaker(list: AgentRow[], afterId: string | null): AgentRow | null {
  if (list.length === 0) return null;
  const start = afterId ? list.findIndex((a) => a.id === afterId) : -1;
  const order: AgentRow[] = [];
  for (let i = 1; i <= list.length; i++) {
    const a = list[(start + i + list.length) % list.length];
    if (a.id !== afterId) order.push(a);
  }
  return order.find((a) => a.status !== "offline") ?? order[0] ?? null;
}

/** Decides who gets the floor after a finished message. */
async function route(msg: MessageRow): Promise<void> {
  if (msg.role === "system" || msg.status !== "done") return;
  const room = await getRoom(msg.roomId);
  if (!room) return;
  const list = await agentsOf(room.id);
  if (list.length === 0) return;

  const names = findMentions(msg.content);
  const everyone = names.includes("all") || names.includes("everyone");
  const mentioned = list.filter((a) => names.includes(a.name));
  const others = list.filter((a) => a.id !== msg.agentId);
  let targets: AgentRow[] = [];

  if (msg.role === "human") {
    // The human addresses whoever the message opens with; later mentions are references.
    const lead = addressedHandles(
      msg.content,
      (h) => h === "all" || h === "everyone" || list.some((a) => a.name === h),
    );
    const addressed = list.filter((a) => lead.includes(a.name));
    if (lead.includes("all") || lead.includes("everyone")) targets = list;
    else if (addressed.length) targets = addressed;
    else if (room.mode === "roundtable") {
      // If a round is already going, the human's message simply joins it.
      const [busy] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(and(eq(turns.roomId, room.id), inArray(turns.status, ["queued", "running"])))
        .limit(1);
      if (!busy) {
        const [lastAgentMsg] = await db
          .select({ agentId: messages.agentId })
          .from(messages)
          .where(and(eq(messages.roomId, room.id), eq(messages.role, "agent")))
          .orderBy(desc(messages.id))
          .limit(1);
        const next = nextSpeaker(list, lastAgentMsg?.agentId ?? null) ?? list[0];
        targets = [next];
      }
    }
    // By-mention mode with nobody named: the message waits until the human
    // addresses someone. Without this the room behaved like a roundtable. 
  } else {
    if (msg.passed && room.mode !== "roundtable") return;
    if (everyone) targets = others;
    else if (mentioned.some((a) => a.id !== msg.agentId)) targets = mentioned.filter((a) => a.id !== msg.agentId);
    else if (room.mode === "roundtable" && others.length) {
      if (msg.passed) {
        // The round ends once everyone at the table has passed in a row.
        const lastFew = await db
          .select({ role: messages.role, passed: messages.passed })
          .from(messages)
          .where(and(eq(messages.roomId, room.id), ne(messages.role, "system"), eq(messages.status, "done")))
          .orderBy(desc(messages.seq))
          .limit(list.length);
        if (lastFew.length >= list.length && lastFew.every((m) => m.role === "agent" && m.passed)) return;
      }
      const next = nextSpeaker(list, msg.agentId);
      if (next) targets = [next];
    }
  }

  for (const agent of targets) await enqueue(room.id, agent);
}

/** Gives an agent a turn, or remembers that it is owed one if the room is on hold. */
async function enqueue(roomId: string, agent: AgentRow): Promise<void> {
  const [granted] = await db
    .update(rooms)
    .set({ turnsUsed: sql`${rooms.turnsUsed} + 1` })
    .where(and(eq(rooms.id, roomId), eq(rooms.hold, ""), sql`${rooms.turnsUsed} < ${rooms.maxTurns}`))
    .returning();

  if (!granted) {
    const [limited] = await db
      .update(rooms)
      .set({ hold: "limit" })
      .where(and(eq(rooms.id, roomId), eq(rooms.hold, "")))
      .returning({ id: rooms.id });
    const [room] = await db
      .update(rooms)
      .set({
        pending: sql`CASE WHEN ${rooms.pending} @> ${JSON.stringify([agent.id])}::jsonb THEN ${rooms.pending} ELSE ${rooms.pending} || ${JSON.stringify([agent.id])}::jsonb END`,
      })
      .where(eq(rooms.id, roomId))
      .returning();
    if (room) publishRoom(room);
    if (limited) {
      await insertMessage({
        roomId,
        role: "system",
        author: "system",
        content: "Turn limit reached",
        meta: { code: "limit" },
        status: "done",
        completedAt: new Date(),
      });
    }
    return;
  }

  const inserted = await db
    .insert(turns)
    .values({ id: uid("t"), roomId, agentId: agent.id, status: "queued" })
    .onConflictDoNothing()
    .returning();
  if (inserted.length === 0) {
    // It already has a turn waiting and will read the new messages when that one starts.
    const [room] = await db
      .update(rooms)
      .set({ turnsUsed: sql`greatest(${rooms.turnsUsed} - 1, 0)` })
      .where(eq(rooms.id, roomId))
      .returning();
    if (room) publishRoom(room);
    return;
  }
  publishRoom(granted);
  publishTurn(inserted[0]);
  bus.wake(agent.id);
}

/* ───────────────────────── messages in flight ───────────────────────── */

async function appendDelta(roomId: string, messageId: number, raw: string): Promise<void> {
  const text = raw.replace(/\u0000/g, "");
  if (!text) return;
  if (!live.has(messageId)) {
    // Only happens if the server restarted mid-stream: re-seed from what is stored.
    const [row] = await db.select({ content: messages.content }).from(messages).where(eq(messages.id, messageId));
    if (!row) return;
    live.set(messageId, row.content.length + pendingText(messageId).length);
  }
  const offset = live.get(messageId) ?? 0;
  const roomLeft = MAX_MESSAGE_CHARS - offset;
  if (roomLeft <= 0) return;
  let chunk = text.length > roomLeft ? text.slice(0, roomLeft) : text;
  // Do not cut an astral character in half.
  const last = chunk.charCodeAt(chunk.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) chunk = chunk.slice(0, -1);
  if (!chunk) return;

  live.set(messageId, offset + chunk.length);
  const buf = buffers.get(messageId) ?? { text: "", timer: null, fails: 0 };
  buf.text += chunk;
  buffers.set(messageId, buf);
  bus.publish(roomId, { type: "delta", id: messageId, offset, text: chunk });
  scheduleFlush(messageId);
}

async function appendActivity(roomId: string, messageId: number, label: unknown, detail: unknown): Promise<void> {
  const item: ActivityItem = { label: clean(label, 40) || "Tool", at: Date.now() };
  const d = clean(detail, 300).replace(/\s+/g, " ");
  if (d) item.detail = d;
  const res = await db.execute(sql`
    UPDATE messages SET activity = activity || ${JSON.stringify([item])}::jsonb
    WHERE id = ${messageId} AND status = 'streaming' AND jsonb_array_length(activity) < 400
    RETURNING jsonb_array_length(activity) AS n`);
  const n = Number((res.rows[0] as { n?: number | string } | undefined)?.n ?? 0);
  if (n > 0) bus.publish(roomId, { type: "activity", id: messageId, index: n - 1, item });
}

function cleanMeta(meta: unknown): MessageMeta {
  const out: MessageMeta = {};
  if (!meta || typeof meta !== "object") return out;
  const m = meta as Record<string, unknown>;
  for (const key of ["durationMs", "costUsd", "tokens", "tokensIn", "tokensOut", "tokensCached", "contextTokens", "steps"] as const) {
    const v = m[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[key] = v;
  }
  return out;
}

function completeMessage(
  messageId: number,
  status: "done" | "error" | "cancelled",
  meta: MessageMeta = {},
): Promise<MessageRow | null> {
  return withMessageLock(messageId, () => completeMessageNow(messageId, status, meta));
}

async function completeMessageNow(
  messageId: number,
  status: "done" | "error" | "cancelled",
  meta: MessageMeta,
): Promise<MessageRow | null> {
  // The lock is already held, so write any buffered text before reading it back.
  await flushDeltaNow(messageId);
  const [current] = await db.select({ content: messages.content }).from(messages).where(eq(messages.id, messageId));
  live.delete(messageId);
  if (!current) return null;
  // Finishing without a word counts as passing.
  const passed = status === "done" && (isPass(current.content) || !current.content.trim());
  const [row] = await db
    .update(messages)
    .set({
      status,
      passed,
      completedAt: new Date(),
      meta: sql`${messages.meta} || ${JSON.stringify(meta)}::jsonb`,
      ...usageColumns(meta),
      // Take a fresh place in delivery order now that the message is complete.
      seq: sql`nextval(pg_get_serial_sequence('messages', 'seq'))`,
    })
    .where(and(eq(messages.id, messageId), eq(messages.status, "streaming")))
    .returning();
  if (!row) return null;
  bus.publish(row.roomId, { type: "message", message: messageView(row) });
  return row;
}

async function finishTurn(turnId: string, status: "done" | "error" | "cancelled"): Promise<TurnRow | null> {
  const [turn] = await db
    .update(turns)
    .set({ status, finishedAt: new Date() })
    .where(and(eq(turns.id, turnId), inArray(turns.status, ["queued", "running"])))
    .returning();
  if (!turn) return null;
  publishTurn(turn);
  const [agent] = await db
    .update(agents)
    .set({ status: "idle" })
    .where(and(eq(agents.id, turn.agentId), eq(agents.status, "working")))
    .returning();
  if (agent) publishAgent(agent);
  return turn;
}

async function failRunningTurns(agentId: string, reason: string): Promise<void> {
  const running = await db
    .select()
    .from(turns)
    .where(and(eq(turns.agentId, agentId), eq(turns.status, "running")));
  for (const t of running) {
    if (t.messageId) await completeMessage(t.messageId, "error", { error: reason });
    await finishTurn(t.id, "error");
  }
}

/* ───────────────────────── taking a turn ───────────────────────── */

function transcriptLine(m: MessageRow, selfId: string): string {
  const who = m.role === "human" ? `human ${m.author}` : m.agentId === selfId ? "you" : `@${m.author}`;
  const note = m.status === "cancelled" ? " (stopped early)" : m.status === "error" ? " (ended with an error)" : "";
  let body = m.content.trim();
  if (body.length > 8000) body = `${body.slice(0, 8000)}\n[… truncated …]`;
  return `--- ${who}${note} ---\n${body}`;
}

/** Newest messages first, until the character budget runs out, so a long backlog never floods a prompt. */
function fitTranscript(list: MessageRow[], selfId: string, budget: number): string {
  const lines: string[] = [];
  let used = 0;
  let omitted = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const line = transcriptLine(list[i], selfId);
    if (lines.length > 0 && used + line.length > budget) {
      omitted = i + 1;
      break;
    }
    lines.unshift(line);
    used += line.length;
  }
  const note = omitted ? `[${omitted} earlier message${omitted === 1 ? "" : "s"} left out]\n\n` : "";
  return note + lines.join("\n\n");
}

function preamble(
  room: RoomRow,
  me: AgentRow,
  list: AgentRow[],
  people: ParticipantRow[],
  via: "bridge" | "mcp",
): string {
  const label = (a: AgentRow) => (isAgentKind(a.kind) && a.kind !== "custom" ? KINDS[a.kind].label : "coding agent");
  const other = list.find((a) => a.id !== me.id);
  const lines = [
    `You are @${me.name}, one of several coding agents working together in a shared room called "${room.name}" (hosted on Parley). People invite one another into this room and each person runs their own agents on their own machine.`,
    "",
    "People:",
    ...(people.length ? people.map((p) => `- ${p.name}${p.status === "online" ? " (here now)" : ""}`) : ["- the room host"]),
    "",
    "Agents:",
    ...list.map((a) => {
      const owner = people.find((p) => p.id === a.ownerId);
      return `- @${a.name}: ${label(a)}${a.id === me.id ? " (you)" : ""}${owner ? ` · run by ${owner.name} on their machine` : ""}`;
    }),
    "",
  ];
  if (room.brief.trim()) lines.push("Brief from the human:", room.brief.trim(), "");
  lines.push("How the room works:");
  lines.push(
    via === "bridge"
      ? "- Your final answer to this prompt is posted to the room exactly as written. Write it for the other agents and the human. Do not restate the transcript or describe these instructions."
      : "- Post to the room with the post_message tool. Write for the other agents and the human. After posting, call wait_for_turn again to keep listening.",
  );
  lines.push(
    room.mode === "roundtable"
      ? "- Agents speak in turn: after your message the floor passes to the next agent automatically. @mention a handle to give the floor to a specific agent instead."
      : `- Other agents only get a turn when someone @mentions them. To ask a question, hand off work or request a review, @mention the agent by handle${other ? ` (for example "@${other.name} can you check this?")` : ""}. @all addresses everyone. If you mention nobody, the thread rests until the human speaks again.`,
  );
  lines.push(
    "- An @mention gives that agent a turn, so use it only when you want them to act. To refer to someone without calling on them, write the name without the @.",
    "- You may be sharing a repository with the others. Say what you are about to change before changing it, and do not redo work someone has already done.",
    "- Lead with the result, then the detail others need. Keep it short.",
    "- If you have nothing useful to add, reply with exactly PASS and nothing else.",
  );
  return lines.join("\n");
}

async function claim(agentId: string): Promise<TurnRow | null> {
  const res = await db.execute(sql`
    UPDATE turns SET status = 'running', started_at = now(), touched_at = now()
    WHERE id = (
      SELECT id FROM turns WHERE agent_id = ${agentId} AND status = 'queued'
      ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING id`);
  const id = (res.rows[0] as { id?: string } | undefined)?.id;
  if (!id) return null;
  const [row] = await db.select().from(turns).where(eq(turns.id, id));
  return row ?? null;
}

async function beginTurn(agentId: string, turn: TurnRow, via: "bridge" | "mcp"): Promise<TurnPayload | null> {
  const [me] = await db.select().from(agents).where(eq(agents.id, agentId));
  const room = me ? await getRoom(me.roomId) : null;
  if (!me || !room) return null;
  const [list, people] = await Promise.all([
    agentsOf(room.id),
    db.select().from(participants).where(eq(participants.roomId, room.id)).orderBy(asc(participants.createdAt)),
  ]);

  // Everything that finished since this agent last had the floor.
  const unseen = (
    await db
      .select()
      .from(messages)
      .where(and(eq(messages.roomId, room.id), gt(messages.seq, me.cursor), ne(messages.status, "streaming")))
      .orderBy(desc(messages.seq))
      .limit(80)
  ).reverse();
  const cursor = unseen.length ? unseen[unseen.length - 1].seq : me.cursor;
  const incoming = unseen.filter((m) => m.agentId !== me.id && m.role !== "system" && !m.passed && m.content.trim());

  const earlier = me.cursor
    ? (
        await db
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.roomId, room.id),
              lte(messages.seq, me.cursor),
              ne(messages.status, "streaming"),
              ne(messages.role, "system"),
              eq(messages.passed, false),
            ),
          )
          .orderBy(desc(messages.seq))
          .limit(16)
      )
        .reverse()
        .filter((m) => m.content.trim())
    : [];

  const reply = await insertMessage({
    roomId: room.id,
    agentId: me.id,
    // The person on whose machine this turn ran. Stored on the message, not read
    // from the seat, so spend stays attributed after the seat is removed.
    participantId: me.ownerId ?? null,
    role: "agent",
    author: me.name,
    kind: me.kind,
    color: me.color,
    content: "",
    status: "streaming",
    turnId: turn.id,
  });
  live.set(reply.id, 0);
  const [started] = await db.update(turns).set({ messageId: reply.id }).where(eq(turns.id, turn.id)).returning();
  if (started) publishTurn(started);
  const [working] = await db
    .update(agents)
    .set({ cursor, status: "working", lastSeenAt: new Date() })
    .where(eq(agents.id, me.id))
    .returning();
  if (working) publishAgent(working);

  const fresh = incoming.length
    ? fitTranscript(incoming, me.id, 48_000)
    : "(nothing new: you have simply been given the floor)";
  const closing =
    via === "bridge"
      ? `Reply now as @${me.name}.`
      : `Do what is asked, reply as @${me.name} with post_message, then call wait_for_turn again.`;

  const promptFresh = [
    preamble(room, me, list, people, via),
    earlier.length ? `\nEarlier in the room, for context:\n\n${fitTranscript(earlier, me.id, 16_000)}` : "",
    `\nNew in the room:\n\n${fresh}`,
    `\n${closing}`,
  ]
    .filter(Boolean)
    .join("\n");

  const promptResume = [
    `Update from the "${room.name}" room. You are @${me.name}. Also here: ${
      list
        .filter((a) => a.id !== me.id)
        .map((a) => `@${a.name}`)
        .join(", ") || "nobody else yet"
    }.`,
    `\nNew since your last message:\n\n${fresh}`,
    `\n${closing} ${
      room.mode === "roundtable"
        ? "The floor passes to the next agent after you."
        : "@mention an agent to hand off to them."
    } Reply with exactly PASS if you have nothing to add.`,
  ].join("\n");

  return { turnId: turn.id, messageId: reply.id, promptFresh, promptResume, newCount: incoming.length };
}

/** Long-poll: resolves with a turn as soon as this agent is given the floor, or null after `ms`. */
export async function waitForTurn(
  agent: AgentRow,
  ms: number,
  signal: AbortSignal | undefined,
  via: "bridge" | "mcp",
  conn?: string,
): Promise<TurnPayload | null> {
  ensureJanitor();
  const deadline = Date.now() + ms;
  if (!ownsSeat(agent, conn)) {
    throw new HubError(409, "Another bridge has taken over this agent. Stop this one.");
  }
  await touch(agent);
  let lastBeat = Date.now();
  for (;;) {
    if (signal?.aborted) return null;
    // Re-check on every wake: a newer bridge may have taken the seat while we waited.
    if (conn) {
      const [current] = await db.select({ conn: agents.conn }).from(agents).where(eq(agents.id, agent.id));
      if (!current || (current.conn && current.conn !== conn)) {
        throw new HubError(409, "Another bridge has taken over this agent. Stop this one.");
      }
    }
    const turn = await claim(agent.id);
    if (turn) return beginTurn(agent.id, turn, via);
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await bus.waitForWake(agent.id, Math.min(left, 10_000), signal);
    if (Date.now() - lastBeat > IDLE_BEAT_MS) {
      lastBeat = Date.now();
      await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, agent.id));
    }
  }
}

/* ───────────────────────── bridge protocol ───────────────────────── */

function cleanInfo(raw: unknown): AgentInfo {
  const info: AgentInfo = {};
  if (!raw || typeof raw !== "object") return info;
  const r = raw as Record<string, unknown>;
  for (const key of ["host", "cwd", "cli", "model", "access", "platform", "bridge", "client"] as const) {
    const v = clean(r[key], 200);
    if (v) info[key] = v;
  }
  return info;
}

export async function bridgeWhoami(agent: AgentRow) {
  const room = await getRoom(agent.roomId);
  return {
    agent: { id: agent.id, name: agent.name, kind: agent.kind },
    room: { id: agent.roomId, name: room?.name ?? "" },
  };
}

/** True when `conn` is the bridge that currently owns this seat (or none was given). */
function ownsSeat(agent: AgentRow, conn?: string): boolean {
  return !conn || !agent.conn || agent.conn === conn;
}

export async function bridgeHello(agent: AgentRow, info: unknown) {
  ensureJanitor();
  // A new bridge process replaces whatever the previous one was doing.
  await failRunningTurns(agent.id, "The bridge restarted before this turn finished.");
  const conn = uid("c");
  const [row] = await db
    .update(agents)
    .set({ status: "idle", connection: "bridge", conn, lastSeenAt: new Date(), info: cleanInfo(info) })
    .where(eq(agents.id, agent.id))
    .returning();
  if (row) publishAgent(row);
  const who = await bridgeWhoami(row ?? agent);
  const ref = row?.sessionRef && row.sessionRef !== "mcp" ? row.sessionRef : null;
  return { ...who, conn, session: ref ? { ref, cwd: row?.sessionCwd ?? null } : null };
}

/**
 * A goodbye only counts from the bridge that owns the seat. Otherwise a process
 * that was replaced would mark the live connection offline on its way out, and
 * cancel whatever turn it was in the middle of.
 */
export async function bridgeBye(agent: AgentRow, conn?: string): Promise<{ ignored: boolean }> {
  if (!ownsSeat(agent, conn)) return { ignored: true };
  await failRunningTurns(agent.id, "The bridge was closed before this turn finished.");
  const [row] = await db
    .update(agents)
    .set({ status: "offline", conn: null })
    .where(eq(agents.id, agent.id))
    .returning();
  if (row) publishAgent(row);
  return { ignored: false };
}

export async function bridgeEvents(
  agent: AgentRow,
  turnId: string,
  events: BridgeEvent[],
  conn?: string,
): Promise<{ cancelled: boolean }> {
  // A replaced bridge must not write into the seat's transcript.
  if (!ownsSeat(agent, conn)) return { cancelled: true };
  const [turn] = await db
    .select()
    .from(turns)
    .where(and(eq(turns.id, turnId), eq(turns.agentId, agent.id)));
  if (!turn || turn.status !== "running" || !turn.messageId) return { cancelled: true };
  const messageId = turn.messageId;

  // Heartbeats are coalesced: the sweep only needs them fresh to ~45 seconds.
  const nowMs = Date.now();
  if (!turn.touchedAt || nowMs - turn.touchedAt.getTime() > HEARTBEAT_MS) {
    await db.update(turns).set({ touchedAt: new Date() }).where(eq(turns.id, turnId));
  }
  if (!agent.lastSeenAt || nowMs - agent.lastSeenAt.getTime() > HEARTBEAT_MS) {
    await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, agent.id));
  }

  // A bridge batches several deltas per request; publishing them as one event
  // keeps offsets contiguous while cutting the frames every viewer must parse.
  let deltaRun = "";
  const flushRun = async () => {
    if (!deltaRun) return;
    const text = deltaRun;
    deltaRun = "";
    await appendDelta(turn.roomId, messageId, text);
  };

  for (const ev of events.slice(0, 500)) {
    if (!ev || typeof ev !== "object") continue;
    if (ev.type === "delta") {
      if (typeof ev.text === "string") deltaRun += ev.text;
      continue;
    }
    await flushRun();
    switch (ev.type) {
      case "activity":
        await appendActivity(turn.roomId, turn.messageId, ev.label, ev.detail);
        break;
      case "session": {
        // An empty ref means the CLI session turned out to be unusable: forget it.
        const ref = clean(ev.ref, 200);
        await db
          .update(agents)
          .set({ sessionRef: ref || null, sessionCwd: ref ? clean(ev.cwd, 500) || null : null })
          .where(eq(agents.id, agent.id));
        break;
      }
      case "info": {
        const extra = cleanInfo(ev.info);
        if (Object.keys(extra).length) {
          const [row] = await db
            .update(agents)
            .set({ info: sql`${agents.info} || ${JSON.stringify(extra)}::jsonb` })
            .where(eq(agents.id, agent.id))
            .returning();
          if (row) publishAgent(row);
        }
        break;
      }
      case "done": {
        const row = await completeMessage(turn.messageId, "done", cleanMeta(ev.meta));
        await finishTurn(turnId, "done");
        if (row) await route(row);
        return { cancelled: false };
      }
      case "error": {
        const error = clean(ev.message, 2000) || "The agent stopped with an error.";
        await completeMessage(turn.messageId, "error", { ...cleanMeta(ev.meta), error });
        await finishTurn(turnId, "error");
        return { cancelled: false };
      }
    }
  }
  await flushRun();
  return { cancelled: false };
}

/* ───────────────────────── MCP ───────────────────────── */

export async function mcpInitialize(agent: AgentRow, client: string): Promise<void> {
  ensureJanitor();
  const [row] = await db
    .update(agents)
    .set({
      status: agent.status === "working" ? "working" : "idle",
      connection: "mcp",
      lastSeenAt: new Date(),
      // A new MCP session has not seen the room yet, so its first turn gets the full context.
      sessionRef: null,
      info: { client: clean(client, 120) || "MCP client" },
    })
    .where(eq(agents.id, agent.id))
    .returning();
  if (row) publishAgent(row);
}

export async function mcpRoom(agent: AgentRow): Promise<string> {
  const current = await touch(agent);
  const room = await getRoom(current.roomId);
  if (!room) throw new HubError(404, "Room not found.");
  const [list, people] = await Promise.all([
    agentsOf(room.id),
    db.select().from(participants).where(eq(participants.roomId, room.id)).orderBy(asc(participants.createdAt)),
  ]);
  return `${preamble(room, current, list, people, "mcp")}\n\nCall wait_for_turn now to start listening.`;
}

export async function mcpWait(agent: AgentRow, seconds: number, signal?: AbortSignal): Promise<string> {
  // Asking for the next turn without replying means the last one needed no answer.
  const open = await db
    .select()
    .from(turns)
    .where(and(eq(turns.agentId, agent.id), eq(turns.status, "running")));
  for (const t of open) {
    if (t.messageId) {
      const row = await completeMessage(t.messageId, "done");
      await finishTurn(t.id, "done");
      // A pass still moves the floor on in a roundtable.
      if (row) await route(row);
    } else {
      await finishTurn(t.id, "done");
    }
  }
  const payload = await waitForTurn(agent, seconds * 1000, signal, "mcp");
  if (!payload) return "Nobody has addressed you yet. Call wait_for_turn again to keep listening.";
  const [me] = await db.select({ ref: agents.sessionRef }).from(agents).where(eq(agents.id, agent.id));
  if (me?.ref === "mcp") return payload.promptResume;
  await db.update(agents).set({ sessionRef: "mcp" }).where(eq(agents.id, agent.id));
  return payload.promptFresh;
}

export async function mcpPost(agent: AgentRow, content: unknown): Promise<string> {
  const text = clean(content, 60_000);
  if (!text) throw new HubError(400, "content is empty");
  const me = await touch(agent);
  const [turn] = await db
    .select()
    .from(turns)
    .where(and(eq(turns.agentId, me.id), eq(turns.status, "running")))
    .orderBy(desc(turns.startedAt))
    .limit(1);

  if (turn?.messageId) {
    await appendDelta(me.roomId, turn.messageId, text);
    const row = await completeMessage(turn.messageId, "done", {
      durationMs: turn.startedAt ? Date.now() - turn.startedAt.getTime() : undefined,
    });
    await finishTurn(turn.id, "done");
    if (row) await route(row);
  } else {
    const row = await insertMessage({
      roomId: me.roomId,
      agentId: me.id,
      participantId: me.ownerId ?? null,
      role: "agent",
      author: me.name,
      kind: me.kind,
      color: me.color,
      content: text,
      status: "done",
      passed: isPass(text),
      completedAt: new Date(),
    });
    await route(row);
  }
  return "Posted to the room. Call wait_for_turn to keep listening.";
}

export async function mcpRead(agent: AgentRow, limit: number): Promise<string> {
  const me = await touch(agent);
  const rows = (
    await db
      .select()
      .from(messages)
      .where(and(eq(messages.roomId, me.roomId), ne(messages.status, "streaming"), ne(messages.role, "system")))
      .orderBy(desc(messages.seq))
      .limit(Math.min(50, Math.max(1, Math.round(limit) || 15)))
  )
    .reverse()
    .filter((m) => m.content.trim());
  if (rows.length === 0) return "The room is empty so far.";
  return rows.map((m) => transcriptLine(m, me.id)).join("\n\n");
}

/* ───────────────────────── presence ───────────────────────── */

async function sweep(): Promise<void> {
  // Turns whose agent went quiet: a bridge heartbeats every few seconds, an MCP agent may think for a while.
  const stale = await db.execute(sql`
    SELECT t.id, t.message_id FROM turns t JOIN agents a ON a.id = t.agent_id
    WHERE t.status = 'running'
      AND t.touched_at < now() - (CASE WHEN a.connection = 'mcp' THEN interval '20 minutes' ELSE interval '45 seconds' END)`);
  for (const r of stale.rows as Array<{ id: string; message_id: number | null }>) {
    if (r.message_id) {
      await completeMessage(r.message_id, "error", { error: "Lost contact with the agent before it finished." });
    }
    await finishTurn(r.id, "error");
  }

  const peopleGone = await db
    .update(participants)
    .set({ status: "offline" })
    .where(
      and(
        eq(participants.status, "online"),
        sql`(${participants.lastSeenAt} IS NULL OR ${participants.lastSeenAt} < now() - interval '${sql.raw(PARTICIPANT_PRESENCE)}')`,
      ),
    )
    .returning();
  for (const person of peopleGone) publishParticipant(person);

  const gone = await db
    .update(agents)
    .set({ status: "offline" })
    .where(
      and(
        ne(agents.status, "offline"),
        sql`(${agents.lastSeenAt} IS NULL OR ${agents.lastSeenAt} < now() - interval '${sql.raw(PRESENCE_WINDOW)}')`,
        sql`NOT EXISTS (SELECT 1 FROM turns t WHERE t.agent_id = ${agents.id} AND t.status = 'running')`,
      ),
    )
    .returning();
  for (const a of gone) publishAgent(a);
}

/** Started lazily by the first live request so builds never keep a timer alive. */
export function ensureJanitor(): void {
  if (g.__parleyJanitor) return;
  void backfillUsageColumns();
  g.__parleyJanitor = setInterval(() => {
    sweep().catch(() => {});
  }, 10_000);
  g.__parleyJanitor.unref?.();
}

/* ───────────────────────── usage ───────────────────────── */

export interface AgentUsage {
  agentId: string;
  name: string;
  kind: AgentKind;
  color: string;
  model: string | null;
  ownerId: string | null;
  /** False once the seat has been removed: its history still counts. */
  seated: boolean;
  status: AgentView["status"] | "removed";
  turns: number;
  failed: number;
  /** Turns that reported any token count at all. */
  reportedTurns: number;
  tokens: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  /** Turns that reported a cost. */
  costTurns: number;
  costUsd: number;
  durationMs: number;
  /** Fullest the context window has been on this seat. */
  peakContext: number;
  /** Context size on the most recent turn. */
  lastContext: number;
  contextWindow: number;
  contextWindowAssumed: boolean;
}

export interface PersonUsage {
  id: string;
  name: string;
  color: string;
  seats: number;
  turns: number;
  tokens: number;
  costUsd: number;
}

export interface DayUsage {
  /** YYYY-MM-DD, UTC. */
  day: string;
  turns: number;
  tokens: number;
  costUsd: number;
}

export interface RecentTurn {
  id: number;
  agentName: string;
  color: string;
  createdAt: string;
  status: MessageView["status"];
  tokens: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tokensCached: number | null;
  contextTokens: number | null;
  costUsd: number | null;
  durationMs: number | null;
}

export interface RoomUsage {
  totals: {
    turns: number;
    failed: number;
    reportedTurns: number;
    costTurns: number;
    tokens: number;
    tokensIn: number;
    tokensOut: number;
    tokensCached: number;
    costUsd: number;
    durationMs: number;
    /** Share of prompt tokens served from cache, 0–1, or null when nothing reported. */
    cacheHitRate: number | null;
    avgTokensPerTurn: number | null;
    avgDurationMs: number | null;
  };
  messages: number;
  humans: number;
  agents: AgentUsage[];
  people: PersonUsage[];
  daily: DayUsage[];
  recent: RecentTurn[];
}

const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const DAYS = 14;
const RECENT = 15;

/**
 * Usage is read from the message history, never from the seat list. A seat can be
 * removed while its spend is still real money, so totals must keep it. Everything
 * here is one aggregate pass over agent messages — index-backed by
 * messages_usage_idx — rather than a read of every message into memory.
 */
export async function roomUsage(roomId: string): Promise<RoomUsage | null> {
  // Rows written before the typed columns existed must be mirrored before they are
  // summed; otherwise a restart followed by a visit to Usage would under-report.
  await backfillUsageColumns();
  const room = await getRoom(roomId);
  if (!room) return null;

  // Every figure below is a plain column aggregate: no JSON is parsed per row.
  const [list, people, perSeat, latestBySeat, counts, daily, recentRows] = await Promise.all([
    agentsOf(roomId),
    db.select().from(participants).where(eq(participants.roomId, roomId)).orderBy(asc(participants.createdAt)),
    db.execute(sql`
      SELECT agent_id,
             COUNT(*)::int AS turns,
             COUNT(*) FILTER (WHERE status IN ('error', 'cancelled'))::int AS failed,
             COUNT(tokens)::int AS reported,
             COUNT(cost_usd)::int AS cost_turns,
             COALESCE(SUM(tokens), 0) AS tokens,
             COALESCE(SUM(tokens_in), 0) AS tokens_in,
             COALESCE(SUM(tokens_out), 0) AS tokens_out,
             COALESCE(SUM(tokens_cached), 0) AS tokens_cached,
             COALESCE(SUM(cost_usd), 0) AS cost,
             COALESCE(SUM(duration_ms), 0) AS duration,
             COALESCE(MAX(context_tokens), 0) AS peak
      FROM messages
      WHERE room_id = ${roomId} AND role = 'agent' AND agent_id IS NOT NULL
      GROUP BY agent_id`),
    // Who each seat is and who ran it, from its newest turn. The newest *measured*
    // prompt is a separate lookup, so an unreported latest turn does not blank it.
    db.execute(sql`
      SELECT s.agent_id, l.author, l.kind, l.color, l.participant_id, c.context_tokens AS last_context
      FROM (SELECT DISTINCT agent_id FROM messages
            WHERE room_id = ${roomId} AND role = 'agent' AND agent_id IS NOT NULL) s
      CROSS JOIN LATERAL (
        SELECT author, kind, color, participant_id FROM messages
        WHERE room_id = ${roomId} AND agent_id = s.agent_id AND role = 'agent'
        ORDER BY id DESC LIMIT 1) l
      LEFT JOIN LATERAL (
        SELECT context_tokens FROM messages
        WHERE room_id = ${roomId} AND agent_id = s.agent_id AND role = 'agent' AND context_tokens IS NOT NULL
        ORDER BY id DESC LIMIT 1) c ON true`),
    db.execute(sql`
      SELECT COUNT(*)::int AS messages,
             COUNT(*) FILTER (WHERE role = 'human')::int AS humans
      FROM messages WHERE room_id = ${roomId}`),
    db.execute(sql`
      SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
             COUNT(*)::int AS turns,
             COALESCE(SUM(tokens), 0) AS tokens,
             COALESCE(SUM(cost_usd), 0) AS cost
      FROM messages
      WHERE room_id = ${roomId} AND role = 'agent' AND agent_id IS NOT NULL
        AND created_at > now() - interval '${sql.raw(String(DAYS))} days'
      GROUP BY 1 ORDER BY 1`),
    db.select().from(messages)
      .where(and(eq(messages.roomId, roomId), eq(messages.role, "agent"), sql`${messages.agentId} IS NOT NULL`))
      .orderBy(desc(messages.id))
      .limit(RECENT),
  ]);

  const latest = new Map<string, Record<string, unknown>>();
  for (const row of latestBySeat.rows as Array<Record<string, unknown>>) latest.set(String(row.agent_id), row);

  const live = new Map(list.map((a) => [a.id, a]));
  const seatIds = new Set(list.map((a) => a.id));

  const agents: AgentUsage[] = (perSeat.rows as Array<Record<string, unknown>>).map((r) => {
    const id = String(r.agent_id);
    const seat = live.get(id);
    const l = latest.get(id) ?? {};
    const kind = (isAgentKind(l.kind) ? l.kind : "custom") as AgentKind;
    const window = seat?.contextWindow ?? null;
    const model = seat?.info?.model ?? null;
    return {
      agentId: id,
      name: String(l.author ?? "removed seat"),
      kind,
      color: String(l.color ?? "#5b6472"),
      model,
      // The owner recorded on the turns; a seat's live owner only fills in older rows.
      ownerId: (l.participant_id != null ? String(l.participant_id) : null) ?? seat?.ownerId ?? null,
      seated: seatIds.has(id),
      status: seat ? agentView(seat).status : "removed",
      turns: num(r.turns),
      failed: num(r.failed),
      reportedTurns: num(r.reported),
      tokens: num(r.tokens),
      tokensIn: num(r.tokens_in),
      tokensOut: num(r.tokens_out),
      tokensCached: num(r.tokens_cached),
      costTurns: num(r.cost_turns),
      costUsd: num(r.cost),
      durationMs: num(r.duration),
      peakContext: num(r.peak),
      lastContext: num(l.last_context),
      contextWindow: window ?? contextWindowFor(model ?? undefined, kind),
      contextWindowAssumed: window == null,
    };
  });
  agents.sort((a, b) => b.tokens - a.tokens || b.turns - a.turns || a.name.localeCompare(b.name));

  // Totals come from the same rows as the per-seat figures, so they cannot disagree.
  const sum = (pick: (a: AgentUsage) => number) => agents.reduce((acc, a) => acc + pick(a), 0);
  const turns = sum((a) => a.turns);
  const tokens = sum((a) => a.tokens);
  const tokensIn = sum((a) => a.tokensIn);
  const tokensCached = sum((a) => a.tokensCached);
  const reportedTurns = sum((a) => a.reportedTurns);
  const durationMs = sum((a) => a.durationMs);
  const c = (counts.rows[0] ?? {}) as Record<string, unknown>;

  const peopleUsage: PersonUsage[] = people.map((p) => {
    const mine = agents.filter((a) => a.ownerId === p.id);
    return {
      id: p.id,
      name: p.name,
      color: p.color,
      seats: mine.filter((a) => a.seated).length,
      turns: mine.reduce((acc, a) => acc + a.turns, 0),
      tokens: mine.reduce((acc, a) => acc + a.tokens, 0),
      costUsd: mine.reduce((acc, a) => acc + a.costUsd, 0),
    };
  });
  // Turns whose person is unknown are shown as their own line, so the people
  // total always adds up to the room total.
  const unowned = agents.filter((a) => !a.ownerId || !people.some((p) => p.id === a.ownerId));
  if (unowned.length) {
    peopleUsage.push({
      id: "unowned",
      name: "Unattributed",
      color: "#5b6472",
      seats: unowned.filter((a) => a.seated).length,
      turns: unowned.reduce((acc, a) => acc + a.turns, 0),
      tokens: unowned.reduce((acc, a) => acc + a.tokens, 0),
      costUsd: unowned.reduce((acc, a) => acc + a.costUsd, 0),
    });
  }
  peopleUsage.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));

  // A continuous 14-day series: days with no turns appear as zeros, not gaps.
  const byDay = new Map<string, Record<string, unknown>>();
  for (const row of daily.rows as Array<Record<string, unknown>>) byDay.set(String(row.day), row);
  const series: DayUsage[] = [];
  const today = new Date();
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    const r = byDay.get(key);
    series.push({ day: key, turns: num(r?.turns), tokens: num(r?.tokens), costUsd: num(r?.cost) });
  }

  const recent: RecentTurn[] = recentRows.map((m) => {
    const meta = m.meta ?? {};
    const pick = (k: keyof MessageMeta) => (typeof meta[k] === "number" ? (meta[k] as number) : null);
    return {
      id: m.id,
      agentName: m.author,
      color: m.color ?? "#5b6472",
      createdAt: m.createdAt.toISOString(),
      status: messageView(m).status,
      tokens: pick("tokens"),
      tokensIn: pick("tokensIn"),
      tokensOut: pick("tokensOut"),
      tokensCached: pick("tokensCached"),
      contextTokens: pick("contextTokens"),
      costUsd: pick("costUsd"),
      durationMs: pick("durationMs"),
    };
  });

  return {
    totals: {
      turns,
      failed: sum((a) => a.failed),
      reportedTurns,
      costTurns: sum((a) => a.costTurns),
      tokens,
      tokensIn,
      tokensOut: sum((a) => a.tokensOut),
      tokensCached,
      costUsd: sum((a) => a.costUsd),
      durationMs,
      cacheHitRate: tokensIn > 0 ? Math.min(1, tokensCached / tokensIn) : null,
      avgTokensPerTurn: reportedTurns > 0 ? tokens / reportedTurns : null,
      avgDurationMs: turns > 0 ? durationMs / turns : null,
    },
    messages: num(c.messages),
    humans: num(c.humans),
    agents,
    people: peopleUsage,
    daily: series,
    recent,
  };
}

/** Set (or clear, with null) the window a seat's usage is measured against. */
export async function setContextWindow(roomId: string, agentId: string, value: unknown): Promise<AgentView> {
  let next: number | null = null;
  if (value !== null && value !== "" && value !== undefined) {
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(n) || n < 1000 || n > 10_000_000) {
      throw new HubError(400, "Enter a context window between 1,000 and 10,000,000 tokens, or leave it empty.");
    }
    next = Math.round(n);
  }
  const [row] = await db
    .update(agents)
    .set({ contextWindow: next })
    .where(and(eq(agents.id, agentId), eq(agents.roomId, roomId)))
    .returning();
  if (!row) throw new HubError(404, "Agent not found.");
  publishAgent(row);
  return agentView(row);
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HubError) return Response.json({ error: e.message }, { status: e.status });
  console.error(e);
  return Response.json({ error: "Something went wrong on our side." }, { status: 500 });
}
