/**
 * Area-attack line-of-sight exclusion over the `lvtt` command surface (los-attack-area-exclusion
 * Phase 1, Lancer Core p.64: Blast/Burst cover and line of sight are "calculated based on the
 * center", not the attacker). Ported from `cli/scripts/los-attack-area.sh`.
 *
 * A Blast whose origin cell has a clear sightline can still exclude a target it catches: a
 * sight-blocking wall between the blast center and that target drops it before damage, while
 * another caught target with a clear line from the center takes the hit normally.
 *
 * The weapon is `mw_missile_rack` (Range 10, Blast 1, Loading; no Seeking or Arcing). Not the
 * mortar: Arcing is LoS-exempt and would ignore the wall.
 *
 * Dice: the area damage pool rolls up front (base 2, crit-check draw 2, unused), then one to-hit
 * (15, hits, no crit) for the exposed target only. The sheltered target is dropped before it
 * would draw one.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "los-attack-area";
const MISSILE = "mw_missile_rack";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [2, 2, 15] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function hp(who: string): Promise<number> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return state.combatants[who].current.hp;
}

test("los-attack-area: a Blast target walled off from the blast center is excluded; a clear one is hit", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender Sheltered", "--combatant-id", "defSheltered"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender Exposed", "--combatant-id", "defExposed"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", MISSILE));

  // Aim cell 5,0 is distance 5 from atk (within Range 10). Both defenders are adjacent to it,
  // inside Blast 1.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "defSheltered", "--to", "5,1"));
  expectOk(await enc("place", "--combatant", "defExposed", "--to", "6,0"));
  const sheltered0 = await hp("defSheltered");
  const exposed0 = await hp("defExposed");

  // Wall the edge between the aim and defSheltered; the edge to defExposed stays clear.
  expectOk(await enc("edge", "set", "--a", "5,0", "--b", "5,1", "--blocks-sight"));

  expectOk(await enc("attack", "atk", "--cell", "5,0", "--weapon", MISSILE));

  expect(await hp("defSheltered")).toBe(sheltered0);
  const exposed1 = await hp("defExposed");
  expect(exposed1).toBeLessThan(exposed0);
  // 1d3+1 Explosive with the d3 on 2: 3 damage, no Armor on the Everest.
  expect(exposed1).toBe(exposed0 - 3);
});
