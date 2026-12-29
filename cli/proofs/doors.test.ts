/**
 * DOORS over the `lvtt` command surface (`projects/doors.md`, `decisions/0067`). Ported from
 * `cli/scripts/doors.sh`.
 *
 * A door is a group of `object` combatants carrying `objectProfile.door: true`. Its open/shut state
 * is a synthetic "Open" status toggled group-wide by the manual-tier `set_door_state` command
 * (`lvtt encounter door --unit <id> --open|--shut`). A shut door blocks sight outright (the LoS
 * walk short-circuits to `visible: false` before it grades cover) and blocks occupancy; an open one
 * frees both. Shutting rejects while a unit stands in the doorway, naming the section and cell. A
 * Destroyed section is skipped by the toggle and contributes nothing to sight; once every section
 * is Destroyed the toggle rejects ("rubble has no door") and the passage stays clear.
 *
 * Everything runs as the GM (host key), as the script did. Dice: six attacks, each d20=10 (hits the
 * section's 5 Evasion, no crit) and damage 6 (−2 Armor = 4 net), so the third hit destroys a
 * 10-HP section. Verbatim from the script.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "dr";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 6, 10, 6, 10, 6, 10, 6, 10, 6, 10, 6] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** A level-0 Everest fielded as `combatantId`. */
async function fieldEverest(callsign: string, combatantId: string): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}-mech`, "--json")).json!;
  expectOk(
    await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
  );
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", callsign, "--combatant-id", combatantId));
}

/** Whether the `terrainVisibility` seam reports a clear line atk -> obs. */
async function losVisible(): Promise<unknown> {
  return expectOk(await enc("los", "--from", "atk", "--to", "obs", "--json")).json!.result.visible;
}

async function combatant(id: string): Promise<any> {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id];
}

async function isOpen(id: string): Promise<boolean> {
  return (await combatant(id)).statuses.some((s: { name: string }) => s.name === "Open");
}

/** Three identical hits on `target`; returns the third attack's record. */
async function destroy(target: string): Promise<any> {
  expectOk(await enc("attack", "atk", target));
  expectOk(await enc("attack", "atk", target));
  return expectOk(await enc("attack", "atk", target, "--json")).json!;
}

test("doors: shut blocks sight and occupancy, group-wide toggle, occupied-shut reject, undo/redo, destroyed sections", async () => {
  await fieldEverest("Attacker", "atk");
  await fieldEverest("Observer", "obs");
  await fieldEverest("Mover", "mover");

  // 1. Spawn a 2-section door group between attacker and observer, shut by default.
  for (const s of ["A", "B"]) {
    expectOk(
      await enc(
        "add", "--object", `Door${s}`, "--size", "1", "--armor", "2", "--blocks-movement", "--blocks-sight",
        "--cover", "hard", "--door", "--group", "gate1", "--combatant-id", `door${s}`,
      ),
    );
  }
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "doorA", "--to", "1,0"));
  expectOk(await enc("place", "--combatant", "doorB", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "obs", "--to", "3,0"));

  // 2. Shut: LoS blocked outright, and placement onto a section's cell rejects.
  expect(await losVisible()).toBe(false);
  expectRejected(await enc("place", "--combatant", "mover", "--to", "1,0"), "cannot be placed at 1,0 (occupied by doorA");
  expect((await combatant("mover")).pos).toBeNull();

  // 3. One --open on doorA opens both sections; LoS clears; the mover stands in the doorway.
  expectOk(await enc("door", "--unit", "doorA", "--open"));
  expect(await losVisible()).toBe(true);
  expect(await isOpen("doorA")).toBe(true);
  expect(await isOpen("doorB")).toBe(true);
  expectOk(await enc("place", "--combatant", "mover", "--to", "1,0"));
  expect((await combatant("mover")).pos).toEqual({ grid: "square", x: 1, y: 0 });

  // 4. Shut rejects while the doorway is occupied, naming section and cell; vacate, then it shuts.
  expectRejected(await enc("door", "--unit", "doorA", "--shut"), "combatant mover occupies section doorA at 1,0");
  expect(await isOpen("doorA")).toBe(true);
  expect(await isOpen("doorB")).toBe(true);
  expectOk(await enc("place", "--combatant", "mover", "--to", "5,0"));
  expectOk(await enc("door", "--unit", "doorA", "--shut"));
  expect(await losVisible()).toBe(false);

  // 5. Single-call undo reopens; redo re-shuts.
  expectOk(await enc("undo"));
  expect(await losVisible()).toBe(true);
  expectOk(await enc("redo"));
  expect(await losVisible()).toBe(false);

  // 6. Destroy doorA via the attack path; doorB (live, shut) still blocks the line.
  expect((await destroy("doorA")).destroyed).toBe(true);
  expect(await losVisible()).toBe(false);

  // 7. --open targeted at the rubble id still flips the live section; LoS clears via doorB alone.
  expectOk(await enc("door", "--unit", "doorA", "--open"));
  expect(await losVisible()).toBe(true);
  expect(await isOpen("doorB")).toBe(true);

  // 8. Destroy doorB too: the toggle rejects citing rubble, and the passage stays clear.
  expect((await destroy("doorB")).destroyed).toBe(true);
  const before = await combatant("doorB");
  expectRejected(await enc("door", "--unit", "doorA", "--shut"), "rubble");
  expect((await combatant("doorB")).statuses).toEqual(before.statuses);
  expect(await losVisible()).toBe(true);
});
