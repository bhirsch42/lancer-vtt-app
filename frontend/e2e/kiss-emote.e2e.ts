/**
 * Flow — the `/kiss` emote. Real-browser, two-client proof that a `/kiss <target>` posted by one
 * player renders as an italicized third-person line on EVERY connected client with the author's
 * resolved display name (never a raw slot id) — the "plays on everybody's machine" headline that
 * structurally cannot be proven with a single client, since the point of the feature is that the
 * SENDER'S line shows up on the RECEIVER'S screen too.
 *
 * Proves, in order:
 *   1. Player posts `/kiss Sam` → a `.comms-line-emote` with the resolved callsign, "kissed Sam",
 *      and 💋 appears on BOTH the GM's and the player's own COMMS feed.
 *   2. The line is genuinely italic in a real browser (`getComputedStyle`, not a class-name check).
 *   3. The glyph's own span exists and its COMPUTED `font-family` includes an emoji font. **NOTE THE
 *      LIMIT:** `getComputedStyle` reports the DECLARED font stack CSS resolved to, not which font
 *      Chrome actually rasterized the glyph with — so this proves the `.comms-emote-glyph` rule
 *      reached the right element (the span didn't go missing, the selector still applies), NOT that
 *      the emoji rendered in colour.
 *
 *      Measured, via CDP `CSS.getPlatformFontsForNode`, with the `.comms-emote-glyph` `font-family`
 *      rule both present and neutralized (each on a genuine full rebuild): both runs return
 *      `Apple Color Emoji` and pixel-indistinguishable screenshots. So on this machine's Chrome,
 *      font-fallback already substitutes a colour-emoji font for U+1F48B regardless of the rule —
 *      it is an observable no-op *here*. That's a property of one browser/OS/font combo, not a
 *      guarantee: the span + font-family stays as insurance for a client that does NOT auto-
 *      substitute (e.g. a Linux/Chromium box with no bundled emoji font).
 *
 *      **Why no stronger assertion exists here:** asserting the CDP-reported font BY NAME would be
 *      VACUOUS — JetBrains Mono (the app's mono stack) has no 💋 glyph at all, so it can never be
 *      the font Chrome uses for that codepoint no matter what our CSS says. An assertion that
 *      cannot fail for any change we could make is worse than the honest weaker one, so this keeps
 *      the plain computed-`font-family` check, which genuinely guards that the span exists and the
 *      rule reaches it.
 *   4. The word-boundary case: `/kisses nobody` stays plain chat (positive witness first — the
 *      chat line actually arriving — THEN the negative "still exactly one emote" count).
 *   5. Persistence: reload → the emote line comes back from `game_welcome.feed`.
 *   6. The sound rail. MECHANICALLY CHECKABLE ONLY — audio is not assertable from a screenshot and
 *      a passing test is not a sound. This proves `HTMLMediaElement.play()` was actually CALLED, on
 *      BOTH the sender's own client and the GM's, and that `/audio/kiss.mp3` loads with a real
 *      200/206 from the BUILT origin (not a 404 — a public/-vs-dist mismatch is a real failure mode the
 *      harness would otherwise hide, since it serves `dist/`, not `public/`, exactly like
 *      production). It does NOT and cannot prove anyone would hear anything, or that it sounds
 *      good. The `play()` call is intercepted by patching `HTMLMediaElement.prototype.play` via
 *      `page.addInitScript`, not a DOM/`<audio>`-element observer: `playKissSound()`'s `Audio`
 *      element is never inserted into the DOM.
 *   7. Backfill silence: reloading with an existing kiss already in the feed must call `play()`
 *      **zero** times. That absence is meaningful because of the positive witness in (6) on the
 *      SAME page, using the SAME detection mechanism, earlier in this same run — so an empty result
 *      can only mean "nothing called play() since the reload," not "the probe never worked."
 *
 * **What this file's autoplay evidence is NOT.** This harness's Chromium is launched headless with
 * Playwright's own default `--mute-audio` flag (verified by reading `playwright-core`'s
 * `chromium.js`, not assumed), and a probe against this exact harness confirmed
 * `HTMLMediaElement.play()` resolves — not rejects — with **zero** prior user gesture, because
 * Chrome's autoplay policy always permits autoplay of *muted* media and `--mute-audio` mutes the tab
 * at the WebContents level. **This tier therefore proves nothing about a real, unmuted, passive
 * tab's autoplay behavior**: a passing `play()`-fired assertion is not evidence that a real player's
 * browser would play the sound without having clicked anything first.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { shotDir } from "./artifacts";
import { loginAsGm, loginAsPlayer } from "./steps";
import { seedRoster } from "./seed";

const chrome = resolveChrome();

const FEED_SHOT = join(shotDir(), "kiss-emote-feed.png");

/** What `installAudioProbe` exposes for a page — see its own doc comment. */
type AudioProbe = {
  /** Every `HTMLMediaElement.play()` call made on this page since the last navigation, in order. */
  playCalls: () => Promise<{ src: string }[]>;
  /** Every network response this page has received for `/audio/kiss.mp3` (across its lifetime, NOT reset on navigation). */
  audioResponses: () => { url: string; status: number }[];
};

