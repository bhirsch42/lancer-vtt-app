/**
 * Pilot wear: a roster pilot's on-foot HP PERSISTS ACROSS ENCOUNTERS (`pilot-wear`), the way a
 * printed mech's wear does.
 *
 *   1. deploy a pilot on foot into encounter A: full HP;
 *   2. damage it and COMMIT: the roster carries `currentHp`, and `roster show` prints it;
 *   3. deploy the same pilot into encounter B: it carries the reduced HP;
 *   4. `roster set-pilot-hp` sets it by hand (a Rest), refuses a fraction, and `--clear` restores
 *      full, so the next deploy is pristine.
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

/** Deploy the pilot on foot into `encounter` as `id`; return its HP. */
async function deploy(pilot: string, id: string, encounter: string): Promise<number> {
  const r = expectOk(await gm("encounter", "add", "--pilot", pilot, "--on-foot", "--combatant-id", id, "--encounter", encounter, "--json"));
  return r.json!.state.combatants[id].current.hp as number;
}

test("pilot wear: on-foot HP carries across encounters, and the GM sets or clears it by hand", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Aurelio", "--name", "Principe Aurelio Ardent", "--json")).json!.pilotId as string;

  // 1. Encounter A: full HP.
  expect(await deploy(pilot, "prince", "fight-a")).toBe(6);

  // 2. One damage, then commit.
  expectOk(await gm("encounter", "set-hp", "--combatant", "prince", "--hp", "5", "--encounter", "fight-a"));
  const commit = expectOk(await gm("encounter", "commit", "--encounter", "fight-a", "--json")).json!;
  expect(commit.pilots).toEqual([{ combatant: "prince", pilotId: pilot, hp: 5, maxHp: 6 }]);
  expect(expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.currentHp).toBe(5);
  expect(expectOk(await gm("roster", "show", "--pilot", pilot)).stdout).toContain("HP 5/6");

  // 3. Encounter B carries it.
  expect(await deploy(pilot, "prince", "fight-b")).toBe(5);

  // 4. By hand: set, refuse a negative, clear.
  expectOk(await gm("roster", "set-pilot-hp", "--pilot", pilot, "--hp", "3"));
  expect(await deploy(pilot, "prince", "fight-c")).toBe(3);
  expectRejected(await gm("roster", "set-pilot-hp", "--pilot", pilot, "--hp", "2.5"), "whole number");
  expectOk(await gm("roster", "set-pilot-hp", "--pilot", pilot, "--clear"));
  expect(expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.currentHp).toBe(6);
  expect(await deploy(pilot, "prince", "fight-d")).toBe(6);
});
