/**
 * The license equip gate over the `lvtt roster` surface (license-rank-management Phase 2). Ported
 * from `cli/scripts/license-gate.sh`.
 *
 * The reducer hard-rejects selecting a frame or equipping a weapon/system above the pilot's EARNED
 * license rank, reading the required `(license, license_level)` off the compendium item (the single
 * gate in `packages/domain/src/licenses.ts`). A level-0 pilot cannot take the rank-2 Blackbeard
 * frame, the rank-1 Chain Axe or the rank-1 Synthetic Muscle Netting; GMS gear passes on the seeded
 * max-rank GMS license with no special case; earning Blackbeard rank 2 (`set-level` then
 * `set-license`) unblocks all three. Core content carries real license data, so no pack is needed.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const EVEREST = "mf_standard_pattern_i_everest"; // GMS frame (license-free)
const BB_FRAME = "mf_blackbeard"; // IPS-N frame, license `blackbeard` rank 2
const BB_WEAPON = "mw_chain_axe"; // size Main, license `blackbeard` rank 1
const BB_SYSTEM = "ms_synthetic_muscle_netting"; // sp 2, license `blackbeard` rank 1
const GMS_WEAPON = "mw_assault_rifle"; // GMS, size Main (always allowed)

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("license gate: unearned frame/weapon/system rejected, GMS passes, earning the rank unblocks", async () => {
  // 1. A level-0 pilot + mech holding only the seeded max-rank GMS license.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada Vex", "--json")).json!.pilotId as string;
  const created = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Workhorse", "--json")).json!;
  const mech = created.mechId as string;
  const loadout = created.loadoutId as string;
  const ids = ["--pilot", pilot, "--mech", mech];
  const slot00 = ["--loadout", loadout, "--mount", "0", "--slot", "0"];

  async function mechState(): Promise<JsonRecord> {
    return expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.mechs[0];
  }
  const slotWeapon = (m: JsonRecord) => m.mounts[0].slots[0].weaponId;

  // 2. GATE: the rank-2 Blackbeard frame is rejected, and the mech still has no frame.
  const frameBefore = (await mechState()).frameId;
  expectRejected(await gm("roster", "select-frame", ...ids, "--frame", BB_FRAME), "requires license blackbeard rank 2");
  expect((await mechState()).frameId).toBe(frameBefore);
  expect(frameBefore).not.toBe(BB_FRAME);

  // 3. The GMS Everest (always allowed) gives us mounts; GMS gear equips with no earned rank.
  expectOk(await gm("roster", "select-frame", ...ids, "--frame", EVEREST));
  expectOk(await gm("roster", "equip", ...ids, ...slot00, "--weapon", GMS_WEAPON));
  expect(slotWeapon(await mechState())).toBe(GMS_WEAPON);
  // Clear the slot so the licensed-weapon gate has an empty slot to test.
  expectOk(await gm("roster", "unequip", ...ids, ...slot00));
  expect(slotWeapon(await mechState())).toBeNull();

  // 4. GATE: the rank-1 Blackbeard weapon and system are rejected at level 0; nothing lands.
  expectRejected(await gm("roster", "equip", ...ids, ...slot00, "--weapon", BB_WEAPON), "requires license blackbeard rank 1");
  expect(slotWeapon(await mechState())).toBeNull();
  expectRejected(await gm("roster", "equip-system", ...ids, "--loadout", loadout, "--system", BB_SYSTEM), "requires license blackbeard rank 1");
  const afterRejects = await mechState();
  expect(afterRejects.systems).toEqual([]);
  expect(afterRejects.frameId).toBe(EVEREST);

  // 5. Earn the Blackbeard license: level 2, rank 2 (RAW: a frame unlocks at rank II).
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot, "--license", "blackbeard", "--rank", "2"));

  // 6. The same equips now succeed.
  expectOk(await gm("roster", "equip", ...ids, ...slot00, "--weapon", BB_WEAPON));
  expect(slotWeapon(await mechState())).toBe(BB_WEAPON);
  expectOk(await gm("roster", "equip-system", ...ids, "--loadout", loadout, "--system", BB_SYSTEM));
  expect((await mechState()).systems.map((s: JsonRecord) => s.id)).toContain(BB_SYSTEM);
  // Re-selecting the rank-2 Blackbeard frame passes too (clears the loadout, as designed).
  expectOk(await gm("roster", "select-frame", ...ids, "--frame", BB_FRAME));
  expect((await mechState()).frameId).toBe(BB_FRAME);
});
