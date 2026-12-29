/**
 * Every die shape settles flat and round-trips every face with zero misses.
 *
 * Two layers, per shape:
 *   1. **Geometry validity** (pure): the value table covers the shape's range with the
 *      right multiplicity (d20 = 1..20 once; d6 = 1..6 once, opposite faces sum to 7;
 *      d3 = 1..3 twice, on opposite faces), and every face normal is a unit vector with a
 *      matching antipodal face (a closed solid).
 *   2. **Physics round-trip** (the same headless cannon world the browser stage runs):
 *      throw the real body hundreds of times; for every natural settle, re-orient
 *      ({@link orientToValue}) to a spread of target values and read each back
 *      ({@link readFace}) — asserting the target lands on top, flat (`bestDot ≈ 1`), every
 *      time. This is what proves the non-icosahedral shapes — quad faces, the doubled-pip d3,
 *      the polarity-flipped d4 — simulate and read as faithfully as the d20.
 */
import { describe, expect, test } from "bun:test";
import * as CANNON from "cannon-es";
import { createDiceWorld } from "./diceWorld";
import { createDieBody, spawnThrow, bodyAtRest } from "./diceBody";
import { readFace, isFlat } from "./readFace";
import { orientToValue, faceIndexForValue } from "./orientToValue";
import { D20_GEOMETRY, D6_GEOMETRY, D3_GEOMETRY, D8_GEOMETRY, D12_GEOMETRY, D10_GEOMETRY, D4_GEOMETRY, geometryForSides, type DieGeometry } from "./dieGeometry";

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
// 12000, not the ~1500 the other shapes need — the d12 is noticeably rounder than d20/d6/d3/d8
// and its settle tail is heavier: a 300-throw probe measured a max of ~8600 steps, vs d8's ~250
// and d20/d6/d3's low hundreds. A generous cap here is a test-budget accommodation, not an engine
// change — `orientToValue`'s correction is exact for any orientation, so a die that takes longer
// to physically settle doesn't threaten the zero-miss value assertion, only this harness's own
// "did it finish resting in time" bookkeeping.
const MAX_STEPS = 12000;
const QUIET_STEPS = 18;
const MIN_STEPS = 30;

function settleOnce(sim: { world: CANNON.World; body: CANNON.Body; geometry: DieGeometry }, rng: () => number): boolean {
  const { world, body, geometry } = sim;
  spawnThrow(body, BOUNDS, rng);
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

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}

