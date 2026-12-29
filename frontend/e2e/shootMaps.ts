#!/usr/bin/env bun
/**
 * Screenshot an authored map plan (`cli/maps/*.map.ts`) on the live COMBAT.app board with headless
 * Chrome: boots a throwaway stack, applies the plan through the real `lvtt` path
 * (`cli/maps/apply-map.ts`, the same run that stages it on prod), and shoots the board.
 *
 *   bun frontend/e2e/shootMaps.ts <out-dir> <plan> [<plan> ...]
 *
 * Writes `<plan>-board.png` (the default view) and `<plan>-zoom-<n>.png` (zoomed in on a few
 * points of interest). Not a flow (no `.e2e.ts` suffix). Launches Chrome, so take the e2e token
 * first when other lanes share the machine.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { TREE_SPRITE_FILES } from "../src/routes/home/terrainArt/treeSprites";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { boardCellPoint, loginAsGm, showEncounter } from "./steps";

const [outDir, ...plans] = process.argv.slice(2);
if (!outDir || plans.length === 0) {
  console.error("usage: bun frontend/e2e/shootMaps.ts <out-dir> <plan> [<plan> ...]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

/** Where to zoom per plan: cells worth a close look. */
const ZOOMS: Record<string, { x: number; y: number }[]> = {
  "prince-foundry": [
    { x: 22, y: 15 },
    { x: 32, y: 8 },
    { x: 32, y: 21 },
    { x: 7, y: 15 },
    { x: 37, y: 15 },
  ],
  "verdigris-cliffside": [
    { x: 29, y: 5 },
    { x: 21, y: 4 },
    { x: 16, y: 11 },
    { x: 8, y: 12 },
  ],
};

const APPLY = resolve(import.meta.dir, "../../cli/maps/apply-map.ts");
const chrome = resolveChrome();
if (!chrome) throw new Error("no Chrome found");
const stack = await bootStack(chrome);
try {
  const ws = stack.backendUrl.replace(/^http/, "ws");
  for (const plan of plans) {
    // Async: the stack's backend runs in this process, so a sync spawn would deadlock it.
    const run = Bun.spawn(["bun", APPLY, plan], {
      env: { ...process.env, LVTT_SERVER: ws, LVTT_URL: `${ws}/ws/encounter`, LVTT_HOST_KEY: "gm" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    console.log(out.trim());
    if (code !== 0) throw new Error(`apply-map ${plan} failed:\n${err}`);

    const page = await stack.newPage();
    await page.setViewportSize({ width: 2200, height: 1400 });
    await loginAsGm(page, stack.frontendUrl);
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: plan } }, "gm");
    await showEncounter(stack, plan);
    await page.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 20_000 });
    await waitFor(async () => (await page.evaluate(() => window.__combatBoardDebug!.getTerrainBuild())).builds > 0, "terrain painted");
    await waitFor(
      async () => (await page.evaluate(() => performance.getEntriesByType("resource").filter((e) => e.name.includes("/map-assets/")).length)) >= TREE_SPRITE_FILES.length,
      "sprites fetched",
    );
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(outDir, `${plan}-board.png`) });
    let n = 0;
    for (const cell of ZOOMS[plan] ?? []) {
      const at = await boardCellPoint(page, cell);
      await page.mouse.move(at.x, at.y);
      for (let k = 0; k < 4; k++) {
        await page.mouse.wheel(0, -240);
        await page.waitForTimeout(120);
      }
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(outDir, `${plan}-zoom-${++n}.png`) });
      for (let k = 0; k < 4; k++) {
        await page.mouse.wheel(0, 240);
        await page.waitForTimeout(120);
      }
      await page.waitForTimeout(600);
    }
    await page.close();
    console.log(`${plan}: ${1 + n} shots -> ${outDir}`);
  }
} finally {
  await stack.stop();
}
