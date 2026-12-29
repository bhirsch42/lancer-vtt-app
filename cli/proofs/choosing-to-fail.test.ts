/**
 * Choosing to fail a save over the `lvtt` command surface (RAW Core p.13, "a character may always
 * choose to fail a check or save"; `raw-fidelity-sweep` item 3). Ported from
 * `cli/scripts/choosing-to-fail.sh`.
 *
 * A level-12 attacker (grit 6, save DC 16) hits with Concussion Missiles; the on-hit Hull save is
 * pre-conceded by the defender through the same `--choice` transport every other in-resolution
 * decision uses (`concede_save:def=concede`). The interpreter draws no die for the save, records
 * it as an automatic fail (`conceded: true`), and runs the rolled-fail branch: Impaired lands.
 *
 * Dice: to-hit d20=10 (+6 grit = 16 >= evasion 8, a non-crit hit), damage d3=2. There is no third
 * die, so a save that still rolled would exhaust the scripted dice and fail the command. The
 * clean resolve is part of the proof.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "fail";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The Concussion Missiles on-hit rider lives in the core-rulebook sidecar.
  world = await ProofWorld.up({ dice: [10, 2], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

test("choosing to fail: a conceded Hull save draws no die and lands Impaired", async () => {
  // Attacker: level 12 (grit 6, save DC 16), Everest with Concussion Missiles.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "12"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "drake", "--rank", "2"));
  expectOk(await gm("roster", "equip", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_concussion_missiles"));

  // Defender: the character who concedes the save.
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Sunderheart", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  // Concussion Missiles is a Launcher, so the range check needs both combatants placed.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));

  const before = expectOk(await enc("show", "--json")).json!.state.combatants.def;
  expect(before.statuses ?? []).toEqual([]);

  // The defender pre-declares its concession. With no third die scripted, a save that still
  // rolled would exhaust the dice and fail the command, so expectOk is part of the proof.
  const attack = expectOk(
    await enc("attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--choice", "concede_save:def=concede", "--json"),
  ).json!;
  expect(attack.hit).toBe(true);
  expect(attack.damage).toBe(2);

  // The conceded save ran the on_fail branch: Impaired lands on the defender, sourced to the attacker.
  const after = expectOk(await enc("show", "--json")).json!.state.combatants.def;
  expect(after.current.hp).toBe(before.current.hp - 2);
  const impaired = (after.statuses ?? []).filter((st: { name: string }) => st.name === "Impaired");
  expect(impaired).toHaveLength(1);
  expect(impaired[0].source).toBe("atk");
});
