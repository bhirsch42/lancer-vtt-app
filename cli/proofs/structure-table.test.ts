/**
 * The STRUCTURE DAMAGE cascade over the `lvtt` command surface (combat-engine A3), and the narrated
 * text it prints (resolution-narration 3.2). Ported from `cli/scripts/structure-table.sh`.
 *
 * An attack that reduces a mech to 0 HP marks a structure point and rolls the Structure Damage
 * table (1d6 per marked point, lowest): here a Glancing Blow, so the Defender gains Impaired,
 * survives, and resets to full HP. The whole cascade is one resolution and undoes as one.
 *
 * The narrated lines are the claim of section 3b: the CLI prints the SAME shared narrator rows the
 * COMMS card does (the exact prose is locked in `narrate.golden.test.ts` against the same captured
 * step list). The story line reads `attacks Defender with the Unarmed strike` since
 * `comms-attack-reaction-cards` 2.3: the weaponless fallback strike is melee, and the script's
 * `fires the Unarmed strike` was the narrator bug that phase fixed.
 *
 * Mech vs mech (Everest, weaponless stock loadout → the resolver's fallback 1d6 kinetic strike),
 * fired by the GM on nobody's turn, as the script did. Dice: d20 15 (hits Evasion 8), damage d6 4
 * (Defender 1 HP → 0), structure check d6 6 → Glancing Blow.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "a3";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 6] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The Defender's HP, structure, and whether it is Impaired. */
async function defender(): Promise<{ hp: number; structure: number | undefined; impaired: boolean }> {
  const def = expectOk(await enc("show", "--json")).json!.state.combatants.def;
  return { hp: def.current.hp, structure: def.current.structure, impaired: (def.statuses ?? []).some((s: { name: string }) => s.name === "Impaired") };
}

test("structure table: a hit to 0 HP marks a structure point, rolls Glancing Blow, narrates it, and undoes as one", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Two combatants; the Defender starts at 4 STRUCTURE.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  const fresh = await defender();
  expect(fresh.structure).toBe(4);

  // 2. The Defender at 1 HP, so the next hit reduces it to 0.
  expectOk(await enc("set-hp", "--combatant", "def", "--hp", "1"));
  expect((await defender()).hp).toBe(1);

  // 3. The attack: 1d6=4 takes the Defender to 0 HP, cascading into a Structure Damage check.
  const attack = expectOk(await enc("attack", "atk", "def"));

  // 3b. The narrated text — the CLI prints the shared narrator's rows (script: five `grep -qF`s).
  for (const want of [
    "Attacker attacks Defender with the Unarmed strike — HIT, 4 damage. Defender loses 1 structure point.",
    "STRUCTURE Defender takes 1 structure damage.",
    "Defender — Structure Damage   1d6 [6]   3 structure left   → Glancing Blow",
    "STATUS    Defender gains Impaired",
    "HP        Defender regains 11 HP.",
  ]) {
    expect({ want, printed: attack.stdout.includes(want) }).toEqual({ want, printed: true });
  }
  // …and the OLD ledger line is replaced, not printed beside it (script: the leak guard).
  expect(attack.stdout).not.toContain("→ STRUCTURE: Glancing Blow");

  // 4. The synced state (the script printed it; the port asserts it): one structure down,
  // Impaired, and HP reset to full (11) before the hit's 3 excess damage lands — 8.
  const hit = await defender();
  expect(fresh.hp).toBe(11);
  expect(hit).toEqual({ hp: 8, structure: 3, impaired: true });

  // 5. Undo reverses the whole cascade: HP, structure, status.
  expectOk(await enc("undo"));
  expect(await defender()).toEqual({ hp: 1, structure: 4, impaired: false });
});
