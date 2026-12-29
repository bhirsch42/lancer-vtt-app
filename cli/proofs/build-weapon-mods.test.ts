/**
 * Weapon mods over the `lvtt roster` command surface (mech-systems-mods Phase 3). Ported from
 * `cli/scripts/build-weapon-mods.sh`.
 *
 * `attach-mod` / `detach-mod` on an Everest carrying an Assault Rifle (type "Rifle"): the mod's
 * SP is charged THROUGH its host weapon into `spUsed`, the post-mod weapon profile in
 * `roster show` carries the mod's added tags, the four attach gates reject over the wire (empty
 * slot, a second mod, a type-incompatible mod, over the SP budget), and detach is the symmetric
 * inverse.
 *
 * The pilot is level 6 with balor/nelson/tokugawa at rank 2, so the Everest's SP budget is 9
 * (frame sp 6 + grit 3). Gate 4 fills SP to 8 with three distinct systems (4 + 2 + 2): the
 * sp-4 one is `tg_unique`, so adding it twice would trip the Unique wall instead.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const EVEREST = "mf_standard_pattern_i_everest";
const RIFLE = "mw_assault_rifle"; // type "Rifle"
const MOD_FIT = "wm_nanocomposite_adaptation"; // sp 2, allowed Rifle, adds smart + seeking
const MOD_MELEE = "wm_thermal_charge"; // sp 2, allowed_types ["Melee"]
const SYS_A = "ms_deep_well_heat_sink"; // sp 4, Tokugawa 2, tg_unique
const SYS_B = "ms_pattern_a_jericho_deployable_cover"; // sp 2, GMS
const SYS_C = "ms_stable_structure"; // sp 2, GMS

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("weapon mods: SP charged through the host weapon, tags in the profile, four attach gates, detach inverts", async () => {
  // 1. Pilot + mech on the Everest, licenses earned, an Assault Rifle in mount 0 / slot 0.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Tinker", "--name", "Mara Voss", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Workhorse", "--json")).json!;
  const ids = ["--pilot", pilot.pilotId, "--mech", mech.mechId];
  const loadout = [...ids, "--loadout", mech.loadoutId];
  const slot00 = [...loadout, "--mount", "0", "--slot", "0"];
  expectOk(await gm("roster", "select-frame", ...ids, "--frame", EVEREST));
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  for (const license of ["balor", "nelson", "tokugawa"]) {
    expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", license, "--rank", "2"));
  }
  expectOk(await gm("roster", "equip", ...slot00, "--weapon", RIFLE));

  /** The active mech's spUsed and mount 0 / slot 0 (its modId and composed profile tags). */
  async function sheet(): Promise<{ spUsed: number; modId: string | null; tags: string[] }> {
    const m = expectOk(await gm("roster", "show", "--pilot", pilot.pilotId, "--json")).json!.pilot.mechs[0];
    const slot = m.mounts[0].slots[0];
    return {
      spUsed: m.stats.spUsed,
      modId: slot.modId,
      tags: (slot.profile?.tags ?? []).map((t: { id: string }) => t.id),
    };
  }

  // 2. Baseline: the rifle carries no SP, the slot is unmodded.
  const base = await sheet();
  expect(base.spUsed).toBe(0);
  expect(base.modId).toBeNull();

  // 3. Attach the Rifle-compatible mod within budget: its 2 SP flow through the host weapon,
  // and the composed profile gains its smart + seeking tags.
  expectOk(await gm("roster", "attach-mod", ...slot00, "--mod", MOD_FIT));
  const modded = await sheet();
  expect(modded.spUsed).toBe(2);
  expect(modded.modId).toBe(MOD_FIT);
  expect(modded.tags).toEqual(expect.arrayContaining(["tg_smart", "tg_seeking"]));
  expect(modded.tags.indexOf("tg_smart")).toBeLessThan(modded.tags.indexOf("tg_seeking"));

  // 4a. Gate 1: an empty slot (mount 1 / slot 0) can't take a mod.
  expectRejected(await gm("roster", "attach-mod", ...loadout, "--mount", "1", "--slot", "0", "--mod", MOD_FIT), "is empty");
  expect(await sheet()).toEqual(modded);

  // 4b. Gate 2: one mod per weapon.
  expectRejected(await gm("roster", "attach-mod", ...slot00, "--mod", MOD_FIT), `already holds mod ${MOD_FIT}`);
  expect(await sheet()).toEqual(modded);

  // 4c. Gate 3: a Melee mod doesn't fit a Rifle. Detach first so only the type-fit gate is in play.
  expectOk(await gm("roster", "detach-mod", ...slot00));
  expectRejected(await gm("roster", "attach-mod", ...slot00, "--mod", MOD_MELEE), "does not fit weapon");
  const unmodded = await sheet();
  expect(unmodded.spUsed).toBe(0);
  expect(unmodded.modId).toBeNull();

  // 4d. Gate 4: fill SP to 8 with three distinct systems, then the 2-SP mod (8 + 2 = 10 > 9) is
  // rejected by the mod gate.
  for (const system of [SYS_A, SYS_B, SYS_C]) expectOk(await gm("roster", "equip-system", ...loadout, "--system", system));
  const full = await sheet();
  expect(full.spUsed).toBe(8);
  expectRejected(await gm("roster", "attach-mod", ...slot00, "--mod", MOD_FIT), "sp used 10 would exceed budget 9");
  const afterOver = await sheet();
  expect(afterOver.spUsed).toBe(8);
  expect(afterOver.modId).toBeNull();

  // 5. Unwind the systems, attach the mod again, then detach it: the symmetric inverse.
  for (const system of [SYS_C, SYS_B, SYS_A]) expectOk(await gm("roster", "unequip-system", ...loadout, "--system", system));
  expectOk(await gm("roster", "attach-mod", ...slot00, "--mod", MOD_FIT));
  expect((await sheet()).spUsed).toBe(2);
  expectOk(await gm("roster", "detach-mod", ...slot00));
  const detached = await sheet();
  expect(detached.spUsed).toBe(0);
  expect(detached.modId).toBeNull();
});
