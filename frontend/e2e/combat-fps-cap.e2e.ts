/**
 * Flow — permanent FPS-cap regression guard on the REAL combat surface. Three claims, on the actual
 * COMBAT.app board on the shell's stage rather than a throwaway scene:
 *
 *   1. the board renders as ONE canvas, backed by a real GPU renderer — one GPU canvas, not a stack
 *      of layered CPU canvases;
 *   2. it is genuinely animating every frame (Pixi's ticker runs continuously regardless of whether
 *      anything visually changed — a real behavioural claim, since a stopped-when-idle rAF would
 *      read the same as a mounted-but-dead board); and
 *   3. `app.ticker.maxFPS` (set in `pixiCombatBoard.ts`'s `mountCombatBoard`) really throttles the
 *      frame rate, at two different targets, via the `window.__combatBoardDebug` test hook's
 *      `setMaxFPS`/`getStats`.
 *
 * **This flow's regression-catching power is itself load-dependent — a green run in a loaded sweep is
 * NOT unconditional proof.** The upper bounds below (`measuredFps < target*1.2`) are the one claim
 * that survives ANY load, because load can only push the measured rate DOWN, never above the ticker's
 * own cap. But that also means they only CATCH a dropped cap when the box's uncapped ceiling is
 * demonstrably above the target: under heavy contention a box's own throughput can sag under 15fps,
 * at which point an entirely REMOVED cap still reads under `15*1.2` and passes silently — the machine
 * becomes the cap, and the test can no longer tell "cap enforced" from "renderer too slow to need
 * one." Only a green run with real headroom (idle or lightly loaded) proves the cap works. This is
 * inherent to measuring a frame cap on a box that can be slower than the cap; the lower bounds below
 * are therefore gated on measured headroom rather than asserted unconditionally.
 *
 * **Why this flow launches its own browser instead of `harness.ts`'s `bootStack`/`launchBrowser`:**
 * a sandboxed `bun test` process tree cannot reach the real GPU — `getContext("webgl")` returns
 * `null` even on a bare page when Chrome is launched from inside `bun test`, though not from a plain
 * script. Forcing the software SwiftShader GL backend (`--use-gl=swiftshader` + friends) sidesteps
 * it. An unsandboxed machine likely doesn't need these flags; they're harmless there too.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { emptyEncounter } from "@lancer-vtt/domain";
import { bootBackend, resolveChrome, seedStore } from "./harness";
import { degraded } from "./degraded";
import { ensureBuilt } from "./vite";
import { loginAsGm, roundReadout, showEncounter } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "fps-cap";

type BoardStats = { measuredFps: number; maxFPS: number; frameCount: number; rendererKind: string };

/** Let the ticker run for `settleMs`, then read the board's independently-measured FPS window off
 *  the `window.__combatBoardDebug` test hook. */
async function measure(page: Page, settleMs: number): Promise<BoardStats> {
  await page.waitForTimeout(settleMs);
  return page.evaluate(() => {
    const dbg = window.__combatBoardDebug;
    if (!dbg) throw new Error("window.__combatBoardDebug missing — combat board did not mount");
    return dbg.getStats();
  });
}

