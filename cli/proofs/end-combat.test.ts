/**
 * END COMBAT over the `lvtt encounter` surface (`end-combat`, `decisions/0203` point 2 amended):
 *
 *  1. `end` marks the fight over and `show` reads COMBAT OVER. Afterwards a turn command
 *     (`activate-unit`) and a resolution intent (`attack`) are rejected with the combat-over
 *     reason and change nothing, while GM edits (`set-hp`, `place`) still apply. A second `end`
 *     is rejected. `undo` resumes the fight: the refused activation then applies.
 *  2. `end --commit` writes the fight's wear back to the roster (a pilot on foot's HP) and ends
 *     the fight in one invocation.
 *  3. `reopen` resumes a fight even after the GM has edited since the end (where `undo` would walk
 *     back the edit first), is refused while the fight is live, and is itself undoable.
 *  4. The table follows: `end` on the fight the table shows switches the table scene to Narrative,
 *     `end` on a fight that is not on the table leaves the scene alone, and `reopen` puts the fight
 *     back on the table.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "wrapup";
const OVER = "combat is over";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("end: the fight is over, turn commands and intents are refused, GM edits apply, undo resumes", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "def", "--to", "1,0"));
  expect(expectOk(await enc("show")).stdout).not.toContain("COMBAT OVER");

  const ended = expectOk(await enc("end", "--json")).json!;
  expect(typeof ended.combatEndedAt).toBe("string");
  expect(ended.state.combatEndedAt).toBe(ended.combatEndedAt);
  expect(expectOk(await enc("show")).stdout).toContain("COMBAT OVER");

  // A turn command and a resolution intent are refused, and change nothing.
  const before = await state();
  expectRejected(await enc("activate-unit", "atk"), OVER);
  expectRejected(await enc("attack", "atk", "def"), OVER);
  expect(await state()).toEqual(before);

  // Ending again is refused.
  expectRejected(await enc("end"), "already ended");

  // The GM's wrap-up edits still apply.
  expectOk(await enc("set-hp", "--combatant", "def", "--hp", "3"));
  expectOk(await enc("place", "--combatant", "def", "--to", "2,0"));
  const edited = await state();
  expect(edited.combatants.def.current.hp).toBe(3);
  expect(edited.combatants.def.pos).toMatchObject({ x: 2, y: 0 });

  // Undo walks back the two edits, then the end: the fight is live again.
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  expect((await state()).combatEndedAt).toBeUndefined();
  expect(expectOk(await enc("show")).stdout).not.toContain("COMBAT OVER");
  expectOk(await enc("activate-unit", "atk"));
  expect((await state()).activation.turn.actor).toBe("atk");
});

test("end --commit: writes the fight's wear back and ends the fight", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Aurelio", "--name", "Principe Aurelio Ardent", "--json")).json!.pilotId as string;
  expectOk(await enc("add", "--pilot", pilot, "--on-foot", "--combatant-id", "prince"));
  expectOk(await enc("set-hp", "--combatant", "prince", "--hp", "5"));

  const out = expectOk(await enc("end", "--commit", "--json")).json!;
  expect(out.commit.pilots).toEqual([{ combatant: "prince", pilotId: pilot, hp: 5, maxHp: 6 }]);
  expect(typeof out.combatEndedAt).toBe("string");
  expect(expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.currentHp).toBe(5);
  expect((await state()).combatEndedAt).toBe(out.combatEndedAt);
});

test("reopen: resumes the fight after later GM edits, refused while live, undo re-ends", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Lead", "--combatant-id", "lead"));
  expectOk(await enc("move", "--combatant", "lead", "--to", "0,0"));

  expectRejected(await enc("reopen"), "not over");
  const ended = expectOk(await enc("end", "--json")).json!.combatEndedAt as string;
  // A wrap-up edit lands on the GM's stack after the end.
  expectOk(await enc("set-hp", "--combatant", "lead", "--hp", "3"));

  expectOk(await enc("reopen"));
  const live = await state();
  expect(live.combatEndedAt).toBeUndefined();
  expect(live.combatants.lead.current.hp).toBe(3);
  expect(expectOk(await enc("show")).stdout).not.toContain("COMBAT OVER");

  // Undo walks the reopen back: the fight is over again, with the same stamp.
  expectOk(await enc("undo"));
  expect((await state()).combatEndedAt).toBe(ended);
  expectOk(await enc("redo"));
  expectOk(await enc("activate-unit", "lead"));
  expect((await state()).activation.turn.actor).toBe("lead");
});

test("the table follows: end switches it to Narrative, reopen puts the fight back on", async () => {
  const scene = async () => expectOk(await gm("game", "show-table-scene", "--json")).json!.tableScene;
  // The scene change follows the end on the server, after the encounter's own echo: poll for it.
  const sceneBecomes = async (want: unknown) => {
    const start = Date.now();
    while (!Bun.deepEquals(await scene(), want)) {
      if (Date.now() - start > 5000) throw new Error(`table scene never became ${JSON.stringify(want)}`);
      await Bun.sleep(50);
    }
  };
  const onTable = { kind: "encounter", encounterId: ENC };
  expectOk(await enc("show"));
  expectOk(await gm("game", "set-table-scene", ENC));
  expectOk(await enc("end"));
  await sceneBecomes({ kind: "narrative" });

  expectOk(await enc("reopen"));
  await sceneBecomes(onTable);

  // Ending a fight the table is not showing leaves the scene alone.
  expectOk(await gm("encounter", "show", "--encounter", "elsewhere"));
  expectOk(await gm("encounter", "end", "--encounter", "elsewhere"));
  await Bun.sleep(300);
  expect(await scene()).toEqual(onTable);
});
