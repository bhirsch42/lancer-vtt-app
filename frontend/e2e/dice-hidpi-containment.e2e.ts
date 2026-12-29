/**
 * Flow — the **dice overlay's on-screen containment on a HiDPI display**.
 *
 * The invariant under test: the dice canvas's CSS layout box (`getBoundingClientRect()`) must
 * exactly equal the real viewport (`window.innerWidth`/`innerHeight`). If it doesn't, world-space
 * positions inside the camera frustum render at canvas pixels the real window never shows, however
 * correct the physics containment is. The trap: `.lvtt-dice-canvas` carries no explicit CSS
 * width/height (only `position:fixed; inset:0`), and a `<canvas>` with no CSS size falls back to
 * its **intrinsic** size — the drawing-buffer dimensions, already multiplied by `devicePixelRatio`.
 * So `renderer.setSize(w, h, false)` (`updateStyle=false`, which skips `canvas.style.*`) makes the
 * layout box `devicePixelRatio`× the viewport, anchored top-left, and most of the arena falls
 * outside the window on any Retina display.
 *
 * This is a pure DOM/CSS-layout property, so it needs a real browser: the headless cannon-es proof
 * (`diceContainment.test.ts`) never touches a `<canvas>` or `getBoundingClientRect` and stays green
 * through the defect.
 *
 * Drives a REAL ad-hoc `/roll` typed into COMMS.app's chat input (no dev console hook — the
 * production build doesn't install one) through the authoritative path (`chat_post` → server-rolled
 * `RollFeedEntry` → `DiceFeedSubscriber` → `DiceStage.throwSpecs`), at `deviceScaleFactor: 2`
 * across two viewport aspect ratios.
 *
 * **Launches its own browser with forced software WebGL (SwiftShader)**, same as
 * `combat-fps-cap.e2e.ts`: without `--use-gl=swiftshader` + friends, `getContext("webgl")` returns
 * `null` in a sandboxed `bun test` process tree, and `DiceStage`'s `THREE.WebGLRenderer` needs a
 * real WebGL context to mount at all. The flags are harmless on an unsandboxed machine.
 */
import { describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { bootBackend, resolveChrome, seedStore } from "./harness";
import { ensureBuilt } from "./vite";
import { loginAsGm } from "./steps";

const chrome = resolveChrome();

describe.skipIf(chrome === null)("dice overlay canvas stays exactly viewport-sized on a HiDPI display (FU1)", () => {
  describe.each([
    ["landscape", { width: 1600, height: 900 }],
    ["portrait", { width: 900, height: 1400 }],
  ] as const)("at a %s HiDPI (deviceScaleFactor: 2) viewport", (_label, viewport) => {
    test("the dice canvas's CSS box exactly matches the real viewport after a real /roll pool", async () => {
      await ensureBuilt();
      const backend = await bootBackend(seedStore());
      const browser: Browser = await chromium.launch({
        executablePath: chrome as string,
        headless: true,
        // Force software WebGL (SwiftShader) — see the file header for why this sandbox needs it.
        args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
      });
      let page: Page | null = null;
      try {
        page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
        // GM login always lands on the desktop directly (no pilot-picker detour), and COMMS.app
        // is reachable identically for GM/player — either is a real chat surface, GM is simplest.
        await loginAsGm(page, backend.url);

        // Open COMMS.app (the real chat surface) and fire a genuine ad-hoc `/roll` — a big pool
        // (12d6) so the arena is well-populated, exactly the "mostly end up off screen" case.
        // COMMS is the shell's always-on right column (`decisions/0203`); nothing to open.
    await page.locator(".shell-comms .comms").waitFor({ timeout: 15000 });
        const input = page.getByLabel("Chat message");
        await input.waitFor({ state: "visible", timeout: 10000 });
        await input.fill("/roll 12d6");
        await input.press("Enter");

        // The overlay mounts a canvas on the first throw (dynamic-imported DiceStage) and the
        // WebGL renderer paints on the next animation frame after that.
        const canvas = page.locator(".lvtt-dice-canvas");
        await canvas.waitFor({ state: "visible", timeout: 10000 });
        await page.waitForFunction(
          () => {
            const c = document.querySelector(".lvtt-dice-canvas") as HTMLCanvasElement | null;
            return c !== null && c.width > 300; // past the browser's pre-mount default (300×150)
          },
          { timeout: 10000 },
        );

        const { innerWidth, innerHeight, rectWidth, rectHeight } = await page.evaluate(() => {
          const c = document.querySelector(".lvtt-dice-canvas") as HTMLCanvasElement | null;
          const r = c!.getBoundingClientRect();
          return { innerWidth: window.innerWidth, innerHeight: window.innerHeight, rectWidth: r.width, rectHeight: r.height };
        });

        // The containment invariant: the canvas's CSS layout box must be exactly the real viewport,
        // not `devicePixelRatio`× it — otherwise most of the rendered arena falls outside the window.
        expect(rectWidth).toBe(innerWidth);
        expect(rectHeight).toBe(innerHeight);

        await page.close();
        page = null;
      } finally {
        if (page && !page.isClosed()) await page.close().catch(() => {});
        await browser.close();
        backend.stop();
      }
    }, 45000);
  });
});
