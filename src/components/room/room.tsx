"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { BarChart3, Square, Users, X } from "lucide-react";
import { call, rememberRoom } from "@/lib/client";
import type { MessageView, ParticipantSession, RoomEvent, RoomView, Snapshot } from "@/lib/types";
import { INITIAL_ROOM_STATE, reduceRoom, seedRoomState, type Inbound, type RoomState } from "@/lib/room-state";
import { Button, ThemeToggle, Wordmark, cn, useOrigin } from "@/components/ui";
import { Composer, type ComposerHandle } from "./composer";
import { ConnectDialog, type DialogTarget } from "./connect";
import { InviteDialog, JoinRoom, type Share } from "./invite";
import { classifyOrigin, resolveShareOrigin } from "@/lib/origin";
import { Sidebar } from "./sidebar";
import { RoomSwitcher } from "./switcher";
import { Transcript } from "./transcript";

/**
 * Only opened on demand, so its charts and tables ship in their own chunk instead of
 * the room's first load. Mounted only while open, so a closed panel costs nothing.
 */
const UsageDialog = dynamic(() => import("./usage").then((m) => m.UsageDialog), { ssr: false });

/** A hidden tab gets no animation frames; fall back to a slow timer so it stays cheap. */
const BATCH_MS_HIDDEN = 250;

function RoomName({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);

  if (!editing) {
    return (
      <button
        type="button"
        title="Rename room"
        onClick={() => {
          setDraft(name);
          setEditing(true);
        }}
        className="min-w-0 truncate rounded-md px-1.5 py-1 text-[14px] font-medium transition-colors hover:bg-tint"
      >
        {name}
      </button>
    );
  }
  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next && next !== name) onRename(next);
  };
  return (
    <input
      autoFocus
      aria-label="Room name"
      value={draft}
      maxLength={80}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setEditing(false);
      }}
      className="h-7 w-full min-w-0 max-w-xs rounded-md border border-ink bg-raised px-1.5 text-[14px] font-medium"
    />
  );
}

