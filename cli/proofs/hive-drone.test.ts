/**
 * HIVE DRONE (`ms_hive_drone`, Balor LL1) over the `lvtt` command surface (`ll1-drones` Phase 2):
 * the drone deploy rail through the REAL core-rulebook sidecar entry and the room's pre-dice gate.
 *
 * 1. A deploy outside the Everest's Sensors is REJECTED by the room (the row's frozen Sensors reach).
 * 2. A deploy within Sensors, well past adjacency, lands a Size-½ drone character on the deployer's side.
 * 3. Deployed, the row needs no site: Redeploy moves the drone to a recorded cell, Recall removes it.
 *
 * The GM pre-records the choose and redeploy-cell answers with `--choice`. No dice are drawn.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "hive";
const EVEREST = "mf_standard_pattern_i_everest";
const DRONE = "balor:hive_drone:0";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("hive drone: deploys within Sensors (not beyond), redeploys to a recorded cell, and recalls", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Balor", "--name", "Hive Pilot", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Swarm", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", EVEREST));
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "1"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "balor", "--rank", "1"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_hive_drone"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Balor", "--combatant-id", "balor"));
  expectOk(await enc("place", "--combatant", "balor", "--to", "0,0"));
  const sensors: number = (await state()).combatants.balor.base.sensors;
  expect(sensors).toBeGreaterThan(2);
  expectOk(await enc("activate-unit", "balor"));

  // 1. One space past Sensors: the room refuses before anything resolves.
  expectRejected(await enc("activate", "balor", "ms_hive_drone:0", "--site", `0,${sensors + 1}`), "outside balor's reach");
  expect((await state()).combatants[DRONE]).toBeUndefined();

  // 2. At the edge of Sensors.
  expectOk(await enc("activate", "balor", "ms_hive_drone:0", "--site", `0,${sensors}`));
  const s1 = await state();
  expect(s1.combatants[DRONE]).toMatchObject({ kind: "drone", pos: { x: 0, y: sensors }, current: { hp: 5 }, deployedFrom: { combatantId: "balor", entryId: "ms_hive_drone" }, auraProfile: { radius: 2, facets: ["ally_soft_cover"] } });
  expect(s1.combatants[DRONE].base).toMatchObject({ size: 0.5, allegiance: "pc" });
  expectOk(await enc("end-turn", "balor"));
  expectOk(await enc("end-round"));
  expectOk(await enc("set-activation", "--side", "pc"));

  // 3. Redeploy, then Recall, in later rounds (the row is once per turn).
  expectOk(await enc("activate-unit", "balor"));
  expectOk(await enc("activate", "balor", "ms_hive_drone:0", "--choice", "ms_hive_drone=redeploy", "--choice", "redeploy_object:hive_drone=2,2"));
  expect((await state()).combatants[DRONE].pos).toMatchObject({ x: 2, y: 2 });
  expectOk(await enc("end-turn", "balor"));
  expectOk(await enc("end-round"));
  expectOk(await enc("set-activation", "--side", "pc"));
  expectOk(await enc("activate-unit", "balor"));
  expectOk(await enc("activate", "balor", "ms_hive_drone:0", "--choice", "ms_hive_drone=recall"));
  expect((await state()).combatants[DRONE]).toBeUndefined();
});
