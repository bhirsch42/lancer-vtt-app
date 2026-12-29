/**
 * An intent the room resolves to an empty plan (a legitimate no-op) still gets an answer, so the
 * CLI settles instead of timing out. Activating Custom Paint Job and choosing "save" authors no
 * effect: the referee plans zero entries, and the room used to reply with nothing at all. The CLI
 * only noticed because it settled on the join burst's `undo_state`; once that stopped settling
 * round-trips (game-night-2026-09-23-bugs), the call hung to the 5s timeout and exited 3.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "noop";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

test("a no-op activation (Custom Paint Job, 'save') answers promptly and changes nothing", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ace", "--name", "Ace", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Survivor", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_custom_paint_job"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Hero", "--combatant-id", "hero"));
  const before = expectOk(await enc("show", "--json")).json!.state.combatants.hero;

  const started = Date.now();
  const r = expectOk(await enc("activate", "hero", "ms_custom_paint_job:0", "--choice", "custom_paint_job=save", "--json"));
  expect(Date.now() - started).toBeLessThan(2000);
  expect(r.json!.events).toEqual([]);
  expect(expectOk(await enc("show", "--json")).json!.state.combatants.hero).toEqual(before);
});
