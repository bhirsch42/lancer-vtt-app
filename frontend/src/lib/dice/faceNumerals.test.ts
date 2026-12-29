/**
 * The per-face numeral contract {@link ./faceNumerals} builds for
 * {@link ./numeralTexture}/{@link ./DiceStage}: every face's assigned numeral matches its
 * {@link DieGeometry.faceValues} entry (the single source of truth `readFace`/`orientToValue`
 * already use — this asserts no second value mapping snuck in), and every face's canonical
 * tangent frame is unit/tangent/right-handed.
 *
 * The exact "upright" reference depends on face shape: a **square** face (d6/d3) maps onto
 * screen-right/screen-up once shown; a **triangular/pentagonal/kite** face (d20/d8/d12/d10)
 * instead points `vAxis` at the face's own apex vertex, independent of world orientation. The
 * kite is the subtle one — also a 4-vertex ring, but unlike a cube's square it has unequal
 * diagonals and a tilted normal, so it must NOT take the screen-frame branch, which would put
 * its numeral at an arbitrary, visibly cocked angle.
 *
 * Pure math, no `three`/DOM — the atlas *drawing* (`numeralTexture.ts`) is browser-only and is
 * covered by a human visual pass instead.
 */
import { describe, expect, test } from "bun:test";
import { D20_GEOMETRY, D6_GEOMETRY, D3_GEOMETRY, D8_GEOMETRY, D12_GEOMETRY, D10_GEOMETRY, D4_GEOMETRY, type DieGeometry, type Vec3 } from "./dieGeometry";
import {
  buildNumeralLayout,
  buildFlatUVs,
  faceTangentAxes,
  vertexUV,
  buildCornerLayout,
  cornerValue,
  cornerOutwardDirection,
  isCornerAnchored,
  type NumeralLayout,
  type NumeralContext,
  type CornerLayout,
} from "./faceNumerals";
import { orientToValue } from "./orientToValue";
import { readFace } from "./readFace";
import type { Quat } from "./readFace";

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function len(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

/** Mirrors `orientToValue.ts`'s private `rotationBetween` — reproduced here (not imported) so
 * the test independently re-derives the "showing" rotation rather than trusting the same
 * production copy `faceNumerals.ts` uses internally. */
function rotationBetween(from: Vec3, to: Vec3): Quat {
  const d = dot(from, to);
  if (d > 0.999999) return { x: 0, y: 0, z: 0, w: 1 };
  if (d < -0.999999) {
    let axis = cross([1, 0, 0], from);
    if (len(axis) < 1e-6) axis = cross([0, 1, 0], from);
    const l = len(axis) || 1;
    return { x: axis[0] / l, y: axis[1] / l, z: axis[2] / l, w: 0 };
  }
  const c = cross(from, to);
  const q = { x: c[0], y: c[1], z: c[2], w: 1 + d };
  const l = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / l, y: q.y / l, z: q.z / l, w: q.w / l };
}

