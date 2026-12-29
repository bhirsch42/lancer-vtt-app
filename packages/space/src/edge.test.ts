import { describe, expect, test } from "bun:test";
import { axial, neighbors } from "./coord";
import { hexSpace } from "./hexSpace";
import { edgeKey, parseEdgeKey } from "./edge";

const ORIGIN = axial(0, 0);

describe("edgeKey — the canonical shared-edge key (the fiddly bit)", () => {
  test("both orderings of a pair map to ONE key", () => {
    const a = axial(0, 0);
    const b = axial(1, 0);
    expect(edgeKey(hexSpace, a, b)).toBe(edgeKey(hexSpace, b, a));
  });

  test("every one of the 6 directions canonicalizes order-independently", () => {
    // For all 6 neighbours, (origin, n) and (n, origin) must collapse to one key,
    // and all 6 edges must be DISTINCT (a hex has 6 distinct edges).
    const keys = new Set<string>();
    for (const n of neighbors(ORIGIN)) {
      const k1 = edgeKey(hexSpace, ORIGIN, n);
      const k2 = edgeKey(hexSpace, n, ORIGIN);
      expect(k1).toBe(k2);
      keys.add(k1);
    }
    expect(keys.size).toBe(6);
  });

  test("distinct edges of the same cell get distinct keys", () => {
    const east = edgeKey(hexSpace, ORIGIN, axial(1, 0));
    const west = edgeKey(hexSpace, ORIGIN, axial(-1, 0));
    expect(east).not.toBe(west);
  });

  test("the same physical edge from two different cells is one key", () => {
    // The edge between (0,0) and (1,0): keyed identically whether you name it
    // (0,0)|(1,0) or (1,0)|(0,0).
    expect(edgeKey(hexSpace, axial(0, 0), axial(1, 0))).toBe(
      edgeKey(hexSpace, axial(1, 0), axial(0, 0)),
    );
  });

  test("a wall stored under (a,b) is found when queried as (b,a)", () => {
    const walls = new Set<string>();
    walls.add(edgeKey(hexSpace, axial(2, -1), axial(2, 0)));
    // Approached from the other side:
    expect(walls.has(edgeKey(hexSpace, axial(2, 0), axial(2, -1)))).toBe(true);
  });

  test("parseEdgeKey round-trips the two cell keys (canonical order)", () => {
    const k = edgeKey(hexSpace, axial(3, -1), axial(2, 0));
    const [ka, kb] = parseEdgeKey(k);
    // Both halves are valid cell keys, and re-joining them reproduces the key.
    expect(hexSpace.key(hexSpace.parse(ka))).toBe(ka);
    expect(hexSpace.key(hexSpace.parse(kb))).toBe(kb);
    expect(ka <= kb).toBe(true);
  });

  test("negative-coordinate cells canonicalize consistently", () => {
    const a = axial(-2, 3);
    const b = axial(-1, 3);
    expect(edgeKey(hexSpace, a, b)).toBe(edgeKey(hexSpace, b, a));
  });

  test("parseEdgeKey rejects a malformed key", () => {
    expect(() => parseEdgeKey("0,0")).toThrow();
  });
});
