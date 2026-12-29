/**
 * The pure `/roll` parser (valid + malformed notation) and the roll executor driven by a
 * **scripted** dice source so every total is hand-checkable. No server, no socket — leaf math
 * over `dice.ts`.
 *
 * The compound assertions deliberately avoid the near-tautology "`1d20+2d6` yields two terms":
 * each one scripts known faces and hand-checks the **total** (and which faces a per-pool keep
 * clause dropped), so a wrong sign, a wrong keep pool, or a mis-summed term fails.
 */
import { describe, expect, test } from "bun:test";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { parseDiceNotation, rollNotation, type NotationTerm } from "./diceNotation";

/** Narrow a parsed term to its dice half (the flat-term case is a test-authoring bug). */
function diceTerm(term: NotationTerm | undefined): Extract<NotationTerm, { kind: "dice" }> {
  if (term === undefined || term.kind !== "dice") throw new Error(`expected a dice term, got ${JSON.stringify(term)}`);
  return term;
}

describe("parseDiceNotation — valid", () => {
  test("bare NdM defaults count to the parsed N", () => {
    const r = parseDiceNotation("2d6");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = diceTerm(r.value.terms[0]);
    expect(t.descriptor).toEqual({ count: 2, sides: 6 });
    expect(t.sign).toBe(1);
    expect(t.keepLow).toBeUndefined();
    expect(r.value.canonical).toBe("2d6");
  });

  test("omitted count defaults to 1", () => {
    const r = parseDiceNotation("d20");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(diceTerm(r.value.terms[0]).descriptor).toEqual({ count: 1, sides: 20 });
    expect(r.value.canonical).toBe("1d20");
  });

  test("positive and negative flat modifiers", () => {
    const plus = parseDiceNotation("1d20+3");
    const minus = parseDiceNotation("1d20-2");
    expect(plus.ok && plus.value.terms[1]).toEqual({ kind: "flat", sign: 1, value: 3 });
    expect(minus.ok && minus.value.terms[1]).toEqual({ kind: "flat", sign: -1, value: 2 });
    expect(plus.ok && plus.value.canonical).toBe("1d20+3");
    expect(minus.ok && minus.value.canonical).toBe("1d20-2");
  });

  test("kh<n> maps onto descriptor.keep (keep-highest)", () => {
    const r = parseDiceNotation("4d6kh3");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = diceTerm(r.value.terms[0]);
    expect(t.descriptor).toEqual({ count: 4, sides: 6, keep: 3 });
    expect(t.keepLow).toBeUndefined();
    expect(r.value.canonical).toBe("4d6kh3");
  });

  test("kl<n> is a sidecar, descriptor stays a plain pool", () => {
    const r = parseDiceNotation("2d20kl1");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = diceTerm(r.value.terms[0]);
    expect(t.descriptor).toEqual({ count: 2, sides: 20 });
    expect(t.keepLow).toBe(1);
    expect(r.value.canonical).toBe("2d20kl1");
  });

  test("keep clause + modifier together", () => {
    const r = parseDiceNotation("4d6kh3+2");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(diceTerm(r.value.terms[0]).descriptor).toEqual({ count: 4, sides: 6, keep: 3 });
    expect(r.value.terms[1]).toEqual({ kind: "flat", sign: 1, value: 2 });
    expect(r.value.canonical).toBe("4d6kh3+2");
  });

  test("case-insensitive and whitespace-tolerant", () => {
    const r = parseDiceNotation("  2D6 KH1 +3 ");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(diceTerm(r.value.terms[0]).descriptor).toEqual({ count: 2, sides: 6, keep: 1 });
    expect(r.value.terms[1]).toEqual({ kind: "flat", sign: 1, value: 3 });
  });
});

