/**
 * Flow — a **compound `/roll`** (`1d20 + 2d6`) end-to-end in a real browser.
 *
 * Compound notation replaced `RollFeedEntry`'s scalar `sides` with an ordered list of per-pool
 * groups (each with its own `sides`/`draws`/`kept`/`sign`). The headless tiers prove the parser
 * arithmetic (`backend/src/diceNotation.test.ts`) and that each group's draws project onto **their
 * own** mesh and land on their recorded faces through the real baked-correction engine
 * (`frontend/src/lib/dice/feedRollDice.test.ts`). Neither can see the two things only a browser
 * has: the COMMS card's real DOM, and whether the overlay actually tumbles for a compound entry.
 *
 * So this flow drives the genuine authoritative path a user drives — type `/roll 1d20 + 2d6` into
 * COMMS.app's chat input → `chat_post` → the server parses + rolls + broadcasts a `RollFeedEntry`
 * → `DiceFeedSubscriber` → `DiceStage.throwSpecs` — and asserts what that produces:
 *
 *  1. The card renders the faces **grouped**, one run per pool, separated by the pool's operator.
 *     That separator is the only thing in the DOM saying which pool a face came from; a wire that
 *     lost the grouping would render three undifferentiated dice.
 *  2. The server's `total` equals the sum of the faces the card renders — an independent
 *     cross-check, since the faces come from `groups[].draws` and the total is computed
 *     server-side from the signed per-term kept sums. A sign or per-term-sum bug breaks it.
 *  3. The dice overlay actually mounts its canvas and shows the readout for the compound roll.
 *
 * The dice are REAL here (the e2e backend uses the production random source), so every expectation
 * is derived from the DOM rather than hardcoded — no scripted faces, no `LVTT_DICE`.
 *
 * **What this flow does NOT prove:** that a d20 mesh and a d6 mesh are visually distinguishable on
 * screen. The scene graph is WebGL with no DOM surface to assert on; mesh *selection* is pinned
 * headlessly (`die.geometry.sides` per die in `feedRollDice.test.ts`). This flow writes a
 * screenshot into `$E2E_SHOT_DIR` for that eyeball instead of claiming it.
 *
 * **Launches its own browser with forced software WebGL (SwiftShader)** — same reason as
 * `dice-hidpi-containment.e2e.ts`: `DiceStage`'s `THREE.WebGLRenderer` needs a real WebGL context
 * to mount at all, and `getContext("webgl")` returns `null` in this sandbox's process tree without
 * the flags. Harmless on a real machine.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { bootBackend, resolveChrome, seedStore } from "./harness";
import { shotDir } from "./artifacts";
import { ensureBuilt } from "./vite";
import { loginAsGm } from "./steps";

const chrome = resolveChrome();

/** The rendered faces of one roll card, split into runs by the `+`/`−` operators between pools. */
type RenderedCard = {
  notation: string;
  total: number;
  /** One entry per pool, in render order: its faces and whether each was struck (dropped). */
  pools: { faces: number[]; dropped: boolean[]; op: string | null }[];
};

/**
 * Read the newest roll card out of the real DOM, reconstructing the pool grouping from the
 * operator separators (`.comms-roll-op`) between runs of `.comms-die`. Reading the grouping back
 * out of the rendered order is the point — it's what proves the per-pool wire survived to the UI.
 */
async function readLatestCard(page: Page): Promise<RenderedCard> {
  return await page.evaluate(() => {
    const cards = document.querySelectorAll(".comms-line-roll");
    const card = cards[cards.length - 1]!;
    const notation = card.querySelector(".comms-roll-notation")!.textContent!.trim();
    const total = Number.parseInt(card.querySelector(".comms-roll-total")!.textContent!.replace(/[^\d-]/g, ""), 10);
    const pools: { faces: number[]; dropped: boolean[]; op: string | null }[] = [];
    let current: { faces: number[]; dropped: boolean[]; op: string | null } | null = null;
    for (const node of Array.from(card.querySelector(".comms-roll-dice")!.children)) {
      if (node.classList.contains("comms-roll-op")) {
        current = { faces: [], dropped: [], op: node.textContent!.trim() };
        pools.push(current);
        continue;
      }
      if (current === null) {
        current = { faces: [], dropped: [], op: null };
        pools.push(current);
      }
      current.faces.push(Number.parseInt(node.textContent!.trim(), 10));
      current.dropped.push(node.classList.contains("dropped"));
    }
    return { notation, total, pools };
  });
}

