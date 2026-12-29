/**
 * Cover folded into the to-hit roll over the `lvtt` command surface (`cover-to-hit-fold`, Core
 * p.66). Ported from `cli/scripts/cover-to-hit.sh`.
 *
 * The target's terrain cover degree is folded into the ranged to-hit's net accuracy (soft = -1
 * Difficulty) instead of being a manual `--acc` chore:
 *  1. the SAME Assault Rifle shot, without and then with an interposing soft-cover cell, shows the
 *     narrator's `soft cover −1` clause only when the cell is in play, and draws the one extra
 *     Difficulty d6 that clause stands for;
 *  2. a melee Charged Blade attack on a target `los` reports in soft cover is unaffected
 *     (RAW: ranged only);
 *  3. `encounter los` (the same `terrainVisibility` seam the fold reads) reports the same degree.
 *
 * The printed roll breakdown is the script's claim, so the render is asserted directly; the dice
 * stream makes the fold visible in typed state too, because the Difficulty die is drawn from the
 * same stream as damage. Seeking and Blast-origin branches live in `resolve.cover.test.ts`.
 *
 * Dice (draw order):
 *  - attack 1 (no cover, rifle vs def): d20 15, damage d6 4                    → 15,4
 *  - attack 2 (soft cover, rifle vs def): d20 15, Difficulty d6 3, damage d6 4  → 15,3,4
 *  - attack 3 (melee blade vs def2): d20 15, damage d3 2 (+3), no Difficulty die → 15,2
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// No "cover" in the room id: the melee check below greps the whole render for it.
const ENC = "ctf";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 15, 3, 4, 15, 2] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function hp(): Promise<{ def: number; def2: number }> {
  const cs = expectOk(await enc("show", "--json")).json!.state.combatants;
  return { def: cs.def.current.hp, def2: cs.def2.current.hp };
}

async function buildMech(callsign: string, name: string, mechName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return { pilotId: pilot.pilotId as string, mechId: mech.mechId as string, loadoutId: mech.loadoutId as string };
}

test("cover-to-hit: soft cover folds -1 Difficulty into a ranged shot, melee ignores it, los agrees", async () => {
  // Attacker: level-2 Everest with a ranged Assault Rifle (Main) and a melee Charged Blade (Flex).
  const atk = await buildMech("Marksman", "Ash Roe", "Deadeye");
  const equip = (mount: string, weapon: string) =>
    gm("roster", "equip", "--pilot", atk.pilotId, "--mech", atk.mechId, "--loadout", atk.loadoutId, "--mount", mount, "--slot", "0", "--weapon", weapon);
  expectOk(await equip("0", "mw_assault_rifle"));
  expectOk(await equip("1", "mw_charged_blade"));
  const def = await buildMech("Target", "Sam Roe", "Bulwark");

  // atk (0,0); def (2,0) is the ranged target; def2 (1,1) is adjacent, the fresh melee target.
  expectOk(await enc("add", "--pilot", atk.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("add", "--pilot", def.pilotId, "--mech", "0", "--name", "Defender2", "--combatant-id", "def2"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "def2", "--to", "1,1"));
  const start = await hp();

  // Attack 1: no terrain, so no cover clause and no Difficulty die; the d6 4 is the damage.
  const out1 = expectOk(await enc("attack", "atk", "def", "--weapon", "mw_assault_rifle")).stdout;
  expect(out1).not.toContain("Diff (");
  expect(out1).not.toContain("cover");
  expect(out1).toContain("HIT, 4 damage");
  const afterShot1 = await hp();
  expect(afterShot1.def).toBe(start.def - 4);

  // A soft-cover cell at (1,0), directly between atk and def.
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--cover", "soft"));
  expect(expectOk(await enc("show", "--json")).json!.state.terrain["1,0"]).toEqual({ tile: "custom", properties: { cover: "soft" } });

  // los reads the same seam the fold reads.
  const los = expectOk(await enc("los", "--from", "atk", "--to", "def", "--json")).json!;
  expect(los.result).toEqual({ visible: true, cover: "soft" });

  // Attack 2: same shot, cover now in play. The narrator names the soft cover, the Difficulty d6
  // (3) is drawn, and damage takes the NEXT die (4). Without the fold the 3 would be the damage.
  const out2 = expectOk(await enc("attack", "atk", "def", "--weapon", "mw_assault_rifle")).stdout;
  expect(out2).toContain("soft cover −1");
  expect(out2).toContain("− 3 Difficulty die");
  expect(out2).toContain("HIT, 4 damage");
  const afterShot2 = await hp();
  expect(afterShot2.def).toBe(afterShot1.def - 4);

  // Attack 3: melee vs def2 with soft cover that the SAME ranged fold would read. The script's
  // (1,0) cell is not on the atk(0,0)->def2(1,1) diagonal, so on its own it left this section
  // vacuous; painting def2's own cell soft puts def2 in cover by occupancy (Core p.66: a target
  // standing on a cover cell is obscured), and `los` is asserted first so the precondition
  // can't silently go away. Melee still gets no cover clause and no Difficulty die (RAW: cover
  // affects ranged attacks only).
  expectOk(await enc("terrain", "set", "--cell", "1,1", "--cover", "soft"));
  const los2 = expectOk(await enc("los", "--from", "atk", "--to", "def2", "--json")).json!;
  expect(los2.result).toEqual({ visible: true, cover: "soft" });
  // Damage: mw_charged_blade is 1d3+3, and the last scripted face (2) is its damage die, so the
  // hit deals 2 + 3 = 5. That proves the 2 went to damage, i.e. no Difficulty die was drawn
  // ahead of it (a Difficulty d6 would have taken the 2 and exhausted the stream).
  const out3 = expectOk(await enc("attack", "atk", "def2", "--weapon", "mw_charged_blade")).stdout;
  expect(out3.toLowerCase()).not.toContain("cover");
  expect(out3).not.toContain("Difficulty");
  expect(out3).toContain("HIT, 5 damage");
  const afterMelee = await hp();
  expect(afterMelee.def2).toBe(start.def2 - 5);
  expect(afterMelee.def).toBe(afterShot2.def);
});
