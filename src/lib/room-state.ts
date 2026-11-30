import type { AgentView, MessageView, ParticipantView, RoomEvent, RoomView, Snapshot, TurnView } from "./types";

export type Conn = "connecting" | "live" | "reconnecting";

export interface RoomState {
  conn: Conn;
  room: RoomView | null;
  agents: AgentView[];
  participants: ParticipantView[];
  messages: MessageView[];
  turns: TurnView[];
  /** Older messages exist that were left out of the snapshot. */
  truncated: boolean;
  /** Bumped when a gap in the stream is noticed; reconnecting fetches a fresh snapshot. */
  desync: number;
}

export type Inbound = RoomEvent | { type: "conn"; conn: Conn };

export type RoomAction =
  | Inbound
  | { type: "batch"; events: Inbound[] }
  | { type: "history"; messages: MessageView[]; truncated: boolean };

export const INITIAL_ROOM_STATE: RoomState = {
  conn: "connecting",
  room: null,
  agents: [],
  participants: [],
  messages: [],
  turns: [],
  truncated: false,
  desync: 0,
};

/** Start from the transcript the server rendered, so the first paint has content. */
export function seedRoomState(seed: Snapshot): RoomState {
  return {
    conn: "live",
    room: seed.room,
    agents: seed.agents,
    participants: seed.participants,
    messages: seed.messages,
    turns: seed.turns,
    truncated: seed.truncated,
    desync: 0,
  };
}

function indexOfMessage(list: MessageView[], id: number): number {
  for (let i = list.length - 1; i >= 0; i--) if (list[i].id === id) return i;
  return -1;
}

/**
 * Pure reducer for everything the browser receives. Kept outside the component
 * so the stream semantics can be tested without a browser.
 */
export function reduceRoom(s: RoomState, e: RoomAction): RoomState {
  switch (e.type) {
    case "conn":
      return s.conn === e.conn ? s : { ...s, conn: e.conn };

    case "snapshot": {
      // A snapshot only carries the newest page. Keep older history the reader
      // already loaded, so a reconnect does not throw away what they were reading.
      const first = e.messages[0]?.id;
      const kept = first === undefined ? [] : s.messages.filter((m) => m.id < first);
      return {
        ...s,
        conn: "live",
        room: e.room,
        agents: e.agents,
        participants: e.participants,
        messages: kept.length ? [...kept, ...e.messages] : e.messages,
        turns: e.turns,
        truncated: e.truncated,
      };
    }

    case "history": {
      const seen = new Set(s.messages.map((m) => m.id));
      const older = e.messages.filter((m) => !seen.has(m.id));
      if (older.length === 0) return s.truncated === e.truncated ? s : { ...s, truncated: e.truncated };
      return { ...s, messages: [...older, ...s.messages].sort((a, b) => a.id - b.id), truncated: e.truncated };
    }

    case "room":
      return { ...s, room: e.room };

    case "agent": {
      const exists = s.agents.some((a) => a.id === e.agent.id);
      const agents = exists ? s.agents.map((a) => (a.id === e.agent.id ? e.agent : a)) : [...s.agents, e.agent];
      agents.sort((a, b) => a.position - b.position);
      return { ...s, agents };
    }

    case "agent.removed":
      return {
        ...s,
        agents: s.agents.filter((a) => a.id !== e.id),
        turns: s.turns.filter((t) => t.agentId !== e.id),
      };

    case "participant": {
      const exists = s.participants.some((p) => p.id === e.participant.id);
      const participants = exists
        ? s.participants.map((p) => (p.id === e.participant.id ? e.participant : p))
        : [...s.participants, e.participant];
      return { ...s, participants: participants.sort((a, b) => a.createdAt.localeCompare(b.createdAt)) };
    }

    case "message": {
      const i = indexOfMessage(s.messages, e.message.id);
      if (i === -1) {
        const messages = [...s.messages, e.message];
        const n = messages.length;
        if (n > 1 && messages[n - 2].id > e.message.id) messages.sort((a, b) => a.id - b.id);
        return { ...s, messages };
      }
      const old = s.messages[i];
      // A replayed "created" event must not wipe text that has already streamed in.
      if (e.message.status === "streaming" && old.content.length > e.message.content.length) return s;
      const messages = s.messages.slice();
      messages[i] = e.message;
      return { ...s, messages };
    }

    case "delta": {
      const i = indexOfMessage(s.messages, e.id);
      if (i === -1) return { ...s, desync: s.desync + 1 };
      const m = s.messages[i];
      // Ignore anything for a finished message, and replayed frames we already applied.
      if (m.status !== "streaming" || e.offset < m.content.length) return s;
      // A gap means we missed a frame: force a reconnect, which resends everything.
      if (e.offset > m.content.length) return { ...s, desync: s.desync + 1 };
      const messages = s.messages.slice();
      messages[i] = { ...m, content: m.content + e.text };
      return { ...s, messages };
    }

    case "activity": {
      const i = indexOfMessage(s.messages, e.id);
      if (i === -1) return s;
      const m = s.messages[i];
      if (e.index !== m.activity.length) return s;
      const messages = s.messages.slice();
      messages[i] = { ...m, activity: [...m.activity, e.item] };
      return { ...s, messages };
    }

    case "turn": {
      const rest = s.turns.filter((t) => t.id !== e.turn.id);
      const active = e.turn.status === "queued" || e.turn.status === "running";
      return { ...s, turns: active ? [...rest, e.turn] : rest };
    }

    case "batch":
      return e.events.reduce(reduceRoom, s);
  }
}
