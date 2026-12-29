/**
 * `pause_status_expiry` (ms_stay_of_execution's "any active effects on your target are frozen
 * in time"): the duration bus's (`durationBus.ts`) expiry-timer SUSPEND. Proves the engine
 * primitive at both layers:
 *
 *   - **`statusCleanupSteps`/`expiresAt` directly** — a `suspended: true` instance never
 *     expires at its matching lifecycle event (across every event kind, including the
 *     scene-end sweep that normally catches everything), and resumes ordinary matching
 *     the instant it's un-suspended (expiring at the NEXT matching event, not the one it
 *     was frozen through).
 *   - **The `status_suspend_set` step round-trip** (`applyResolvedStep`/`invertStep`) —
 *     the flag flips cleanly and self-inverts, and a fire-then-undo-then-redo sequence
 *     reproduces byte-identical state (the replay-determinism proof every state-mutating
 *     lifecycle primitive owes, mirroring `actionTakenTrigger.test.ts`).
 *
 * The engine half only — never an entry test.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  applyResolvedStep,
  invertStep,
  invertSteps,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type StatusSuspendSetStep,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { goneSources, statusCleanupSteps } from "./cleanupListeners";
import type { LifecycleEvent } from "./durationBus";

const GM = "gm";

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2 },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

describe("durationBus — pause_status_expiry (P5): a suspended instance never expires", () => {
  test("CONTROL: an ordinary (non-suspended) target_next_turn_end status expires when the carrier's turn ends", () => {
    const state = arena(placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }]), squareCell(0, 0)));
    const steps = statusCleanupSteps(state, { kind: "turn_end", combatant: "B", turnOrdinal: 0 });
    expect(steps).toEqual([{ op: "status_remove", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }]);
  });

  test("a SUSPENDED target_next_turn_end status does NOT expire at its normal lifecycle point", () => {
    const state = arena(
      placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A", suspended: true }]), squareCell(0, 0)),
    );
    const steps = statusCleanupSteps(state, { kind: "turn_end", combatant: "B", turnOrdinal: 0 });
    expect(steps).toEqual([]);
  });

  test("suspend blocks expiry regardless of WHICH lifecycle event fires — even scene_end's whole-board sweep", () => {
    const state = arena(placed(mech("B", [{ name: "Marked", expiry: { kind: "scene" }, suspended: true }]), squareCell(0, 0)));
    const events: LifecycleEvent[] = [
      { kind: "turn_end", combatant: "B", turnOrdinal: 0 },
      { kind: "turn_start", combatant: "B", turnOrdinal: 0 },
      { kind: "round_end" },
      { kind: "scene_end" },
    ];
    for (const event of events) {
      expect(statusCleanupSteps(state, event)).toEqual([]);
    }
  });

  test("un-suspending resumes ordinary matching: the instance expires the NEXT time its normal event fires", () => {
    // Frozen through one turn_end (no expiry)...
    const frozen = arena(
      placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A", suspended: true }]), squareCell(0, 0)),
    );
    expect(statusCleanupSteps(frozen, { kind: "turn_end", combatant: "B", turnOrdinal: 0 })).toEqual([]);

    // ...then un-suspended (the `status_suspend_set` step, applied)...
    const resumeStep: StatusSuspendSetStep = { op: "status_suspend_set", target: "B", status: "Impaired", suspended: false, prev: true };
    const resumed = applyResolvedStep(frozen, resumeStep);
    // `suspended` drops back to true absence (not an explicit `false` residue) — mirrors
    // every other omitted-when-off StatusInstance facet (`cause`/`partner`).
    expect(resumed.combatants.B!.statuses[0]!.suspended).toBeUndefined();

    // ...still doesn't expire on an UNRELATED event (round_end doesn't match target_next_turn_end)...
    expect(statusCleanupSteps(resumed, { kind: "round_end" })).toEqual([]);

    // ...but DOES expire the next time its own matching event fires — exactly as if it had
    // never been frozen (no missed-event catch-up, no elapsed-time bookkeeping).
    expect(statusCleanupSteps(resumed, { kind: "turn_end", combatant: "B", turnOrdinal: 0 })).toEqual([
      { op: "status_remove", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" },
    ]);
  });

  test("no live instance of the named status is a no-op at `status_suspend_set` playback", () => {
    const state = arena(placed(mech("B", []), squareCell(0, 0)));
    const step: StatusSuspendSetStep = { op: "status_suspend_set", target: "B", status: "Ghost", suspended: true, prev: false };
    expect(applyResolvedStep(state, step)).toBe(state); // referentially unchanged — a true no-op.
  });

  test("suspending an already-suspended instance (or resuming an already-live one) is idempotent", () => {
    const state = arena(placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, suspended: true }]), squareCell(0, 0)));
    const step: StatusSuspendSetStep = { op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: true };
    expect(applyResolvedStep(state, step)).toBe(state);
  });
});

describe("status_suspend_set — step round-trip + replay-determinism", () => {
  test("self-inverts: suspend then invertStep resumes, redo-of-the-inverse re-suspends", () => {
    const suspend: StatusSuspendSetStep = { op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: false };
    const resume = invertStep(suspend);
    expect(resume).toEqual({ op: "status_suspend_set", target: "B", status: "Impaired", suspended: false, prev: true });
    const redo = invertStep(resume!);
    expect(redo).toEqual(suspend);
  });

  test("fire → undo → redo reproduces byte-identical state (the replay-determinism proof)", () => {
    const original = arena(
      placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }]), squareCell(0, 0)),
    );
    const suspendStep: StatusSuspendSetStep = { op: "status_suspend_set", target: "B", status: "Impaired", suspended: true, prev: false };

    // Fire: suspend the timer.
    const afterFire = unwrap(
      applyEncounter(original, { type: "apply_resolved", actorId: GM, steps: [suspendStep], kind: "action" }),
    ).state;
    expect(afterFire.combatants.B!.statuses[0]!.suspended).toBe(true);
    // While suspended, the normal turn_end expiry is blocked.
    expect(statusCleanupSteps(afterFire, { kind: "turn_end", combatant: "B", turnOrdinal: 0 })).toEqual([]);

    // Undo: the room's inverse-of-the-resolution path (mirrors `invertSteps` + a second
    // `apply_resolved` — the SAME round-trip every resolved-step resolution takes).
    const undone = unwrap(
      applyEncounter(afterFire, { type: "apply_resolved", actorId: GM, steps: invertSteps([suspendStep]), kind: "action" }),
    ).state;
    expect(undone).toEqual(original); // byte-identical to the pre-fire state.

    // Redo: re-apply the ORIGINAL step list (not its inverse) — must land exactly where
    // the first fire did, proving the whole fire→undo→redo cycle is deterministic.
    const redone = unwrap(
      applyEncounter(undone, { type: "apply_resolved", actorId: GM, steps: [suspendStep], kind: "action" }),
    ).state;
    expect(redone).toEqual(afterFire);
  });
});

describe("durationBus — a source-turn expiry dies with its source (source_gone)", () => {
  /** What `source_gone` ends for every source that is gone, as `durationCleanup.ts`'s `sourceGoneInto` raises it. */
  const onSourceGone = (state: EncounterState) => goneSources(state).flatMap((combatant) => statusCleanupSteps(state, { kind: "source_gone", combatant }));
  const CRUSH = { name: "Crush Targeting Target", expiry: { kind: "turn", edge: "start", who: "source" }, source: "G", appliedTurn: 1 } as const;
  const destroyed = (c: Combatant): Combatant => ({ ...c, statuses: [...c.statuses, { name: "Destroyed", expiry: { kind: "until_removed" } }] });

  test("CONTROL: a live source leaves its who:source status alone", () => {
    const state = arena(mech("G"), mech("B", [CRUSH]));
    expect(onSourceGone(state)).toEqual([]);
  });

  test("a Destroyed source ends its who:source turn-keyed status", () => {
    const state = arena(destroyed(mech("G")), mech("B", [CRUSH]));
    expect(onSourceGone(state)).toEqual([{ op: "status_remove", target: "B", status: CRUSH.name, expiry: CRUSH.expiry, source: "G", appliedTurn: 1 }]);
  });

  test("a source absent from the encounter ends it too", () => {
    const state = arena(mech("B", [CRUSH]));
    expect(onSourceGone(state).map((s) => s.status)).toEqual([CRUSH.name]);
  });

  test("statuses that don't key to the source's turn survive: who:target, until_removed, save_ends, scene, end_of_round, self-sourced, suspended", () => {
    const survivors: Combatant["statuses"] = [
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "G" },
      { name: "Lock On", expiry: { kind: "until_removed" }, source: "G" },
      { name: "Slowed", expiry: { kind: "save_ends", save: "hull" } as Combatant["statuses"][number]["expiry"], source: "G" },
      { name: "Marked", expiry: { kind: "scene" }, source: "G" },
      { name: "Dazed", expiry: { kind: "end_of_round" }, source: "G" },
      { name: "Frozen", expiry: { kind: "turn", edge: "start", who: "source" }, source: "G", suspended: true },
    ];
    const state = arena(destroyed(mech("G", [{ name: "Buff", expiry: { kind: "turn", edge: "end", who: "source" }, source: "G" }])), mech("B", survivors));
    expect(onSourceGone(state)).toEqual([]);
  });

  test("no backstop: a plain lifecycle event does not end an orphaned source-turn status (source_gone does, event-engine-lifecycle 3.4)", () => {
    const state = arena(destroyed(mech("G")), mech("B", [CRUSH]), mech("C"));
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "C", turnOrdinal: 5 })).toEqual([]);
    expect(onSourceGone(state).map((s) => s.status)).toEqual([CRUSH.name]);
  });
});

