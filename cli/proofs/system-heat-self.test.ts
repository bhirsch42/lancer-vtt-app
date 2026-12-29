/**
 * Activated systems charge their printed Heat (Self), through the real server
 * (`projects/pack-entry-rules-fixes.md` finding 1.17). RAW: "HEAT X (SELF): Immediately after using
 * this weapon or system, the user takes X heat." lancer-data prints `tg_heat_self` 1 on Type-3
 * Projected Shield and 2 on Active Camouflage.
 *
 * Real Everests with each system genuinely equipped: activating Type-3 (nominating a character)
 * raises the user's heat by exactly 1 and leaves the nominee's alone; activating Active Camouflage
 * raises the user's heat by exactly 2. Neither draws dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "heat-self";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

async function heat(id: string): Promise<number> {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id].current.heat;
}

/** A pilot on a fresh Everest; returns the ids `equip-system` needs. */
async function everest(callsign: string): Promise<{ pilotId: string; mechId: string; loadoutId: string }> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign} rig`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return { pilotId: pilot.pilotId, mechId: mech.mechId, loadoutId: mech.loadoutId };
}

async function equip(m: { pilotId: string; mechId: string; loadoutId: string }, system: string): Promise<void> {
  expectOk(await gm("roster", "equip-system", "--pilot", m.pilotId, "--mech", m.mechId, "--loadout", m.loadoutId, "--system", system));
}

test("Type-3 Projected Shield: the user takes exactly 1 heat, the nominee none", async () => {
  const user = await everest("Herald");
  await equip(user, "ms_type_3_projected_shield"); // GMS, LL0
  const nominee = await everest("Rival");
  expectOk(await enc("add", "--pilot", user.pilotId, "--mech", "0", "--name", "Herald", "--combatant-id", "pu"));
  expectOk(await enc("add", "--pilot", nominee.pilotId, "--mech", "0", "--name", "Rival", "--combatant-id", "n"));
  expectOk(await enc("place", "--combatant", "pu", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "n", "--to", "3,0"));
  expectOk(await enc("activate-unit", "pu"));
  const before = { pu: await heat("pu"), n: await heat("n") };

  const after = expectOk(await enc("activate", "pu", "ms_type_3_projected_shield", "--target", "n", "--json")).json!.state;
  expect((after.combatants.n.statuses as { name: string }[]).map((s) => s.name)).toContain("Projected Shield");
  expect(after.combatants.pu.current.heat).toBe(before.pu + 1);
  expect(after.combatants.n.current.heat).toBe(before.n);
});

test("Active Camouflage: the user takes exactly 2 heat", async () => {
  const user = await everest("Ghost");
  // Metalmark LL3 content: level 6 affords license rank 3.
  expectOk(await gm("roster", "set-level", "--pilot", user.pilotId, "--level", "6"));
  expectOk(await gm("roster", "set-license", "--pilot", user.pilotId, "--license", "metalmark", "--rank", "3"));
  await equip(user, "ms_active_camouflage");
  expectOk(await enc("add", "--pilot", user.pilotId, "--mech", "0", "--name", "Ghost", "--combatant-id", "atk"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("activate-unit", "atk"));
  const before = await heat("atk");

  const after = expectOk(await enc("activate", "atk", "ms_active_camouflage", "--json")).json!.state;
  expect((after.combatants.atk.statuses as { name: string }[]).map((s) => s.name)).toContain("Invisible");
  expect(after.combatants.atk.current.heat).toBe(before + 2);
});
