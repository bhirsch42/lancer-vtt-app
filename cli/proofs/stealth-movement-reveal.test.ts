/**
 * The post-move Hidden reveal over the `lvtt` command surface (stealth-movement-reveal Phase 1).
 * Ported from `cli/scripts/stealth-movement-reveal.sh`.
 *
 * After a `move_token` commits, every Hidden unit's cover/line of sight is re-checked with the same
 * `checkHideCover` predicate the Hide action uses (`hiddenRevealRecomputer`). A hostile move that
 * gains a clean, cover-free line clears the target's Hidden; a move that keeps the hider covered
 * leaves it alone; and the reveal round-trips under undo/redo (decisions/0044).
 *
 * Geometry: the hider sits at (0,0) behind a soft cover cell at (1,0). A watcher anywhere on row 0
 * has a sightline through (1,0), so Hide holds. From (5,3) the Bresenham line to (0,0) runs along
 * rows 1-3 and never crosses (1,0), so the line is clear and Hidden reveals.
 *
 * The watcher is a real NPC (`--npc assault`) from the NPC fixture pack. Movement and Hide draw no
 * dice, so the world has none.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "smr";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** Whether the hider is Hidden, and where the watcher stands. */
async function board(): Promise<{ hidden: boolean; watcher: unknown }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const hider = state.combatants.hider;
  return {
    hidden: (hider.statuses ?? []).some((s: { name: string }) => s.name === "Hidden"),
    watcher: state.combatants.watcher.pos,
  };
}

test("stealth-movement-reveal: a hostile move gaining a cover-free line reveals Hidden, a covered move does not, undo/redo round-trips", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Hider at (0,0), hostile watcher at (6,0), soft cover at (1,0) on their sightline.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Hider", "--combatant-id", "hider"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Watcher", "--combatant-id", "watcher"));
  expectOk(await enc("place", "--combatant", "hider", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "watcher", "--to", "6,0"));
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--cover", "soft"));
  expect((await board()).hidden).toBe(false);

  // 2. Hide behind cover: Hidden applied.
  expectOk(await enc("hide", "hider"));
  expect((await board()).hidden).toBe(true);

  // 3. Ending the hider's turn while still covered leaves Hidden alone.
  expectOk(await enc("activate-unit", "hider"));
  expectOk(await enc("end-turn", "hider"));
  expect((await board()).hidden).toBe(true);

  // 4. (b) No reveal: the watcher moves (6,0) -> (5,0), still on the covered row-0 line.
  expectOk(await enc("activate-unit", "watcher"));
  expectOk(await enc("move", "--combatant", "watcher", "--to", "5,0"));
  const covered = await board();
  expect(covered.watcher).toMatchObject({ x: 5, y: 0 });
  expect(covered.hidden).toBe(true);

  // 5. (a) Reveal: the watcher moves (5,0) -> (5,3); its line to (0,0) no longer crosses (1,0).
  expectOk(await enc("move", "--combatant", "watcher", "--to", "5,3"));
  const revealed = await board();
  expect(revealed.watcher).toMatchObject({ x: 5, y: 3 });
  expect(revealed.hidden).toBe(false);

  // 6. (c) Undo the reveal resolution the move recorded: Hidden restored.
  expectOk(await enc("undo"));
  expect((await board()).hidden).toBe(true);

  // 7. Redo: revealed again.
  expectOk(await enc("redo"));
  expect((await board()).hidden).toBe(false);
});
