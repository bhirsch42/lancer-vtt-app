/**
 * `./seeding.ts` proofs — the deterministic seed-expansion PRNG the sweep's whole reproducibility pillar rests on.
 */
import { describe, expect, test } from "bun:test";
import { perRunSeeds, policySeedFor, splitmix32Stream } from "./seeding";

describe("perRunSeeds — reproducible master-seed expansion (D4)", () => {
  test("the SAME master seed produces the SAME per-run seed stream", () => {
    const a = perRunSeeds({ masterSeed: 12345, n: 10 });
    const b = perRunSeeds({ masterSeed: 12345, n: 10 });
    expect(b).toEqual(a);
  });

  test("a DIFFERENT master seed diverges (not a vacuous always-equal comparator)", () => {
    const a = perRunSeeds({ masterSeed: 12345, n: 10 });
    const c = perRunSeeds({ masterSeed: 54321, n: 10 });
    expect(c).not.toEqual(a);
  });

  test("produces exactly n distinct-looking uint32 seeds, never repeating within a short run", () => {
    const seeds = perRunSeeds({ masterSeed: 1, n: 50 });
    expect(seeds).toHaveLength(50);
    expect(new Set(seeds).size).toBe(50); // no collisions across 50 draws — a sane distribution, not a degenerate constant stream
    for (const s of seeds) {
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(0x100000000);
    }
  });

  test("a longer n extends the SAME prefix (the stream doesn't get reshuffled by the request size)", () => {
    const short = perRunSeeds({ masterSeed: 777, n: 3 });
    const long = perRunSeeds({ masterSeed: 777, n: 8 });
    expect(long.slice(0, 3)).toEqual(short);
  });
});

describe("policySeedFor — salt separation keeps the policy axis independent of the dice axis (D1)", () => {
  test("the SAME run seed always derives the SAME policy seed", () => {
    expect(policySeedFor(4242)).toBe(policySeedFor(4242));
  });

  test("the policy seed is NOT the run seed itself (a real hash, not a pass-through) — the dice axis stays the run seed unmodified elsewhere", () => {
    const runSeed = 4242;
    expect(policySeedFor(runSeed)).not.toBe(runSeed);
  });

  test("different run seeds derive different policy seeds (not a constant collapse)", () => {
    const seeds = perRunSeeds({ masterSeed: 99, n: 20 });
    const policySeeds = seeds.map(policySeedFor);
    expect(new Set(policySeeds).size).toBe(policySeeds.length);
  });
});

describe("splitmix32Stream — the underlying generator", () => {
  test("is deterministic from its seed", () => {
    const streamA = splitmix32Stream(9001);
    const streamB = splitmix32Stream(9001);
    const drawsA = [streamA(), streamA(), streamA()];
    const drawsB = [streamB(), streamB(), streamB()];
    expect(drawsB).toEqual(drawsA);
  });

  test("successive draws from one stream are not constant", () => {
    const stream = splitmix32Stream(1);
    const a = stream();
    const b = stream();
    expect(b).not.toBe(a);
  });
});