describe("DieGeometry — value tables are valid for each shape", () => {
  test("d20: 1..20 once each", () => {
    expect([...D20_GEOMETRY.faceValues].sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(D20_GEOMETRY.faces.length).toBe(20);
  });

  test("d6: 1..6 once each, opposite faces sum to 7", () => {
    expect([...D6_GEOMETRY.faceValues].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(D6_GEOMETRY.faces.length).toBe(6);
    assertAntipodalSum(D6_GEOMETRY, 7);
  });

  test("d3: 1..3 twice each, each value on a pair of opposite faces", () => {
    const counts = new Map<number, number>();
    for (const v of D3_GEOMETRY.faceValues) counts.set(v, (counts.get(v) ?? 0) + 1);
    expect([...counts.entries()].sort((a, b) => a[0] - b[0])).toEqual([
      [1, 2],
      [2, 2],
      [3, 2],
    ]);
    expect(D3_GEOMETRY.faces.length).toBe(6);
    // Opposite faces share the value (doubled-pip cube): the antipodal face prints the same number.
    assertAntipodalSum(D3_GEOMETRY, undefined, /* sameValue */ true);
  });

  test("d8 (FU3, cosmetic): 1..8 once each, opposite faces sum to 9", () => {
    expect([...D8_GEOMETRY.faceValues].sort((x, y) => x - y)).toEqual(Array.from({ length: 8 }, (_, i) => i + 1));
    expect(D8_GEOMETRY.faces.length).toBe(8);
    assertAntipodalSum(D8_GEOMETRY, 9);
  });

  test("d12 (FU3, cosmetic): 1..12 once each, opposite faces sum to 13, faces are pentagons", () => {
    expect([...D12_GEOMETRY.faceValues].sort((x, y) => x - y)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(D12_GEOMETRY.faces.length).toBe(12);
    for (const face of D12_GEOMETRY.faces) expect(face.length).toBe(5);
    assertAntipodalSum(D12_GEOMETRY, 13);
  });

  test("d10 (Track A1, non-Platonic): 1..10 once each, opposite kite faces sum to 11", () => {
    expect([...D10_GEOMETRY.faceValues].sort((x, y) => x - y)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(D10_GEOMETRY.faces.length).toBe(10);
    for (const face of D10_GEOMETRY.faces) expect(face.length).toBe(4);
    assertAntipodalSum(D10_GEOMETRY, 11);
  });

  // The tetrahedron/d4 is deliberately EXCLUDED from this loop: it has no antipodal face (that's
  // the whole reason it needs `readSign: -1`), so it gets its own structural proof below.
  test("every face normal is a unit vector with an antipodal partner (closed solid)", () => {
    for (const g of [D20_GEOMETRY, D6_GEOMETRY, D3_GEOMETRY, D8_GEOMETRY, D12_GEOMETRY, D10_GEOMETRY]) {
      for (const n of g.faceNormals) {
        expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
      }
      // Each normal has an opposite (dot ≈ -1) — a sign of a centrally-symmetric die solid.
      for (let i = 0; i < g.faceNormals.length; i++) {
        const hasAnti = g.faceNormals.some((m, j) => j !== i && dot(g.faceNormals[i]!, m) < -0.999);
        expect(hasAnti).toBe(true);
      }
    }
  });

  test("every existing (readSign=+1) shape's readSign is unaffected by the d4's addition", () => {
    for (const g of [D20_GEOMETRY, D6_GEOMETRY, D3_GEOMETRY, D8_GEOMETRY, D12_GEOMETRY, D10_GEOMETRY]) {
      expect(g.readSign).toBe(1);
    }
  });

  test("geometryForSides selects the right shape, including the cosmetic d8/d12/d10/d4, and rejects the still-unsupported d100", () => {
    expect(geometryForSides(20)).toBe(D20_GEOMETRY);
    expect(geometryForSides(6)).toBe(D6_GEOMETRY);
    expect(geometryForSides(3)).toBe(D3_GEOMETRY);
    expect(geometryForSides(8)).toBe(D8_GEOMETRY);
    expect(geometryForSides(12)).toBe(D12_GEOMETRY);
    expect(geometryForSides(10)).toBe(D10_GEOMETRY);
    // d100 stays out of scope entirely and must keep throwing, so `feedRollDice.ts`'s d20-shell
    // fallback stays its route.
    expect(geometryForSides(4)).toBe(D4_GEOMETRY);
    expect(() => geometryForSides(100)).toThrow();
  });
});

/**
 * The tetrahedron gets its OWN structural proof, deliberately separate from the antipodal-partner
 * loop above: it has no antipodal face/vertex pairs (it's not centrally symmetric — precisely why
 * it needs `readSign: -1`), so folding it into that loop would either skip the antipodal assert
 * (weakening the proof for every other shape) or fail correctly. Assert its own invariants instead.
 */
describe("D4_GEOMETRY (Track B1, tetrahedron) — structural proof", () => {
  test("4 triangular (3-gon) faces", () => {
    expect(D4_GEOMETRY.faces.length).toBe(4);
    for (const face of D4_GEOMETRY.faces) expect(face.length).toBe(3);
  });

  test("every face normal is a unit vector", () => {
    for (const n of D4_GEOMETRY.faceNormals) {
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
    }
  });

  test("no face normal has an antipodal partner — NOT centrally symmetric (the reason readSign exists)", () => {
    for (let i = 0; i < D4_GEOMETRY.faceNormals.length; i++) {
      const hasAnti = D4_GEOMETRY.faceNormals.some((m, j) => j !== i && dot(D4_GEOMETRY.faceNormals[i]!, m) < -0.999);
      expect(hasAnti).toBe(false);
    }
  });

  test("readSign is -1", () => {
    expect(D4_GEOMETRY.readSign).toBe(-1);
  });

  test("1..4 once each", () => {
    expect([...D4_GEOMETRY.faceValues].sort((x, y) => x - y)).toEqual([1, 2, 3, 4]);
  });
});

/**
 * Vector helpers for the d10 kite structural proof below (planarity/congruence/convexity) — the
 * only shape here with non-triangle, non-regular-pentagon faces needing this level of per-face
 * geometric verification.
 */
function sub3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
}

function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}

function length3(a: readonly number[]): number {
  return Math.hypot(a[0]!, a[1]!, a[2]!);
}

/**
 * Assert every face of `g` is planar: its 4th+ vertex lies (within float tolerance) in the plane
 * spanned by its first 3. This is the **load-bearing** d10 proof — it's what would catch a wrong
 * `h : c` ratio in {@link ./trapezohedron}, since a kite from an incorrect ratio is provably
 * non-planar (bowed), not just "a bit off".
 */
function assertFacesPlanar(g: DieGeometry): void {
  for (const face of g.faces) {
    const [p0, p1, p2, ...rest] = face.map((i) => g.vertices[i]!);
    const normal = cross3(sub3(p1!, p0!), sub3(p2!, p0!));
    const nlen = length3(normal) || 1;
    for (const p of rest) {
      const offPlane = dot(normal, sub3(p, p0!)) / nlen;
      expect(Math.abs(offPlane)).toBeLessThan(1e-6);
    }
  }
}

/** Edge lengths (cyclic, sorted) and diagonal lengths (sorted) of a quad face, for congruence comparison. */
function quadEdgesAndDiagonals(g: DieGeometry, face: readonly number[]): { edges: number[]; diagonals: number[] } {
  const pts = face.map((i) => g.vertices[i]!);
  const edges = pts.map((p, i) => length3(sub3(pts[(i + 1) % pts.length]!, p))).sort((a, b) => a - b);
  const diagonals = [length3(sub3(pts[2]!, pts[0]!)), length3(sub3(pts[3]!, pts[1]!))].sort((a, b) => a - b);
  return { edges, diagonals };
}

/** Assert every quad face of `g` is congruent to the first (same sorted edge + diagonal lengths). */
function assertFacesCongruent(g: DieGeometry): void {
  const ref = quadEdgesAndDiagonals(g, g.faces[0]!);
  for (const face of g.faces) {
    const { edges, diagonals } = quadEdgesAndDiagonals(g, face);
    edges.forEach((e, i) => expect(e).toBeCloseTo(ref.edges[i]!, 6));
    diagonals.forEach((d, i) => expect(d).toBeCloseTo(ref.diagonals[i]!, 6));
  }
}

/**
 * Assert every face of `g` is convex: each consecutive triple of ring vertices turns the same
 * way as the (winding-corrected, outward) face normal.
 */
function assertFacesConvex(g: DieGeometry): void {
  g.faces.forEach((face, fi) => {
    const pts = face.map((i) => g.vertices[i]!);
    const n = g.faceNormals[fi]!;
    const len = pts.length;
    for (let i = 0; i < len; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % len]!;
      const c = pts[(i + 2) % len]!;
      const turn = cross3(sub3(b, a), sub3(c, b));
      expect(dot(turn, n)).toBeGreaterThan(0);
    }
  });
}

describe("D10_GEOMETRY (Track A1, pentagonal trapezohedron) — kite structural proof", () => {
  test("10 kite (4-gon) faces", () => {
    expect(D10_GEOMETRY.faces.length).toBe(10);
    for (const face of D10_GEOMETRY.faces) expect(face.length).toBe(4);
  });

  test("every kite is planar — proves the h:c ratio is exact, not eyeballed", () => {
    assertFacesPlanar(D10_GEOMETRY);
  });

  test("every kite is congruent (same edge + diagonal lengths across all 10)", () => {
    assertFacesCongruent(D10_GEOMETRY);
  });

  test("every kite is convex", () => {
    assertFacesConvex(D10_GEOMETRY);
  });
});

/**
 * Assert each face's antipodal partner (normal ≈ -normal) relates to it as expected:
 * either the printed values sum to `sum` (d6 → 7), or — for the doubled-pip d3 — share the
 * same value (`sameValue`).
 */
function assertAntipodalSum(g: DieGeometry, sum: number | undefined, sameValue = false): void {
  for (let i = 0; i < g.faceNormals.length; i++) {
    const anti = g.faceNormals.findIndex((m, j) => j !== i && dot(g.faceNormals[i]!, m) < -0.999);
    expect(anti).toBeGreaterThanOrEqual(0);
    if (sameValue) expect(g.faceValues[anti]).toBe(g.faceValues[i]);
    else expect(g.faceValues[i]! + g.faceValues[anti]!).toBe(sum!);
  }
}

describe.each([
  ["d20", D20_GEOMETRY, 200],
  ["d6", D6_GEOMETRY, 200],
  ["d3", D3_GEOMETRY, 200],
  ["d8", D8_GEOMETRY, 200],
  ["d12", D12_GEOMETRY, 200],
  ["d10", D10_GEOMETRY, 200],
  // readSign=-1: this is the polarity-flip proof — a settled tetra rests face-down/vertex-up,
  // and orientToValue/readFace must round-trip zero-miss through the DOWN pole, not the up-face
  // every other shape here uses.
  ["d4", D4_GEOMETRY, 200],
] as const)("%s physics round-trip — orientToValue → readFace, zero misses", (label, geometry, settles) => {
  test(`every face lands on its target over ${settles} real settles`, () => {
    const { world, diceMaterial } = createDiceWorld(BOUNDS);
    const body = createDieBody(geometry, RADIUS, diceMaterial);
    world.addBody(body);

    const rng = mulberry32(0xd1ce ^ geometry.sides);
    const distinctValues = [...new Set(geometry.faceValues)];

    let trials = 0;
    let misses = 0;
    let notSettled = 0;
    let minBestDot = Infinity;
    let worstMargin = Infinity;
    const valuesHit = new Set<number>();

    for (let s = 0; s < settles; s++) {
      if (!settleOnce({ world, body, geometry }, rng)) {
        notSettled++;
        continue;
      }
      const q = { x: body.quaternion.x, y: body.quaternion.y, z: body.quaternion.z, w: body.quaternion.w };
      const natural = readFace(q, geometry).value;
      // Demand the value the die already shows (identity-correction path) plus every printed value.
      const targets = [natural, ...distinctValues];
      for (const target of targets) {
        const reading = readFace(orientToValue(q, target, geometry), geometry);
        trials++;
        if (reading.value !== target) misses++;
        else valuesHit.add(target);
        minBestDot = Math.min(minBestDot, reading.bestDot);
        worstMargin = Math.min(worstMargin, reading.bestDot - reading.secondDot);
      }
    }

    // eslint-disable-next-line no-console
    console.log(
      `[${label}] ${trials} re-orients over ${settles - notSettled}/${settles} settles | ` +
        `misses=${misses} | valuesHit=${valuesHit.size}/${distinctValues.length} | ` +
        `minBestDot=${minBestDot.toFixed(4)} | worstMargin=${worstMargin.toFixed(4)} | notSettled=${notSettled}`,
    );

    expect(notSettled).toBe(0);
    expect(misses).toBe(0);
    expect(minBestDot).toBeGreaterThan(0.999);
    expect(worstMargin).toBeGreaterThan(0.2);
    expect(valuesHit.size).toBe(distinctValues.length);
  });
});

describe("faceIndexForValue resolves a printed face for each shape", () => {
  test("d6 maps each value to its single face; d3 maps each value to a face printing it", () => {
    for (let v = 1; v <= 6; v++) expect(D6_GEOMETRY.faceValues[faceIndexForValue(v, D6_GEOMETRY)]).toBe(v);
    for (let v = 1; v <= 3; v++) expect(D3_GEOMETRY.faceValues[faceIndexForValue(v, D3_GEOMETRY)]).toBe(v);
    expect(() => faceIndexForValue(7, D6_GEOMETRY)).toThrow();
    expect(() => faceIndexForValue(4, D3_GEOMETRY)).toThrow();
  });

  test("d8 maps each value to its single face; d12 maps each value to its single face (FU3)", () => {
    for (let v = 1; v <= 8; v++) expect(D8_GEOMETRY.faceValues[faceIndexForValue(v, D8_GEOMETRY)]).toBe(v);
    for (let v = 1; v <= 12; v++) expect(D12_GEOMETRY.faceValues[faceIndexForValue(v, D12_GEOMETRY)]).toBe(v);
    expect(() => faceIndexForValue(9, D8_GEOMETRY)).toThrow();
    expect(() => faceIndexForValue(13, D12_GEOMETRY)).toThrow();
  });
});
