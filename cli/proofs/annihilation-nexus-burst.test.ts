/**
 * A BURST area weapon resolves end-to-end through the shared-pool spine, with unconditional
 * attacker-exclusion (`decisions/0051` D3). Ported from `cli/scripts/annihilation-nexus-burst.sh`.
 *
 * A real Annihilation Nexus (Burst 2, 1d6+3 Energy, `mw_annihilation_nexus`) fired by the Firer at
 * (5,5) is centered on the adjacent cell (6,5). The disk covers the Firer's own cell, but the Firer
 * is never hit. One shared pool is rolled upfront: base 1d6 and a crit 1d6 extension (keep highest,
 * D1), with the flat +3 applied whole (D2 as amended). Each covered target gets its own to-hit and
 * takes whichever shared value its own crit flag selects. Undo reverses the whole burst, and the
 * same burst in a fresh room replays identically (D4).
 *
 * Dice, scripted twice (live room, then replay room): base d6=3 (+3 = 6); crit-ext d6=5, keep
 * highest of [3,5] = 5 (+3 = 8); t1 to-hit d20=20 (crit, takes 8); t2 to-hit d20=12 (hit, takes 6).
 * The hex version of this Burst is `packages/rules/src/encounter/resolve.aoe-directional.test.ts`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "nexus";
const ENC2 = "nexus-replay";
const NEXUS = "mw_annihilation_nexus";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [3, 5, 20, 12, 3, 5, 20, 12] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

type Hp = { atk: number; t1: number; t2: number; t3: number };

function hpOf(state: { combatants: Record<keyof Hp, { current: { hp: number } }> }): Hp {
  const c = state.combatants;
  return { atk: c.atk.current.hp, t1: c.t1.current.hp, t2: c.t2.current.hp, t3: c.t3.current.hp };
}

/** Firer at (5,5) with the Nexus; t1 on the Burst center (6,5), t2 within radius 2 at (7,6), t3 outside at (1,1). */
async function deployBurst(pilotId: string, enc: string) {
  const e = (...args: string[]) => gm("encounter", ...args, "--encounter", enc);
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Firer", "--combatant-id", "atk"));
  expectOk(await e("move", "--combatant", "atk", "--to", "5,5"));
  expectOk(await e("edit-base", "--combatant", "atk", "--weapon", NEXUS));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 1", "--combatant-id", "t1"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 2", "--combatant-id", "t2"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 3", "--combatant-id", "t3"));
  expectOk(await e("move", "--combatant", "t1", "--to", "6,5"));
  expectOk(await e("move", "--combatant", "t2", "--to", "7,6"));
  expectOk(await e("move", "--combatant", "t3", "--to", "1,1"));
}

test("annihilation nexus burst: shared crit/base split, firer inside its own Burst excluded, undo restores, replay reproduces", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Nova", "--name", "Reya Sol", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Starburst", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy. The Firer at (5,5) is one cell from the Burst center, inside the radius-2 disk.
  await deployBurst(pilot.pilotId, ENC);
  const start = hpOf(expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!.state);
  expect(start.t2).toBe(start.t1);
  expect(start.t3).toBe(start.t1);

  // 2. Fire at (6,5) as a Barrage (a Superheavy never fires in a Skirmish, Core p.70): t1 crits (8), t2 hits (6), t3 outside is untouched, the Firer takes nothing.
  const after = hpOf(expectOk(await gm("encounter", "barrage", "atk", "--cell", "6,5", "--weapon", NEXUS, "--mounts", NEXUS, "--encounter", ENC, "--json")).json!.state);
  expect(after.t1).toBe(start.t1 - 8);
  expect(after.t2).toBe(start.t2 - 6);
  expect(after.t3).toBe(start.t3);
  expect(after.atk).toBe(start.atk);

  // 3. Undo reverses the whole burst.
  const undone = hpOf(expectOk(await gm("encounter", "undo", "--encounter", ENC, "--json")).json!.state);
  expect(undone.t1).toBe(start.t1);
  expect(undone.t2).toBe(start.t2);
  expect(undone).toEqual(start);

  // 4. Replay: the same burst in a fresh room reproduces the identical split, Firer still excluded.
  await deployBurst(pilot.pilotId, ENC2);
  const replay = hpOf(expectOk(await gm("encounter", "barrage", "atk", "--cell", "6,5", "--weapon", NEXUS, "--mounts", NEXUS, "--encounter", ENC2, "--json")).json!.state);
  expect(replay.t1).toBe(after.t1);
  expect(replay.t2).toBe(after.t2);
  expect(replay.atk).toBe(start.atk);
  expect(replay).toEqual(after);
});