describe("durationBus — a {kind:\"movement\"} status lasts the carrier's next movement", () => {
  const flying = { name: "Flying", expiry: { kind: "movement" as const }, source: "B" };
  const state = arena(placed(mech("B", [flying]), squareCell(0, 0)), placed(mech("C"), squareCell(2, 0)));

  test("it comes off when the carrier's movement ends, not another combatant's", () => {
    expect(statusCleanupSteps(state, { kind: "movement_end", combatant: "B" })).toEqual([{ op: "status_remove", target: "B", status: "Flying", expiry: { kind: "movement" }, source: "B" }]);
    expect(statusCleanupSteps(state, { kind: "movement_end", combatant: "C" })).toEqual([]);
  });

  test("with no movement, it comes off at the end of the turn it was applied on", () => {
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "B", turnOrdinal: 0 })).toHaveLength(1);
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "C", turnOrdinal: 0 })).toEqual([]);
    expect(statusCleanupSteps(state, { kind: "round_end" })).toEqual([]);
  });

  test("a turn-keyed status ignores a movement's end", () => {
    const impaired = arena(placed(mech("B", [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }]), squareCell(0, 0)));
    expect(statusCleanupSteps(impaired, { kind: "movement_end", combatant: "B" })).toEqual([]);
  });
});

