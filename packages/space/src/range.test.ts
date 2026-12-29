import { describe, expect, test } from "bun:test";
import { axial, distance, hexKey } from "./coord";
import { footprint, range, ring, spiral, within } from "./range";

describe("range", () => {
  test("radius 0 is just the center", () => {
    expect(range(axial(0, 0), 0)).toEqual([axial(0, 0)]);
  });

  test("size is the centered hexagonal number 3n(n+1)+1", () => {
    expect(range(axial(0, 0), 1)).toHaveLength(7);
    expect(range(axial(0, 0), 2)).toHaveLength(19);
    expect(range(axial(5, -3), 3)).toHaveLength(37);
  });

  test("every hex is within n of the center", () => {
    const center = axial(2, 2);
    for (const h of range(center, 3)) expect(distance(center, h)).toBeLessThanOrEqual(3);
  });

  test("all hexes are distinct", () => {
    const hexes = range(axial(0, 0), 4);
    expect(new Set(hexes.map(hexKey)).size).toBe(hexes.length);
  });
});

describe("ring", () => {
  test("negative radius is empty, zero is the center", () => {
    expect(ring(axial(0, 0), -1)).toEqual([]);
    expect(ring(axial(0, 0), 0)).toEqual([axial(0, 0)]);
  });

  test("radius k has 6k hexes, all exactly k away", () => {
    const center = axial(-1, 4);
    for (const k of [1, 2, 3]) {
      const r = ring(center, k);
      expect(r).toHaveLength(6 * k);
      for (const h of r) expect(distance(center, h)).toBe(k);
    }
  });
});

describe("spiral", () => {
  test("equals the union of rings 0..radius, center first", () => {
    const center = axial(0, 0);
    const sp = spiral(center, 2);
    expect(sp).toHaveLength(1 + 6 + 12);
    expect(sp[0]).toEqual(center);
    // Same set as range(center, 2).
    expect(new Set(sp.map(hexKey))).toEqual(new Set(range(center, 2).map(hexKey)));
  });
});

describe("within", () => {
  test("inclusive boundary", () => {
    const c = axial(0, 0);
    expect(within(c, axial(2, 0), 2)).toBe(true);
    expect(within(c, axial(3, 0), 2)).toBe(false);
  });
});

describe("footprint (Lancer Size → tick-tock growth)", () => {
  const anchor = axial(2, -3);

  test("counts follow the tick-tock sequence 1,3,7,12,19,27,37", () => {
    const counts = [1, 2, 3, 4, 5, 6, 7].map((s) => footprint(anchor, s).length);
    expect(counts).toEqual([1, 3, 7, 12, 19, 27, 37]);
  });

  test("Size ½ collapses to a single hex (the anchor)", () => {
    expect(footprint(anchor, 0.5)).toEqual([anchor]);
  });

  test("odd sizes are exact concentric disks (size 2k+1 → radius k)", () => {
    for (const [size, k] of [
      [1, 0],
      [3, 1],
      [5, 2],
      [7, 3],
    ] as const) {
      expect(new Set(footprint(anchor, size).map(hexKey))).toEqual(
        new Set(range(anchor, k).map(hexKey)),
      );
    }
  });

  test("Size 2 is a triad: anchor + two mutually-adjacent neighbours", () => {
    const fp = footprint(anchor, 2);
    expect(fp).toHaveLength(3);
    expect(fp.some((h) => hexKey(h) === hexKey(anchor))).toBe(true);
    // all three pairwise adjacent (a solid triangle, not a bent line)
    for (const a of fp) for (const b of fp) if (a !== b) expect(distance(a, b)).toBe(1);
  });

  test("growth is monotonic — footprint(s) ⊆ footprint(s+1)", () => {
    for (let s = 1; s <= 6; s++) {
      const small = new Set(footprint(anchor, s).map(hexKey));
      const big = new Set(footprint(anchor, s + 1).map(hexKey));
      for (const k of small) expect(big.has(k)).toBe(true);
    }
  });

  test("the anchor is always occupied", () => {
    for (const size of [0.5, 1, 2, 3, 4, 5]) {
      expect(footprint(anchor, size).some((h) => hexKey(h) === hexKey(anchor))).toBe(true);
    }
  });
});
