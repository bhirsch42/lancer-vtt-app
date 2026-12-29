/**
 * The combat lifecycle-hook seam (`decisions/0044`), both observer points end to end over the
 * real ws. Ported from `cli/scripts/combat-lifecycle-hooks.sh`.
 *
 *  - Post-`move_token` observer: after a move resolves, RAW Engagement is recomputed and lands
 *    as a grounded step (ENGAGED while adjacent to a hostile of equal-or-greater Size), undoable
 *    and redoable. Becoming engaged mid-move also zeroes the whole move pool (decisions/0061).
 *  - Turn-end observer (`end_turn` -> `turn_ended`'s status-expiry rule): a `target_next_turn_end` status
 *    expires when its carrier's turn ends, as a recorded, undoable resolution.
 *
 * The mover is an Everest (Size 1, PC); the foe is an NPC Assault from the NPC pack fixture.
 * Encounter commands run as the GM, as the bash harness did. Movement draws no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "clh";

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

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** The mover's position, status names and (when it is the active unit) its remaining move. */
async function mover(): Promise<{ x: number; y: number; statuses: string[]; move: number | undefined }> {
  const s = await state();
  const m = s.combatants.mover;
  const turn = s.activation?.turn;
  return {
    x: m.pos.x,
    y: m.pos.y,
    statuses: (m.statuses ?? []).map((st: { name: string }) => st.name),
    move: turn?.actor === "mover" ? turn.budget.move : undefined,
  };
}

test("combat lifecycle hooks: move observer lands Engagement, turn-end observer expires a status, both undoable", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Pre-move: mover at (0,0), hostile foe at (2,0), distance 2, so neither is adjacent.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("place", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "2,0"));
  expectOk(await enc("activate-unit", "mover"));
  const pre = await mover();
  expect(pre).toMatchObject({ x: 0, y: 0, move: 4 });
  expect(pre.statuses).not.toContain("Engaged");

  // 2. Move adjacent to the foe: the post-move hook lands ENGAGED on the mover.
  expectOk(await enc("move", "--combatant", "mover", "--to", "1,0"));
  const engaged = await mover();
  expect(engaged).toMatchObject({ x: 1, y: 0 });
  expect(engaged.statuses).toContain("Engaged");

  // 3. Undo reverses the engagement resolution: ENGAGED cleared.
  expectOk(await enc("undo"));
  const undone = await mover();
  expect(undone).toMatchObject({ x: 0, y: 0 });
  expect(undone.statuses).not.toContain("Engaged");

  // 4. Redo re-applies it: ENGAGED back.
  expectOk(await enc("redo"));
  const redone = await mover();
  expect(redone).toMatchObject({ x: 1, y: 0 });
  expect(redone.statuses).toContain("Engaged");

  // 4b. Becoming engaged mid-move zeroed the whole move pool (RAW "lose any unused movement"),
  //     not just the 1-cell cost. A Boost after the stop grants a fresh Speed.
  expect(redone.move).toBe(0);
  expectOk(await enc("boost", "mover"));
  expect((await mover()).move).toBe(4);

  // 5. Step back out of adjacency: ENGAGED cleared. The --choice answers the foe's Overwatch
  //    checkpoint offer; unanswered, the move halts having moved nothing.
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0", "--choice", "move_checkpoint:overwatch:foe=decline"));
  const away = await mover();
  expect(away).toMatchObject({ x: 0, y: 0 });
  expect(away.statuses).not.toContain("Engaged");

  // 6a. Land a target_next_turn_end status on the still-active mover.
  expectOk(await enc("status", "add", "--combatant", "mover", "--status", "Impaired", "--expiry", "target_next_turn_end"));
  const withImpaired = (await state()).combatants.mover.statuses as JsonRecord[];
  const impaired = withImpaired.find((st) => st.name === "Impaired");
  expect(impaired).toBeDefined();

  // 6b. Ending the mover's turn fires the turn-end observer: Impaired expires.
  expectOk(await enc("end-turn", "mover"));
  expect((await mover()).statuses).not.toContain("Impaired");

  // 7. Undo reverses the expiry: Impaired comes back byte-identical.
  expectOk(await enc("undo"));
  const restored = ((await state()).combatants.mover.statuses as JsonRecord[]).find((st) => st.name === "Impaired");
  expect(restored).toEqual(impaired);
});
