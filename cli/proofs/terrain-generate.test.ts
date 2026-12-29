/**
 * PROCEDURAL MAP GENERATION over the `lvtt` command surface
 * (`packages/domain/src/encounter/mapgen.ts` + `lvtt encounter terrain generate`). Ported from
 * `cli/scripts/terrain-generate.sh`.
 *
 *   1. Dry run: a 40x40 map generates with no server round trip, the same seed reproduces it
 *      cell for cell, and a different seed gives a different map.
 *   2. Apply: the map lands on the live encounter as one batch (`resize_grid` +
 *      `apply_terrain_map`), so the authoritative board is 40 wide and painted.
 *   3. Undo/redo: the whole generated map is one undo step.
 *   4. Scene round trip: the preset saved from the generated map records its own 40-wide extent,
 *      and loading it onto a board shrunk to 12x12 restores 40x40 and every cell.
 *
 * Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const SEED = "ridgeline-proof";
const SIZE = ["--width", "40", "--height", "40"];

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function board(): Promise<{ gridWidth: number; gridHeight: number; terrain: Record<string, unknown>; cells: number }> {
  const state = expectOk(await gm("encounter", "show", "--json")).json!.state;
  return { gridWidth: state.gridWidth, gridHeight: state.gridHeight, terrain: state.terrain, cells: Object.keys(state.terrain).length };
}

test("a generated map is seed-reproducible, lands as one undo step, and round-trips as a scene", async () => {
  // 1. Dry run, then determinism.
  expectOk(await gm("encounter", "terrain", "generate", ...SIZE, "--seed", SEED, "--dry-run"));
  const a = expectOk(await gm("encounter", "terrain", "generate", ...SIZE, "--seed", SEED, "--dry-run", "--json")).json!;
  const b = expectOk(await gm("encounter", "terrain", "generate", ...SIZE, "--seed", SEED, "--dry-run", "--json")).json!;
  expect(Object.keys(a.terrain).length).toBeGreaterThan(0);
  expect(b.terrain).toEqual(a.terrain);
  const other = expectOk(
    await gm("encounter", "terrain", "generate", ...SIZE, "--seed", "other-seed", "--dry-run", "--json"),
  ).json!;
  expect(other.terrain).not.toEqual(a.terrain);
  // A dry run never touches the live board.
  const before = await board();
  expect(before.cells).toBe(0);

  // 2. Apply.
  expectOk(await gm("encounter", "terrain", "generate", ...SIZE, "--seed", SEED));
  const applied = await board();
  expect(applied.gridWidth).toBe(40);
  expect(applied.gridHeight).toBe(40);
  const cells = applied.cells;
  expect(cells).toBeGreaterThan(100);

  // 3. Undo/redo: one step each way.
  expectOk(await gm("encounter", "undo"));
  const undone = await board();
  expect(undone.cells).toBe(0);
  expectOk(await gm("encounter", "redo"));
  const redone = await board();
  expect(redone.cells).toBe(cells);
  expect(redone.terrain).toEqual(applied.terrain);
  expect(redone.gridWidth).toBe(40);

  // 4. Scene round trip.
  expectOk(await gm("encounter", "scene", "save", "wilds"));
  const res = await fetch(`${world.server.replace(/^ws:/, "http:")}/api/world/scenes/wilds`);
  expect(res.status).toBe(200);
  const preset = (await res.json()) as { gridWidth: number; gridHeight: number; terrain: Record<string, unknown> };
  expect(preset.gridWidth).toBe(40);
  expect(preset.gridHeight).toBe(40);
  expect(preset.terrain).toEqual(applied.terrain);

  // Shrink the board first: the preset must restore its own size, not inherit the encounter's.
  expectOk(await gm("encounter", "resize-grid", "--width", "12", "--height", "12"));
  const shrunk = await board();
  expect(shrunk.gridWidth).toBe(12);
  expectOk(await gm("encounter", "scene", "load", "wilds"));
  const restored = await board();
  expect(restored.gridWidth).toBe(40);
  expect(restored.gridHeight).toBe(40);
  expect(restored.cells).toBe(cells);
  expect(restored.terrain).toEqual(applied.terrain);
});
