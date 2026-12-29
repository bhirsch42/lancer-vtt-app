/**
 * The weapon-range gate over the `lvtt` command surface (range-enforcement Phase 1). Ported from
 * `cli/scripts/range-enforcement.sh`.
 *
 * A ranged weapon attack is hard-gated on distance: a target beyond the weapon's reach is
 * rejected before any dice are drawn (no HP change), while the same attack with the target moved
 * into reach resolves normally.
 *
 * A stock Everest has no equipped weapons, and the fallback 1d6 strike carries no range data, so
 * it is not gated. The test splices an Assault Rifle (Range 10) onto the attacker's combat base
 * with `edit-base --weapon`.
 *
 * No unit is activated, so the encounter stays in setup (turn idle) and the action economy is
 * inert: the range gate is the only thing that can reject the attack. Positions are authored
 * with `place` (the edit-mode placement), which skips the move budget.
 *
 * Dice: one resolved attack, d20=15 (hit vs Evasion 8) then 1d6=4. The rejected attack draws
 * nothing, so the in-range attack getting exactly 15 and 4 also proves the rejection drew no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "range";
const RIFLE = "mw_assault_rifle";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4] });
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

test("range: an out-of-range attack is rejected with no dice and no damage; the same attack in range resolves", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE));

  // Distance 12, outside the Rifle's Range 10.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "12,0"));
  const before = await state();
  const fullHp = before.combatants.def.current.hp;
  expect(fullHp).toBe(10);

  const rejected = await enc("attack", "atk", "def", "--weapon", RIFLE);
  expectRejected(rejected, "def is 12 away — outside atk's weapon reach (10)");
  const afterReject = await state();
  expect(afterReject.combatants.def.current.hp).toBe(fullHp);
  expect(afterReject.combatants).toEqual(before.combatants);

  // Distance 6, within reach: the same attack hits for the 1d6=4.
  expectOk(await enc("place", "--combatant", "def", "--to", "6,0"));
  const hit = expectOk(await enc("attack", "atk", "def", "--weapon", RIFLE, "--json")).json!;
  expect(hit.hit).toBe(true);
  expect(hit.targets).toEqual([{ target: "def", outcome: "hit", damage: 4 }]);
  expect(hit.beforeHp).toBe(fullHp);
  expect(hit.afterHp).toBe(fullHp - 4);
  const after = await state();
  expect(after.combatants.def.current.hp).toBe(fullHp - 4);
});
