/**
 * Flow — the combat board stays sharp when zoomed (`projects/crisp-zoom.md`). Two causes of blur were
 * fixed, and each has a claim here, at device scale factor 1 and 2:
 *
 *   1. The canvas renders at device resolution: `getRenderResolution()` reports a renderer resolution
 *      of `min(dpr, 2)` and a backing store of `css × resolution`. Before, every display got a 1×
 *      canvas and a retina browser upscaled it.
 *   2. Board text re-rasterizes at the settled zoom: after wheeling to zoom 4 and letting the view
 *      settle, every board `Text` reads `resolution === dpr × 4`, at zoom 2 `dpr × 2`, and at zoom 1
 *      `dpr`. Before, text was rasterized once at the renderer resolution and magnified up to 4×.
 *
 * A third case changes the device scale factor under a mounted board, which is what dragging the
 * window to another monitor does, and checks the renderer and the text follow it.
 *
 * The fourth case is a measurement, not a claim: on a 132×78 board it reads how long the render
 * that re-rasterizes every text at zoom 4 takes, and the frame rate at zoom 1 and 4. SwiftShader is
 * CPU-bound, so its numbers show direction only; the real-GPU budgets are recorded in the tracker.
 * It costs ~30 s under load and runs only with `E2E_MEASURE=1`
 * (`E2E_MEASURE=1 bun run e2e combat-crisp-zoom`); the default sweep skips it.
 *
 * Launches its own SwiftShader Chrome, as `combat-fps-cap.e2e.ts` does: the default harness browser
 * has no WebGL and falls back to Pixi's Canvas2D renderer, which draws magnified text differently.
 *
 * Screenshots: `crisp-dpr{1,2}-z{1,2,4}.png` (the board) and `crisp-dpr{1,2}-z4-token.png` (a 400×260
 * CSS crop centred on the Everest token, framed like the research baselines).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, customTerrainCell, emptyEncounter, squareCell, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { deployMech } from "../src/lib/encounter/deploy";
import { bootBackend, resolveChrome, seedStore } from "./harness";
import { ensureBuilt } from "./vite";
import { loginAsGm, roundReadout, type SceneStack, showEncounter } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const SMALL = "crisp";
const LARGE = "crisp-large";
const SHOT_DIR = shotDir();
// Small enough to cut SwiftShader's per-frame cost, large enough that the 12×12 board fits at zoom 1.
const VIEWPORT = { width: 1024, height: 640 };

function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Everest One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "gm",
  };
}

/** A board with every text-bearing layer: the ruler, a room label, and a token with art and a name
 *  label, plus terrain and a wall under them. The Everest sits at (5,5) as in the research probe. */
function seeded(id: string, name: string, size: { width: number; height: number }): EncounterState {
  let s = emptyEncounter(id, name, "2d-square");
  // `resize_grid` caps a side at 64; a mapgen board is larger, so the extent is set directly.
  s = { ...s, gridWidth: size.width, gridHeight: size.height };
  for (const [x, y, terrain] of [
    [5, 6, { dangerous: true }],
    [6, 6, { cover: "hard" as const }],
    [4, 4, { blocksMovement: true, blocksSight: true }],
  ] as const) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(x, y), terrain: customTerrainCell(terrain) })).state;
  }
  s = unwrap(applyEncounter(s, { type: "set_edge", actorId: "gm", a: squareCell(6, 4), b: squareCell(7, 4), edge: { blocksMovement: true, blocksSight: true } })).state;
  s = unwrap(applyEncounter(s, { type: "set_room", actorId: "gm", room: { id: "r1", name: "ROOM 1", rects: [{ x: 8, y: 0, w: 3, h: 2 }] } })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium: loadCoreCompendium(), combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "c1", to: { grid: "square", x: 5, y: 5 } })).state;
  return s;
}

type Raster = { scale: number; level: number; lastMs: number; resolutions: Record<string, number> };

const readRaster = (page: Page): Promise<Raster> => page.evaluate(() => window.__combatBoardDebug!.getTextRaster());
const readResolution = (page: Page) => page.evaluate(() => window.__combatBoardDebug!.getRenderResolution());

async function openBoard(page: Page, backend: { url: string } & Pick<SceneStack, "world">, board: { id: string; title: string }): Promise<void> {
  const { id } = board;
  await loginAsGm(page, backend.url);
  await showEncounter(backend, id);
  await page.goto(`${backend.url}/`, { waitUntil: "domcontentloaded" });
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
  await roundReadout(page).waitFor({ timeout: 8000 });
  await page.waitForFunction(() => window.__combatBoardDebug?.getTokenArt().c1?.loaded === true, undefined, { timeout: 15000 });
  const { rendererKind } = await page.evaluate(() => window.__combatBoardDebug!.getStats());
  expect(rendererKind).toBe("webgl");
}

