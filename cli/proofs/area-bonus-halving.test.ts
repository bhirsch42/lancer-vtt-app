/**
 * RAW's "an attack that targets more than one character deals HALF bonus damage" (Core p.67 BONUS
 * DAMAGE sidebar, p.78 COMBAT TERMINOLOGY) over the `lvtt` command surface. Ported from
 * `cli/scripts/area-bonus-halving.sh`.
 *
 * Only RAW's bonus damage halves: a rider flagged `bonusDamage: true` on its `extra_damage` atom
 * (`decisions/0051` D2, `decisions/0119`). The weapon's own printed damage passes through whole.
 * The carrier is `t_nuclear_cavalier:2` (Fusion Hemorrhage, +1d6 Energy bonus damage in the Danger
 * Zone), an uncapped rider, so it fires on every caught target. Rank 1's heat-on-hit also fires but
 * lands on the heat track, which no assertion reads.
 *
 * Room 1 (area): a GMS Howitzer (Blast 2) aimed at a cell catches TWO characters. The shared 2d6
 * pool lands whole on each; the +1d6 rider lands halved on each (round up). A third target sits
 * outside the blast.
 * Room 2 (control): the same build fires a non-area Assault Rifle at one target, and the same
 * scripted rider draw lands whole. The control is deliberately a non-area weapon, not a Blast
 * catching one character: that case is an open rules question pinned in
 * `packages/rules/src/encounter/resolve.aoe.test.ts`. Do not add a one-caught-target area case here.
 *
 * Dice (the area spine draws the shared pool, its crit-extension dice, then PER caught target in
 * id-order: d20, the INACCURATE difficulty d6, the rider dice; `scriptedDiceSource` rejects a face
 * its die cannot roll, so the rider's odd face is a 5, which shows the round-UP as 5 -> 3):
 *   room 1: base 2d6 [2,2]=4; crit-ext [2,2] (unused); t1: d20 15, diff 1, rider 5 -> 3;
 *           t2: d20 15, diff 1, rider 4 -> 2
 *   room 2: d20 15, rifle 1d6 2, rider 5 whole
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC_AREA = "area-bonus";
const ENC_SINGLE = "single-bonus";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    dice: [2, 2, 2, 2, 15, 1, 5, 15, 1, 4, 15, 2, 5],
    coreRulebookSidecar: true,
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function show(encounter: string) {
  return expectOk(await gm("encounter", "show", "--encounter", encounter, "--json")).json!.state;
}

test("area-bonus-halving: a two-target Blast halves the bonus-damage rider on each (round up); the same rider single-target lands whole", async () => {
  // The attacker: level 1 (rank-2 talents need it), Nuclear Cavalier rank 2, on an Everest.
  const apilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Fusion", "--name", "Nuclear Test Pilot", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", apilot, "--level", "1"));
  expectOk(await gm("roster", "set-talent", "--pilot", apilot, "--talent", "t_nuclear_cavalier", "--rank", "2"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", apilot, "--name", "Hemorrhage", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", apilot, "--mech", amech, "--frame", "mf_standard_pattern_i_everest"));

  // The targets: a plain Everest pilot, no talents (the rider is attacker-side).
  const tpilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Bullseye", "--name", "Target Test Pilot", "--json")).json!.pilotId;
  const tmech = expectOk(await gm("roster", "create-mech", "--pilot", tpilot, "--name", "Standing Still", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", tpilot, "--mech", tmech, "--frame", "mf_standard_pattern_i_everest"));

  // ROOM 1. atk@(0,0) with a Howitzer; t1@(5,5) is the aimed cell, t2@(6,6) is inside Blast 2,
  // t3@(8,8) is Chebyshev 3, outside.
  const area = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC_AREA);
  expectOk(await area("add", "--pilot", apilot, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk"));
  expectOk(await area("edit-base", "--combatant", "atk", "--weapon", "mw_howitzer"));
  for (const t of ["t1", "t2", "t3"]) {
    expectOk(await area("add", "--pilot", tpilot, "--mech", "0", "--name", `Target ${t.slice(1)}`, "--combatant-id", t));
  }
  expectOk(await area("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await area("move", "--combatant", "t1", "--to", "5,5"));
  expectOk(await area("move", "--combatant", "t2", "--to", "6,6"));
  expectOk(await area("move", "--combatant", "t3", "--to", "8,8"));

  // Danger Zone: heat 5 of the Everest's cap 6.
  expectOk(await area("set-heat", "--combatant", "atk", "--heat", "5"));
  const before = await show(ENC_AREA);
  expect(before.combatants.atk.current.heat).toBe(5);
  const hp0: number = before.combatants.t1.current.hp;
  expect(before.combatants.t2.current.hp).toBe(hp0);
  expect(before.combatants.t3.current.hp).toBe(hp0);

  // Fire at cell 5,5: the pool (4) lands whole on each; the rider halves 5 -> 3 and 4 -> 2.
  const fired = expectOk(await area("attack", "atk", "--cell", "5,5", "--weapon", "mw_howitzer", "--json")).json!.state;
  expect(hp0 - fired.combatants.t1.current.hp).toBe(7);
  expect(hp0 - fired.combatants.t2.current.hp).toBe(6);
  expect(hp0 - fired.combatants.t3.current.hp).toBe(0);

  // Undo inverts the whole blast, halved riders included.
  const undone = expectOk(await area("undo", "--json")).json!.state;
  expect(undone.combatants.t1.current.hp).toBe(hp0);
  expect(undone.combatants.t2.current.hp).toBe(hp0);

  // ROOM 2, the control: the same build with a non-area Assault Rifle at one target.
  const single = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC_SINGLE);
  expectOk(await single("add", "--pilot", apilot, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk"));
  expectOk(await single("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await single("add", "--pilot", tpilot, "--mech", "0", "--name", "Lone Target", "--combatant-id", "solo"));
  expectOk(await single("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await single("move", "--combatant", "solo", "--to", "3,0"));
  expectOk(await single("set-heat", "--combatant", "atk", "--heat", "5"));
  const soloHp0: number = (await show(ENC_SINGLE)).combatants.solo.current.hp;

  // 2 (the rifle's 1d6) + 5 (the rider, whole) = 7.
  const shot = expectOk(await single("attack", "atk", "solo", "--weapon", "mw_assault_rifle", "--json")).json!.state;
  expect(soloHp0 - shot.combatants.solo.current.hp).toBe(7);
});
