/**
 * Given a target value, the die reliably settles **showing it**.
 *
 * The mechanism the overlay uses is "tumble naturally, then re-orient to the target on settle"
 * ({@link ./orientToValue}). So this harness reproduces exactly that: it throws a d20 in the
 * headless cannon world hundreds of times (the same sim {@link ./readFace.test} validates),
 * and for every natural settle it asks {@link orientToValue} to swap the shown face to each of
 * a spread of target values — then asserts {@link readFace} reads the target back, flat and
 * unambiguous. The re-orientation is exact by construction, so what this actually proves is
 * that the quaternion math (rotate / Hamilton product / minimal-rotation, including the
 * already-on-top and antipodal edge cases) is correct across real settled orientations and all
 * 20 faces — zero misses.
 */
import { describe, expect, test } from "bun:test";
import * as CANNON from "cannon-es";
import { createDiceWorld } from "./diceWorld";
import { createDieBody, spawnThrow, bodyAtRest } from "./diceBody";
import { readFace, isFlat, type Quat } from "./readFace";
import { orientToValue, faceIndexForValue } from "./orientToValue";
import { D20_GEOMETRY, D4_GEOMETRY } from "./dieGeometry";

const FACE_VALUES = D20_GEOMETRY.faceValues;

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
const BOUNDS = { halfWidth: 28, halfDepth: 16 };
const FIXED_DT = 1 / 60;
const MAX_STEPS = 1500;
const QUIET_STEPS = 18;
const MIN_STEPS = 30;

function settleOnce(world: CANNON.World, body: CANNON.Body, rng: () => number): boolean {
  spawnThrow(body, BOUNDS, rng);
  let steps = 0;
  let quiet = 0;
  while (steps < MAX_STEPS) {
    world.step(FIXED_DT);
    steps++;
    quiet = bodyAtRest(body) && isFlat(body.quaternion, D20_GEOMETRY) ? quiet + 1 : 0;
    if (steps >= MIN_STEPS && quiet >= QUIET_STEPS) break;
  }
  return quiet >= QUIET_STEPS;
}

describe("orientToValue — land a d20 on a predetermined face", () => {
  test("hundreds of natural settles re-orient to every target value, zero misses", () => {
    const { world, diceMaterial } = createDiceWorld(BOUNDS);
    const body = createDieBody(D20_GEOMETRY, RADIUS, diceMaterial);
    world.addBody(body);

    const rng = mulberry32(0x5eed);
    const NATURAL_SETTLES = 200;
    // For each settle, demand a spread of targets (every value at least sometimes; plus the
    // value the die already shows, exercising the identity-correction path).
    const targetsPerSettle = 6;

    let trials = 0;
    let misses = 0;
    let minBestDot = Infinity;
    let worstMargin = Infinity;
    let identityCorrections = 0;
    const valuesHit = new Set<number>();

    for (let s = 0; s < NATURAL_SETTLES; s++) {
      const settled = settleOnce(world, body, rng);
      expect(settled).toBe(true);
      const q = {
        x: body.quaternion.x,
        y: body.quaternion.y,
        z: body.quaternion.z,
        w: body.quaternion.w,
      };
      const natural = readFace(q, D20_GEOMETRY).value;

      const targets = [natural];
      for (let k = 1; k < targetsPerSettle; k++) {
        targets.push(1 + Math.floor(rng() * 20));
      }

      for (const target of targets) {
        const q2 = orientToValue(q, target, D20_GEOMETRY);
        const reading = readFace(q2, D20_GEOMETRY);
        trials++;
        if (reading.value !== target) misses++;
        else valuesHit.add(target);
        minBestDot = Math.min(minBestDot, reading.bestDot);
        worstMargin = Math.min(worstMargin, reading.bestDot - reading.secondDot);
        if (target === natural) identityCorrections++;
      }
    }

    // eslint-disable-next-line no-console
    console.log(
      `[orientToValue] ${trials} re-orientations across ${NATURAL_SETTLES} settles | ` +
        `misses=${misses} | valuesHit=${valuesHit.size}/20 | ` +
        `minBestDot=${minBestDot.toFixed(4)} | worstMargin=${worstMargin.toFixed(4)} | ` +
        `identityCorrections=${identityCorrections}`,
    );

    expect(misses).toBe(0);
    // After an exact re-orient the target face normal is precisely +Y → bestDot ≈ 1.
    expect(minBestDot).toBeGreaterThan(0.999);
    // The read stays unambiguous (runner-up far below).
    expect(worstMargin).toBeGreaterThan(0.2);
    // Every printed value was landed on at least once.
    expect(valuesHit.size).toBe(20);
  });

  test("faceIndexForValue is a bijection over 1..20 and rejects out-of-range", () => {
    const seen = new Set<number>();
    for (let v = 1; v <= 20; v++) {
      const idx = faceIndexForValue(v, D20_GEOMETRY);
      expect(FACE_VALUES[idx]).toBe(v);
      seen.add(idx);
    }
    expect(seen.size).toBe(20);
    expect(() => faceIndexForValue(21, D20_GEOMETRY)).toThrow();
    expect(() => faceIndexForValue(0, D20_GEOMETRY)).toThrow();
  });
});

