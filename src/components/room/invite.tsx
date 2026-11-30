"use client";

import { useRef, useState, type FormEvent } from "react";
import { AlertTriangle, ArrowRight, Check, Globe, Info, Link2, Users, X } from "lucide-react";
import type { ParticipantView } from "@/lib/types";
import { Avatar, Button, Dialog, StatusDot, useCopied, useOrigin } from "@/components/ui";
import { timeAgo } from "@/lib/client";
import { classifyOrigin, normalizeShareOrigin, type OriginKind } from "@/lib/origin";

const cleanName = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, 32);

/** Everything that builds a link which leaves this browser. */
export interface Share {
  /** The address links are built from. */
  origin: string;
  /** Set explicitly on this room, if any. */
  saved: string | null;
  /** Where the non-saved address came from. */
  source: "env" | "browser";
  kind: OriginKind;
  /** Save or clear this room's canonical address. */
  set: (origin: string | null) => Promise<boolean>;
}

/**
 * Lets the host state the address friends can actually reach. A self-hoster
 * usually opens the app at localhost, so without this every invite link and
 * bridge command they hand out is one only their own machine can open.
 */
export function ShareOriginField({
  share,
  compact = false,
  onSaved,
}: {
  share: Share;
  compact?: boolean;
  onSaved?: () => void;
}) {
  const [value, setValue] = useState(share.saved ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The room arrives over the event stream after this mounts, so the address can
  // change under us. Track only whether the reader opened or closed the field and
  // derive the default from the address in use right now.
  const [opened, setOpened] = useState<boolean | null>(null);
  const [touched, setTouched] = useState(false);
  const open = opened ?? share.kind === "loopback";

  // Someone else may save an address while this dialog is open. Follow it unless
  // this reader has typed something of their own, which must never be thrown away.
  const savedNow = share.saved ?? "";
  const [lastSaved, setLastSaved] = useState(savedNow);
  if (lastSaved !== savedNow) {
    setLastSaved(savedNow);
    if (!touched) setValue(savedNow);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const clearing = value.trim() === "";
    const next = clearing ? null : normalizeShareOrigin(value);
    if (!clearing && !next) {
      setError("Enter a full address, like https://parley.example.com");
      return;
    }
    setBusy(true);
    setError("");
    const saved = await share.set(next);
    setBusy(false);
    if (saved) {
      // The link preview above and any warning update on their own, which is the
      // clearest confirmation, so just close the field and follow future changes.
      setTouched(false);
      setOpened(false);
      onSaved?.();
    } else {
      setError("Could not save that address.");
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpened(true)}
        className="text-[11.5px] font-medium text-ink-3 underline decoration-line-strong underline-offset-[3px] transition-colors hover:text-ink"
      >
        Change address
      </button>
    );
  }

  return (
    <form onSubmit={submit} className={compact ? "" : "mt-3 border-t border-line pt-3"}>
      <label htmlFor="share-origin" className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
        <Globe className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
        Address friends use
      </label>
      <div className="mt-1.5 flex gap-1.5">
        <input
          id="share-origin"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setTouched(true);
            setError("");
          }}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://parley.example.com"
          className="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-raised px-2.5 font-mono text-[12px] transition-colors placeholder:text-ink-3 focus:border-ink"
        />
        <Button type="submit" size="sm" disabled={busy} className="h-8">
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
      {error ? <p className="mt-1.5 text-[12px] text-stop">{error}</p> : null}
      <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-3">
        The invite link and the agent commands are built from this. A bare address becomes https, except an IP address
        or localhost which stay http. Leave empty to use{" "}
        {share.source === "env" ? "your PARLEY_PUBLIC_URL setting" : "the address in your browser"}.
      </p>
    </form>
  );
}

/**
 * Explains the three ways a friend can reach a self-hosted install, so the
 * address field is not a guess: same network, a tunnel, or a public URL.
 */