/** The Everest's centre in page coordinates. */
async function tokenPagePoint(page: Page): Promise<{ x: number; y: number }> {
  const box = (await page.locator(".combat-stage-wrap canvas").boundingBox())!;
  const pos = (await page.evaluate(() => window.__combatBoardDebug!.getTokenScreenPos("c1")))!;
  // `getTokenScreenPos` is the token container's top-left; a size-1 token is one 40 px cell.
  const scale = (await readRaster(page)).scale;
  return { x: box.x + pos.x + 20 * scale, y: box.y + pos.y + 20 * scale };
}

/** Wheel over the Everest until the view settles at `level`, then wait out the re-rasterizing
 *  render. `ticks` negative zooms in.
 *
 *  The ticks are `WheelEvent`s dispatched on the canvas from inside the page, into the stage's own
 *  wheel listener. Each waits until the token's screen position moves, i.e. the view reached the
 *  board, since the handler zooms from the view React last rendered and a tick sent before then is lost;
 *  a tick at the zoom cap moves nothing and waits out its 1 s bound. Playwright's `mouse.wheel`
 *  waits for a rendered frame per tick, and a SwiftShader frame costs 0.3–1 s under load; the
 *  claims are about the settled view, not the input path, so the frames bought nothing. */
async function zoomTo(page: Page, ticks: number, level: number): Promise<Raster> {
  // Over the Everest when it is on screen, else the canvas centre (a large board opens at zoom 1
  // with the token off to one side).
  const box = (await page.locator(".combat-stage-wrap canvas").boundingBox())!;
  const token = await tokenPagePoint(page);
  const onCanvas = token.x > box.x && token.x < box.x + box.width && token.y > box.y && token.y < box.y + box.height;
  const at = onCanvas ? token : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(
    async ({ at, ticks }) => {
      const canvas = document.querySelector(".combat-stage-wrap canvas")!;
      const debug = window.__combatBoardDebug!;
      const pos = () => JSON.stringify(debug.getTokenScreenPos("c1"));
      // At 1 fps the SwiftShader frames stop holding the main thread, so React re-renders each tick
      // at once. Restored before the settle, so the re-rasterizing render runs at the normal rate.
      const fps = debug.getMaxFPS();
      debug.setMaxFPS(1);
      for (let i = 0; i < Math.abs(ticks); i++) {
        const before = pos();
        canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: Math.sign(ticks) * 100, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
        const until = performance.now() + 1000;
        while (pos() === before && performance.now() < until) await new Promise((r) => setTimeout(r, 0));
      }
      debug.setMaxFPS(fps);
    },
    { at, ticks },
  );
  await page
    .waitForFunction((want) => window.__combatBoardDebug!.getTextRaster().level === want, level, { timeout: 5000 })
    .catch(async (e) => {
      throw new Error(`zoomTo level ${level}: raster ${JSON.stringify(await readRaster(page))}, pointer ${JSON.stringify(at)}, canvas ${JSON.stringify(await page.locator(".combat-stage-wrap canvas").boundingBox())}: ${e}`);
    });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return readRaster(page);
}

async function tokenCrop(page: Page, path: string): Promise<void> {
  const at = await tokenPagePoint(page);
  await page.screenshot({ path, clip: { x: at.x - 200, y: at.y - 130, width: 400, height: 260 } });
}

