/**
 * `./moveSelector.ts` proofs — the argmax-default + epsilon-greedy move-selection seam, tested in isolation against a fabricated
 * `RankedMacroMove[]` (not a live advisor call — `autoplay.test.ts`/`matchRunner.test.ts` already
 * exercise this seam end-to-end through a real fight).
 */
import { describe, expect, test } from "bun:test";
import { squareCell } from "@lancer-vtt/domain";
import type { RankedMacroMove } from "./advisor";
import { argmaxMoveSelector, epsilonGreedySelector } from "./moveSelector";

/** A fabricated top-k, scored descending (index 0 is the argmax) — enough shape for the selector to read `ranked[n]`, nothing more. */
function fakeRanked(n: number): RankedMacroMove[] {
  return Array.from({ length: n }, (_, i) => ({
    move: {
      id: `move-${i}`,
      actor: "pc1",
      destination: squareCell(i, 0),
      moved: false,
      moveCost: 0,
      moveIntent: null,
      attack: null,
      label: `plan ${i}`,
    },
    score: n - i, // descending — plan 0 is the argmax
    positionBreakdown: { total: n - i, terms: [] },
    reasoning: `plan ${i} — score=${n - i}`,
  }));
}

describe("argmaxMoveSelector", () => {
  test("always returns ranked[0]", () => {
    const ranked = fakeRanked(5);
    expect(argmaxMoveSelector({ ranked })).toBe(ranked[0]);
  });

  test("returns undefined on an empty ranked list, mirroring ranked[0]", () => {
    expect(argmaxMoveSelector({ ranked: [] })).toBeUndefined();
  });
});

describe("epsilonGreedySelector — the load-bearing eps<=0 degenerate case (D1)", () => {
  test("eps: 0 ALWAYS returns the argmax, across many draws, indistinguishable from argmaxMoveSelector", () => {
    const ranked = fakeRanked(5);
    const selector = epsilonGreedySelector({ eps: 0, policySeed: 123 });
    for (let i = 0; i < 25; i++) {
      expect(selector({ ranked })).toBe(argmaxMoveSelector({ ranked }));
    }
  });

  test("a negative eps also degenerates to the argmax (defensive, not just eps===0)", () => {
    const ranked = fakeRanked(5);
    const selector = epsilonGreedySelector({ eps: -1, policySeed: 123 });
    expect(selector({ ranked })).toBe(ranked[0]);
  });

  test("a single-candidate ranked list always returns it regardless of eps", () => {
    const ranked = fakeRanked(1);
    const selector = epsilonGreedySelector({ eps: 1, policySeed: 123 });
    expect(selector({ ranked })).toBe(ranked[0]);
  });

  test("an empty ranked list returns undefined regardless of eps", () => {
    const selector = epsilonGreedySelector({ eps: 1, policySeed: 123 });
    expect(selector({ ranked: [] })).toBeUndefined();
  });
});

describe("epsilonGreedySelector — noise actually fires and is reproducible from its policy seed", () => {
  test("eps: 1 NEVER returns the argmax when alternatives exist (always explores)", () => {
    const ranked = fakeRanked(5);
    const selector = epsilonGreedySelector({ eps: 1, policySeed: 55 });
    for (let i = 0; i < 25; i++) {
      const picked = selector({ ranked });
      expect(picked).not.toBe(ranked[0]);
      expect(ranked).toContain(picked!);
    }
  });

  test("the SAME policySeed reproduces the IDENTICAL sequence of choices", () => {
    const ranked = fakeRanked(5);
    const seqA = Array.from({ length: 10 }, () => undefined);
    const selectorA = epsilonGreedySelector({ eps: 0.5, policySeed: 777 });
    const picksA = seqA.map(() => selectorA({ ranked })?.move.id);

    const selectorB = epsilonGreedySelector({ eps: 0.5, policySeed: 777 });
    const picksB = seqA.map(() => selectorB({ ranked })?.move.id);

    expect(picksB).toEqual(picksA);
    // Non-vacuous: at eps=0.5 over 10 draws, expect at least one exploration AND at least one argmax pick.
    expect(picksA).toContain(ranked[0]!.move.id);
    expect(picksA.some((id) => id !== ranked[0]!.move.id)).toBe(true);
  });

  test("a DIFFERENT policySeed diverges (not a vacuous constant stream)", () => {
    const ranked = fakeRanked(5);
    const selectorA = epsilonGreedySelector({ eps: 0.5, policySeed: 777 });
    const picksA = Array.from({ length: 15 }, () => selectorA({ ranked })?.move.id);

    const selectorC = epsilonGreedySelector({ eps: 0.5, policySeed: 999 });
    const picksC = Array.from({ length: 15 }, () => selectorC({ ranked })?.move.id);

    expect(picksC).not.toEqual(picksA);
  });
});
