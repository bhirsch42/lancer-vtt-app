/**
 * **One recording dice source per halt-capable chain** (`decisions/0164` Decision 1) — the pin for
 * `refereeMove`'s post-move followup chain, and for the nesting trap that is the single most
 * likely way to get D1 wrong (`projects/silent-equipment-autopick.md` R2).
 *
 * **The contract.** A halt-and-replay only reproduces if every die drawn before the halt point was
 * recorded, and replays out of the same log afterwards. `refereeMove` already builds a
 * `recordingDiceSource` for the checkpoint gather; the post-move chain (`MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` →
 * dangerous terrain → mine triggers → bulldoze) must run on **that same instance**, so:
 *   - a re-submit carrying the whole chain's recorded log reproduces the whole chain, not just its
 *     checkpoint prefix; and
 *   - each of the chain's draws appears **once** in the log, at its own index.
 *
 * **The nesting trap this file exists to catch.** Building a SECOND `recordingDiceSource` over the
 * same `recordedDice` for the followups replays the checkpoint's prefix *again* into the hazards —
 * the mover's dangerous-terrain save would re-use the checkpoint's first draw instead of its own.
 * That fails silently: no error, no rejection, a different outcome than the one the player was
 * shown. Measured, not asserted: the double-wrapped wiring was applied as a deliberate mutation
 * and "THE NESTING PIN" below went red exactly that way — the recorded log was `[6, 2, 12]` (two
 * checkpoint draws then the hazard's own save), and the second wrapper replayed the log from index
 * 0, so the hazard's ENGINEERING save came out **6** instead of **12**: a failed save and 5 kinetic
 * damage where the first run passed and took none. Every other case in this file stayed green under
 * that mutation, including the byte-identity control — which is why the pin has to exist.
 *
 * **Why a test checkpoint consumer that draws.** `checkpointRegistry.ts` threads `dice` into
 * `MoveCheckpointContext` explicitly "for a future consumer whose eligibility or outcome needs a
 * draw", and notes that no shipped consumer draws today. That is exactly why the trap is latent
 * rather than live: with a zero-length checkpoint prefix the correct and double-wrapped wirings
 * are indistinguishable. The fixture below supplies the draw the registry already anticipates, so
 * the prefix is non-empty and the two wirings genuinely diverge. It raises no offer, so the gather
 * clears and the move commits exactly as it would with the shipped (empty) consumer list.
 *
 * All three of `refereeMove`'s paths into `driveMoveAndFollowups` are covered: the two that follow
 * a checkpoint gather (which must REUSE its instance) and the `skipCheckpoint` early return (which
 * returns before the gather's wrapper is built, so it needs its own, built from
 * `intent.recordedDice`).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type Cell,
  type Combatant,
  type EncounterState,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { RequestMove } from "@lancer-vtt/shared";
import { recordingDiceSource, seededDiceSource, type RecordingDiceSource } from "../../dice";
import { SEED_OVERLAY } from "../effects";
import type { MoveCheckpointConsumer } from "../checkpointRegistry";
import { refereeMove, type RefereeMoveCtx } from "./refereeMove";

const GM = "gm";
const ORIGIN = hexCell(0, 0);
const DANGEROUS = hexCell(1, 0);

/** How many d20s the test checkpoint consumer draws — the prefix length every assertion below indexes against. */
const CHECKPOINT_DRAWS = 2;

/**
 * The two seeds every case here runs on. `SEED_A` is chosen so the checkpoint prefix (6, 2) and the
 * hazard's own save (12) are all distinct, which is what makes a replayed prefix observable rather
 * than a coincidence, and so the save PASSES — a pass draws nothing further, pinning the chain's
 * whole log at exactly `CHECKPOINT_DRAWS + 1`. `SEED_B` is any different sequence; the non-vacuity
 * cases below prove it genuinely diverges rather than asserting it.
 */
const SEED_A = 42;
const SEED_B = 999_999;

/**
 * A checkpoint consumer that DRAWS and raises no offer. See this file's header for why the fixture
 * exists: it supplies the non-empty checkpoint prefix the shipped consumers do not draw yet, which
 * is what makes the correct and double-wrapped wirings distinguishable at all.
 */
const DRAWING_CONSUMER: MoveCheckpointConsumer = {
  id: "test_drawing_consumer",
  compile(ctx) {
    for (let i = 0; i < CHECKPOINT_DRAWS; i++) ctx.dice.roll(20);
    return [];
  },
};

function mover(pos: Cell | null): Combatant {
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

/** `B` placed at `pos`, a dangerous cell at {@link DANGEROUS}, `B` activated, and the round bumped to 1 (the once-per-round dangerous-terrain cap is unspent only when `round !== 0`). */
function arena(pos: Cell | null): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mover(pos) })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: DANGEROUS, terrain: customTerrainCell({ dangerous: true }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "B" })).state;
  return unwrap(applyEncounter(s, { type: "set_activation", actorId: GM, activation: { ...s.activation, round: 1 } })).state;
}

function ctxWith(dice: RefereeMoveCtx["dice"], consumers: readonly MoveCheckpointConsumer[]): RefereeMoveCtx {
  return { dice, overlay: SEED_OVERLAY, checkpointConsumers: consumers, actorId: GM };
}

/** The ENGINEERING save the dangerous-terrain followup rolled, read off the plan's applied steps. */
function hazardSaveD20(plan: { entries: { command: { type: string } }[] }): number | undefined {
  for (const e of plan.entries) {
    const c = e.command as { type: string; steps?: { op: string; against?: string; d20?: number }[] };
    const save = c.steps?.find((s) => s.op === "save" && s.against === "engineering");
    if (save?.d20 !== undefined) return save.d20;
  }
  return undefined;
}

