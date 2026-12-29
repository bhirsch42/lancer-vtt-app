/**
 * Overpower Caliber through the `activate` intent (effects-engine v1, the `action` kind) with a
 * 1/round resource gate, end-to-end through the data path. Ported from `cli/scripts/overpower-caliber.sh`.
 *
 * `cb_overpower_caliber` (real core-bonus data, earned at level 3): "1/round, when you hit with an
 * attack, you can cause it to deal +1d6 bonus damage." Activating it gathers the action off the
 * overlay, checks the resource gate, consumes the charge and deals the bonus damage. A second
 * activation with the charge spent is refused by name (`decisions/0162`). Undo reverses both the
 * damage and the spend.
 *
 * Dice: the one bonus-damage d6 is scripted to 6.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "overpower-caliber";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [6], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The Defender's HP and the Attacker's overpower_caliber charge. */
async function snapshot(): Promise<{ hp: number; charge: unknown }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return {
    hp: state.combatants.def.current.hp,
    charge: state.combatants.atk.current.resources?.overpower_caliber,
  };
}

test("overpower caliber: activate spends the 1/round charge for +1d6, the spent charge gates a second activation, undo reverses", async () => {
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Over", "--name", "Over", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "3"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Powerhouse", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech, "--frame", "mf_standard_pattern_i_everest"));
  // The action must be genuinely earned: a real core-bonus pick (budget 1 at level 3).
  expectOk(await gm("roster", "set-core-bonus", "--pilot", atk, "--bonus", "cb_overpower_caliber"));
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Tgt", "--name", "Tgt", "--json")).json!.pilotId;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Bullseye", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));

  // Grant the 1/round charge.
  expectOk(await enc("resource", "set", "--combatant", "atk", "--key", "overpower_caliber", "--value", "1"));
  const before = await snapshot();
  expect(before.charge).toBe(1);

  // Activate: +1d6 (6) bonus damage, the charge is consumed.
  expectOk(await enc("activate", "atk", "cb_overpower_caliber", "--target", "def"));
  const after = await snapshot();
  expect(after.hp).toBe(before.hp - 6);
  expect(after.charge).toBe(0);

  // Activate again: the spent charge gates it by name, and nothing changes.
  expectRejected(
    await enc("activate", "atk", "cb_overpower_caliber", "--target", "def"),
    "requires: Attacker's overpower caliber is at least 1",
  );
  const gated = await snapshot();
  expect(gated.hp).toBe(after.hp);
  expect(gated.charge).toBe(0);

  // Undo the activation: HP restored, charge refunded.
  expectOk(await enc("undo"));
  const undone = await snapshot();
  expect(undone.hp).toBe(before.hp);
  expect(undone.charge).toBe(1);
});
