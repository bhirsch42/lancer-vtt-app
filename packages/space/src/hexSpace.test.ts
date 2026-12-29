import { describe, expect, test } from "bun:test";
import { type Hex, axial, distance, hexKey, line, neighbors } from "./coord";
import { footprint, range } from "./range";
import { hexSpace } from "./hexSpace";
import { runSpaceContract } from "./spaceContract";

const setOf = (cells: Hex[]) => new Set(cells.map(hexKey));

// The grid-agnostic Space<Hex> laws — driven by the shared conformance kit.
// Every grid impl proves itself the same way.
describe("hexSpace — Space<Hex> conformance", () => {
  runSpaceContract(
    hexSpace,
    {
      points: [
        axial(0, 0),
        axial(3, -1),
        axial(-2, 5),
        axial(1, 1),
        axial(-3, -2),
        axial(2, -3),
      ],
      linePairs: [
        [axial(0, 0), axial(3, -1)],
        [axial(-2, 5), axial(2, -3)],
        [axial(1, 1), axial(1, 1)], // degenerate: line to self is [self]
      ],
    },
    "hexSpace",
  );
});

// Hex-specific behavior: the adapter must delegate to the bare hex primitives
// (this is the impl's contract, not the generic Space contract above).
describe("hexSpace — adapter delegates to the hex primitives", () => {
  test("key matches hexKey", () => {
    for (const h of [axial(0, 0), axial(3, -1), axial(-2, 5)]) {
      expect(hexSpace.key(h)).toBe(hexKey(h));
    }
  });

  test("distance / neighbors / line match the bare functions", () => {
    const a = axial(0, 0);
    const b = axial(3, -1);
    expect(hexSpace.distance(a, b)).toBe(distance(a, b));
    expect(setOf(hexSpace.neighbors(a))).toEqual(setOf(neighbors(a)));
    expect(hexSpace.line(a, b)).toEqual(line(a, b));
  });

  test("disk is a Region over range(): cells() + contains()", () => {
    const center = axial(1, 1);
    const region = hexSpace.disk(center, 2);
    expect(setOf(region.cells())).toEqual(setOf(range(center, 2)));
    expect(region.contains(center)).toBe(true);
    expect(region.contains(axial(1, 3))).toBe(true); // distance 2
    expect(region.contains(axial(1, 4))).toBe(false); // distance 3
  });

  test("footprint is a Region over the tick-tock footprint()", () => {
    const anchor = axial(2, -3);
    const region = hexSpace.footprint(anchor, 4);
    expect(setOf(region.cells())).toEqual(setOf(footprint(anchor, 4)));
    expect(region.cells()).toHaveLength(12);
    expect(region.contains(anchor)).toBe(true);
  });

  test("translate: axial add of the from→to displacement (decision 0006 slot, filled)", () => {
    // p=(2,-3), displaced by (3,-1)→(5,0) = a (2,1) axial shift.
    expect(hexSpace.translate(axial(2, -3), axial(3, -1), axial(5, 0))).toEqual(axial(4, -2));
    // Zero displacement is the identity.
    expect(hexSpace.translate(axial(2, -3), axial(0, 0), axial(0, 0))).toEqual(axial(2, -3));
  });
});