describe("parseDiceNotation — compound", () => {
  test("two dice terms parse as two pools with their own sides", () => {
    const r = parseDiceNotation("1d20 + 2d6");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(diceTerm(r.value.terms[0]).descriptor).toEqual({ count: 1, sides: 20 });
    expect(diceTerm(r.value.terms[1]).descriptor).toEqual({ count: 2, sides: 6 });
    expect(diceTerm(r.value.terms[1]).sign).toBe(1);
    expect(r.value.canonical).toBe("1d20+2d6");
  });

  test("a subtracted dice term carries sign -1", () => {
    const r = parseDiceNotation("2d6+1d8-3");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(diceTerm(r.value.terms[1]).sign).toBe(1);
    expect(r.value.terms[2]).toEqual({ kind: "flat", sign: -1, value: 3 });
    expect(r.value.canonical).toBe("2d6+1d8-3");
  });

  test("keep clauses stay attached to their own pool", () => {
    const r = parseDiceNotation("4d6kh3 + 1d4");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(diceTerm(r.value.terms[0]).descriptor).toEqual({ count: 4, sides: 6, keep: 3 });
    expect(diceTerm(r.value.terms[1]).descriptor).toEqual({ count: 1, sides: 4 });
    expect(r.value.canonical).toBe("4d6kh3+1d4");
  });

  test("chained flat modifiers are each their own term (no longer rejected)", () => {
    const r = parseDiceNotation("2d6+3-1");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.terms[1]).toEqual({ kind: "flat", sign: 1, value: 3 });
    expect(r.value.terms[2]).toEqual({ kind: "flat", sign: -1, value: 1 });
    expect(r.value.canonical).toBe("2d6+3-1");
  });

  test("canonical echoes terms in INPUT order, including a leading flat term", () => {
    const r = parseDiceNotation("3 + 1d20");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.canonical).toBe("3+1d20");
  });
});

describe("parseDiceNotation — malformed (rejected)", () => {
  const bad = [
    "",
    "   ",
    "d",
    "2d",
    "dabc",
    "abc",
    "2d6kh", // keep kind with no count
    "2d6kh0", // keep zero
    "2d6kh5", // keep more than rolled
    "2d6x", // trailing junk
    "2d6+", // dangling modifier
    "2d6++1d4", // doubled operator
    "2d6 1d4", // two terms with no operator
    "+2d6", // leading operator
    "5", // no dice term at all
    "3+2", // flat-only arithmetic, no dice
    "0d6", // zero dice
    "2d0", // zero sides
    "999d6", // over the count cap
    "1d9999", // over the sides cap
    "1d6+999d6", // over the count cap in a LATER term
    "1d6+1d9999", // over the sides cap in a LATER term
    "1d6+2d6kh5", // impossible keep in a later term
    "2.5d6", // non-integer count
    "2d6.5", // non-integer sides
    Array.from({ length: 40 }, () => "1d6").join("+"), // over the term cap
  ];
  for (const input of bad) {
    test(`rejects ${JSON.stringify(input)}`, () => {
      const r = parseDiceNotation(input);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(typeof r.error).toBe("string");
      expect(r.error.length).toBeGreaterThan(0);
    });
  }

  test("the unrecognized-notation error still names worked examples", () => {
    const r = parseDiceNotation("2d6x");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    for (const example of ["2d6", "1d20+3", "4d6kh3", "1d20+2d6"]) expect(r.error).toContain(example);
  });

  test("a bounds rejection names the offending term, not just the cap", () => {
    const r = parseDiceNotation("1d6+999d6");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("999d6");
  });
});

describe("rollNotation — deterministic via scriptedDiceSource", () => {
  test("plain NdM sums every face", () => {
    const parsed = parseDiceNotation("2d6");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const out = rollNotation(parsed.value, scriptedDiceSource([5, 3]));
    expect(out.groups).toEqual([{ sides: 6, draws: [5, 3], kept: [true, true], sign: 1 }]);
    expect(out.total).toBe(8);
  });

  test("flat modifier folds into the total, not the draws", () => {
    const parsed = parseDiceNotation("1d20+3");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const out = rollNotation(parsed.value, scriptedDiceSource([15]));
    expect(out.groups.length).toBe(1); // the flat term is NOT a dice group
    expect(out.groups[0]!.draws).toEqual([15]);
    expect(out.total).toBe(18);
  });

  test("kh keeps the highest faces, drops the rest", () => {
    const parsed = parseDiceNotation("4d6kh3");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // draws: 1,6,4,3 → keep highest 3 (6,4,3) = 13; the 1 is dropped.
    const out = rollNotation(parsed.value, scriptedDiceSource([1, 6, 4, 3]));
    expect(out.groups[0]!.draws).toEqual([1, 6, 4, 3]);
    expect(out.groups[0]!.kept).toEqual([false, true, true, true]);
    expect(out.total).toBe(13);
  });

  test("kl keeps the lowest face (advantage/disadvantage shape)", () => {
    const parsed = parseDiceNotation("2d20kl1");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // draws: 18,7 → keep lowest 1 (7); the 18 dropped.
    const out = rollNotation(parsed.value, scriptedDiceSource([18, 7]));
    expect(out.groups[0]!.draws).toEqual([18, 7]);
    expect(out.groups[0]!.kept).toEqual([false, true]);
    expect(out.total).toBe(7);
  });

  test("kl ties break by draw order (earlier kept first)", () => {
    const parsed = parseDiceNotation("3d6kl2");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // draws: 2,5,2 → lowest two are the two 2s; earlier-first → indices 0 and 2.
    const out = rollNotation(parsed.value, scriptedDiceSource([2, 5, 2]));
    expect(out.groups[0]!.kept).toEqual([true, false, true]);
    expect(out.total).toBe(4);
  });
});

