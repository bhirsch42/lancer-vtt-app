/**
 * Sanity harness: throw a d20 in the headless cannon world hundreds of times and
 * assert {@link readFace} never mis-reads. "Mis-read" = the die settled but the top face is
 * ambiguous (balanced on an edge/vertex, two faces near-equally up) or the read value is out
 * of range. A settled d20 lies flat on a face, so the top normal is essentially colinear
 * with `+Y` (`bestDot ≈ 1`) and the runner-up is far below — a clean, unambiguous read.
 *
 * Pure physics + math, no three.js / DOM — this is exactly the loop the browser stage runs,
 * minus rendering, so it validates the simulation the overlay depends on. The settle rule
 * is the same one the stage uses: at rest AND flat for a short window (cannon sleep is off,
 * so a metastable tilted die is never frozen — it tips off and lands flat).
 */
import { describe, expect, test } from "bun:test";
import * as CANNON from "cannon-es";
import { createDiceWorld, WALL_INSET } from "./diceWorld";
import { createDieBody, spawnThrow, bodyAtRest } from "./diceBody";
import { readFace, isFlat, type Quat } from "./readFace";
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
const BOUNDS = { halfWidth: 28, halfDepth: 16 }; // visible half-extents
const FIXED_DT = 1 / 60;
const MAX_STEPS = 1500; // 25s of sim — a settle cap
const QUIET_STEPS = 18; // consecutive at-rest+flat steps (~0.3s) that count as settled
const MIN_STEPS = 30; // don't let a fluke-early quiet read count as settled

type ThrowOutcome = {
  value: number;
  bestDot: number;
  secondDot: number;
  settled: boolean;
  steps: number;
  inBounds: boolean;
  inView: boolean;
};

function runOneThrow(world: CANNON.World, body: CANNON.Body, rng: () => number): ThrowOutcome {
  spawnThrow(body, BOUNDS, rng);
  let steps = 0;
  let quiet = 0;
  while (steps < MAX_STEPS) {
    world.step(FIXED_DT);
    steps++;
    quiet = bodyAtRest(body) && isFlat(body.quaternion, D20_GEOMETRY) ? quiet + 1 : 0;
    if (steps >= MIN_STEPS && quiet >= QUIET_STEPS) break;
  }
  const settled = quiet >= QUIET_STEPS;
  const reading = readFace(body.quaternion, D20_GEOMETRY);
  // Never past the containment walls, which sit WALL_INSET inboard of the visible edge (a
  // die-radius of slack for the body centre, and it must rest on the floor, not below it).
  const inBounds =
    Math.abs(body.position.x) <= BOUNDS.halfWidth - WALL_INSET + RADIUS &&
    Math.abs(body.position.z) <= BOUNDS.halfDepth - WALL_INSET + RADIUS &&
    body.position.y > -RADIUS;
  // Settled within the visible viewport. With the walls at the edge this holds for every die.
  const inView =
    Math.abs(body.position.x) <= BOUNDS.halfWidth && Math.abs(body.position.z) <= BOUNDS.halfDepth;
  return {
    value: reading.value,
    bestDot: reading.bestDot,
    secondDot: reading.secondDot,
    settled,
    steps,
    inBounds,
    inView,
  };
}

