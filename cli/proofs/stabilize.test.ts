/**
 * STABILIZE over the `lvtt` command surface (mech-stabilize Phase 1, Lancer Core p.70). Ported
 * from `cli/scripts/stabilize.sh`.
 *
 * Stabilize is a deterministic Full action (no dice): one primary, then optionally one secondary.
 *  - Cool: clear all heat and remove EXPOSED.
 *  - Patch: spend one Repair (the combat-scoped `repair_cap` resource) to restore all HP. It is
 *    hard-rejected at 0 repairs.
 *  - Secondary `clear-condition`: clear one listed condition on the actor (Impaired here; a
 *    Stunned mech can't take the action at all, `decisions/0062`).
 *
 * Every call is the GM's (the host key), as the bash harness's were.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "stabilize";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

function statusNames(combatant: { statuses?: { name: string }[] }): string[] {
  return (combatant.statuses ?? []).map((s) => s.name);
}

async function mech() {
  return expectOk(await enc("show", "--json")).json!.state.combatants.m;
}

test("stabilize: cool vents heat and Exposed, patch spends a repair for full HP, the secondary clears a condition, patch at 0 repairs is rejected", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Medic", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  const created = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Workhorse", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", created.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Workhorse", "--combatant-id", "m"));

  const ready = await mech();
  const maxHp: number = ready.base.maxHp;
  const repairCap: number = ready.current.resources.repair_cap;
  expect(repairCap).toBeGreaterThan(0);

  // A. Cool: heat 5 + Exposed → heat 0, Exposed gone.
  expectOk(await enc("set-heat", "--combatant", "m", "--heat", "5"));
  expectOk(await enc("status", "add", "--combatant", "m", "--status", "Exposed"));
  expect(statusNames(await mech())).toContain("Exposed");
  const a = expectOk(await enc("stabilize", "m", "--primary", "cool", "--json")).json!.state.combatants.m;
  expect(a.current.heat).toBe(0);
  expect(statusNames(a)).not.toContain("Exposed");

  // B. Patch: HP 4 → full, one repair spent.
  expectOk(await enc("set-hp", "--combatant", "m", "--hp", "4"));
  const b = expectOk(await enc("stabilize", "m", "--primary", "patch", "--json")).json!.state.combatants.m;
  expect(b.current.hp).toBe(maxHp);
  expect(b.current.resources.repair_cap).toBe(repairCap - 1);

  // C. Secondary clear-condition clears Impaired.
  expectOk(await enc("status", "add", "--combatant", "m", "--status", "Impaired"));
  expect(statusNames(await mech())).toContain("Impaired");
  const c = expectOk(
    await enc("stabilize", "m", "--primary", "cool", "--secondary", "clear-condition", "--status", "Impaired", "--json"),
  ).json!.state.combatants.m;
  expect(statusNames(c)).not.toContain("Impaired");

  // D. Patch at 0 repairs is rejected, and nothing changes.
  expectOk(await enc("resource", "set", "--combatant", "m", "--key", "repair_cap", "--value", "0"));
  expectOk(await enc("set-hp", "--combatant", "m", "--hp", "4"));
  expectRejected(await enc("stabilize", "m", "--primary", "patch"), "no repairs remaining");
  const d = await mech();
  expect(d.current.hp).toBe(4);
  expect(d.current.resources.repair_cap).toBe(0);
});
