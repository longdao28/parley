"use client";

import { Children, isValidElement, memo, useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { linkMentions } from "@/lib/catalog";
import { CopyButton, cn } from "@/components/ui";

const PLUGINS = [remarkGfm];
const FENCE = /(```[\s\S]*?(?:```|$))/g;

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const first = Children.toArray(children)[0];
  const className = isValidElement<{ className?: string }>(first) ? (first.props.className ?? "") : "";
  const lang = /language-([\w+#.-]+)/.exec(className)?.[1];
  const body = useRef<HTMLPreElement>(null);
  const text = textOf(children).replace(/\n$/, "");
  return (
    <div className="codeblock">
      <div className="codeblock-bar">
        <span>{lang ?? "text"}</span>
        <CopyButton text={text} sourceRef={body} />
      </div>
      <pre ref={body}>{children}</pre>
    </div>
  );
}

function build(known: Map<string, string>): Components {
  return {
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    table: ({ children }) => (
      <div className="tablewrap">
        <table>{children}</table>
      </div>
    ),
    a: ({ href, children }) => {
      if (!href || /^(?:javascript|data|vbscript):/i.test(href)) {
        return <span>{children}</span>;
      }
      if (href.startsWith("#mention-")) {
        const color = known.get(href.slice("#mention-".length));
        return (
          <span className="mention agent-ink" style={color ? ({ "--c": color } as CSSProperties) : undefined}>
            {children}
          </span>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    },
  };
}

/** People press Enter once and expect a line break; keep those outside code fences. */
function keepLineBreaks(text: string): string {
  return text
    .split(FENCE)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/([^\n])\n(?=[^\n])/g, "$1  \n")))
    .join("");
}

/** A line that continues the construct before it: loose list item, quote or table row. */
const CONTINUATION = /^(?:[-*+]\s|\d{1,9}[.)]\s|>\s?|\|)/;
/**
 * Constructs that must stay in one parse: a link reference definition (it only
 * resolves inside the parse that uses it) and raw HTML that can span blank lines.
 */
const UNSPLITTABLE = /^[ \t]*(?:\[[^\]\n]+\]:\s*\S|<(?:script|pre|style|textarea|!--|\?|!))/im;
/** An indented line continues whatever block precedes it. */
const INDENTED = /^\s/;
const MIN_SPLIT = 400;

/**
 * Cut a streaming message into blocks that can each be parsed once and then left
 * alone. Cuts happen at blank lines outside code fences, but never between two
 * lines that belong to the same list, quote or table — so every block reads the
 * same on its own as it does in the whole document.
 *
 * Agents write long replies. Without this, every frame re-parses the entire
 * document: quadratic, and it blocks the main thread for seconds at a time.
 *
 * Blocks rejoin with "\n\n" to give back the original text exactly.
 */
/** Blanks out fenced code so a code sample cannot be mistaken for real HTML. */
const FENCE_ONLY = /```[\s\S]*?(?:```|$)/g;

function splittable(text: string): boolean {
  if (!UNSPLITTABLE.test(text)) return true;
  // The fast path found something suspicious; re-check outside fenced code.
  return !UNSPLITTABLE.test(text.replace(FENCE_ONLY, " "));
}

/** One scan's result: the blocks found, and where the last (partial) one starts. */
interface Scan {
  blocks: string[];
  cut: number;
}

function scan(text: string, from: number): Scan {
  const blocks: string[] = [];
  let start = from;
  let at = from;
  let fences = 0;
  for (;;) {
    const blank = text.indexOf("\n\n", at);
    if (blank === -1) break;
    const nextStart = blank + 2;
    const fence = text.indexOf("```", at);
    if (fence !== -1 && fence < blank) {
      fences += 1;
      at = fence + 3;
      continue;
    }
    if (fences % 2 === 0) {
      // Peek at the next line before copying anything: this check runs for every
      // blank line in the message, and most of them are inside a construct we
      // must not split, where copying the block would be pure waste.
      const nextLine = text.slice(nextStart, nextStart + 14);
      // If the next line continues what came before — a list item, quote, table
      // row, or any indented body — cutting here would restart that construct.
      // Skipping a cut is never wrong, only less optimal.
      if (!CONTINUATION.test(nextLine) && !INDENTED.test(nextLine)) {
        blocks.push(text.slice(start, blank));
        start = nextStart;
      }
    }
    at = nextStart;
  }
  blocks.push(text.slice(start));
  return { blocks, cut: start };
}

