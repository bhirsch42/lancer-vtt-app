/**
 * The enforced action economy (A5) over the `lvtt` command surface. Ported from
 * `cli/scripts/action-economy.sh`.
 *
 *  1. Enforcement: a combatant has 2 action points a turn. A real Skirmish (Quick, 1 point) plus
 *     a Boost (Quick, the 2nd point; Skirmish is once per turn, decisions/0052) empties the budget,
 *     and a third attack is rejected over budget: no dice drawn, budget still 0, the defender's HP
 *     unchanged.
 *  2. Out of turn: an attack by a combatant whose turn it isn't is rejected.
 *  3. Overwatch: a reaction attack (out of turn) against an adjacent target resolves and spends
 *     the reactor's per-round reaction.
 *
 * Both combatants carry one Assault Rifle (1d6 kinetic) as their sole weapon, so it auto-selects.
 * Each hit on a mech offers a Brace reaction, pre-declined with `--choice`.
 *
 * Dice: each real attack draws a to-hit d20 (15, a non-crit hit on Evasion 8) then one d6 (3).
 * Rejected intents draw nothing, so the stream covers exactly the Skirmish and the Overwatch.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "econ";
const RIFLE = "mw_assault_rifle";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 3, 15, 3] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("action economy: over-budget and out-of-turn attacks are rejected; Overwatch resolves and spends the reaction", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // Two adjacent combatants, each armed with a sole Assault Rifle.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE));
  expectOk(await enc("edit-base", "--combatant", "def", "--weapon", RIFLE));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "def", "--to", "1,0"));
  expectOk(await enc("show"));

  expectOk(await enc("activate-unit", "atk"));

  // Skirmish (a real 3-damage hit) then Boost spend both action points.
  expectOk(await enc("attack", "atk", "def", "--choice", "brace:def=decline"));
  expectOk(await enc("boost", "atk"));
  const afterTwo = await state();
  expect(afterTwo.activation.turn.budget.actions).toBe(0);
  expect(afterTwo.combatants.def.current.hp).toBe(7);

  // A third attack is over budget: rejected, budget and the defender's HP unchanged.
  expectRejected(await enc("attack", "atk", "def"), "over budget");
  const afterThree = await state();
  expect(afterThree.activation.turn.budget.actions).toBe(0);
  expect(afterThree.combatants.def.current.hp).toBe(afterTwo.combatants.def.current.hp);

  // def attacking on atk's turn is out of turn: rejected, no damage to atk, nothing spent.
  const reactionBefore = afterThree.activation.reactionSlot?.def;
  expect(reactionBefore).not.toBe(0);
  expectRejected(await enc("attack", "def", "atk"), "out of turn");
  const afterOutOfTurn = await state();
  expect(afterOutOfTurn.combatants.atk.current.hp).toBe(afterThree.combatants.atk.current.hp);
  expect(afterOutOfTurn.activation.reactionSlot?.def).toEqual(reactionBefore);

  // Overwatch: def reacts out of turn against adjacent atk; it hits and spends def's reaction.
  expectOk(await enc("attack", "def", "atk", "--overwatch", "--choice", "brace:atk=decline"));
  const afterOverwatch = await state();
  expect(afterOverwatch.combatants.atk.current.hp).toBe(afterOutOfTurn.combatants.atk.current.hp - 3);
  expect(afterOverwatch.activation.reactionSlot?.def).toBe(0);
  expect(afterOverwatch.combatants.def.current.hp).toBe(7);
});