/**
 * Instrument a page to make the sound rail's two mechanically-checkable facts observable:
 * whether `HTMLMediaElement.play()` was called, and whether `/audio/kiss.mp3` actually loaded.
 *
 * Must be called BEFORE the page's first `page.goto` (i.e. before `loginAsGm`/`loginAsPlayer`) —
 * `page.addInitScript` only applies to documents navigated to *after* it's registered, and the
 * app's own JS (which calls `playKissSound()`) loads on that very first navigation.
 *
 * Patches `HTMLMediaElement.prototype.play` rather than watching the DOM for an `<audio>`
 * element: `playKissSound()` (`frontend/src/lib/audio/kissSound.ts`) constructs a fresh `Audio()`
 * and never inserts it into the document, so nothing would ever appear for a DOM observer to see.
 * The patch re-installs itself fresh on every navigation (it's an init script, not a one-shot
 * eval), which is exactly what makes the reload/backfill-silence assertion meaningful rather than
 * just "still empty because nobody re-armed it."
 */
const installAudioProbe = async (page: Page): Promise<AudioProbe> => {
  await page.addInitScript(() => {
    const w = window as unknown as { __kissPlayCalls: { src: string }[] };
    w.__kissPlayCalls = [];
    const proto = window.HTMLMediaElement.prototype;
    const originalPlay = proto.play;
    proto.play = function (this: HTMLMediaElement, ...args: Parameters<typeof originalPlay>) {
      w.__kissPlayCalls.push({ src: this.currentSrc || this.src });
      return originalPlay.apply(this, args);
    };
  });

  const audioResponses: { url: string; status: number }[] = [];
  page.on("response", (r) => {
    if (r.url().includes("/audio/kiss.mp3")) audioResponses.push({ url: r.url(), status: r.status() });
  });

  return {
    playCalls: () => page.evaluate(() => (window as unknown as { __kissPlayCalls: { src: string }[] }).__kissPlayCalls),
    audioResponses: () => audioResponses,
  };
};

