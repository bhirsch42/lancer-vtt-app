/**
 * A weapon whose `damage[]` carries more than one entry (`weapon.damage` + `weapon.riders`)
 * resolves every entry, each independently type-routed (npc-weapon-rider-damage Phase 4). Ported
 * from `cli/scripts/weapon-rider-damage.sh`.
 *
 * Room 1: Pyro (tier 2) fires Napalm Bomb (Burn primary + Heat rider, Blast 1). One hit lands
 * both instances: HP drops and a burn mark lands (Burn), and the heat track rises (Heat rider,
 * not HP). Room 2: Hornet (tier 1) fires Hex Missiles (a single Heat entry, no rider), the
 * regression proof that a heat-typed instance never falls through to HP.
 *
 * Both weapons carry Blast 1, so they route through the area-fanout path; decision 0051 D2 as
 * amended passes printed riders through whole (not halved). Both are optional features, armed
 * with `--feature`, and `--weapon` is addressed by the instance key read back off `add --json`.
 *
 * Dice: both weapons are flat, so no damage dice are drawn. Napalm Bomb's to-hit d20 15 (+2),
 * then Hex Missiles' to-hit d20 15 (+0) plus one innate-Accuracy d6 3 = 18.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 15, 3], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

type FrozenWeapon = { id: string; instanceId?: string; riders?: { type: string }[] };

function frozenWeapon(added: { base: { weapons?: FrozenWeapon[] } }, id: string): FrozenWeapon {
  const w = (added.base.weapons ?? []).find((x) => x.id === id);
  expect(w).toBeDefined();
  return w!;
}

test("weapon riders: Napalm Bomb lands Burn on HP and its Heat rider on the heat track; Hex Missiles heats without touching HP", async () => {
  const packs = join(world.dir, "packs");
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "Target Pilot", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Bullseye", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // Room 1: Pyro's Napalm Bomb, Burn primary + Heat rider, one hit.
  const enc1 = "rider-napalm";
  const pyro = expectOk(
    await gm("encounter", "add", "--npc", "pyro", "--tier", "2", "--feature", "npcf_napalm_bomb_pyro", "--packs", packs, "--name", "Pyro", "--combatant-id", "pyro", "--encounter", enc1, "--json"),
  ).json!;
  const napalm = frozenWeapon(pyro.added, "npcf_napalm_bomb_pyro");
  expect(napalm.riders?.map((r) => r.type)).toEqual(["heat"]);
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Target", "--combatant-id", "tgt1", "--encounter", enc1));
  // Range 5, distance 3: in range and non-adjacent, so no engagement difficulty die.
  expectOk(await gm("encounter", "place", "--combatant", "pyro", "--to", "0,0", "--encounter", enc1));
  expectOk(await gm("encounter", "place", "--combatant", "tgt1", "--to", "3,0", "--encounter", enc1));

  const atk1 = expectOk(await gm("encounter", "attack", "pyro", "tgt1", "--weapon", napalm.instanceId ?? napalm.id, "--encounter", enc1, "--json")).json!;
  const tgt1 = atk1.state.combatants[atk1.target];
  expect(atk1.hit).toBe(true);
  expect(atk1.damage).toBe(4);
  expect(atk1.heatDamage).toBe(4);
  expect(atk1.beforeHp - atk1.afterHp).toBe(4);
  expect(tgt1.current.burn).toBe(4);
  expect(tgt1.current.heat).toBe(4);

  // Room 2: Hornet's Hex Missiles, a single Heat primary with no rider.
  const enc2 = "rider-hexmissiles";
  const hornet = expectOk(
    await gm("encounter", "add", "--npc", "hornet", "--tier", "1", "--feature", "npcf_hex_missiles_hornet", "--packs", packs, "--name", "Hornet", "--combatant-id", "hornet", "--encounter", enc2, "--json"),
  ).json!;
  const hex = frozenWeapon(hornet.added, "npcf_hex_missiles_hornet");
  expect(hex.riders).toBeUndefined();
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Target", "--combatant-id", "tgt2", "--encounter", enc2));
  expectOk(await gm("encounter", "place", "--combatant", "hornet", "--to", "0,0", "--encounter", enc2));
  expectOk(await gm("encounter", "place", "--combatant", "tgt2", "--to", "3,0", "--encounter", enc2));

  const atk2 = expectOk(await gm("encounter", "attack", "hornet", "tgt2", "--weapon", hex.instanceId ?? hex.id, "--encounter", enc2, "--json")).json!;
  const tgt2 = atk2.state.combatants[atk2.target];
  expect(atk2.hit).toBe(true);
  expect(atk2.damage).toBe(0);
  expect(atk2.heatDamage).toBe(3);
  expect(atk2.afterHp).toBe(atk2.beforeHp);
  expect(tgt2.current.heat).toBe(3);
  expect(tgt2.current.burn ?? 0).toBe(0);
});
