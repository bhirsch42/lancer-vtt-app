/**
 * **The recording dice wrapper is a byte-identical pass-through at the room boundary**
 * (`projects/silent-equipment-autopick.md` Phase 1 step 1, `decisions/0164` Decision 1).
 *
 * Step 1 changed what dice source the room hands the referee: `applyHookedPlan` now builds
 * `recordingDiceSource([], this.dice)` for the whole hooked-command chain, and `refereeMove`
 * threads its checkpoint source through the post-move followup chain. Every hooked command in the
 * game, on every turn, now draws through a wrapper it previously did not — so the claim that needs
 * pinning is a NEGATIVE one: nothing about any existing resolution changed.
 *
 * **How the "before" is obtained without a time machine.** The referee is a pure function of
 * `(state, command, ctx)`, and before step 1 the room passed its bare `DiceSource` as `ctx.dice`.
 * So the pre-change behaviour is exactly `refereeCommand`/`refereeMove` called directly with an
 * UNWRAPPED source over the same seed — which is what each case below compares the room's real
 * outcome against. Not two runs of the same wired path (that would be true by construction).
 *
 * **Non-vacuity.** Each case drives a hazard that genuinely draws (a dangerous-terrain ENGINEERING
 * check), asserts a `save` step actually landed, and carries a control proving a different seed
 * produces a different outcome. Without those, "identical" would be satisfied by nothing having
 * rolled at all. Measured, not asserted: replacing `applyHookedPlan`'s `recordingDiceSource([], …)`
 * with a bogus one-value prefix (`[3]`) took the `end_turn` case red — the mover ended on 15 HP
 * where the direct call left it on 20 — and collapsed the seed control onto the same value. The
 * two `request_move` cases stayed green under that mutation, correctly: `request_move` is routed
 * through `applyMoveIntent`/`refereeMove`, not `applyHookedPlan`, which is why the two entry points
 * are pinned separately here rather than by one shared case.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { MOVE_CHECKPOINT_CONSUMERS, refereeCommand, refereeMove, seededDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const roleOf: RoleOf = () => "gm";
const START: Cell = squareCell(0, 0);
const HAZARD: Cell = squareCell(1, 0);
const SEED = 4242;
const OTHER_SEED = 31337;

function mover(pos: Cell): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "B",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, allegiance: "pc", weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

/** A room with `B` placed at `pos`, a dangerous cell at {@link HAZARD}, `B` activated, and the round bumped to 1 (the dangerous-terrain once-per-round cap is unspent only when `round !== 0`). */
function room(pos: Cell, seed: number) {
  const id = "enc";
  const r = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), roleOf, dice: seededDiceSource(seed) });
  const gm = new FakeSocket();
  const gmid = r.join(gm, "gm");
  let seq = 0;
  const cmd = (command: EncounterCommand): void => {
    r.handle(gmid, { type: "encounter_command", seq: ++seq, command });
  };
  cmd({ type: "add_combatant", actorId: gmid, combatant: mover(pos) });
  cmd({ type: "set_terrain", actorId: gmid, cell: HAZARD, terrain: customTerrainCell({ dangerous: true }) });
  cmd({ type: "activate_unit", actorId: gmid, combatantId: "B" });
  cmd({ type: "set_activation", actorId: gmid, activation: { ...r.state.activation, round: 1 } });
  return { r, gmid, cmd, nextSeq: () => ++seq };
}

/** The dangerous-terrain ENGINEERING save recorded on a state's combatant — read off HP + the spent cap, the two facts the check writes. */
function outcome(state: EncounterState): { hp: number; pos: Cell | null | undefined; resources: Record<string, number> | undefined } {
  const b = state.combatants["B"]!;
  return { hp: b.current.hp, pos: b.pos, resources: b.current.resources };
}

describe("the hooked-command chain's recording source is a pass-through (end_turn)", () => {
  test("the room's end_turn matches a direct refereeCommand over an UNWRAPPED source of the same seed", () => {
    const { r, gmid, nextSeq } = room(HAZARD, SEED);
    const before = r.state;

    // The pre-step-1 wiring, reproduced exactly: the bare seeded source as `ctx.dice`.
    const expected = refereeCommand(before, { type: "end_turn", actorId: gmid, combatantId: "B" }, { actorId: gmid, dice: seededDiceSource(SEED), overlay: SEED_OVERLAY });

    // Non-vacuity: the chain really did roll a dangerous-terrain check.
    const saves = expected.entries.flatMap((e) => ("steps" in e.command ? (e.command.steps as { op: string; against?: string }[]) : [])).filter((s) => s.op === "save" && s.against === "engineering");
    expect(saves).toHaveLength(1);

    r.handle(gmid, { type: "encounter_command", seq: nextSeq(), command: { type: "end_turn", actorId: gmid, combatantId: "B" } });
    expect(outcome(r.state)).toEqual(outcome(expected.finalState));
  });

  test("control — a different seed genuinely produces a different end_turn outcome", () => {
    const a = room(HAZARD, SEED);
    const b = room(HAZARD, OTHER_SEED);
    a.r.handle(a.gmid, { type: "encounter_command", seq: a.nextSeq(), command: { type: "end_turn", actorId: a.gmid, combatantId: "B" } });
    b.r.handle(b.gmid, { type: "encounter_command", seq: b.nextSeq(), command: { type: "end_turn", actorId: b.gmid, combatantId: "B" } });
    expect(outcome(b.r.state).hp).not.toBe(outcome(a.r.state).hp);
  });
});

describe("refereeMove's threaded checkpoint source is a pass-through (request_move)", () => {
  test("the room's request_move matches a direct refereeMove over an UNWRAPPED source of the same seed", () => {
    const { r, gmid } = room(START, SEED);
    const before = r.state;

    const expected = refereeMove(
      before,
      { type: "request_move", combatantId: "B", to: HAZARD },
      { actorId: gmid, dice: seededDiceSource(SEED), overlay: SEED_OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS },
    );
    const saves = expected.entries.flatMap((e) => ("steps" in e.command ? (e.command.steps as { op: string; against?: string }[]) : [])).filter((s) => s.op === "save" && s.against === "engineering");
    expect(saves).toHaveLength(1);

    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "B", to: HAZARD } });
    expect(outcome(r.state)).toEqual(outcome(expected.finalState));
  });

  test("control — a different seed genuinely produces a different post-move hazard outcome", () => {
    const a = room(START, SEED);
    const b = room(START, OTHER_SEED);
    a.r.handle(a.gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "B", to: HAZARD } });
    b.r.handle(b.gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "B", to: HAZARD } });
    expect(outcome(b.r.state).hp).not.toBe(outcome(a.r.state).hp);
  });
});
