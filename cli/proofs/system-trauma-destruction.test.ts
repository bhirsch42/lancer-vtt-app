/**
 * System Trauma destruction, end to end (Lancer Core p.80, p.82). Ported from
 * `cli/scripts/system-trauma-destruction.sh`.
 *
 * The Structure Damage table's SYSTEM TRAUMA row destroys a real frozen weapon through a
 * `destroy_item` step; the destroyed weapon stops participating (a plain attack and Barrage both
 * reject it, its sibling still fires); the destruction persists across encounters through the
 * roster's printedMechs; Full Repair clears it, and `roster repair --item` clears one destroyed
 * item for 1 Repair without touching the structure track. "Of your choice" is pre-declared with
 * `--choice system_trauma:<id>:3=mount:0`, the CLI's one-shot answer to the real prompt.
 *
 * The defender carries TWO Assault Rifles, on mount 0 (key "0:0") and mount 1 (key "1:0"), so the
 * test also proves destruction is per-instance, not per-compendium-id.
 *
 * Dice, in draw order:
 *   attack 1 (atk unarmed → def at 3 HP): to-hit 15, damage 3 (→ 0 HP), structure check 3
 *     (System Trauma), category 2 (mount destruction) → 15,3,3,2
 *   Barrage (def's surviving 1:0 → atk): to-hit 10, damage 6 → 10,6
 *   attack 3 (atk2 unarmed → defC after Full Repair): identical to attack 1 → 15,3,3,2
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "std";
const ENC2 = "std2";
const ENC3 = "std3";
const ENC4 = "std4";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 3, 3, 2, 10, 6, 15, 3, 3, 2] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(encounter: string, ...args: string[]) {
  return gm("encounter", ...args, "--encounter", encounter);
}

/** The encounter's typed state. */
async function state(encounter: string) {
  return expectOk(await enc(encounter, "show", "--json")).json!.state;
}

/** One combatant's `current` block. */
async function current(encounter: string, id: string) {
  return (await state(encounter)).combatants[id].current as {
    hp: number;
    structure: number;
    resources: Record<string, number>;
  };
}

/** Destroyed-item markers on a combatant (`destroyed:<key>` resource keys). */
function destroyedKeys(resources: Record<string, number>): string[] {
  return Object.keys(resources ?? {}).filter((k) => k.startsWith("destroyed:"));
}

/** A level-0 Everest pilot with no weapons; its unarmed strike deals the knockdown hit. */
async function weaponlessPilot(callsign: string, name: string, mechName: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!.pilotId as string;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", mechName, "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  return pilot;
}

