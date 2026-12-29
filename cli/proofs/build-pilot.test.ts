/**
 * Building a full pilot + mech over the `lvtt roster` command surface against a live server
 * (projects/cli-ws-client.md Phase 3, the agent-drivability proof for B3). Ported from
 * `cli/scripts/build-pilot.sh`.
 *
 * Ids minted by `create-*` come back in the `--json` record and are threaded into later calls,
 * as an agent would. Two illegal commands prove the reducer guardrails reject over the wire:
 * HASE over budget, and a Heavy weapon into a Main mount. Each rejection leaves the pilot
 * unchanged. The built pilot is read back with `roster show --json` and from the world's
 * `roster.json`, which the server writes through before it acks.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function showPilot(pilotId: string): Promise<JsonRecord> {
  return expectOk(await gm("roster", "show", "--pilot", pilotId, "--json")).json!.pilot;
}

test("build-pilot: create, level, HASE at the cap, frame and size-fit equips; over-budget HASE and a Heavy in Main are rejected", async () => {
  // 1. create pilot
  const created = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const pilot: string = created.pilotId;
  expect(pilot).toBeTruthy();

  // 2. level 2, HASE 2/1/1 (sum 4 = budget 2 + level 2, at the cap)
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  expectOk(await gm("roster", "set-skill", "--pilot", pilot, "--skill", "hull", "--value", "2"));
  expectOk(await gm("roster", "set-skill", "--pilot", pilot, "--skill", "agi", "--value", "1"));
  expectOk(await gm("roster", "set-skill", "--pilot", pilot, "--skill", "sys", "--value", "1"));
  const atCap = await showPilot(pilot);
  expect(atCap.level).toBe(2);
  expect(atCap.mechSkills).toEqual({ hull: 2, agi: 1, sys: 1, eng: 0 });
  expect(atCap.haseUsed).toBe(4);
  expect(atCap.haseBudget).toBe(4);

  // 3. ILLEGAL: eng 0 -> 1 would make HASE 5 > 4
  expectRejected(
    await gm("roster", "set-skill", "--pilot", pilot, "--skill", "eng", "--value", "1", "--json"),
    "total HASE 5 would exceed budget 4",
  );
  const afterHase = await showPilot(pilot);
  expect(afterHase.mechSkills).toEqual({ hull: 2, agi: 1, sys: 1, eng: 0 });
  expect(afterHase.haseUsed).toBe(4);

  // 4. create mech, select the Everest frame
  const mechRec = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Big Steve", "--json")).json!;
  const mech: string = mechRec.mechId;
  const loadout: string = mechRec.loadoutId;
  expect(mech).toBeTruthy();
  expect(loadout).toBeTruthy();
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  const equip = (mount: string, weapon: string, ...extra: string[]) =>
    gm("roster", "equip", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", mount, "--slot", "0", "--weapon", weapon, ...extra);
  const slotWeapon = (p: JsonRecord, mount: number) => p.mechs[0].mounts[mount].slots[0].weaponId;

  // 5. ILLEGAL: a Heavy weapon into the Main mount (index 0)
  expectRejected(await equip("0", "mw_heavy_machine_gun", "--json"), "mw_heavy_machine_gun (size Heavy) does not fit a Main slot");
  const afterSize = await showPilot(pilot);
  expect(afterSize.mechs[0].mounts[0].type).toBe("Main");
  expect(slotWeapon(afterSize, 0)).toBeNull();
  expect(slotWeapon(afterSize, 2)).toBeNull();

  // 6. size-fit equips: HMG into the Heavy mount (index 2), pistol into Main (index 0)
  expectOk(await equip("2", "mw_heavy_machine_gun"));
  expectOk(await equip("0", "mw_pistol"));

  // 7. the computed stat block, read back from the server
  const built = await showPilot(pilot);
  expect(built.callsign).toBe("Reaper");
  expect(built.name).toBe("Jane Doe");
  expect(built.mechs).toHaveLength(1);
  const m = built.mechs[0];
  expect(m.id).toBe(mech);
  expect(m.name).toBe("Big Steve");
  expect(m.frameId).toBe("mf_standard_pattern_i_everest");
  expect(m.mounts[2].type).toBe("Heavy");
  expect(slotWeapon(built, 2)).toBe("mw_heavy_machine_gun");
  expect(slotWeapon(built, 0)).toBe("mw_pistol");
  expect(m.violations).toEqual([]);

  // The artifact: the server wrote the built pilot through to <world>/roster.json.
  const rosterFile = await readFile(join(world.dir, "roster.json"), "utf8");
  expect(rosterFile).toContain(pilot);
  expect(rosterFile).toContain(mech);
  expect(rosterFile).toContain("mw_heavy_machine_gun");
  expect(rosterFile).toContain("mw_pistol");
});