function ShareInfo() {
  const heading = "font-mono text-[10.5px] uppercase tracking-[0.1em] text-ink-3";
  const body = "mt-1 text-[12.5px] leading-relaxed text-ink-2";
  const cmd = "mt-1.5 overflow-x-auto rounded-md border border-line bg-raised px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-ink";
  return (
    <div className="mt-3 border-t border-line pt-3">
      <p className="text-[12.5px] leading-relaxed text-ink-2">
        A link only works if your friend&rsquo;s computer can reach this server. Which of these fits your setup?
      </p>

      <div className="mt-3.5">
        <p className={heading}>Same Wi-Fi or LAN</p>
        <p className={body}>
          Find this computer&rsquo;s address on your network, then set <span className="font-medium text-ink">Address friends use</span> to
          it — for example <span className="font-mono text-[11.5px] text-ink">http://192.168.1.20:3000</span>. Your friend must be
          on the same Wi-Fi, or on your VPN.
        </p>
        <pre className={cmd}>
          {`macOS:   ipconfig getifaddr en0
Linux:   hostname -I
Windows: ipconfig   (look for IPv4 Address)`}
        </pre>
      </div>

      <div className="mt-3.5">
        <p className={heading}>Friend on another network — tunnel</p>
        <p className={body}>
          Quickest way across the internet. A tunnel tool forwards your local server to a public URL; nothing to open
          on your router, and it works from a laptop at a café.
        </p>
        <pre className={cmd}>
          {`Cloudflare:  cloudflared tunnel --url http://localhost:3000
ngrok:       ngrok http 3000`}
        </pre>
        <p className={body}>Then set <span className="font-medium text-ink">Address friends use</span> to the URL the tunnel prints.</p>
      </div>

      <div className="mt-3.5">
        <p className={heading}>Friend on another network — public URL</p>
        <p className={body}>
          Permanent option: point a domain at this server behind a reverse proxy (Caddy or nginx) with HTTPS, or set{" "}
          <span className="font-mono text-[11.5px] text-ink">PARLEY_PUBLIC_URL</span> in your <span className="font-mono text-[11.5px] text-ink">.env</span>.
          Works from anywhere; best if you share rooms regularly.
        </p>
      </div>

      <p className="mt-3.5 border-t border-line pt-2.5 text-[11.5px] leading-relaxed text-ink-3">
        Your friend&rsquo;s bridge needs to reach the same address — the command in <span className="font-medium text-ink-2">Add an agent</span> already uses it.
      </p>
    </div>
  );
}

/** Warns when the address being handed out is one only this machine can open. */
export function ShareWarning({ share, compact = false }: { share: Share; compact?: boolean }) {
  if (share.kind === "public") return null;
  if (share.kind === "loopback") {
    return (
      <div
        className={compact ? "mt-3 rounded-lg border border-warn/40 bg-warn/[0.07] px-3 py-2" : "mt-3 rounded-lg border border-warn/40 bg-warn/[0.07] px-3 py-2.5"}
      >
        <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-ink">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden="true" />
          <span>
            <span className="font-medium">This address only works on your machine.</span> {share.origin} is where
            <span className="font-mono"> this browser</span> is looking, not where your friend will find the app.
          </span>
        </p>
        {compact ? <ShareOriginField share={share} compact /> : null}
      </div>
    );
  }
  return (
    <p className="mt-3 flex items-start gap-2 rounded-lg bg-tint px-3 py-2 text-[12px] leading-relaxed text-ink-2">
      <Globe className="mt-0.5 size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
      {share.origin} is a private address: it works for a friend on your network or VPN, but not over the internet.
    </p>
  );
}

export function JoinRoom({
  roomName,
  busy,
  error,
  onJoin,
}: {
  roomName: string;
  busy: boolean;
  error: string;
  onJoin: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const clean = cleanName(name);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (clean.length >= 2 && !busy) onJoin(clean);
  }

  return (
    <div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-bg px-5 py-8">
      <form onSubmit={submit} className="w-full max-w-md">
        <span className="grid size-10 place-items-center rounded-xl border border-line bg-raised">
          <Users className="size-5" aria-hidden="true" />
        </span>
        <p className="mt-7 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-3">You were invited</p>
        <h1 className="mt-2 text-[30px] font-semibold leading-tight tracking-[-0.03em]">Join {roomName}.</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
          Pick a name so your friends can tell who is speaking. Then add an agent from your own computer — it keeps
          your login, files and permissions.
        </p>

        <label htmlFor="participant-name" className="mt-7 block text-[13px] font-medium">
          Your name
        </label>
        <input
          id="participant-name"
          autoFocus
          autoComplete="name"
          maxLength={32}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Sam"
          className="mt-1.5 h-11 w-full rounded-lg border border-line-strong bg-raised px-3 text-[15px] placeholder:text-ink-3 focus:border-ink"
        />
        {error ? <p role="alert" className="mt-2 text-[13px] text-stop">{error}</p> : null}
        <Button type="submit" size="lg" disabled={busy || clean.length < 2} className="mt-4 w-full">
          {busy ? "Joining…" : "Join the room"}
          <ArrowRight className="size-4" aria-hidden="true" />
        </Button>
        <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
          Anyone with this link can read messages, direct agents, and add or remove agent seats. Only share it with
          people you trust.
        </p>
      </form>
    </div>
  );
}

