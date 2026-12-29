/**
 * `aggregateSweep` proofs. All fixtures here are **hand-authored `OutcomeRecord[]` literals** —
 * no real fight is ever run, so these tests stay fast and exact. Aggregation being pure over the
 * record array is exactly what makes that possible.
 *
 * **Non-circularity is the point of this file.** The Wilson-interval tests assert against
 * INDEPENDENTLY hand-computed reference numbers (see the comment above each case for the
 * by-hand derivation / the standalone script that produced them) — never by calling
 * `aggregateSweep`'s own formula and comparing it to itself. The quantile tests use a dataset
 * (`1..10`) whose p10/p50/p90 under linear-interpolation-between-closest-ranks work out to clean
 * numbers computable on paper, so the expected values in this file are NOT extracted by running
 * the code under test.
 */
import { describe, expect, test } from "bun:test";
import type { OutcomeBucket, OutcomeRecord, SideAttrition } from "./simulateFight";
import { aggregateSweep } from "./aggregate";

function attrition(overrides: Partial<SideAttrition> = {}): SideAttrition {
  return { mechsDestroyed: 0, hpDamage: 0, structureDamage: 0, stressDamage: 0, repairCapSpent: 0, repairsToRestore: 0, ...overrides };
}

function record(bucket: OutcomeBucket, overrides: Partial<Omit<OutcomeRecord, "bucket">> = {}): OutcomeRecord {
  return {
    // `outcome` is never read by `aggregateSweep` (it only reads `bucket`) — kept as a plausible
    // raw `MatchOutcome` purely so `OutcomeRecord`'s shape is fully populated.
    seed: 0,
    outcome: { kind: "inconclusive", reason: "round_cap" },
    bucket,
    rounds: 3,
    perSide: { pc: attrition(), npc: attrition() },
    ...overrides,
  };
}

const PC_WIN: OutcomeBucket = { kind: "pc_win" };
const NPC_WIN: OutcomeBucket = { kind: "npc_win" };
const DRAW: OutcomeBucket = { kind: "draw" };
const INCONCLUSIVE: OutcomeBucket = { kind: "inconclusive", reason: "round_cap" };
function aborted(detail: string): OutcomeBucket {
  return { kind: "aborted", reason: "watchdog", detail };
}

describe("aggregateSweep — 5-way outcome distribution (D2)", () => {
  test("a mixed fixture reports all 5 bucket counts, never collapsed", () => {
    const records = [record(PC_WIN), record(PC_WIN), record(NPC_WIN), record(DRAW), record(INCONCLUSIVE), record(aborted("stalled round"))];
    const report = aggregateSweep(records);

    expect(report.totalRuns).toBe(6);
    expect(report.outcomeCounts).toEqual({ pcWin: 2, npcWin: 1, draw: 1, inconclusive: 1, aborted: 1 });
    expect(report.abortedDetails).toEqual(["stalled round"]);
  });
});

describe("aggregateSweep — denominator handling (D2)", () => {
  test("aborted runs are EXCLUDED from the win-rate denominator and flagged", () => {
    const records = [record(PC_WIN), record(PC_WIN), record(PC_WIN), record(NPC_WIN), record(NPC_WIN), record(aborted("no progress")), record(aborted("no progress"))];
    const report = aggregateSweep(records);

    // 7 total runs, 2 aborted -> denominator is 5, NOT 7.
    expect(report.totalRuns).toBe(7);
    expect(report.outcomeCounts.aborted).toBe(2);
    expect(report.winRate.n).toBe(5);
    expect(report.winRate.pcWins).toBe(3);
    expect(report.winRate.pHat).toBeCloseTo(0.6, 10);
    expect(report.abortedDetails).toEqual(["no progress", "no progress"]);
  });

  test("draw and inconclusive STAY in the denominator — never folded into a win, never dropped", () => {
    const records = [record(PC_WIN), record(DRAW), record(INCONCLUSIVE)];
    const report = aggregateSweep(records);

    // n=3 (all three non-aborted runs count), pcWins=1 — draw/inconclusive did not inflate the
    // numerator, and were not excluded from n the way aborted is.
    expect(report.winRate.n).toBe(3);
    expect(report.winRate.pcWins).toBe(1);
    expect(report.outcomeCounts.draw).toBe(1);
    expect(report.outcomeCounts.inconclusive).toBe(1);
    expect(report.winRate.pHat).toBeCloseTo(1 / 3, 10);
  });

  test("a sweep where every run aborted degenerates to n=0, pHat=0, without NaN", () => {
    const records = [record(aborted("x")), record(aborted("y"))];
    const report = aggregateSweep(records);

    expect(report.winRate.n).toBe(0);
    expect(report.winRate.pHat).toBe(0);
    expect(Number.isNaN(report.winRate.pHat)).toBe(false);
  });
});

