/**
 * The RAW per-activation move budget (raw-movement-enforcement Phase 1). Ported from
 * `cli/scripts/raw-movement.sh`.
 *
 * A unit gets one Speed-worth of movement per turn, splittable across several `move` calls around
 * other actions, hard-enforced by the reducer, undoable, and reset at the unit's next activation.
 *
 * The foe is parked at (2,6), never adjacent to the mover's path (0,0)→(2,0)→(4,0)→(5,0), so no
 * engagement stop fires (`movement-engagement`, decisions/0061). The interleaved attack still
 * lands at that distance: the mover has no weapon, so the resolver's fallback 1d6 strike fires
 * and, with no usable range data, the range wall stands down.
 *
 * Dice: the one attack draws d20=18 (a hit, not a crit) then 1d6=6. Movement draws none.
 * Encounter commands run as the GM, as the bash harness did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "move";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 6], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The mover's position, the active turn's actor and budget, and the foe's HP. */
async function snapshot(): Promise<{ x: number; y: number; actor: string | undefined; move: number | undefined; actions: number | undefined; foeHp: number }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const { pos } = state.combatants.mover;
  const turn = state.activation.turn;
  return {
    x: pos.x,
    y: pos.y,
    actor: turn?.actor,
    move: turn?.budget?.move,
    actions: turn?.budget?.actions,
    foeHp: state.combatants.foe.current.hp,
  };
}

test("raw movement: one Speed of move per turn, split around actions, undoable, exhausts hard, resets next activation", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "3", "--name", "Foe", "--combatant-id", "foe"));
  // First placement is a deploy, exempt from the move budget.
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "foe", "--to", "2,6"));
  const foeHp = (await snapshot()).foeHp;
  expect(foeHp).toBe(21);

  // 1. Activation binds the move budget to Speed 4 (and actions to 2).
  expectOk(await enc("activate-unit", "mover"));
  expect(await snapshot()).toEqual({ x: 0, y: 0, actor: "mover", move: 4, actions: 2, foeHp });

  // 2. A move of cost 2 leaves move 2.
  expectOk(await enc("move", "--combatant", "mover", "--to", "2,0"));
  expect(await snapshot()).toEqual({ x: 2, y: 0, actor: "mover", move: 2, actions: 2, foeHp });

  // 3. Undo restores both position and move points; redo re-applies both.
  expectOk(await enc("undo"));
  expect(await snapshot()).toEqual({ x: 0, y: 0, actor: "mover", move: 4, actions: 2, foeHp });
  expectOk(await enc("redo"));
  expect(await snapshot()).toEqual({ x: 2, y: 0, actor: "mover", move: 2, actions: 2, foeHp });

  // 4. An interleaved attack spends an action, not move points. d20=18 hits; the fallback 1d6
  //    rolls 6, less the Assault's 1 Armor, for 5 damage.
  const attack = expectOk(await enc("attack", "mover", "foe", "--json")).json!;
  expect(attack.targets).toEqual([{ target: "foe", outcome: "hit", damage: 5 }]);
  expect(await snapshot()).toEqual({ x: 2, y: 0, actor: "mover", move: 2, actions: 1, foeHp: foeHp - 5 });

  // 5. The second half of the split move spends the rest of the budget.
  expectOk(await enc("move", "--combatant", "mover", "--to", "4,0"));
  expect(await snapshot()).toEqual({ x: 4, y: 0, actor: "mover", move: 0, actions: 1, foeHp: foeHp - 5 });

  // 6. With the budget spent, one more square (well within Speed 4) is rejected when the Boost is
  //    refused (`--no-boost`), and changes nothing.
  expectRejected(await enc("move", "--combatant", "mover", "--to", "5,0", "--no-boost", "--json"), "cannot reach 5,0 from 4,0 within move budget 0");
  expect(await snapshot()).toEqual({ x: 4, y: 0, actor: "mover", move: 0, actions: 1, foeHp: foeHp - 5 });

  // 7. Run the round out.
  expectOk(await enc("end-turn", "mover"));
  expectOk(await enc("activate-unit", "foe"));
  expectOk(await enc("end-turn", "foe"));
  expectOk(await enc("end-round"));

  // 8. The mover's next activation restores the full Speed budget.
  expectOk(await enc("activate-unit", "mover"));
  expect(await snapshot()).toEqual({ x: 4, y: 0, actor: "mover", move: 4, actions: 2, foeHp: foeHp - 5 });
});
