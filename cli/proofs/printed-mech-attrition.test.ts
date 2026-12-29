/**
 * Printed-mech attrition: a mech's combat wear PERSISTS ACROSS ENCOUNTERS, so a lance fights a
 * string of fights on one finite Repair Cap (Lancer Core p. 82). Ported from
 * `cli/scripts/printed-mech-attrition.sh`.
 *
 *   1. deploy a mech into encounter A: it starts full, with Repair Cap at the computed max;
 *   2. damage HP, spend Repair Cap, and COMMIT the outcome back to the roster;
 *   3. deploy the SAME mech into encounter B: it carries the reduced HP and the spent cap;
 *   4. between fights, `roster repair` draws the cap down, and an over-cap spend is REJECTED
 *      with the record unchanged;
 *   5. `roster full-repair` clears the record, and the next deploy is pristine again.
 *
 * The Everest at LL2 with HULL 2 has Repair Cap 6 and a structure repair cost of 1.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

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

/** Deploy the pilot's mech 0 into `encounter` as `id`; return the deployed combatant's `current`. */
async function deploy(pilot: string, id: string, encounter: string) {
  const r = expectOk(
    await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--combatant-id", id, "--name", "Big Steve", "--encounter", encounter, "--json"),
  );
  return r.json!.state.combatants[id].current as { hp: number; structure: number; stress: number; heat: number; resources: Record<string, number> };
}

test("printed-mech attrition: wear carries across encounters, repairs draw the cap, over-cap is rejected, full repair resets", async () => {
  // Build a roster pilot + Everest mech (the deploy source).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  expectOk(await gm("roster", "set-skill", "--pilot", pilot, "--skill", "hull", "--value", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Big Steve", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Encounter A: full HP, full Repair Cap.
  const a = await deploy(pilot, "atk", "fight-a");
  expect(a.hp).toBe(15);
  expect(a.structure).toBe(4);
  expect(a.stress).toBe(4);
  expect(a.resources.repair_cap).toBe(6);

  // 2. HP → 5, spend 2 Repair Cap, then commit back to the roster.
  expectOk(await gm("encounter", "set-hp", "--combatant", "atk", "--hp", "5", "--encounter", "fight-a"));
  expectOk(await gm("encounter", "resource", "delta", "--combatant", "atk", "--key", "repair_cap", "--delta", "-2", "--encounter", "fight-a"));
  const commit = expectOk(await gm("encounter", "commit", "--encounter", "fight-a", "--json")).json!;
  expect(commit.skipped).toEqual([]);
  expect(commit.committed).toEqual([{ combatant: "atk", pilotId: pilot, mechId: mech, record: { hp: 5, repairsRemaining: 4 } }]);

  // 3. Encounter B: the same mech carries HP 5 and the spent cap.
  const b = await deploy(pilot, "atk2", "fight-b");
  expect(b.hp).toBe(5);
  expect(b.resources.repair_cap).toBe(4);

  // 4a. Repair HP: back to full, cap 4 → 3.
  const hp = expectOk(await gm("roster", "repair", "--pilot", pilot, "--mech", mech, "--hp", "--json")).json!;
  expect(hp.printed).toEqual({ repairsRemaining: 3 });

  // 4b. Repair structure (1 Repair each) until the cap runs out: 3 → 2 → 1 → 0, then rejected.
  for (const remaining of [2, 1, 0]) {
    const r = expectOk(await gm("roster", "repair", "--pilot", pilot, "--mech", mech, "--structure", "--json")).json!;
    expect(r.printed).toEqual({ repairsRemaining: remaining });
  }
  expectRejected(
    await gm("roster", "repair", "--pilot", pilot, "--mech", mech, "--structure"),
    "repairing structure costs 1 Repair(s) but only 0 of 6 remain",
  );
  // The rejection left the record unchanged: a fresh deploy still sees full HP and an empty cap.
  const drained = await deploy(pilot, "probe", "fight-check");
  expect(drained.hp).toBe(15);
  expect(drained.resources.repair_cap).toBe(0);

  // 5. Full Repair clears the record; the next deploy is pristine.
  expectOk(await gm("roster", "full-repair", "--pilot", pilot, "--mech", mech));
  const c = await deploy(pilot, "atk3", "fight-c");
  expect(c.hp).toBe(15);
  expect(c.structure).toBe(4);
  expect(c.stress).toBe(4);
  expect(c.resources.repair_cap).toBe(6);
});

/** A roster pilot at LL2 / HULL 2 with one Everest; returns its pilot and mech ids. */
async function everestPilot(callsign: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  expectOk(await gm("roster", "set-skill", "--pilot", pilot, "--skill", "hull", "--value", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `${callsign} Everest`, "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  return { pilot, mech };
}

test("encounter commit: one batch per commit, a re-commit warns and still commits, one roster undo reverts a two-mech commit", async () => {
  const a = await everestPilot("Guvna");
  const b = await everestPilot("Whiz");
  await deploy(a.pilot, "a", "fight-d");
  await deploy(b.pilot, "b", "fight-d");
  expectOk(await gm("encounter", "set-hp", "--combatant", "a", "--hp", "5", "--encounter", "fight-d"));
  expectOk(await gm("encounter", "set-hp", "--combatant", "b", "--hp", "9", "--encounter", "fight-d"));

  // First commit: both mechs written back, nothing recorded before it.
  const first = expectOk(await gm("encounter", "commit", "--encounter", "fight-d", "--json")).json!;
  expect(first.committed.map((c: { combatant: string }) => c.combatant).sort()).toEqual(["a", "b"]);
  expect(first.alreadyCommittedAt).toBeUndefined();

  // Re-commit: warns with the recorded time, and still commits.
  const again = expectOk(await gm("encounter", "commit", "--encounter", "fight-d"));
  expect(again.stdout).toMatch(/fight-d already committed at \d{4}-\d{2}-\d{2}T[\d:.]+Z/);
  expect(again.stdout).toContain("2 mech(s), 0 keyed NPC(s) and 0 pilot(s) on foot written back");

  // Undo the re-commit, then the first commit: each is one undo across both pilots' mechs.
  expectOk(await gm("roster", "undo", "--commit", "fight-d"));
  expect((await deploy(a.pilot, "a2", "fight-e")).hp).toBe(5);
  expectOk(await gm("roster", "undo", "--commit", "fight-d"));
  expect((await deploy(a.pilot, "a3", "fight-f")).hp).toBe(15);
  expect((await deploy(b.pilot, "b3", "fight-f")).hp).toBe(15);

  // The undo removed the record too, so committing again is a first commit.
  const fresh = expectOk(await gm("encounter", "commit", "--encounter", "fight-d", "--json")).json!;
  expect(fresh.alreadyCommittedAt).toBeUndefined();
  expect(fresh.committed).toHaveLength(2);
});