/**
 * Wait until at least `n` roll cards are **revealed** — not merely present.
 *
 * Reveal is NOT the broadcast, and that is the whole reason this helper exists. A fresh roll entry
 * is withheld by `useFeedHold` until that roll's own dice stop rolling.
 *
 * Until `comms-roll-card-one-frame-flash` the withholding was decided in a *passive effect*, so
 * React committed the entry and the browser painted it for one frame before the hold took it back
 * off screen (measured at rAF resolution: present at frame 2, gone at frame 3, back for good at
 * ~930ms). `waitForFunction` polls once per animation frame, so it landed squarely on that frame,
 * and the very next `page.evaluate` read an empty NodeList. The hold is now derived during render
 * and no committed frame shows a held card — pinned headlessly by
 * `src/lib/dice/useFeedHold.render.test.tsx` — but this wait keeps the persistence condition as
 * cheap insurance, since it has not been re-measured in a browser since that fix.
 *
 * So the condition is *persistence*, which would distinguish a revealed card from a pre-hold
 * flash: the count must hold for {@link REVEAL_FRAMES} consecutive animation frames. Persistence is
 * used deliberately in preference to the obvious positive witness
 * (`__diceStageDebug.lastSettledAt`): that stamp is a single global "some throw just landed", so it
 * cannot say that *n* separate cards have each been released, and it stays `null` on a box whose
 * WebGL stage never built — where the cards still appear, released by `throwSettlement`'s ceiling
 * instead. Persistence is true in both cases and false for the flash, which is exactly the
 * discrimination this needs.
 */
const REVEAL_FRAMES = 10;

async function waitForRevealedCards(page: Page, n: number): Promise<void> {
  // Start the streak from zero, so a second call on the same page counts its own frames rather
  // than inheriting a satisfied counter from the first.
  await page.evaluate(() => {
    (window as unknown as { __revealStreak?: number }).__revealStreak = 0;
  });
  await page.waitForFunction(
    ([want, frames]: [number, number]) => {
      const w = window as unknown as { __revealStreak?: number };
      w.__revealStreak =
        document.querySelectorAll(".comms-line-roll").length >= want ? (w.__revealStreak ?? 0) + 1 : 0;
      return w.__revealStreak >= frames;
    },
    [n, REVEAL_FRAMES] as [number, number],
    { timeout: 20000 },
  );
}

/** Fire a `/roll` from COMMS.app's real chat input and wait for its card to be revealed. */
async function roll(page: Page, notation: string, expectedCards: number): Promise<void> {
  const input = page.getByLabel("Chat message");
  await input.waitFor({ state: "visible", timeout: 10000 });
  await input.fill(`/roll ${notation}`);
  await input.press("Enter");
  await waitForRevealedCards(page, expectedCards);
}

