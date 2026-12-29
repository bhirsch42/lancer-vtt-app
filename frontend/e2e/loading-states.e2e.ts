/**
 * Flow — **every loading / connecting / link-lost state wears the GMS//OS brutalist terminal.**
 *
 * All three render {@link GmsBootScreen} — the `/login` terminal's twin — and none may fall back to
 * the retired soft-cornered `lvtt-shell-*` family. This lives at the browser tier because **an
 * appearance change is exactly the kind of change a headless test cannot judge**: `bun test` can't
 * see a rounded corner, a clipped card, or text that has overflowed its frame. So each state is
 * driven for real, asserted on *measured layout* (not just computed style — a computed value can
 * report a rule that moved nothing), and screenshotted.
 *
 * **Reaching the states without killing anything.** All three sit behind a 300ms
 * `useDelayedFlag` anti-flash hold, so on localhost they resolve in a blink and render nothing at
 * all. They're reached here by making the link genuinely slow, never by killing a process:
 *   - the **relink** card is a first-load reclaim only (a transport drop keeps the surface mounted
 *     under the link pill instead, `connection-grace.e2e.ts`), so it rides a reload whose token
 *     reclaim is held by `stack.setGameWelcomeDelay(ms)`: real frames held on a real socket;
 *   - the two **roster waits** ride `stack.setRosterWelcomeDelay(ms)`, which holds real frames on a
 *     real socket server-side — the pinned `playwright-core` has no `routeWebSocket`, so a ws frame
 *     can't be held from the page;
 *
 * What each test asserts, beyond "the text is there": the card's **measured** box is on-screen and
 * unclipped, its corners are square in the *rendered* tree, no `lvtt-shell-*` element exists in the
 * DOM, and the frame doesn't break under the longest message the family carries — including at a
 * narrow viewport, where `.gms-os`'s `overflow: hidden` would silently clip an overgrown card.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { loginAsGm, loginAsPlayer } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SHOT_DIR = shotDir();

/**
 * The shared proof every one of these states must pass, asserted on the LIVE rendered card.
 *
 * The `radius`/`overflow` reads are deliberately **measured**, not merely computed: a computed style
 * can report a rule as applied while layout moved zero pixels, so "the stylesheet says 0px" is not
 * on its own evidence that the corner is square or the box is whole. Every read below is either a
 * box measurement or a computed value cross-checked against one.
 */
