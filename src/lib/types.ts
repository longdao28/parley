export type AgentKind = "claude-code" | "codex" | "gemini" | "opencode" | "hermes" | "custom";
export type AccessMode = "discuss" | "edit" | "full";
export type Connection = "bridge" | "mcp";
export type RoomMode = "directed" | "roundtable";
export type Hold = "" | "limit" | "stopped";
export type AgentStatus = "offline" | "idle" | "working";
export type MessageStatus = "streaming" | "done" | "error" | "cancelled";
export type MessageRole = "human" | "agent" | "system";
export type TurnStatus = "queued" | "running" | "done" | "error" | "cancelled";

/** What a connected agent tells us about where it is running. */
export interface AgentInfo {
  host?: string;
  cwd?: string;
  cli?: string;
  model?: string;
  access?: string;
  platform?: string;
  bridge?: string;
  client?: string;
}

/** One tool call / action an agent took while producing a message. */
export interface ActivityItem {
  label: string;
  detail?: string;
  at: number;
}

export interface MessageMeta {
  durationMs?: number;
  costUsd?: number;
  tokens?: number;
  /** Prompt tokens billed across the turn (includes cache reads). */
  tokensIn?: number;
  /** Tokens the model wrote. */
  tokensOut?: number;
  /** Portion of the prompt served from the provider's cache (billed at a discount). */
  tokensCached?: number;
  /** Largest prompt seen this turn: how full the context window got. */
  contextTokens?: number;
  steps?: number;
  error?: string;
  /** For system notes: 'limit' | 'stopped'. */
  code?: string;
}

export interface RoomView {
  id: string;
  name: string;
  brief: string;
  mode: RoomMode;
  maxTurns: number;
  turnsUsed: number;
  hold: Hold;
  pending: number;
  /** Address links are built from, when the host has set one. */
  shareOrigin: string | null;
  createdAt: string;
}

export interface ParticipantView {
  id: string;
  name: string;
  color: string;
  status: "online" | "offline";
  lastSeenAt: string | null;
  createdAt: string;
}

export interface ParticipantSession extends ParticipantView {
  token: string;
}

export interface AgentView {
  id: string;
  name: string;
  kind: AgentKind;
  ownerId: string | null;
  connection: Connection;
  color: string;
  token: string;
  status: AgentStatus;
  position: number;
  info: AgentInfo;
  /** Window this agent's model is assumed to have; editable per seat. */
  contextWindow: number;
  /** True when the window is a family estimate rather than a value you set. */
  contextWindowAssumed: boolean;
  hasSession: boolean;
  lastSeenAt: string | null;
}

export interface MessageView {
  id: number;
  role: MessageRole;
  participantId: string | null;
  agentId: string | null;
  author: string;
  kind: AgentKind | null;
  color: string | null;
  content: string;
  status: MessageStatus;
  passed: boolean;
  activity: ActivityItem[];
  meta: MessageMeta;
  createdAt: string;
  completedAt: string | null;
}

export interface TurnView {
  id: string;
  agentId: string;
  status: TurnStatus;
  messageId: number | null;
}

export interface Snapshot {
  room: RoomView;
  agents: AgentView[];
  participants: ParticipantView[];
  messages: MessageView[];
  turns: TurnView[];
  /** True when older messages exist that were left out to keep the payload small. */
  truncated: boolean;
}

/** Everything the browser receives over the room's event stream. */
export type RoomEvent =
  | ({ type: "snapshot" } & Snapshot)
  | { type: "room"; room: RoomView }
  | { type: "agent"; agent: AgentView }
  | { type: "agent.removed"; id: string }
  | { type: "participant"; participant: ParticipantView }
  | { type: "message"; message: MessageView }
  | { type: "delta"; id: number; offset: number; text: string }
  | { type: "activity"; id: number; index: number; item: ActivityItem }
  | { type: "turn"; turn: TurnView };

/** What the bridge receives when its agent is given the floor. */
export interface TurnPayload {
  turnId: string;
  messageId: number;
  /** Full context, for a CLI session that has not seen the room yet. */
  promptFresh: string;
  /** Just what is new, for a CLI session that is being resumed. */
  promptResume: string;
  newCount: number;
}

/** What the bridge reports while a turn is running. */
export type BridgeEvent =
  | { type: "delta"; text: string }
  | { type: "activity"; label: string; detail?: string }
  | { type: "session"; ref: string; cwd?: string }
  | { type: "info"; info: AgentInfo }
  | { type: "done"; meta?: MessageMeta }
  | { type: "error"; message: string; meta?: MessageMeta };
