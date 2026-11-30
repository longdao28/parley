"use client";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowDown, ChevronRight, Plus } from "lucide-react";
import { KINDS } from "@/lib/catalog";
import type { ActivityItem, AgentView, MessageMeta, MessageView, RoomView, TurnView } from "@/lib/types";
import { Avatar, Button, HumanAvatar, StatusDot, cn } from "@/components/ui";
import { Markdown, StreamingMarkdown } from "./markdown";
import { formatTokens } from "@/lib/format";

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000));
  return (
    <span className="tabular-nums">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
    </span>
  );
}

/** The tools an agent used while writing a message. Compact by default. */
function Activity({ items, live }: { items: ActivityItem[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  const shown = open ? items : live ? items.slice(-3) : [];
  const hidden = items.length - shown.length;
  const showToggle = open || hidden > 0;

  return (
    <div className="my-1.5 font-mono text-[12px] leading-[1.55]">
      {showToggle ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="-ml-0.5 flex items-center gap-1 rounded text-ink-3 transition-colors hover:text-ink"
        >
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden="true" />
          {open
            ? "Hide actions"
            : live
              ? `${hidden} earlier`
              : `${items.length} action${items.length === 1 ? "" : "s"}`}
        </button>
      ) : null}
      {shown.length > 0 ? (
        <ul className="mt-0.5 border-l border-line pl-3">
          {shown.map((it, i) => (
            <li key={`${it.at}-${i}`} className="flex gap-2.5">
              <span className="shrink-0 text-ink-2">{it.label}</span>
              {it.detail ? <span className="min-w-0 truncate text-ink-3">{it.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MetaLine({ meta }: { meta: MessageMeta }) {
  const parts: string[] = [];
  if (meta.durationMs && meta.durationMs >= 1000) parts.push(duration(meta.durationMs));
  if (meta.tokensIn || meta.tokensOut) {
    const io = [meta.tokensIn ? `${formatTokens(meta.tokensIn)} in` : "", meta.tokensOut ? `${formatTokens(meta.tokensOut)} out` : ""]
      .filter(Boolean)
      .join(" · ");
    parts.push(io);
  } else if (meta.tokens) {
    parts.push(`${formatTokens(meta.tokens)} tokens`);
  }
  if (meta.contextTokens) parts.push(`${formatTokens(meta.contextTokens)} ctx`);
  if (meta.costUsd) parts.push(`$${meta.costUsd < 0.01 ? meta.costUsd.toFixed(4) : meta.costUsd.toFixed(2)}`);
  if (parts.length === 0) return null;
  return <p className="mt-1.5 font-mono text-[11px] text-ink-3">{parts.join(" · ")}</p>;
}

function Rule({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3 sm:px-6">
      <span className="h-px flex-1 bg-line" />
      <span className="font-mono text-[11px] text-ink-3">{children}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

const MessageItem = memo(function MessageItem({ m, known }: { m: MessageView; known: Map<string, string> }) {
  if (m.role === "system") {
    return <Rule>{m.meta.code === "limit" ? "turn limit reached" : m.content.toLowerCase()}</Rule>;
  }

  const human = m.role === "human";
  const streaming = m.status === "streaming";
  const color = m.color ?? "var(--ink)";

  if (m.passed && !streaming) {
    return (
      <div className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-1.5 font-mono text-[12px] text-ink-3 sm:px-6">
        <span className="size-1.5 rounded-full" style={{ background: color }} />
        @{m.author} passed
        {m.activity.length ? ` · ${m.activity.length} action${m.activity.length === 1 ? "" : "s"}` : ""}
      </div>
    );
  }

  return (
    <article
      className={cn("px-4 py-4 sm:px-6", human && "border-y border-line bg-surface")}
      style={{ "--c": color } as CSSProperties}
    >
      <div className="mx-auto flex max-w-3xl gap-3">
        {human ? (m.participantId ? <Avatar name={m.author} color={color} /> : <HumanAvatar />) : <Avatar name={m.author} color={color} live={streaming} />}
        <div className="min-w-0 flex-1">
          <header className="flex flex-wrap items-baseline gap-x-2 leading-[26px]">
            <span className={cn("font-mono text-[13px] font-semibold", !human && "agent-ink")}>
              {human ? m.author : `@${m.author}`}
            </span>
            {!human && m.kind && m.kind !== "custom" ? (
              <span className="text-[12px] text-ink-3">{KINDS[m.kind].label}</span>
            ) : null}
            <time dateTime={m.createdAt} className="font-mono text-[11px] text-ink-3">
              {clockTime(m.createdAt)}
            </time>
            {streaming ? (
              <span className="flex items-center gap-1.5 font-mono text-[11px] text-ink-3" role="status">
                <span className={m.content ? "agent-ink" : "shimmer"}>{m.content ? "writing" : "working"}</span>
                <Elapsed since={m.createdAt} />
              </span>
            ) : null}
          </header>

          <Activity items={m.activity} live={streaming} />

          {m.content ? (
            human ? (
              <Markdown text={m.content} known={known} breaks />
            ) : (
              <StreamingMarkdown text={m.content} known={known} streaming={streaming} />
            )
          ) : !streaming && m.status === "done" ? (
            <p className="text-[13.5px] text-ink-3">Finished without writing anything.</p>
          ) : null}

          {m.status === "error" ? (
            <div className="mt-2 rounded-lg border border-stop/30 bg-stop/[0.06] px-3 py-2">
              <p className="text-[12.5px] font-medium text-stop">This turn ended with an error</p>
              {m.meta.error ? (
                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-ink-2">
                  {m.meta.error}
                </pre>
              ) : null}
            </div>
          ) : null}
          {m.status === "cancelled" ? (
            <p className="mt-1.5 font-mono text-[11px] text-ink-3">stopped before it finished</p>
          ) : null}
          {m.status === "done" ? <MetaLine meta={m.meta} /> : null}
        </div>
      </div>
    </article>
  );
});

function EmptyState({
  room,
  agents,
  onAdd,
  onOpenAgent,
  onSuggest,
}: {
  room: RoomView;
  agents: AgentView[];
  onAdd: () => void;
  onOpenAgent: (id: string) => void;
  onSuggest: (text: string) => void;
}) {
  const online = agents.filter((a) => a.status !== "offline");
  const shell = "mx-auto w-full max-w-lg px-6 py-14 sm:py-20";
  const eyebrow = "font-mono text-[11px] uppercase tracking-[0.1em] text-ink-3";
  const title = "mt-3 text-[26px] font-semibold leading-[1.15] tracking-[-0.025em]";
  const body = "mt-3 text-[15px] leading-relaxed text-ink-2";

  if (agents.length === 0) {
    return (
      <div className={shell}>
        <p className={eyebrow}>Empty room</p>
        <h2 className={title}>Seat your first agent.</h2>
        <p className={body}>
          Pick an agent, copy one command and run it in the project folder it should work in. It joins from your
          machine, using the CLI and login you already have.
        </p>
        <Button className="mt-6" onClick={onAdd}>
          <Plus className="size-4" aria-hidden="true" />
          Add an agent
        </Button>
        <p className="mt-10 border-t border-line pt-4 text-[13px] leading-relaxed text-ink-3">
          One agent is a remote control. Two or more is where it gets interesting: have one build while another
          reviews.
        </p>
      </div>
    );
  }

  if (online.length === 0) {
    return (
      <div className={shell}>
        <p className={eyebrow}>Nobody connected yet</p>
        <h2 className={title}>Waiting for your agents.</h2>
        <p className={body}>Each seat has its own command. Run it in a terminal and the agent appears here.</p>
        <ul className="mt-6 divide-y divide-line border-y border-line">
          {agents.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-2.5">
              <Avatar name={a.name} color={a.color} />
              <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-medium">@{a.name}</span>
              <Button variant="outline" size="sm" onClick={() => onOpenAgent(a.id)}>
                Show command
              </Button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const [a, b] = agents;
  const ideas = b
    ? [
        `@${a.name} propose an approach for `,
        `@${a.name} review the last commit, then ask @${b.name} to challenge your findings.`,
        `@all introduce yourselves: what are you good at, and what folder are you in?`,
      ]
    : [`@${a.name} give me a tour of this repository.`, `@${a.name} what would you fix first here, and why?`];

  return (
    <div className={shell}>
      <p className={eyebrow}>
        {online.length} of {agents.length} connected
      </p>
      <h2 className={title}>The room is ready.</h2>
      <p className={body}>
        {room.mode === "roundtable"
          ? "Say what you want done. Agents answer one after another until they have nothing to add or the turn limit is reached."
          : "Say what you want done, and name who should answer with @ — a message with no @mention waits until you do. @all reaches everyone."}
      </p>
      <ul className="mt-6 space-y-1.5">
        {ideas.map((idea) => (
          <li key={idea}>
            <button
              type="button"
              onClick={() => onSuggest(idea)}
              className="w-full rounded-lg border border-line bg-raised px-3 py-2 text-left text-[13.5px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
            >
              {idea.trimEnd()}
              {idea.endsWith(" ") ? <span className="text-ink-3"> …</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Transcript({
  room,
  agents,
  messages,
  turns,
  truncated,
  loadingOlder,
  onLoadOlder,
  onAdd,
  onOpenAgent,
  onSuggest,
}: {
  room: RoomView;
  agents: AgentView[];
  messages: MessageView[];
  turns: TurnView[];
  truncated: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onAdd: () => void;
  onOpenAgent: (id: string) => void;
  onSuggest: (text: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);

  // Stable across status changes, so finished messages never re-render.
  const signature = agents.map((a) => `${a.name}:${a.color}`).join(",");
  const known = useMemo(
    () => new Map(signature.split(",").filter(Boolean).map((p) => p.split(":") as [string, string])),
    [signature],
  );

  const waiting = turns
    .filter((t) => t.status === "queued")
    .map((t) => agents.find((a) => a.id === t.agentId))
    .filter((a): a is AgentView => Boolean(a));

  const firstId = messages[0]?.id ?? 0;
  const seenFirst = useRef(firstId);
  const heightBefore = useRef(0);

  // Follow the stream unless the reader has scrolled up to read something.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // Older messages were prepended: hold the reader exactly where they were.
    if (firstId !== seenFirst.current) {
      seenFirst.current = firstId;
      el.scrollTop += el.scrollHeight - heightBefore.current;
      return;
    }
    heightBefore.current = el.scrollHeight;
    if (pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, waiting.length, firstId]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    pinned.current = near;
    setAway((prev) => (prev === !near ? prev : !near));
  };

  const jump = () => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = true;
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto">
        {messages.length === 0 ? (
          <EmptyState room={room} agents={agents} onAdd={onAdd} onOpenAgent={onOpenAgent} onSuggest={onSuggest} />
        ) : (
          <div className="pb-6 pt-2">
            {truncated ? (
              <div className="flex justify-center px-4 py-3 sm:px-6">
                <Button variant="outline" size="sm" disabled={loadingOlder} onClick={onLoadOlder}>
                  {loadingOlder ? "Loading…" : "Load earlier messages"}
                </Button>
              </div>
            ) : null}
            {messages.map((m) => (
              <MessageItem key={m.id} m={m} known={known} />
            ))}
            {waiting.map((a) => (
              <div
                key={a.id}
                className="mx-auto flex max-w-3xl items-center gap-2.5 px-4 py-2 text-[13px] text-ink-2 sm:px-6"
              >
                <span className="grid w-[26px] place-items-center">
                  <StatusDot state="queued" />
                </span>
                <span>
                  <span className="font-mono font-medium">@{a.name}</span>{" "}
                  {a.status === "offline" ? "has the floor but is not connected." : "is up next."}
                </span>
                {a.status === "offline" ? (
                  <button
                    type="button"
                    onClick={() => onOpenAgent(a.id)}
                    className="font-medium text-ink underline decoration-line-strong underline-offset-[3px] hover:decoration-ink"
                  >
                    Show its command
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {away ? (
        <button
          type="button"
          onClick={jump}
          className="rise absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-raised px-3 text-[12.5px] font-medium shadow-pop"
        >
          <ArrowDown className="size-3.5" aria-hidden="true" />
          Latest
        </button>
      ) : null}
    </div>
  );
}
