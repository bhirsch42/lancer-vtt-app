/**
 * DANGEROUS TERRAIN over the `lvtt` command surface (`projects/dangerous-terrain.md`, Lancer Core
 * p.62). Ported from `cli/scripts/dangerous-terrain.sh`.
 *
 * The CLI paints dangerous cells with three hazard types. A mover's first entry onto a dangerous cell
 * in a round fires an ENGINEERING check (DC 10) that deals 5 damage on a failure; kinetic damage is
 * mitigated by armor. The check is capped once per round, so two more dangerous cells the same round
 * do nothing. In a new round, ending the turn on a burn cell fires a fresh check, and burn ignores
 * armor, so the full 5 lands. Undo and redo round-trip that check separately from `end_turn`.
 *
 * DICE: one d20 per ENGINEERING check, two checks, both scripted to 1: `1 + ENGINEERING 0 < DC 10`.
 * The save is NOT pinned with `edit-base --save`; the mover's real `mechSkills.eng` of 0 makes the
 * check fail (`decisions/0163`). Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "dt";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [1, 1] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The encounter's current round, and the mover's HP and `dangerous_terrain_round` cap resource. */
async function snapshot(): Promise<{ round: number; hp: number; dtround: unknown }> {
  const s = expectOk(await enc("show", "--json")).json!.state;
  const c = s.combatants.pc;
  return { round: s.activation.round, hp: c.current.hp, dtround: c.current.resources?.dangerous_terrain_round ?? "unset" };
}

test("dangerous terrain: paint, armor-mitigated entry check, once-per-round cap, burn end-of-turn check, undo/redo", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Prospector", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Paint three dangerous cells with three hazard types; `terrain show` tags each one.
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--dangerous"));
  expectOk(await enc("terrain", "set", "--cell", "2,0", "--dangerous", "--hazard", "explosive"));
  expectOk(await enc("terrain", "set", "--cell", "3,0", "--dangerous", "--hazard", "burn"));
  const shown = expectOk(await enc("terrain", "show")).stdout;
  expect(shown).toContain("dangerous(kinetic)");
  expect(shown).toContain("dangerous(explosive)");
  expect(shown).toContain("dangerous(burn)");

  // Deploy the mover at open ground, armor 2, HP padded to 30 so neither hit reaches 0.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "pc"));
  expectOk(await enc("move", "--combatant", "pc", "--to", "0,0"));
  expectOk(await enc("edit-base", "--combatant", "pc", "--armor", "2", "--max-hp", "30"));
  expectOk(await enc("set-hp", "--combatant", "pc", "--hp", "30"));

  // Round 1 starts with the activation.
  expectOk(await enc("activate-unit", "pc"));
  const s0 = await snapshot();
  const r1 = s0.round;

  // 2. Entry check on the kinetic cell: fails, 5 - 2 armor = 3 damage, cap stamped with round 1.
  expectOk(await enc("move", "--combatant", "pc", "--to", "1,0"));
  const s1 = await snapshot();
  expect(s0.hp - s1.hp).toBe(3);
  expect(s1.dtround).toBe(r1);

  // 3. Cap holds: the explosive and burn cells the same round fire no second check.
  expectOk(await enc("move", "--combatant", "pc", "--to", "2,0"));
  expectOk(await enc("move", "--combatant", "pc", "--to", "3,0"));
  const s2 = await snapshot();
  expect(s2.hp).toBe(s1.hp);
  expect(s2.dtround).toBe(s1.dtround);

  // 4. GM bumps to round 2 with the mover still active; ending its turn on the burn cell fires a
  //    fresh check, and burn ignores armor, so the full 5 lands.
  const r2 = r1 + 1;
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "pc", "--round", String(r2)));
  expectOk(await enc("end-turn", "pc"));
  const s3 = await snapshot();
  expect(s2.hp - s3.hp).toBe(5);
  expect(s3.dtround).toBe(r2);

  // 5. Undo reverts just the round-2 check: HP and the cap resource return to their round-1 values.
  expectOk(await enc("undo"));
  const s4 = await snapshot();
  expect(s4.hp).toBe(s2.hp);
  expect(s4.dtround).toBe(s1.dtround);

  // Redo re-applies it.
  expectOk(await enc("redo"));
  const s5 = await snapshot();
  expect(s5.hp).toBe(s3.hp);
  expect(s5.dtround).toBe(s3.dtround);
});
