/**
 * Archaic over the `lvtt` command surface (`ll1-readiness` 3.1, Core p.105: "This weapon is
 * old-fashioned and can't harm mechs").
 *
 * An on-foot pilot carrying Archaic Ranged (Range 5, 1 kinetic) shoots a mech and hits: the mech's
 * HP is unchanged and the result says the weapon can't harm mechs. The same shot at another pilot on
 * foot deals its 1.
 *
 * Dice: each shot's to-hit d20 18 (the damage is flat, so nothing else is drawn).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "archaic";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 18], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);
const hp = async (id: string): Promise<number> => expectOk(await enc("show", "--json")).json!.state.combatants[id].current.hp;

async function pilot(callsign: string): Promise<string> {
  return expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId as string;
}

test("archaic: a hit on a mech deals nothing, the same hit on a pilot on foot deals its 1", async () => {
  const archer = await pilot("Archer");
  expectOk(await gm("roster", "add-gear", "--pilot", archer, "--gear", "pg_archaic_ranged"));
  const mechPilot = await pilot("Plate");
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", mechPilot, "--name", "Plate", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", mechPilot, "--mech", mechId, "--frame", "mf_standard_pattern_i_everest"));
  const walker = await pilot("Walker");

  expectOk(await enc("add", "--pilot", archer, "--on-foot", "--name", "Archer", "--combatant-id", "archer"));
  expectOk(await enc("add", "--pilot", mechPilot, "--mech", "0", "--name", "Plate", "--combatant-id", "plate"));
  expectOk(await enc("add", "--pilot", walker, "--on-foot", "--name", "Walker", "--combatant-id", "walker"));
  expectOk(await enc("place", "--combatant", "archer", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "plate", "--to", "3,0"));
  expectOk(await enc("place", "--combatant", "walker", "--to", "0,3"));

  const plateBefore = await hp("plate");
  const shot = expectOk(await enc("attack", "archer", "plate", "--weapon", "pg_archaic_ranged")).stdout;
  expect(shot).toContain("can't harm mechs");
  expect(await hp("plate")).toBe(plateBefore);

  const walkerBefore = await hp("walker");
  expectOk(await enc("attack", "archer", "walker", "--weapon", "pg_archaic_ranged"));
  expect(await hp("walker")).toBe(walkerBefore - 1);
});
