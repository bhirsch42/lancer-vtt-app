/**
 * GM FORCE-ATTACK over the `lvtt` command surface (range-enforcement Phase 3). Ported from
 * `cli/scripts/range-enforcement-p3.sh`.
 *
 * The GM has a separate force-apply attack verb (`force attack`), modeled on `place` vs `move`,
 * that lands a shot the normal `attack` verb rejects for being out of range. The override drops
 * only the distance wall: the normal verb still hard-rejects the same shot, drawing no dice.
 *
 * A stock Everest's fallback strike carries no range data, so an Assault Rifle (Range 10) is
 * spliced onto the base with `edit-base --weapon`. No unit is activated, so the encounter stays in
 * setup (turn idle) where the action-economy budget is inert and range is the only gate.
 *
 * Dice: only the forced attack draws: d20=15 (hit vs Evasion 8), then 1d6=4 damage.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "range-p3";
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

test("range-enforcement-p3: attack out of range is rejected with no dice; force attack skips only the range gate and lands", async () => {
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
  const hp0 = before.combatants.def.current.hp;
  expect(hp0).toBe(10);

  // Normal attack: rejected by the range gate, def untouched.
  expectRejected(await enc("attack", "atk", "def", "--weapon", RIFLE), "def is 12 away — outside atk's weapon reach (10)");
  const afterReject = await state();
  expect(afterReject.combatants.def.current.hp).toBe(hp0);
  expect(afterReject.combatants).toEqual(before.combatants);

  // Force-attack the same shot: resolves on the unconsumed dice (15 hits, 4 damage).
  const forced = expectOk(await enc("force", "attack", "atk", "def", "--weapon", RIFLE, "--json")).json!;
  expect(forced.hit).toBe(true);
  expect(forced.damage).toBe(4);
  expect(forced.targets).toEqual([{ target: "def", outcome: "hit", damage: 4 }]);
  const after = await state();
  expect(after.combatants.def.current.hp).toBe(hp0 - 4);
  // Nothing moved: the override bypasses distance, not position.
  expect(after.combatants.atk.pos).toEqual({ grid: "square", x: 0, y: 0 });
  expect(after.combatants.def.pos).toEqual({ grid: "square", x: 12, y: 0 });
  // Still setup phase: the force verb did not activate anyone.
  expect(after.activation.turn).toEqual({ phase: "idle" });
  expect(after.activation.activated).toEqual([]);
});
