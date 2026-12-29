/**
 * The baked-correction replay lands every die **exactly** on its recorded value, with **no
 * discrete post-settle discontinuity**. Both are proven headlessly, over hundreds of reproducible
 * seeds and mixed multi-die pools:
 *
 * 1. **Zero-miss landing on the *shown* (baked) orientation.** Not the raw physics rest — the
 *    corrected orientation actually played back. `readFace` on `shownQuatAt(die, lastFrame)`
 *    must read the target value with `bestDot ≈ 1`, for every die in every batch.
 * 2. **No discontinuity.** A constant world-space rotation `C` applied to every frame of a
 *    continuous physical trajectory is *itself* continuous — conjugating a rotation delta by a
 *    constant preserves its angle exactly (`‖C·q(t+1)·q(t)⁻¹·C⁻¹‖∠ = ‖q(t+1)·q(t)⁻¹‖∠`). So the
 *    corrected trajectory's frame-to-frame angular deltas must be **numerically identical** to
 *    the raw simulation's, everywhere — including the very last transition. A correction applied
 *    as a discrete post-settle event would spike that last delta by up to 180°; here it provably
 *    can't, and empirically it stays tiny.
 */
import { describe, expect, test } from "bun:test";
import { recordThrowBatch, shownQuatAt, SIM_BUDGET_FRAMES, type RecordedDie } from "./bakedCorrection";
import { readFace, type Quat } from "./readFace";
import { D20_GEOMETRY, D6_GEOMETRY, D3_GEOMETRY, D8_GEOMETRY, D12_GEOMETRY, type DieGeometry } from "./dieGeometry";
import type { ThrowBounds } from "./diceBody";

/** Deterministic PRNG so the harness is reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RADIUS = 1.5;
// A representative wide-aspect frustum at the real camera scale (VIEW_HALF_MIN=16, ~16:9).
const BOUNDS: ThrowBounds = { halfWidth: 28, halfDepth: 16 };

/** The angle (radians) of the rotation carrying `a` onto `b` — `|dot|` handles the q/-q double-cover. */
function angleBetween(a: Quat, b: Quat): number {
  const d = Math.min(1, Math.max(-1, Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w)));
  return 2 * Math.acos(d);
}

const RAD_TO_DEG = 180 / Math.PI;

type ContinuityStats = { maxRawVsCorrectedDiffRad: number; tailDeltaDeg: number; maxDeltaDeg: number; bufferLen: number };

/**
 * Verify a single recorded die: its final *shown* orientation reads `target` (or, for a
 * physics-decides die, is internally consistent); its recorded rest position stays inside the
 * visible frustum; and its corrected trajectory is exactly as continuous as the raw simulated one.
 */
function checkDie(die: RecordedDie, geometry: DieGeometry): ContinuityStats {
  const lastIdx = die.buffer.length - 1;
  expect(lastIdx).toBeGreaterThanOrEqual(0);

  // Real-engine on-screen containment. `diceContainment.test.ts`'s own settle loop runs a far
  // more permissive step budget than `SIM_BUDGET_FRAMES`, so it can't prove the REAL
  // `recordThrowBatch` keeps a die on screen. Every recorded die must rest inside the visible
  // bounds. Asserted on **position, not "settled before the cap"**: colliding multi-die pools
  // legitimately hit the force-settle cap, yet the containment walls constrain position
  // regardless of settle state. Contained even when force-settled is the invariant here.
  const restPos = die.buffer[lastIdx]!.pos;
  expect(Math.abs(restPos[0])).toBeLessThanOrEqual(BOUNDS.halfWidth);
  expect(Math.abs(restPos[2])).toBeLessThanOrEqual(BOUNDS.halfDepth);

  if (die.target !== null) {
    const shown = shownQuatAt(die, lastIdx);
    const reading = readFace(shown, geometry);
    expect(reading.value).toBe(die.target);
    expect(reading.bestDot).toBeGreaterThan(0.999);
  }

  // Continuity: corrected per-frame angular deltas must equal the raw sim's, everywhere,
  // including the final transition into rest.
  let maxRawVsCorrectedDiffRad = 0;
  let maxDeltaDeg = 0;
  let tailDeltaDeg = 0;
  for (let i = 0; i < lastIdx; i++) {
    const rawDelta = angleBetween(die.buffer[i]!.quat, die.buffer[i + 1]!.quat);
    const correctedDelta = angleBetween(shownQuatAt(die, i), shownQuatAt(die, i + 1));
    maxRawVsCorrectedDiffRad = Math.max(maxRawVsCorrectedDiffRad, Math.abs(rawDelta - correctedDelta));
    const deltaDeg = correctedDelta * RAD_TO_DEG;
    maxDeltaDeg = Math.max(maxDeltaDeg, deltaDeg);
    if (i === lastIdx - 1) tailDeltaDeg = deltaDeg;
  }
  return { maxRawVsCorrectedDiffRad, tailDeltaDeg, maxDeltaDeg, bufferLen: die.buffer.length };
}