describe.skipIf(chrome === null)("a compound /roll round-trips to the COMMS card and the dice overlay", () => {
  test("`1d20 + 2d6` renders as two pools, totals correctly, and tumbles the overlay", async () => {
    await ensureBuilt();
    const backend = await bootBackend(seedStore());
    const browser: Browser = await chromium.launch({
      executablePath: chrome as string,
      headless: true,
      // Force software WebGL (SwiftShader) — see the file header.
      args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
    });
    let page: Page | null = null;
    try {
      page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      await loginAsGm(page, backend.url);
      // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await page.locator(".shell-comms .comms").waitFor({ timeout: 15000 });

      // Watch the canvas from BEFORE the roll. COMMS holds the card until the dice settle
      // (`useFeedHold`), so by the time the card is readable the overlay may already be idle again;
      // "was it visible after the card" races that, "did it ever tumble" does not.
      await page.evaluate(() => {
        const c = document.querySelector(".lvtt-dice-canvas")!;
        const w = window as { __sawDiceTumble?: boolean };
        w.__sawDiceTumble = false;
        new MutationObserver(() => {
          if (!c.classList.contains("lvtt-dice-idle")) w.__sawDiceTumble = true;
        }).observe(c, { attributes: true, attributeFilter: ["class"] });
      });
      await roll(page, "1d20 + 2d6", 1);
      const card = await readLatestCard(page);

      // The server normalized and echoed the compound notation — not a single-pool fallback.
      expect(card.notation).toBe("1d20+2d6");

      // TWO pools, in notation order: one d20 face, then a `+`, then two d6 faces. A wire that had
      // flattened the grouping would render one run of three dice with no operator at all.
      expect(card.pools).toHaveLength(2);
      expect(card.pools[0]!.op).toBeNull(); // the leading pool carries no operator
      expect(card.pools[0]!.faces).toHaveLength(1);
      expect(card.pools[1]!.op).toBe("+");
      expect(card.pools[1]!.faces).toHaveLength(2);

      // Real dice, so assert the RANGES rather than values — and they're the tell that the two
      // pools really are different die sizes: a d6 can never print above 6.
      const [d20Face] = card.pools[0]!.faces as [number];
      expect(d20Face).toBeGreaterThanOrEqual(1);
      expect(d20Face).toBeLessThanOrEqual(20);
      for (const face of card.pools[1]!.faces) {
        expect(face).toBeGreaterThanOrEqual(1);
        expect(face).toBeLessThanOrEqual(6);
      }

      // Nothing was dropped (no keep clause), so the server's total must equal the sum of every
      // rendered face. The faces come from `groups[].draws`; the total is the server's signed
      // per-term sum — so this catches a lost term, a wrong sign, or a mis-summed pool.
      const everyFace = card.pools.flatMap((p) => p.faces);
      expect(card.pools.flatMap((p) => p.dropped)).toEqual([false, false, false]);
      expect(card.total).toBe(everyFace.reduce((a, b) => a + b, 0));

      // The overlay took the compound entry: its canvas mounts and the readout echoes the roll.
      await page.waitForFunction(() => (window as { __sawDiceTumble?: boolean }).__sawDiceTumble === true, undefined, { timeout: 10000 });
      await page.waitForFunction(
        () => {
          const c = document.querySelector(".lvtt-dice-canvas") as HTMLCanvasElement | null;
          return c !== null && c.width > 300; // past the browser's pre-mount default (300x150)
        },
        { timeout: 10000 },
      );
      const readout = await page.locator(".lvtt-dice-value").first().textContent();
      expect(readout!.trim()).toBe(`1d20+2d6 = ${card.total}`);

      // The mesh-shape claim is a pixel claim this flow deliberately does not assert — leave the
      // developer a frame of the compound tumble (one d20 alongside two d6s) to eyeball.
      await page.screenshot({ path: join(shotDir(), "dice-compound-roll.png") });

      await page.close();
      page = null;
    } finally {
      if (page && !page.isClosed()) await page.close().catch(() => {});
      await browser.close();
      backend.stop();
    }
  }, 60000);

  /**
   * The **barrage** case in a real browser: two attacks resolve as two separate server round trips,
   * so the overlay takes two throws in quick succession — the second of them landing while the
   * ~600KB `DiceStage` chunk from the first is still importing — precisely the window in which a
   * throw can be swallowed outright.
   *
   * The headless proof (`DiceOverlay.throwQueue.test.tsx`) drives that window against a mocked
   * stage; this drives the genuine path (chat input → `chat_post` → server roll → `RollFeedEntry`
   * broadcast → `DiceFeedSubscriber` → the real `DiceStage`) and asserts the user-visible outcome:
   * **both** totals are still on the readout, newest first, with the older one demoted rather than
   * erased — shot 1's number must survive long enough to be read.
   *
   * What this does NOT assert: that shot 1's *dice* left the table when shot 2 spawned. That's a
   * WebGL scene-graph fact with no DOM surface — the same reason this file declines to assert mesh
   * shapes — so it's pinned headlessly instead (`dicePlayback.test.ts`, batch retirement) and left
   * to the eyeball via the screenshot below.
   */
  test("two rolls in quick succession BOTH keep their totals on the readout (the barrage case)", async () => {
    await ensureBuilt();
    const backend = await bootBackend(seedStore());
    const browser: Browser = await chromium.launch({
      executablePath: chrome as string,
      headless: true,
      args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
    });
    let page: Page | null = null;
    try {
      page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      await loginAsGm(page, backend.url);
      // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await page.locator(".shell-comms .comms").waitFor({ timeout: 15000 });

      // Fire both WITHOUT waiting for the first to land — that back-to-back timing is the whole
      // point, and waiting in between would let the stage finish building and test nothing.
      const input = page.getByLabel("Chat message");
      await input.waitFor({ state: "visible", timeout: 10000 });
      await input.fill("/roll 1d20");
      await input.press("Enter");
      await input.fill("/roll 2d6");
      await input.press("Enter");
      // Both cards must be REVEALED, not merely committed — see `waitForRevealedCards` for the
      // pre-hold frame a bare count wait used to be satisfiable by, read out of a single
      // non-retrying `evaluate` just like `readLatestCard`.
      await waitForRevealedCards(page, 2);

      // Both cards' authoritative totals, in the order the server appended them.
      const totals = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".comms-line-roll .comms-roll-total")).map((n) =>
          Number.parseInt(n.textContent!.replace(/[^\d-]/g, ""), 10),
        ),
      );
      expect(totals).toHaveLength(2);

      // The readout must carry BOTH, newest first. Waiting for the count first establishes the
      // window — reading straight after the cards land would race the overlay's own dispatch.
      await page.waitForFunction(() => document.querySelectorAll(".lvtt-dice-value").length >= 2, undefined, {
        timeout: 15000,
      });
      const readouts = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".lvtt-dice-value")).map((n) => n.textContent!.trim()),
      );
      expect(readouts[0]).toBe(`2d6 = ${totals[1]}`);
      expect(readouts[1]).toBe(`1d20 = ${totals[0]}`);

      // Each toast owns its ✕ and takes only itself (`dice-rework` item 16); the rest leave on their own.
      expect(await page.locator(".lvtt-dice-dismiss").count()).toBe(2);
      await page.screenshot({ path: join(shotDir(), "dice-barrage-readout.png") });
      await page.locator(".lvtt-dice-dismiss").first().click();
      await page.waitForFunction(() => document.querySelectorAll(".lvtt-dice-value").length <= 1, undefined, {
        timeout: 10000,
      });

      await page.close();
      page = null;
    } finally {
      if (page && !page.isClosed()) await page.close().catch(() => {});
      await browser.close();
      backend.stop();
    }
  }, 60000);

  test("a per-pool keep clause dims the right die in the right pool (`1d20 + 3d6kh2`)", async () => {
    await ensureBuilt();
    const backend = await bootBackend(seedStore());
    const browser: Browser = await chromium.launch({
      executablePath: chrome as string,
      headless: true,
      args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
    });
    let page: Page | null = null;
    try {
      page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      await loginAsGm(page, backend.url);
      // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await page.locator(".shell-comms .comms").waitFor({ timeout: 15000 });

      await roll(page, "1d20 + 3d6kh2", 1);
      const card = await readLatestCard(page);

      expect(card.notation).toBe("1d20+3d6kh2");
      expect(card.pools).toHaveLength(2);
      // The keep clause belongs to the SECOND pool only: its d20 sibling keeps its single die, and
      // exactly one of the three d6 faces is struck. A flatten that re-indexed `kept` across pools
      // would dim the d20 (flat index 0's flag) instead.
      expect(card.pools[0]!.dropped).toEqual([false]);
      expect(card.pools[1]!.dropped.filter((d) => d)).toHaveLength(1);

      // The dropped d6 is the LOWEST of its own pool (keep-highest 2 of 3), and the total counts
      // only the kept faces — the d20 plus the two surviving d6s.
      const pool = card.pools[1]!;
      const droppedFace = pool.faces[pool.dropped.indexOf(true)]!;
      for (const [i, face] of pool.faces.entries()) if (!pool.dropped[i]) expect(face).toBeGreaterThanOrEqual(droppedFace);
      const keptSum = card.pools.flatMap((p) => p.faces.filter((_, i) => !p.dropped[i])).reduce((a, b) => a + b, 0);
      expect(card.total).toBe(keptSum);

      await page.close();
      page = null;
    } finally {
      if (page && !page.isClosed()) await page.close().catch(() => {});
      await browser.close();
      backend.stop();
    }
  }, 60000);
});
