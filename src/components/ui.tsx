"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, Copy, Moon, Sun, X } from "lucide-react";

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/* ───────── Wordmark ───────── */

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-ink", className)}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="1.4" y="1.4" width="11.6" height="11.6" rx="3.2" stroke="currentColor" strokeWidth="1.6" />
        <rect x="7" y="7" width="11.6" height="11.6" rx="3.2" fill="currentColor" />
      </svg>
      <span className="text-[15px] font-semibold tracking-[-0.02em]">Parley</span>
    </span>
  );
}

/* ───────── Button ───────── */

const VARIANT = {
  primary: "bg-ink text-bg hover:bg-ink/85",
  outline: "border border-line-strong bg-raised text-ink hover:border-ink-3",
  ghost: "text-ink-2 hover:bg-tint hover:text-ink",
  danger: "bg-stop text-white hover:bg-stop/90",
} as const;

const SIZE = {
  sm: "h-7 gap-1.5 px-2.5 text-[12.5px]",
  md: "h-9 gap-2 px-3.5 text-[13.5px]",
  lg: "h-11 gap-2 px-5 text-[15px]",
} as const;

export function Button({
  variant = "primary",
  size = "md",
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANT; size?: keyof typeof SIZE }) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-lg font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
        VARIANT[variant],
        SIZE[size],
        className,
      )}
      {...rest}
    />
  );
}

/* ───────── Copy ───────── */

export type CopyState = "idle" | "copied" | "selected" | "failed";

/**
 * The async clipboard API only exists in a secure context (https, localhost,
 * 127.0.0.1). A self-hoster on a LAN address gets plain http, so the fallback
 * below is not an edge case — it is the path most deployments take.
 */
function hasClipboardApi(): boolean {
  return typeof navigator !== "undefined" && !!navigator.clipboard && typeof navigator.clipboard.writeText === "function";
}

/** Legacy path: `execCommand` copies the *focused* element's selection. */
function legacyCopy(text: string): boolean {
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.setAttribute("aria-hidden", "true");
  // Keep it inside the viewport (so focusing it never scrolls the page) but
  // invisible and out of the way of the user's own selection.
  el.style.position = "fixed";
  el.style.top = "0";
  el.style.left = "0";
  el.style.width = "1px";
  el.style.height = "1px";
  el.style.padding = "0";
  el.style.margin = "0";
  el.style.border = "none";
  el.style.opacity = "0";
  // A modal <dialog> makes everything outside it inert, so a textarea appended
  // to <body> cannot be focused while one is open — and every copy button in
  // this app lives inside a dialog. Append to the dialog instead.
  const host = document.querySelector("dialog[open]") ?? document.body;
  host.appendChild(el);
  let ok = false;
  try {
    // Without focus, Chrome and Safari copy the previously focused element —
    // usually an empty input in the dialog — and report success anyway.
    el.focus();
    el.select();
    el.setSelectionRange(0, el.value.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    el.remove();
  }
  return ok;
}

/** Leaves the text selected so the reader can press Ctrl/Cmd+C themselves. */
function selectInPlace(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  try {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    if (!selection) return false;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString().length > 0;
  } catch {
    return false;
  }
}

function shortcutHint(): string {
  const mac =
    typeof navigator !== "undefined" &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || (navigator.userAgent ?? ""));
  return mac ? "Press ⌘C" : "Press Ctrl+C";
}

async function copyText(text: string): Promise<boolean> {
  if (hasClipboardApi()) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied, page not focused, or the browser refused it.
      // The legacy path below still works, so keep going.
    }
  }
  return legacyCopy(text);
}

export function useCopied(): [CopyState, (text: string, source?: HTMLElement | null) => void] {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const copy = useCallback((text: string, source?: HTMLElement | null) => {
    void copyText(text).then((ok) => {
      // Only claim success when the clipboard really took it.
      setState(ok ? "copied" : selectInPlace(source) ? "selected" : "failed");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 2600);
    });
  }, []);

  return [state, copy];
}

