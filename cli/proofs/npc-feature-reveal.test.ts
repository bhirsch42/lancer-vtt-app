/**
 * A masked NPC's features reveal as they are used (`decisions/0207`,
 * `npc-feature-reveal-on-use` Phase 4), over the `lvtt` command surface against real content: two
 * class-tier Assaults spawned from the NPC pack through the real freeze, the shipped core-rulebook
 * sidecar for Hunker Down.
 *
 * - The first shot's receipt names the Heavy Assault Rifle (it read `undisclosed weapon` before
 *   this project), and `encounter show --json` carries the rifle on the shooter's
 *   `revealedFeatureIds`. The second Assault's set stays empty: reveal is per unit (D1).
 * - `encounter undo` takes the shot and the reveal back together.
 * - A PC's hit on the Assault, answered with Hunker Down, reveals the reaction (a spend, not a
 *   rider: the reveal reads it off the primary's batch).
 *
 * Dice: each Assault shot draws its d20 then the Engaged Difficulty d6 (15, 4; twice: the shot, then the
 * re-fire after undo); the PC's unarmed strike halts on the Hunker Down offer after its
 * d20, then resumes with d20 + d6. The PC strikes on its own activation, as `prove-npc-features`
 * §11 does; the Assault fires as the GM on nobody's turn.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-reveal";
const RIFLE = "npcf_heavy_assault_rifle_assault";
const HUNKER = "npcf_hunker_down_assault";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 15, 4, 15, 15, 5], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const e = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

async function show(): Promise<JsonRecord> {
  return expectOk(await e("show", "--json")).json!.state;
}

/** The receipt alone: everything before the GM's trailing state listing (`encounter <id> — `), which names the real loadout by design. */
function receiptOf(out: string): string {
  const lines = out.split("\n");
  const end = lines.findIndex((l) => l.startsWith("encounter "));
  expect(end).toBeGreaterThan(0);
  return lines.slice(0, end).join("\n");
}

test("npc-feature-reveal: the first shot names and reveals its weapon on that unit only; undo un-reveals; Hunker Down reveals itself when spent", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reveal", "--name", "Reveal Tester", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Target", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await e("add", "--npc", "npcc_assault", "--name", "Assault A", "--combatant-id", "a1"));
  expectOk(await e("add", "--npc", "npcc_assault", "--name", "Assault B", "--combatant-id", "a2"));
  expectOk(await e("add", "--pilot", pilot, "--mech", "0", "--name", "Target", "--combatant-id", "pc"));
  expectOk(await e("place", "--combatant", "a1", "--to", "0,0"));
  expectOk(await e("place", "--combatant", "a2", "--to", "0,2"));
  expectOk(await e("place", "--combatant", "pc", "--to", "1,0"));

  const before = await show();
  const weapons = (before.combatants.a1.base.weapons as { id: string; name: string }[]).map((w) => w.id);
  expect(weapons).toContain(RIFLE);
  expect(before.combatants.a1.revealedFeatureIds).toBeUndefined();

  // 1. The Assault fires its rifle at the PC. The receipt names it; the set holds it.
  const shot = expectOk(await e("attack", "a1", "pc", "--weapon", `npc:${weapons.indexOf(RIFLE)}`, "--choice", "brace:pc=decline")).stdout;
  const receipt = receiptOf(shot);
  expect(receipt).toMatch(/^ {2}DAMAGE +Heavy Assault Rifle +/m);
  expect(receipt).not.toContain("undisclosed");
  const afterShot = await show();
  expect(afterShot.combatants.a1.revealedFeatureIds).toEqual([RIFLE]);
  expect(afterShot.combatants.a2.revealedFeatureIds).toBeUndefined();

  // 2. Undo takes the shot and the reveal back as one unit.
  expectOk(await e("undo"));
  const undone = await show();
  expect(undone.combatants.a1.revealedFeatureIds).toBeUndefined();
  expect(undone.combatants.pc.current.hp).toBe(before.combatants.pc.current.hp);

  // 3. Fire again so the rifle is revealed, then the PC strikes the Assault and the GM takes Hunker Down.
  expectOk(await e("attack", "a1", "pc", "--weapon", `npc:${weapons.indexOf(RIFLE)}`, "--choice", "brace:pc=decline"));
  expectOk(await e("activate-unit", "pc"));
  const halt = expectNeedsDecision(await e("attack", "pc", "a1", "--json")).json!;
  const promptId: string = halt.needsDecision?.promptId ?? "";
  expect(promptId).not.toBe("");
  expect((await show()).combatants.a1.revealedFeatureIds).toEqual([RIFLE]);
  expectOk(await e("attack", "pc", "a1", "--choice", `${promptId}=use`, "--json"));
  const hunkered = await show();
  expect(hunkered.activation.reactionUses?.a1?.[HUNKER]).toBe(1);
  expect(hunkered.combatants.a1.revealedFeatureIds).toEqual([RIFLE, HUNKER]);
  expect(hunkered.combatants.a2.revealedFeatureIds).toBeUndefined();
});
