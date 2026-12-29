/**
 * The backdrop planet's play/pause (`backdrop-play-pause` Phase 2): in pause, the default, the planet
 * comes up alive, settles, and stops requesting animation frames altogether; a drag wakes the loop
 * and, once released, it settles and stops again; in play it keeps spinning, drawn at the idle cap.
 *
 * The default harness Chrome has no WebGL (`agents/memories/e2e-validation.md`), so this flow
 * launches its own Chrome with WebGL, without the harness's reduced-motion emulation (reduced motion
 * is still mode, with no loop to pause). On macOS that is the real GPU through ANGLE Metal, which
 * headless Chrome grants. Elsewhere it is SwiftShader, as `dice-hidpi-containment` launches it, at a
 * viewport small enough to animate on a quiet box (~30fps at 900x506) — but SwiftShader is CPU-bound,
 * and on a loaded box (measured at load 15: 1-3fps) the stage trips its degraded still mode, where
 * there is no loop to pause. That case is reported with `degraded()` rather than passed silently.
 * Aubade's wind (`aubade-backdrop`) runs on the same clock, so its planet settles and stops too.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import type { BackdropDebug } from "../src/routes/home/shell/backdrop/PlanetStage";
import { degraded } from "./degraded";
import { bootBackend, resolveChrome, seedStore, waitFor } from "./harness";
import { seedRoster } from "./seed";
import { loginAsGm } from "./steps";
import { ensureBuilt } from "./vite";

const chrome = resolveChrome();
const SEED_TEXT = readFileSync(join(import.meta.dir, "../../codex/session-one.codex.json"), "utf8");
/** Small enough for SwiftShader to animate on a quiet box, wide enough for the shell to put the planet on screen. */
const VIEWPORT = { width: 900, height: 506 };

const debug = (page: Page) => page.evaluate(() => window.__backdropDebug ?? null) as Promise<BackdropDebug | null>;

/** Wait until the loop has stopped, then prove it stays stopped: no animation-frame callbacks at all. */
async function expectSettled(page: Page) {
  await page
    .waitForFunction(() => window.__backdropDebug?.running === false && window.__backdropDebug.phase === "rest", null, { timeout: 30000 })
    .catch(async (e: Error) => {
      throw new Error(`the planet never settled: ${JSON.stringify(await debug(page))}`, { cause: e });
    });
  const before = (await debug(page))!;
  await page.waitForTimeout(500);
  const after = (await debug(page))!;
  expect(after.degraded).toBe(false);
  expect(after.timeScale).toBe(0);
  expect(after.ticks).toBe(before.ticks);
  expect(after.frames).toBe(before.frames);
}