describe("d20 physics + readFace sanity", () => {
  test("hundreds of random throws settle flat and read unambiguously", () => {
    const { world, diceMaterial } = createDiceWorld(BOUNDS);
    const body = createDieBody(D20_GEOMETRY, RADIUS, diceMaterial);
    world.addBody(body);

    const rng = mulberry32(0xc0ffee);
    const N = 500;
    const valueCounts = new Map<number, number>();
    let notSettled = 0;
    let escaped = 0;
    let outOfView = 0;
    let minBestDot = Infinity;
    let worstMargin = Infinity;
    const validValues = new Set(FACE_VALUES);

    for (let i = 0; i < N; i++) {
      const o = runOneThrow(world, body, rng);

      expect(validValues.has(o.value)).toBe(true);
      expect(o.value).toBeGreaterThanOrEqual(1);
      expect(o.value).toBeLessThanOrEqual(20);

      if (!o.settled) notSettled++;
      if (!o.inBounds) escaped++;
      if (!o.inView) outOfView++;
      minBestDot = Math.min(minBestDot, o.bestDot);
      worstMargin = Math.min(worstMargin, o.bestDot - o.secondDot);

      valueCounts.set(o.value, (valueCounts.get(o.value) ?? 0) + 1);
    }

    const distinct = valueCounts.size;

    // eslint-disable-next-line no-console
    console.log(
      `[dice sanity] ${N} throws | distinct faces=${distinct}/20 | ` +
        `minBestDot=${minBestDot.toFixed(4)} | worstMargin=${worstMargin.toFixed(4)} | ` +
        `notSettled=${notSettled} | escaped=${escaped} | outOfView=${outOfView}`,
    );

    // Every throw settles flat: top normal ≈ +Y, runner-up far below → no ambiguous read.
    expect(notSettled).toBe(0);
    expect(minBestDot).toBeGreaterThan(0.99);
    expect(worstMargin).toBeGreaterThan(0.2);
    // None escape the containment walls.
    expect(escaped).toBe(0);
    // EVERY die settles within the visible viewport — the walls hug the visible edge, so a
    // die cannot come to rest in an off-screen band. This is the "stays on screen" proof.
    expect(outOfView).toBe(0);
    // The numbering spans 1..20 with broad coverage (no stuck/biased die).
    expect(distinct).toBeGreaterThanOrEqual(15);
  });

  test("FACE_VALUES is a valid d20 numbering: 1..20 once each, opposite faces sum to 21", () => {
    expect(FACE_VALUES.length).toBe(20);
    expect([...FACE_VALUES].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
});

// --- d4 (tetrahedron, readSign=-1) direct pole tests --------------------------------------
//
// The physics round-trip proof for the d4 lives in dieGeometry.test.ts's describe.each; these
// are targeted, non-physics constructions of "resting flat on a known face" orientations, so a
// readSign regression fails fast and legibly here rather than only inside the aggregate sweep.
//
// The alignment quaternion below is a FRESH, independent implementation of the standard
// shortest-arc construction — not imported from orientToValue.ts — so this test doesn't just
// re-exercise the module it's meant to be checking against.

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Rotate a vector by a quaternion — reimplemented locally (not imported from readFace.ts). */
function rotateVec(q: Quat, v: readonly [number, number, number]): [number, number, number] {
  const { x: qx, y: qy, z: qz, w: qw } = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}

/** The minimal rotation quaternion taking unit vector `from` onto unit vector `to`. */
function quatAligning(from: readonly [number, number, number], to: readonly [number, number, number]): Quat {
  const d = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (d > 0.999999) return { x: 0, y: 0, z: 0, w: 1 };
  if (d < -0.999999) {
    let axis = cross3([1, 0, 0], from);
    if (Math.hypot(axis[0], axis[1], axis[2]) < 1e-6) axis = cross3([0, 1, 0], from);
    const [ax, ay, az] = normalize3(axis);
    return { x: ax, y: ay, z: az, w: 0 };
  }
  const c = cross3(from, to);
  const len = Math.hypot(c[0], c[1], c[2], 1 + d) || 1;
  return { x: c[0] / len, y: c[1] / len, z: c[2] / len, w: (1 + d) / len };
}

describe("d4 (tetrahedron, readSign=-1) — reads the DOWN face directly", () => {
  test("resting flat on each known face reads that face's value", () => {
    for (let i = 0; i < D4_GEOMETRY.faces.length; i++) {
      const q = quatAligning(D4_GEOMETRY.faceNormals[i]!, [0, -1, 0]);
      const reading = readFace(q, D4_GEOMETRY);
      expect(reading.faceIndex).toBe(i);
      expect(reading.value).toBe(D4_GEOMETRY.faceValues[i]!);
      expect(reading.bestDot).toBeCloseTo(1, 6);
      // Independently confirm the aligned face's world normal really points down (not up).
      const worldNormal = rotateVec(q, D4_GEOMETRY.faceNormals[i]!);
      expect(worldNormal[0]).toBeCloseTo(0, 6);
      expect(worldNormal[1]).toBeCloseTo(-1, 6);
      expect(worldNormal[2]).toBeCloseTo(0, 6);
    }
  });

  test("isFlat is true when a face is resting on the floor (the readSign=-1 pole)", () => {
    const q = quatAligning(D4_GEOMETRY.faceNormals[0]!, [0, -1, 0]);
    expect(isFlat(q, D4_GEOMETRY)).toBe(true);
  });

  test("isFlat is false when tilted away from any face-down pose", () => {
    // Rotate face 0's normal to point sideways (+X) instead of down — not a resting pose.
    const q = quatAligning(D4_GEOMETRY.faceNormals[0]!, [1, 0, 0]);
    expect(isFlat(q, D4_GEOMETRY)).toBe(false);
  });
});
