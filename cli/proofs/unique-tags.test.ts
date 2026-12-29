/**
 * The Unique and AI loadout invariants over the `lvtt roster` surface (unique-tag-enforcement
 * Phase 2). Ported from `cli/scripts/unique-tags.sh`.
 *
 * The reducer hard-rejects a 2nd copy of a `tg_unique` item within its surface, and a 2nd `tg_ai`
 * system per mech, reading the tags off the compendium item (`packages/domain/src/loadoutInvariants.ts`,
 * the post-apply seam `equip_weapon` / `equip_system` / `attach_mod` consult). Core content carries
 * real tags, so no pack is needed.
 *
 * Subject choice (see the bash script's history): the Fuel Rod Gun and the Technophile NHPs are
 * talent-granted and so not manually equippable, which leaves the Autopod (HORUS Goblin I) as the
 * Unique weapon and OSIRIS (Goblin III) as the second AI. One Goblin III license covers both. The
 * Everest's 6 SP covers Personalizations (1) + COMP/CON unit (2) + OSIRIS (3), so the AI reject is
 * the AI gate and not an SP overflow. Two DIFFERENT AI systems isolate the AI gate from Unique
 * (every AI system is also `tg_unique`).
 *
 * Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const EVEREST = "mf_standard_pattern_i_everest"; // GMS frame (license-free): Main, Flex, Heavy mounts
const UNIQUE_WEAPON = "mw_autopod"; // HORUS Goblin I, size Main, tg_unique
const UNIQUE_SYSTEM = "ms_personalizations"; // GMS, sp 1, tg_unique (NOT tg_ai)
const AI_1 = "ms_comp_con_class_assistant_unit"; // GMS, sp 2, tg_ai + tg_unique
const AI_2 = "ms_osiris_class_nhp"; // HORUS Goblin III, sp 3, tg_ai + tg_unique (DIFFERENT id)

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("unique tags: a 2nd Unique weapon, a 2nd Unique system and a 2nd AI system are rejected", async () => {
  // 1. A pilot + mech on the GMS Everest, with one Goblin III license (level 3 buys 3 ranks).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada Vex", "--json")).json!.pilotId as string;
  const created = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Workhorse", "--json")).json!;
  const mech = created.mechId as string;
  const loadout = created.loadoutId as string;
  const ids = ["--pilot", pilot, "--mech", mech, "--loadout", loadout];
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", EVEREST));
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "3"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot, "--license", "goblin", "--rank", "3"));

  async function mechState(): Promise<JsonRecord> {
    return expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.mechs[0];
  }
  const weaponsOf = (m: JsonRecord): string[] =>
    m.mounts.flatMap((mount: JsonRecord) => mount.slots.map((s: JsonRecord) => s.weaponId)).filter((w: unknown) => w != null);
  const systemsOf = (m: JsonRecord): string[] => m.systems.map((s: JsonRecord) => s.id);

  // 2. UNIQUE WEAPON: one copy equips; a 2nd copy in another mount is rejected and lands nowhere.
  expectOk(await gm("roster", "equip", ...ids, "--mount", "0", "--slot", "0", "--weapon", UNIQUE_WEAPON));
  expect((await mechState()).mounts[0].slots[0].weaponId).toBe(UNIQUE_WEAPON);
  expectRejected(
    await gm("roster", "equip", ...ids, "--mount", "1", "--slot", "0", "--weapon", UNIQUE_WEAPON),
    `weapon ${UNIQUE_WEAPON} is Unique`,
  );
  const afterWeapon = await mechState();
  expect(weaponsOf(afterWeapon)).toEqual([UNIQUE_WEAPON]);
  expect(afterWeapon.mounts[1].slots[0].weaponId).toBeNull();

  // 3. UNIQUE SYSTEM: one copy equips; a 2nd copy is rejected and the system list is unchanged.
  expectOk(await gm("roster", "equip-system", ...ids, "--system", UNIQUE_SYSTEM));
  expect(systemsOf(await mechState())).toEqual([UNIQUE_SYSTEM]);
  expectRejected(await gm("roster", "equip-system", ...ids, "--system", UNIQUE_SYSTEM), `system ${UNIQUE_SYSTEM} is Unique`);
  expect(systemsOf(await mechState())).toEqual([UNIQUE_SYSTEM]);

  // 4. AI: one AI system equips; a 2nd, DIFFERENT AI system is rejected (one AI per mech).
  expectOk(await gm("roster", "equip-system", ...ids, "--system", AI_1));
  expect(systemsOf(await mechState())).toEqual([UNIQUE_SYSTEM, AI_1]);
  expectRejected(await gm("roster", "equip-system", ...ids, "--system", AI_2), "may install only one AI system");
  expect(systemsOf(await mechState())).toEqual([UNIQUE_SYSTEM, AI_1]);
});
