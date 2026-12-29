/**
 * ARGONAUT SHIELD (`ms_argonaut_shield`, core IPS-N Drake LL1): the split_pending_damage
 * transform, the reactive-defenses-content Phase 2 "one redirect-class interception proven
 * end-to-end". Ported from `cli/scripts/argonaut.sh`.
 *
 * RAW: "Choose a character adjacent to you, giving them Resistance to all damage; however, you
 * take half of the damage your target would take before calculating Armor and Resistance. This
 * effect lasts until your target breaks adjacency." A sustained Quick action, not a reaction: the
 * split is automatic while the pairing holds.
 *
 * The Drake shields the adjacent ally; an enemy attacks the ally (Brace declined) and the
 * pre-mitigation damage splits, ceil(pre/2) to the Drake and the remainder to the ally, which also
 * resists via Argonaut's own grant. One undo reverses both sides' HP. The Drake then moves away
 * on its own turn (`move_token`, which the post-move recomputer fires after) and the marker
 * clears. The resolver-tier suite (`resolve.p2.test.ts`) pins the non-adjacent-at-fire-time skip.
 *
 * Dice: to-hit d20=8 (hits Everest evasion 8 exactly, not a crit), damage d6=5 (assault rifle,
 * no AP) → 5 splits ceil(5/2)=3 to the Drake, remainder 2 to the ally, resisted to ceil(2/2)=1.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "argonaut";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [8, 5], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function snapshot(): Promise<{ allyHp: number; drakeHp: number; shielded: boolean }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return {
    allyHp: state.combatants.ally.current.hp,
    drakeHp: state.combatants.drake.current.hp,
    shielded: (state.combatants.ally.statuses ?? []).some((s: { name: string }) => s.name === "Argonaut Shield"),
  };
}

test("argonaut shield: splits the pre-mitigation hit, one undo restores both sides, breaking adjacency clears it", async () => {
  // The Drake has genuinely earned (Drake LL1) and equipped Argonaut Shield.
  const drakePilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Drake", "--name", "Drake Pilot", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", drakePilot.pilotId, "--level", "2"));
  const drakeMech = expectOk(await gm("roster", "create-mech", "--pilot", drakePilot.pilotId, "--name", "Argonaut", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", drakePilot.pilotId, "--mech", drakeMech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", drakePilot.pilotId, "--license", "drake", "--rank", "1"));
  expectOk(await gm("roster", "equip-system", "--pilot", drakePilot.pilotId, "--mech", drakeMech.mechId, "--loadout", drakeMech.loadoutId, "--system", "ms_argonaut_shield"));

  const allyPilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ally", "--name", "Ally", "--json")).json!;
  const allyMech = expectOk(await gm("roster", "create-mech", "--pilot", allyPilot.pilotId, "--name", "Steadfast", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", allyPilot.pilotId, "--mech", allyMech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  const enemyPilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Foe", "--name", "Enemy", "--json")).json!;
  const enemyMech = expectOk(await gm("roster", "create-mech", "--pilot", enemyPilot.pilotId, "--name", "Raider", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", enemyPilot.pilotId, "--mech", enemyMech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", enemyPilot.pilotId, "--mech", enemyMech.mechId, "--loadout", enemyMech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));

  // 1. Deploy: the Drake and ally adjacent at (4,0)/(3,0), the enemy in range at (0,0).
  expectOk(await enc("add", "--pilot", drakePilot.pilotId, "--mech", "0", "--name", "Drake", "--combatant-id", "drake"));
  expectOk(await enc("add", "--pilot", allyPilot.pilotId, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("add", "--pilot", enemyPilot.pilotId, "--mech", "0", "--name", "Enemy", "--combatant-id", "enemy"));
  expectOk(await enc("move", "--combatant", "enemy", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "ally", "--to", "3,0"));
  expectOk(await enc("move", "--combatant", "drake", "--to", "4,0"));
  const before = await snapshot();
  expect(before.shielded).toBe(false);

  // 2. The Drake covers the adjacent ally.
  expectOk(await enc("activate", "drake", "ms_argonaut_shield", "--target", "ally"));
  const shielded = await snapshot();
  expect(shielded.shielded).toBe(true);

  // 3. The enemy attacks the ally, Brace declined. The split is automatic: 3 to the Drake,
  //    the remaining 2 to the ally, halved by the granted Resistance to 1.
  expectOk(await enc("activate-unit", "enemy"));
  expectOk(await enc("attack", "enemy", "ally", "--weapon", "mw_assault_rifle", "--choice", "brace:ally=decline"));
  const hit = await snapshot();
  expect(hit.allyHp).toBe(before.allyHp - 1);
  expect(hit.drakeHp).toBe(before.drakeHp - 3);

  // 4. One undo restores both sides: the Drake's hp_delta is inside the attacker's batch.
  expectOk(await enc("undo"));
  const undone = await snapshot();
  expect(undone.allyHp).toBe(before.allyHp);
  expect(undone.drakeHp).toBe(before.drakeHp);
  // The undo reverses only the attack: the shield still holds, so step 5's clear is the move's.
  expect(undone.shielded).toBe(true);

  // 5. The Drake moves away on its own turn, breaking adjacency; the recomputer clears the marker.
  expectOk(await enc("end-turn", "enemy"));
  expectOk(await enc("activate-unit", "drake"));
  expectOk(await enc("move", "--combatant", "drake", "--to", "7,0"));
  const apart = await snapshot();
  expect(apart.shielded).toBe(false);
});
