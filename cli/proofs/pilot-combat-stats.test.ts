/**
 * The pilot's on-foot combat block (`ComputedPilot.combat`, Lancer Core p.28 + p.74) over the
 * `lvtt roster` surface. Ported from `cli/scripts/pilot-combat-stats.sh`.
 *
 * A level-2 pilot (grit 1) reads the bare sheet: HP 6+grit, armor 0, evasion/e-def 10, speed 4,
 * size 0.5, save 10+grit, sensors 5, attack/tech = grit. Equipping an Assault Hardsuit adds armor
 * and HP and REPLACES evasion/e-def/speed (8/8/4, not additive). Swapping to a Light Hardsuit
 * drops the armor and replaces evasion to 10, not 20: the pinned replace-not-additive edge.
 *
 * No dice: nothing here rolls.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ASSAULT_HARDSUIT = "pg_assault_hardsuit"; // armor 1, hp+3, eva/edef/speed replace 8/8/4
const LIGHT_HARDSUIT = "pg_light_hardsuit"; // no armor, hp+3, eva/edef/speed replace 10/10/4

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function combat(pilotId: string): Promise<Record<string, number>> {
  return expectOk(await gm("roster", "show", "--pilot", pilotId, "--json")).json!.pilot.combat;
}

test("pilot combat stats: bare sheet, Assault Hardsuit armor + replace, Light Hardsuit replace-not-additive", async () => {
  // 1. A level-2 pilot (grit 1).
  const pilotId: string = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada Vex", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilotId, "--level", "2"));

  // 2. Bare on-foot sheet.
  const bare = await combat(pilotId);
  expect(bare.hp).toBe(7); // 6 + grit(1)
  expect(bare.armor).toBe(0);
  expect(bare.evasion).toBe(10);
  expect(bare.edef).toBe(10);
  expect(bare.speed).toBe(4);
  expect(bare.size).toBe(0.5);
  expect(bare.save).toBe(11); // 10 + grit, RAW p.74 (pilots-on-foot-combat D9.1)
  expect(bare.sensorRange).toBe(5);
  expect(bare.attackBonus).toBe(1); // = grit
  expect(bare.techAttack).toBe(1); // = grit

  // 3. Assault Hardsuit: armor and the replace-mode bonuses go live.
  expectOk(await gm("roster", "add-gear", "--pilot", pilotId, "--gear", ASSAULT_HARDSUIT));
  const assault = await combat(pilotId);
  expect(assault.hp).toBe(10); // 6 + grit(1) + pilot_hp(3)
  expect(assault.armor).toBe(1);
  expect(assault.evasion).toBe(8); // replace, not 10+8
  expect(assault.edef).toBe(8); // replace, not 10+8
  expect(assault.speed).toBe(4); // replace, not 4+4

  // 4. Swap to a Light Hardsuit: the pinned replace-not-additive edge.
  expectOk(await gm("roster", "remove-gear", "--pilot", pilotId, "--gear", ASSAULT_HARDSUIT));
  expectOk(await gm("roster", "add-gear", "--pilot", pilotId, "--gear", LIGHT_HARDSUIT));
  const light = await combat(pilotId);
  expect(light.hp).toBe(10); // 6 + grit(1) + pilot_hp(3)
  expect(light.armor).toBe(0); // no pilot_armor bonus
  expect(light.evasion).toBe(10); // replace to 10, NOT 10+10=20
  expect(light.edef).toBe(10); // replace to 10, NOT 10+10=20
  expect(light.speed).toBe(4); // replace to 4, NOT 4+4=8
});
