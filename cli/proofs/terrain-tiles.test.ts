/**
 * TERRAIN TILES over the `lvtt` command surface (`projects/terrain-tile-types.md` Phase 2.1,
 * `decisions/0185`). A cell stores a tile id, and the engine reads the cell's mechanics through the
 * catalogue.
 *
 * Proves, against a real server:
 *  1. `terrain tiles` lists the catalogue with each tile's properties.
 *  2. `terrain set --tile <id>` paints a tile as one undoable command; the stored cell is the bare
 *     id, and `terrain show` names the tile before its properties.
 *  3. The engine reads through the tile: a mech entering a thick-brush cell pays 2 of its move.
 *  4. The mechanic flags keep their meaning: they paint a custom cell, which `terrain show` prints
 *     exactly as a pre-tile cell printed.
 *  5. An unknown tile, and `--tile` mixed with mechanic flags, are usage errors that change nothing;
 *     `--tile open-ground` clears the cell.
 *
 * Everything runs as the GM (host key). No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "tiles";
const USAGE = 2;

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function terrain(): Promise<Record<string, unknown>> {
  return expectOk(await enc("show", "--json")).json!.state.terrain;
}

test("terrain tiles: list the catalogue, paint a tile, move through it, custom cells from flags, bad input changes nothing", async () => {
  // 1. The catalogue.
  const listed = expectOk(await enc("terrain", "tiles", "--json")).json!;
  const byId = Object.fromEntries((listed.tiles as { id: string; properties: unknown }[]).map((t) => [t.id, t.properties]));
  expect(byId["thick-brush"]).toEqual({ moveCost: 2, cover: "soft" });
  expect(byId["lava-field"]).toEqual({ moveCost: 2, dangerous: true, hazard: "burn" });
  expect(byId["open-ground"]).toEqual({});
  expect(expectOk(await enc("terrain", "tiles")).stdout).toMatch(/^ {2}thick-brush +Thick brush: difficult\(2\) cover:soft$/m);

  // 2. Paint a tile; the stored cell is the id, and `show` names it before its properties.
  const painted = expectOk(await enc("terrain", "set", "--cell", "2,0", "--tile", "thick-brush", "--json")).json!;
  expect(painted.terrain["2,0"]).toEqual({ tile: "thick-brush" });
  expect(expectOk(await enc("terrain", "show")).stdout).toContain("(2,0) Thick brush [thick-brush]: difficult(2) cover:soft");

  // One command, one undo.
  expectOk(await enc("undo"));
  expect(await terrain()).toEqual({});
  expectOk(await enc("redo"));
  expect(await terrain()).toEqual({ "2,0": { tile: "thick-brush" } });

  // 3. The engine reads the tile: entering the thick brush costs 2 of a Speed-4 Everest's move.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Brush", "--name", "Brush", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Brush", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Brush", "--combatant-id", "walker"));
  expectOk(await enc("place", "--combatant", "walker", "--to", "1,0"));
  expectOk(await enc("activate-unit", "walker"));
  const moved = expectOk(await enc("move", "--combatant", "walker", "--to", "2,0", "--json")).json!;
  const turn = moved.state.activation.turn;
  expect(turn.phase).toBe("acting");
  expect(turn.budget.move).toBe(2); // Speed 4 - 2

  // 4. The mechanic flags paint a custom cell, printed as a pre-tile cell printed.
  const custom = expectOk(await enc("terrain", "set", "--cell", "5,0", "--solid", "--blocks-sight", "--json")).json!;
  expect(custom.terrain["5,0"]).toEqual({ tile: "custom", properties: { blocksMovement: true, blocksSight: true } });
  expect(expectOk(await enc("terrain", "show")).stdout).toMatch(/^ {2}\(5,0\) solid blocks-sight$/m);

  // 5. Bad input is a usage error and changes nothing.
  const before = await terrain();
  expect(expectExit(await enc("terrain", "set", "--cell", "6,0", "--tile", "lava-lake"), USAGE).stderr).toContain('unknown tile "lava-lake"');
  expect(expectExit(await enc("terrain", "set", "--cell", "6,0", "--tile", "scree", "--solid"), USAGE).stderr).toContain("don't combine it with mechanic flags");
  expect(await terrain()).toEqual(before);

  // Painting open ground clears the cell.
  expectOk(await enc("terrain", "set", "--cell", "5,0", "--tile", "open-ground"));
  expect(await terrain()).toEqual({ "2,0": { tile: "thick-brush" } });
});
