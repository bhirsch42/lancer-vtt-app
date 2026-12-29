/**
 * Undoing a grapple's end restores a WORKING grapple (`projects/grapple-move-feel.md` Defect 1). Every
 * grapple-side `status_remove` carries the removed instance's facets, so its inverse re-adds
 * `Grappled` with its `partner` and `source` (and Immobilized/Grapple Dominance with their
 * `partner`), not a bare status that no longer names who it is grappling.
 */
import { describe, expect, test } from "bun:test";
import {
  applyResolvedStep,
  emptyEncounter,
  invertSteps,
  squareCell,
  IMMOBILIZED_STATUS,
  type Combatant,
  type EncounterState,
  type ResolvedStep,
} from "@lancer-vtt/domain";
import { GRAPPLED_STATUS, GRAPPLE_DOMINANCE_STATUS, grappleClearSteps, grappleImmobilizedSyncSteps } from "./grapple";
import { grappleRecomputer } from "./spatialRecompute";

function unit(args: { id: string; x: number; statuses: Combatant["statuses"] }): Combatant {
  return {
    id: args.id,
    kind: "mech",
    name: args.id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses: args.statuses,
    pos: squareCell(args.x, 0),
  };
}

const until = { kind: "until_removed" } as const;

/** A same-Size pair `a` (the grappler, and the contest winner) and `b`, with b Immobilized by a. */
function boundPair(): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  const a = unit({
    id: "a",
    x: 0,
    statuses: [
      { name: GRAPPLED_STATUS, expiry: until, source: "a", partner: "b" },
      { name: GRAPPLE_DOMINANCE_STATUS, expiry: until, source: "a", partner: "b" },
    ],
  });
  const b = unit({
    id: "b",
    x: 1,
    statuses: [
      { name: GRAPPLED_STATUS, expiry: until, source: "a", partner: "a" },
      { name: IMMOBILIZED_STATUS, expiry: until, partner: "a" },
    ],
  });
  return { ...s, combatants: { a, b }, order: ["a", "b"] };
}

const fold = (state: EncounterState, steps: ResolvedStep[]) => steps.reduce(applyResolvedStep, state);

describe("undoing a grapple's end restores it whole", () => {
  test("grappleClearSteps (break, release, broken adjacency): the inverse rebuilds every facet", () => {
    const before = boundPair();
    const steps = grappleClearSteps(before, "a", "b");
    const ended = fold(before, steps);
    expect(ended.combatants.a!.statuses).toEqual([]);
    expect(ended.combatants.b!.statuses).toEqual([]);

    const undone = fold(ended, invertSteps(steps));
    for (const id of ["a", "b"]) {
      const sortByName = (c: Combatant) => [...c.statuses].sort((x, y) => x.name.localeCompare(y.name));
      expect(sortByName(undone.combatants[id]!)).toEqual(sortByName(before.combatants[id]!));
    }
  });

  test("grappleImmobilizedSyncSteps: clearing an orphaned grapple Immobilized undoes with its partner", () => {
    const before = boundPair();
    // The grapple is gone but b's grapple-caused Immobilized and a's marker linger: the sync clears them.
    const orphaned: EncounterState = {
      ...before,
      combatants: {
        a: { ...before.combatants.a!, statuses: before.combatants.a!.statuses.filter((s) => s.name !== GRAPPLED_STATUS) },
        b: { ...before.combatants.b!, statuses: before.combatants.b!.statuses.filter((s) => s.name !== GRAPPLED_STATUS) },
      },
    };
    const steps = grappleImmobilizedSyncSteps(orphaned);
    expect(steps.length).toBe(2);
    const undone = fold(fold(orphaned, steps), invertSteps(steps));
    expect(undone.combatants.a!.statuses).toEqual(orphaned.combatants.a!.statuses);
    expect(undone.combatants.b!.statuses).toEqual(orphaned.combatants.b!.statuses);
  });

  test("grappleRecomputer (a move broke adjacency): the undo restores each side's partner and source", () => {
    const bound = boundPair();
    const apart: EncounterState = { ...bound, combatants: { ...bound.combatants, b: { ...bound.combatants.b!, pos: squareCell(5, 0) } } };
    const steps = grappleRecomputer.recompute({ state: apart, moved: "b" });
    expect(steps.length).toBe(2);
    const undone = fold(fold(apart, steps), invertSteps(steps));
    for (const id of ["a", "b"]) {
      const g = undone.combatants[id]!.statuses.find((s) => s.name === GRAPPLED_STATUS);
      expect(g).toMatchObject({ source: "a", partner: id === "a" ? "b" : "a" });
    }
  });
});
