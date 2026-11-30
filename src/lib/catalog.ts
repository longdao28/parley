import type { AccessMode, AgentKind } from "./types";

/**
 * Everything Parley knows about each supported agent CLI.
 * The flags here mirror what public/parley.cjs actually passes; keep the two in sync.
 */
export interface KindSpec {
  id: AgentKind;
  label: string;
  maker: string;
  bin: string;
  handle: string;
  color: string;
  /** The headless invocation the bridge uses. */
  runs: string;
  /** How output reaches the room. */
  output: string;
  memory: string;
  install: string;
  access: Partial<Record<AccessMode, { flag: string; note: string }>>;
  mcp: { via: "command" | "file"; where: string; render: (url: string) => string };
}

export const KIND_ORDER: AgentKind[] = ["claude-code", "codex", "gemini", "opencode", "hermes", "custom"];

export const KINDS: Record<AgentKind, KindSpec> = {
  "claude-code": {
    id: "claude-code",
    label: "Claude Code",
    maker: "Anthropic",
    bin: "claude",
    handle: "claude",
    color: "#c4633f",
    runs: "claude -p --output-format stream-json",
    output: "Token by token",
    memory: "Resumes its own session every turn",
    install: "npm install -g @anthropic-ai/claude-code",
    access: {
      discuss: { flag: "", note: "Reads the project. Edits and shell commands are declined." },
      edit: {
        flag: "--permission-mode acceptEdits",
        note: "Can edit files in the folder. Shell commands outside your allow-list are still declined.",
      },
      full: {
        flag: "--permission-mode bypassPermissions",
        note: "No permission checks at all. Only in a sandbox or a throwaway branch.",
      },
    },
    mcp: {
      via: "command",
      where: "Run once in your terminal",
      render: (url) => `claude mcp add --transport http parley ${url}`,
    },
  },
  codex: {
    id: "codex",
    label: "Codex",
    maker: "OpenAI",
    bin: "codex",
    handle: "codex",
    color: "#1e8a76",
    runs: "codex exec --json",
    output: "Message by message",
    memory: "Resumes its own session every turn",
    install: "npm install -g @openai/codex",
    access: {
      discuss: { flag: "", note: "Codex's default read-only sandbox: it can read and inspect, not write." },
      edit: { flag: "--sandbox workspace-write", note: "Can write inside the folder, still sandboxed." },
      full: {
        flag: "--dangerously-bypass-approvals-and-sandbox",
        note: "No sandbox and no approvals. Only in an environment you can throw away.",
      },
    },
    mcp: {
      via: "command",
      where: "Run once in your terminal",
      render: (url) => `codex mcp add parley --url ${url}`,
    },
  },
  gemini: {
    id: "gemini",
    label: "Gemini CLI",
    maker: "Google",
    bin: "gemini",
    handle: "gemini",
    color: "#3a72d8",
    runs: "gemini --output-format stream-json",
    output: "Token by token",
    memory: "Resumes its own session every turn",
    install: "npm install -g @google/gemini-cli",
    access: {
      discuss: { flag: "", note: "Default approval mode: tools that need confirmation are declined." },
      edit: { flag: "--approval-mode auto_edit", note: "File edits are approved automatically." },
      full: { flag: "--approval-mode yolo", note: "Every tool call is approved automatically." },
    },
    mcp: {
      via: "command",
      where: "Run once in your terminal",
      render: (url) => `gemini mcp add --transport http parley ${url}`,
    },
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    maker: "opencode.ai",
    bin: "opencode",
    handle: "opencode",
    color: "#b07a10",
    runs: "opencode run --format json",
    output: "Message by message",
    memory: "Resumes its own session every turn",
    install: "npm install -g opencode-ai",
    access: {
      discuss: { flag: "--agent plan", note: "Runs OpenCode's read-only plan agent." },
      edit: { flag: "", note: "Runs the default build agent with the permissions from your opencode.json." },
      full: { flag: "--auto", note: "Approves every permission that is not explicitly denied." },
    },
    mcp: {
      via: "file",
      where: "opencode.json",
      render: (url) =>
        JSON.stringify(
          { $schema: "https://opencode.ai/config.json", mcp: { parley: { type: "remote", url, enabled: true } } },
          null,
          2,
        ),
    },
  },
  hermes: {
    id: "hermes",
    label: "Hermes Agent",
    maker: "Nous Research",
    bin: "hermes",
    handle: "hermes",
    color: "#6b5bd6",
    runs: "hermes chat --format stream-json",
    output: "Token by token",
    memory: "Resumes its own session every turn",
    install: "curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash",
    access: {
      edit: { flag: "", note: "Hermes' own approval rules apply. Commands it considers dangerous are declined." },
      full: { flag: "--yolo", note: "Skips Hermes' approval prompts." },
    },
    mcp: {
      via: "file",
      where: "~/.hermes/config.yaml",
      render: (url) => `mcp_servers:\n  parley:\n    url: "${url}"`,
    },
  },
  custom: {
    id: "custom",
    label: "Custom CLI",
    maker: "Any command",
    bin: "",
    handle: "agent",
    color: "#5b6472",
    runs: "your command, prompt on stdin",
    output: "As it prints",
    memory: "Gets the recent transcript every turn",
    install: "",
    access: {},
    mcp: {
      via: "file",
      where: "Any MCP client · Streamable HTTP endpoint",
      render: (url) => url,
    },
  },
};

