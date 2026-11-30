/**
 * The rules that let a growing message be parsed in blocks instead of over and
 * over. The safety property: a construct is never split across two blocks, and
 * every document reassembles exactly.
 *
 *   npx tsx tests/split.test.ts
 */
import { streamBlocks } from "../src/components/room/markdown";

let pass = 0;
let fail = 0;
const fails: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    fails.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log("  FAIL", name, detail);
  }
};

/**
 * Blocks rejoin to the original text. Trailing blank lines are dropped on
 * purpose — they are what leaves an empty box holding the caret — so compare
 * with trailing whitespace trimmed off both sides.
 */
const rt = (text: string) =>
  streamBlocks(text)
    .join("\n\n")
    .replace(/\s+$/, "") === text.replace(/\s+$/, "");
const pad = (n = 500) => "padding text to pass the split threshold. ".repeat(Math.ceil(n / 41));

/** Every line of a construct must live in one and the same block. */
function whole(blocks: string[], lines: string[]): boolean {
  return blocks.some((b) => lines.every((l) => b.includes(l)));
}

ok("short text stays one block", streamBlocks("hello world").length === 1);
ok("short text round-trips", rt("hello world"));

{
  const paras = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} with enough text to matter here.`).join("\n\n");
  const b = streamBlocks(paras);
  ok("paragraphs split into blocks", b.length === 40, String(b.length));
  ok("paragraphs round-trip", rt(paras));
  ok("blocks are whole paragraphs", b.every((x) => x.trim().startsWith("Paragraph")));
}

{
  const open = "Intro text here\n\n```ts\nconst a = 1;\n\nconst b = 2;\n\nstill code and more";
  const b = streamBlocks(open);
  ok("an unterminated fence is never cut", whole(b, ["const a = 1;", "const b = 2;", "still code and more"]), JSON.stringify(b.map((x) => x.slice(0, 18))));
  ok("round-trips (open fence)", rt(open));
}

{
  const doc = pad() + "\n\n```ts\nconst a = 1;\n```\n\nAfter the fence here\n\nTail of it";
  const b = streamBlocks(doc);
  ok("a code fence is never cut", whole(b, ["const a = 1;"]), JSON.stringify(b.map((x) => x.slice(0, 14))));
  ok("prose after a fence can be its own block", b.length >= 3, String(b.length));
  ok("round-trips (closed fence)", rt(doc));
}

{
  const doc = pad() + "\n\n- item one\n\n- item two\n\n- item three";
  const b = streamBlocks(doc);
  ok("a loose list is never cut", whole(b, ["- item one", "- item two", "- item three"]), JSON.stringify(b.map((x) => x.slice(0, 22))));
  ok("round-trips (loose list)", rt(doc));
}

{
  const doc = pad() + "\n\n- item one\n\n  continuation of item one\n\n- item two";
  const b = streamBlocks(doc);
  ok("a list item body is never split from its item", whole(b, ["- item one", "continuation of item one", "- item two"]), JSON.stringify(b.map((x) => x.slice(0, 26))));
  ok("round-trips (list body)", rt(doc));
}

{
  const doc = pad() + "\n\nSome paragraph\n\n    code line\n\n    more code\n\nAfter";
  const b = streamBlocks(doc);
  ok("an indented code block is never cut", whole(b, ["code line", "more code"]), JSON.stringify(b.map((x) => x.slice(0, 20))));
  ok("round-trips (indented)", rt(doc));
}

{
  const doc = pad() + "\n\n> quoted line one\n\n> quoted line two";
  const b = streamBlocks(doc);
  ok("a blockquote is never cut", whole(b, ["quoted line one", "quoted line two"]), String(b.length));
  ok("round-trips (quote)", rt(doc));
}

{
  const doc = pad() + "\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter table";
  const b = streamBlocks(doc);
  ok("table rows are never cut", whole(b, ["| a | b |", "|---|---|", "| 1 | 2 |"]), JSON.stringify(b.map((x) => x.slice(0, 16))));
  ok("prose after a table can be its own block", b.some((x) => x.trim() === "After table"), String(b.length));
  ok("round-trips (table)", rt(doc));
}

{
  const doc = pad() + "\n\n1. first\n\n2. second";
  const b = streamBlocks(doc);
  ok("a numbered list is never cut", whole(b, ["1. first", "2. second"]), String(b.length));
  ok("numbering cannot restart mid-list", !b.some((x) => x.trim() === "2. second"));
  ok("round-trips (numbered)", rt(doc));
}

{
  const doc = pad() + "\n\nClosing line with [docs][d].\n\n[d]: https://docs.example";
  const b = streamBlocks(doc);
  ok("reference definitions disable splitting", b.length === 1 && b[0] === doc, String(b.length));
  ok("round-trips (reference)", rt(doc));
}

{
  const doc = pad() + "\n\n<div class=x>\n\n<svg onload=alert(1)>\n\n<script>\n\n  x = 1;\n\n</script>";
  ok("spanning HTML disables splitting", streamBlocks(doc).length === 1, String(streamBlocks(doc).length));
}

{
  const doc =
    Array.from({ length: 8 }, (_, i) => `Para ${i} here with enough text to matter for splitting.`).join("\n\n") +
    "\n\n```html\n<script>\n\n  x = 1;\n</script>\n```\n\n" +
    Array.from({ length: 8 }, (_, i) => `Tail ${i} here with enough text to matter for splitting.`).join("\n\n");
  const b = streamBlocks(doc);
  ok("HTML in a code sample does not block splitting", b.length > 10, String(b.length));
  ok("the fence is never cut", whole(b, ["<script>", "x = 1;", "</script>"]));
  ok("round-trips (html in fence)", rt(doc));
}

ok("a single long line stays whole", streamBlocks("z".repeat(2000)).length === 1);
ok("CRLF round-trips", rt("One\r\n\r\nTwo\r\n\r\nThree " + "q".repeat(900)));

{
  // Every intermediate form must round-trip exactly and keep every block: this
  // is the path the incremental scan optimises, and it is easy to get wrong.
  let text = "";
  let prev: string[] = [];
  let stable = true;
  let complete = true;
  let splits = 0;
  for (let i = 0; i < 80; i++) {
    text += `Block ${i} with enough text to matter here.\n\n`;
    const b = streamBlocks(text);
    if (!rt(text)) { complete = false; break; }
    if (b.length > 1) {
      if (splits > 0) for (let k = 0; k < Math.min(prev.length - 1, b.length - 1); k++) if (prev[k] !== b[k]) { stable = false; break; }
      splits++;
      if (!stable) break;
    }
    prev = b;
  }
  ok("completed blocks are byte-identical as the message grows", stable);
  ok("every step round-trips exactly (no content lost)", complete);
  ok("all 80 blocks are present after growing", streamBlocks(text).filter(x => x.trim().startsWith("Block")).length === 80, String(streamBlocks(text).length));
}

{
  const real = Array.from(
    { length: 25 },
    (_, i) => `## Section ${i}\n\nProse about \`m${i}.ts\` with **bold**.\n\n- one\n- two\n\n\`\`\`ts\nexport const v${i} = ${i};\n\`\`\`\n`,
  ).join("\n");
  const b = streamBlocks(real);
  ok("a realistic reply splits into many blocks", b.length >= 50, String(b.length));
  ok("realistic reply round-trips", rt(real));
  ok("no block has a half fence", b.every((x) => (x.match(/```/g) ?? []).length % 2 === 0));
  ok("its list is never cut", whole(b, ["- one", "- two"]));
}

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
if (fail) process.exit(1);