describe("durationBus — a {kind:\"this_turn\"} status ends with the turn it was applied in", () => {
  // Shredded from A's Chain Axe crit on A's turn (ordinal 3): it rides B, but the turn is A's.
  const shredded = { name: "Shredded", expiry: { kind: "this_turn" as const }, source: "A", appliedTurn: 3 };
  const state = arena(placed(mech("A"), squareCell(0, 0)), placed(mech("B", [shredded]), squareCell(1, 0)));

  test("it comes off at the end of the applied turn, whoever's turn that is", () => {
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "A", turnOrdinal: 3 })).toEqual([{ op: "status_remove", target: "B", status: "Shredded", expiry: { kind: "this_turn" }, source: "A", appliedTurn: 3 }]);
  });

  test("a later turn's end, or a turn start, does not end it early or late — only the applied turn's end", () => {
    expect(statusCleanupSteps(state, { kind: "turn_start", combatant: "B", turnOrdinal: 3 })).toEqual([]);
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "B", turnOrdinal: 2 })).toEqual([]);
  });

  test("round end and scene end are the backstops", () => {
    expect(statusCleanupSteps(state, { kind: "round_end" })).toHaveLength(1);
    expect(statusCleanupSteps(state, { kind: "scene_end" })).toHaveLength(1);
  });

  test("the contrast with the next-turn expiry: {turn, end, source} skips the applied turn", () => {
    const next = arena(placed(mech("A"), squareCell(0, 0)), placed(mech("B", [{ ...shredded, expiry: { kind: "turn", edge: "end", who: "source" } }]), squareCell(1, 0)));
    expect(statusCleanupSteps(next, { kind: "turn_end", combatant: "A", turnOrdinal: 3 })).toEqual([]);
  });
});
