/**
 * A spent Limited-SYSTEM charge survives commit → redeploy over the real ws path, and a Rest
 * (`roster repair --limited`) is what gives it back (`projects/pooled-limited-charge-redeploy.md`,
 * Lancer Core: "LIMITED X … [rules text omitted]").
 *
 * Every shipped Limited system freezes a POOLED cap, so the spend lands on the pool slot (the bare
 * item id `ms_pattern_a_smoke_charges`), not on the affordance key `…:0`. Before the fix the commit
 * captured nothing, the redeploy handed the charge back, and the Rest was rejected as "nothing to
 * replenish".
 *
 * No dice: Smoke Charges is a pure area-create. Everything runs as the GM.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const POOL = "ms_pattern_a_smoke_charges";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function combatant(enc: string, id: string): Promise<JsonRecord> {
  return expectOk(await gm("encounter", "show", "--encounter", enc, "--json")).json!.state.combatants[id];
}

test("a thrown Smoke Charge stays spent across commit → redeploy until repair --limited replenishes it", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Sam Vale", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Cloudbank", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", POOL));

  // Encounter 1: throw one charge, then commit.
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk", "--encounter", "fight-a"));
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "10,10", "--encounter", "fight-a"));
  expectOk(await gm("encounter", "activate-unit", "atk", "--encounter", "fight-a"));
  expectOk(await gm("encounter", "activate", "atk", `${POOL}:0`, "--site", "15,10", "--encounter", "fight-a"));
  expect((await combatant("fight-a", "atk")).current.affordanceState).toEqual({ [POOL]: { uses: 1 } });
  const commit = expectOk(await gm("encounter", "commit", "--encounter", "fight-a", "--json")).json!;
  expect(commit.committed).toHaveLength(1);
  expect(commit.committed[0].record).toEqual({ limitedSystemUsed: { [POOL]: 1 } });

  // Encounter 2: the charge is still spent.
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk", "--encounter", "fight-b"));
  expect((await combatant("fight-b", "atk")).current.affordanceState).toEqual({ [POOL]: { uses: 1 } });

  // Rest: the Limited replenish is accepted on a mech whose only spent charge is a system's.
  const repair = expectOk(await gm("roster", "repair", "--pilot", pilot, "--mech", mech.mechId, "--limited", "--json")).json!;
  expect(repair.printed).toEqual({ repairsRemaining: 3 });

  // Encounter 3: all three charges are back.
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk", "--encounter", "fight-c"));
  expect((await combatant("fight-c", "atk")).current.affordanceState?.[POOL]).toBeUndefined();
});
