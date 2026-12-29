/**
 * The dice-count visualization cap. `projectThrow` is the pure seam `<DiceOverlay>` calls to
 * decide "tumble or just show the number" — this drives it directly with real request shapes (a
 * `roll`, a `feedRoll`, and a `steps` resolution) so the boundary and the "summary still shows
 * when skipped" contract are proven headlessly, without mounting the React component.
 */
import { describe, expect, test } from "bun:test";
import type { ResolvedStep } from "@lancer-vtt/domain";
import type { RollFeedEntry } from "@lancer-vtt/shared";
import { roll, scriptedDiceSource } from "@lancer-vtt/rules";
import { MAX_VISUALIZED_DICE, shouldVisualize, projectThrow } from "./throwProjection";

describe("shouldVisualize — the raw boundary", () => {
  test("at or below the cap: visualize", () => {
    expect(shouldVisualize(1)).toBe(true);
    expect(shouldVisualize(MAX_VISUALIZED_DICE - 1)).toBe(true);
    expect(shouldVisualize(MAX_VISUALIZED_DICE)).toBe(true);
  });

  test("above the cap: skip", () => {
    expect(shouldVisualize(MAX_VISUALIZED_DICE + 1)).toBe(false);
    expect(shouldVisualize(MAX_VISUALIZED_DICE * 3)).toBe(false);
  });
});

describe("projectThrow — the overlay's mount/skip decision, per request kind", () => {
  test("d20 (dev physics-decides): always visualized, no specs/summary to project", () => {
    const projection = projectThrow({ kind: "d20" });
    expect(projection.visualize).toBe(true);
    expect(projection.specs).toBeNull();
    expect(projection.summary).toBeNull();
  });

  test("roll: a pool at the cap boundary visualizes; the readout is populated either way", () => {
    const atCap = roll(
      { count: MAX_VISUALIZED_DICE, sides: 6 },
      scriptedDiceSource(Array.from({ length: MAX_VISUALIZED_DICE }, () => 4)),
    );
    const atCapProjection = projectThrow({ kind: "roll", result: atCap });
    expect(atCapProjection.specs).toHaveLength(MAX_VISUALIZED_DICE);
    expect(atCapProjection.visualize).toBe(true);
    expect(atCapProjection.summary).not.toBeNull();

    const overCap = roll(
      { count: MAX_VISUALIZED_DICE + 1, sides: 6 },
      scriptedDiceSource(Array.from({ length: MAX_VISUALIZED_DICE + 1 }, () => 4)),
    );
    const overCapProjection = projectThrow({ kind: "roll", result: overCap });
    // Counts the ACTUAL projected dice (one per draw), not the pool notation.
    expect(overCapProjection.specs).toHaveLength(MAX_VISUALIZED_DICE + 1);
    expect(overCapProjection.visualize).toBe(false);
    // The chat feed stays authoritative — the summary/number still shows even when the tumble
    // is skipped.
    expect(overCapProjection.summary).not.toBeNull();
    expect(overCapProjection.summary).toContain(String(overCap.total));
  });

  test("feedRoll: an oversized ad-hoc `/roll` skips the tumble but keeps the readout", () => {
    const bigCount = MAX_VISUALIZED_DICE + 12;
    const entry: RollFeedEntry = {
      kind: "roll",
      id: "r1",
      authorSlotId: "Pilot-1",
      ts: 0,
      notation: `${bigCount}d6`,
      groups: [
        {
          sides: 6,
          draws: Array.from({ length: bigCount }, () => 4),
          kept: Array.from({ length: bigCount }, () => true),
          sign: 1,
        },
      ],
      total: bigCount * 4,
    };
    const projection = projectThrow({ kind: "feedRoll", entry });
    expect(projection.specs).toHaveLength(bigCount);
    expect(projection.visualize).toBe(false);
    expect(projection.summary).toBe(`${bigCount}d6 = ${bigCount * 4}`);
  });

  test("feedRoll: the cap counts dice across ALL of a compound roll's pools, not just the first", () => {
    // Each pool is comfortably under the cap on its own; together they cross it. Counting only
    // the first group would wrongly visualize this.
    const per = MAX_VISUALIZED_DICE - 4;
    const entry: RollFeedEntry = {
      kind: "roll",
      id: "r2",
      authorSlotId: "Pilot-1",
      ts: 0,
      notation: `${per}d6+${per}d20`,
      groups: [
        { sides: 6, draws: Array.from({ length: per }, () => 4), kept: Array.from({ length: per }, () => true), sign: 1 },
        { sides: 20, draws: Array.from({ length: per }, () => 9), kept: Array.from({ length: per }, () => true), sign: 1 },
      ],
      total: per * 13,
    };
    const projection = projectThrow({ kind: "feedRoll", entry });
    expect(per).toBeLessThanOrEqual(MAX_VISUALIZED_DICE); // each pool alone would visualize
    expect(projection.specs).toHaveLength(per * 2);
    expect(projection.visualize).toBe(false);
  });

  test("steps: a resolution whose ACTUAL dice count (not the notation) crosses the cap skips the tumble", () => {
    // A single damage step whose recorded `dice[]` face-array is oversized — the count that
    // matters is the number of recorded faces, not any pool label.
    const bigCount = MAX_VISUALIZED_DICE + 5;
    const steps: ResolvedStep[] = [
      {
        op: "damage",
        dtype: "kinetic",
        dice: Array.from({ length: bigCount }, () => 4),
        bonus: 0,
        preMitigation: bigCount * 4,
        ap: false,
        armor: 0,
        resisted: false,
        final: bigCount * 4,
        crit: false,
      },
    ];
    const projection = projectThrow({ kind: "steps", steps });
    expect(projection.specs).toHaveLength(bigCount);
    expect(projection.visualize).toBe(false);
    expect(projection.summary).not.toBeNull();
  });

  test("steps: a small resolution (well under the cap) visualizes normally", () => {
    const steps: ResolvedStep[] = [
      { op: "to_hit", attacker: "A", target: "B", d20: 14, accuracy: 5, bonus: 3, total: 22, vs: "evasion", defense: 10, result: "crit" },
      { op: "damage", dtype: "kinetic", dice: [6, 4, 5], bonus: 2, preMitigation: 17, ap: false, armor: 0, resisted: false, final: 17, crit: true },
    ];
    const projection = projectThrow({ kind: "steps", steps });
    expect(projection.specs).toHaveLength(5); // d20 + acc d6 + 3 damage d6
    expect(projection.visualize).toBe(true);
    expect(projection.summary).not.toBeNull();
  });
});
