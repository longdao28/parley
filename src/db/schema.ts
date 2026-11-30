import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { ActivityItem, AgentInfo, MessageMeta } from "../lib/types";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/** A room is a shared conversation. Its id is an unguessable link. */
export const rooms = pgTable("rooms", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  brief: text("brief").notNull().default(""),
  /** directed: agents answer when addressed. roundtable: the floor passes around. */
  mode: text("mode").notNull().default("directed"),
  /** Agent turns allowed after each human message. */
  maxTurns: integer("max_turns").notNull().default(12),
  turnsUsed: integer("turns_used").notNull().default(0),
  /** '' = running, 'limit' = turn limit reached, 'stopped' = stopped by the human. */
  hold: text("hold").notNull().default(""),
  /** Agent ids that were owed a turn when the room went on hold. */
  pending: jsonb("pending").$type<string[]>().notNull().default([]),
  /**
   * Canonical address this room is shared from, when the host browses at
   * localhost or over a LAN but friends reach it elsewhere. Null = use the
   * deployment default or however the current browser got here.
   */
  shareOrigin: text("share_origin"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** A named person who joined this room from a shared invite link. */
export const participants = pgTable(
  "participants",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    token: text("token").notNull(),
    color: text("color").notNull(),
    status: text("status").notNull().default("online"),
    lastSeenAt: ts("last_seen_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("participants_token_idx").on(t.token),
    index("participants_room_status_idx").on(t.roomId, t.status),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    /** Person who seated this agent; null for legacy / server-created seats. */
    ownerId: text("owner_id").references(() => participants.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    connection: text("connection").notNull().default("bridge"),
    color: text("color").notNull(),
    token: text("token").notNull(),
    /**
     * Identifies the bridge process that currently owns the seat. A bridge that
     * was replaced (restarted, or run twice) is refused, so a stale process can
     * never mark a live one offline or cancel its turn.
     */
    conn: text("conn"),
    status: text("status").notNull().default("offline"),
    position: integer("position").notNull().default(0),
    /** Highest message seq already delivered to this agent. */
    cursor: bigint("cursor", { mode: "number" }).notNull().default(0),
    /** The CLI's own session id, so each turn resumes the same conversation. */
    sessionRef: text("session_ref"),
    sessionCwd: text("session_cwd"),
    info: jsonb("info").$type<AgentInfo>().notNull().default({}),
    /** Context window to measure usage against. Null = estimate from the model. */
    contextWindow: integer("context_window"),
    lastSeenAt: ts("last_seen_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agents_token_idx").on(t.token),
    uniqueIndex("agents_room_name_idx").on(t.roomId, t.name),
  ],
);

export const messages = pgTable(
  "messages",
  {
    /** Creation order: what the transcript shows. */
    id: serial("id").primaryKey(),
    /** Completion order: what agents are delivered. Re-issued when a message finishes. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    /** Person who wrote this human message. */
    participantId: text("participant_id").references(() => participants.id, { onDelete: "set null" }),
    agentId: text("agent_id"),
    role: text("role").notNull(),
    author: text("author").notNull(),
    kind: text("kind"),
    color: text("color"),
    content: text("content").notNull().default(""),
    status: text("status").notNull().default("done"),
    passed: boolean("passed").notNull().default(false),
    activity: jsonb("activity").$type<ActivityItem[]>().notNull().default([]),
    meta: jsonb("meta").$type<MessageMeta>().notNull().default({}),
    /*
     * Usage mirrored out of `meta` into typed columns, so analytics sums plain
     * numbers instead of parsing JSON for every row on every poll. NULL means the
     * CLI reported nothing for that figure, which is not the same as zero.
     */
    tokens: bigint("tokens", { mode: "number" }),
    tokensIn: bigint("tokens_in", { mode: "number" }),
    tokensOut: bigint("tokens_out", { mode: "number" }),
    tokensCached: bigint("tokens_cached", { mode: "number" }),
    contextTokens: bigint("context_tokens", { mode: "number" }),
    costUsd: doublePrecision("cost_usd"),
    durationMs: bigint("duration_ms", { mode: "number" }),
    turnId: text("turn_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    completedAt: ts("completed_at"),
  },
  (t) => [
    index("messages_room_id_idx").on(t.roomId, t.id),
    index("messages_room_seq_idx").on(t.roomId, t.seq),
    // Usage reads only agent messages, grouped by seat and newest-first. Without
    // this, "latest turn per agent" sorts every message in the room to pick a few.
    index("messages_usage_idx")
      .on(t.roomId, t.agentId, t.id)
      .where(sql`role = 'agent' AND agent_id IS NOT NULL`),
  ],
);

/** A turn is one agent being given the floor. */
export const turns = pgTable(
  "turns",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("queued"),
    messageId: integer("message_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    touchedAt: ts("touched_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    index("turns_room_status_idx").on(t.roomId, t.status),
    index("turns_agent_status_idx").on(t.agentId, t.status),
    // An agent never has more than one turn waiting: new requests fold into it.
    uniqueIndex("turns_one_queued_idx")
      .on(t.agentId)
      .where(sql`status = 'queued'`),
    // The presence sweep scans running turns every few seconds, forever.
    index("turns_running_idx")
      .on(t.id, t.messageId)
      .where(sql`status = 'running'`),
  ],
);
