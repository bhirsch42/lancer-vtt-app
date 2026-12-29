/**
 * An AREA WEAPON resolves through the shared-pool spine (area-weapons Phase 1, the Blast North
 * Star). Ported from `cli/scripts/howitzer-blast.sh`.
 *
 * A real GMS Howitzer (`mw_howitzer`: Range 20, Blast 2, 2d6 Explosive, Loading) is aimed at a
 * cell. The authority enumerates the characters the Blast-2 disk covers (id order, attacker
 * excluded), rolls ONE shared damage pool upfront (a base 2d6 and a crit value: 2d6 extended by
 * one more set, keep highest 2, `decisions/0051` D1), then resolves a separate to-hit per target.
 * Each hit target takes whichever shared value its own crit flag selects. Undo reverses the whole
 * blast; a fresh room with the same dice reproduces it (D4). The human render narrates each
 * target's own outcome and damage and never prints the cross-target total on a per-target line.
 *
 * Dice, per room: base 2d6=[2,2] (4), crit extension 2d6=[3,3] (crit value keepHighest 2 = 6),
 * t1 d20=20 (crit, takes 6), t2 d20=12 (hit, takes 4). Scripted three times: live, replay, text.
 *
 * Hex grid-agnosticism is proven in `packages/rules/src/encounter/resolve.aoe.test.ts`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "howitzer";
const ENC2 = "howitzer-replay";
const ENC3 = "howitzer-text";
const HOWITZER = "mw_howitzer";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [2, 2, 3, 3, 20, 12, 2, 2, 3, 3, 20, 12, 2, 2, 3, 3, 20, 12] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function enc(encounter: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", encounter);
}

/** Attacker at (0,0) with the Howitzer on its combat base; t1 on the aim, t2 inside Blast 2, t3 outside. */
async function deployBlast(encounter: string, pilotId: string) {
  const e = enc(encounter);
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk"));
  expectOk(await e("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await e("edit-base", "--combatant", "atk", "--weapon", HOWITZER));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 1", "--combatant-id", "t1"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 2", "--combatant-id", "t2"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 3", "--combatant-id", "t3"));
  expectOk(await e("move", "--combatant", "t1", "--to", "5,5"));
  expectOk(await e("move", "--combatant", "t2", "--to", "6,6"));
  expectOk(await e("move", "--combatant", "t3", "--to", "8,8"));
}

test("howitzer blast: one shared pool split by each target's crit flag; undo, replay, and the narrated card", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy.
  await deployBlast(ENC, pilot.pilotId);
  const hp0: number = expectOk(await enc(ENC)("show", "--json")).json!.state.combatants.t1.current.hp;
  expect(typeof hp0).toBe("number");

  // 2. Fire at the cell: t1 crits and takes the crit value 6, t2 hits and takes the base value 4, t3 is outside.
  const after = expectOk(await enc(ENC)("attack", "atk", "--cell", "5,5", "--weapon", HOWITZER, "--json")).json!;
  const hp1 = {
    t1: after.state.combatants.t1.current.hp,
    t2: after.state.combatants.t2.current.hp,
    t3: after.state.combatants.t3.current.hp,
  };
  expect(hp1).toEqual({ t1: hp0 - 6, t2: hp0 - 4, t3: hp0 });

  // 2b. The --json targets[] contract: t1 crit 6, then t2 hit 4, no t3, and no single-target top-level fields.
  expect(after.hit).toBeUndefined();
  expect(after.damage).toBeUndefined();
  expect(after.targets).toBeArrayOfSize(2);
  expect(after.targets[0]).toMatchObject({ target: "t1", outcome: "crit", damage: 6 });
  expect(after.targets[1]).toMatchObject({ target: "t2", outcome: "hit", damage: 4 });

  // 3. Undo reverses the whole blast.
  const undone = expectOk(await enc(ENC)("undo", "--json")).json!;
  expect({ t1: undone.state.combatants.t1.current.hp, t2: undone.state.combatants.t2.current.hp }).toEqual({ t1: hp0, t2: hp0 });

  // 4. Replay: the same blast in a fresh room with the same dice reproduces the split.
  await deployBlast(ENC2, pilot.pilotId);
  const replay = expectOk(await enc(ENC2)("attack", "atk", "--cell", "5,5", "--weapon", HOWITZER, "--json")).json!;
  expect({ t1: replay.state.combatants.t1.current.hp, t2: replay.state.combatants.t2.current.hp }).toEqual({ t1: hp1.t1, t2: hp1.t2 });

  // 5. The human render is the claim here: the narrated card a GM reads at the table
  // (resolution-narration 2.5, decisions/0177).
  await deployBlast(ENC3, pilot.pilotId);
  const text = expectOk(await enc(ENC3)("attack", "atk", "--cell", "5,5", "--weapon", HOWITZER)).stdout;
  expect(text).toContain("Gunner fires the Howitzer (Blast 2) — Target 1 CRITICAL HIT 6, Target 2 HIT 4.");
  expect(text).toContain("  vs Target 1");
  expect(text).toContain("  vs Target 2");
  expect(text).toContain("RESULT    Target 1 takes 6 damage.");
  expect(text).toContain("RESULT    Target 2 takes 4 damage.");
  // 10 is the cross-target total (6 + 4); no per-target RESULT/DAMAGE line may carry it.
  const perTargetLines = text.split("\n").filter((l) => /^ {2}(RESULT|DAMAGE)/.test(l));
  expect(perTargetLines.length).toBeGreaterThan(0);
  expect(perTargetLines.filter((l) => l.includes("10"))).toEqual([]);
  // The Loading consume prints as its own receipt row, and the old ledger tally is gone.
  expect(text).toContain("LOADING   Howitzer is now unloaded");
  expect(text).not.toContain("BLAST — 2 targets");
});
