/**
 * `grant_ruling` + its `restore_statuses` inverse.
 *
 * Homed in its own file alongside `setController.test.ts` / `setConcealed.test.ts` /
 * `editBase.test.ts` — the house convention for a command with its own semantics — rather than
 * appended to `reducer.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { unwrap, type Result, CommandError } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import { squareCell } from "./types";
import type { Combatant, EncounterState, RulingSpec, StatusInstance } from "./types";

const GM = "gm-1";
const RULING: RulingSpec = { reason: "great idea with the smoke", accuracy: 1, consumeOnAttack: true };

function mech(id: string, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: null,
  };
}

function arena(statuses: StatusInstance[] = []): EncounterState {
  const base = emptyEncounter("enc", "Arena");
  return { ...base, combatants: { u1: mech("u1", statuses) }, order: ["u1"] };
}

function statusesOn(s: EncounterState): StatusInstance[] {
  return s.combatants["u1"]!.statuses;
}

function expectRejected<V>(r: Result<V, CommandError>): CommandError {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("expected a rejection, got ok");
  return r.error;
}

describe("grant_ruling", () => {
  test("plants a ruling-carrying instance and leaves `source` UNSET", () => {
    const next = unwrap(
      applyEncounter(arena(), { type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: RULING }),
    ).state;
    expect(statusesOn(next)).toEqual([{ name: "Called Shot", expiry: { kind: "until_removed" }, ruling: RULING }]);
    // `source` is a bare-string `CombatantId` read by three consumers expecting a real
    // combatant. A GM ruling has none, so stamping the GM's actor id there would name nothing.
    expect(statusesOn(next)[0]!.source).toBeUndefined();
  });

  test("carries an explicit expiry and appliedTurn, and defaults expiry to until_removed", () => {
    const timed = unwrap(
      applyEncounter(arena(), {
        type: "grant_ruling",
        actorId: GM,
        combatantId: "u1",
        status: "Called Shot",
        ruling: { reason: "until end of your turn", accuracy: 1 },
        expiry: { kind: "turn", edge: "end", who: "target" },
        appliedTurn: 4,
      }),
    ).state;
    expect(statusesOn(timed)[0]!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(statusesOn(timed)[0]!.appliedTurn).toBe(4);
  });

  test("REPLACES a same-named instance rather than rejecting it (unlike apply_status)", () => {
    const first = unwrap(
      applyEncounter(arena(), { type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: { reason: "first", accuracy: 1 } }),
    ).state;
    const second = unwrap(
      applyEncounter(first, { type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: { reason: "second", accuracy: 2 } }),
    ).state;
    expect(statusesOn(second)).toHaveLength(1);
    expect(statusesOn(second)[0]!.ruling).toEqual({ reason: "second", accuracy: 2 });
  });

  test("leaves every other status standing", () => {
    const start = arena([{ name: "Impaired", expiry: { kind: "until_removed" } }]);
    const next = unwrap(
      applyEncounter(start, { type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: RULING }),
    ).state;
    expect(statusesOn(next).map((s) => s.name).sort()).toEqual(["Called Shot", "Impaired"]);
  });

  test("rejects an absent combatant", () => {
    expectRejected(
      applyEncounter(arena(), { type: "grant_ruling", actorId: GM, combatantId: "ghost", status: "Called Shot", ruling: RULING }),
    );
  });
});

describe("the restore_statuses inverse", () => {
  test("undo removes the granted ruling", () => {
    const h = new EncounterHistory({ state: arena() });
    h.applyCommand({ type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: RULING }, GM);
    expect(statusesOn(h.state)).toHaveLength(1);
    h.undo(GM);
    expect(statusesOn(h.state)).toEqual([]);
  });

  test("undo of a REPLACING grant restores the displaced instance verbatim, ruling included", () => {
    const h = new EncounterHistory({ state: arena() });
    h.applyCommand({ type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: { reason: "first", accuracy: 1 } }, GM);
    h.applyCommand({ type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: { reason: "second", accuracy: 2 } }, GM);
    h.undo(GM);
    // This is what the wholesale-snapshot inverse buys over a symmetric `remove_status`: the
    // displaced instance comes back intact, with no facet list to keep in sync.
    expect(statusesOn(h.state)).toEqual([
      { name: "Called Shot", expiry: { kind: "until_removed" }, ruling: { reason: "first", accuracy: 1 } },
    ]);
  });

  test("undo → redo → undo round-trips in both directions", () => {
    const h = new EncounterHistory({ state: arena([{ name: "Impaired", expiry: { kind: "until_removed" } }]) });
    const before = statusesOn(h.state);
    h.applyCommand({ type: "grant_ruling", actorId: GM, combatantId: "u1", status: "Called Shot", ruling: RULING }, GM);
    const after = statusesOn(h.state);
    h.undo(GM);
    expect(statusesOn(h.state)).toEqual(before);
    h.redo(GM);
    expect(statusesOn(h.state)).toEqual(after);
    h.undo(GM);
    expect(statusesOn(h.state)).toEqual(before);
  });

  test("restore_statuses writes the captured list back wholesale", () => {
    const start = arena([{ name: "Impaired", expiry: { kind: "until_removed" } }]);
    const snapshot: StatusInstance[] = [{ name: "Slowed", expiry: { kind: "scene" } }];
    const next = unwrap(applyEncounter(start, { type: "restore_statuses", actorId: GM, combatantId: "u1", statuses: snapshot })).state;
    expect(statusesOn(next)).toEqual(snapshot);
  });

  test("restore_statuses is its own inverse — it captures the pre-restore list", () => {
    const start = arena([{ name: "Impaired", expiry: { kind: "until_removed" } }]);
    const r = unwrap(applyEncounter(start, { type: "restore_statuses", actorId: GM, combatantId: "u1", statuses: [] }));
    expect(r.inverse).toEqual({
      type: "restore_statuses",
      actorId: GM,
      combatantId: "u1",
      statuses: [{ name: "Impaired", expiry: { kind: "until_removed" } }],
    });
  });
});

describe("grant_move (2.3) — Boost's arithmetic, none of Boost's costs", () => {
  /** An arena where `u1` is mid-turn, optionally carrying `statuses`. */
  function acting(statuses: StatusInstance[] = []): EncounterState {
    const base = emptyEncounter("enc", "Arena");
    const seeded: EncounterState = {
      ...base,
      combatants: { u1: mech("u1", statuses), u2: mech("u2") },
      order: ["u1", "u2"],
    };
    return unwrap(applyEncounter(seeded, { type: "activate_unit", actorId: GM, combatantId: "u1" })).state;
  }

  function moveBudget(s: EncounterState): number {
    if (s.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
    return s.activation.turn.budget.move;
  }

  function actionBudget(s: EncounterState): number {
    if (s.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
    return s.activation.turn.budget.actions;
  }

  test("adds the granted cells to the acting unit's move budget", () => {
    const before = acting();
    const after = unwrap(applyEncounter(before, { type: "grant_move", actorId: GM, combatantId: "u1", cells: 4 })).state;
    expect(moveBudget(after)).toBe(moveBudget(before) + 4);
  });

  test("charges NO action — the whole point of not being Boost", () => {
    const before = acting();
    const after = unwrap(applyEncounter(before, { type: "grant_move", actorId: GM, combatantId: "u1", cells: 4 })).state;
    expect(actionBudget(after)).toBe(actionBudget(before));
  });

  test("works on a Slowed or Grappled unit, where Boost is refused", () => {
    // The tactical status gates are exactly what a GM grant drops.
    for (const name of ["Slowed", "Grappled"]) {
      const before = acting([{ name, expiry: { kind: "until_removed" } }]);
      expect(applyEncounter(before, { type: "boost", actorId: GM, combatantId: "u1" }).ok).toBe(false);
      const after = unwrap(applyEncounter(before, { type: "grant_move", actorId: GM, combatantId: "u1", cells: 4 })).state;
      expect(moveBudget(after)).toBe(moveBudget(before) + 4);
    }
  });

  test("hard-rejects when nobody is acting — the budget has nowhere to land", () => {
    const idle = arena();
    expectRejected(applyEncounter(idle, { type: "grant_move", actorId: GM, combatantId: "u1", cells: 4 }));
  });

  test("hard-rejects when aimed at a NON-acting unit, naming who is acting", () => {
    const e = expectRejected(applyEncounter(acting(), { type: "grant_move", actorId: GM, combatantId: "u2", cells: 4 }));
    expect(e.message).toContain("not the acting unit");
    expect(e.message).toContain("u1");
  });

  test("rejects a non-positive grant rather than quietly doing nothing", () => {
    expectRejected(applyEncounter(acting(), { type: "grant_move", actorId: GM, combatantId: "u1", cells: 0 }));
    expectRejected(applyEncounter(acting(), { type: "grant_move", actorId: GM, combatantId: "u1", cells: -3 }));
  });

  test("the restore_budget inverse round-trips the whole activation", () => {
    const h = new EncounterHistory({ state: acting() });
    const before = h.state.activation;
    h.applyCommand({ type: "grant_move", actorId: GM, combatantId: "u1", cells: 4 }, GM);
    expect(moveBudget(h.state)).toBe(before.turn.phase === "acting" ? before.turn.budget.move + 4 : -1);
    h.undo(GM);
    expect(h.state.activation).toEqual(before);
    h.redo(GM);
    expect(moveBudget(h.state)).toBe(before.turn.phase === "acting" ? before.turn.budget.move + 4 : -1);
  });

  test("clears the flight heading, the way Boost does", () => {
    // Developer ruling 2026-10-01 (`decisions/0079`): extra movement is a fresh movement grant,
    // so it unlocks a new direction exactly as Boost's does. Undo restores the heading through
    // the `restore_budget` snapshot.
    const HEADING = { origin: squareCell(0, 0), dest: squareCell(1, 0) };
    const base = acting();
    if (base.activation.turn.phase !== "acting") throw new Error("expected acting");
    const withHeading: EncounterState = {
      ...base,
      activation: { ...base.activation, turn: { ...base.activation.turn, heading: HEADING } },
    };
    const h = new EncounterHistory({ state: withHeading });
    h.applyCommand({ type: "grant_move", actorId: GM, combatantId: "u1", cells: 4 }, GM);
    if (h.state.activation.turn.phase !== "acting") throw new Error("expected acting");
    expect(h.state.activation.turn.heading).toBeUndefined();
    expect(h.state.activation.turn.budget.move).toBe(base.activation.turn.budget.move + 4);
    h.undo(GM);
    expect(h.state.activation).toEqual(withHeading.activation);
  });
});

