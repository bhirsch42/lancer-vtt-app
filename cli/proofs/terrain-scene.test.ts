/**
 * The TERRAIN SCENE LIBRARY round trip over the `lvtt` command surface (`projects/terrain-editor.md`,
 * Step-4 backend). Ported from `cli/scripts/terrain-scene.sh`.
 *
 * Paint a battlefield, save it as a named preset (`<world>/scenes/<name>.json`, GM host key over
 * REST), clear the encounter's terrain, load the preset back in one undoable step, undo that load
 * in one step, then switch between two presets. A load replaces the terrain layer: loading "ridge"
 * after "valley" drops valley's extra cell.
 *
 * The script only required each call to succeed; this port asserts the terrain layer after every
 * step, the preset list, and the preset files on disk. Everything runs as the GM (host key), as
 * the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "arena";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ worldName: "Terrain Scene Proof" });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The encounter's terrain layer: cell terrain and edge walls. */
async function layer(): Promise<{ terrain: unknown; edges: unknown }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return { terrain: state.terrain, edges: state.edges };
}

const RIDGE = {
  terrain: { "1,0": { tile: "custom", properties: { blocksMovement: true } }, "2,0": { tile: "custom", properties: { moveCost: 2 } }, "3,0": { tile: "custom", properties: { blocksSight: true } } },
  edges: { "0,0|1,0": { blocksMovement: true } },
};
const CLEARED = { terrain: {}, edges: {} };
const VALLEY = { terrain: { ...RIDGE.terrain, "0,2": { tile: "custom", properties: { moveCost: 3 } } }, edges: RIDGE.edges };

test("terrain scene library: paint, save, clear, load in one undoable step, switch presets", async () => {
  // 1. Paint a battlefield; `terrain show` renders it.
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--solid"));
  expectOk(await enc("terrain", "set", "--cell", "2,0", "--difficult", "2"));
  expectOk(await enc("terrain", "set", "--cell", "3,0", "--blocks-sight"));
  expectOk(await enc("edge", "set", "--a", "0,0", "--b", "1,0", "--solid"));
  expect(await layer()).toEqual(RIDGE);
  const painted = expectOk(await enc("terrain", "show")).stdout;
  expect(painted).toContain("(1,0) solid");
  expect(painted).toContain("(2,0) difficult(2)");
  expect(painted).toContain("(3,0) blocks-sight");
  expect(painted).toContain("(0,0)|(1,0) solid");

  // 2. Save it as preset "ridge": the record carries the layer, and it lands on disk.
  const saved = expectOk(await enc("scene", "save", "ridge", "--json")).json!;
  expect({ terrain: saved.terrain, edges: saved.edges }).toEqual(RIDGE);
  const onDisk = JSON.parse(await readFile(join(world.dir, "scenes/ridge.json"), "utf8"));
  expect({ terrain: onDisk.terrain, edges: onDisk.edges }).toEqual(RIDGE);

  // 3. Clear the terrain cell by cell, so the reload is observable.
  expectOk(await enc("terrain", "clear", "--cell", "1,0"));
  expectOk(await enc("terrain", "clear", "--cell", "2,0"));
  expectOk(await enc("terrain", "clear", "--cell", "3,0"));
  expectOk(await enc("edge", "clear", "--a", "0,0", "--b", "1,0"));
  expect(await layer()).toEqual(CLEARED);

  // 4. Load "ridge" back: the terrain reappears.
  const loaded = expectOk(await enc("scene", "load", "ridge", "--json")).json!;
  expect({ terrain: loaded.terrain, edges: loaded.edges }).toEqual(RIDGE);
  expect(await layer()).toEqual(RIDGE);

  // 5. One undo takes the whole load back to the cleared field.
  expectOk(await enc("undo"));
  expect(await layer()).toEqual(CLEARED);

  // 6. Switch: load ridge, add a valley cell, save "valley", then load ridge again.
  expectOk(await enc("scene", "load", "ridge"));
  expectOk(await enc("terrain", "set", "--cell", "0,2", "--difficult", "3"));
  expectOk(await enc("scene", "save", "valley"));
  expect(await layer()).toEqual(VALLEY);
  const listed = expectOk(await enc("scene", "ls", "--json")).json!;
  expect([...listed.scenes].sort()).toEqual(["ridge", "valley"]);
  expectOk(await enc("scene", "load", "ridge"));
  expect(await layer()).toEqual(RIDGE);

  // 7. Both presets are on disk, and valley kept its extra cell.
  expect((await readdir(join(world.dir, "scenes"))).sort()).toEqual(["ridge.json", "valley.json"]);
  const valley = JSON.parse(await readFile(join(world.dir, "scenes/valley.json"), "utf8"));
  expect({ terrain: valley.terrain, edges: valley.edges }).toEqual(VALLEY);
});
