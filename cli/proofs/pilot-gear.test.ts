/**
 * Pilot personal gear over `lvtt roster add-gear` / `remove-gear` (pilot-gear Phase 1, Lancer
 * Core p.34). Ported from `cli/scripts/pilot-gear.sh`.
 *
 * Pilot gear is the on-foot loadout, free of any LL/license gate. The only wall is the
 * per-category quantity cap from rules.json (2 weapon / 1 armor / 3 gear), enforced by the
 * `add_pilot_gear` reducer through `packages/domain/src/pilotGear.ts`. The category is derived
 * from the compendium item's `type` at gate time, never stored. Removing an item frees its slot.
 *
 * The claims run against unmodified core content (pilot_gear.json), and the gear list is read
 * back from `<world>/roster.json`, the file the server writes through to.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const WEAPON_1 = "pg_archaic_melee"; // type Weapon
const WEAPON_2 = "pg_archaic_ranged"; // type Weapon
const WEAPON_3 = "pg_light_a_c"; // type Weapon (the over-limit 3rd)
const ARMOR_1 = "pg_light_hardsuit"; // type Armor
const ARMOR_2 = "pg_assault_hardsuit"; // type Armor (the over-limit 2nd)
const GEAR_1 = "pg_corrective"; // type Gear
const GEAR_2 = "pg_frag_grenades"; // type Gear
const GEAR_3 = "pg_patch"; // type Gear
const GEAR_4 = "pg_stims"; // type Gear (the over-limit 4th)

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** The pilot's `gear` id list as the server wrote it to `<world>/roster.json`. */
async function heldGear(pilotId: string): Promise<string[]> {
  const roster = JSON.parse(await Bun.file(join(world.dir, "roster.json")).text());
  return roster.state.pilots[pilotId].gear;
}

test("pilot gear: license-free adds, per-category limits 2/1/3 reject the overflow, remove frees a slot", async () => {
  // A level-0 pilot: pilot gear needs no license rank.
  const pilot: string = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada Vex", "--json")).json!.pilotId;
  const add = (gear: string) => gm("roster", "add-gear", "--pilot", pilot, "--gear", gear);

  // Weapons: two fit, the 3rd is rejected.
  expectOk(await add(WEAPON_1));
  expectOk(await add(WEAPON_2));
  expectRejected(await add(WEAPON_3), "exceed the pilot weapon limit 2");
  expect(await heldGear(pilot)).toEqual([WEAPON_1, WEAPON_2]);

  // Armor: a full weapon bucket does not block it; one fits, the 2nd is rejected.
  expectOk(await add(ARMOR_1));
  expectRejected(await add(ARMOR_2), "exceed the pilot armor limit 1");
  expect(await heldGear(pilot)).toEqual([WEAPON_1, WEAPON_2, ARMOR_1]);

  // Gear: three fit, the 4th is rejected.
  expectOk(await add(GEAR_1));
  expectOk(await add(GEAR_2));
  expectOk(await add(GEAR_3));
  expectRejected(await add(GEAR_4), "exceed the pilot gear limit 3");
  expect(await heldGear(pilot)).toEqual([WEAPON_1, WEAPON_2, ARMOR_1, GEAR_1, GEAR_2, GEAR_3]);

  // Remove: dropping a weapon frees the slot the formerly-3rd weapon then fills.
  expectOk(await gm("roster", "remove-gear", "--pilot", pilot, "--gear", WEAPON_1));
  expectOk(await add(WEAPON_3));

  // The world folder holds exactly the surviving gear, in order.
  expect(await heldGear(pilot)).toEqual([WEAPON_2, ARMOR_1, GEAR_1, GEAR_2, GEAR_3, WEAPON_3]);
});
