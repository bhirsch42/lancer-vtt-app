/**
 * `lvtt roster full-repair-squad`: the GM's FULL REPAIR of the whole squad in one command (Core
 * p.82). Every lancer's (player-owned pilot's) active mech goes back to pristine and its carried
 * HP back to full; a GM-built pilot is left alone; one `undo --squad-repair` puts it all back; a
 * player can't issue it; and a second run has nothing to repair.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ playerSlots: ["alice", "bob"] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

type RawPilot = { id: string; currentHp?: number; printedMechs: Record<string, unknown> };

async function pilots(): Promise<Record<string, RawPilot>> {
  const list = expectOk(await gm("roster", "ls", "--json")).json!.pilots as RawPilot[];
  return Object.fromEntries(list.map((p) => [p.id, p]));
}

/** A pilot owned by `owner` (or nobody: a GM-built pilot) with one Everest, on 2 carried HP. */
async function wornPilot(callsign: string, owner: string | null) {
  const pilot = expectOk(
    await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, ...(owner ? ["--owner", owner] : []), "--json"),
  ).json!.pilotId as string;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `${callsign} Mech`, "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-pilot-hp", "--pilot", pilot, "--hp", "2"));
  return { pilot, mech };
}

test("full-repair-squad repairs every lancer at once, skips GM-built pilots, and undoes in one step", async () => {
  const a = await wornPilot("Rook", "alice");
  const b = await wornPilot("Ghost", "bob");
  const npc = await wornPilot("Aurelio", null);
  // Carried mech wear on Rook's Everest: deploy, damage, commit.
  expectOk(await gm("encounter", "add", "--pilot", a.pilot, "--mech", "0", "--combatant-id", "rook", "--name", "Rook", "--encounter", "fight"));
  expectOk(await gm("encounter", "set-hp", "--combatant", "rook", "--hp", "3", "--encounter", "fight"));
  expectOk(await gm("encounter", "commit", "--encounter", "fight"));

  const before = await pilots();
  expect(before[a.pilot]!.printedMechs[a.mech]).toEqual({ hp: 3 });
  expect(before[a.pilot]!.currentHp).toBe(2);

  // A player can't issue it, even with only their own pilot in it.
  expectRejected(await world.as("alice")("roster", "full-repair-squad", "--pilot", a.pilot), "full_repair_squad denied");
  expect((await pilots())[a.pilot]!.currentHp).toBe(2);

  const res = expectOk(await gm("roster", "full-repair-squad", "--json")).json!;
  expect((res.plan as { pilotId: string }[]).map((e) => e.pilotId).sort()).toEqual([a.pilot, b.pilot].sort());

  const after = await pilots();
  expect(after[a.pilot]!.printedMechs).toEqual({});
  expect(after[a.pilot]!.currentHp).toBeUndefined();
  expect(after[b.pilot]!.currentHp).toBeUndefined();
  expect(after[npc.pilot]!.currentHp).toBe(2); // GM-built: not a lancer

  // Nothing left to repair.
  expectRejected(await gm("roster", "full-repair-squad"), "nothing to repair");

  // One undo restores the whole squad.
  expectOk(await gm("roster", "undo", "--squad-repair"));
  const undone = await pilots();
  expect(undone[a.pilot]!.printedMechs[a.mech]).toEqual({ hp: 3 });
  expect(undone[a.pilot]!.currentHp).toBe(2);
  expect(undone[b.pilot]!.currentHp).toBe(2);
});