test("system trauma: destroys the chosen weapon, gates it out of attacks, persists across encounters, repairs clear it", async () => {
  const atk = await weaponlessPilot("Reaper", "Jane Doe", "Hammerfall");

  // The defender: an Everest with an Assault Rifle on mount 0 (Main) and another on mount 1 (Flex).
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId as string;
  const dmechJson = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Sunderheart", "--json")).json!;
  const dmech = dmechJson.mechId as string;
  const dloadout = dmechJson.loadoutId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));
  for (const mount of ["0", "1"]) {
    expectOk(
      await gm("roster", "equip", "--pilot", def, "--mech", dmech, "--loadout", dloadout, "--mount", mount, "--slot", "0", "--weapon", "mw_assault_rifle"),
    );
  }

  // 1. Deploy adjacent. 2. Defender to 3 HP so the hit lands it on exactly 0.
  expectOk(await enc(ENC, "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc(ENC, "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc(ENC, "place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc(ENC, "place", "--combatant", "def", "--to", "1,0"));
  expectOk(await enc(ENC, "set-hp", "--combatant", "def", "--hp", "3"));

  // 3. The knockdown: 0 HP → 1 structure → System Trauma → mount 0 destroyed.
  const trauma = expectOk(await enc(ENC, "attack", "atk", "def", "--choice", "system_trauma:def:3=mount:0"));

  // 3b. The narrated receipt is the claim here, so this reads the human render. The DESTROYED
  // row names the item by kind and instance key; the advisory line names the weapon.
  for (const want of [
    "STRUCTURE Defender takes 1 structure damage.",
    "— Structure Damage   ",
    "→ System Trauma",
    "DESTROYED Defender loses a weapon (0:0).",
    "all weapons on mount 0 of Defender destroyed (Assault Rifle)",
  ]) {
    expect(trauma.stdout).toContain(want);
  }

  // 4. The destroyed marker is authoritative state, and only on mount 0's weapon.
  const afterTrauma = await current(ENC, "def");
  expect(afterTrauma.resources["destroyed:0:0"]).toBe(1);
  expect(afterTrauma.resources["destroyed:1:0"]).toBeUndefined();

  // 4b. A plain attack naming the destroyed weapon is a hard reject before any dice, with no
  // silent swap to the live sibling.
  expectOk(await enc(ENC, "activate-unit", "def"));
  const atkHpBefore = (await current(ENC, "atk")).hp;
  expectRejected(await enc(ENC, "attack", "def", "atk", "--weapon", "0:0"), "destroyed");
  expect((await current(ENC, "atk")).hp).toBe(atkHpBefore);

  // 5. Barrage can't name the destroyed weapon either.
  expectRejected(await enc(ENC, "barrage", "def", "--weapon", "0:0", "--mounts", "0:0", "--target", "atk"), "no weapon");
  expect((await current(ENC, "atk")).hp).toBe(atkHpBefore);

  // 6. The surviving Assault Rifle (1:0) still fires through the same Barrage wall. Neither
  // rejection drew a die: this consumes the 10,6 that follow the knockdown's rolls.
  expectOk(await enc(ENC, "barrage", "def", "--weapon", "1:0", "--mounts", "1:0", "--target", "atk", "--choice", "brace:atk=decline"));

  // 7. Commit writes destroyedItems into the roster's printed mech.
  const commit1 = expectOk(await enc(ENC, "commit", "--mech", "def", "--json")).json!;
  expect(commit1.committed[0].record.destroyedItems).toEqual(["0:0"]);

  // 8. Redeploy into a new encounter: the marker is re-seeded from printedMechs.
  expectOk(await enc(ENC2, "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "defB"));
  expect((await current(ENC2, "defB")).resources["destroyed:0:0"]).toBe(1);

  // 9. Full Repair clears the whole printed record (Core p.82).
  expectOk(await gm("roster", "full-repair", "--pilot", def, "--mech", dmech));

  // 10. Redeploy again: pristine, no destroyed markers, full HP and structure.
  expectOk(await enc(ENC3, "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "defC"));
  const pristine = await current(ENC3, "defC");
  expect(destroyedKeys(pristine.resources)).toEqual([]);
  expect(pristine.structure).toBe(4);
  expect(pristine.hp).toBe(10);

  // 11. Re-destroy the repaired weapon with the identical knockdown.
  const atk2 = await weaponlessPilot("Reaper2", "Jane Doe II", "Hammerfall II");
  expectOk(await enc(ENC3, "add", "--pilot", atk2, "--mech", "0", "--name", "Attacker2", "--combatant-id", "atk2"));
  expectOk(await enc(ENC3, "place", "--combatant", "atk2", "--to", "0,0"));
  expectOk(await enc(ENC3, "place", "--combatant", "defC", "--to", "1,0"));
  expectOk(await enc(ENC3, "set-hp", "--combatant", "defC", "--hp", "3"));
  expectOk(await enc(ENC3, "attack", "atk2", "defC", "--choice", "system_trauma:defC:3=mount:0"));
  expect((await current(ENC3, "defC")).resources["destroyed:0:0"]).toBe(1);

  // 12. Commit, then repair the one item: destroyedItems clears, structure stays at 3.
  expectOk(await enc(ENC3, "commit", "--mech", "defC"));
  const repaired = expectOk(await gm("roster", "repair", "--pilot", def, "--mech", dmech, "--item", "0:0", "--json")).json!;
  expect(repaired.printed.structure).toBe(3);
  expect(repaired.printed.destroyedItems ?? null).toBeNull();

  // 13. Redeploy: no destroyed marker, but the structure damage persists.
  expectOk(await enc(ENC4, "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "defD"));
  const itemRepaired = await current(ENC4, "defD");
  expect(itemRepaired.resources["destroyed:0:0"]).toBeUndefined();
  expect(itemRepaired.structure).toBe(3);
});
