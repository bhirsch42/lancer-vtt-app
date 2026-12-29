/**
 * Signature damage type (developer ruling 2026-10-10, `ll1-readiness`): a held Set Damage Type pilot
 * weapon's damage type is a roster pick the spawn freezes onto the weapon.
 *
 *   1. a pilot holding Light Signature deploys on foot with it Variable;
 *   2. `roster gear-damage --gear pg_light_signature --damage energy` records the pick, and the next
 *      deploy's Light Signature is Energy;
 *   3. unheld gear is refused, an unknown type is a usage error, undo restores the pick and
 *      `--clear` puts the weapon back to Variable.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, expectRejected, type Lvtt } from "./harness";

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

/** Deploy the pilot on foot into `encounter`; its frozen Light Signature's damage type. */
async function signatureType(pilot: string, encounter: string): Promise<string> {
  const r = expectOk(await gm("encounter", "add", "--pilot", pilot, "--on-foot", "--combatant-id", "sig", "--encounter", encounter, "--json"));
  const weapons = r.json!.state.combatants.sig.base.weapons as { id: string; damage: { type: string } }[];
  return weapons.find((w) => w.id === "pg_light_signature")!.damage.type;
}

test("signature damage type: recorded on the roster, frozen at deploy, refused when malformed, undone and cleared", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Fire Horse", "--name", "Test", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "add-gear", "--pilot", pilot, "--gear", "pg_light_signature"));

  // 1. As printed.
  expect(await signatureType(pilot, "fight-a")).toBe("variable");

  // 2. Recorded, then frozen.
  expect(expectOk(await gm("roster", "gear-damage", "--pilot", pilot, "--gear", "pg_light_signature", "--damage", "Energy")).stdout).toContain("pg_light_signature: energy");
  expect(await signatureType(pilot, "fight-b")).toBe("energy");

  // 3. Refusals, undo, clear.
  expectRejected(await gm("roster", "gear-damage", "--pilot", pilot, "--gear", "pg_medium_signature", "--damage", "kinetic"), "doesn't hold");
  expectExit(await gm("roster", "gear-damage", "--pilot", pilot, "--gear", "pg_light_signature", "--damage", "burn"), 2);
  expectOk(await gm("roster", "gear-damage", "--pilot", pilot, "--gear", "pg_light_signature", "--damage", "kinetic"));
  expectOk(await gm("roster", "undo", "--pilot", pilot));
  expect(await signatureType(pilot, "fight-c")).toBe("energy");
  expectOk(await gm("roster", "gear-damage", "--pilot", pilot, "--gear", "pg_light_signature", "--clear"));
  expect(await signatureType(pilot, "fight-d")).toBe("variable");
});
