/**
 * Brute-force enumeration proof for `probability.ts` — the validation floor: the EV math must
 * match brute-force enumeration of the dice space exactly on fixed cases. Every closed-form
 * function here is checked against an explicit enumeration
 * of the underlying dice space (small dice pools only — that's what makes brute force
 * tractable), not against another formula.
 */
import { describe, expect, test } from "bun:test";
import { damageDicePool, expectedOverkillHeat, expectedValue, hitCritProbabilities, topNDiceSumDistribution } from "./probability";

/** Enumerate every outcome of `n` fair `sides`-sided dice and return the exact PMF of their sum. */
function bruteForceSumPmf(n: number, sides: number): Map<number, number> {
  let dist = new Map<number, number>([[0, 1]]);
  for (let i = 0; i < n; i++) {
    const next = new Map<number, number>();
    for (const [sum, p] of dist) {
      for (let face = 1; face <= sides; face++) {
        const s = sum + face;
        next.set(s, (next.get(s) ?? 0) + p / sides);
      }
    }
    dist = next;
  }
  return dist;
}

/** Enumerate every outcome of `2n` fair `sides`-sided dice, keep the top `n`, return the exact PMF of that sum — the crit mechanic's brute-force twin. */
function bruteForceCritPmf(n: number, sides: number): Map<number, number> {
  const faces: number[][] = [[]];
  for (let i = 0; i < 2 * n; i++) {
    const grown: number[][] = [];
    for (const prefix of faces) {
      for (let face = 1; face <= sides; face++) grown.push([...prefix, face]);
    }
    faces.length = 0;
    faces.push(...grown);
  }
  const dist = new Map<number, number>();
  const p = 1 / sides ** (2 * n);
  for (const draw of faces) {
    const sorted = [...draw].sort((a, b) => b - a);
    const sum = sorted.slice(0, n).reduce((a, b) => a + b, 0);
    dist.set(sum, (dist.get(sum) ?? 0) + p);
  }
  return dist;
}

function assertDistClose(actual: Map<number, number>, expected: Map<number, number>, eps = 1e-9): void {
  const keys = new Set([...actual.keys(), ...expected.keys()]);
  for (const k of keys) {
    expect(actual.get(k) ?? 0).toBeCloseTo(expected.get(k) ?? 0, 9);
  }
  void eps;
}

describe("topNDiceSumDistribution — non-crit (sum of n dice)", () => {
  test("1d6 matches brute force", () => {
    assertDistClose(topNDiceSumDistribution({ m: 1, n: 1, loFace: 1, hiFace: 6 }), bruteForceSumPmf(1, 6));
  });
  test("2d6 matches brute force", () => {
    assertDistClose(topNDiceSumDistribution({ m: 2, n: 2, loFace: 1, hiFace: 6 }), bruteForceSumPmf(2, 6));
  });
  test("3d3 matches brute force", () => {
    assertDistClose(topNDiceSumDistribution({ m: 3, n: 3, loFace: 1, hiFace: 3 }), bruteForceSumPmf(3, 3));
  });
});

describe("topNDiceSumDistribution — crit (top n of 2n dice)", () => {
  test("crit 1d6 (top 1 of 2d6) matches brute force", () => {
    assertDistClose(topNDiceSumDistribution({ m: 2, n: 1, loFace: 1, hiFace: 6 }), bruteForceCritPmf(1, 6));
  });
  test("crit 2d6 (top 2 of 4d6) matches brute force", () => {
    assertDistClose(topNDiceSumDistribution({ m: 4, n: 2, loFace: 1, hiFace: 6 }), bruteForceCritPmf(2, 6));
  });
  test("crit 1d4 (top 1 of 2d4) matches brute force", () => {
    assertDistClose(topNDiceSumDistribution({ m: 2, n: 1, loFace: 1, hiFace: 4 }), bruteForceCritPmf(1, 4));
  });
});

describe("topNDiceSumDistribution — Overkill face range (loFace=2)", () => {
  test("1d6 Overkill, non-crit — every outcome is in [2,6], sums to 1", () => {
    const dist = topNDiceSumDistribution({ m: 1, n: 1, loFace: 2, hiFace: 6 });
    let total = 0;
    for (const [v, p] of dist) {
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThanOrEqual(6);
      total += p;
    }
    expect(total).toBeCloseTo(1, 9);
    // Post-reroll-until-not-1, each face 2..6 is equally likely (uniform over 5 faces).
    for (let v = 2; v <= 6; v++) expect(dist.get(v)!).toBeCloseTo(1 / 5, 9);
  });
});

describe("expectedValue", () => {
  test("matches a hand-computed mean for a simple distribution", () => {
    const dist = new Map([[0, 0.5], [10, 0.5]]);
    expect(expectedValue(dist)).toBeCloseTo(5, 9);
  });
  test("E[2d6] == 7 (the classic result)", () => {
    expect(expectedValue(topNDiceSumDistribution({ m: 2, n: 2, loFace: 1, hiFace: 6 }))).toBeCloseTo(7, 9);
  });
  test("E[crit 1d6] == E[max of 2d6] == 4.4722...", () => {
    expect(expectedValue(topNDiceSumDistribution({ m: 2, n: 1, loFace: 1, hiFace: 6 }))).toBeCloseTo(161 / 36, 9);
  });
});

