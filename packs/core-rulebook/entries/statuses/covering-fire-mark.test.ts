/**
 * Entry test — "Covering Fire Mark" (status marker, engine-internal, `reaction-interrupt-window`
 * Phase 4 — `t_heavy_gunner:1`'s Covering Fire pin, the auto-clear-on-move half; extended
 * `third-party-reaction-offer` Phase 3 — the take-or-decline reaction-attack OFFER half). See the
 * entry module's doc comment for why it is a SEPARATE marker rather than a clause on
 * "Impaired" and for the declared-distance note; the "ends if the target damages you"
 * self-clear lives on `Covering Fire Watcher`.
 *
 * **Real gather-path reachability (the load-bearing proof, no `pilotEffectIds`/fixture
 * injection anywhere):** `resolveMoveTrigger`'s carrier IS the mover, and `gatherStatusHandlers`
 * reads the mover's OWN `c.statuses` array — so a combatant that genuinely carries this status
 * (however it got there) reaches the clause through the exact same vector production uses. The
 * Phase 3 addition below proves the SAME thing for the SECOND (`optional: true`) `on_move`
 * clause, through `checkpointRegistry.ts`'s real `gatherMoveCheckpoint`/
 * `AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER` — a genuinely marked mover (this entry's OWN
 * shipped entry, not a synthetic "Marked" fixture like `moveReactionCheckpoint.test.ts`'s
 * own proof) halts the checkpoint and routes the offer to the mark's `source`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type StatusRemoveStep,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER,
  AUTHORED_MOVE_REACTION_ID,
  diceInputSource,
  gatherMoveCheckpoint,
  MOVE_CHECKPOINT_CONSUMERS,
  MOVE_REACTION_DECLINE_OPTION,
  MOVE_REACTION_TAKE_OPTION,
  moveCheckpointPromptId,
  NeedsDecisionSignal,
  resolveMoveTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  type MoveCheckpointContext,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "Covering Fire Mark";

function unit(id: string, opts: { x: number; y: number; statuses?: Combatant["statuses"] }): Combatant {
  const { x, y, statuses = [] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: squareCell(x, y),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const MARKED_STATUSES: Combatant["statuses"] = [
  { name: "Impaired", expiry: { kind: "until_removed" }, source: "A" },
  { name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" },
];

describe('entry test: "Covering Fire Mark" — auto-clears Impaired + itself on a >1-space declared move', () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry's FIRST clause schema-validates as the non-optional on_move auto-clear clause (the second, `optional: true` offer clause is proven in its own describe block below)", () => {
    expect(shipped.id).toBe(ENTITY_ID);
    expect(shipped.effects[0]).toEqual({
      kind: "triggered",
      on: "move",
      match: { family: "move", distance: { ">": 1 } },
      effect: [
        { op: "remove_status", status: "Impaired", target: "self" },
        { op: "remove_status", status: "Covering Fire Mark", target: "self" },
      ],
    });
  });

  test("reachable off the REAL mover's own statuses (no injection): a >1-space declared move clears BOTH statuses", () => {
    const state = arena(unit("B", { x: 0, y: 0, statuses: MARKED_STATUSES }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    const resolved = resolveMoveTrigger({
      state,
      carrierId: "B",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      declaredMove: { from: squareCell(0, 0), to: squareCell(3, 0) }, // distance 3 > 1
    });
    if (resolved === null) throw new Error("expected a resolution, got null (the marker didn't fire)");

    const removed = resolved.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed.map((s) => s.status).sort()).toEqual(["Covering Fire Mark", "Impaired"]);
    expect(removed.every((s) => s.target === "B")).toBe(true);
  });

  test("a 1-space (NOT >1) declared move does not fire — the mark and Impaired both stay", () => {
    const state = arena(unit("B", { x: 0, y: 0, statuses: MARKED_STATUSES }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    const resolved = resolveMoveTrigger({
      state,
      carrierId: "B",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      declaredMove: { from: squareCell(0, 0), to: squareCell(1, 0) }, // distance 1, not > 1
    });
    expect(resolved).toBeNull();
  });

  test("control: the SAME marked mover + >1-space move, but WITHOUT the shipped entry in the overlay, fires nothing (not free-floating engine behavior)", () => {
    const state = arena(unit("B", { x: 0, y: 0, statuses: MARKED_STATUSES }));

    const resolved = resolveMoveTrigger({
      state,
      carrierId: "B",
      input: diceInputSource(scriptedDiceSource([])),
      overlay: SEED_OVERLAY,
      declaredMove: { from: squareCell(0, 0), to: squareCell(3, 0) },
    });
    expect(resolved).toBeNull();
  });

  test("control: a mover with NO Covering Fire Mark status (just carries Impaired from some other source) is untouched by a big move", () => {
    const state = arena(unit("B", { x: 0, y: 0, statuses: [{ name: "Impaired", expiry: { kind: "until_removed" }, source: "someone_else" }] }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    const resolved = resolveMoveTrigger({
      state,
      carrierId: "B",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      declaredMove: { from: squareCell(0, 0), to: squareCell(3, 0) },
    });
    expect(resolved).toBeNull(); // no handler gathered — this mover carries no marker status at all.
  });
});

// ── Phase 3 (`third-party-reaction-offer`): the SECOND on_move clause — the optional
// take-or-decline reaction-attack OFFER, routed to the mark's own `source` (the caster) ──────

/** A combatant carrying the SHIPPED "Covering Fire Mark" status, sourced from `caster`. */
function markedMover(shipped: OverlayEntry, caster: string, pos = squareCell(0, 0)): Combatant {
  return {
    id: "B",
    kind: "mech",
    name: "B",
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [{ name: shipped.id, expiry: { kind: "until_removed" }, source: caster }],
    pos,
  };
}

