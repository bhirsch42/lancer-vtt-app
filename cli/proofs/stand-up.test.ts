/**
 * STAND UP over the `lvtt` command surface (status-movement-gates Phase 3, Lancer Core p.77).
 * Ported from `cli/scripts/stand-up.sh`.
 *
 * "Characters can remove PRONE by standing up instead of taking their standard move, unless
 * they're IMMOBILIZED. Standing up doesn't count as movement." Plus the strict-stand fork
 * (`decisions/0065`): standing is legal only while the standard move is unspent.
 *
 *   1. Not Prone: stand_up rejects, nothing changes.
 *   2. Crawl: Prone charges max(terrainCost, 2) per cell, so one cell spends 2 of 4 move.
 *   3. Strict stand: after crawling, stand_up rejects; still Prone, still at 1,0.
 *   4. Undo the crawl: move 4/4 again, back at 0,0, still Prone.
 *   5. Happy path: Prone clears, the move pool zeroes, actions and position are untouched.
 *   6. Boost after standing grants a fresh Speed (move 4/4, one action spent).
 *   7. Undo the Boost, then the stand: the exact Prone instance and move budget come back.
 *
 * No dice: nothing here rolls.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "stand-up";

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

type Mover = {
  prone: unknown[];
  pos: { x: number; y: number };
  actions: number;
  move: number;
  budget: unknown;
};

/** The mover's Prone instances, position, and its turn budget. */
async function mover(): Promise<Mover> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const c = state.combatants.mover;
  const budget = state.activation.turn.budget;
  expect(state.activation.turn.actor).toBe("mover");
  return {
    prone: (c.statuses ?? []).filter((s: { name: string }) => s.name === "Prone"),
    pos: { x: c.pos.x, y: c.pos.y },
    actions: budget.actions,
    move: budget.move,
    budget,
  };
}

test("stand up: rejects when not Prone or after crawling; clears Prone and spends the move; Boost after is fresh; undo restores Prone verbatim", async () => {
  // An Everest (Speed 4) mover.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Grounded", "--name", "Fell Down", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Prone-One", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0")); // first placement: deploy, budget-exempt
  expectOk(await enc("activate-unit", "mover"));
  const fresh = await mover();
  expect(fresh).toMatchObject({ prone: [], pos: { x: 0, y: 0 }, actions: 2, move: 4 });

  // 1. Not Prone: nothing to stand up from.
  expectRejected(await enc("stand-up", "mover"), "is not Prone");
  expect(await mover()).toEqual(fresh);

  expectOk(await enc("status", "add", "--combatant", "mover", "--status", "Prone"));
  const prone = await mover();
  expect(prone.prone).toHaveLength(1);
  expect(prone).toMatchObject({ pos: { x: 0, y: 0 }, actions: 2, move: 4 });

  // 2. Crawl: one cell costs max(terrainCost, 2) = 2.
  expectOk(await enc("move", "--combatant", "mover", "--to", "1,0"));
  const crawled = await mover();
  expect(crawled).toMatchObject({ pos: { x: 1, y: 0 }, actions: 2, move: 2 });
  expect(crawled.prone).toEqual(prone.prone);

  // 3. Strict stand (decisions/0065): the standard move is already partly spent.
  expectRejected(await enc("stand-up", "mover"), "standing up is only legal before any movement this turn");
  expect(await mover()).toEqual(crawled);

  // 4. Undo the crawl: full move, back at 0,0, still Prone.
  expectOk(await enc("undo"));
  expect(await mover()).toEqual(prone);

  // 5. Happy path: Prone clears, move zeroes, actions and position untouched.
  expectOk(await enc("stand-up", "mover"));
  const stood = await mover();
  expect(stood).toMatchObject({ prone: [], pos: { x: 0, y: 0 }, actions: 2, move: 0 });

  // 6. Boost right after standing grants a fresh Speed.
  expectOk(await enc("boost", "mover"));
  const boosted = await mover();
  expect(boosted).toMatchObject({ prone: [], pos: { x: 0, y: 0 }, actions: 1, move: 4 });

  // 7. Undo the Boost, then the stand: the exact Prone instance and budget come back.
  expectOk(await enc("undo"));
  expect(await mover()).toEqual(stood);
  expectOk(await enc("undo"));
  expect(await mover()).toEqual(prone);
});
