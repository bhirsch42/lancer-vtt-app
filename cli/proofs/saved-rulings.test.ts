/**
 * The GM's SAVED-RULING LIBRARY survives a server reboot (`projects/saved-gm-rulings.md`, Phase 1.6).
 * Ported from `cli/scripts/saved-rulings.sh`.
 *
 * Saved rulings live in `GameState` (D1), so they ride the ordinary `session.json` write-through
 * and are rehydrated at boot. Reducer tests prove the commands; only a real server on a real world
 * folder, killed and rebooted, proves the durability. Saving onto an existing id IS the edit (D4),
 * and delete/undo restores the entry verbatim through the wholesale-snapshot inverse.
 *
 * The harness seeds `session.json` with no `savedRulings` key (the shape an older build wrote), so
 * boot exercises the D5 migrate: the world loads with an empty library, not an undefined one.
 *
 * Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;
let seededSession: JsonRecord;

beforeEach(async () => {
  world = await ProofWorld.up({
    seed: async (dir) => {
      seededSession = JSON.parse(await readFile(join(dir, "session.json"), "utf8"));
    },
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** The library, straight off the authoritative `list-rulings --json` payload, keyed by id. */
async function library(): Promise<Record<string, JsonRecord>> {
  const listed = expectOk(await gm("game", "list-rulings", "--json")).json!;
  expect(Array.isArray(listed.savedRulings)).toBe(true);
  return Object.fromEntries((listed.savedRulings as JsonRecord[]).map((r) => [r.id, r]));
}

async function sessionOnDisk(): Promise<JsonRecord> {
  return JSON.parse(await readFile(join(world.dir, "session.json"), "utf8"));
}

test("saved rulings: save, overwrite-as-edit, survive a restart, delete/undo/redo, reject an unknown id", async () => {
  // 0. A world with no savedRulings key loads with an EMPTY library (D5).
  expect(seededSession.state).not.toHaveProperty("savedRulings");
  expect(await library()).toEqual({});

  // 1. Save three rulings.
  expectOk(
    await gm("game", "save-ruling", "--id", "flank", "--label", "Flanking", "--status", "GM Ruling: Flank",
      "--reason", "you flanked them", "--accuracy", "1", "--consume-on-attack"),
  );
  expectOk(
    await gm("game", "save-ruling", "--id", "highground", "--label", "High ground", "--status", "GM Ruling: High Ground",
      "--reason", "the elevation earns you this", "--accuracy", "1", "--until-end-of-turn"),
  );
  expectOk(
    await gm("game", "save-ruling", "--id", "calledshot", "--label", "Called shot", "--status", "GM Ruling: Called Shot",
      "--reason", "you aimed for the joint", "--dice", "1d6", "--verb", "skirmish", "--consume-on-attack"),
  );
  expectOk(await gm("game", "list-rulings"));
  expect(Object.keys(await library()).sort()).toEqual(["calledshot", "flank", "highground"]);

  // 2. Saving onto an existing id is the edit (D4): overwrite, not append.
  expectOk(
    await gm("game", "save-ruling", "--id", "flank", "--label", "Flanking (revised)", "--status", "GM Ruling: Flank",
      "--reason", "you flanked them properly", "--accuracy", "2", "--consume-on-attack"),
  );
  const edited = await library();
  expect(Object.keys(edited)).toHaveLength(3);
  expect(edited.flank!.label).toBe("Flanking (revised)");
  expect(edited.flank!.ruling.accuracy).toBe(2);
  const beforeRestart = edited;

  // The write-through reached session.json before the kill.
  const written = (await sessionOnDisk()).state.savedRulings;
  expect(Object.keys(written).sort()).toEqual(["calledshot", "flank", "highground"]);
  expect(written.flank.label).toBe("Flanking (revised)");

  // 3. THE CLAIM: the library survives a reboot on the same world folder, edits included.
  await world.restart();
  expectOk(await gm("game", "list-rulings"));
  const after = await library();
  expect(Object.keys(after)).toHaveLength(3);
  expect(after.flank!.label).toBe("Flanking (revised)");
  expect(after.flank!.ruling.accuracy).toBe(2);
  expect(after.highground!.expiry.kind).toBe("turn");
  expect(after.calledshot!.ruling.extraDamage.dice.sides).toBe(6);
  expect(after.calledshot!.ruling.verb).toBe("skirmish");
  expect(after).toEqual(beforeRestart);

  // 4. Delete one; undo restores it verbatim (D4's wholesale-snapshot inverse).
  expectOk(await gm("game", "delete-ruling", "--id", "highground"));
  const deleted = await library();
  expect(Object.keys(deleted)).toHaveLength(2);
  expect(deleted).not.toHaveProperty("highground");
  expectOk(await gm("game", "undo"));
  const undone = await library();
  expect(Object.keys(undone)).toHaveLength(3);
  expect(undone.highground!.label).toBe("High ground");
  expect(undone.highground!.expiry.edge).toBe("end");
  expect(undone.highground).toEqual(after.highground!);

  // 5. Redo deletes it again.
  expectOk(await gm("game", "redo"));
  const redone = await library();
  expect(Object.keys(redone)).toHaveLength(2);
  expect(redone).not.toHaveProperty("highground");

  // 6. Deleting an id that does not exist is rejected, and changes nothing.
  expectRejected(await gm("game", "delete-ruling", "--id", "no-such-ruling"), 'no saved ruling matching "no-such-ruling"');
  expect(await library()).toEqual(redone);
});