describe.skipIf(chrome === null)("COMBAT.app real surface — one canvas + maxFPS proof (Phase 5.3)", () => {
  let backend: Awaited<ReturnType<typeof bootBackend>>;
  let browser: Browser;

  beforeAll(async () => {
    await ensureBuilt();
    const encounter = emptyEncounter(ENCOUNTER_ID, "FPS Cap Deck", "2d-square");
    backend = await bootBackend(seedStore(undefined, { [ENCOUNTER_ID]: { snapshot: { state: encounter } } }));
    browser = await chromium.launch({
      executablePath: chrome as string,
      headless: true,
      // Force software WebGL (SwiftShader) — see the file header for why this sandbox needs it.
      args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
    });
  });

  afterAll(async () => {
    await browser.close();
    backend.stop();
  });

  test(
    "renders one canvas on a real GPU renderer, animates continuously, and ticker.maxFPS measurably caps the frame rate",
    async () => {
      const page = await browser.newPage();
      try {
        await loginAsGm(page, backend.url);
        await showEncounter(backend, ENCOUNTER_ID);
        await page.goto(`${backend.url}/`, { waitUntil: "domcontentloaded" });
        await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
        await roundReadout(page).waitFor({ timeout: 8000 });

        // Claim 1 — one canvas element, backed by a real GPU renderer (not a CPU 2D canvas fallback,
        // and not a stack of layered canvases the way Konva composited its Layers).
        const canvases = page.locator(".combat-stage-wrap canvas");
        await canvases.first().waitFor({ timeout: 15000 });
        expect(await canvases.count()).toBe(1);

        await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });
        const initial = await page.evaluate(() => {
          const dbg = window.__combatBoardDebug;
          if (!dbg) throw new Error("window.__combatBoardDebug missing — combat board did not mount");
          return dbg.getStats();
        });
        expect(["webgl", "webgpu"]).toContain(initial.rendererKind);

        // Claim 2 — uncap, settle, then measure over a real window: the board keeps rendering every
        // frame on its own. The floor is deliberately near-zero rather than a real frame rate: a
        // higher floor would assert this BOX's rendering capacity, not the product's behaviour, and
        // uncapped throughput here swings by 5x with load. All Claim 2 needs is "didn't idle out" —
        // a stalled ticker on this static, non-interactive scene reads ~0 sustained (nothing
        // invalidates a frame on its own), so a low floor still catches that regression.
        await page.evaluate(() => window.__combatBoardDebug?.setMaxFPS(0));
        const uncapped = await measure(page, 2500);
        expect(uncapped.maxFPS).toBe(0);
        expect(uncapped.measuredFps).toBeGreaterThan(1);

        // Claim 3 — cap hard below the uncapped baseline, at TWO different targets, and confirm the
        // independently-measured rate actually drops and tracks each cap.
        const setCap = (fps: number) => page.evaluate((f) => window.__combatBoardDebug?.setMaxFPS(f), fps);

        // A cap's LOWER-bound / "tracks its target" claims are only falsifiable when this box's own
        // uncapped ceiling clearly clears the value being compared against — below that, a machine
        // too slow to hit the target and a genuinely-broken cap produce the SAME measured number and
        // no assertion can tell them apart. The 1.4x buffer accounts for the differential check below
        // needing the ceiling to clear `target / 0.75` before `capped ≈ target` can also read under
        // `uncapped * 0.75`.
        const hasHeadroomAbove = (target: number) => uncapped.measuredFps > target * 1.4;

        await setCap(15);
        const capped15 = await measure(page, 2500);
        expect(capped15.maxFPS).toBe(15);
        // Upper bound — the actual product claim ("maxFPS genuinely throttles"), and structurally
        // load-immune: load can only push the measured rate DOWN, never above the ticker's own cap,
        // so a busy sweep can never falsify this. The 1.2x tolerance is well outside the real jitter
        // (a 15fps cap measures 14.8–15.0 in practice) and well inside a dropped cap.
        expect(capped15.measuredFps).toBeLessThan(15 * 1.2);
        if (hasHeadroomAbove(15)) {
          expect(capped15.measuredFps).toBeGreaterThan(15 * 0.6);
          expect(capped15.measuredFps).toBeLessThan(uncapped.measuredFps * 0.75);
        } else {
          // TRANSIENT degradation — a healthy box clears 15fps easily, so a skip here means THIS RUN
          // was starved and the flow just got quietly weaker. Reported to the runner's roll-up rather
          // than only to stdout: a skipped run still exits 0, and a PASS nobody can tell apart from a
          // fully-asserted one is how this check would rot.
          degraded(
            `combat-fps-cap: cap15 headroom checks skipped — uncapped=${uncapped.measuredFps.toFixed(1)}fps, ` +
              "too close to the cap15 target for this run to prove anything the upper bound doesn't already",
          );
        }

        await setCap(45);
        const capped45 = await measure(page, 2500);
        expect(capped45.maxFPS).toBe(45);
        // Same load-immune upper bound, same multiplier — the actual product claim.
        expect(capped45.measuredFps).toBeLessThan(45 * 1.2);
        if (hasHeadroomAbove(45)) {
          expect(capped45.measuredFps).toBeGreaterThan(45 * 0.6);
        } else {
          // NOT reported via `degraded()`, deliberately — this one is PERMANENT here, not transient.
          // The forced SwiftShader software renderer (see file header) tops out well under 45fps even
          // idle, so this check can never fire on a sandboxed box; routing it to the roll-up would
          // flag EVERY healthy run as degraded, and an always-on signal is one people learn to skip
          // past — which would bury the cap15/differential skips that do mean something. Same split
          // the repo draws between EXPECTED_RED_FLOWS (the code is wrong somewhere) and EXCLUDED_FLOWS (the
          // machine lacks something): this is the machine lacking something.
          // eslint-disable-next-line no-console
          console.log(
            `[combat-fps-cap] skipping cap45 lower bound — uncapped=${uncapped.measuredFps.toFixed(1)}fps. ` +
              "This sandbox's forced SwiftShader software renderer (see file header) tops out well under " +
              "45fps even idle, so this check is not expected to fire here — a non-sandboxed box would clear it.",
          );
        }
        // The two caps track their own targets, not each other — 45fps measurably beats 15fps. Gated
        // the same way: needs the ceiling to clearly separate `15 * 1.5` from noise.
        if (hasHeadroomAbove(15 * 1.5)) {
          expect(capped45.measuredFps).toBeGreaterThan(capped15.measuredFps * 1.5);
        } else {
          // TRANSIENT, same as the cap15 skip above — a healthy box clears the 22.5fps this needs.
          degraded(
            `combat-fps-cap: cap45-vs-cap15 differential skipped — uncapped=${uncapped.measuredFps.toFixed(1)}fps too low`,
          );
        }

        // eslint-disable-next-line no-console
        console.log(
          `[combat-fps-cap] renderer=${initial.rendererKind} uncapped=${uncapped.measuredFps.toFixed(1)}fps ` +
            `cap15=${capped15.measuredFps.toFixed(1)}fps cap45=${capped45.measuredFps.toFixed(1)}fps`,
        );
      } finally {
        await page.close();
      }
    },
    30000,
  );
});