describe.skipIf(chrome === null)("the /kiss emote (kiss-emote Phase 1)", () => {
  let stack: Stack;
  let gmPage: Page;
  let playerPage: Page;
  let gmAudio: AudioProbe;
  let playerAudio: AudioProbe;

  const emoteLines = (page: Page) => page.locator(".comms-feed .comms-line-emote");
  const chatLines = (page: Page) => page.locator(".comms-feed .comms-line-chat");
  const chatInput = (page: Page) => page.getByLabel("Chat message");

  const postFrom = async (page: Page, text: string): Promise<void> => {
    await chatInput(page).fill(text);
    await chatInput(page).press("Enter");
  };

  /**
   * Wait for a freshly-RELOADED client's `/ws/game` session to actually be live before posting from
   * it. THIS IS NOT DECORATION — it is a real settle race: a `/kiss` typed into the reloaded page's
   * COMMS input before the socket's `game_welcome` lands is simply DROPPED (no error, no feed entry,
   * no throw), and the failure then surfaces as a 15s timeout on a totally unrelated-looking
   * downstream assertion — "play() never fired on the OTHER client" — which reads like a broken
   * playback gate rather than a lost post.
   *
   * The backfilled feed rendering is the signal: those entries can only come from `game_welcome`,
   * so their presence proves the socket completed its handshake. `waitFor` polls, so this costs
   * nothing when the session is already up.
   */
  const waitForLiveSession = async (page: Page): Promise<void> => {
    await waitFor(
      async () => (await page.locator(".comms-feed .comms-line").count()) > 0,
      "the reloaded client's ws session to deliver its game_welcome backfill (a post sent before this is silently dropped)",
      { timeoutMs: 15000 },
    );
  };

  const openComms = async (page: Page): Promise<void> => {
    // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await page.locator(".shell-comms .comms").waitFor({ timeout: 15000 });
  };

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster());

    gmPage = await stack.newPage();
    await gmPage.setViewportSize({ width: 1440, height: 900 });
    gmAudio = await installAudioProbe(gmPage);
    await loginAsGm(gmPage, stack.frontendUrl);
    await openComms(gmPage);

    playerPage = await stack.newPage();
    await playerPage.setViewportSize({ width: 1440, height: 900 });
    playerAudio = await installAudioProbe(playerPage);
    await loginAsPlayer(playerPage, stack.frontendUrl);
    // Land on the shell via the seeded owned pilot (COMMS needs the shell, not the picker).
    await playerPage.getByRole("button", { name: "Select pilot Recon" }).click();
    await openComms(playerPage);
  }, 180000); // covers the one-time SPA build + backend/Chrome boot on a cold worktree

  afterAll(async () => {
    await stack?.stop();
  });

  test("a player's /kiss <target> broadcasts an italic emote line, with the resolved name, to every client", async () => {
    await postFrom(playerPage, "/kiss Sam");

    // POSITIVE WITNESS on both clients — the emote actually arrived, resolved-name and all —
    // before anything downstream (the italic check) can mean something.
    await waitFor(async () => (await emoteLines(gmPage).count()) > 0, "GM's COMMS feed to show the emote line", { timeoutMs: 15000 });
    await waitFor(async () => (await emoteLines(playerPage).count()) > 0, "player's COMMS feed to show the emote line", {
      timeoutMs: 15000,
    });

    const gmText = (await emoteLines(gmPage).first().textContent()) ?? "";
    const playerText = (await emoteLines(playerPage).first().textContent()) ?? "";
    for (const text of [gmText, playerText]) {
      // The RESOLVED callsign (the seeded player slot's display name), never the raw slot id
      // ("pilot-1") and never the fallback sentinel a missing/late slot would render.
      expect(text).toContain("Pilot One");
      expect(text).not.toBe("UNKNOWN");
      expect(text).toContain("kissed Sam");
      expect(text).toContain("💋");
    }

    // COMPUTED STYLE, in the real browser — the e2e's whole reason for existing over a unit test:
    // italic must come from a real CSS rule (`.comms-line-emote`), not a class name nobody styles.
    const fontStyle = await emoteLines(gmPage).first().evaluate((el) => getComputedStyle(el).fontStyle);
    expect(fontStyle).toBe("italic");

    // The glyph's own span. MECHANICAL PROOF ONLY — see the file-header note: this asserts the CSS
    // rule reached the right element, not that the glyph rasterized in colour (a computed style
    // can't see that).
    const glyph = emoteLines(gmPage).first().locator(".comms-emote-glyph");
    expect(await glyph.count()).toBe(1);
    expect(await glyph.textContent()).toBe("💋");
    const glyphFontFamily = await glyph.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(glyphFontFamily).toContain("Apple Color Emoji");

    await gmPage.locator(".comms").screenshot({ path: FEED_SHOT });

    // SOUND — MECHANICAL PROOF ONLY, see the file header: this proves play() fired, not that it
    // sounded good or was even audible to a real listener. Both clients: the sender (playerPage)
    // AND the receiver (gmPage) — "plays on everybody's machine", proven the same two-client way
    // the emote line's fan-out is proven above.
    await waitFor(async () => (await gmAudio.playCalls()).length > 0, "play() to fire on the GM's client for the live kiss", {
      timeoutMs: 15000,
    });
    await waitFor(async () => (await playerAudio.playCalls()).length > 0, "play() to fire on the sender's own client for the live kiss", {
      timeoutMs: 15000,
    });
    expect((await gmAudio.playCalls()).some((c) => c.src.includes("kiss.mp3"))).toBe(true);
    expect((await playerAudio.playCalls()).some((c) => c.src.includes("kiss.mp3"))).toBe(true);

    // The asset actually loads from the BUILT origin — a real success, not a 404 (the failure mode a
    // public/-vs-dist mismatch would produce, which a play()-call assertion alone can't see: the
    // browser calls .play() on a broken <audio> element regardless of whether the network request
    // behind it succeeds). Chrome fetches media with `Range: bytes=0-`, and Bun >= 1.4 answers a
    // ranged `Response(Bun.file(...))` with 206, so either success status counts.
    await waitFor(() => gmAudio.audioResponses().some((r) => r.status === 200 || r.status === 206), "a 200/206 response for /audio/kiss.mp3", {
      timeoutMs: 15000,
    });
  }, 30000);

  test("the word-boundary case: /kisses nobody stays plain chat, never an emote", async () => {
    const emotesBefore = await emoteLines(gmPage).count();

    await postFrom(playerPage, "/kisses nobody");

    // POSITIVE WITNESS FIRST (the hollow-negative guard): prove the message actually arrived
    // and the selector works, before trusting the "still exactly N emotes" absence check below.
    await waitFor(
      async () => {
        const texts = await chatLines(gmPage).allTextContents();
        return texts.some((t) => t.includes("/kisses nobody"));
      },
      "chat line '/kisses nobody' to arrive on the GM's feed",
      { timeoutMs: 15000 },
    );

    // Now the negative, inside the window the positive witness just established.
    expect(await emoteLines(gmPage).count()).toBe(emotesBefore);
  }, 30000);

  test("persistence: reload → the emote line comes back from game_welcome.feed", async () => {
    await playerPage.reload({ waitUntil: "domcontentloaded" });
    // The remembered pilot + token auto-reclaim (localStorage), landing back on the desktop;
    // the COMMS window itself is local-only state, so it re-opens closed — reopen it.
    await openComms(playerPage);

    await waitFor(async () => (await emoteLines(playerPage).count()) > 0, "the emote line to reappear after reload (welcome backfill)", {
      timeoutMs: 15000,
    });
    const text = (await emoteLines(playerPage).first().textContent()) ?? "";
    expect(text).toContain("kissed Sam");

    // BACKFILL SILENCE — the reason the live-vs-backfill freshness split exists at all: the reload
    // just re-delivered "kissed Sam" as backfilled history via `game_welcome.feed`, on this exact
    // page. play() must NOT have been called for it — a naive
    // "play on any emote entry" would fire here, on every reload, for every historical kiss.
    // This absence assertion is meaningful, not hollow: the POSITIVE witness that play() fires
    // and that this page's probe correctly detects it was already established above, on this
    // SAME page, for a genuinely live kiss — and the probe re-installs itself fresh on every
    // navigation (including the reload just above), so an empty array here can only mean
    // "nothing called play() since the reload," never "the probe silently stopped working."
    const playCallsAfterReload = await playerAudio.playCalls();
    expect(playCallsAfterReload).toEqual([]);
  }, 30000);
});
