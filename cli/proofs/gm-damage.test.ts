/**
 * GM-adjudicated damage (`lvtt encounter damage`) runs the engine's REAL damage path
 * (gm-adjudicated-damage Phase 1). Ported from `cli/scripts/gm-damage.sh`.
 *
 * The claim is not "HP moved" (`set-hp` already does that). It is that every rule an attack would
 * apply actually applies, so each leg drives a rule to a DIFFERENT observable outcome:
 *
 *   armor        5 kinetic vs Armor 1  ->  4 HP lost, not 5
 *   AP           5 kinetic --ap        ->  5 HP lost, armor bypassed
 *   burn         ignores armor AND marks burn for the turn-start tick
 *   heat         never touches HP or Overshield; lands on the heat track
 *   overshield   drains FIRST, and only the remainder reaches HP
 *   destruction  a lethal hit unplaces the token and spawns a wreck as a CONSEQUENCE of damage;
 *                no destroy verb exists, and that is the design
 *   structure    a multi-Structure mech raises a real System Trauma PROMPT instead of silently
 *                auto-picking which of its mounts explodes
 *
 * Every leg reads authoritative state back. An exit code is evidence a command was accepted, not
 * that a cascade ran, so do not "simplify" these into exit-code checks. The needs-decision halt
 * (8a) asserts its exit code (exactly 4) AND that nothing was applied.
 *
 * `encounter damage` prints through the resolution narrator (`narration-ledger-retirement` 4.1);
 * leg 8b asserts the narrated structuring hit.
 *
 * Dice: d6=3 -> System Trauma; d6=1 -> the mount category. The pair is scripted TWICE because a
 * `--choice` re-run is a whole new resolution that re-rolls from the same shared stream: the CLI
 * rebuilds a fresh intent from argv and does not carry the halted resolution's `recordedDice`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectExit, expectOk, type JsonRecord, type Lvtt } from "./harness";
import { EXIT } from "../src/report";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "gmdmg";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [3, 1, 3, 1], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

const isDestroyed = (c: JsonRecord) => (c.statuses ?? []).some((s: { name: string }) => s.name === "Destroyed");

test("gm damage: armor, AP, burn, heat, overshield, lethal wreck + undo, System Trauma prompt, bad amount", async () => {
  // 0. A 1-Structure NPC grunt; the arithmetic below assumes Armor 1 off the frozen base.
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Grunt", "--combatant-id", "grunt"));
  expectOk(await enc("place", "--combatant", "grunt", "--to", "2,0"));
  expect((await state()).combatants.grunt.base.armor).toBe(1);

  // 1. ARMOR: 5 kinetic into Armor 1 lands 4 (15 - 4 = 11).
  expectOk(await enc("damage", "grunt", "--amount", "5", "--type", "kinetic"));
  expect((await state()).combatants.grunt.current.hp).toBe(11);

  // 2. AP: the same 5 kinetic with --ap lands all 5 (11 - 5 = 6).
  expectOk(await enc("damage", "grunt", "--amount", "5", "--type", "kinetic", "--ap"));
  expect((await state()).combatants.grunt.current.hp).toBe(6);

  // 3. BURN: ignores armor (6 - 3 = 3) AND marks burn for the tick.
  expectOk(await enc("damage", "grunt", "--amount", "3", "--type", "burn"));
  const burned = (await state()).combatants.grunt.current;
  expect(burned.hp).toBe(3);
  expect(burned.burn).toBe(3);

  // 4. HEAT: lands on the heat track, never on HP.
  expectOk(await enc("damage", "grunt", "--amount", "4", "--type", "heat"));
  const heated = (await state()).combatants.grunt.current;
  expect(heated.hp).toBe(3);
  expect(heated.heat).toBe(4);

  // 5. OVERSHIELD: drains first (5 -> 1); only the remainder (none) reaches HP.
  expectOk(await enc("resource", "set", "--combatant", "grunt", "--key", "overshield", "--value", "5"));
  expectOk(await enc("damage", "grunt", "--amount", "4", "--type", "kinetic", "--ap"));
  const shielded = (await state()).combatants.grunt.current;
  expect(shielded.hp).toBe(3);
  expect(shielded.resources.overshield).toBe(1);

  // 6. DESTRUCTION AS A CONSEQUENCE: a lethal hit marks Destroyed, unplaces the token and spawns a
  //    wreck through the same chain a damage-dealt kill runs.
  expectOk(await enc("damage", "grunt", "--amount", "99", "--type", "explosive"));
  const after = await state();
  expect(isDestroyed(after.combatants.grunt)).toBe(true);
  expect(after.combatants.grunt.pos ?? null).toBeNull();
  expect(after.combatants["grunt:wreck"]?.pos).toBeDefined();
  expect(after.combatants["grunt:wreck"].pos).not.toBeNull();

  // 7. UNDO: the whole cascade reverses as one step.
  expectOk(await enc("undo"));
  const undone = await state();
  expect(isDestroyed(undone.combatants.grunt)).toBe(false);
  expect(undone.combatants["grunt:wreck"] ?? null).toBeNull();
  expect(undone.combatants.grunt.current.hp).toBe(3);

  // 8. SYSTEM TRAUMA PROMPT: a 4-Structure Everest with one equipped weapon to pick from.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Anvil", "--name", "R. Kade", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Bulwark", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "2", "--slot", "0", "--weapon", "mw_heavy_machine_gun"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Bulwark", "--combatant-id", "mech"));
  expectOk(await enc("place", "--combatant", "mech", "--to", "5,0"));
  const deployed = (await state()).combatants.mech;
  expect(deployed.base.maxStructure).toBe(4);
  const mechHp: number = deployed.current.hp;
  const mechBefore = deployed.current;

  // 8a. An UNANSWERED lethal hit halts on a prompt (exit 4) and applies NOTHING.
  const halted = expectNeedsDecision(await enc("damage", "mech", "--amount", String(mechHp), "--type", "kinetic", "--ap", "--json"));
  expect(halted.json!.ok).toBe(false);
  const promptId: string = halted.json!.needsDecision?.promptId;
  expect(promptId).toBeTruthy();
  const heldState = (await state()).combatants.mech.current;
  expect(heldState.hp).toBe(mechHp);
  expect(heldState).toEqual(mechBefore);
  const option: string = halted.json!.needsDecision.options?.[0]?.id;
  expect(option).toBeTruthy();

  // 8b. ANSWERED, the same hit applies: one structure point spent, System Trauma destroyed the item.
  //     It prints through the shared narrator (`narration-ledger-retirement` 4.1): the GM's
  //     adjudication as the story line, then the rows the cascade recorded.
  const answered = expectOk(await enc("damage", "mech", "--amount", String(mechHp), "--type", "kinetic", "--ap", "--choice", `${promptId}=${option}`));
  const narrated = answered.stdout.split("\n");
  expect(narrated[0]).toBe(`GM deals ${mechHp} kinetic (AP) to Bulwark. Bulwark loses 1 structure point.`);
  expect(narrated).toContain(`  RESULT    Bulwark takes ${mechHp} damage.`);
  expect(narrated).toContain("  STRUCTURE Bulwark takes 1 structure damage.");
  expect(narrated.some((line) => /^ {2}STRUCTURE Bulwark — Structure Damage {3}1d6 \[3\] {3}3 structure left {3}→ System Trauma$/.test(line))).toBe(true);
  const struck = (await state()).combatants.mech.current;
  expect(struck.structure).toBe(3);
  expect(Object.keys(struck.resources ?? {}).some((k) => k.startsWith("destroyed"))).toBe(true);

  // 9. A bad amount is REJECTED, not silently clamped, and the grunt is untouched. The script only
  //    checked "nonzero exit"; the CLI refuses it at argument validation, a usage error (exit 2).
  const gruntBefore = (await state()).combatants.grunt;
  const bad = expectExit(await enc("damage", "grunt", "--amount", "-3", "--type", "kinetic"), EXIT.usage);
  expect(bad.stderr).toContain("--amount must not be negative");
  expect((await state()).combatants.grunt).toEqual(gruntBefore);
});