function casterUnit(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** Adds every combatant then activates `moverId` (⇒ `activation.turn.phase === "acting"` — the gate {@link gatherMoveCheckpoint} itself enforces). */
function activatedArena(cs: Combatant[], moverId: string): EncounterState {
  let s = arena(...cs);
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: moverId })).state;
  return s;
}

function checkpointCtx(state: EncounterState, over: Partial<MoveCheckpointContext> = {}): MoveCheckpointContext {
  return {
    state,
    declaredMove: { moverId: "B", from: squareCell(0, 0), to: squareCell(5, 0) }, // distance 5, > 1.
    choices: undefined,
    interactive: false,
    dice: scriptedDiceSource([]),
    ...over,
  };
}

describe('entry test: "Covering Fire Mark" — the take-or-decline reaction-attack OFFER (Phase 3, decisions/0096 §1)', () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry now carries BOTH on_move clauses: the non-optional auto-clear AND the optional offer", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "move",
          match: { family: "move", distance: { ">": 1 } },
          effect: [
            { op: "remove_status", status: "Impaired", target: "self" },
            { op: "remove_status", status: "Covering Fire Mark", target: "self" },
          ],
        },
        {
          kind: "triggered",
          on: "move",
          match: { family: "move", distance: { ">": 1 } },
          optional: true,
          name: "covering_fire",
          effect: [],
        },
      ],
    });
  });

  test("reachable off a REAL marked mover (no pilotEffectIds/fixture injection): a >1-space declared move offers the mark's SOURCE (the caster), not the mover, via the compiler's own eligibility rules", () => {
    const state = activatedArena([markedMover(shipped, "A"), casterUnit("A", 2, 2)], "B");
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const offers = AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(checkpointCtx(state, { overlay }));
    expect(offers.map((o) => o.watcherId)).toEqual(["A"]);
    expect(offers[0]!.who(checkpointCtx(state, { overlay }))).toBe("A");
    expect(offers[0]!.promptId(checkpointCtx(state, { overlay }))).toBe(moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "A"));
    expect(offers[0]!.options.map((o) => o.id).sort()).toEqual([MOVE_REACTION_DECLINE_OPTION, MOVE_REACTION_TAKE_OPTION].sort());
  });

  test("a 1-space (NOT >1) declared move offers nothing — the SAME declared_move_distance gate the auto-clear clause uses", () => {
    const state = activatedArena([markedMover(shipped, "A"), casterUnit("A", 2, 2)], "B");
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const offers = AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(
      checkpointCtx(state, { overlay, declaredMove: { moverId: "B", from: squareCell(0, 0), to: squareCell(1, 0) } }),
    );
    expect(offers).toEqual([]);
  });

  test("end-to-end reachability: wired into the UNMODIFIED default MOVE_CHECKPOINT_CONSUMERS list, gatherMoveCheckpoint halts for real and routes to the caster", () => {
    const state = activatedArena([markedMover(shipped, "A"), casterUnit("A", 2, 2)], "B");
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    let signal: NeedsDecisionSignal | undefined;
    try {
      // No second arg — the REAL default MOVE_CHECKPOINT_CONSUMERS list, not an injected one.
      gatherMoveCheckpoint(checkpointCtx(state, { overlay, interactive: true }));
    } catch (err) {
      if (err instanceof NeedsDecisionSignal) signal = err;
      else throw err;
    }
    expect(signal).toBeDefined();
    expect(signal!.who).toBe("A");
    expect(signal!.promptId).toBe(moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "A"));
    expect(MOVE_CHECKPOINT_CONSUMERS).toContain(AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER);
  });

  test("the auto-clear (non-optional) clause and the offer (optional) clause never double-fire each other: resolveMoveTrigger's automatic fire excludes the optional offer clause", () => {
    const state = arena(unit("B", { x: 0, y: 0, statuses: [{ name: "Impaired", expiry: { kind: "until_removed" }, source: "A" }, { name: ENTITY_ID, expiry: { kind: "until_removed" }, source: "A" }] }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const resolved = resolveMoveTrigger({
      state,
      carrierId: "B",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      declaredMove: { from: squareCell(0, 0), to: squareCell(5, 0) },
    });
    if (resolved === null) throw new Error("expected the non-optional auto-clear clause to fire");
    // Only the two remove_status steps from the AUTO-CLEAR clause — the offer clause's empty
    // effect contributes nothing even though it shares the same gather + condition.
    const removed = resolved.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed.map((s) => s.status).sort()).toEqual(["Covering Fire Mark", "Impaired"]);
    expect(resolved.steps).toHaveLength(2);
  });
});
