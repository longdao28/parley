/**
 * The reported bug, end to end: `next dev` opened through a LAN address must not
 * refuse its own dev resources, and creating a room must not bounce the page.
 *
 *   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core \
 *   BIN=/path/to/chrome-headless-shell \
 *   LAN=http://192.168.1.20:3000 node tests/browser/dev-lan.cjs
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

const LAN = process.env.LAN;
if (!LAN) {
  console.error("Set LAN to this machine's LAN address, e.g. LAN=http://192.168.1.20:3000");
  process.exit(2);
}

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

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BIN });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const blocked = [];
  const navigations = [];
  const errors = [];
  page.on("response", (r) => { if (r.status() === 403) blocked.push(r.url()); });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) navigations.push(f.url()); });

  await page.goto(LAN, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator("#room-name").waitFor({ timeout: 60000 });
  ok("home renders over the LAN address", await page.locator("#room-name").isVisible());

  // The reported symptom: creating a room bounced the page instead of opening it.
  await page.locator("#room-name").fill("LAN dev room");
  await page.getByRole("button", { name: "Open a room" }).click();
  await page.waitForURL(/\/r\//, { timeout: 60000 });
  const roomUrl = page.url();
  ok("creating a room navigates into it", /\/r\//.test(roomUrl), roomUrl);

  await page.locator("#participant-name").waitFor({ timeout: 30000 });
  await page.locator("#participant-name").fill("Alex");
  await page.getByRole("button", { name: "Join the room" }).click();
  await page.getByLabel("Message the room").waitFor({ timeout: 30000 });
  ok("joined and can type", await page.getByLabel("Message the room").isVisible());

  // The refresh loop shows up as navigations that keep happening; watch for them.
  const settled = navigations.length;
  await page.waitForTimeout(6000);
  ok("no reload loop over six seconds", navigations.length === settled, `navigations after settle: ${navigations.length - settled}`);
  ok("still on the same room", page.url() === roomUrl, page.url());
  ok("no dev resource refused (403)", blocked.length === 0, blocked.slice(0, 3).join(" | "));

  await page.getByLabel("Message the room").fill("hello from the LAN");
  await page.getByLabel("Message the room").press("Enter");
  await page.waitForTimeout(1500);
  ok("a message posts over the LAN address", await page.getByText("hello from the LAN").isVisible());
  ok("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));

  console.log(`\n=== RESULT: ${pass} passed, ${fail} failed`);
  if (fails.length) console.log("FAILURES:\n - " + fails.join("\n - "));
  await browser.close();
  if (fail) process.exit(1);
})().catch((e) => {
  console.error("CRASH", e.stack?.split("\n").slice(0, 6).join("\n"));
  process.exit(1);
});
