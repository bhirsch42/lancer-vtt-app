import { describe, expect, test } from "bun:test";
import {
  add,
  axial,
  direction,
  distance,
  equals,
  hex,
  hexKey,
  length,
  line,
  neighbor,
  neighbors,
  round,
  scale,
  subtract,
} from "./coord";

describe("construction + invariant", () => {
  test("hex derives s from q,r when omitted", () => {
    expect(hex(1, 2)).toEqual({ q: 1, r: 2, s: -3 });
  });

  test("axial derives s", () => {
    expect(axial(-2, 5)).toEqual({ q: -2, r: 5, s: -3 });
  });

  test("explicit s that breaks q+r+s=0 throws", () => {
    expect(() => hex(1, 1, 1)).toThrow();
  });

  test("explicit consistent s is accepted", () => {
    expect(hex(1, -1, 0)).toEqual({ q: 1, r: -1, s: 0 });
  });

  test("hexKey ignores the redundant s", () => {
    expect(hexKey(hex(3, -1))).toBe("3,-1");
  });

  test("equals compares all three components", () => {
    expect(equals(axial(2, 3), hex(2, 3))).toBe(true);
    expect(equals(axial(2, 3), axial(2, 4))).toBe(false);
  });
});

describe("vector algebra", () => {
  test("add / subtract", () => {
    expect(add(axial(1, 2), axial(3, -1))).toEqual(axial(4, 1));
    expect(subtract(axial(4, 1), axial(3, -1))).toEqual(axial(1, 2));
  });

  test("scale", () => {
    expect(scale(axial(1, -2), 3)).toEqual(axial(3, -6));
  });
});

describe("neighbours + directions", () => {
  test("six distinct neighbours, each one step away", () => {
    const center = axial(0, 0);
    const ns = neighbors(center);
    expect(ns).toHaveLength(6);
    for (const n of ns) expect(distance(center, n)).toBe(1);
    const keys = new Set(ns.map(hexKey));
    expect(keys.size).toBe(6);
  });

  test("direction index wraps modulo 6 (including negatives)", () => {
    expect(direction(6)).toEqual(direction(0));
    expect(direction(-1)).toEqual(direction(5));
  });

  test("neighbor steps by the direction vector", () => {
    expect(neighbor(axial(0, 0), 0)).toEqual({ q: 1, r: 0, s: -1 });
  });
});

describe("distance + length", () => {
  test("length is steps from origin", () => {
    expect(length(axial(0, 0))).toBe(0);
    expect(length(axial(3, -3))).toBe(3);
    expect(length(axial(2, 1))).toBe(3);
  });

  test("distance is symmetric and matches hand counts", () => {
    const a = axial(0, 0);
    const b = axial(3, -1); // q=3,r=-1,s=-2 -> (3+1+2)/2 = 3
    expect(distance(a, b)).toBe(3);
    expect(distance(b, a)).toBe(3);
  });

  test("distance along a single axis", () => {
    expect(distance(axial(-2, 0), axial(2, 0))).toBe(4);
  });
});

describe("round", () => {
  test("snaps a fractional coord and repairs the invariant", () => {
    const h = round(0.4, -0.2, -0.2);
    expect(h.q + h.r + h.s).toBe(0);
    expect(h).toEqual({ q: 0, r: 0, s: 0 });
  });

  test("repairs the largest-drift component", () => {
    // q drifts most, so q is recomputed from r,s.
    const h = round(1.6, 0.1, -1.7);
    expect(h.q + h.r + h.s).toBe(0);
  });
});

describe("line", () => {
  test("a hex to itself is just that hex", () => {
    expect(line(axial(2, 2), axial(2, 2))).toEqual([axial(2, 2)]);
  });

  test("length is distance + 1 and endpoints are exact", () => {
    const a = axial(0, 0);
    const b = axial(4, -2); // distance 4
    const path = line(a, b);
    expect(path).toHaveLength(5);
    expect(path[0]).toEqual(a);
    expect(path[path.length - 1]).toEqual(b);
  });

  test("every consecutive pair on a line are neighbours", () => {
    const path = line(axial(0, 0), axial(3, 1));
    for (let i = 1; i < path.length; i++) {
      expect(distance(path[i - 1]!, path[i]!)).toBe(1);
    }
  });
});