export function CopyButton({
  text,
  label = "Copy",
  className,
  sourceRef,
}: {
  text: string;
  label?: string;
  className?: string;
  /** Element holding the text, selected if the browser refuses a copy. */
  sourceRef?: RefObject<HTMLElement | null>;
}) {
  const [state, copy] = useCopied();
  const done = state === "copied";
  const selected = state === "selected";
  return (
    <button
      type="button"
      onClick={() => copy(text, sourceRef?.current)}
      title={selected ? shortcutHint() : done ? "Copied" : state === "failed" ? "Copy was blocked by the browser" : label}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-md px-1.5 font-mono text-[11px] transition-colors hover:bg-tint",
        done ? "text-ok" : selected ? "text-ink" : state === "failed" ? "text-stop" : "text-ink-3 hover:text-ink",
        className,
      )}
    >
      {done ? (
        <Check className="size-3" aria-hidden="true" />
      ) : state === "failed" ? (
        <X className="size-3" aria-hidden="true" />
      ) : (
        <Copy className="size-3" aria-hidden="true" />
      )}
      {done ? "Copied" : selected ? shortcutHint() : state === "failed" ? "Failed" : label}
    </button>
  );
}

/** A command or config block with a title bar and a copy button. */
export function Snippet({ code, label, nowrap }: { code: string; label: string; nowrap?: boolean }) {
  const body = useRef<HTMLPreElement>(null);
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface">
      <div className="flex h-8 items-center justify-between border-b border-line pl-3 pr-1.5">
        <span className="truncate font-mono text-[11px] text-ink-3">{label}</span>
        <CopyButton text={code} sourceRef={body} />
      </div>
      <pre
        ref={body}
        className={cn(
          "max-h-52 overflow-auto px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-ink",
          nowrap ? "whitespace-pre" : "whitespace-pre-wrap [overflow-wrap:anywhere]",
        )}
      >
        {code}
      </pre>
    </div>
  );
}

/* ───────── Segmented control ───────── */

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: ReactNode }>;
  label: string;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex rounded-lg bg-tint p-0.5", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-7 flex-1 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
              on
                ? "bg-raised text-ink shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.06)] dark:bg-line-strong dark:shadow-none"
                : "text-ink-2 hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/* ───────── Identity ───────── */

export function Avatar({ name, color, size = 26, live }: { name: string; color: string; size?: number; live?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 select-none place-items-center rounded-[7px] font-mono font-semibold uppercase leading-none text-white",
        live && "is-live",
      )}
      style={{ width: size, height: size, background: color, fontSize: Math.round(size * 0.4), "--c": color } as CSSProperties}
    >
      {name.slice(0, 2)}
    </span>
  );
}

export function HumanAvatar({ size = 26 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-[7px] bg-ink"
      style={{ width: size, height: size }}
    >
      <span className="rounded-full bg-bg" style={{ width: size * 0.3, height: size * 0.3 }} />
    </span>
  );
}

export type Presence = "offline" | "idle" | "working" | "queued";

export function StatusDot({ state, color }: { state: Presence; color?: string }) {
  const base = "inline-block size-2 shrink-0 rounded-full";
  if (state === "working") {
    return <span className={cn(base, "is-live")} style={{ background: color, "--c": color } as CSSProperties} />;
  }
  if (state === "idle") return <span className={cn(base, "bg-ok")} />;
  if (state === "queued") return <span className={cn(base, "border-[1.5px] border-warn")} />;
  return <span className={cn(base, "border-[1.5px] border-ink-3")} />;
}

/* ───────── Dialog ───────── */

export function Dialog({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="m-auto max-h-[min(760px,calc(100dvh-1.5rem))] w-[min(620px,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-line bg-raised text-ink shadow-pop"
    >
      {open ? children : null}
    </dialog>
  );
}

/* ───────── Theme ───────── */

function subscribeTheme(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export function ThemeToggle() {
  const theme = useSyncExternalStore(
    subscribeTheme,
    () => document.documentElement.dataset.theme ?? "light",
    () => "light",
  );
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => {
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem("parley:theme", next);
        } catch {
          // the choice just will not persist
        }
      }}
      className="grid size-8 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-tint hover:text-ink"
    >
      {theme === "dark" ? <Sun className="size-4" aria-hidden="true" /> : <Moon className="size-4" aria-hidden="true" />}
    </button>
  );
}

/** window.location.origin, empty during server render. */
export function useOrigin(): string {
  return useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );
}
