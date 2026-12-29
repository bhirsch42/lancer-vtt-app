/**
 * Attack narration over the `lvtt` command surface (`resolution-narration` Phase 1, 1.5). Ported from
 * `cli/scripts/attack-narration.sh`.
 *
 * `encounter attack` prints the shared narrator's story line plus receipt rows, not the old per-verb
 * ledger. This mirrors the narrator's "no-modifier hit" golden fixture
 * (`packages/rules/src/encounter/narrate/narrate.golden.test.ts`) with real content: a level-0
 * Everest firing a GMS Assault Rifle (1d6 kinetic, no accuracy tag) at a level-0 Everest (Evasion 8,
 * armor 0).
 *
 * It also pins a fix: the real resolver always populates `ToHitStep.statusAccuracy` (zeros when
 * nothing applies), and before `accuracyProvenanceRow` (`narrate.ts`) suppressed a net-0 row with
 * nothing to name, a zero-modifier attack printed a bare "0 Accuracy net" row. The row must be absent.
 *
 * The human render is the claim here, so the receipt lines are matched against stdout. The recorded
 * damage is also checked on `encounter show --json` state.
 *
 * Dice: d20=14 (hit vs Evasion 8, not a crit), then the rifle's 1d6 = 4.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "narr";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [14, 4] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function defenderHp(): Promise<number> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.def.current.hp;
}

test("attack-narration: a zero-modifier hit prints the narrator's story line and receipt, not the old ledger", async () => {
  // The attacker: level-0 Everest (Grit 0, +0 attack bonus) with a GMS Assault Rifle.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Attacker", "--name", "Ash Roe", "--json")).json!;
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk.pilotId, "--name", "Deadeye", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk.pilotId, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", atk.pilotId, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));

  // The defender: level-0 Everest (Evasion 8, armor 0).
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Defender", "--name", "Sam Roe", "--json")).json!;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def.pilotId, "--name", "Bulwark", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", def.pilotId, "--mech", dmech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // Both deployed well within the rifle's Range 10.
  expectOk(await enc("add", "--pilot", atk.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "def", "--to", "5,0"));
  const hpBefore = await defenderHp();

  // d20 14 (+0) vs Evasion 8: HIT. 1d6 = 4 kinetic, armor 0: 4 dealt. GM bypass, as in the script.
  const out = expectOk(await enc("attack", "atk", "def", "--weapon", "mw_assault_rifle")).stdout;
  const lines = out.split("\n");

  // The narrator's story line, outcome first.
  expect(out).toContain("Attacker fires the Assault Rifle at Defender — HIT, 4 damage.");
  // A bare TO HIT row: no accuracy or difficulty clause.
  expect(lines.some((l) => /^  TO HIT +d20 14 += 14 +beats Evasion 8$/.test(l))).toBe(true);
  // The pinned fix: no bare "0 Accuracy net" row on a genuinely zero-modifier attack.
  expect(lines.some((l) => /^ +0 Accuracy net$/.test(l))).toBe(false);
  // DAMAGE names the real weapon, the rolled face, and the total.
  expect(lines.some((l) => /^  DAMAGE +Assault Rifle +1d6 kinetic +\[4\] += 4$/.test(l))).toBe(true);
  // ARMOR names the target and its zero armor.
  expect(out).toContain("  ARMOR     Defender armor 0");
  // RESULT: the recorded damage taken.
  expect(out).toContain("  RESULT    Defender takes 4 damage.");
  // The old ledger headline is gone, so the narrator really gates this output.
  expect(out).not.toContain("HIT — 4 damage");

  // The receipt matches what the room recorded.
  expect(await defenderHp()).toBe(hpBefore - 4);
});
