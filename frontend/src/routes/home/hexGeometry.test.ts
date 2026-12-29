/**
 * `hexGeometry` — the hex token's shape and trim layout, as numbers. The load-bearing claims: the
 * trim's outer bottom point lands on the footprint's bottom edge (so the trim never reaches the unit
 * below), adjacent trim bands meet on the corner's bisector, and an inside label's floor clears the
 * lower trim at both of its bottom corners.
 */
import { describe, expect, test } from "bun:test";
import { COS30, HEX, TRIM_OUTLINE, bandQuad, dashedHex, growHex, hexPoints, hexVertex, insideLabelFloor, peakAnchor, runSpans, tokenHex, tokenOverflow } from "./hexGeometry";

const CELL = 40;

describe("hexVertex / hexPoints", () => {
  test("pointy-top: vertex 0 is the top peak and 3 the bottom point; all six edges are r long", () => {
    expect(hexVertex(20, 10, HEX.top)).toEqual([20, 10]);
    const [bx, by] = hexVertex(20, 10, HEX.bottom);
    expect(bx).toBeCloseTo(20);
    expect(by).toBeCloseTo(30);
    const p = hexPoints(20, 20, 10);
    expect(p).toHaveLength(12);
    for (let k = 0; k < 6; k++) {
      const n = (k + 1) % 6;
      expect(Math.hypot(p[2 * n]! - p[2 * k]!, p[2 * n + 1]! - p[2 * k + 1]!)).toBeCloseTo(10);
    }
  });
});

describe("growHex", () => {
  test("moves every edge d along its normal: the apothem grows by exactly d", () => {
    expect(growHex(10, 3) * COS30 - 10 * COS30).toBeCloseTo(3);
    expect(growHex(10, -2) * COS30 - 10 * COS30).toBeCloseTo(-2);
  });
});

describe("bandQuad", () => {
  test("bands on adjacent edges share their corner edge, which lies on the corner's bisector", () => {
    const band = { rin: 10, rout: 13 };
    const a = bandQuad(20, band, { from: HEX.lowerLeft, to: HEX.bottom, t0: 0, t1: 1 });
    const b = bandQuad(20, band, { from: HEX.bottom, to: HEX.lowerRight, t0: 0, t1: 1 });
    // a's end (points 1 and 2) is b's start (points 0 and 3).
    expect(a[2]).toBeCloseTo(b[0]!);
    expect(a[3]).toBeCloseTo(b[1]!);
    expect(a[4]).toBeCloseTo(b[6]!);
    expect(a[5]).toBeCloseTo(b[7]!);
    // The bottom corner's bisector is the vertical through the centre.
    expect(a[2]).toBeCloseTo(20);
    expect(a[4]).toBeCloseTo(20);
  });

  test("t0..t1 cuts a partial band along the edge", () => {
    const q = bandQuad(20, { rin: 10, rout: 13 }, { from: HEX.lowerRight, to: HEX.upperRight, t0: 0, t1: 0.5 });
    const [x1, y1] = hexVertex(20, 10, HEX.lowerRight);
    const [x2, y2] = hexVertex(20, 10, HEX.upperRight);
    expect(q[2]).toBeCloseTo((x1 + x2) / 2);
    expect(q[3]).toBeCloseTo((y1 + y2) / 2);
  });
});

describe("runSpans", () => {
  const path = [HEX.lowerLeft, HEX.bottom, HEX.lowerRight];
  test("fills from the path's start across edges", () => {
    expect(runSpans(path, 0.75)).toEqual([
      { from: HEX.lowerLeft, to: HEX.bottom, t0: 0, t1: 1 },
      { from: HEX.bottom, to: HEX.lowerRight, t0: 0, t1: 0.5 },
    ]);
    expect(runSpans(path, 0.5)).toEqual([{ from: HEX.lowerLeft, to: HEX.bottom, t0: 0, t1: 1 }]);
  });

  test("nothing at 0 and the whole run at (or past) 1", () => {
    expect(runSpans(path, 0)).toEqual([]);
    expect(runSpans(path, 1.4)).toHaveLength(2);
  });
});

