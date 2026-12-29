/**
 * Flow — the dice GPU stage is created and shader-warmed **at boot**, then held for the whole
 * session, so no roll pays for a WebGL context creation or a three.js shader compile (both
 * synchronous main-thread work) in the click path of someone's turn.
 *
 * What this flow proves, in a real Chrome:
 *   1. **Before any roll has happened**, `window.__diceStageDebug` reports a live stage with a
 *      non-empty three.js program cache. A program cannot be compiled without a context, so one
 *      read covers both claims: context created at boot, shaders compiled at boot.
 *   2. The dice canvas is mounted from the start and CSS-hidden while idle. The canvas has to be
 *      permanent: a `WebGLRenderer` binds to its canvas at construction and can't be handed another.
 *   3. **Two real rolls, with a full settle between them, add zero rebuilds and zero programs** —
 *      `builds` stays at 1 and `programCount` doesn't move.
 *
 * **Why this flow launches its own SwiftShader browser** instead of `harness.ts`'s `bootStack`
 * (same as `combat-fps-cap.e2e.ts` and `dice-hidpi-containment.e2e.ts`): Chrome launched from
 * inside a `bun test` process in a sandbox cannot reach the GPU **at all** — `getContext` returns
 * `null` for both `webgl` and `webgl2` under every attribute configuration. Under
 * `--use-gl=swiftshader` a context is available every time, including on the live combat board
 * while Pixi already holds a working `webgl` renderer. So dice-context failures here are never a
 * per-page context **limit** and never about acquisition order between Pixi and three.js — they
 * are a property of the launch flags.
 *
 * **What this flow does NOT prove:** the wall-clock saving. SwiftShader compiles shaders on the CPU
 * with a completely different cost profile from a real GPU driver, so "how many milliseconds did
 * the first roll stop blocking for" is not measurable here. The structural claims above are
 * three.js- and DOM-level, not driver-level, so they do transfer.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { bootBackend, resolveChrome, seedStore, waitFor } from "./harness";
import { ensureBuilt } from "./vite";
import { loginAsGm } from "./steps";

const chrome = resolveChrome();

type DiceDebug = { stageReady: boolean; builds: number; programs: number };

/** Read the overlay's diagnostic seam (`DiceOverlay.tsx`'s `window.__diceStageDebug`). */
async function readDebug(page: Page): Promise<DiceDebug> {
  return page.evaluate(() => {
    const dbg = window.__diceStageDebug;
    if (!dbg) throw new Error("window.__diceStageDebug missing — DiceOverlay never ran its build effect");
    return { stageReady: dbg.stageReady, builds: dbg.builds, programs: dbg.programCount() };
  });
}

/** True while the canvas is idle-hidden (`.lvtt-dice-idle`, DiceOverlay.css). */
async function canvasIdle(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const c = document.querySelector(".lvtt-dice-canvas");
    if (c === null) throw new Error(".lvtt-dice-canvas is not mounted — the canvas is supposed to be permanent");
    return c.classList.contains("lvtt-dice-idle");
  });
}

/** Fire a real ad-hoc `/roll` through COMMS.app's own composer, the way a player would. */
async function rollInComms(page: Page, notation: string): Promise<void> {
  const input = page.getByLabel("Chat message");
  await input.fill(notation);
  await input.press("Enter");
}

describe.skipIf(chrome === null)("the dice stage is warmed at boot and held for the session (Phase 2)", () => {
  let backend: Awaited<ReturnType<typeof bootBackend>>;
  let browser: Browser;

  beforeAll(async () => {
    await ensureBuilt();
    backend = await bootBackend(seedStore());
    browser = await chromium.launch({
      executablePath: chrome as string,
      headless: true,
      // Force software WebGL (SwiftShader) — see the file header for why this sandbox needs it.
      args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
    });
  }, 180000);

  // Closing a SwiftShader Chrome can outlast bun's 5s default hook bound on a loaded box.
  afterAll(async () => {
    await browser?.close();
    backend?.stop();
  }, 30000);

  test("context + shaders land at boot, and two rolls later the stage has still only been built once", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await loginAsGm(page, backend.url);

      // ---- Claim 1: warmed BEFORE anything has been rolled. Nothing between the login and this
      // read fires a throw, so a non-empty program cache here can only have come from boot.
      await page.waitForFunction(() => window.__diceStageDebug !== undefined, { timeout: 20000 });
      const atBoot = await readDebug(page);
      console.log("[dice-boot-warmup] at boot:", JSON.stringify(atBoot));
      expect(atBoot.stageReady).toBe(true);
      expect(atBoot.builds).toBe(1);
      // A compiled program implies an acquired context — three.js cannot compile without one.
      expect(atBoot.programs).toBeGreaterThan(0);

      // ---- Claim 2: the canvas is permanent, and hidden while nothing is rolling.
      expect(await canvasIdle(page)).toBe(true);

      // ---- Claim 3: two real rolls, a full settle between them, no rebuild and no recompile.
      // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await page.locator(".shell-comms .comms").waitFor({ timeout: 15000 });
      await page.getByLabel("Chat message").waitFor({ state: "visible", timeout: 15000 });

      const perRoll: DiceDebug[] = [];
      for (const notation of ["/roll 3d6", "/roll 2d20"]) {
        await rollInComms(page, notation);
        // The dice are actually on the table: the canvas un-hides only from `dispatchToStage`,
        // which runs after the authoritative roll has come back over the websocket and been
        // handed to the stage. This is the positive event that makes the reads below meaningful.
        await waitFor(async () => !(await canvasIdle(page)), `${notation} to put dice on the dice canvas`);
        // …and settles: `onIdle` re-hides it once the last die has lingered out and the loop
        // stopped. This is the moment a dispose-on-idle lifecycle would have torn the stage down,
        // which is the per-roll cost the next iteration's reads check for.
        await waitFor(async () => await canvasIdle(page), `${notation}'s dice to settle and the loop to idle out`, {
          timeoutMs: 20000,
        });
        perRoll.push(await readDebug(page));
      }
      console.log("[dice-boot-warmup] after each roll:", JSON.stringify(perRoll));

      for (const after of perRoll) {
        expect(after.stageReady).toBe(true);
        // Still the boot stage. A rebuild-per-roll lifecycle would read 2, then 3.
        expect(after.builds).toBe(1);
        // …and no shader program was compiled that boot hadn't already compiled.
        expect(after.programs).toBe(atBoot.programs);
      }
    } finally {
      if (!page.isClosed()) await page.close().catch(() => {});
    }
  }, 90000);
});