describe("baked-correction replay (decisions/0091)", () => {
  describe.each([
    ["d20", D20_GEOMETRY],
    ["d6", D6_GEOMETRY],
    ["d3", D3_GEOMETRY],
    ["d8", D8_GEOMETRY],
    ["d12", D12_GEOMETRY],
  ] as const)("single %s — hundreds of reproducible seeds", (label, geometry) => {
    test("baked-corrected final orientation reads the recorded target, zero misses, no discontinuity", () => {
      const rng = mulberry32(0xba4ed ^ (geometry.sides << 8));
      const N = 300;
      let maxRawVsCorrectedDiffRad = 0;
      let maxDeltaDeg = 0;
      let maxTailDeltaDeg = 0;
      let maxBufferLen = 0;
      let cappedThrows = 0;

      for (let i = 0; i < N; i++) {
        const target = 1 + Math.floor(rng() * geometry.sides);
        const [die] = recordThrowBatch([{ sides: geometry.sides, target }], { bounds: BOUNDS, radius: RADIUS, rng });
        const stats = checkDie(die!, geometry);
        maxRawVsCorrectedDiffRad = Math.max(maxRawVsCorrectedDiffRad, stats.maxRawVsCorrectedDiffRad);
        maxDeltaDeg = Math.max(maxDeltaDeg, stats.maxDeltaDeg);
        maxTailDeltaDeg = Math.max(maxTailDeltaDeg, stats.tailDeltaDeg);
        maxBufferLen = Math.max(maxBufferLen, stats.bufferLen);
        if (stats.bufferLen >= SIM_BUDGET_FRAMES) cappedThrows++;
      }

      // eslint-disable-next-line no-console
      console.log(
        `[baked ${label}] ${N} throws | maxRawVsCorrectedDiff=${maxRawVsCorrectedDiffRad.toExponential(2)}rad | ` +
          `maxDelta=${maxDeltaDeg.toFixed(2)}deg | maxTailDelta=${maxTailDeltaDeg.toFixed(2)}deg | ` +
          `maxBufferLen=${maxBufferLen}/${SIM_BUDGET_FRAMES} | cappedThrows=${cappedThrows} (all still contained)`,
      );

      // The correction is an exact conjugation — raw and corrected frame-to-frame deltas must
      // be numerically identical (floating-point noise only).
      expect(maxRawVsCorrectedDiffRad).toBeLessThan(1e-6);
      // No discrete post-settle jump: the last transition into the recorded rest frame stays
      // deep inside "normal tumble" territory, nowhere near a 180° snap.
      expect(maxTailDeltaDeg).toBeLessThan(25);
    });
  });

  describe("multi-die pools — mixed shapes, collided together", () => {
    const pools: Record<string, number[]> = {
      "2d6 (accuracy roll)": [6, 6],
      "4d6 damage pool": [6, 6, 6, 6],
      "d20 + 2d6 (to-hit + accuracy)": [20, 6, 6],
      "mixed d20/d6/d3 pool": [20, 6, 6, 3, 3],
      "mixed cosmetic pool incl. d8/d12 (FU3)": [20, 8, 8, 12, 6],
    };

    const GEOMETRY_BY_SIDES: Record<number, DieGeometry> = {
      20: D20_GEOMETRY,
      6: D6_GEOMETRY,
      3: D3_GEOMETRY,
      8: D8_GEOMETRY,
      12: D12_GEOMETRY,
    };

    for (const [label, sidesList] of Object.entries(pools)) {
      test(`${label} — every die lands on its own recorded face, zero misses, no discontinuity`, () => {
        const rng = mulberry32(0xd1ce9001 ^ sidesList.reduce((a, b) => a * 31 + b, 7));
        const N = 60;
        let trials = 0;
        let maxRawVsCorrectedDiffRad = 0;
        let maxTailDeltaDeg = 0;
        let maxBufferLen = 0;
        let cappedDice = 0;

        for (let i = 0; i < N; i++) {
          const geometries = sidesList.map((sides) => GEOMETRY_BY_SIDES[sides]!);
          const specs = geometries.map((g) => ({ sides: g.sides, target: 1 + Math.floor(rng() * g.sides) }));
          const recorded = recordThrowBatch(specs, { bounds: BOUNDS, radius: RADIUS, rng });
          expect(recorded.length).toBe(sidesList.length);
          for (let j = 0; j < recorded.length; j++) {
            trials++;
            const stats = checkDie(recorded[j]!, geometries[j]!);
            maxRawVsCorrectedDiffRad = Math.max(maxRawVsCorrectedDiffRad, stats.maxRawVsCorrectedDiffRad);
            maxTailDeltaDeg = Math.max(maxTailDeltaDeg, stats.tailDeltaDeg);
            maxBufferLen = Math.max(maxBufferLen, stats.bufferLen);
            if (stats.bufferLen >= SIM_BUDGET_FRAMES) cappedDice++;
          }
        }

        // eslint-disable-next-line no-console
        console.log(
          `[baked pool "${label}"] ${N} batches / ${trials} dice | ` +
            `maxRawVsCorrectedDiff=${maxRawVsCorrectedDiffRad.toExponential(2)}rad | maxTailDelta=${maxTailDeltaDeg.toFixed(2)}deg | ` +
            `maxBufferLen=${maxBufferLen}/${SIM_BUDGET_FRAMES} | cappedDice=${cappedDice} (all still contained)`,
        );

        expect(trials).toBe(N * sidesList.length);
        expect(maxRawVsCorrectedDiffRad).toBeLessThan(1e-6);
        expect(maxTailDeltaDeg).toBeLessThan(25);
      });
    }
  });

  test("a physics-decides die (target === null) gets an identity correction — the shown orientation IS the raw sim", () => {
    const rng = mulberry32(0xdec1de);
    const [die] = recordThrowBatch([{ sides: 20, target: null }], { bounds: BOUNDS, radius: RADIUS, rng });
    expect(die!.correction).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    const lastIdx = die!.buffer.length - 1;
    const shown = shownQuatAt(die!, lastIdx);
    const raw = die!.buffer[lastIdx]!.quat;
    expect(shown).toEqual(raw);
    // `value` reports whatever face physics landed on (no target to compare against).
    expect(readFace(raw, D20_GEOMETRY).value).toBe(die!.value);
  });

  describe("sim-time budget expiry (FU6b, bound-the-simulation)", () => {
    test("an impossibly short budget truncates the recording AND still reads the target — truncate-and-snap", () => {
      const rng = mulberry32(0x6b0da9e7);
      const N = 40;
      for (let i = 0; i < N; i++) {
        const target = 1 + Math.floor(rng() * D12_GEOMETRY.sides); // d12: the slowest-settling shape
        const budgetFrames = 5; // far below MIN_FRAMES=30 — never allowed to settle naturally
        const [die] = recordThrowBatch([{ sides: D12_GEOMETRY.sides, target }], {
          bounds: BOUNDS,
          radius: RADIUS,
          rng,
          budgetFrames,
        });
        // Truncated at (not beyond) the budget — the loop bound and the per-die force-settle
        // check both key on `budgetFrames`, so the recording never runs past it.
        expect(die!.buffer.length).toBeLessThanOrEqual(budgetFrames);
        expect(die!.buffer.length).toBeGreaterThan(0);

        // The baked correction is computed from whatever pose the die is in AT truncation, so
        // the shown (corrected) final orientation still reads the target exactly. The correction
        // is still baked across the whole recorded tail, not applied as a discrete post-hoc jump.
        const lastIdx = die!.buffer.length - 1;
        const shown = shownQuatAt(die!, lastIdx);
        const reading = readFace(shown, D12_GEOMETRY);
        expect(reading.value).toBe(target);
        expect(reading.bestDot).toBeGreaterThan(0.999);

        // Still in-bounds: the containment walls constrain position from frame zero regardless
        // of how few frames were recorded (this die is only a fraction of a second into its
        // toss, so it's trivially still inboard of the spawn edge).
        const restPos = die!.buffer[lastIdx]!.pos;
        expect(Math.abs(restPos[0])).toBeLessThanOrEqual(BOUNDS.halfWidth);
        expect(Math.abs(restPos[2])).toBeLessThanOrEqual(BOUNDS.halfDepth);
      }
    });

    test("a budget below MIN_FRAMES still force-settles at the budget, not at MIN_FRAMES", () => {
      // Regression guard for the `(frames >= MIN_FRAMES && quiet >= SETTLE_FRAMES) || frames >= budgetFrames`
      // OR-clause: a budget smaller than MIN_FRAMES=30 must still truncate AT the budget — it
      // must not require reaching MIN_FRAMES first (which would blow straight through to the
      // module's natural settle, defeating the whole point of a short budget).
      const rng = mulberry32(0x6b0d3a1);
      const [die] = recordThrowBatch([{ sides: 6, target: 3 }], { bounds: BOUNDS, radius: RADIUS, rng, budgetFrames: 1 });
      expect(die!.buffer.length).toBe(1);
    });

    test("the default SIM_BUDGET_FRAMES is unchanged when no override is passed", () => {
      const rng = mulberry32(0x5117);
      const [die] = recordThrowBatch([{ sides: 6, target: 4 }], { bounds: BOUNDS, radius: RADIUS, rng });
      expect(die!.buffer.length).toBeLessThanOrEqual(SIM_BUDGET_FRAMES);
    });
  });
});