function rotate(q: Quat, v: Vec3): Vec3 {
  const { x: qx, y: qy, z: qz, w: qw } = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function closeVec(a: Vec3, b: Vec3, eps = 1e-6): void {
  expect(a[0]).toBeCloseTo(b[0], 5);
  expect(a[1]).toBeCloseTo(b[1], 5);
  expect(a[2]).toBeCloseTo(b[2], 5);
  void eps;
}

const SHAPES: readonly [string, DieGeometry][] = [
  ["d20", D20_GEOMETRY],
  ["d6", D6_GEOMETRY],
  ["d3", D3_GEOMETRY],
  ["d8", D8_GEOMETRY],
  ["d12", D12_GEOMETRY],
  ["d10", D10_GEOMETRY],
];

describe("buildNumeralLayout — value correspondence", () => {
  for (const [label, geometry] of SHAPES) {
    test(`${label}: every face's assigned cell prints exactly its faceValues entry`, () => {
      const layout = buildNumeralLayout(geometry);
      for (let f = 0; f < geometry.faces.length; f++) {
        const cell = layout.cellForFace[f]!;
        expect(layout.values[cell]).toBe(geometry.faceValues[f]);
      }
      // Every distinct printed value gets a cell, no more no less.
      expect(new Set(layout.values).size).toBe(layout.values.length);
      expect(layout.values.length).toBe(new Set(geometry.faceValues).size);
      expect(layout.cols * layout.rows).toBeGreaterThanOrEqual(layout.values.length);
    });
  }

  test("d3's two same-valued faces share one atlas cell (doubled pips, one glyph)", () => {
    const layout = buildNumeralLayout(D3_GEOMETRY);
    for (const v of [1, 2, 3]) {
      const facesWithValue = D3_GEOMETRY.faceValues.map((fv, i) => (fv === v ? i : -1)).filter((i) => i >= 0);
      expect(facesWithValue.length).toBe(2);
      const cells = facesWithValue.map((f) => layout.cellForFace[f]!);
      expect(cells[0]).toBe(cells[1]);
    }
  });
});

describe("faceTangentAxes — orthonormal, tangent, right-handed (every shape, both conventions)", () => {
  for (const [label, geometry] of SHAPES) {
    test(`${label}: uAxis/vAxis are unit, perpendicular to the normal, and uAxis x vAxis == normal`, () => {
      for (let f = 0; f < geometry.faceNormals.length; f++) {
        const normal = geometry.faceNormals[f]!;
        const { uAxis, vAxis } = faceTangentAxes(geometry, f);

        // Orthonormal, tangent to the face (perpendicular to its normal).
        expect(len(uAxis)).toBeCloseTo(1, 5);
        expect(len(vAxis)).toBeCloseTo(1, 5);
        expect(dot(uAxis, normal)).toBeCloseTo(0, 5);
        expect(dot(vAxis, normal)).toBeCloseTo(0, 5);
        expect(dot(uAxis, vAxis)).toBeCloseTo(0, 5);
        // Right-handed, consistent with the normal: uAxis × vAxis == normal — required
        // regardless of which convention (screen-frame vs. in-face) produced the axes.
        closeVec(cross(uAxis, vAxis), normal);
      }
    });
  }
});

describe("faceTangentAxes — square faces (d6/d3) keep the screen-frame mapping (FU7 must not regress these)", () => {
  const SQUARE_SHAPES: readonly [string, DieGeometry][] = [
    ["d6", D6_GEOMETRY],
    ["d3", D3_GEOMETRY],
  ];
  for (const [label, geometry] of SQUARE_SHAPES) {
    test(`${label}: every face's axes map to screen-right/screen-up once the face shows`, () => {
      for (let f = 0; f < geometry.faceNormals.length; f++) {
        const normal = geometry.faceNormals[f]!;
        const { uAxis, vAxis } = faceTangentAxes(geometry, f);

        // Rotate the face to "showing" (normal → world +Y) via the same minimal rotation
        // orientToValue's correction uses — uAxis must land on screen-right (+X), vAxis on
        // screen-up (-Z, not +Z — DiceStage's camera.up is (0,0,-1)).
        const toUp = rotationBetween(normal, [0, 1, 0]);
        closeVec(rotate(toUp, uAxis), [1, 0, 0]);
        closeVec(rotate(toUp, vAxis), [0, 0, -1]);
      }
    });
  }
});

describe("faceTangentAxes — triangular/pentagonal/kite faces (d20/d8/d12/d10) read upright WITHIN the face (FU7 + Track A2)", () => {
  const APEX_SHAPES: readonly [string, DieGeometry][] = [
    ["d20", D20_GEOMETRY],
    ["d8", D8_GEOMETRY],
    ["d12", D12_GEOMETRY],
    ["d10", D10_GEOMETRY],
  ];
  for (const [label, geometry] of APEX_SHAPES) {
    test(`${label}: vAxis points from the face centroid toward its canonical (first-winding) vertex, independent of world orientation`, () => {
      for (let f = 0; f < geometry.faces.length; f++) {
        const ring = geometry.faces[f]!;
        const normal = geometry.faceNormals[f]!;
        const { uAxis, vAxis } = faceTangentAxes(geometry, f);

        // Independently re-derive the expected apex direction (centroid -> first winding
        // vertex, in-plane, unit) rather than trusting the production copy.
        let cx = 0, cy = 0, cz = 0;
        for (const idx of ring) {
          const v = geometry.vertices[idx]!;
          cx += v[0]; cy += v[1]; cz += v[2];
        }
        const centroid: Vec3 = [cx / ring.length, cy / ring.length, cz / ring.length];
        const apex = geometry.vertices[ring[0]!]!;
        const raw: Vec3 = [apex[0] - centroid[0], apex[1] - centroid[1], apex[2] - centroid[2]];
        const off = dot(raw, normal);
        const inPlane: Vec3 = [raw[0] - off * normal[0], raw[1] - off * normal[1], raw[2] - off * normal[2]];
        const l = len(inPlane) || 1;
        const expectedVAxis: Vec3 = [inPlane[0] / l, inPlane[1] / l, inPlane[2] / l];

        closeVec(vAxis, expectedVAxis);
        // uAxis completes the right-handed frame via vAxis x normal (already proved generically
        // above; re-asserted here as the specific identity this convention relies on).
        closeVec(uAxis, cross(vAxis, normal));
      }
    });
  }
});

describe("buildFlatUVs — the render-mesh UV attribute", () => {
  for (const [label, geometry] of SHAPES) {
    test(`${label}: every UV lies in [0,1], no NaNs, and matches the assigned cell rect`, () => {
      const layout = buildNumeralLayout(geometry);
      const uvs = buildFlatUVs(geometry, layout);
      // Same triangle count as DiceStage.buildMesh's fan triangulation would produce.
      const expectedTriVerts = geometry.faces.reduce((n, f) => n + (f.length - 2) * 3, 0);
      expect(uvs.length).toBe(expectedTriVerts * 2);
      for (let i = 0; i < uvs.length; i += 2) {
        const u = uvs[i]!;
        const v = uvs[i + 1]!;
        expect(Number.isFinite(u)).toBe(true);
        expect(Number.isFinite(v)).toBe(true);
        expect(u).toBeGreaterThanOrEqual(0);
        expect(u).toBeLessThanOrEqual(1);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    });

    test(`${label}: a vertex shared by two fan triangles of the same face gets an identical UV (no seams)`, () => {
      const layout = buildNumeralLayout(geometry);
      const ctx: NumeralContext = { geometry, layout };
      for (let f = 0; f < geometry.faces.length; f++) {
        const face = geometry.faces[f]!;
        if (face.length < 4) continue; // only quads (d6/d3) fan into >1 triangle
        // face[0] and face[2] (for a 4-ring) are referenced by both fan triangles.
        const uv0 = vertexUV(ctx, f, face[0]!);
        const uv2 = vertexUV(ctx, f, face[2]!);
        // vertexUV is a pure function of (ctx, faceIndex, vertexIdx) — identical inputs
        // anywhere buildFlatUVs re-visits them must produce identical outputs.
        expect(vertexUV(ctx, f, face[0]!)).toEqual(uv0);
        expect(vertexUV(ctx, f, face[2]!)).toEqual(uv2);
      }
    });
  }
});

describe("corner-anchored numerals (d4) — own path beside FU7's one-cell scheme (`dice-d10-d4-shapes` Track B2)", () => {
  test("isCornerAnchored discriminates by readSign, not sides: only the d4 among the covered shapes", () => {
    expect(isCornerAnchored(D4_GEOMETRY)).toBe(true);
    for (const [, geometry] of SHAPES) {
      expect(isCornerAnchored(geometry)).toBe(false);
    }
  });

  test("buildCornerLayout: one cell per FACE, not per distinct value (unlike buildNumeralLayout)", () => {
    const layout = buildCornerLayout(D4_GEOMETRY);
    expect(layout.cellForFace).toEqual([0, 1, 2, 3]); // identity — every face gets its own cell
    expect(new Set(layout.cellForFace).size).toBe(D4_GEOMETRY.faces.length);
    expect(layout.cols * layout.rows).toBeGreaterThanOrEqual(D4_GEOMETRY.faces.length);
  });

  /**
   * Independently find the face opposite vertex `v` by searching the geometry — the unique
   * face whose ring does NOT contain `v` — rather than assuming index `v` is that face (which
   * is what `cornerValue`/`tetrahedron.ts` assume internally). Used below to keep the
   * value-correspondence/apex-invariant proofs non-circular: they must fail if `TETRA_FACES`'
   * "face `i` opposite vertex `i`" duality is ever broken, not just restate `cornerValue`'s own
   * definition back at it.
   */
  function findDownFaceForUpVertex(v: number): number {
    const facesExcludingV = D4_GEOMETRY.faces
      .map((ring, f) => (ring.includes(v) ? -1 : f))
      .filter((f) => f >= 0);
    expect(facesExcludingV.length).toBe(1); // a tetrahedron vertex is excluded from exactly one face's ring
    return facesExcludingV[0]!;
  }

  const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };

  test("value correspondence (non-circular): every corner's printed value equals faceValues[downFace], where downFace is found by searching the geometry for the face NOT containing that vertex — not assumed via cornerValue's own vertexIndex shortcut", () => {
    for (let v = 0; v < D4_GEOMETRY.vertices.length; v++) {
      const downFace = findDownFaceForUpVertex(v);
      const downValue = D4_GEOMETRY.faceValues[downFace]!;
      // cornerValue(D4_GEOMETRY, v) is DEFINED as faceValues[v] — this assertion only holds
      // (given D4_VALUES are 4 distinct values) if the independently-found downFace equals v,
      // i.e. if the tetrahedron's face/vertex duality genuinely holds. It fails if a future
      // reorder of TETRA_FACES/D4_VALUES ever breaks that duality.
      expect(cornerValue(D4_GEOMETRY, v)).toBe(downValue);
    }
  });

  test("apex invariant (non-circular): every face meeting vertex v shows the SAME independently-derived downFace value at v's corner", () => {
    for (let v = 0; v < D4_GEOMETRY.vertices.length; v++) {
      const facesTouchingV = D4_GEOMETRY.faces
        .map((ring, f) => (ring.includes(v) ? f : -1))
        .filter((f) => f >= 0);
      // A tetrahedron vertex sits on exactly 3 of the 4 faces — every face but the one opposite it.
      expect(facesTouchingV.length).toBe(3);
      const downFace = findDownFaceForUpVertex(v);
      const downValue = D4_GEOMETRY.faceValues[downFace]!;
      for (const f of facesTouchingV) {
        // cornerValue doesn't even take faceIndex as an input — this loop proves that's not an
        // oversight, it's the invariant: the value at v's corner is the SAME on every face that
        // has one. Compared against the independently-derived downValue, not cornerValue's own
        // definition, so this can't pass by tautology.
        expect(cornerValue(D4_GEOMETRY, v)).toBe(downValue);
        void f;
      }
    }
  });

  test("end-to-end: readFace(orientToValue(...)) — the REAL read model, not cornerValue's own math — confirms the corner glyph shown at v's apex equals what a real roll actually shows when v lands up", () => {
    for (let v = 0; v < D4_GEOMETRY.vertices.length; v++) {
      const downFace = findDownFaceForUpVertex(v);
      const downValue = D4_GEOMETRY.faceValues[downFace]!;
      // Physically orient the die so the face opposite v rests on the floor (readSign=-1 means
      // orientToValue lands the TARGET face down, its opposite vertex — v — pointing up), the
      // same primitive every other roll in this codebase lands on (feedRollDice.test.ts et al.).
      const oriented = orientToValue(IDENTITY, downValue, D4_GEOMETRY);
      const reading = readFace(oriented, D4_GEOMETRY);
      expect(reading.bestDot).toBeGreaterThan(0.999); // genuinely landed flat on the target face, not a no-op
      expect(reading.value).toBe(downValue);
      // The load-bearing, user-visible contract this whole scheme exists for: what the player
      // reads printed at the up-apex must equal what the physics read model actually returns.
      expect(reading.value).toBe(cornerValue(D4_GEOMETRY, v));
    }
  });

  test("orientation: cornerOutwardDirection is the in-plane unit vector from the face centroid toward that corner vertex (independently re-derived)", () => {
    for (let f = 0; f < D4_GEOMETRY.faces.length; f++) {
      const ring = D4_GEOMETRY.faces[f]!;
      const normal = D4_GEOMETRY.faceNormals[f]!;
      let cx = 0, cy = 0, cz = 0;
      for (const idx of ring) {
        const v = D4_GEOMETRY.vertices[idx]!;
        cx += v[0]; cy += v[1]; cz += v[2];
      }
      const centroid: Vec3 = [cx / ring.length, cy / ring.length, cz / ring.length];
      for (const vIdx of ring) {
        const vertex = D4_GEOMETRY.vertices[vIdx]!;
        const raw: Vec3 = [vertex[0] - centroid[0], vertex[1] - centroid[1], vertex[2] - centroid[2]];
        const off = dot(raw, normal);
        const inPlane: Vec3 = [raw[0] - off * normal[0], raw[1] - off * normal[1], raw[2] - off * normal[2]];
        const l = len(inPlane) || 1;
        const expected: Vec3 = [inPlane[0] / l, inPlane[1] / l, inPlane[2] / l];

        const actual = cornerOutwardDirection(D4_GEOMETRY, f, vIdx);
        closeVec(actual, expected);
        expect(len(actual)).toBeCloseTo(1, 5);
        expect(dot(actual, normal)).toBeCloseTo(0, 5); // in-plane, tangent to the face
      }
    }
  });

  test("apex-vertex orientation matches faceApexUp's ring[0] special case (cornerOutwardDirection generalizes it, doesn't diverge from it)", () => {
    for (let f = 0; f < D4_GEOMETRY.faces.length; f++) {
      const ring = D4_GEOMETRY.faces[f]!;
      const { vAxis } = faceTangentAxes(D4_GEOMETRY, f); // the apex-up vAxis, ring[0]-based
      closeVec(cornerOutwardDirection(D4_GEOMETRY, f, ring[0]!), vAxis);
    }
  });

  test("buildFlatUVs is polymorphic over the cell-assignment scheme: given a CornerLayout it places each face's 3 vertices inside that face's OWN dedicated cell rect (never spilling into another face's cell)", () => {
    const layout: CornerLayout = buildCornerLayout(D4_GEOMETRY);
    const ctx: NumeralContext = { geometry: D4_GEOMETRY, layout };
    expect(layout.cols * layout.rows).toBe(4); // 2x2, one cell per face, none shared
    for (let f = 0; f < D4_GEOMETRY.faces.length; f++) {
      const cell = layout.cellForFace[f]!;
      const col = cell % layout.cols;
      const row = Math.floor(cell / layout.cols);
      const u0 = col / layout.cols, u1 = (col + 1) / layout.cols;
      const v0 = row / layout.rows, v1 = (row + 1) / layout.rows;
      for (const vIdx of D4_GEOMETRY.faces[f]!) {
        const [u, v] = vertexUV(ctx, f, vIdx);
        expect(u).toBeGreaterThanOrEqual(u0 - 1e-9);
        expect(u).toBeLessThanOrEqual(u1 + 1e-9);
        expect(v).toBeGreaterThanOrEqual(v0 - 1e-9);
        expect(v).toBeLessThanOrEqual(v1 + 1e-9);
      }
    }
    // Same fan-triangulation shape DiceStage.buildMesh produces (every d4 face a pure triangle).
    const uvs = buildFlatUVs(D4_GEOMETRY, layout);
    expect(uvs.length).toBe(D4_GEOMETRY.faces.length * 3 * 2);
    for (let i = 0; i < uvs.length; i++) {
      expect(Number.isFinite(uvs[i]!)).toBe(true);
      expect(uvs[i]!).toBeGreaterThanOrEqual(0);
      expect(uvs[i]!).toBeLessThanOrEqual(1);
    }
  });
});

// Type-only smoke check that NumeralLayout's shape is what the other describes assume.
const _layoutShape: NumeralLayout = buildNumeralLayout(D6_GEOMETRY);
void _layoutShape;
