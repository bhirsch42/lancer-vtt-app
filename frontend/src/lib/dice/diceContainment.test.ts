/**
 * On-screen containment proof. The containment walls hug the visible edge ({@link WALL_INSET}
 * inboard), so a die's whole body comes to rest inside the camera frustum — always. (Walls set a
 * margin *beyond* the frustum let a die decelerate out there and settle invisibly off-screen.)
 *
 * This drives the same headless cannon world the browser stage runs, at two representative
 * real-scale frustums (a wide 16:9 landscape and a tall portrait — both keyed to the shorter
 * viewport dimension = `VIEW_HALF_MIN`), throws every shape hundreds of times, and asserts each
 * settled die's **final XZ rest position lies within the VISIBLE bounds** (`|x| <= halfWidth`,
 * `|z| <= halfDepth`) — not merely within the walls.
 *
 * **Scope note: this is the physics-sanity layer, NOT the production-engine layer.** The
 * `settleOnce` loop below uses its own generous `MAX_STEPS` budget so a slow-settling shape (the
 * round d12) always reaches natural rest before the position check. That budget is an order of
 * magnitude beyond the real `DiceStage`/`recordThrowBatch` engine's `SIM_BUDGET_FRAMES`
 * force-settle cap, so passing here does not by itself prove the real (capped) engine keeps a die
 * on screen. That stronger claim is owned by `bakedCorrection.test.ts`'s `checkDie`. Keep the two
 * roles distinct: don't mistake `MAX_STEPS` for an engine budget.
 */
import { describe, expect, test } from "bun:test";
import * as CANNON from "cannon-es";
import { createDiceWorld } from "./diceWorld";
import { createDieBody, spawnThrow, bodyAtRest, type ThrowBounds } from "./diceBody";
import { isFlat } from "./readFace";
import { D20_GEOMETRY, D6_GEOMETRY, D3_GEOMETRY, D8_GEOMETRY, D12_GEOMETRY, type DieGeometry } from "./dieGeometry";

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
const FIXED_DT = 1 / 60;
// 12000, not the ~1500 the other shapes need: the d12 is noticeably rounder and its settle tail
// is much heavier (measured ~8600 steps at the tail, vs low hundreds for d20/d6/d3/d8). A
// test-budget accommodation only — the production engine caps far lower.
const MAX_STEPS = 12000;
const QUIET_STEPS = 18;
const MIN_STEPS = 30;

// Real-scale frustums (VIEW_HALF_MIN = 16, shorter dimension keyed to it):
//   wide  ≈ 16:9 landscape → height (depth) is shorter → halfDepth = 16, halfWidth ≈ 28.4
//   tall  ≈ 9:16 portrait  → width is shorter          → halfWidth = 16, halfDepth ≈ 28.4
const FRUSTUMS = {
  wide: { halfWidth: 28, halfDepth: 16 } as ThrowBounds,
  tall: { halfWidth: 16, halfDepth: 28 } as ThrowBounds,
};

function settleOnce(
  sim: { world: CANNON.World; body: CANNON.Body; geometry: DieGeometry },
  bounds: ThrowBounds,
  rng: () => number,
): boolean {
  const { world, body, geometry } = sim;
  spawnThrow(body, bounds, rng);
  let steps = 0;
  let quiet = 0;
  while (steps < MAX_STEPS) {
    world.step(FIXED_DT);
    steps++;
    quiet = bodyAtRest(body) && isFlat(body.quaternion, geometry) ? quiet + 1 : 0;
    if (steps >= MIN_STEPS && quiet >= QUIET_STEPS) break;
  }
  return quiet >= QUIET_STEPS;
}

describe.each([
  ["d20", D20_GEOMETRY],
  ["d6", D6_GEOMETRY],
  ["d3", D3_GEOMETRY],
  ["d8", D8_GEOMETRY],
  ["d12", D12_GEOMETRY],
] as const)("%s settles fully on screen", (label, geometry) => {
  describe.each([
    ["wide", FRUSTUMS.wide],
    ["tall", FRUSTUMS.tall],
  ] as const)("at a %s frustum", (shape, bounds) => {
    test("every settled die rests within the visible bounds", () => {
      const { world, diceMaterial } = createDiceWorld(bounds);
      const body = createDieBody(geometry, RADIUS, diceMaterial);
      world.addBody(body);

      const rng = mulberry32(0x5ca1ab1e ^ (geometry.sides << 4) ^ bounds.halfWidth);
      const N = 250;
      let notSettled = 0;
      let outOfView = 0;
      let maxAbsX = 0;
      let maxAbsZ = 0;

      for (let i = 0; i < N; i++) {
        if (!settleOnce({ world, body, geometry }, bounds, rng)) {
          notSettled++;
          continue;
        }
        const { x, z } = body.position;
        maxAbsX = Math.max(maxAbsX, Math.abs(x));
        maxAbsZ = Math.max(maxAbsZ, Math.abs(z));
        const inView = Math.abs(x) <= bounds.halfWidth && Math.abs(z) <= bounds.halfDepth;
        if (!inView) outOfView++;
        // The load-bearing assertion: the rest position is on screen, every time.
        expect(Math.abs(x)).toBeLessThanOrEqual(bounds.halfWidth);
        expect(Math.abs(z)).toBeLessThanOrEqual(bounds.halfDepth);
      }

      // eslint-disable-next-line no-console
      console.log(
        `[contain ${label}/${shape}] ${N} settles | notSettled=${notSettled} | outOfView=${outOfView} | ` +
          `maxAbsX=${maxAbsX.toFixed(2)}/${bounds.halfWidth} | maxAbsZ=${maxAbsZ.toFixed(2)}/${bounds.halfDepth}`,
      );

      expect(notSettled).toBe(0);
      expect(outOfView).toBe(0);
    });
  });
});