/**
 * A message only ever grows, so every cut already found before the last block
 * stays valid: only the new tail has to be scanned. Without that, a 60 KB reply
 * streamed in 1200 deltas would be re-scanned from the top 1200 times.
 */
let scanMemo: { text: string; blocks: string[]; cut: number } | null = null;

/**
 * Cut a streaming message into blocks that can each be parsed once and then left
 * alone. Cuts happen at blank lines outside code fences, and never where the
 * next line continues the previous construct — a list item (including its
 * indented body), a quote, a table row. Skipping a cut is never wrong, only less
 * optimal. A document with a link reference definition (`[ref]: url`) or raw
 * HTML that can span blank lines is parsed whole instead, since a definition must
 * share a parse with its uses.
 *
 * Blocks rejoin with "\n\n" to give back the original text exactly.
 */
export function streamBlocks(text: string): string[] {
  if (text.length < MIN_SPLIT || !splittable(text)) return [text];

  const memo = scanMemo;
  const reusable = memo !== null && memo.text.length < text.length && text.startsWith(memo.text);
  const result = reusable ? scan(text, memo!.cut) : scan(text, 0);
  // The memo keeps the *untrimmed* blocks: dropping the trailing empties before
  // saving would make the next call drop the block just before them, and content
  // would vanish as the message grows.
  const raw = reusable ? [...memo!.blocks.slice(0, -1), ...result.blocks] : result.blocks;

  // A trailing separator (or a part that renders to nothing) would leave an empty
  // box holding the caret and an extra bottom margin, so drop it on the way out.
  const blocks = raw.slice();
  while (blocks.length > 1 && blocks[blocks.length - 1].trim() === "") blocks.pop();

  scanMemo = { text, blocks: raw, cut: result.cut };
  return blocks;
}

/**
 * Renders a message body as blocks that are each parsed once and then left alone.
 * Finished blocks keep their parsed output (memo bails out because their text
 * never changes), so only the block currently growing is re-parsed — and because
 * the streaming caret lives on this wrapper rather than inside `Markdown`, the
 * parse is not redone when the message stops streaming.
 */
export function StreamingMarkdown({
  text,
  known,
  streaming = false,
}: {
  text: string;
  known: Map<string, string>;
  streaming?: boolean;
}) {
  const blocks = streamBlocks(text);
  const last = blocks.length - 1;
  return (
    <div className={cn("md-host", streaming && "is-streaming")}>
      {blocks.map((block, i) => (
        <Markdown
          key={i}
          text={block}
          known={known}
          part={blocks.length === 1 ? undefined : i === 0 ? "first" : i === last ? "last" : "middle"}
        />
      ))}
    </div>
  );
}

export const Markdown = memo(function Markdown({
  text,
  known,
  breaks = false,
  part,
}: {
  text: string;
  /** handle → colour, for every agent in the room */
  known: Map<string, string>;
  breaks?: boolean;
  /** Which piece of a split message this is, for margin handling. */
  part?: "first" | "middle" | "last";
}) {
  const components = useMemo(() => build(known), [known]);
  const source = useMemo(() => {
    const linked = linkMentions(text, (h) => known.has(h) || h === "all" || h === "everyone");
    return breaks ? keepLineBreaks(linked) : linked;
  }, [text, known, breaks]);

  return (
    <div className={cn("md", part && `part part-${part}`)}>
      <ReactMarkdown remarkPlugins={PLUGINS} components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
});