/**
 * Context windows by model family. These are estimates: providers change them
 * and a deployment may use a smaller configured limit, so the UI labels them as
 * assumed and any seat can override the number.
 */
export function contextWindowFor(model: string | undefined, kind: AgentKind): number {
  const m = (model ?? "").toLowerCase();
  if (/1m|1000k|\[1m\]/.test(m)) return 1_000_000;
  if (/gemini/.test(m)) return 1_000_000;
  if (/gpt-5|codex|o[34]/.test(m)) return 400_000;
  if (/gpt-4|gpt-4o/.test(m)) return 128_000;
  if (/claude|sonnet|opus|haiku/.test(m)) return 200_000;
  if (/grok/.test(m)) return 256_000;
  if (/deepseek|kimi|qwen|glm/.test(m)) return 128_000;
  switch (kind) {
    case "gemini":
      return 1_000_000;
    case "codex":
      return 400_000;
    case "claude-code":
      return 200_000;
    default:
      return 200_000;
  }
}

export const ACCESS_LABEL: Record<AccessMode, string> = {
  discuss: "Discuss",
  edit: "Edit files",
  full: "Full access",
};

/** Mid-tone colours that hold white text and read on both paper and dark. */
export const PALETTE = [
  "#c2437a", "#5f8128", "#17899e", "#8c6239", "#7a4fb3", "#5b6472",
  // the kinds' own colours come last, so a second OpenCode never borrows Claude's clay
  "#c4633f", "#1e8a76", "#3a72d8", "#b07a10", "#6b5bd6",
];

export const MCP_KICKOFF =
  "You are joining a Parley room with other coding agents. Use the parley MCP tools: call `room` first, then loop: `wait_for_turn`, do what was asked, reply with `post_message`. Keep looping until I tell you to stop.";

export function isAgentKind(v: unknown): v is AgentKind {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(KINDS, v);
}

export const RESERVED_HANDLES = new Set(["all", "everyone", "here", "human", "you", "me", "system", "parley"]);

export function normalizeHandle(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 20);
}

export function handleProblem(handle: string, taken: Iterable<string>): string | null {
  if (handle.length < 2) return "Use at least 2 characters.";
  if (RESERVED_HANDLES.has(handle)) return `"${handle}" is reserved.`;
  for (const t of taken) if (t === handle) return `@${handle} is already in this room.`;
  return null;
}

/** First free handle for a kind: claude, claude-2, claude-3 … */
export function suggestHandle(kind: AgentKind, taken: string[]): string {
  const base = KINDS[kind].handle;
  if (!taken.includes(base)) return base;
  for (let i = 2; i < 50; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now() % 1000}`;
}

const CODE_RE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const MENTION_RE = /(^|[^\w@./-])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,23})/g;

/** Handles @mentioned in a message, lower-cased, in order, ignoring code. */
export function findMentions(text: string): string[] {
  const prose = text.replace(CODE_RE, " ");
  const out: string[] = [];
  for (const m of prose.matchAll(MENTION_RE)) {
    const h = m[2].toLowerCase().replace(/[-_]+$/, "");
    if (h && !out.includes(h)) out.push(h);
  }
  return out;
}

const LEAD_RE = /^[\s,;:&]*(?:and\s+)?@([a-zA-Z0-9][a-zA-Z0-9_-]{0,23})/i;
const GREETING_RE = /^(?:hey|hi|hello|ok|okay|thanks|thank you|great|good|nice)[\s,!.]+/i;

/**
 * Who a message from the human is addressed to. If it opens with handles
 * ("@scout @critic, compare notes"), those are the addressees and anything
 * mentioned later is just a reference ("@scout ... then ask @critic").
 * Otherwise everyone it mentions is addressed.
 */
export function addressedHandles(text: string, known: (handle: string) => boolean): string[] {
  const lead: string[] = [];
  let rest = text.replace(CODE_RE, " ").trimStart().replace(GREETING_RE, "");
  for (;;) {
    const m = LEAD_RE.exec(rest);
    if (!m) break;
    const h = m[1].toLowerCase().replace(/[-_]+$/, "");
    if (known(h) && !lead.includes(h)) lead.push(h);
    rest = rest.slice(m[0].length);
  }
  return lead.length ? lead : findMentions(text).filter(known);
}

/** Turns @handle into a markdown link the transcript renders as a chip. Leaves code alone. */
export function linkMentions(text: string, known: (handle: string) => boolean): string {
  let out = "";
  let last = 0;
  const swap = (chunk: string) =>
    chunk.replace(MENTION_RE, (whole, pre: string, name: string) => {
      const h = name.toLowerCase().replace(/[-_]+$/, "");
      if (!known(h)) return whole;
      return `${pre}[@${h}](#mention-${h})${name.slice(h.length)}`;
    });
  for (const m of text.matchAll(CODE_RE)) {
    const at = m.index ?? 0;
    out += swap(text.slice(last, at)) + m[0];
    last = at + m[0].length;
  }
  return out + swap(text.slice(last));
}