/**
 * **The snapshot invariant** — "firing a saved ruling is a SNAPSHOT, not a link." It has
 * three guards and they are NOT equal in worth; this file holds the two that live at the
 * reducer tier, and each says which it is.
 */
describe("grant_ruling snapshots the spec — D3", () => {
  /**
   * **GUARD 2 — the discriminating one.** This is evidence, not decoration: it goes red if
   * `applyEncounter`'s `grant_ruling` stores `cmd.ruling` by reference, because a caller
   * that passes a saved-ruling library entry's own spec object would then share it with
   * every status granted from that entry — editing the library entry in place would
   * silently rewrite the meaning of live statuses mid-encounter.
   *
   * It mutates BOTH a top-level field and a NESTED one, so a shallow `{...cmd.ruling}`
   * copy does not satisfy it — the nested `extraDamage.dice` object would still be shared.
   */
  test("mutating the source spec in place cannot reach an already-granted status", () => {
    // Stand in for a saved-ruling library entry's spec: one object the GM's library owns.
    const libraryEntrySpec: RulingSpec = {
      reason: "you flanked them",
      accuracy: 1,
      extraDamage: { dice: { count: 1, sides: 6 } },
    };
    const after = unwrap(
      applyEncounter(arena(), {
        type: "grant_ruling",
        actorId: GM,
        combatantId: "u1",
        status: "GM Ruling: Flank",
        ruling: libraryEntrySpec,
      }),
    ).state;

    // The GM now edits that library entry — the "save_ruling on an existing id IS the
    // edit" gesture, which in a live client hands the reducer the very object it stored.
    libraryEntrySpec.accuracy = 99;
    libraryEntrySpec.reason = "rewritten after the fact";
    libraryEntrySpec.extraDamage!.dice!.count = 99;

    const granted = statusesOn(after)[0]!.ruling!;
    expect(granted.accuracy).toBe(1);
    expect(granted.reason).toBe("you flanked them");
    expect(granted.extraDamage?.dice?.count).toBe(1);
  });

  /**
   * **GUARD 3 — a TRIPWIRE, and labelled as one. Do NOT cite this as proof of the invariant.**
   *
   * Today this test *cannot fail*: no reference from a `StatusInstance` back to a library
   * entry exists, so there is nothing for editing or deleting the entry to break. It is
   * vacuous as evidence and meaningful only as a regression guard the day someone
   * introduces such a reference — at which point it goes red and names the reason.
   *
   * The guards that actually prove the invariant are: (1) the structural
   * `keyof StatusInstance` pin in `packages/rules/src/encounter/steps.ts`
   * (`UncarriedStatusFacet`), which fails the BUILD the moment anyone adds `savedRulingId`
   * to `StatusInstance` without classifying it, and (2) the aliasing test above.
   */
  test("TRIPWIRE (vacuous today): a granted status is unaffected by its library entry's fate", () => {
    const entrySpec: RulingSpec = { reason: "you flanked them", accuracy: 1 };
    const after = unwrap(
      applyEncounter(arena(), {
        type: "grant_ruling",
        actorId: GM,
        combatantId: "u1",
        status: "GM Ruling: Flank",
        ruling: entrySpec,
      }),
    ).state;
    const snapshot = structuredClone(statusesOn(after)[0]!);

    // Whatever the GM's library does next — rename, re-spec, delete the row entirely —
    // happens in GameState, which the encounter reducer cannot reach. The granted status
    // is byte-identical because it was a copy from the start, not a pointer.
    expect(statusesOn(after)[0]!).toEqual(snapshot);
    expect(statusesOn(after)[0]!).not.toHaveProperty("savedRulingId");
  });
});
