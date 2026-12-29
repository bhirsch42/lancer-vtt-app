/**
 * Flow — COMMS.app's **stick-to-bottom** in the COMBAT.app sidebar, under the cadence real combat
 * produces: entries arriving as **server broadcasts**, back-to-back, faster than one per frame.
 *
 * Why this needs a browser: the behaviour is a frame-ordering property of the real scroller. Per the
 * HTML rendering steps, a frame fires its **scroll events before** it delivers **ResizeObserver**
 * callbacks. `CommsApp` pins the feed from an RO on the content column and re-reads "am I at the
 * bottom?" from the scroller in `onScroll` — so a pin's own scroll event, dispatched a frame later
 * *after another entry has already grown the content*, reads a large distance-from-bottom and, before
 * the fix, latched the feed OFF the bottom for the rest of the session. Nothing below the browser tier
 * has scroll events, a ResizeObserver, or frames, so nothing below it can see this.
 *
 * Both halves of the chat convention are asserted, because the cheap "fix" (scroll to the bottom on
 * every append) passes the first and breaks the second:
 *
 *   1. **Pinned stays pinned** — a reader parked at the bottom is still at the bottom after a burst.
 *   2. **Scrolled-up is left alone** — a reader who scrolled up to read history is NOT yanked down,
 *      proven inside a window where entries are demonstrably still arriving (the line count grows).
 *
 * Entries are posted over a raw `/ws/game` socket as the *player*, not typed into the GM's own input:
 * the local submit path deliberately re-pins the sender, which would mask exactly what is under test.
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyEncounter } from "@lancer-vtt/domain";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_TOKEN } from "./harness";
import { gotoStage, loginAsGm } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "arena";

/**
 * A long line, so each entry wraps to ~54px in the 320px combat sidebar — comfortably taller than the
 * near-bottom threshold, which is what makes a mis-latched `stuckToBottom` visible instead of hiding
 * inside the slack.
 */
const BODY = "ENEMY CONTACT BEARING TWO SEVEN ZERO, HEAVY ARMOUR, MOVING TO FLANK THE LEFT SIDE OF THE RIDGE";

/** Feed geometry read off the real scroller. `distance` is how far the last line sits below the fold. */
type FeedMetrics = { scrollTop: number; distance: number; lines: number };

function readFeed(page: Page): Promise<FeedMetrics> {
  return page.evaluate(() => {
    const el = document.querySelector(".shell-comms-body .comms-feed") as HTMLElement | null;
    if (el === null) throw new Error("no .comms-feed in the combat sidebar");
    return {
      scrollTop: Math.round(el.scrollTop),
      distance: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
      lines: el.querySelectorAll(".comms-line").length,
    };
  });
}

/**
 * A raw `/ws/game` client bound to the PLAYER slot. Posts land on the GM's page as `chat_appended`
 * broadcasts — the arrival path a teammate's message and a bridged combat card both take.
 */
async function playerSocket(backendUrl: string): Promise<{ post: (text: string) => void; close: () => void }> {
  const ws = new WebSocket(`${backendUrl.replace(/^http/, "ws")}/ws/game`);
  await new Promise<void>((resolve, reject) => {
    // `game_welcome` is the gate: a `chat_post` sent before it is silently dropped.
    ws.onopen = () => ws.send(JSON.stringify({ type: "game_hello", token: PLAYER_TOKEN }));
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data)) as { type: string };
      if (msg.type === "game_welcome") resolve();
      if (msg.type === "game_reject") reject(new Error("player game_hello rejected"));
    };
    ws.onerror = () => reject(new Error("player /ws/game socket errored"));
  });
  return { post: (text) => ws.send(JSON.stringify({ type: "chat_post", text })), close: () => ws.close() };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(chrome === null)("COMMS.app stick-to-bottom under a broadcast burst", () => {
  let stack: Stack;
  let page: Page;
  let player: { post: (text: string) => void; close: () => void };
  let posted = 0;

  /**
   * Post `pairs` bursts of two entries ~8ms apart, resting between bursts. The sub-frame pair is what
   * lands a second entry inside the window between a pin and that pin's own scroll event; the rest
   * lets the feed settle so each burst is an independent attempt. Repeating is deliberate — a single
   * pair only *sometimes* collides, but one collision is enough to latch the feed off the bottom, so
   * repeating turns a probabilistic race into a reliable observation.
   */
  const burst = async (pairs: number): Promise<void> => {
    for (let i = 0; i < pairs; i++) {
      player.post(`${BODY} ${posted++}`);
      await sleep(8);
      player.post(`${BODY} ${posted++}`);
      await sleep(160);
    }
    await sleep(1500); // let the last broadcast render and any pin settle
  };

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: emptyEncounter(ENCOUNTER_ID, "Arena", "2d-square") } } },
    });
    page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER_ID);
    await page.locator(".shell-comms-body .comms-feed").waitFor({ timeout: 20000 });

    player = await playerSocket(stack.backendUrl);
    // Fill past the fold first, so "at the bottom" is a real scroll position rather than a feed that
    // simply hasn't overflowed yet (which would make the pinned assertion pass for the wrong reason).
    for (let i = 0; i < 16; i++) player.post(`${BODY} ${posted++}`);
    await waitFor(async () => (await readFeed(page)).lines >= 16, "the seeded feed to overflow the sidebar");
    await sleep(1500);
  }, 240000);

  afterAll(async () => {
    player?.close();
    await stack?.stop();
  });

  test("a reader parked at the bottom stays pinned across a burst of broadcasts", async () => {
    const before = await readFeed(page);
    expect(before.distance).toBeLessThanOrEqual(64);
    expect(before.scrollTop).toBeGreaterThan(0); // the feed really is scrolled, not just short

    await burst(12);

    const after = await readFeed(page);
    expect(after.lines).toBeGreaterThan(before.lines); // the burst actually landed
    expect(after.distance).toBeLessThanOrEqual(64);
  }, 240000);

  test("a reader who scrolled up to read history is not yanked back down", async () => {
    await page.evaluate(() => {
      (document.querySelector(".shell-comms-body .comms-feed") as HTMLElement).scrollTop = 0;
    });
    await sleep(400);
    const parked = await readFeed(page);
    expect(parked.scrollTop).toBe(0);
    expect(parked.distance).toBeGreaterThan(64); // genuinely away from the bottom

    await burst(6);

    const after = await readFeed(page);
    // The window is established by the feed demonstrably growing underneath the parked reader — the
    // absence of a yank only means something while entries are actually arriving.
    expect(after.lines).toBeGreaterThan(parked.lines);
    expect(after.scrollTop).toBe(0);
  }, 240000);
});
