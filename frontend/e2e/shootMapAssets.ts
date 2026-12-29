#!/usr/bin/env bun
/**
 * Screenshot map assets on the live COMBAT.app board (`projects/map-assets.md` 3.4) with headless
 * system Chrome: every catalogue asset at both damage bands, a trunk with a destroyed section, a
 * felled tree's deadfall and a mech for scale, seeded straight into the encounter.
 *
 *   bun frontend/e2e/shootMapAssets.ts <out-dir>
 *
 * The bottom row holds hauler wrecks: two spawned from the catalogue, and the landing zone's plain
 * `Hauler Wreck` objects as prod holds them (two at half HP, one destroyed and still placed).
 *
 * Writes `board.png` (the default view), `hover.png` (the pointer on the intact great tree, its
 * name and HP showing), `hover-wreck.png` (the pointer on the destroyed plain wreck), `zoom.png`
 * (zoomed in on the trees) and `zoom-wrecks.png`. Not a flow (no `.e2e.ts` suffix).
 * Launches Chrome, so take the e2e token first when other lanes share the machine.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type TerrainMap } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { assetCombatants, plainObject, type AssetFixture } from "../src/routes/home/terrainArt/fixtures/assets";
import { TREE_SPRITE_FILES } from "../src/routes/home/terrainArt/treeSprites";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { boardCellPoint, loginAsGm, showEncounter } from "./steps";

const outDir = process.argv[2];
if (!outDir) {
  console.error("usage: bun frontend/e2e/shootMapAssets.ts <out-dir>");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const ENCOUNTER_ID = "map-assets";
const FIXTURES: AssetFixture[] = [
  { assetId: "scale-tree", id: "scale-tree", at: [2, 2] }, // folds to variant a; "scale-hurt" to c
  { assetId: "scale-tree", id: "scale-hurt", at: [6, 2], hp: 12 },
  { assetId: "seal-tree", id: "seal", at: [9, 1] },
  { assetId: "seal-tree", id: "seal-hurt", at: [12, 1], hp: 8 },
  { assetId: "horsetail-stand", id: "horsetail", at: [1, 5] },
  { assetId: "horsetail-stand", id: "horsetail-hurt", at: [4, 5], hp: 6 },
  { assetId: "fallen-trunk", id: "trunk", at: [7, 5], sections: 5 },
  { assetId: "fallen-trunk", id: "trunk-v", at: [14, 4], sections: 4, axis: "v" },
  { assetId: "fallen-trunk", id: "trunk-broken", at: [1, 8], sections: 5, destroyed: [2] },
  { assetId: "fallen-trunk", id: "trunk-hurt", at: [7, 8], sections: 3, hp: 4 },
  { assetId: "hauler-wreck", id: "hauler", at: [1, 12] },
  { assetId: "hauler-wreck", id: "hauler-hurt", at: [3, 12], hp: 5 },
];

const PLAIN_WRECKS = [
  plainObject({ id: "wreck-2", name: "Hauler Wreck", at: [5, 12], hp: 5 }),
  plainObject({ id: "wreck-3", name: "Hauler Wreck", at: [7, 12], hp: 5 }),
  plainObject({ id: "wreck-1", name: "Hauler Wreck", at: [9, 12], destroyed: true }),
];

function mech(): Combatant {
  return {
    id: "warden",
    kind: "mech",
    name: "Warden",
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(6, 7),
    controllerSlotId: null,
  };
}

function encounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Map assets", "2d-square");
  for (const combatant of [...FIXTURES.flatMap(assetCombatants), ...PLAIN_WRECKS, mech()]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant })).state;
  }
  const terrain: TerrainMap = {};
  for (const [x, y] of [[4, 5], [5, 5], [5, 6]] as const) terrain[`${x},${y}`] = { tile: "mud" };
  for (let x = 11; x <= 13; x++) for (let y = 7; y <= 9; y++) terrain[`${x},${y}`] = { tile: "deadfall" };
  for (let x = 14; x <= 15; x++) for (let y = 9; y <= 10; y++) terrain[`${x},${y}`] = { tile: "giant-trunk" };
  terrain["1,11"] = { tile: "loose-debris" };
  terrain["5,12"] = { tile: "dead-growth" };
  return { ...s, terrain };
}

const chrome = resolveChrome();
if (!chrome) throw new Error("no Chrome found");
const stack = await bootStack(chrome, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: encounter() } } } });
try {
  const page = await stack.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await loginAsGm(page, stack.frontendUrl);
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } }, "gm");
  await showEncounter(stack, ENCOUNTER_ID);
  await page.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 20_000 });
  await waitFor(async () => (await page.evaluate(() => window.__combatBoardDebug!.getTerrainBuild())).builds > 0, "terrain painted");
  // The trees draw with the painter until their sprites land (`terrainArt/treeSprites.ts`).
  await waitFor(
    async () => (await page.evaluate(() => performance.getEntriesByType("resource").filter((e) => e.name.includes("/map-assets/")).length)) >= TREE_SPRITE_FILES.length,
    "tree sprites fetched",
  );
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(outDir, "board.png") });
  const at = await boardCellPoint(page, { x: 2, y: 2 });
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(outDir, "hover.png") });
  const hoverLabel = (await page.evaluate(() => window.__combatBoardDebug!.getLabelBounds()))["scale-tree"]?.text;
  if (!hoverLabel?.endsWith("HP")) throw new Error(`hover label should carry HP, got ${JSON.stringify(hoverLabel)}`);
  console.log(`hover label: ${hoverLabel}`);
  const wreckAt = await boardCellPoint(page, { x: 9, y: 12 });
  await page.mouse.move(wreckAt.x, wreckAt.y);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(outDir, "hover-wreck.png") });
  console.log(`wreck hover label: ${(await page.evaluate(() => window.__combatBoardDebug!.getLabelBounds()))["wreck-1"]?.text}`);
  await page.mouse.move(at.x + 120, at.y + 80);
  for (let k = 0; k < 4; k++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(outDir, "zoom.png") });
  const wrecks = await boardCellPoint(page, { x: 5, y: 12 });
  await page.mouse.move(wrecks.x, wrecks.y);
  for (let k = 0; k < 3; k++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(outDir, "zoom-wrecks.png") });
  console.log(`5 shots -> ${outDir}`);
} finally {
  await stack.stop();
}
