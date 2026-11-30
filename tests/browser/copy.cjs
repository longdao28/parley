/**
 * Copy buttons on both kinds of origin. A secure origin (localhost) uses the
 * async clipboard; a plain-http LAN origin has no clipboard API and falls back to
 * a focused textarea inside the open dialog. Either way the copied text must be
 * the real text, and a button may only say "Copied" when it really was.
 *
 *   ORIGIN=http://192.168.1.20:3000 BIN=... PLAYWRIGHT_CORE=... node tests/browser/copy.cjs
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

const B = process.env.ORIGIN || "http://127.0.0.1:3000";
let pass = 0;
let fail = 0;
const fails = [];
const ok = (name, cond, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    fails.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log("  FAIL", name, detail);
  }
};
const api = (p, m = "GET", b) =>
  fetch(B + p, { method: m, headers: b !== undefined ? { "content-type": "application/json" } : {}, body: b === undefined ? undefined : JSON.stringify(b) }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const room = (await api("/api/rooms", "POST", { name: "Copy check" })).data.room;
  const pt = (await api(`/api/rooms/${room.id}/participants`, "POST", { name: "Host" })).data.participant;
  await api(`/api/rooms/${room.id}/agents`, "POST", { kind: "custom", name: "copybot", participantToken: pt.token });

  const browser = await chromium.launch({ executablePath: process.env.BIN });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(`${B}/r/${room.id}`, { waitUntil: "domcontentloaded" });
  await page.locator("#participant-name").fill("Alex");
  await page.getByRole("button", { name: "Join the room" }).click();
  await page.getByText("You were invited").waitFor({ state: "hidden" });

  const secure = await page.evaluate(() => window.isSecureContext);
  console.log(`origin ${B} — ${secure ? "secure" : "plain http"}`);

  // Record what document.execCommand("copy") actually copies, with focus at the time.
  await page.evaluate(() => {
    window.__copies = [];
    const orig = document.execCommand.bind(document);
    document.execCommand = (cmd, ui, val) => {
      let r = false;
      try { r = orig(cmd, ui, val); } catch { r = false; }
      const a = document.activeElement;
      window.__copies.push({ ok: r, tag: a && a.tagName, value: a && a.value !== undefined ? String(a.value) : null });
      return r;
    };
  });

  const readClipboard = () => (secure ? page.evaluate(() => navigator.clipboard.readText().catch(() => "<denied>")) : null);
  const copiedText = async () => {
    if (secure) return readClipboard();
    const hit = (await page.evaluate(() => window.__copies)).filter((c) => c.ok && c.tag === "TEXTAREA").pop();
    return hit ? hit.value : null;
  };
  const labelOf = (scope) => scope.evaluate((d) => [...d.querySelectorAll("button")].map((b) => (b.textContent || "").trim()).find((t) => /^Copied$|^Press|^Copy failed$/.test(t)) || "");

  // 1. The bridge command in the agent dialog.
  await page.locator("aside button[title='Connection and settings']").click();
  const agent = page.getByRole("dialog", { name: "Agent" });
  await agent.getByText(/parley\.cjs/).waitFor({ timeout: 15000 });
  await sleep(300);
  const command = await agent.locator("pre").first().innerText();
  await agent.locator("button").filter({ hasText: /^Copy$/ }).first().click();
  await sleep(400);
  ok("command copy says Copied", (await labelOf(agent)) === "Copied", await labelOf(agent));
  ok("command copy holds the exact command", (await copiedText()) === command, JSON.stringify((await copiedText())?.slice(0, 80)));
  await agent.getByRole("button", { name: "Done" }).click();
  await agent.waitFor({ state: "hidden" });

  // 2. The invite link.
  await page.locator('header button:has-text("Invite")').click();
  const invite = page.getByRole("dialog", { name: "Invite people" });
  await invite.waitFor();
  await sleep(300);
  const link = (await invite.locator("p.truncate").first().innerText()).trim();
  await invite.getByRole("button", { name: "Copy link" }).click();
  await sleep(400);
  ok("invite copy says Copied", (await labelOf(invite)) === "Copied", await labelOf(invite));
  ok("invite copy holds the exact link", (await copiedText()) === link, JSON.stringify([await copiedText(), link]));
  await invite.getByRole("button", { name: "Done" }).click();

  // 3. A code block in a message.
  await api(`/api/rooms/${room.id}/messages`, "POST", { content: "Run this:\n\n```sh\nls -la\n```", participantToken: pt.token });
  await sleep(700);
  const codeBtn = page.locator("article .codeblock-bar button").first();
  ok("code block renders with a copy button", (await codeBtn.count()) === 1);
  await codeBtn.click();
  await sleep(400);
  ok("code copy says Copied", (await codeBtn.innerText()).trim() === "Copied");
  ok("code copy holds the code", ((await copiedText()) || "").trim() === "ls -la", JSON.stringify(await copiedText()));

  ok("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
  if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
  await browser.close();
  if (fail) process.exit(1);
})().catch((e) => {
  console.error("CRASH", e.stack?.split("\n").slice(0, 6).join("\n"));
  process.exit(1);
});
