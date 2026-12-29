import { describe, expect, test } from "bun:test";
import { axial, distance, equals, hexKey } from "./coord";
import { FLAT, POINTY, type Layout, corners, hexToPixel, layout, pixelToHex } from "./layout";
import { range } from "./range";

const POINTY_10: Layout = layout(POINTY, 10);
const FLAT_10: Layout = layout(FLAT, 10);

function approx(a: number, b: number, eps = 1e-9): boolean {
  return Math.abs(a - b) < eps;
}

describe("hexToPixel", () => {
  test("origin hex maps to the layout origin", () => {
    expect(hexToPixel(POINTY_10, axial(0, 0))).toEqual({ x: 0, y: 0 });
    expect(hexToPixel(layout(POINTY, 10, { x: 50, y: 50 }), axial(0, 0))).toEqual({ x: 50, y: 50 });
  });

  test("pointy-top neighbour spacing matches the orientation matrix", () => {
    // East neighbour (1,0): x = sqrt(3) * size, y = 0.
    const p = hexToPixel(POINTY_10, axial(1, 0));
    expect(approx(p.x, Math.sqrt(3) * 10)).toBe(true);
    expect(approx(p.y, 0)).toBe(true);
  });

  test("flat-top neighbour spacing matches the orientation matrix", () => {
    // (1,0): x = 1.5 * size, y = sqrt(3)/2 * size.
    const p = hexToPixel(FLAT_10, axial(1, 0));
    expect(approx(p.x, 1.5 * 10)).toBe(true);
    expect(approx(p.y, (Math.sqrt(3) / 2) * 10)).toBe(true);
  });
});

describe("pixelToHex round-trips hexToPixel", () => {
  for (const [name, l] of [
    ["pointy", POINTY_10],
    ["flat", FLAT_10],
  ] as const) {
    test(`${name}: every hex center recovers its hex`, () => {
      for (const h of range(axial(0, 0), 4)) {
        expect(equals(pixelToHex(l, hexToPixel(l, h)), h)).toBe(true);
      }
    });

    test(`${name}: a point near a center resolves to that hex`, () => {
      const h = axial(2, -1);
      const c = hexToPixel(l, h);
      // Nudge well inside the hex (size 10, so 2px is safely interior).
      expect(equals(pixelToHex(l, { x: c.x + 2, y: c.y - 2 }), h)).toBe(true);
    });
  }
});

describe("corners", () => {
  test("six corners, each one hex-radius from the center", () => {
    const h = axial(1, 1);
    const center = hexToPixel(POINTY_10, h);
    const cs = corners(POINTY_10, h);
    expect(cs).toHaveLength(6);
    for (const corner of cs) {
      const d = Math.hypot(corner.x - center.x, corner.y - center.y);
      expect(approx(d, 10, 1e-9)).toBe(true);
    }
  });

  test("adjacent hexes share an edge (two coincident corners)", () => {
    // Centers of (0,0) and its east neighbour (1,0) sit 1 apart; their corner
    // sets should share two points (the common edge).
    const a = corners(POINTY_10, axial(0, 0));
    const b = corners(POINTY_10, axial(1, 0));
    let shared = 0;
    for (const pa of a) {
      for (const pb of b) {
        if (approx(pa.x, pb.x, 1e-6) && approx(pa.y, pb.y, 1e-6)) shared++;
      }
    }
    expect(shared).toBe(2);
  });
});

describe("sanity: layout is consistent with grid distance", () => {
  test("pointy: farther hexes are farther in pixels", () => {
    const o = hexToPixel(POINTY_10, axial(0, 0));
    const near = hexToPixel(POINTY_10, axial(1, 0));
    const far = hexToPixel(POINTY_10, axial(3, 0));
    const dNear = Math.hypot(near.x - o.x, near.y - o.y);
    const dFar = Math.hypot(far.x - o.x, far.y - o.y);
    expect(dFar).toBeGreaterThan(dNear);
    expect(distance(axial(0, 0), axial(3, 0))).toBe(3);
    expect(hexKey(axial(3, 0))).toBe("3,0");
  });
});