describe.skipIf(chrome === null)("backdrop play/pause (backdrop-play-pause Phase 2)", () => {
  let backend: Awaited<ReturnType<typeof bootBackend>>;
  let browser: Browser;

  beforeAll(async () => {
    await ensureBuilt();
    backend = await bootBackend(seedStore(seedRoster(), undefined, { codex: SEED_TEXT }));
    browser = await chromium.launch({
      executablePath: chrome as string,
      headless: true,
      args:
        process.platform === "darwin"
          ? ["--enable-gpu", "--use-angle=metal", "--ignore-gpu-blocklist"]
          : ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
    });
  }, 180000);

  afterAll(async () => {
    await browser?.close();
    backend?.stop();
  }, 30000);

  test("pause settles and stops drawing; a drag wakes it and it settles again; play keeps spinning", async () => {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await loginAsGm(page, backend.url);
    await page.goto(`${backend.url}/codex/rolodex/verdigris`);
    const pin = page.locator(".rlx-band-backdrop");
    await pin.filter({ hasText: "SET AS BACKDROP" }).waitFor({ timeout: 15000 });
    await pin.click();
    await waitFor(() => backend.world.game.state.backdrop === "verdigris", "server holds the backdrop");

    // Pause is the default: the planet comes up alive, then settles and stops.
    await page.goto(`${backend.url}/`);
    await page.waitForFunction(() => window.__backdropDebug?.running === true, null, { timeout: 15000 });
    expect((await debug(page))!.mode).toBe("pause");
    const control = page.locator(".nb-motion");
    expect(await control.getAttribute("aria-label")).toBe("Play planet motion");
    await page.waitForFunction(() => window.__backdropDebug?.phase === "rest" || window.__backdropDebug?.degraded === true, null, { timeout: 30000 });
    if ((await debug(page))!.degraded) {
      degraded("the WebGL renderer was too slow to animate (degraded still mode), so pause, wake and the idle cap went unchecked");
      await page.close();
      return;
    }
    await expectSettled(page);

    // A drag wakes it at once; released, it settles and stops again.
    const rested = (await debug(page))!;
    // A point on the planet that reaches the canvas: at this size the strip and COMMS cover part of it.
    const at = await page.evaluate(({ cx, cy, r }) => {
      for (let dy = -0.6; dy <= 0.6; dy += 0.1) {
        for (let dx = -0.6; dx <= 0.6; dx += 0.1) {
          const p = { x: Math.round(cx + dx * r), y: Math.round(cy + dy * r) };
          if (document.elementFromPoint(p.x, p.y)?.closest(".nb-canvas")) return p;
        }
      }
      return null;
    }, rested.frame);
    if (at === null) throw new Error(`no point on the planet reaches the canvas: ${JSON.stringify(rested.frame)}`);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.waitForFunction(() => window.__backdropDebug?.running === true && window.__backdropDebug.phase === "drag", null, { timeout: 5000 });
    for (let i = 1; i <= 6; i++) await page.mouse.move(at.x + i * 8, at.y + i * 3);
    await page.mouse.up();
    const dragged = (await debug(page))!;
    expect(dragged.yaw).not.toBe(rested.yaw);
    await expectSettled(page);

    // Play wakes it and it keeps spinning at the idle cap; the choice survives a reload.
    await control.click();
    expect(await control.getAttribute("aria-label")).toBe("Pause planet motion");
    await page.waitForFunction(() => window.__backdropDebug?.running === true && window.__backdropDebug.phase === "spin", null, { timeout: 10000 });
    await page.reload();
    await page.waitForFunction(() => window.__backdropDebug?.phase === "spin", null, { timeout: 15000 });
    const a = (await debug(page))!;
    await page.waitForTimeout(2000);
    const b = (await debug(page))!;
    expect(b.mode).toBe("play");
    expect(b.running).toBe(true);
    expect(b.degraded).toBe(false);
    expect(b.yaw).toBeGreaterThan(a.yaw);
    // Drawn at the idle cap (30 fps), while animation frames keep arriving at the display rate.
    const drawn = (b.frames - a.frames) / 2;
    expect(drawn).toBeGreaterThan(15);
    expect(drawn).toBeLessThan(34);
    expect(b.ticks - a.ticks).toBeGreaterThan(b.frames - a.frames);

    // Back to pause: it glides to a stop from the spin.
    await control.click();
    await expectSettled(page);
    await page.close();
  }, 120000);

  test("Aubade, tail and all, comes up alive and settles to a stop in pause", async () => {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await loginAsGm(page, backend.url);
    await page.goto(`${backend.url}/codex/rolodex/aubade`);
    const pin = page.locator(".rlx-band-backdrop");
    await pin.filter({ hasText: "SET AS BACKDROP" }).click();
    await waitFor(() => backend.world.game.state.backdrop === "aubade", "server holds the backdrop");
    await page.goto(`${backend.url}/`);
    await page.locator('.nb[data-planet="aubade"]').waitFor({ timeout: 15000 });
    await page.waitForFunction(() => window.__backdropDebug?.running === true, null, { timeout: 15000 });
    await page.waitForFunction(() => window.__backdropDebug?.phase === "rest" || window.__backdropDebug?.degraded === true, null, { timeout: 30000 });
    if ((await debug(page))!.degraded) {
      degraded("the WebGL renderer was too slow to animate Aubade (degraded still mode), so its settle went unchecked");
      await page.close();
      return;
    }
    await expectSettled(page);
    await page.close();
  }, 120000);
});
