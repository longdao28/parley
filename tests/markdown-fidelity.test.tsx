/**
 * Split rendering must be indistinguishable from parsing the whole message at
 * once. Renders each document both ways and compares the resulting structure
 * and text — the ground truth for `streamBlocks`.
 *
 *   npx tsx tests/markdown-fidelity.test.tsx
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown, StreamingMarkdown } from "../src/components/room/markdown";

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

const known = new Map<string, string>([["alpha", "#c00"], ["beta", "#00c"]]);
const TAGS = ["h1", "h2", "h3", "h4", "p", "ul", "ol", "li", "table", "tr", "td", "th", "pre", "code", "blockquote", "a", "strong", "em", "br", "hr", "del", "input", "img"];

/** Tag histogram plus visible text: enough to catch a structure change. */
function signature(html: string): string {
  const counts = TAGS.map((t) => {
    const m = html.match(new RegExp(`<${t}(?=[\\s>])`, "g"));
    return `${t}:${m ? m.length : 0}`;
  }).join(" ");
  const text = html
    .replace(/<pre>[\s\S]*?<\/pre>/g, (m) => m.replace(/<[^>]+>/g, ""))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${counts} || ${text}`;
}

const asOne = (t: string) => signature(renderToStaticMarkup(<Markdown text={t} known={known} />));
const asSplit = (t: string) => signature(renderToStaticMarkup(<StreamingMarkdown text={t} known={known} />));

const docs: Array<[string, string]> = [
  ["simple paragraphs", "First paragraph here.\n\nSecond paragraph here.\n\nThird one."],
  ["headings", "# Title\n\nIntro text.\n\n## Sub\n\nMore.\n\n### Deep\n\nEnd."],
  ["tight list", "Lead in.\n\n- one\n- two\n- three\n\nAfter."],
  ["loose list", "Lead in.\n\n- one\n\n- two\n\n- three\n\nAfter."],
  ["ordered list", "Lead.\n\n1. first\n2. second\n3. third\n\nAfter."],
  ["ordered loose", "Lead.\n\n1. first\n\n2. second\n\nAfter."],
  ["nested list", "Lead.\n\n- one\n  - nested a\n  - nested b\n- two\n\nAfter."],
  ["list item body", "Lead.\n\n- item one\n\n  continuation paragraph\n\n  second continuation\n\n- item two\n\nAfter."],
  ["table", "Lead.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter."],
  ["quote", "Lead.\n\n> line one\n>\n> line two\n\nAfter."],
  ["quote loose", "Lead.\n\n> line one\n\n> line two\n\nAfter."],
  ["code fence", "Lead.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter."],
  ["code + table + list", "A.\n\n```sql\nSELECT 1;\n```\n\n| x | y |\n|---|---|\n| 9 | 8 |\n\n- p\n- q\n\nB."],
  ["inline marks", "Text with `code`, **bold**, *em*, ~~strike~~ and [link](https://example.com)."],
  ["mentions", "Hey @alpha and @beta and @gamma look at this."],
  ["hr + mixed", "One.\n\n---\n\nTwo.\n\n***\n\nThree."],
  ["autolink and image", "See https://example.com and ![pic](https://x/y.png) and <b>raw</b>."],
  ["strikethrough table", "Lead.\n\n| a | b |\n|---|---|\n| ~~x~~ | y |\n\nAfter."],
  ["checkboxes", "Lead.\n\n- [ ] todo one\n- [x] done two\n\nAfter."],
  ["long prose", Array.from({ length: 25 }, (_, i) => `Paragraph ${i} with \`m${i}.ts\`, **bold** and a [link](https://e/${i}).`).join("\n\n")],
  [
    "realistic agent reply",
    Array.from(
      { length: 12 },
      (_, i) =>
        `## Section ${i}\n\nProse about \`mod${i}.ts\` with **bold**, *italic* and a [link](https://example.com/${i}).\n\n- item one\n- item two\n\n\`\`\`ts\nexport function fn${i}(x: number) {\n  return x * ${i};\n}\n\`\`\`\n`,
    ).join("\n"),
  ],
  ["indented code", "Lead.\n\n    indented code line\n\n    second line\n\nAfter."],
  ["hard breaks", "Line one  \nLine two  \n\nAfter."],
  ["mixed latin + cjk", "Prose here 中文测试.\n\n- 项目一\n- 项目二\n\nAfter 更多内容."],
  ["emoji", "Hello 👨‍👩‍👧‍👦 🚀 there.\n\n- a\n- b\n\nDone ✅"],
];

for (const [name, doc] of docs) {
  const a = asOne(doc);
  const b = asSplit(doc);
  ok(`${name}: split renders like one parse`, a === b, `\n    one  : ${a.slice(0, 220)}\n    split: ${b.slice(0, 220)}`);
}

// Documents that deliberately fall back to a single block must match too.
const singleBlock: Array<[string, string]> = [
  ["reference links", "Lead.\n\nSee [docs][d].\n\n[d]: https://docs.example"],
  ["spanning html", "Lead.\n\n<script>\n\nx = 1;\n\n</script>"],
  ["short", "Just a tiny message."],
];
for (const [name, doc] of singleBlock) {
  ok(`${name}: single-block fallback matches`, asSplit(doc) === asOne(doc));
}

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
if (fail) process.exit(1);
