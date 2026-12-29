/**
 * RAW Boost (raw-movement-enforcement Phase 2, Lancer Core p.73). Ported from
 * `cli/scripts/raw-boost.sh`.
 *
 * Boost is a Quick action that grants the active unit +Speed of move budget on top of its
 * standard move, charged against the action economy, undoable, and capped once per turn by the
 * reducer's `actionUses` ledger (decisions/0052), not by the action-point budget.
 *
 * The mover is an Everest (Speed 4). Encounter commands run as the GM, as the bash harness did.
 * Movement draws no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "boost";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The mover's position and the active turn's budget (remaining move and actions, Boost uses). */
async function mover(): Promise<{ x: number; y: number; actor: string; move: number; actions: number; boosts: number | undefined }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const { pos } = state.combatants.mover;
  const turn = state.activation.turn;
  return { x: pos.x, y: pos.y, actor: turn.actor, move: turn.budget.move, actions: turn.budget.actions, boosts: turn.budget.actionUses.boost };
}

test("raw boost: +Speed of move for a Quick action, undo restores budget and ledger, once per turn", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Surge", "--name", "Max Power", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Boots", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  // First placement is a deploy, exempt from the move budget.
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0"));

  // 1. Activation binds move 4 and actions 2, with no Boost used.
  expectOk(await enc("activate-unit", "mover"));
  expect(await mover()).toEqual({ x: 0, y: 0, actor: "mover", move: 4, actions: 2, boosts: undefined });

  // 2. Moving the full Speed spends the standard move; one more square, with the Boost refused
  //    (`--no-boost`), is rejected and the mover stays.
  expectOk(await enc("move", "--combatant", "mover", "--to", "4,0"));
  expect(await mover()).toEqual({ x: 4, y: 0, actor: "mover", move: 0, actions: 2, boosts: undefined });
  expectRejected(await enc("move", "--combatant", "mover", "--to", "5,0", "--no-boost", "--json"), "within move budget 0");
  expect(await mover()).toEqual({ x: 4, y: 0, actor: "mover", move: 0, actions: 2, boosts: undefined });

  // 3. Boost tops the move budget up by Speed and spends a Quick action.
  expectOk(await enc("boost", "mover"));
  expect(await mover()).toEqual({ x: 4, y: 0, actor: "mover", move: 4, actions: 1, boosts: 1 });

  // 4. A move of cost 4 now fits against the topped-up budget.
  expectOk(await enc("move", "--combatant", "mover", "--to", "8,0"));
  expect(await mover()).toEqual({ x: 8, y: 0, actor: "mover", move: 0, actions: 1, boosts: 1 });

  // 5. Undo the move, then undo the Boost: budget, action point and the Boost ledger all restore.
  expectOk(await enc("undo"));
  expect(await mover()).toEqual({ x: 4, y: 0, actor: "mover", move: 4, actions: 1, boosts: 1 });
  expectOk(await enc("undo"));
  const afterUndo = await mover();
  expect(afterUndo).toMatchObject({ x: 4, y: 0, actor: "mover", move: 0, actions: 2 });
  expect(afterUndo.boosts ?? 0).toBe(0);

  // 6. Boost is available again; a second Boost the same turn hits the once-per-turn wall even
  //    though a Quick action is still held, and changes nothing.
  expectOk(await enc("boost", "mover"));
  expect(await mover()).toEqual({ x: 4, y: 0, actor: "mover", move: 4, actions: 1, boosts: 1 });
  expectRejected(await enc("boost", "mover", "--json"), "already used Boost this turn (once per turn)");
  expect(await mover()).toEqual({ x: 4, y: 0, actor: "mover", move: 4, actions: 1, boosts: 1 });
});

test("move: a move only a Boost reaches Boosts and moves as one undo step; a second one is refused naming the Boost", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Surge", "--name", "Max Power", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Boots", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc("activate-unit", "mover"));

  // With --no-boost, a cell past Speed 4 is rejected.
  expectRejected(await enc("move", "--combatant", "mover", "--to", "6,0", "--no-boost", "--json"), "within move budget 4");
  expect(await mover()).toEqual({ x: 0, y: 0, actor: "mover", move: 4, actions: 2, boosts: undefined });

  // By default the room folds the Boost ahead of the move.
  expectOk(await enc("move", "--combatant", "mover", "--to", "6,0"));
  expect(await mover()).toEqual({ x: 6, y: 0, actor: "mover", move: 2, actions: 1, boosts: 1 });

  // One undo takes back the Boost and the move together.
  expectOk(await enc("undo"));
  const undone = await mover();
  expect(undone).toMatchObject({ x: 0, y: 0, actor: "mover", move: 4, actions: 2 });
  expect(undone.boosts ?? 0).toBe(0);

  // Boost, move out the whole budget, then a move past it: the Boost is used, so it is refused.
  expectOk(await enc("move", "--combatant", "mover", "--to", "6,0"));
  expectRejected(await enc("move", "--combatant", "mover", "--to", "9,0", "--json"), "already used Boost this turn");
  expect(await mover()).toEqual({ x: 6, y: 0, actor: "mover", move: 2, actions: 1, boosts: 1 });
});