describe("aggregateSweep — Wilson score 95% CI vs independently hand-computed reference values (D3)", () => {
  // Reference values below were derived by hand from the standard Wilson score formula
  // (z = 1.96): with p̂ = k/n,
  //   center = p̂ + z²/(2n),  adj = z·√(p̂(1−p̂)/n + z²/(4n²)),  denom = 1 + z²/n
  //   lo = (center − adj) / denom,  hi = (center + adj) / denom
  // computed independently of `aggregate.ts` (a standalone calculation, not a re-run of the
  // function under test) — NOT the same shortcut the code takes, just verified against the same
  // textbook formula by hand:
  //   k=0,  n=20 -> lo=0.000000,  hi=0.161130
  //   k=10, n=20 -> lo=0.299295,  hi=0.700705   (the classic symmetric mid-case)
  //   k=20, n=20 -> lo=0.838870,  hi=1.000000

  function decidedRecords(pcWins: number, npcWins: number): OutcomeRecord[] {
    const records: OutcomeRecord[] = [];
    for (let i = 0; i < pcWins; i++) records.push(record(PC_WIN));
    for (let i = 0; i < npcWins; i++) records.push(record(NPC_WIN));
    return records;
  }

  test("k=0/n=20 (the 4v8-Ultra-style boundary case) — Wilson hugs 0, stays inside [0,1]", () => {
    const report = aggregateSweep(decidedRecords(0, 20));
    expect(report.winRate.wilson95.lo).toBeGreaterThanOrEqual(0);
    expect(report.winRate.wilson95.hi).toBeLessThanOrEqual(1);
    expect(report.winRate.wilson95.lo).toBeCloseTo(0, 4);
    expect(report.winRate.wilson95.hi).toBeCloseTo(0.16113, 4);
  });

  test("k=20/n=20 (the 4v1-grunt-style boundary case) — Wilson hugs 1, stays inside [0,1]", () => {
    const report = aggregateSweep(decidedRecords(20, 0));
    expect(report.winRate.wilson95.lo).toBeGreaterThanOrEqual(0);
    expect(report.winRate.wilson95.hi).toBeLessThanOrEqual(1);
    expect(report.winRate.wilson95.lo).toBeCloseTo(0.83887, 4);
    expect(report.winRate.wilson95.hi).toBeCloseTo(1, 4);
  });

  test("k=10/n=20 mid-case matches the hand-worked Wilson value", () => {
    const report = aggregateSweep(decidedRecords(10, 10));
    expect(report.winRate.wilson95.lo).toBeCloseTo(0.299295, 4);
    expect(report.winRate.wilson95.hi).toBeCloseTo(0.700705, 4);
    expect(report.winRate.wilson95.width).toBeCloseTo(0.700705 - 0.299295, 4);
  });
});

describe("aggregateSweep — attrition quantiles: mean + p10/p50/p90 (D3)", () => {
  // 1..10 (shuffled on input to prove the summary sorts its own copy) under linear-interpolation-
  // between-closest-ranks works out to clean values computable on paper:
  //   idx(p) = p * (n-1) = p * 9
  //   p10: idx=0.9  -> between rank0=1 and rank1=2,  frac=0.9 -> 1*0.1 + 2*0.9 = 1.9
  //   p50: idx=4.5  -> between rank4=5 and rank5=6,  frac=0.5 -> 5*0.5 + 6*0.5 = 5.5
  //   p90: idx=8.1  -> between rank8=9 and rank9=10, frac=0.1 -> 9*0.9 + 10*0.1 = 9.1
  //   mean = 55/10 = 5.5
  const shuffledOneToTen = [7, 2, 10, 4, 1, 9, 3, 6, 8, 5];

  test("hpDamage quantiles match the hand-derived values exactly", () => {
    const records = shuffledOneToTen.map((hpDamage) => record(PC_WIN, { perSide: { pc: attrition({ hpDamage }), npc: attrition() } }));
    const report = aggregateSweep(records);

    expect(report.perSide.pc.hpDamage.mean).toBeCloseTo(5.5, 10);
    expect(report.perSide.pc.hpDamage.p10).toBeCloseTo(1.9, 10);
    expect(report.perSide.pc.hpDamage.p50).toBeCloseTo(5.5, 10);
    expect(report.perSide.pc.hpDamage.p90).toBeCloseTo(9.1, 10);
  });

  test("mechsDestroyed is a separate headline, never folded into repairsToRestore", () => {
    // Every record has mechsDestroyed=1 but repairsToRestore=0 (a destroyed hull has nothing
    // left to restore — RAW routes that through the pooled restore-destroyed-mech contribution
    // instead, per `simulateFight.ts`'s doc) — the two summaries must not contaminate each other.
    const records = Array.from({ length: 5 }, () => record(PC_WIN, { perSide: { pc: attrition({ mechsDestroyed: 1, repairsToRestore: 0 }), npc: attrition() } }));
    const report = aggregateSweep(records);

    expect(report.perSide.pc.mechsDestroyed.mean).toBe(1);
    expect(report.perSide.pc.repairsToRestore.mean).toBe(0);
  });

  test("rounds-to-resolution is match-level and excludes aborted runs from the quantile population", () => {
    const records = [
      record(PC_WIN, { rounds: 2 }),
      record(PC_WIN, { rounds: 4 }),
      record(NPC_WIN, { rounds: 6 }),
      // An aborted run's rounds figure is unreliable (the watchdog fired mid-fight) — a wildly
      // different value here must NOT shift the quantile summary at all.
      record(aborted("stuck"), { rounds: 999 }),
    ];
    const report = aggregateSweep(records);

    expect(report.roundsToResolution.mean).toBeCloseTo(4, 10); // (2+4+6)/3, NOT including 999
    expect(report.roundsToResolution.p50).toBeCloseTo(4, 10);
  });

  test("attrition quantiles are computed over non-aborted runs only", () => {
    const records = [
      record(PC_WIN, { perSide: { pc: attrition({ hpDamage: 10 }), npc: attrition() } }),
      record(NPC_WIN, { perSide: { pc: attrition({ hpDamage: 20 }), npc: attrition() } }),
      record(aborted("x"), { perSide: { pc: attrition({ hpDamage: 100000 }), npc: attrition() } }),
    ];
    const report = aggregateSweep(records);

    expect(report.perSide.pc.hpDamage.mean).toBeCloseTo(15, 10); // (10+20)/2, NOT including 100000
  });
});
