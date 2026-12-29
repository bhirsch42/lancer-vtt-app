/**
 * RAW ENGAGEMENT's mid-move STOP and DISENGAGE over the `lvtt` command surface (Lancer Core p.62,
 * p.74; `decisions/0061`). Ported from `cli/scripts/movement-engagement.sh`.
 *
 * Half 1, the stop: a mover that becomes Engaged by an equal-Size hostile mid-move stops at the
 * ring cell and forfeits its whole remaining move budget (the pool is zeroed, not just charged the
 * traveled cost). A later Boost grants a fresh Speed's worth; moving away is ordinary; moving back
 * adjacent is a fresh stop (positions-only, per-edge).
 *
 * Half 2, Disengage: a Full action that lands a Disengaged status. The mover then glides through a
 * brand-new engagement at ordinary cost, still carries Engaged, can't be targeted by a manual
 * Overwatch, and loses Disengaged at its own turn end.
 *
 * Movement draws no dice. The equal-Size hostile is spawned from the NPC pack fixture.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "me";
const DECLINE_OVERWATCH = "move_checkpoint:overwatch:foe=decline";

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

type Snapshot = {
  pos: { x: number; y: number };
  statuses: string[];
  /** Remaining move budget this turn. */
  move: number;
  moveSpent: number;
  actions: number;
  actor: string | undefined;
  foeHp: number;
  foeReaction: unknown;
};

async function snapshot(): Promise<Snapshot> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const mover = state.combatants.mover;
  const turn = state.activation.turn;
  return {
    pos: { x: mover.pos.x, y: mover.pos.y },
    statuses: (mover.statuses ?? []).map((s: { name: string }) => s.name),
    move: turn?.budget?.move,
    moveSpent: turn?.budget?.spent?.move,
    actions: turn?.budget?.actions,
    actor: turn?.actor,
    foeHp: state.combatants.foe.current.hp,
    foeReaction: state.activation.reactionSlot?.foe,
  };
}

/** mover and foe alternate; end-round reopens on the PC side with a fresh budget. */
async function nextTurnForMover() {
  expectOk(await enc("end-turn", "mover"));
  expectOk(await enc("activate-unit", "foe"));
  expectOk(await enc("end-turn", "foe"));
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "mover"));
}

test("engagement stops a move and zeroes the budget; Disengage glides through, blocks Overwatch, expires at turn end", async () => {
  // Everest: Size 1, Speed 4.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Mover", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // mover at (0,0), an equal-Size hostile (assault, Size 1) at (3,0): distance 3, within Speed 4.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Hostile", "--combatant-id", "foe"));
  expectOk(await enc("place", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "3,0"));
  expectOk(await enc("activate-unit", "mover"));
  const start = await snapshot();
  expect(start.move).toBe(4);
  expect(start.statuses).not.toContain("Engaged");

  // 1. APPROACH-STOPS-AND-ZEROES: (2,0) costs 2 of 4, becomes Engaged, the spare 2 are forfeit.
  expectOk(await enc("move", "--combatant", "mover", "--to", "2,0"));
  const stopped = await snapshot();
  expect(stopped.pos).toEqual({ x: 2, y: 0 });
  expect(stopped.statuses).toContain("Engaged");
  expect(stopped.move).toBe(0);
  expect(stopped.moveSpent).toBe(4);

  // Beyond the ring is unreachable without a Boost (`--no-boost` refuses the fold). Overwatch is
  // declined inline so this measures the rejection (exit 1 exactly), not a needs-decision halt.
  expectRejected(
    await enc("move", "--combatant", "mover", "--to", "5,0", "--no-boost", "--choice", DECLINE_OVERWATCH),
    "cannot reach 5,0",
  );
  const afterBeyond = await snapshot();
  expect(afterBeyond.pos).toEqual({ x: 2, y: 0 });
  expect(afterBeyond.move).toBe(0);
  expect(afterBeyond.foeHp).toBe(stopped.foeHp);

  // 2. BOOST-THEN-AWAY: Boost grants a fresh 4; moving away to (0,0) is an ordinary decrement.
  expectOk(await enc("boost", "mover"));
  expect((await snapshot()).move).toBe(4);
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0", "--choice", DECLINE_OVERWATCH));
  const away = await snapshot();
  expect(away.pos).toEqual({ x: 0, y: 0 });
  expect(away.move).toBe(2);
  expect(away.statuses).not.toContain("Engaged");

  // 3. RE-APPROACH-RE-STOPS: back to (2,0) is a fresh stop, zeroed again.
  expectOk(await enc("move", "--combatant", "mover", "--to", "2,0"));
  const restopped = await snapshot();
  expect(restopped.pos).toEqual({ x: 2, y: 0 });
  expect(restopped.statuses).toContain("Engaged");
  expect(restopped.move).toBe(0);

  // HALF 2 — DISENGAGE. A fresh turn: actions 2/2, move 4/4.
  await nextTurnForMover();
  const fresh = await snapshot();
  expect(fresh.actor).toBe("mover");
  expect(fresh.actions).toBe(2);
  expect(fresh.move).toBe(4);

  // Step off to (1,0), breaking adjacency (distance 2) so the next approach is a NEW engagement.
  expectOk(await enc("move", "--combatant", "mover", "--to", "1,0", "--choice", DECLINE_OVERWATCH));
  const stepped = await snapshot();
  expect(stepped.pos).toEqual({ x: 1, y: 0 });
  expect(stepped.move).toBe(3);

  // Disengage: a Full action (both points) that lands Disengaged.
  expectOk(await enc("disengage", "mover"));
  const disengaged = await snapshot();
  expect(disengaged.statuses).toContain("Disengaged");
  expect(disengaged.actions).toBe(0);

  // (1,0) -> (3,1): distance 2, lands adjacent to foe mid-move. Disengaged, it completes the move
  // at ordinary cost: 3 - 2 = 1 left, not zeroed.
  expectOk(await enc("move", "--combatant", "mover", "--to", "3,1"));
  const glided = await snapshot();
  expect(glided.pos).toEqual({ x: 3, y: 1 });
  expect(glided.move).toBe(1);

  // Disengage scopes to movement, not the Engaged condition: mover carries both.
  expect(glided.statuses).toContain("Disengaged");
  expect(glided.statuses).toContain("Engaged");

  // A manual Overwatch at the Disengaged mover is rejected (exit 1 exactly, not a halt): no HP
  // change, foe's reaction stays unspent.
  const moverHp = expectOk(await enc("show", "--json")).json!.state.combatants.mover.current.hp;
  expectRejected(await enc("attack", "foe", "mover", "--overwatch"), "Disengaged");
  const afterOverwatch = expectOk(await enc("show", "--json")).json!.state;
  expect(afterOverwatch.combatants.mover.current.hp).toBe(moverHp);
  expect(afterOverwatch.activation.reactionSlot?.foe).toEqual(glided.foeReaction);
  expect(afterOverwatch.activation.reactionSlot?.foe).not.toBe(0);

  // Disengaged expires at the carrier's own turn end.
  expectOk(await enc("end-turn", "mover"));
  expect((await snapshot()).statuses).not.toContain("Disengaged");
});
