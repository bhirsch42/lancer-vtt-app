/**
 * Power Knuckles' on-crit save -> Prone rider, end to end through the loaded pack overlay (E3
 * seed-entity proof). Ported from `cli/scripts/power-knuckles.sh`.
 *
 * attack -> the authority rolls a CRIT -> the `on_crit` trigger bus fires Power Knuckles'
 * `force_save` atom -> the defender fails the Hull save -> `add_status` lands Prone -> undo
 * reverses it -> a replay in a fresh room reproduces it. Same shape as concussion-missiles, one
 * trigger point over (`on_crit` rather than `on_hit`).
 *
 * The rider lives in `packs/core-rulebook`'s sidecar, so the world seeds it
 * (`coreRulebookSidecar`); without it the attack still rolls and deals damage and only the rider
 * goes missing.
 *
 * The crit: a level-12 attacker (grit 6) rolls to-hit d20=18 -> 24 >= 20 -> CRIT, which doubles the
 * 1d3 damage pool (2 dice, keep highest). The save (decisions/0004): DC is the attacker's
 * saveTarget 16; the level-0 defender (save bonus 10) rolls d20=1 -> 11 < 16 -> FAIL -> Prone.
 *
 * Dice, per attack: to-hit 18, crit damage 3,1, on-crit save 1. The replay draws the same four.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "pk";
const ENC2 = "pk-replay";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 3, 1, 1, 18, 3, 1, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** The defender's HP and whether it carries Prone, from the synced authoritative state. */
async function defender(enc: string): Promise<{ hp: number; prone: boolean }> {
  const def = expectOk(await gm("encounter", "show", "--json", "--encounter", enc)).json!.state.combatants.def;
  return {
    hp: def.current.hp,
    prone: (def.statuses ?? []).some((s: { name: string }) => s.name === "Prone"),
  };
}

/** Deploy both combatants into `enc` and place them adjacent (Power Knuckles is Melee, Threat 1). */
async function deploy(enc: string, atk: string, def: string) {
  expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", enc));
  expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", enc));
  // `place` is the edit-mode force-apply: no move hooks, so no Engaged and no engagement die.
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", enc));
  expectOk(await gm("encounter", "place", "--combatant", "def", "--to", "1,0", "--encounter", enc));
}

test("power knuckles: a crit fires the on_crit Hull save, the failed save lands Prone; undo reverses it; replay reproduces it", async () => {
  // Attacker: level 12 (saveTarget 16, grit 6), Everest with Power Knuckles (Nelson 3) on the Flex mount.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Smasher", "--name", "Pat Roe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "12"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Knuckler", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "nelson", "--rank", "3"));
  expectOk(
    await gm("roster", "equip", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "1", "--slot", "0", "--weapon", "mw_power_knuckles"),
  );

  // Defender: level 0 (save bonus 10).
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Brace", "--name", "Sam Roe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", def, "--level", "0"));
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Bulwark", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  await deploy(ENC, atk, def);
  const before = await defender(ENC);
  expect(before.prone).toBe(false);

  // The crit: on_crit fires the Hull save, d20=1 + 10 = 11 < 16 -> FAIL -> Prone.
  expectOk(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_power_knuckles", "--encounter", ENC));
  const hit = await defender(ENC);
  expect(hit.prone).toBe(true);
  expect(before.hp - hit.hp).toBe(4);

  // Undo reverses the whole resolution: Prone gone, HP restored.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  const undone = await defender(ENC);
  expect(undone.prone).toBe(false);
  expect(undone.hp).toBe(before.hp);

  // Replay in a fresh room: the same dice reproduce the same crit and Prone.
  await deploy(ENC2, atk, def);
  const replayBefore = await defender(ENC2);
  expect(replayBefore.prone).toBe(false);
  expectOk(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_power_knuckles", "--encounter", ENC2));
  const replay = await defender(ENC2);
  expect(replay.prone).toBe(true);
  expect(replay.hp).toBe(hit.hp);
});
