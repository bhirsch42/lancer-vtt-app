/**
 * The imposed forced-save DC is the attacker frame's PRINTED Save Target + GRIT, not a hardcoded
 * `10 + grit` (`save-bonus-vs-save-target` Phase 1, `decisions/0163`). Ported from
 * `cli/scripts/raw-save-target.sh`.
 *
 * A level-12 pilot (grit 6) in a GORGON (printed Save Target 12, per `decisions/0122`'s data rule)
 * hits a level-0 Everest with Concussion Missiles. The on-hit `force_save` makes the defender roll
 * `d20 + HULL` (HULL 0 for a fresh pilot) against the attacker's frozen save target. The rider is
 * pack content, so the world stages the core-rulebook sidecar.
 *
 * The DC is bracketed from both sides by two rooms whose only difference is the save die: 17 fails
 * (Impaired lands, so DC >= 18) and 18 passes (no Impaired, so DC <= 18). The deleted `10 + grit`
 * formula froze 16 here, so room A is the red witness.
 *
 * Dice, per room: to-hit d20=10 (+6 = 16 >= evasion 8, not a crit), damage d3=2, then the save
 * d20 (17 in room A, 18 in room B).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC_A = "rst-a";
const ENC_B = "rst-b";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 2, 17, 10, 2, 18], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** The defender's HP and status names in one room. */
async function defender(enc: string): Promise<{ hp: number; statuses: string[] }> {
  const def = expectOk(await gm("encounter", "show", "--json", "--encounter", enc)).json!.state.combatants.def;
  return { hp: def.current.hp, statuses: (def.statuses ?? []).map((s: { name: string }) => s.name) };
}

test("raw save target: a Gorgon's forced save imposes DC 18 (printed 12 + grit 6) — 17 fails, 18 passes", async () => {
  // Attacker: level-12 pilot in a Gorgon with Concussion Missiles in Main mount 1.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Medusa", "--name", "Ada Vex", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "12"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Stonegaze", "--json")).json!;
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "gorgon", "--rank", "2"));
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "drake", "--rank", "2"));
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_gorgon"));
  expectOk(await gm("roster", "equip", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "1", "--slot", "0", "--weapon", "mw_concussion_missiles"));

  // Defender: level-0 Everest, HULL 0, so the save roll bonus is +0.
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Sunderheart", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  // One identical pair per room, distance 3 (inside Range 5, not adjacent).
  for (const enc of [ENC_A, ENC_B]) {
    expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", enc));
    expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", enc));
    expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", enc));
    expectOk(await gm("encounter", "place", "--combatant", "def", "--to", "3,0", "--encounter", enc));
  }

  // A — the red witness: save total 17 FAILS, so the DC is >= 18 (the old formula's 16 would pass).
  const beforeA = await defender(ENC_A);
  expect(beforeA.statuses).not.toContain("Impaired");
  expectOk(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--encounter", ENC_A));
  const afterA = await defender(ENC_A);
  expect(afterA.hp).toBe(beforeA.hp - 2); // the hit landed (d3=2), so the stream stayed in sync
  expect(afterA.statuses).toContain("Impaired");

  // B — the upper bound: save total 18 PASSES, so the DC is <= 18. Together: exactly 18.
  const beforeB = await defender(ENC_B);
  expect(beforeB.statuses).not.toContain("Impaired");
  expectOk(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--encounter", ENC_B));
  const afterB = await defender(ENC_B);
  expect(afterB.hp).toBe(beforeB.hp - 2);
  expect(afterB.statuses).not.toContain("Impaired");
});
