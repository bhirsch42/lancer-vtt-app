/**
 * Area-attack narration over the `lvtt` command surface (`resolution-narration` Phase 2.1). Ported
 * from `cli/scripts/area-narration.sh`.
 *
 * A multi-target AREA attack prints ONE narrated story line naming the template's shape and every
 * caught target's own outcome, then one `vs <target>` receipt block each, replacing the old
 * `<SHAPE> — N targets (…)` tally (`aoe-attack-headline` D1). The `--json` record is untouched by
 * narration: `targets[]` still carries one entry per caught target (D2).
 *
 * The human render is the claim here, so the first half asserts on stdout lines. The fixture is a
 * real GMS Mortar (`mw_mortar`, Blast 1, 1d6+1 Explosive, not Loading) fired through a real
 * backend, the live half of `narrate.golden.test.ts`'s `REAL_MORTAR_BLAST_STEPS`.
 *
 * Dice, drawn in the engine's order: the shared area pool first (base 1d6 = 4, crit-extension
 * 1d6 = 6), then one d20 per caught target in id order (t1 20 CRIT → 7, t2 12 hit → 5, t3 3 miss).
 * Scripted twice: once for the text room, once for the `--json` room.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "areanarr";
const ENC2 = "areanarr-json";
const MORTAR = "mw_mortar";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [4, 6, 20, 12, 3, 4, 6, 20, 12, 3] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** Gunner at (0,0) with the Mortar on its combat base; t1@(5,5) is aimed, t2@(6,6) and t3@(4,4) are Chebyshev 1 from it. */
async function deployBlast(enc: string, pilotId: string) {
  const e = (...args: string[]) => gm("encounter", ...args, "--encounter", enc);
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk"));
  expectOk(await e("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await e("edit-base", "--combatant", "atk", "--weapon", MORTAR));
  for (const i of [1, 2, 3]) {
    expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", `Target ${i}`, "--combatant-id", `t${i}`));
  }
  expectOk(await e("move", "--combatant", "t1", "--to", "5,5"));
  expectOk(await e("move", "--combatant", "t2", "--to", "6,6"));
  expectOk(await e("move", "--combatant", "t3", "--to", "4,4"));
}

async function targetHp(enc: string): Promise<{ t1: number; t2: number; t3: number }> {
  const state = expectOk(await gm("encounter", "show", "--encounter", enc, "--json")).json!.state;
  const hp = (id: string): number => state.combatants[id].current.hp;
  return { t1: hp("t1"), t2: hp("t2"), t3: hp("t3") };
}

test("area-narration: a Blast 1 Mortar narrates one story line + per-target receipts; --json targets[] unchanged", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  // Level 6 ⇒ Grit 3 ⇒ a +3 attack bonus, matching the golden fixture's capture.
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // --- The text room: printed WITHOUT --json, the text a GM actually reads.
  await deployBlast(ENC, pilot.pilotId);
  const hpBefore = await targetHp(ENC);
  const out = expectOk(await gm("encounter", "attack", "atk", "--cell", "5,5", "--weapon", MORTAR, "--encounter", ENC)).stdout;
  const lines = out.split("\n");

  // 1. One story line naming the Blast 1 template and each target's own outcome and damage.
  expect(out).toContain("Gunner fires the Mortar (Blast 1) — Target 1 CRITICAL HIT 7, Target 2 HIT 5, Target 3 MISS.");
  // 2. No cross-target total (12) printed as a damage figure (`d20 12` is t2's own roll and is fine).
  expect(out).not.toMatch(/takes 12 damage|— .*(HIT|MISS) 12/);
  // 3. One `vs <target>` divider per caught target, flush at the label column.
  for (const t of ["Target 1", "Target 2", "Target 3"]) {
    expect(lines).toContain(`  vs ${t}`);
  }
  // 4. Each target's own rows read only that target's steps.
  const hasLine = (re: RegExp) => lines.some((l) => re.test(l));
  expect(hasLine(/^  TO HIT +d20 20 +\+ 3 attack bonus += 23 +beats Evasion 8$/)).toBe(true);
  expect(hasLine(/^  DAMAGE +Mortar +1d6\+1 explosive, crit +\[6\] \+ 1 += 7$/)).toBe(true);
  expect(hasLine(/^  RESULT +Target 1 takes 7 damage\.$/)).toBe(true);
  expect(hasLine(/^  DAMAGE +Mortar +1d6\+1 explosive +\[4\] \+ 1 += 5$/)).toBe(true);
  expect(hasLine(/^  RESULT +Target 2 takes 5 damage\.$/)).toBe(true);
  // 5. The missed target gets no RESULT row.
  expect(hasLine(/^  RESULT +Target 3/)).toBe(false);
  // 6. The old `BLAST — 3 targets (…)` ledger tally is replaced, not duplicated.
  expect(out).not.toMatch(/BLAST — 3 targets/);
  // 7. The engine's attack-ordinal bookkeeping renders nothing.
  expect(out).not.toContain("attack_ordinal");

  // State behind the render: the printed damage is what landed.
  const hpAfter = await targetHp(ENC);
  expect(hpAfter).toEqual({ t1: hpBefore.t1 - 7, t2: hpBefore.t2 - 5, t3: hpBefore.t3 });

  // --- The --json room: narration is stdout-only, targets[] still carries one entry per target.
  await deployBlast(ENC2, pilot.pilotId);
  const r = expectOk(await gm("encounter", "attack", "atk", "--cell", "5,5", "--weapon", MORTAR, "--encounter", ENC2, "--json")).json!;
  expect(Array.isArray(r.targets)).toBe(true);
  expect(r.targets).toHaveLength(3);
  const [a, b, c] = r.targets;
  expect({ target: a.target, outcome: a.outcome, damage: a.damage }).toEqual({ target: "t1", outcome: "crit", damage: 7 });
  expect({ target: b.target, outcome: b.outcome, damage: b.damage }).toEqual({ target: "t2", outcome: "hit", damage: 5 });
  expect({ target: c.target, outcome: c.outcome, damage: c.damage }).toEqual({ target: "t3", outcome: "miss", damage: 0 });
  expect(r.hit).toBeUndefined();
  expect(r.damage).toBeUndefined();
});
