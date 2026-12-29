/**
 * Feeding a `RollResult` renders dice on **exactly** its recorded faces, and the readout matches
 * `RollResult.total`.
 *
 * The RollResults here are built through the real `roll()` from `@lancer-vtt/rules` driven by a
 * `scriptedDiceSource` — so they are genuine results with the authority's own `draws`/`kept`
 * bookkeeping (keep-highest, crit better-half, accuracy d6), not hand-faked shapes. We then:
 *   1. project each to {@link DiceSpec}s ({@link diceSpecsFromRoll}) and confirm one die per
 *      recorded draw, in order, carrying the recorded value + kept flag;
 *   2. land each die on its spec value via {@link orientToValue} and read it back — proving the
 *      overlay shows exactly the recorded faces (the dropped dice included; they're still
 *      thrown, just flagged for dimming);
 *   3. check the summed kept spec values reconcile with `RollResult.total` (minus the recorded
 *      accuracy die, which the resolver folds into the total separately), and that
 *      {@link formatRollSummary} surfaces that total.
 *
 * This module is pure, so no physics/DOM — the re-orientation is the same exact primitive
 * `orientToValue.test.ts` proves over real settles.
 */
import { describe, expect, test } from "bun:test";
import { roll, scriptedDiceSource, type RollResult } from "@lancer-vtt/rules";
import { diceSpecsFromRoll, formatRollSummary } from "./rollChoreography";
import { orientToValue } from "./orientToValue";
import { readFace } from "./readFace";
import { geometryForSides } from "./dieGeometry";

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/** Every spec lands on exactly its recorded value when re-oriented on its real shape. */
function assertSpecsLandOnFaces(result: RollResult): void {
  const specs = diceSpecsFromRoll(result);
  // One die per recorded draw, parallel order, values + kept carried through verbatim.
  expect(specs.length).toBe(result.draws.length);
  for (let i = 0; i < specs.length; i++) {
    expect(specs[i]!.value).toBe(result.draws[i]!.value);
    expect(specs[i]!.sides).toBe(result.draws[i]!.sides);
    expect(specs[i]!.kept).toBe(result.kept[i]!);
    const geometry = geometryForSides(specs[i]!.sides);
    const landed = readFace(orientToValue(IDENTITY, specs[i]!.value, geometry), geometry);
    expect(landed.value).toBe(specs[i]!.value);
    expect(landed.bestDot).toBeGreaterThan(0.999);
  }
}

describe("rollChoreography — RollResult → dice on recorded faces + readout", () => {
  test("a plain 2d6 lands both dice and reads its total", () => {
    const result = roll({ count: 2, sides: 6 }, scriptedDiceSource([3, 5]));
    assertSpecsLandOnFaces(result);
    const specs = diceSpecsFromRoll(result);
    const keptSum = specs.filter((s) => s.kept).reduce((a, s) => a + s.value, 0);
    expect(keptSum).toBe(result.total); // 3 + 5 = 8
    expect(formatRollSummary(result)).toBe("2d6 = 8");
  });

  test("crit 4d6 (roll 8, keep better 4) — all 8 dice thrown, 4 dropped, total is the kept four", () => {
    // 8 draws; keep-highest 4. Script a clear high/low split.
    const result = roll({ count: 4, sides: 6, crit: true }, scriptedDiceSource([6, 5, 4, 3, 1, 1, 2, 2]));
    assertSpecsLandOnFaces(result);
    const specs = diceSpecsFromRoll(result);
    expect(specs.length).toBe(8);
    expect(specs.filter((s) => s.kept).length).toBe(4);
    expect(specs.filter((s) => !s.kept).length).toBe(4);
    const keptSum = specs.filter((s) => s.kept).reduce((a, s) => a + s.value, 0);
    expect(keptSum).toBe(result.total); // 6+5+4+3 = 18
    expect(formatRollSummary(result)).toBe("4d6 crit = 18");
  });

  test("d20 + accuracy keeps the single highest extra d6 and annotates it", () => {
    // base d20 = 14, two accuracy d6 = [2, 5] → +5 kept, +2 dropped. total = 14 + 5 = 19.
    const result = roll({ count: 1, sides: 20, accuracy: 2 }, scriptedDiceSource([14, 2, 5]));
    assertSpecsLandOnFaces(result);
    const specs = diceSpecsFromRoll(result);
    expect(specs.length).toBe(3); // d20 + 2 accuracy d6
    expect(result.accuracyMod).toBe(5);
    expect(result.total).toBe(19);
    expect(formatRollSummary(result)).toBe("d20 +5acc = 19");
  });

  test("d20 with difficulty annotates a negative accuracy die", () => {
    // base d20 = 14, two difficulty d6 = [2, 5] → −5. total = 14 − 5 = 9.
    const result = roll({ count: 1, sides: 20, accuracy: -2 }, scriptedDiceSource([14, 2, 5]));
    assertSpecsLandOnFaces(result);
    expect(result.total).toBe(9);
    expect(formatRollSummary(result)).toBe("d20 −5dif = 9");
  });

  test("readout always carries RollResult.total verbatim across random rolls", () => {
    for (let n = 0; n < 200; n++) {
      const count = 1 + Math.floor(Math.random() * 4);
      const sides = [3, 6, 20][Math.floor(Math.random() * 3)]!;
      const draws = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
      const result = roll({ count, sides }, scriptedDiceSource(draws));
      assertSpecsLandOnFaces(result);
      expect(formatRollSummary(result).endsWith(`= ${result.total}`)).toBe(true);
    }
  });
});
