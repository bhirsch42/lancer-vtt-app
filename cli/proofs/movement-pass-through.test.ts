/**
 * RAW MOVE-THROUGH over the `lvtt` command surface (`projects/movement-pass-through.md`, Lancer
 * Core p.62 OBSTRUCTION). Ported from `cli/scripts/movement-pass-through.sh`.
 *
 * A character is obstructed only by solid objects and characters of equal or greater Size. It
 * passes freely through allies (any Size) and through hostiles strictly smaller than itself, but
 * nobody may END a move on a space another character occupies. `movementContext`
 * (`packages/domain/src/encounter/movement.ts`) composes this through `classifyOccupant`, and the
 * reducer's `move_token` and the VTT overlay share that seam.
 *
 *   Round 1: an ally at (3,0) can't be stopped on, but the mover passes through it to (4,0).
 *   Round 2: a Size-0.5 hostile (`npcc_human`) can't be stopped on, but is passed through.
 *   Round 3: a Size-1 hostile blocks like a solid obstacle; with row 1 walled off beside it
 *            there is no route to the cell beyond it within Speed 4. The mover Disengages first,
 *            so the engagement stop can't be what rejects the move.
 *
 * Every pass-through is charged the true path distance (Speed 4, budget left 0). Everything runs
 * as the GM (host key), as the script did. Movement draws no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "mpt";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<Record<string, any>> {
  return expectOk(await enc("show", "--json")).json!.state;
}

function cell(x: number, y: number) {
  return { grid: "square", x, y };
}

/**
 * Wall row 0 off from row 1 at each x. On a square grid a diagonal step costs the same as an
 * orthogonal one, so an occupant with an open row beside it can be walked around at no extra
 * cost, and a pass-through claim would pass without the engine ever letting the mover through.
 */
async function wallRow1(xs: readonly number[]): Promise<void> {
  for (const x of xs) expectOk(await enc("edge", "set", "--a", `${x},0`, "--b", `${x},1`, "--solid"));
}

/** The mover's position and its remaining move budget (it is the acting unit throughout). */
async function mover(): Promise<{ pos: unknown; move: number }> {
  const s = await state();
  expect(s.activation.turn.phase).toBe("acting");
  expect(s.activation.turn.actor).toBe("mover");
  return { pos: s.combatants.mover.pos, move: s.activation.turn.budget.move };
}

test("move-through: allies and smaller hostiles are passed through but never stopped on; an equal-Size hostile blocks", async () => {
  const packs = join(world.dir, "packs");

  // Setup: one pilot, two Everests (Size 1, Speed 4): the mover and its ally.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  const moverMech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Mover", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", moverMech, "--frame", "mf_standard_pattern_i_everest"));
  const allyMech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Ally", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", allyMech, "--frame", "mf_standard_pattern_i_everest"));

  // ROUND 1: ally pass-through.
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "1", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("place", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "3,0"));
  await wallRow1([1, 2, 3, 4]);
  expectOk(await enc("activate-unit", "mover"));
  const r1 = await state();
  expect(r1.combatants.mover.base.size).toBe(1);
  expect(r1.combatants.mover.base.speed).toBe(4);
  expect(r1.combatants.mover.base.allegiance).toBe("pc");
  expect(r1.combatants.ally.base.allegiance).toBe("pc");

  // 1. reject-end-on-ally: can't end on the ally's cell.
  expectRejected(await enc("move", "--combatant", "mover", "--to", "3,0"), "cannot reach 3,0 from 0,0");
  expect(await mover()).toEqual({ pos: cell(0, 0), move: 4 });

  // 2. ally-in-corridor pass-through: through (3,0) to (4,0), charged the full distance 4.
  expectOk(await enc("move", "--combatant", "mover", "--to", "4,0"));
  expect(await mover()).toEqual({ pos: cell(4, 0), move: 0 });
  expect((await state()).combatants.ally.pos).toEqual(cell(3, 0));

  expectOk(await enc("end-turn", "mover"));
  expectOk(await enc("remove", "--combatant", "ally"));

  // ROUND 2: smaller-hostile pass-through (mover Size 1 > hostile Size 0.5).
  expectOk(await enc("add", "--npc", "human", "--tier", "1", "--packs", packs, "--name", "Small Foe", "--combatant-id", "foe-small"));
  expectOk(await enc("place", "--combatant", "foe-small", "--to", "7,0"));
  await wallRow1([5, 6, 7, 8]);
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "mover"));
  const r2 = await state();
  expect(r2.combatants["foe-small"].base.size).toBe(0.5);
  expect(r2.combatants["foe-small"].base.allegiance).toBe("npc");

  // 3. reject-end-on-smaller-hostile: (7,0) is in range but occupied.
  expectRejected(await enc("move", "--combatant", "mover", "--to", "7,0"), "cannot reach 7,0 from 4,0");
  expect(await mover()).toEqual({ pos: cell(4, 0), move: 4 });

  // 4. smaller-hostile pass-through: through (7,0) to (8,0), charged the full distance 4.
  expectOk(await enc("move", "--combatant", "mover", "--to", "8,0"));
  expect(await mover()).toEqual({ pos: cell(8, 0), move: 0 });

  expectOk(await enc("end-turn", "mover"));
  expectOk(await enc("remove", "--combatant", "foe-small"));

  // ROUND 3: an equal-Size hostile blocks. Row 1 is walled off beside it (x=9..12), as the
  // script did, and the mover is Disengaged.
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Equal Foe", "--combatant-id", "foe-eq"));
  expectOk(await enc("place", "--combatant", "foe-eq", "--to", "11,0"));
  await wallRow1([9, 10, 11, 12]);
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "mover"));
  // Disengage (Full action) so the engagement stop can't be what rejects step 6: only the
  // obstruction itself can.
  expectOk(await enc("disengage", "mover"));
  const r3 = await state();
  expect(r3.combatants["foe-eq"].base.size).toBe(1);
  expect(r3.combatants["foe-eq"].base.allegiance).toBe("npc");

  // 5. reject-onto-equal-hostile.
  expectRejected(await enc("move", "--combatant", "mover", "--to", "11,0"), "cannot reach 11,0 from 8,0");
  expect(await mover()).toEqual({ pos: cell(8, 0), move: 4 });

  // 6. reject-no-route: (12,0) is distance 4, but the hostile blocks the line and row 1 is walled.
  //    The mover is Disengaged, so engagement doesn't stop it at (10,0); the obstruction does.
  expectRejected(await enc("move", "--combatant", "mover", "--to", "12,0"), "cannot reach 12,0 from 8,0");
  expect(await mover()).toEqual({ pos: cell(8, 0), move: 4 });
  expect((await state()).combatants["foe-eq"].pos).toEqual(cell(11, 0));
});