describe("rollNotation — compound, hand-checked totals", () => {
  test("the developer's case: `1d20 + 2d6` sums BOTH pools into one total", () => {
    const parsed = parseDiceNotation("1d20 + 2d6");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // draws in term order: d20 → 14; then the d6 pool → 3, 5.  14 + 3 + 5 = 22.
    const out = rollNotation(parsed.value, scriptedDiceSource([14, 3, 5]));
    expect(out.groups).toEqual([
      { sides: 20, draws: [14], kept: [true], sign: 1 },
      { sides: 6, draws: [3, 5], kept: [true, true], sign: 1 },
    ]);
    expect(out.total).toBe(22);
  });

  test("terms draw from the source in notation order", () => {
    const parsed = parseDiceNotation("2d6+1d20");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // The d6 pool draws FIRST (3,5), then the d20 (14) — the mirror of the case above.
    const out = rollNotation(parsed.value, scriptedDiceSource([3, 5, 14]));
    expect(out.groups[0]).toEqual({ sides: 6, draws: [3, 5], kept: [true, true], sign: 1 });
    expect(out.groups[1]).toEqual({ sides: 20, draws: [14], kept: [true], sign: 1 });
    expect(out.total).toBe(22);
  });

  test("subtraction removes the term's SUMMED faces, not each die individually", () => {
    const parsed = parseDiceNotation("1d20-2d6");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // d20 → 18; the subtracted d6 pool → 4, 5 (sum 9).  18 - 9 = 9.
    // Negating each die separately would also give 9 here, so the faces are chosen so the
    // WRONG reading (subtract only the first, add the second) gives 18-4+5 = 19 ≠ 9.
    const out = rollNotation(parsed.value, scriptedDiceSource([18, 4, 5]));
    expect(out.groups[1]!.sign).toBe(-1);
    expect(out.groups[1]!.draws).toEqual([4, 5]);
    expect(out.total).toBe(9);
  });

  test("a subtracted pool's dropped dice don't count against the total either", () => {
    const parsed = parseDiceNotation("2d20-3d6kh1");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // 2d20 → 10, 7 (both kept, sum 17). Subtracted 3d6kh1 → 2, 6, 1 → keeps only the 6.
    // 17 - 6 = 11.  (Subtracting the whole pool would give 17 - 9 = 8.)
    const out = rollNotation(parsed.value, scriptedDiceSource([10, 7, 2, 6, 1]));
    expect(out.groups[1]!.kept).toEqual([false, true, false]);
    expect(out.total).toBe(11);
  });

  test("per-term keep clauses select within their OWN pool", () => {
    const parsed = parseDiceNotation("4d6kh3+2d6kl1");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // Pool A (4d6kh3): 1,6,4,3 → drops the 1, keeps 6+4+3 = 13.
    // Pool B (2d6kl1):  5,2     → keeps the 2, drops the 5.
    // 13 + 2 = 15.  A single global keep-highest over all six faces would keep 6,5,4 = 15 too —
    // so the KEPT FLAGS below, not just the total, are what pin per-pool selection.
    const out = rollNotation(parsed.value, scriptedDiceSource([1, 6, 4, 3, 5, 2]));
    expect(out.groups[0]!.kept).toEqual([false, true, true, true]);
    expect(out.groups[1]!.kept).toEqual([false, true]);
    expect(out.total).toBe(15);
  });

  test("mixed dice and flat terms, both signs, one total", () => {
    const parsed = parseDiceNotation("1d20+2d6-1d4+3-1");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // 11 + (2+6) - 3 + 3 - 1 = 18.
    const out = rollNotation(parsed.value, scriptedDiceSource([11, 2, 6, 3]));
    expect(out.groups.map((g) => g.sides)).toEqual([20, 6, 4]);
    expect(out.groups.map((g) => g.sign)).toEqual([1, 1, -1]);
    expect(out.total).toBe(18);
  });
});