/** Run `refereeMove` over a recording source the TEST owns, so the whole chain's draw sequence is observable from outside. */
function runRecorded(args: { state: EncounterState; intent: RequestMove; consumers: readonly MoveCheckpointConsumer[]; seed: number }): { plan: ReturnType<typeof refereeMove>; log: number[]; outer: RecordingDiceSource } {
  const outer = recordingDiceSource([], seededDiceSource(args.seed));
  const plan = refereeMove(args.state, args.intent, ctxWith(outer, args.consumers));
  return { plan, log: outer.log(), outer };
}

describe("refereeMove's post-move chain runs on the checkpoint's recording source (decisions/0164 D1)", () => {
  const to = DANGEROUS;
  const intent: RequestMove = { type: "request_move", combatantId: "B", to };

  test("the chain's draws land in ONE log, each once: the checkpoint's prefix then the hazard's own save", () => {
    const { plan, log } = runRecorded({ state: arena(ORIGIN), intent, consumers: [DRAWING_CONSUMER], seed: SEED_A });
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants["B"]!.pos).toEqual(to);

    const d20 = hazardSaveD20(plan);
    expect(d20).toBeDefined();

    // The hazard's save is the draw right after the checkpoint prefix, and it is in the log once.
    expect(log[CHECKPOINT_DRAWS]).toBe(d20!);
    expect(log.filter((v, i) => i >= CHECKPOINT_DRAWS && v === d20!)).toHaveLength(1);

    // The save passed, so nothing downstream drew: the whole chain's log is the prefix plus this
    // one draw, which is the "appears once" claim stated as a length rather than a search.
    expect(log).toHaveLength(CHECKPOINT_DRAWS + 1);

    // The premise the nesting pin below rests on: the prefix and the hazard draw genuinely differ,
    // so replaying the prefix into the hazard is observable rather than a coincidence.
    expect(log.slice(0, CHECKPOINT_DRAWS)).not.toContain(d20!);
  });

  test("THE NESTING PIN — a re-submit carrying the whole chain's log reproduces the WHOLE chain, hazard included", () => {
    const state = arena(ORIGIN);
    const first = runRecorded({ state, intent, consumers: [DRAWING_CONSUMER], seed: SEED_A });
    expect(first.plan.rejection).toBeUndefined();

    // Re-submit the same move with the recorded log, over a source that would draw DIFFERENT
    // values if anything on the chain reached past the log. A second wrapper over the same log
    // would instead feed the hazard the checkpoint's prefix — see this file's header.
    const replay = runRecorded({ state, intent: { ...intent, recordedDice: first.log }, consumers: [DRAWING_CONSUMER], seed: SEED_B });
    expect(replay.plan.rejection).toBeUndefined();
    expect(hazardSaveD20(replay.plan)).toBe(hazardSaveD20(first.plan));
    expect(replay.plan.entries).toEqual(first.plan.entries);
    expect(replay.plan.finalState).toEqual(first.plan.finalState);
  });

  test("byte-identity control — the same seed with no recorded log reproduces the run exactly (the wrapper is a pass-through on `[]`)", () => {
    const state = arena(ORIGIN);
    const a = runRecorded({ state, intent, consumers: [DRAWING_CONSUMER], seed: SEED_A });
    const b = runRecorded({ state, intent, consumers: [DRAWING_CONSUMER], seed: SEED_A });
    expect(b.log).toEqual(a.log);
    expect(b.plan.entries).toEqual(a.plan.entries);
  });

  test("non-vacuity — a DIFFERENT seed with no recorded log genuinely changes the hazard save", () => {
    const state = arena(ORIGIN);
    const a = runRecorded({ state, intent, consumers: [DRAWING_CONSUMER], seed: SEED_A });
    const b = runRecorded({ state, intent, consumers: [DRAWING_CONSUMER], seed: SEED_B });
    expect(hazardSaveD20(b.plan)).not.toBe(hazardSaveD20(a.plan));
  });
});

describe("refereeMove's `skipCheckpoint` early return builds its own recording source (decisions/0164 D1)", () => {
  /**
   * The third path into `driveMoveAndFollowups`, and the one easiest to miss: a zero-distance move
   * (or a placement) returns BEFORE the checkpoint gather's wrapper is constructed, so there is no
   * existing instance to thread — it needs its own, built from `intent.recordedDice`. It still runs
   * the full post-move hazard chain.
   */
  test("a zero-distance move on a dangerous cell replays its hazard chain out of the recorded log", () => {
    const state = arena(DANGEROUS);
    const intent: RequestMove = { type: "request_move", combatantId: "B", to: DANGEROUS };

    const first = runRecorded({ state, intent, consumers: [], seed: SEED_A });
    expect(first.plan.rejection).toBeUndefined();
    expect(hazardSaveD20(first.plan)).toBeDefined();
    // Nothing ran before the followups on this path, so the hazard's save IS the log's first draw.
    expect(first.log[0]).toBe(hazardSaveD20(first.plan)!);

    const replay = runRecorded({ state, intent: { ...intent, recordedDice: first.log }, consumers: [], seed: SEED_B });
    expect(replay.plan.rejection).toBeUndefined();
    expect(hazardSaveD20(replay.plan)).toBe(hazardSaveD20(first.plan));
    expect(replay.plan.entries).toEqual(first.plan.entries);
  });

  test("non-vacuity — the same zero-distance move on a different seed draws a different save", () => {
    const state = arena(DANGEROUS);
    const intent: RequestMove = { type: "request_move", combatantId: "B", to: DANGEROUS };
    const a = runRecorded({ state, intent, consumers: [], seed: SEED_A });
    const b = runRecorded({ state, intent, consumers: [], seed: SEED_B });
    expect(hazardSaveD20(b.plan)).not.toBe(hazardSaveD20(a.plan));
  });
});