describe("expectedOverkillHeat", () => {
  test("E[rerolls] for N d6 == N/5 (brute-force geometric check for one die)", () => {
    // One d6: P(land v>1)=1/(6-1) each after reroll-until-not-1; E[rerolls] via direct
    // infinite-series brute-force summation (truncated far enough to be exact to float precision).
    let bruteForce = 0;
    for (let rerolls = 1; rerolls <= 200; rerolls++) {
      // P(exactly `rerolls` rerolls) = (1/6)^rerolls * (5/6) — geometric on "how many 1s before a non-1".
      bruteForce += rerolls * (1 / 6) ** rerolls * (5 / 6);
    }
    expect(expectedOverkillHeat(1, 6)).toBeCloseTo(bruteForce, 6);
    expect(expectedOverkillHeat(1, 6)).toBeCloseTo(1 / 5, 9);
  });
  test("scales linearly with pool size", () => {
    expect(expectedOverkillHeat(4, 6)).toBeCloseTo(4 / 5, 9);
  });
  test("zero pool or a d1 (no valid reroll target) is zero heat", () => {
    expect(expectedOverkillHeat(0, 6)).toBe(0);
    expect(expectedOverkillHeat(3, 1)).toBe(0);
  });
});

describe("hitCritProbabilities — plain d20 (netAcc=0)", () => {
  test("matches a direct 1..20 enumeration", () => {
    const bonus = 2;
    const defense = 14;
    let hits = 0;
    let crits = 0;
    for (let roll = 1; roll <= 20; roll++) {
      const total = roll + bonus;
      if (total >= defense) hits++;
      if (total >= defense && total >= 20) crits++;
    }
    const { pHit, pCrit } = hitCritProbabilities({ bonus, netAcc: 0, defense });
    expect(pHit).toBeCloseTo(hits / 20, 9);
    expect(pCrit).toBeCloseTo(crits / 20, 9);
  });

  test("noCrits forces pCrit to 0 even on a sure-crit roll", () => {
    const { pCrit } = hitCritProbabilities({ bonus: 20, netAcc: 0, defense: 1, noCrits: true });
    expect(pCrit).toBe(0);
  });

  test("an unbeatable defense is 0% hit; a trivial one is 100%", () => {
    expect(hitCritProbabilities({ bonus: 0, netAcc: 0, defense: 100 }).pHit).toBe(0);
    expect(hitCritProbabilities({ bonus: 0, netAcc: 0, defense: -100 }).pHit).toBe(1);
  });
});

describe("hitCritProbabilities — accuracy/difficulty (netAcc != 0)", () => {
  test("+1 accuracy (netAcc=1) matches a direct d20 x d6-max(1) enumeration", () => {
    const bonus = 0;
    const defense = 15;
    let hitWeight = 0;
    let critWeight = 0;
    const totalOutcomes = 20 * 6;
    for (let roll = 1; roll <= 20; roll++) {
      for (let acc = 1; acc <= 6; acc++) {
        const total = roll + bonus + acc;
        if (total >= defense) hitWeight++;
        if (total >= defense && total >= 20) critWeight++;
      }
    }
    const { pHit, pCrit } = hitCritProbabilities({ bonus, netAcc: 1, defense });
    expect(pHit).toBeCloseTo(hitWeight / totalOutcomes, 9);
    expect(pCrit).toBeCloseTo(critWeight / totalOutcomes, 9);
  });

  test("+2 accuracy (netAcc=2, max of 2d6) matches a direct 20*6*6 enumeration", () => {
    const bonus = 1;
    const defense = 12;
    let hitWeight = 0;
    const totalOutcomes = 20 * 6 * 6;
    for (let roll = 1; roll <= 20; roll++) {
      for (let d1 = 1; d1 <= 6; d1++) {
        for (let d2 = 1; d2 <= 6; d2++) {
          const acc = Math.max(d1, d2);
          if (roll + bonus + acc >= defense) hitWeight++;
        }
      }
    }
    const { pHit } = hitCritProbabilities({ bonus, netAcc: 2, defense });
    expect(pHit).toBeCloseTo(hitWeight / totalOutcomes, 9);
  });

  test("-1 difficulty (netAcc=-1) matches a direct d20 x d6-max(1), subtracted", () => {
    const bonus = 3;
    const defense = 10;
    let hitWeight = 0;
    const totalOutcomes = 20 * 6;
    for (let roll = 1; roll <= 20; roll++) {
      for (let diff = 1; diff <= 6; diff++) {
        if (roll + bonus - diff >= defense) hitWeight++;
      }
    }
    const { pHit } = hitCritProbabilities({ bonus, netAcc: -1, defense });
    expect(pHit).toBeCloseTo(hitWeight / totalOutcomes, 9);
  });

  test("pCrit never exceeds pHit (crit is a hit subset)", () => {
    for (const netAcc of [-2, -1, 0, 1, 2, 3]) {
      const { pHit, pCrit } = hitCritProbabilities({ bonus: 1, netAcc, defense: 10 });
      expect(pCrit).toBeLessThanOrEqual(pHit + 1e-12);
    }
  });
});

describe("damageDicePool", () => {
  test("non-crit, non-overkill: pool==count, loFace==1", () => {
    expect(damageDicePool(3, false, false)).toEqual({ pool: 3, loFace: 1 });
  });
  test("crit doubles the pool", () => {
    expect(damageDicePool(3, true, false)).toEqual({ pool: 6, loFace: 1 });
  });
  test("overkill raises the floor face to 2, independent of crit", () => {
    expect(damageDicePool(2, false, true)).toEqual({ pool: 2, loFace: 2 });
    expect(damageDicePool(2, true, true)).toEqual({ pool: 4, loFace: 2 });
  });
});