describe("dashedHex", () => {
  test("every dash lies on a hex edge, and the dashes cover dash/(dash+gap) of each edge or so", () => {
    const r = 16;
    const segs = dashedHex(20, r, { dash: 4, gap: 4 });
    let total = 0;
    for (const [x1, y1, x2, y2] of segs) {
      // On an edge: the midpoint's distance from the centre is between the apothem and r.
      const d = Math.hypot((x1 + x2) / 2 - 20, (y1 + y2) / 2 - 20);
      expect(d).toBeGreaterThanOrEqual(r * COS30 - 1e-9);
      expect(d).toBeLessThanOrEqual(r + 1e-9);
      total += Math.hypot(x2 - x1, y2 - y1);
    }
    expect(total / (6 * r)).toBeGreaterThan(0.45);
    expect(total / (6 * r)).toBeLessThan(0.65);
  });
});

describe("tokenHex", () => {
  test("the token overflows its footprint: Size 1 spans 1.2× the cell, Size 2+ 1.08× its footprint", () => {
    for (const [side, scale] of [[CELL, 1.2], [2 * CELL, 1.08], [3 * CELL, 1.08]] as const) {
      const h = tokenHex(side, CELL);
      const top = hexVertex(h.c, h.trimOut, HEX.top)[1];
      const bottom = hexVertex(h.c, h.trimOut, HEX.bottom)[1];
      expect(bottom - top).toBeCloseTo(side * scale);
      expect((top + bottom) / 2).toBeCloseTo(side / 2);
    }
    // A Size 1 hex overflows its cell by a tenth of it, top and bottom.
    expect(hexVertex(20, tokenHex(CELL, CELL).trimOut, HEX.bottom)[1]).toBeCloseTo(CELL * 1.1);
  });

  test("the trim scales with the token: Size 1 is 3 px thick and Size 2+ 3.78 px; the ring clears it by 0.8 px", () => {
    const small = tokenHex(CELL, CELL);
    const big = tokenHex(2 * CELL, CELL);
    expect((small.trimOut - small.trimIn) * COS30).toBeCloseTo(2.5 * 1.2);
    expect((big.trimOut - big.trimIn) * COS30).toBeCloseTo(3.5 * 1.08);
    expect((small.trimIn - small.ringOuter) * COS30).toBeCloseTo(0.8);
    // A half-size unit draws at a full cell, so it takes the Size 1 layout.
    expect(tokenHex(CELL, CELL)).toEqual(small);
  });
});

describe("peakAnchor / tokenOverflow", () => {
  test("the peak is the hex's top vertex, above the footprint's top edge", () => {
    const h = tokenHex(CELL, CELL);
    const [x, y] = hexVertex(h.c, h.trimOut, HEX.top);
    expect(peakAnchor(h)).toEqual({ x, y });
    expect(y).toBeLessThan(0);
  });

  test("the overflow covers the trim's outline past the footprint on each axis, and is never negative", () => {
    for (const side of [CELL, 2 * CELL, 3 * CELL]) {
      const h = tokenHex(side, CELL);
      const r = growHex(h.trimOut, TRIM_OUTLINE);
      const o = tokenOverflow(side, CELL);
      expect(o.y).toBeCloseTo(r - h.c);
      expect(o.x).toBeCloseTo(Math.max(0, r * COS30 - h.c));
      expect(o.x).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("insideLabelFloor", () => {
  test("a label's bottom corners at the floor sit on the lower trim's outline, never inside it", () => {
    const h = tokenHex(2 * CELL, CELL);
    const rin = growHex(h.trimIn, -TRIM_OUTLINE);
    const [llx, lly] = hexVertex(h.c, rin, HEX.lowerLeft);
    const [bx, by] = hexVertex(h.c, rin, HEX.bottom);
    for (const w of [20, 40, 66]) {
      const x = h.c - w / 2;
      const edgeY = lly + ((x - llx) / (bx - llx)) * (by - lly);
      expect(insideLabelFloor(h, w)).toBeCloseTo(edgeY);
    }
  });

  test("a wider label has to sit higher", () => {
    const h = tokenHex(3 * CELL, CELL);
    expect(insideLabelFloor(h, 66)).toBeLessThan(insideLabelFloor(h, 30));
  });
});