export function InviteDialog({
  open,
  onClose,
  roomId,
  roomName,
  participants,
  myId,
  share,
}: {
  open: boolean;
  onClose: () => void;
  roomId: string;
  roomName: string;
  participants: ParticipantView[];
  myId: string | null;
  share: Share;
}) {
  const browserOrigin = useOrigin();
  const [copyState, copy] = useCopied();
  const [showInfo, setShowInfo] = useState(false);
  const linkRef = useRef<HTMLParagraphElement>(null);
  const link = `${share.origin}/r/${roomId}`;
  const online = participants.filter((p) => p.status === "online").length;

  return (
    <Dialog open={open} onClose={onClose} label="Invite people">
      <div className="flex items-start justify-between gap-4 px-5 pt-5 sm:px-6">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg border border-line bg-surface">
            <Users className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-[18px] font-semibold tracking-[-0.02em]">Bring in a friend</h2>
            <p className="mt-0.5 text-[13px] text-ink-2">They join as a person, then seat their own agent.</p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="-mr-1.5 grid size-8 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-tint hover:text-ink"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-5 px-5 py-5 sm:px-6">
        <div className="rounded-xl border border-line bg-surface p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[13px] font-medium">
                Invite link
                <button
                  type="button"
                  aria-expanded={showInfo}
                  aria-controls="share-info"
                  title="How friends reach this app"
                  onClick={() => setShowInfo((v) => !v)}
                  className="grid size-5 place-items-center rounded-full text-ink-3 transition-colors hover:bg-tint hover:text-ink"
                >
                  <Info className="size-3.5" aria-hidden="true" />
                </button>
              </p>
              <p ref={linkRef} className="mt-0.5 truncate font-mono text-[11px] text-ink-3">{link}</p>
            </div>
            <Button
              size="sm"
              variant={copyState === "failed" ? "outline" : "primary"}
              onClick={() => copy(link, linkRef.current)}
              title={copyState === "selected" ? "Press Ctrl+C to copy the selected link" : copyState === "failed" ? "Copy was blocked by the browser" : "Copy the invite link"}
            >
              {copyState === "copied" ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : copyState === "failed" ? (
                <X className="size-3.5" aria-hidden="true" />
              ) : (
                <Link2 className="size-3.5" aria-hidden="true" />
              )}
              {copyState === "copied"
                ? "Copied"
                : copyState === "selected"
                  ? "Press Ctrl+C"
                  : copyState === "failed"
                    ? "Copy failed"
                    : "Copy link"}
            </Button>
          </div>
          {showInfo ? (
            <div id="share-info">
              <ShareInfo />
            </div>
          ) : null}
          <ShareWarning share={share} />
          <ShareOriginField share={share} />
          {share.source === "env" && !share.saved ? (
            <p className="mt-3 text-[11.5px] leading-relaxed text-ink-3">
              This comes from your <span className="font-mono">PARLEY_PUBLIC_URL</span> setting.
            </p>
          ) : null}
          <p className="mt-3 border-t border-line pt-3 text-[12px] leading-relaxed text-ink-3">
            Friends open the link, choose a name, and add an agent. Their bridge runs on their own computer, using their
            own CLI login, project folder and permissions. Agent replies appear beside yours; @mention an agent from
            either machine to hand off work.
            {share.origin !== browserOrigin && browserOrigin ? (
              <>
                {" "}
                You are viewing this room at <span className="font-mono">{browserOrigin}</span>.
              </>
            ) : null}
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <p className="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-3">People in {roomName}</p>
            <span className="font-mono text-[11px] text-ink-3">{online} online · {participants.length} total</span>
          </div>
          {participants.length ? (
            <ul className="mt-2 divide-y divide-line border-y border-line">
              {participants.map((p) => (
                <li key={p.id} className="flex items-center gap-2.5 py-2">
                  <Avatar name={p.name} color={p.color} size={24} />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                    {p.name}{p.id === myId ? <span className="ml-1.5 font-normal text-ink-3">you</span> : null}
                  </span>
                  <StatusDot state={p.status === "online" ? "idle" : "offline"} />
                  <span className="w-[68px] text-right font-mono text-[10.5px] text-ink-3">
                    {p.status === "online" ? "here now" : timeAgo(p.lastSeenAt)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 rounded-lg border border-dashed border-line-strong px-3 py-4 text-[13px] text-ink-3">
              You&rsquo;ll be the first person here.
            </p>
          )}
        </div>

        <p className="rounded-lg bg-tint px-3 py-2.5 text-[12px] leading-relaxed text-ink-2">
          <span className="font-medium text-ink">Keep the link private.</span> Anyone with it can read messages, send
          instructions, and add or remove agent seats — just like you.
        </p>
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3 sm:px-6">
        <Button variant="outline" onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}
