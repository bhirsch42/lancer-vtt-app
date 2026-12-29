/**
 * The SHUT DOWN / BOOT UP reactor cycle over the `lvtt` command surface (Lancer Core pp.71-72,
 * shutdown-bootup-selfdestruct Phase 2 acceptance). Ported from `cli/scripts/shutdown-bootup-cycle.sh`.
 *
 * An overheated mech that Shuts Down clears its heat to 0 and gains the Shut Down status, which
 * makes it immune to tech: a quick-tech Invade against it is rejected before any dice. Boot Up
 * removes Shut Down, and the same Invade then lands (FRAGMENT SIGNAL: Impaired + Slowed, +2 Heat).
 * A Boot Up on a mech that is not Shut Down is rejected.
 *
 * Neither combatant is activated, so the encounter stays in setup and the action economy is inert;
 * the Quick/Full costs are proven in the unit and room suites. Everything runs as the GM, as the
 * script did. Only the post-Boot-Up Invade draws: one to-hit d20 of 15 vs E-DEFENSE 8 hits.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "shutdown-bootup-cycle";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 15, 15, 15, 15] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** A level-0 Everest fielded as `combatantId`. */
async function fieldEverest(o: { callsign: string; pilotName: string; mechName: string; name: string; combatantId: string }): Promise<void> {
  const { callsign, pilotName, mechName, name, combatantId } = o;
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", pilotName, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(
    await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
  );
  expectOk(
    await gm("encounter", "add", "--pilot", pilot.pilotId, "--mech", "0", "--name", name, "--combatant-id", combatantId, "--encounter", ENC),
  );
}

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function def(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.def;
}

function statusNames(c: JsonRecord): string[] {
  const statuses: Array<string | { name: string }> = c.statuses ?? [];
  return statuses.map((s) => (typeof s === "string" ? s : s.name));
}

test("shutdown clears heat and blocks tech; bootup restores tech-vulnerability; redundant bootup rejects", async () => {
  // 1. Deploy the caster and the defender within Sensors range. The Invade target must be hostile
  // (the willing-ally-Invade wall), so the GM moves def to the NPC side.
  await fieldEverest({ callsign: "Caster", pilotName: "Caster Pilot", mechName: "Attacker", name: "Caster", combatantId: "atk" });
  await fieldEverest({ callsign: "Reactor", pilotName: "Reactor Pilot", mechName: "Defender", name: "Defender", combatantId: "def" });
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));
  expectOk(await enc("set-controller", "def", "--gm", "--side", "npc"));

  // 2. Overheat def by GM fiat: 4 heat, not yet Shut Down.
  expectOk(await enc("set-heat", "--combatant", "def", "--heat", "4"));
  const hot = await def();
  expect(hot.current.heat).toBe(4);
  expect(statusNames(hot)).not.toContain("Shut Down");

  // 3. Shut Down clears heat to 0 and lands the status.
  expectOk(await enc("shutdown", "def"));
  const down = await def();
  expect(down.current.heat).toBe(0);
  expect(statusNames(down)).toContain("Shut Down");

  // 4. Invade on the Shut Down def is rejected by the tech-immunity gate: nothing lands.
  const rejected = expectRejected(await enc("quick-tech", "atk", "invade", "--target", "def"), "immune");
  expect(`${rejected.stdout}\n${rejected.stderr}`.toLowerCase()).toContain("rejected");
  const afterReject = await def();
  expect(statusNames(afterReject)).not.toContain("Impaired");
  expect(statusNames(afterReject)).not.toContain("Slowed");
  expect(afterReject.current.heat).toBe(0);
  expect(statusNames(afterReject)).toContain("Shut Down");

  // 5. Boot Up removes Shut Down.
  expectOk(await enc("bootup", "def"));
  expect(statusNames(await def())).not.toContain("Shut Down");

  // 6. The same Invade now lands: FRAGMENT SIGNAL applies Impaired + Slowed and 2 heat.
  expectOk(await enc("quick-tech", "atk", "invade", "--target", "def", "--choice", "invade_option=fragment_signal"));
  const hit = await def();
  expect(statusNames(hit)).toContain("Impaired");
  expect(statusNames(hit)).toContain("Slowed");
  expect(hit.current.heat).toBe(2);

  // 7. A redundant Boot Up on a mech that is not Shut Down is rejected, and changes nothing.
  const redundant = expectRejected(await enc("bootup", "def"), "not Shut Down");
  expect(`${redundant.stdout}\n${redundant.stderr}`.toLowerCase()).toContain("rejected");
  const final = await def();
  expect(statusNames(final)).not.toContain("Shut Down");
  expect(statusNames(final)).toEqual(statusNames(hit));
  expect(final.current.heat).toBe(2);
});
