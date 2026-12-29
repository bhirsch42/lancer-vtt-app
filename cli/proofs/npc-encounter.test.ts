/**
 * The npc-content acceptance session: a GM deploys a REAL NPC from the purchased NPC `.lcp` and
 * fights it entirely from the CLI, server-authoritative and synced. Ported from
 * `cli/scripts/npc-encounter.sh`.
 *
 * `encounter add --npc assault --tier 3 --packs <dir>` loads the pack into the CLI's own
 * compendium, resolves the class and freezes the tier-3 base before the round trip (the server
 * reads no compendium). A fresh connection then sees the NPC at full HP, an Everest's fallback
 * strike hits it and it survives with reduced HP, and undo restores the HP.
 *
 * Like the script, the pack sits in a throwaway packs dir passed with `--packs`, not in
 * `<world>/packs`: the world-pack serving path is proven in the backend tests.
 *
 * Dice: d20=18 (a non-crit hit against evasion 12), then the fallback strike's 1d6=6, which the
 * NPC's Armor 1 reduces to 5.
 */
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-fight";
/** The fixture's `npcc_assault` stats: hp `[15, 18, 21]`, armor 1. */
const ASSAULT_T3_HP = 21;
const ASSAULT_ARMOR = 1;

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 6] });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("npc-encounter: a real tier-3 NPC from the GM's pack deploys, takes a hit and survives; undo restores its HP", async () => {
  // 1. Deploy the NPC from the pack via --npc, and a roster Everest as the attacker.
  const added = expectOk(
    await enc("add", "--npc", "assault", "--tier", "3", "--packs", packs, "--name", "Assault Trooper", "--combatant-id", "npc", "--json"),
  ).json!;
  expect(added.combatantId).toBe("npc");
  expect(added.added.kind).toBe("npc");
  expect(added.added.sourceRef).toBe("npcc_assault");

  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));

  // 2. A fresh connection sees the NPC, spawned from the pack's tier-3 data, at full HP.
  const deployed = await state();
  const npc = deployed.combatants.npc;
  expect(npc.kind).toBe("npc");
  expect(npc.name).toBe("Assault Trooper");
  expect(npc.sourceRef).toBe("npcc_assault");
  expect(npc.tier).toBe(3);
  expect(npc.base.maxHp).toBe(ASSAULT_T3_HP);
  expect(npc.base.armor).toBe(ASSAULT_ARMOR);
  expect(npc.current.hp).toBe(ASSAULT_T3_HP);
  expect(deployed.combatants.atk.kind).toBe("mech");

  // 3. The attack: the authority rolls 18 (hit) and 6 damage, less Armor 1. The NPC survives.
  const attack = expectOk(await enc("attack", "atk", "npc", "--json")).json!;
  expect(attack.hit).toBe(true);
  expect(attack.destroyed).toBe(false);
  expect(attack.beforeHp).toBe(ASSAULT_T3_HP);
  expect(attack.afterHp).toBe(ASSAULT_T3_HP - (6 - ASSAULT_ARMOR));

  // 4. The synced post-attack state agrees: alive, HP reduced.
  const hit = (await state()).combatants.npc;
  expect(hit.current.hp).toBe(ASSAULT_T3_HP - (6 - ASSAULT_ARMOR));
  expect(hit.current.hp).toBeGreaterThan(0);
  expect(hit.current.structure).toBe(1);

  // 5. Undo restores the NPC's HP.
  expectOk(await enc("undo"));
  const undone = (await state()).combatants.npc;
  expect(undone.current.hp).toBe(ASSAULT_T3_HP);
  expect(undone.current).toEqual(npc.current);
});
