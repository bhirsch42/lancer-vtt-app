/**
 * FLIGHT-RELEVANT TERRAIN over the `lvtt` command surface (`projects/flight-relevant-terrain.md`,
 * Lancer Core p.63 FLIGHT and its "physically impossible" carve-out). Ported from
 * `cli/scripts/flight-terrain.sh`.
 *
 * A cell or edge authored `{ blocksMovement: true, blocksFlight: true }` is full-height: solid even
 * to a Flying mover. A pit (`blocksMovement` alone) stops ground movers; a flyer passes over it but
 * still can't end its move on it. A low wall (an edge with `blocksMovement` alone) stops ground
 * movers and not flyers. `blocksFlight` only rides with `blocksMovement`, so `--blocks-flight`
 * always comes with `--solid`.
 *
 * Walls are sealed across a wide y-band: a lone solid cell is diagonally detourable at no extra
 * cost, so a single blocked cell would not prove the gate.
 *
 * Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "flt";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** A level-0 Everest (Speed 4, no Flying of its own) fielded as `combatantId`. */
async function fieldEverest(callsign: string, combatantId: string): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", callsign, "--json")).json!;
  expectOk(
    await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
  );
  expectOk(
    await gm("encounter", "add", "--pilot", pilot.pilotId, "--mech", "0", "--name", callsign, "--combatant-id", combatantId, "--encounter", ENC),
  );
}

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function terrainShow(): Promise<string> {
  return expectOk(await enc("terrain", "show")).stdout;
}

async function posOf(combatantId: string): Promise<unknown> {
  const shown = expectOk(await enc("show", "--json")).json!;
  return shown.state.combatants[combatantId].pos;
}

/** Edges between x=`x` and x=`x`+1 for every y in -6..6. */
async function wall(x: number, ...flags: string[]): Promise<void> {
  for (let y = -6; y <= 6; y++) {
    expectOk(await enc("edge", "set", "--a", `${x},${y}`, "--b", `${x + 1},${y}`, "--solid", ...flags));
  }
}

test("flight-relevant terrain: author, undo, ground reject, flyer passes low terrain, full-height blocks the flyer", async () => {
  await fieldEverest("Walker", "walker");
  await fieldEverest("Flyer", "flyer");
  expectOk(await enc("status", "add", "--combatant", "flyer", "--status", "Flying"));

  // 1. Author a pit, a low wall, and a full-height cell; `terrain show` tags them.
  expectOk(await enc("terrain", "set", "--cell", "2,0", "--solid"));
  await wall(4);
  const set = expectOk(await enc("terrain", "set", "--cell", "7,0", "--solid", "--blocks-flight", "--json")).json!;
  expect(set.terrain["7,0"]).toEqual({ tile: "custom", properties: { blocksMovement: true, blocksFlight: true } });
  const shown = await terrainShow();
  expect(shown).toMatch(/\(2,0\) solid$/m);
  expect(shown).toContain("(4,0)|(5,0) solid");
  expect(shown).toContain("(7,0) solid full-height");

  // 2. Undo removes the full-height cell entirely (it didn't exist before); redo restores both tags.
  expectOk(await enc("undo"));
  expect(await terrainShow()).not.toContain("(7,0)");
  expectOk(await enc("redo"));
  expect(await terrainShow()).toContain("(7,0) solid full-height");

  // 3. A ground mover is rejected by the pit and by the low wall's edge.
  expectOk(await enc("place", "--combatant", "walker", "--to", "0,0"));
  expectOk(await enc("activate-unit", "walker"));
  expectRejected(await enc("move", "--combatant", "walker", "--to", "2,0"), "cannot reach 2,0");
  expect(await posOf("walker")).toEqual({ grid: "square", x: 0, y: 0 });
  expectOk(await enc("place", "--combatant", "walker", "--to", "4,0"));
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "walker"));
  expectRejected(await enc("move", "--combatant", "walker", "--to", "5,0"), "cannot reach 5,0");
  expect(await posOf("walker")).toEqual({ grid: "square", x: 4, y: 0 });
  expectOk(await enc("end-turn", "walker"));
  expectOk(await enc("remove", "--combatant", "walker"));

  // 4. The flyer passes over the pit and across the low wall, but can't END on the pit.
  expectOk(await enc("place", "--combatant", "flyer", "--to", "0,0"));
  expectOk(await enc("activate-unit", "flyer"));
  expectOk(await enc("move", "--combatant", "flyer", "--to", "3,0"));
  expect(await posOf("flyer")).toEqual({ grid: "square", x: 3, y: 0 });
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "flyer"));
  expectRejected(await enc("move", "--combatant", "flyer", "--to", "2,0"), "cannot reach 2,0");
  expect(await posOf("flyer")).toEqual({ grid: "square", x: 3, y: 0 });
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "flyer"));
  expectOk(await enc("move", "--combatant", "flyer", "--to", "6,0"));
  expect(await posOf("flyer")).toEqual({ grid: "square", x: 6, y: 0 });

  // 5. A full-height corridor blocks the same flyer.
  await wall(6, "--blocks-flight");
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "flyer"));
  expectRejected(await enc("move", "--combatant", "flyer", "--to", "10,0"), "cannot reach 10,0");
  expect(await posOf("flyer")).toEqual({ grid: "square", x: 6, y: 0 });
});