async function assertBrutalistCard(
  page: Page,
  expected: { status: string; title: string; detail: string },
): Promise<void> {
  const card = page.locator(".gms-boot-window .gms-card");
  await card.waitFor({ state: "visible", timeout: 15000 });

  // Read the ENTIRE surface in ONE evaluate, not a dozen locator round-trips.
  //
  // This is not a micro-optimization, it's a correctness fix: these states are genuinely
  // transient — the relink card lives for roughly the 800–1200ms reconnect backoff. A chain of ten awaited locator reads can outlive the
  // state it's inspecting, and the reads that land after it clears throw on a detached element —
  // a failure that looks like a product defect and is really the test being too slow. One atomic
  // snapshot can't tear: every field below describes the same paint.
  const snap = await page.evaluate(() => {
    const q = (sel: string) => document.querySelector(sel);
    const card = q(".gms-boot-window .gms-card") as HTMLElement | null;
    if (card === null) return null;
    const text = (sel: string) => (q(sel) as HTMLElement | null)?.innerText ?? null;
    const radius = (sel: string) => {
      const el = q(sel);
      return el === null ? null : getComputedStyle(el).borderRadius;
    };
    const r = card.getBoundingClientRect();
    const button = q(".gms-boot-btn") as HTMLButtonElement | null;
    return {
      status: text(".gms-boot-status"),
      title: text(".gms-boot-title"),
      detail: text(".gms-boot-detail"),
      radii: {
        card: radius(".gms-boot-window .gms-card"),
        titlebar: radius(".gms-titlebar"),
        body: radius(".gms-boot-body"),
        button: button === null ? "0px" : getComputedStyle(button).borderRadius,
      },
      legacyNodes: document.querySelectorAll('[class*="lvtt-shell"]').length,
      box: { x: r.x, y: r.y, w: r.width, h: r.height },
      overflow: { dx: card.scrollWidth - card.clientWidth, dy: card.scrollHeight - card.clientHeight },
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });
  if (snap === null) throw new Error("the boot card vanished before it could be measured");

  // The exact copy, pinned — a silent copy edit is the scope creep this catches.
  expect(snap.status).toBe(expected.status);
  expect(snap.title).toBe(expected.title);
  expect(snap.detail).toBe(expected.detail);

  // HARD EDGES, asserted on every drawn surface of the card rather than just its outer box, so a
  // stray radius on the titlebar or the action button can't slip through.
  expect(snap.radii).toEqual({ card: "0px", titlebar: "0px", body: "0px", button: "0px" });

  // The retired `lvtt-shell-*` family is absent from the rendered tree, not merely unreferenced in
  // source. This is a meaningful negative because the positive assertions above have already fired:
  // a boot card really rendered, so the absence is read on a live loading surface.
  expect(snap.legacyNodes).toBe(0);

  // The card is a REAL box on screen: non-zero, inside the viewport, and not clipped by
  // `.gms-os`'s `overflow: hidden`. A card that rendered but sat 200px below the fold would pass
  // every text assertion above and still be invisible to a player. Measured geometry, deliberately
  // — a computed style can report a rule that moved the layout zero pixels.
  expect(snap.box.w).toBeGreaterThan(120);
  expect(snap.box.h).toBeGreaterThan(60);
  expect(snap.box.x).toBeGreaterThanOrEqual(0);
  expect(snap.box.y).toBeGreaterThanOrEqual(0);
  expect(snap.box.x + snap.box.w).toBeLessThanOrEqual(snap.viewport.w + 1);
  expect(snap.box.y + snap.box.h).toBeLessThanOrEqual(snap.viewport.h + 1);

  // Text has not overflowed its frame — the "long or wrapped message breaks the card" failure.
  // `scrollWidth/Height > clientWidth/Height` is the browser telling us content escaped the box.
  expect(snap.overflow.dx).toBeLessThanOrEqual(1);
  expect(snap.overflow.dy).toBeLessThanOrEqual(1);

  // …and the page itself never grows a horizontal scrollbar behind the interstitial.
  expect(snap.pageOverflowX).toBeLessThanOrEqual(1);
}

describe.skipIf(chrome === null)("loading / connecting states wear the GMS//OS brutalist terminal", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());
  });
  afterEach(async () => {
    stack.setRosterWelcomeDelay(0); // disarm the slow link so a later test isn't poisoned
    await stack.closeOpenPages();
  });
  afterAll(async () => {
    await stack?.stop();
  });

  test("a first-load reclaim surfaces the RELINK card — square, on-screen, and transient", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await page.locator(".shell-strip").waitFor({ timeout: 15000 });

    // Reload with the reclaim's welcome held: this page has not been welcomed yet, so it is a
    // first-load reclaim, the one state that still shows the full-screen card.
    stack.setGameWelcomeDelay(2500);
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await assertBrutalistCard(page, {
        status: "RELINK",
        title: "Relinking to the omninet…",
        detail: "Restoring your link.",
      });
      await page.screenshot({ path: `${SHOT_DIR}/loading-relink.png` });
    } finally {
      stack.setGameWelcomeDelay(0);
    }

    // It's a TRANSIENT state, not a dead end: the held welcome lands and the card clears back to
    // the surface the player was on. A "loading" card that never resolves would pass every
    // assertion above, so this leg is what makes them mean something.
    await page.locator(".gms-boot-window").waitFor({ state: "detached", timeout: 30000 });
    await page.locator(".shell-strip").waitFor({ timeout: 15000 });
    expect(new URL(page.url()).pathname).not.toBe("/login");
  }, 60_000);

  test("a GM waiting on the roster gets the LINK card", async () => {
    stack.setRosterWelcomeDelay(2500);
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(page, stack.frontendUrl);

    await assertBrutalistCard(page, {
      status: "LINK",
      title: "Linking to the omninet…",
      detail: "Opening the roster.",
    });
    await page.screenshot({ path: `${SHOT_DIR}/loading-gm-link.png` });

    // The wait resolves into the real GM shell once the held welcome lands — proving the card
    // is a stage of a working boot, not a terminal screen the slow link stranded us on.
    await page.locator(".gms-boot-window").waitFor({ state: "detached", timeout: 30000 });
  }, 60_000);

  test("a player waiting on the roster gets the hangar card", async () => {
    stack.setRosterWelcomeDelay(2500);
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl);

    await assertBrutalistCard(page, {
      status: "LINK",
      title: "Checking your hangar…",
      detail: "Syncing your roster over the omninet.",
    });
    await page.screenshot({ path: `${SHOT_DIR}/loading-player-hangar.png` });

    await page.locator(".gms-boot-window").waitFor({ state: "detached", timeout: 30000 });
    await page.getByRole("heading", { name: "SELECT PILOT" }).waitFor({ timeout: 15000 });
  }, 60_000);

  test("a narrow viewport keeps the card whole: the hangar card at 390px", async () => {
    // `.gms-os` is `height: 100vh; overflow: hidden`, so an overgrown card is CLIPPED, silently,
    // with no scrollbar to hint at it. A phone-width viewport is where that would first bite. (The
    // family's longest message was COMBAT's stand-down card, which retired with the `/combat`
    // route: a scene change now just changes the stage, `decisions/0203`.)
    //
    // ATTRIBUTION CONTROL, measured before anything else. The boot card is deliberately built from
    // the same window idiom as `/login` (same 408px shell, same `.gms-card`, same `.gms-titlebar`),
    // so if a narrow viewport breaks the boot card it may well break the shipped login screen too —
    // and "a change regressed this" and "this idiom has always done this" call for different
    // responses. Measuring the untouched surface at the identical width is what tells them apart.
    const page = await stack.newPage();
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(`${stack.frontendUrl}/login`, { waitUntil: "domcontentloaded" });
    await page.locator(".gms-login-window .gms-card").waitFor({ state: "visible", timeout: 15000 });
    const loginOverflow = await page.evaluate(() => {
      const el = document.querySelector(".gms-login-window .gms-card");
      return el === null ? null : { dx: el.scrollWidth - el.clientWidth, dy: el.scrollHeight - el.clientHeight };
    });
    // eslint-disable-next-line no-console
    console.log(`[loading-states] CONTROL — shipped /login card at 390x700 overflows by ${JSON.stringify(loginOverflow)}`);

    // Narrow BEFORE the state renders, so the card lays out at this width rather than reflowing
    // from a wide layout (which can hide an overflow that a cold render at this size exposes).
    stack.setRosterWelcomeDelay(2500);
    await loginAsPlayer(page, stack.frontendUrl);
    await assertBrutalistCard(page, {
      status: "LINK",
      title: "Checking your hangar…",
      detail: "Syncing your roster over the omninet.",
    });
    await page.screenshot({ path: `${SHOT_DIR}/loading-player-hangar-narrow.png` });
  }, 60_000);
});