describe.skipIf(chrome === null)("COMBAT.app board stays sharp at zoom (crisp-zoom)", () => {
  let backend: Awaited<ReturnType<typeof bootBackend>>;
  let browser: Browser;

  beforeAll(async () => {
    await ensureBuilt();
    backend = await bootBackend(
      seedStore(undefined, {
        [SMALL]: { snapshot: { state: seeded(SMALL, "Crisp Deck", { width: 12, height: 12 }) } },
        [LARGE]: { snapshot: { state: seeded(LARGE, "Crisp Expanse", { width: 132, height: 78 }) } },
      }),
    );
    browser = await chromium.launch({
      executablePath: chrome as string,
      headless: true,
      args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
    });
  });

  afterAll(async () => {
    await browser?.close();
    backend?.stop();
  });

  for (const dpr of [1, 2]) {
    test(`at device scale ${dpr}: the canvas is at device resolution and board text follows the zoom`, async () => {
      const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: dpr });
      try {
        await openBoard(page, backend, { id: SMALL, title: "Crisp Deck" });

        const res = await readResolution(page);
        expect(res.dpr).toBe(dpr);
        expect(res.resolution).toBe(dpr);
        expect(res.backing).toEqual([Math.round(res.css[0] * dpr), Math.round(res.css[1] * dpr)]);

        // The mount's first view settles at level 1: every board text at the renderer resolution.
        await page.waitForFunction(() => window.__combatBoardDebug!.getTextRaster().level === 1, undefined, { timeout: 5000 });
        const z1 = await readRaster(page);
        expect(Object.keys(z1.resolutions)).toEqual([String(dpr)]);
        // Ruler (12 columns + 12 rows), room name + volume, the token's name label.
        expect(z1.resolutions[String(dpr)]).toBeGreaterThanOrEqual(27);
        await page.screenshot({ path: `${SHOT_DIR}/crisp-dpr${dpr}-z1.png` });

        // ×1.08 per wheel tick: 9 ticks from 1 lands just under 2, and only if every tick was applied.
        const z2 = await zoomTo(page, -9, 2);
        expect(z2.scale).toBeCloseTo(1.08 ** 9, 6);
        expect(Object.keys(z2.resolutions)).toEqual([String(dpr * 2)]);
        await page.screenshot({ path: `${SHOT_DIR}/crisp-dpr${dpr}-z2.png` });

        // 10 more ticks: the tenth passes 4 and clamps to it.
        const z4 = await zoomTo(page, -10, 4);
        expect(z4.scale).toBe(4);
        expect(Object.keys(z4.resolutions)).toEqual([String(dpr * 4)]);
        await page.screenshot({ path: `${SHOT_DIR}/crisp-dpr${dpr}-z4.png` });
        await tokenCrop(page, `${SHOT_DIR}/crisp-dpr${dpr}-z4-token.png`);
        console.log(`[crisp-zoom] dpr ${dpr}: texts ${z4.resolutions[String(dpr * 4)]}, zoom-4 re-raster render ${z4.lastMs.toFixed(1)} ms`);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  test("a device pixel ratio change under a mounted board re-resolves the canvas and its text", async () => {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    try {
      await openBoard(page, backend, { id: SMALL, title: "Crisp Deck" });
      // 1.08^19 passes 4 and clamps to it.
      await zoomTo(page, -19, 4);
      expect(Object.keys((await readRaster(page)).resolutions)).toEqual(["4"]);

      // Headless Chrome re-evaluates media queries only on a layout change, so a scale-factor-only
      // override never fires the board's `(resolution: …dppx)` listener; each override also nudges
      // the width by a pixel. A real monitor move fires it without one.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, width: VIEWPORT.width - 1, deviceScaleFactor: 2, mobile: false });
      await page.waitForFunction(() => window.__combatBoardDebug!.getRenderResolution().resolution === 2, undefined, { timeout: 5000 }).catch(async (e) => {
        throw new Error(`dpr change: ${JSON.stringify(await readResolution(page))} mq2=${await page.evaluate(() => matchMedia("(resolution: 2dppx)").matches)}: ${e}`);
      });
      const res = await readResolution(page);
      expect(res.backing).toEqual([Math.round(res.css[0] * 2), Math.round(res.css[1] * 2)]);
      expect(Object.keys((await readRaster(page)).resolutions)).toEqual(["8"]);

      // A 3× display renders at the cap of 2, and nothing changes.
      await cdp.send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, width: VIEWPORT.width - 2, deviceScaleFactor: 3, mobile: false });
      await page.waitForFunction(() => window.devicePixelRatio === 3);
      await page.waitForTimeout(300);
      expect((await readResolution(page)).resolution).toBe(2);
      expect(Object.keys((await readRaster(page)).resolutions)).toEqual(["8"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test.skipIf(!process.env.E2E_MEASURE)("measure: text re-raster and frame rate on a 132×78 board at device scale 2", async () => {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    try {
      await openBoard(page, backend, { id: LARGE, title: "Crisp Expanse" });
      await page.waitForFunction(() => window.__combatBoardDebug!.getTextRaster().level === 1, undefined, { timeout: 5000 });
      await page.waitForTimeout(2000);
      const fps1 = (await page.evaluate(() => window.__combatBoardDebug!.getStats())).measuredFps;
      // The whole board is fitted at mount, so it starts well under zoom 1; from the 0.25 floor,
      // 1.08^37 passes 4.
      const z4 = await zoomTo(page, -37, 4);
      // Ruler (132 + 78) plus the room and the token: every one re-rasterized.
      expect(Object.values(z4.resolutions).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(213);
      expect(Object.keys(z4.resolutions)).toEqual(["8"]);
      await page.waitForTimeout(2000);
      const fps4 = (await page.evaluate(() => window.__combatBoardDebug!.getStats())).measuredFps;
      console.log(`[crisp-zoom] 132x78 dpr 2: zoom-4 re-raster render ${z4.lastMs.toFixed(1)} ms; fps zoom 1 ${fps1.toFixed(1)}, zoom 4 ${fps4.toFixed(1)}`);
      expect(z4.lastMs).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
  }, 60_000);
});