// --- d4 (tetrahedron, readSign=-1) direct pole tests --------------------------------------
//
// The physics round-trip proof for the d4 lives in dieGeometry.test.ts's describe.each; these
// are targeted, non-physics constructions from a spread of starting orientations, so the
// readSign=-1 target-pole flip (orientToValue's `readSign·UP`) fails fast and legibly here.
//
// `rotateVec`/`axisAngle`/`multiplyQuat`/`normalizeQuat` below are FRESH, independent
// reimplementations of the same standard formulas orientToValue.ts uses internally — not
// imported from it — so this test builds its fixtures and verifies the result without trusting
// the module under test to do either.

function rotateVec(q: Quat, v: readonly [number, number, number]): [number, number, number] {
  const { x: qx, y: qy, z: qz, w: qw } = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}

function normalize3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function axisAngle(axis: readonly [number, number, number], angle: number): Quat {
  const [ax, ay, az] = normalize3(axis);
  const s = Math.sin(angle / 2);
  return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(angle / 2) };
}

function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

function normalizeQuat(q: Quat): Quat {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len };
}

describe("orientToValue — d4 (tetrahedron, readSign=-1) lands the target face on the FLOOR", () => {
  const STARTING_ORIENTATIONS: Quat[] = [
    { x: 0, y: 0, z: 0, w: 1 }, // identity — face 0's normal wherever it naturally sits
    axisAngle([1, 0, 0], Math.PI / 2),
    axisAngle([0, 1, 0], (2 * Math.PI) / 3),
    axisAngle([0, 0, 1], Math.PI / 5),
    normalizeQuat(multiplyQuat(axisAngle([1, 1, 0], 1.1), axisAngle([0, 1, 1], 0.7))),
  ];

  test("every target value lands its face on the floor, flat, from a spread of starting orientations", () => {
    for (const q of STARTING_ORIENTATIONS) {
      for (let target = 1; target <= 4; target++) {
        const q2 = orientToValue(q, target, D4_GEOMETRY);
        const reading = readFace(q2, D4_GEOMETRY);
        expect(reading.value).toBe(target);
        expect(reading.bestDot).toBeCloseTo(1, 6);
        expect(isFlat(q2, D4_GEOMETRY)).toBe(true);

        // Independently confirm the target face's world normal really points DOWN (not up) —
        // the die rests on the target face, its opposite vertex pointing up.
        const idx = faceIndexForValue(target, D4_GEOMETRY);
        const worldNormal = rotateVec(q2, D4_GEOMETRY.faceNormals[idx]!);
        expect(worldNormal[0]).toBeCloseTo(0, 5);
        expect(worldNormal[1]).toBeCloseTo(-1, 5);
        expect(worldNormal[2]).toBeCloseTo(0, 5);
      }
    }
  });

  test("already-showing target is an identity correction (no visible snap)", () => {
    // Land on value 1, then re-request value 1 — the returned orientation must be unchanged.
    const q1 = orientToValue({ x: 0, y: 0, z: 0, w: 1 }, 1, D4_GEOMETRY);
    const q2 = orientToValue(q1, 1, D4_GEOMETRY);
    expect(q2.x).toBeCloseTo(q1.x, 9);
    expect(q2.y).toBeCloseTo(q1.y, 9);
    expect(q2.z).toBeCloseTo(q1.z, 9);
    expect(q2.w).toBeCloseTo(q1.w, 9);
  });

  test("faceIndexForValue is a bijection over 1..4 and rejects out-of-range", () => {
    const seen = new Set<number>();
    for (let v = 1; v <= 4; v++) {
      const idx = faceIndexForValue(v, D4_GEOMETRY);
      expect(D4_GEOMETRY.faceValues[idx]).toBe(v);
      seen.add(idx);
    }
    expect(seen.size).toBe(4);
    expect(() => faceIndexForValue(5, D4_GEOMETRY)).toThrow();
    expect(() => faceIndexForValue(0, D4_GEOMETRY)).toThrow();
  });
});
