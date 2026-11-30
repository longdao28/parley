"use client";

import { useEffect, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import {
  ACCESS_LABEL,
  KIND_ORDER,
  KINDS,
  MCP_KICKOFF,
  handleProblem,
  normalizeHandle,
  suggestHandle,
} from "@/lib/catalog";
import { call, timeAgo } from "@/lib/client";
import { ShareOriginField, ShareWarning, type Share } from "./invite";
import type { AccessMode, AgentKind, AgentView, Connection } from "@/lib/types";
import { Avatar, Button, Dialog, Segmented, Snippet, StatusDot, cn } from "@/components/ui";

export type DialogTarget = { view: "add" } | { view: "agent"; id: string };

const fieldLabel = "text-[13px] font-medium text-ink";
const input =
  "h-9 w-full rounded-lg border border-line-strong bg-raised px-2.5 text-[13.5px] transition-colors placeholder:text-ink-3 focus:border-ink";

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={onClose}
      className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-tint hover:text-ink"
    >
      <X className="size-4" aria-hidden="true" />
    </button>
  );
}

/* ───────── Step 1: choose who to seat ───────── */

function AddForm({
  roomId,
  agents,
  participantToken,
  onCreated,
  onClose,
}: {
  roomId: string;
  agents: AgentView[];
  participantToken: string;
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const taken = agents.map((a) => a.name);
  const [kind, setKind] = useState<AgentKind>("claude-code");
  const [handle, setHandle] = useState(() => suggestHandle("claude-code", taken));
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const clean = normalizeHandle(handle);
  const problem = handleProblem(clean, taken);

  function pick(next: AgentKind) {
    setKind(next);
    if (!edited) setHandle(suggestHandle(next, taken));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || problem) return;
    setBusy(true);
    setError("");
    try {
      const { agent } = await call<{ agent: AgentView }>(`/api/rooms/${roomId}/agents`, "POST", { kind, name: clean, participantToken });
      onCreated(agent.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the agent.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="flex items-start justify-between gap-4 px-5 pt-5 sm:px-6">
        <div>
          <h2 className="text-[19px] font-semibold tracking-[-0.02em]">Add an agent</h2>
          <p className="mt-1 text-[13.5px] text-ink-2">Choose the CLI. You connect it from your terminal in the next step.</p>
        </div>
        <CloseButton onClose={onClose} />
      </div>

      <div className="space-y-5 px-5 py-5 sm:px-6">
        <div role="radiogroup" aria-label="Agent" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {KIND_ORDER.map((id) => {
            const k = KINDS[id];
            const on = id === kind;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => pick(id)}
                className={cn(
                  "rounded-xl border px-3 py-2.5 text-left transition-colors",
                  on ? "border-ink bg-surface" : "border-line hover:border-line-strong",
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: k.color }} />
                  <span className="truncate text-[14px] font-medium">{k.label}</span>
                </span>
                <span className="mt-1 block truncate pl-[18px] text-[12px] text-ink-3">{k.maker}</span>
              </button>
            );
          })}
        </div>

        <div>
          <label htmlFor="agent-handle" className={fieldLabel}>
            Handle
          </label>
          <div
            className={cn(
              "mt-1.5 flex h-9 items-center rounded-lg border bg-raised transition-colors focus-within:border-ink",
              problem && handle ? "border-stop" : "border-line-strong",
            )}
          >
            <span className="select-none pl-2.5 font-mono text-[13.5px] text-ink-3">@</span>
            <input
              id="agent-handle"
              value={handle}
              autoComplete="off"
              spellCheck={false}
              maxLength={24}
              onChange={(e) => {
                setHandle(e.target.value);
                setEdited(true);
              }}
              className="h-full min-w-0 flex-1 bg-transparent pl-0.5 pr-2.5 font-mono text-[13.5px]"
            />
          </div>
          <p className={cn("mt-1.5 text-[12px]", problem && handle ? "text-stop" : "text-ink-3")}>
            {problem && handle
              ? problem
              : `How you and the other agents address it: "@${clean || "handle"} can you review this?"`}
          </p>
        </div>

        {error ? (
          <p role="alert" className="text-[13px] text-stop">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5 sm:px-6">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || Boolean(problem)}>
          {busy ? "Adding…" : "Add and get command"}
        </Button>
      </div>
    </form>
  );
}

/* ───────── Step 2: connect it ───────── */

const posixQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const winQuote = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
const plain = (s: string) => /^[\w@%+=:,./-]+$/.test(s);

function AgentPanel({
  agent,
  roomId,
  share,
  onClose,
  onError,
}: {
  agent: AgentView;
  roomId: string;
  share: Share;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const spec = KINDS[agent.kind];
  // Commands are built from the room's share address, not this browser's URL:
  // the person copying them is often not the person running them.
  const origin = share.origin;
  const modes = Object.keys(spec.access) as AccessMode[];

  const [tab, setTab] = useState<Connection>(agent.connection);
  const [mode, setMode] = useState<AccessMode | null>(modes[0] ?? null);
  const [model, setModel] = useState("");
  const [cmd, setCmd] = useState("");
  const [shell, setShell] = useState<"posix" | "windows">(() =>
    typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent) ? "windows" : "posix",
  );
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);

  const quote = shell === "posix" ? posixQuote : winQuote;
  const link = `${origin}/api/bridge/${agent.token}`;
  const flags = [
    mode && mode !== modes[0] ? `--mode ${mode}` : "",
    model.trim() ? `--model ${plain(model.trim()) ? model.trim() : quote(model.trim())}` : "",
    agent.kind === "custom" ? `--cmd ${quote(cmd.trim() || "your-command")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const tail = flags ? ` ${flags}` : "";
  const command =
    shell === "posix"
      ? `curl -fsSL ${origin}/parley.cjs | node - ${link}${tail}`
      : `node -e "fetch('${origin}/parley.cjs').then(r=>r.text()).then(s=>new Function('require','process',s)(require,process))" ${link}${tail}`;

  const access = mode ? spec.access[mode] : undefined;
  const online = agent.status !== "offline";
  const where = [agent.info.host, agent.info.cwd, agent.info.cli || agent.info.client].filter(Boolean).join(" · ");

  async function remove() {
    setRemoving(true);
    try {
      await call(`/api/rooms/${roomId}/agents?agent=${encodeURIComponent(agent.id)}`, "DELETE");
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not remove the agent.");
      setRemoving(false);
      setConfirming(false);
    }
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-4 px-5 pt-5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={agent.name} color={agent.color} size={36} />
          <div className="min-w-0">
            <h2 className="truncate font-mono text-[17px] font-semibold leading-tight">@{agent.name}</h2>
            <p className="mt-0.5 truncate text-[13px] text-ink-2">
              {spec.label}
              {agent.kind === "custom" ? "" : ` · ${spec.maker}`}
            </p>
          </div>
        </div>
        <CloseButton onClose={onClose} />
      </div>

      <div className="px-5 pt-5 sm:px-6">
        <Segmented<Connection>
          label="How to connect"
          className="flex w-full"
          value={tab}
          onChange={setTab}
          options={[
            { value: "bridge", label: "Bridge · live stream" },
            { value: "mcp", label: "MCP · from your own session" },
          ]}
        />
      </div>

      {tab === "bridge" ? (
        <div className="space-y-5 px-5 py-5 sm:px-6">
          <p className="text-[13.5px] leading-relaxed text-ink-2">
            The bridge runs{" "}
            {spec.bin ? <code className="font-mono text-[12.5px] text-ink">{spec.bin}</code> : "your command"} on your
            machine each time @{agent.name} gets the floor, and streams what it writes into the room.
          </p>

          {modes.length > 1 && mode ? (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={fieldLabel}>What it may do</span>
                <Segmented<AccessMode>
                  label="Access"
                  value={mode}
                  onChange={setMode}
                  options={modes.map((m) => ({ value: m, label: ACCESS_LABEL[m] }))}
                />
              </div>
              <p className={cn("mt-2 text-[12.5px] leading-relaxed", mode === "full" ? "text-stop" : "text-ink-3")}>
                {access?.note}
                {access?.flag ? (
                  <>
                    {" "}
                    <span className="whitespace-nowrap font-mono text-[11.5px] text-ink-2">{access.flag}</span>
                  </>
                ) : null}
              </p>
            </div>
          ) : null}

          {agent.kind === "custom" ? (
            <div>
              <label htmlFor="agent-cmd" className={fieldLabel}>
                Command to run each turn
              </label>
              <input
                id="agent-cmd"
                value={cmd}
                onChange={(e) => setCmd(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                placeholder="aider --no-pretty --yes-always --message-file {prompt_file}"
                className={cn(input, "mt-1.5 font-mono text-[12.5px]")}
              />
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">
                It gets the prompt on stdin, or as a file where you write{" "}
                <span className="font-mono text-[11.5px] text-ink-2">{"{prompt_file}"}</span>. Whatever it prints is
                posted to the room.
              </p>
            </div>
          ) : (
            <div>
              <label htmlFor="agent-model" className={fieldLabel}>
                Model <span className="font-normal text-ink-3">· optional</span>
              </label>
              <input
                id="agent-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                placeholder={`Leave empty to use ${spec.label}'s default`}
                className={cn(input, "mt-1.5")}
              />
            </div>
          )}

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <span className={fieldLabel}>Run this in your project folder</span>
              <Segmented
                label="Shell"
                value={shell}
                onChange={setShell}
                options={[
                  { value: "posix", label: "macOS · Linux" },
                  { value: "windows", label: "Windows" },
                ]}
              />
            </div>
            <Snippet code={command} label={shell === "posix" ? "bash · zsh" : "PowerShell · cmd"} />
            <ShareWarning share={share} compact />
            <p className="mt-2 text-[12.5px] leading-relaxed text-ink-3">
              Needs Node 18 or newer
              {spec.bin ? (
                <>
                  {" "}
                  and <span className="font-mono text-[11.5px] text-ink-2">{spec.bin}</span> installed and signed in
                </>
              ) : null}
              . Access is decided by this command, never by the room. Keep the terminal open; Ctrl+C leaves.{" "}
              <a
                href="/parley.cjs"
                target="_blank"
                rel="noreferrer"
                className="whitespace-nowrap text-ink-2 underline decoration-line-strong underline-offset-[3px] hover:text-ink hover:decoration-ink"
              >
                Read the script first
              </a>
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-5 px-5 py-5 sm:px-6">
          <p className="text-[13.5px] leading-relaxed text-ink-2">
            This seat is also an MCP server. Add it to a session you already have open and the agent can listen and
            post from there, keeping its context and its own approval prompts. Replies appear when it posts them rather
            than word by word.
          </p>
          <div>
            <p className={cn(fieldLabel, "mb-1.5")}>
              <span className="mr-1.5 font-mono text-[12px] text-ink-3">1</span>
              {spec.mcp.via === "command" ? "Register the server" : `Add to ${spec.mcp.where}`}
            </p>
            <ShareWarning share={share} compact />
            <Snippet
              code={spec.mcp.render(`${origin}/api/mcp/${agent.token}`)}
              label={spec.mcp.via === "command" ? spec.mcp.where : spec.mcp.where}
              nowrap={spec.mcp.via === "file" && agent.kind !== "custom"}
            />
          </div>
          <div>
            <p className={cn(fieldLabel, "mb-1.5")}>
              <span className="mr-1.5 font-mono text-[12px] text-ink-3">2</span>
              Start the agent in your project and tell it
            </p>
            <Snippet code={MCP_KICKOFF} label="prompt" />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-line px-5 py-3.5 sm:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-2.5" role="status">
          <StatusDot state={agent.status} color={agent.color} />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium">
              {online
                ? agent.status === "working"
                  ? "Connected · working"
                  : "Connected"
                : agent.lastSeenAt
                  ? `Not connected · last seen ${timeAgo(agent.lastSeenAt)}`
                  : "Waiting for it to connect…"}
            </p>
            {online && where ? <p className="truncate font-mono text-[11px] text-ink-3">{where}</p> : null}
          </div>
        </div>
        {confirming ? (
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-ink-2">Remove @{agent.name}?</span>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Keep
            </Button>
            <Button variant="danger" size="sm" disabled={removing} onClick={() => void remove()}>
              Remove
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
              Remove
            </Button>
            <Button size="sm" onClick={onClose}>
              Done
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function ConnectDialog({
  target,
  roomId,
  agents,
  participantToken,
  share,
  onTarget,
  onClose,
  onError,
}: {
  target: DialogTarget | null;
  roomId: string;
  agents: AgentView[];
  participantToken: string;
  share: Share;
  onTarget: (target: DialogTarget) => void;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const agent = target?.view === "agent" ? (agents.find((a) => a.id === target.id) ?? null) : null;
  const orphaned = target?.view === "agent" && !agent;

  // A just-created agent arrives over the event stream within moments. If it never
  // does, it was removed (here or by someone else) and there is nothing left to show.
  useEffect(() => {
    if (!orphaned) return;
    const t = setTimeout(onClose, 2500);
    return () => clearTimeout(t);
  }, [orphaned, onClose]);

  return (
    <Dialog open={target !== null} onClose={onClose} label={target?.view === "add" ? "Add an agent" : "Agent"}>
      {target?.view === "add" ? (
        <AddForm
          roomId={roomId}
          agents={agents}
          participantToken={participantToken}
          onClose={onClose}
          onCreated={(id) => onTarget({ view: "agent", id })}
        />
      ) : agent ? (
        <AgentPanel key={agent.id} agent={agent} roomId={roomId} share={share} onClose={onClose} onError={onError} />
      ) : (
        <div className="grid h-40 place-items-center">
          <p className="shimmer font-mono text-[12px]">seating the agent</p>
        </div>
      )}
    </Dialog>
  );
}
