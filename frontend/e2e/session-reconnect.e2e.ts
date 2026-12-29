/**
 * Flow — **the login socket dropping must not log the player out.**
 *
 * Losing the `/ws/game` socket is *normal* — an idle path gets evicted mid-route (an idle socket
 * against the live host died at ~60s), a laptop sleeps, a deploy restarts the server. The client
 * must re-present its remembered reclaim token rather than treating the close as terminal, or
 * `RequireAuth` redirects a still-authenticated player to `/login`.
 *
 * This lives at the browser tier because the defect is a *navigation* driven by a React gate
 * reading a socket's lifecycle: a headless proof can assert the socket re-binds but cannot see
 * whether the player got yanked to a login screen.
 *
 * The drop is severed at the transport (`stack.dropGameSockets()`) with NO `game_kicked` —
 * deliberately distinct from eviction, which the client must NOT auto-reconnect from (two tabs
 * would otherwise kick each other forever). The second test pins that distinction from the other
 * side, so a "just always reconnect" simplification can't quietly reintroduce the kick-war.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { loginAsPlayer } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("the login socket dropping does not log the player out", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!);
  });
  afterEach(async () => {
    await stack.closeOpenPages();
  });
  afterAll(async () => {
    await stack.stop();
  });

  /** The server's authoritative answer to "is a live socket bound to the player slot?". */
  const playerBound = (): boolean =>
    stack.world.game.slotList().slots.find((s) => s.id === PLAYER_SLOT)?.taken === true;

  test("a severed socket reconnects in place — the player is never sent back to /login", async () => {
    const page = await stack.newPage();
    await loginAsPlayer(page, stack.frontendUrl);
    await waitFor(() => playerBound(), "the player slot is bound after login");
    const surfaceBefore = new URL(page.url()).pathname;
    // Sample for the full-screen relink card across the whole cycle: a transport drop keeps the
    // surface mounted under the link pill (`connection-grace`), and on localhost the relink takes
    // about 1s — too fast for a Playwright poll to catch a flash, so the page counts it itself.
    await page.evaluate(() => {
      const w = window as unknown as { __bootSeen: number };
      w.__bootSeen = 0;
      const check = () => {
        if (document.querySelector(".gms-boot-stage")) w.__bootSeen += 1;
      };
      new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
      setInterval(check, 10);
    });

    // Sever the transport the way the network does — no kick, no clean protocol goodbye.
    expect(stack.dropGameSockets()).toBeGreaterThan(0);

    // Establish the window the later assertions live inside: the server must actually
    // observe the socket go away, otherwise "it reconnected" could just be the ORIGINAL
    // socket never having dropped, and the whole test would prove nothing.
    await waitFor(() => !playerBound(), "the server observes the dropped socket");

    // The client re-presents its remembered token on its own and re-binds.
    await waitFor(() => playerBound(), "the client re-presented its token and re-bound the slot");

    // …and the visitor never left the surface they were on. This negative is meaningful
    // only because both witnesses above have fired: we know the socket really dropped and
    // really came back, so the URL below is being read inside a genuine drop→recover cycle
    // rather than on a page where nothing happened.
    expect(new URL(page.url()).pathname).toBe(surfaceBefore);
    expect(new URL(page.url()).pathname).not.toBe("/login");
    // …and never even left it for the relink card.
    expect(await page.evaluate(() => (window as unknown as { __bootSeen: number }).__bootSeen)).toBe(0);
  }, 60_000);

  test("an eviction still logs out — a kicked tab must not fight the tab that replaced it", async () => {
    // TWO TABS OF ONE BROWSER, so they share the localStorage the reclaim token lives in and
    // the second auto-reclaims the slot on load. That sharing is the whole point, so this
    // test owns an explicit context rather than using `stack.newPage()` (which isolates each
    // page in its own context). A separate context can't reproduce the case at all: the login
    // card disables an already-taken slot, so the token reclaim is the ONLY way one client
    // evicts another — which is exactly the real "I opened it in a second tab" scenario.
    const ctx = await stack.browser.newContext();
    try {
      const page = await ctx.newPage();
      await loginAsPlayer(page, stack.frontendUrl);
      await waitFor(() => playerBound(), "the player slot is bound after login");

      // The room's reclaim-by-eviction sends the incumbent `game_kicked` and closes it.
      const secondTab = await ctx.newPage();
      await secondTab.goto(stack.frontendUrl, { waitUntil: "domcontentloaded" });
      await waitFor(
        () => !secondTab.url().includes("/login") && playerBound(),
        "the second tab reclaimed the slot",
      );

      // The kicked tab must give up and surface the login rather than reclaiming the slot
      // back — if it reconnected, the two tabs would evict each other indefinitely.
      await waitFor(
        () => new URL(page.url()).pathname === "/login",
        "the kicked tab falls through to the login instead of fighting for the slot",
      );

      // …and the second tab is still the one holding it after the whole first stretch of the
      // backoff schedule has elapsed. That is what separates a real retreat from a reconnect
      // that simply hadn't landed yet — the kicked tab had every opportunity to fight back.
      await new Promise((r) => setTimeout(r, 4_000)); // past reconnect attempts 0,1,2 (~1s+2s+4s)
      expect(playerBound()).toBe(true);
      expect(new URL(page.url()).pathname).toBe("/login");
    } finally {
      await ctx.close().catch(() => {});
    }
  }, 60_000);
});
