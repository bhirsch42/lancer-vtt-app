/**
 * Flow — **the terrain-art build budgets** (`projects/terrain-tile-art.md` 6.4, foreman ruling Q4).
 * The board paints terrain into 16×16-cell chunk textures on the main thread (`decisions/0192`); these
 * are the budgets that design has to meet, read through `__combatBoardDebug.getTerrainBuild()` (4.6)
 * with the 2× slack Q4 allows:
 *
 *   - landing-zone (44×26) cold build: 300 ms of paint → asserted ≤ 600 ms;
 *   - a 132×78 generated board, cold: 1.5 s of paint → ≤ 3 s;
 *   - one paint command on the 132×78 board (dirty chunks only): 100 ms → ≤ 200 ms;
 *   - terrain texture memory on the 132×78 board after zooming in to 2× chunks: 128 MB (no slack:
 *     it is a memory ceiling, not a timing).
 *
 * Timings are **main-thread paint** (`lastPaintMs`), not wall time: the wall time also carries the
 * frames rendered between chunk tasks, which under this harness's software WebGL cost hundreds of ms
 * each and say nothing about the painter. Each budget's measurement is printed, so a run on a real
 * GPU box reads next to a headless one.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { emptyEncounter, generateTerrain, DEFAULT_MAPGEN, type EncounterState, type TerrainMap } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { armBuildTool, loginAsGm, openCombat, setBoardMode } from "./steps";

const chrome = resolveChrome();
const MB = 1024 * 1024;
const landingZone = JSON.parse(readFileSync(join(import.meta.dir, "../src/routes/home/terrainArt/fixtures/landing-zone.json"), "utf8")) as { terrain: TerrainMap };

/**
 * A square board of `size` holding `terrain`. The extent is written onto the state directly, not
 * through `resize_grid`: the 132×78 stress board is past the command's 64-cell authoring cap
 * (`MAX_GRID_DIM`), and it is the renderer's budget this flow measures, not the authoring path.
 */
function board(id: string, size: { width: number; height: number }, terrain: TerrainMap): EncounterState {
  const s = emptyEncounter(id, id, "2d-square");
  return { ...s, gridWidth: size.width, gridHeight: size.height, terrain };
}

function bigBoard(): EncounterState {
  const gen = unwrap(generateTerrain({ ...DEFAULT_MAPGEN, width: 132, height: 78, seed: "budget-132" }));
  return board("big", { width: 132, height: 78 }, gen.terrain);
}

type Build = { coldMs: number | null; incrementalMs: number | null; lastPaintMs: number; lastPainted: number; builds: number; busy: boolean; chunks: number; hiChunks: number; textureBytes: number };

const build = (page: Page) => page.evaluate(() => window.__combatBoardDebug!.getTerrainBuild() as Build);

/** Wait until a build has finished and nothing more is queued. */
async function settled(page: Page, after: number): Promise<Build> {
  await page.waitForFunction((n) => { const b = window.__combatBoardDebug?.getTerrainBuild(); return !!b && b.builds > n && !b.busy; }, after, { timeout: 120_000 });
  return build(page);
}

async function open(stack: Stack, encounterId: string): Promise<Page> {
  const page = await stack.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await loginAsGm(page, stack.frontendUrl);
  await openCombat(page, stack, { encounterId, boardDebug: true, settleMs: 0 });
  return page;
}

describe.skipIf(chrome === null)("terrain art build budgets (terrain-tile-art 6.4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        lz: { snapshot: { state: board("lz", { width: 44, height: 26 }, landingZone.terrain) } },
        big: { snapshot: { state: bigBoard() } },
      },
    });
  }, 120_000);

  afterAll(async () => {
    await stack?.stop();
  });

  test("landing-zone paints cold within 2× the 300 ms budget", async () => {
    const page = await open(stack, "lz");
    const b = await settled(page, 0);
    console.log(`[terrain-art-budget] landing-zone cold: ${b.lastPaintMs.toFixed(0)} ms paint over ${b.lastPainted} chunks, ${b.coldMs?.toFixed(0)} ms wall`);
    expect(b.coldMs).not.toBeNull();
    expect(b.lastPainted).toBe(6);
    expect(b.lastPaintMs).toBeLessThanOrEqual(600);
  }, 120_000);

  test("a 132×78 board paints cold within 2× 1.5 s; one paint command within 2× 100 ms; memory within 128 MB", async () => {
    const page = await open(stack, "big");
    const cold = await settled(page, 0);
    console.log(`[terrain-art-budget] 132x78 cold: ${cold.lastPaintMs.toFixed(0)} ms paint over ${cold.lastPainted} chunks, ${cold.coldMs?.toFixed(0)} ms wall`);
    expect(cold.lastPainted).toBe(45);
    expect(cold.lastPaintMs).toBeLessThanOrEqual(3000);

    // One paint command from the rail's tile palette: a single mud cell in the middle of a chunk, so
    // only the chunk its dirty reach touches repaints. The cell is one the canvas itself is under (not
    // the palette, not off screen).
    await setBoardMode(page, "edit");
    const palette = await armBuildTool(page, "tile");
    await palette.locator('button[data-tile-id="mud"]').click();
    await page.waitForTimeout(300);
    const canvas = (await page.locator(".combat-stage-wrap canvas").boundingBox())!;
    const target = await page.evaluate((box) => {
      for (let cy = 0; cy < 5; cy++) {
        for (let cx = 0; cx < 9; cx++) {
          const key = `${cx * 16 + 8},${cy * 16 + 8}`;
          const p = window.__combatBoardDebug!.getCellScreenPos(key);
          if (!p) continue;
          const x = box.x + p.x;
          const y = box.y + p.y;
          if (document.elementFromPoint(x, y)?.tagName === "CANVAS") return { key, x, y };
        }
      }
      return null;
    }, canvas);
    if (!target) throw new Error("no chunk-centre cell is on the canvas");
    await page.mouse.click(target.x, target.y);
    const paint = await settled(page, cold.builds);
    console.log(`[terrain-art-budget] 132x78 one paint command: ${paint.lastPaintMs.toFixed(0)} ms paint over ${paint.lastPainted} chunk(s), ${paint.incrementalMs?.toFixed(0)} ms wall`);
    expect(paint.incrementalMs).not.toBeNull();
    expect(paint.lastPainted).toBeGreaterThan(0);
    expect(paint.lastPaintMs).toBeLessThanOrEqual(200);

    // Zoom in until the visible chunks repaint at 2×, then read the texture memory.
    // Over the painted cell, which the check above proved is the canvas's own pixel.
    await page.mouse.move(target.x, target.y);
    for (let i = 0; i < 14; i++) {
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(20);
    }
    await page.waitForFunction(() => { const b = window.__combatBoardDebug!.getTerrainBuild(); return b.hiChunks > 0 && !b.busy; }, undefined, { timeout: 60_000 });
    const mem = await build(page);
    console.log(`[terrain-art-budget] 132x78 texture memory: ${(mem.textureBytes / MB).toFixed(1)} MB with ${mem.hiChunks} 2x chunk(s)`);
    expect(mem.textureBytes).toBeLessThanOrEqual(128 * MB);
  }, 300_000);
});
