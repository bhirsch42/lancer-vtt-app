/**
 * Resolver warnings reach the printed attack outcome (`resolver-warnings-wire-through` Phase 1).
 * Ported from `cli/scripts/resolver-warnings.sh`.
 *
 * `resolve()`'s advisory `warnings: string[]` rides engine → referee rider → wire
 * (`EncounterChangeMessage.resolution.warnings`) → `broadcastResolution` → CLI accumulation → the
 * `attack` verb's printed outcome. The GM applies "Stay of Execution" (damage-scope Immunity, RAW
 * p.68, content from the core-rulebook sidecar) to the Defender; the fallback strike hits but the
 * damage is suppressed entirely, and the CLI prints the resolver's `! … IMMUNE …` line saying why.
 *
 * The printed line is the claim (the wire-to-stdout pipe), so the render is asserted directly; the
 * no-damage outcome and the status are asserted on `encounter show --json` state.
 *
 * Dice: the to-hit d20 (15 + attack bonus 1 = 16 vs evasion 8, a non-crit hit), then the damage die.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "warn";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function defender(): Promise<{ hp: number; statuses: string[] }> {
  const def = expectOk(await enc("show", "--json")).json!.state.combatants.def;
  return { hp: def.current.hp, statuses: (def.statuses ?? []).map((s: { name: string }) => s.name) };
}

test("resolver-warnings: an attack on an IMMUNE target prints the resolver's IMMUNE warning and deals no damage", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));

  // The GM applies Stay of Execution (damage-scope + status-scope Immunity) to the Defender.
  expectOk(await enc("status", "add", "--combatant", "def", "--status", "Stay of Execution", "--expiry", "target_next_turn_end"));
  const before = await defender();
  expect(before.statuses).toContain("Stay of Execution");

  // The strike hits but the Defender is IMMUNE: the printed outcome carries the warning line.
  const attack = expectOk(await enc("attack", "atk", "def"));
  expect(attack.stdout).toMatch(/^\s*! Defender: IMMUNE to \w+ damage — no effect/m);

  // And the warning is true: no damage landed.
  expect((await defender()).hp).toBe(before.hp);
});