export function Room({
  id,
  initialName,
  initial,
  fallbackOrigin,
}: {
  id: string;
  initialName: string;
  /** Transcript rendered on the server, so the first paint already has content. */
  initial?: Snapshot | null;
  /** Deployment-wide address from PARLEY_PUBLIC_URL, when one is set. */
  fallbackOrigin?: string | null;
}) {
  const [state, dispatch] = useReducer(
    reduceRoom,
    initial ?? null,
    (seed): RoomState => (seed ? seedRoomState(seed) : INITIAL_ROOM_STATE),
  );
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [notice, setNotice] = useState("");
  const [participant, setParticipant] = useState<ParticipantSession | null>(null);
  const [participantToken, setParticipantToken] = useState("");
  const [joinState, setJoinState] = useState<"checking" | "needed" | "joined">("checking");
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const composer = useRef<ComposerHandle>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const oldestId = state.messages.length ? state.messages[0].id : null;

  // One event stream per room. Every (re)connection starts with a full snapshot.
  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let pending: Inbound[] = [];
    let frame = 0;
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null;

    const cancelScheduled = () => {
      if (frame) cancelAnimationFrame(frame);
      if (hiddenTimer) clearTimeout(hiddenTimer);
      frame = 0;
      hiddenTimer = null;
    };
    const flush = () => {
      cancelScheduled();
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      dispatch(batch.length === 1 ? batch[0] : { type: "batch", events: batch });
    };
    const push = (event: Inbound) => {
      pending.push(event);
      if (frame || hiddenTimer) return;
      // A background tab gets no frames; fall back to a slow timer so it stays cheap.
      if (document.hidden) {
        hiddenTimer = setTimeout(flush, BATCH_MS_HIDDEN);
        hiddenTimer.unref?.();
      } else {
        frame = requestAnimationFrame(flush);
      }
    };

    const open = () => {
      // A fresh connection starts with a snapshot, so drop anything still queued.
      pending = [];
      source = new EventSource(`/api/rooms/${id}/stream`);
      source.onmessage = (ev) => {
        try {
          push(JSON.parse(ev.data) as Inbound);
        } catch {
          // ignore a malformed frame; the next snapshot corrects anything missed
        }
      };
      source.onerror = () => {
        dispatch({ type: "conn", conn: "reconnecting" });
        // EventSource retries on its own unless the server refused the request outright.
        if (source && source.readyState === EventSource.CLOSED && !closed) {
          retry = setTimeout(open, 2000);
        }
      };
    };
    open();

    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      cancelScheduled();
      pending = [];
      source?.close();
    };
  }, [id, state.desync]);

  const room = state.room;
  const roomName = room?.name ?? initialName;
  const browserOrigin = useOrigin();

  useEffect(() => {
    let cancelled = false;
    let saved = "";
    try {
      saved = localStorage.getItem(`parley:participant:${id}`) ?? "";
    } catch {
      // Private browsing can disable storage; this browser can still join for this visit.
    }
    if (!saved) {
      queueMicrotask(() => { if (!cancelled) setJoinState("needed"); });
      return () => { cancelled = true; };
    }
    void call<{ participant: ParticipantSession }>(`/api/rooms/${id}/participants`, "POST", { token: saved })
      .then(({ participant: current }) => {
        if (cancelled) return;
        setParticipant(current);
        setParticipantToken(current.token);
        setJoinState("joined");
      })
      .catch(() => {
        try { localStorage.removeItem(`parley:participant:${id}`); } catch { /* storage unavailable */ }
        if (!cancelled) setJoinState("needed");
      });
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    if (!participantToken || joinState !== "joined") return;
    const timer = setInterval(() => {
      void call<{ participant: ParticipantSession }>(`/api/rooms/${id}/participants`, "POST", { token: participantToken })
        .then(({ participant: current }) => setParticipant(current))
        .catch(() => {
          try { localStorage.removeItem(`parley:participant:${id}`); } catch { /* storage unavailable */ }
          setParticipant(null);
          setParticipantToken("");
          setJoinState("needed");
        });
    }, 25_000);
    return () => clearInterval(timer);
  }, [id, participantToken, joinState]);

  const join = useCallback(async (name: string) => {
    setJoinBusy(true);
    setJoinError("");
    try {
      const { participant: current } = await call<{ participant: ParticipantSession }>(
        `/api/rooms/${id}/participants`,
        "POST",
        { name },
      );
      try {
        localStorage.setItem(`parley:participant:${id}`, current.token);
        localStorage.setItem(`parley:participant-name:${id}`, current.name);
      } catch {
        // Keep the returned token in memory for this visit if storage is unavailable.
      }
      setParticipant(current);
      setParticipantToken(current.token);
      setJoinState("joined");
    } catch (e) {
      setJoinError(e instanceof Error ? e.message : "Could not join this room.");
    } finally {
      setJoinBusy(false);
    }
  }, [id]);

  useEffect(() => {
    rememberRoom({ id, name: roomName });
    document.title = `${roomName} · Parley`;
  }, [id, roomName]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const attempt = useCallback(async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return true;
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "That did not work.");
      return false;
    }
  }, []);

  const patchRoom = useCallback(
    (patch: Partial<Pick<RoomView, "name" | "brief" | "mode" | "maxTurns">>) =>
      attempt(() => call(`/api/rooms/${id}`, "PATCH", patch)),
    [attempt, id],
  );
  const control = useCallback(
    (action: "stop" | "continue") => attempt(() => call(`/api/rooms/${id}`, "POST", { action })),
    [attempt, id],
  );
  // Everything that leaves this browser is built from one address: the one the
  // host set on the room, else the deployment default, else this browser's own URL.
  const setShareOrigin = useCallback(
    (origin: string | null) =>
      attempt(() => call(`/api/rooms/${id}`, "PATCH", { shareOrigin: origin ?? "" })),
    [attempt, id],
  );
  const savedShareOrigin = room?.shareOrigin ?? null;
  const shareOrigin = resolveShareOrigin(savedShareOrigin, fallbackOrigin, browserOrigin);
  // Resolved once per address: this component re-renders on every streamed event.
  const shareKind = useMemo(() => classifyOrigin(shareOrigin), [shareOrigin]);
  const share: Share = {
    origin: shareOrigin,
    saved: savedShareOrigin,
    source: fallbackOrigin ? "env" : "browser",
    kind: shareKind,
    set: setShareOrigin,
  };

  const send = useCallback(
    (content: string) =>
      attempt(() => call(`/api/rooms/${id}/messages`, "POST", { content, participantToken })),
    [attempt, id, participantToken],
  );

  const openAdd = useCallback(() => {
    setDrawer(false);
    setDialog({ view: "add" });
  }, []);
  const openAgent = useCallback((agentId: string) => {
    setDrawer(false);
    setDialog({ view: "agent", id: agentId });
  }, []);
  const suggest = useCallback((text: string) => composer.current?.fill(text), []);
  const loadOlder = useCallback(async () => {
    if (!oldestId || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await call<{ messages: MessageView[]; truncated: boolean }>(
        `/api/rooms/${id}/messages?before=${oldestId}&limit=60`,
        "GET",
      );
      dispatch({ type: "history", messages: res.messages, truncated: res.truncated });
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not load older messages.");
    } finally {
      setLoadingOlder(false);
    }
  }, [id, oldestId, loadingOlder]);
  const closeDialog = useCallback(() => setDialog(null), []);

  const busy = state.turns.length > 0;
  const online = state.agents.filter((a) => a.status !== "offline").length;

  const sidebar = room ? (
    <Sidebar
      room={room}
      agents={state.agents}
      participants={state.participants}
      turns={state.turns}
      onAdd={openAdd}
      onOpenAgent={openAgent}
      onPatch={patchRoom}
    />
  ) : null;

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-line px-3 sm:px-4">
        <Link href="/" aria-label="Parley home" className="shrink-0 rounded-md">
          <Wordmark className="[&>span]:hidden sm:[&>span]:inline" />
        </Link>
        <span className="select-none text-line-strong" aria-hidden="true">
          /
        </span>
        <RoomSwitcher currentId={id} />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <RoomName name={roomName} onRename={(name) => void patchRoom({ name })} />
          {state.conn === "reconnecting" ? (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-warn" role="status">
              <span className="size-1.5 rounded-full bg-warn" />
              reconnecting
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {room ? (
            <span
              className="mr-1 hidden font-mono text-[11px] tabular-nums text-ink-3 md:inline"
              title="Agent turns taken since your last message, out of the limit"
            >
              {room.turnsUsed}/{room.maxTurns} turns
            </span>
          ) : null}
          {busy ? (
            <Button variant="danger" size="sm" onClick={() => void control("stop")}>
              <Square className="size-2.5 fill-current" aria-hidden="true" />
              Stop
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setUsageOpen(true)}
            title="Token, cost and context usage"
          >
            <BarChart3 className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Usage</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setInviteOpen(true)}
            title="Invite a friend and their agents"
          >
            <Users className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Invite</span>
          </Button>
          <ThemeToggle />
          <Button variant="outline" size="sm" className="lg:hidden" onClick={() => setDrawer(true)}>
            <Users className="size-3.5" aria-hidden="true" />
            <span className="tabular-nums">
              {online}/{state.agents.length}
            </span>
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-[300px] shrink-0 overflow-y-auto border-r border-line lg:block">{sidebar}</aside>

        <main className="flex min-w-0 flex-1 flex-col">
          {room ? (
            <>
              <Transcript
                room={room}
                agents={state.agents}
                messages={state.messages}
                turns={state.turns}
                truncated={state.truncated}
                loadingOlder={loadingOlder}
                onLoadOlder={() => void loadOlder()}
                onAdd={openAdd}
                onOpenAgent={openAgent}
                onSuggest={suggest}
              />
              <Composer
                ref={composer}
                room={room}
                agents={state.agents}
                onSend={send}
                onContinue={() => void control("continue")}
              />
            </>
          ) : (
            <div className="grid flex-1 place-items-center">
              <p className="shimmer font-mono text-[12px]">opening the room</p>
            </div>
          )}
        </main>
      </div>

      {/* Sidebar as a sheet on small screens */}
      <div
        className={cn("fixed inset-0 z-40 lg:hidden", drawer ? "pointer-events-auto" : "pointer-events-none")}
        aria-hidden={!drawer}
      >
        <div
          className={cn("absolute inset-0 bg-black/40 transition-opacity", drawer ? "opacity-100" : "opacity-0")}
          onClick={() => setDrawer(false)}
        />
        <div
          className={cn(
            "absolute inset-y-0 left-0 flex w-[min(320px,88vw)] flex-col border-r border-line bg-bg shadow-pop transition-transform duration-200",
            drawer ? "translate-x-0" : "-translate-x-full",
          )}
        >
          <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-line px-4">
            <span className="text-[14px] font-medium">Room</span>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setDrawer(false)}
              className="grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-tint hover:text-ink"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{drawer ? sidebar : null}</div>
        </div>
      </div>

      <ConnectDialog
        target={dialog}
        roomId={id}
        agents={state.agents}
        participantToken={participantToken}
        share={share}
        onTarget={setDialog}
        onClose={closeDialog}
        onError={setNotice}
      />

      {usageOpen ? (
        <UsageDialog open onClose={() => setUsageOpen(false)} roomId={id} onError={setNotice} />
      ) : null}

      <InviteDialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        roomId={id}
        roomName={roomName}
        participants={state.participants}
        myId={participant?.id ?? null}
        share={share}
      />

      {joinState !== "joined" ? (
        joinState === "needed" ? (
          <JoinRoom roomName={roomName} busy={joinBusy} error={joinError} onJoin={(name) => void join(name)} />
        ) : (
          <div className="fixed inset-0 z-[80] grid place-items-center bg-bg">
            <p className="shimmer font-mono text-[12px]">checking your room seat</p>
          </div>
        )
      ) : null}

      {notice ? (
        <div
          role="alert"
          className="rise fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-lg bg-ink py-2 pl-3.5 pr-2 text-[13px] text-bg shadow-pop"
        >
          {notice}
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setNotice("")}
            className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-bg/15"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
