import { describe, expect, test } from "bun:test";
import {
  type Square,
  chebyshevDisk,
  diagonalFlanks,
  distance,
  footprint,
  line,
  neighbors,
  square,
  squareKey,
} from "./square";
import { squareSpace } from "./squareSpace";
import { aStar, reachable } from "./path";
import { runSpaceContract } from "./spaceContract";

const setOf = (cells: Square[]) => new Set(cells.map(squareKey));

// ── The SAME conformance kit hexSpace passed, on a second grid: `runSpaceContract`
// green here is the `Space<P>` seam holding for a non-hex grid.
describe("squareSpace — Space<Square> conformance", () => {
  runSpaceContract(
    squareSpace,
    {
      points: [
        square(0, 0),
        square(3, -1),
        square(-2, 5),
        square(1, 1),
        square(-3, -2),
        square(2, -3),
      ],
      linePairs: [
        [square(0, 0), square(3, -1)],
        [square(-2, 5), square(2, -3)],
        [square(0, 0), square(4, 4)], // pure diagonal
        [square(1, 1), square(1, 1)], // degenerate: line to self is [self]
      ],
    },
    "squareSpace",
  );
});

// ── Parity fixtures: the square primitives vs hand-computed values. The contract
// proves the LAWS hold; these pin the concrete Chebyshev/Bresenham/N×N answers so a
// regression that still satisfies the laws (e.g. a 4-neighbour distance) is caught.
describe("square primitives — parity vs hand-computed values", () => {
  test("distance is Chebyshev: max(|Δx|, |Δy|)", () => {
    expect(distance(square(0, 0), square(0, 0))).toBe(0);
    expect(distance(square(0, 0), square(3, -1))).toBe(3); // max(3,1)
    expect(distance(square(1, 1), square(-2, -3))).toBe(4); // max(3,4)
    expect(distance(square(2, 5), square(2, 5))).toBe(0);
    // a diagonal is one step, not two (the defining property vs Manhattan)
    expect(distance(square(0, 0), square(3, 3))).toBe(3);
  });

  test("neighbors are the 8 king-move cells", () => {
    expect(setOf(neighbors(square(0, 0)))).toEqual(
      setOf([
        square(1, 0),
        square(1, 1),
        square(0, 1),
        square(-1, 1),
        square(-1, 0),
        square(-1, -1),
        square(0, -1),
        square(1, -1),
      ]),
    );
    expect(neighbors(square(0, 0))).toHaveLength(8);
  });

  test("line is connected Bresenham of length distance+1", () => {
    // orthogonal
    expect(line(square(0, 0), square(3, 0))).toEqual([
      square(0, 0),
      square(1, 0),
      square(2, 0),
      square(3, 0),
    ]);
    // pure diagonal
    expect(line(square(0, 0), square(3, 3))).toEqual([
      square(0, 0),
      square(1, 1),
      square(2, 2),
      square(3, 3),
    ]);
    // shallow slope (dx=3, dy=1)
    expect(line(square(0, 0), square(3, 1))).toEqual([
      square(0, 0),
      square(1, 0),
      square(2, 1),
      square(3, 1),
    ]);
    // degenerate
    expect(line(square(2, 2), square(2, 2))).toEqual([square(2, 2)]);
  });

  test("chebyshevDisk is the (2r+1)² axis-aligned block", () => {
    expect(chebyshevDisk(square(0, 0), 0)).toEqual([square(0, 0)]);
    expect(chebyshevDisk(square(0, 0), 1)).toHaveLength(9); // 3×3
    expect(chebyshevDisk(square(0, 0), 2)).toHaveLength(25); // 5×5
    // every cell is within r; the corner is at Chebyshev r (not excluded)
    const disk = chebyshevDisk(square(5, 5), 2);
    for (const c of disk) expect(distance(square(5, 5), c)).toBeLessThanOrEqual(2);
    expect(setOf(disk).has(squareKey(square(7, 7)))).toBe(true); // corner, distance 2
  });

  test("footprint — odd sizes are centre-clean concentric blocks", () => {
    expect(footprint(square(0, 0), 1)).toEqual([square(0, 0)]);
    const s3 = footprint(square(0, 0), 3);
    expect(s3).toHaveLength(9); // 3×3
    // centred on the anchor: spans (-1..1, -1..1)
    const xs = s3.map((c) => c.x);
    const ys = s3.map((c) => c.y);
    expect(Math.min(...xs)).toBe(-1);
    expect(Math.max(...xs)).toBe(1);
    expect(Math.min(...ys)).toBe(-1);
    expect(Math.max(...ys)).toBe(1);
    // the anchor is the exact centre
    expect(setOf(s3).has(squareKey(square(0, 0)))).toBe(true);
  });

  test("footprint — even sizes are N×N blocks anchored at the min-corner", () => {
    const s2 = footprint(square(5, 5), 2);
    expect(setOf(s2)).toEqual(setOf([square(5, 5), square(6, 5), square(5, 6), square(6, 6)]));
    // the anchor is the min-corner (min-x AND min-y of the block)
    const xs2 = s2.map((c) => c.x);
    const ys2 = s2.map((c) => c.y);
    expect(Math.min(...xs2)).toBe(5);
    expect(Math.min(...ys2)).toBe(5);

    const s4 = footprint(square(1, 1), 4);
    expect(s4).toHaveLength(16); // 4×4
    expect(Math.min(...s4.map((c) => c.x))).toBe(1); // min-corner
    expect(Math.min(...s4.map((c) => c.y))).toBe(1);
    expect(Math.max(...s4.map((c) => c.x))).toBe(4); // 1..4
    expect(Math.max(...s4.map((c) => c.y))).toBe(4);
  });

  test("footprint — Size ½ collapses to a single cell (ceil)", () => {
    expect(footprint(square(3, 3), 0.5)).toEqual([square(3, 3)]);
  });
});

// ── The adapter delegates to the bare primitives (the impl's own contract, not
// the generic Space contract). Mirrors hexSpace.test.ts's delegation block.
describe("squareSpace — adapter delegates to the square primitives", () => {
  test("key / distance / neighbors / line match the bare functions", () => {
    const a = square(0, 0);
    const b = square(3, -1);
    expect(squareSpace.key(a)).toBe(squareKey(a));
    expect(squareSpace.distance(a, b)).toBe(distance(a, b));
    expect(setOf(squareSpace.neighbors(a))).toEqual(setOf(neighbors(a)));
    expect(squareSpace.line(a, b)).toEqual(line(a, b));
  });

  test("disk is a Region over chebyshevDisk(): cells() + contains()", () => {
    const center = square(1, 1);
    const region = squareSpace.disk(center, 2);
    expect(setOf(region.cells())).toEqual(setOf(chebyshevDisk(center, 2)));
    expect(region.contains(center)).toBe(true);
    expect(region.contains(square(3, 3))).toBe(true); // distance 2 (corner)
    expect(region.contains(square(4, 1))).toBe(false); // distance 3
  });

  test("footprint is a Region over the mixed-model footprint()", () => {
    const anchor = square(2, -3);
    const region = squareSpace.footprint(anchor, 4);
    expect(setOf(region.cells())).toEqual(setOf(footprint(anchor, 4)));
    expect(region.cells()).toHaveLength(16); // 4×4
    expect(region.contains(anchor)).toBe(true);
  });

  test("translate: vector add of the from→to displacement (decision 0006 slot, filled)", () => {
    // p=(2,-3), displaced by (3,-1)→(5,0) = a (2,1) shift.
    expect(squareSpace.translate(square(2, -3), square(3, -1), square(5, 0))).toEqual(square(4, -2));
    // Zero displacement is the identity.
    expect(squareSpace.translate(square(2, -3), square(0, 0), square(0, 0))).toEqual(square(2, -3));
  });
});

// ── Drive the UNMODIFIED generic aStar/reachable (path.ts) on squareSpace from the
// same code that runs on hexSpace. No square-specific pathfinding — the geometry is
// all the adapter supplies.
describe("generic aStar / reachable (UNMODIFIED path.ts) run on squareSpace", () => {
  const ORIGIN = square(0, 0);

  test("aStar finds an 8-connected shortest path (diagonals are one step)", () => {
    const goal = square(3, 3);
    const path = aStar({ space: squareSpace, start: ORIGIN, goal });
    expect(path).not.toBeNull();
    expect(squareSpace.equals(path![0]!, ORIGIN)).toBe(true);
    expect(squareSpace.equals(path![path!.length - 1]!, goal)).toBe(true);
    // Chebyshev: (3,3) is 3 diagonal steps away → 4 cells, NOT 7 (Manhattan).
    expect(path!.length).toBe(4);
  });

  test("aStar routes around a blocked wall via enterCost", () => {
    // wall at x=1 for y in {-1,0,1}; the diagonal at (1,1)/(1,-1) is open, so a
    // king can still slip past — assert it reaches the goal at finite length.
    const blocked = new Set([squareKey(square(1, -1)), squareKey(square(1, 0)), squareKey(square(1, 1))]);
    const path = aStar({
      space: squareSpace,
      start: ORIGIN,
      goal: square(2, 0),
      enterCost: (to) => (blocked.has(squareKey(to)) ? Infinity : 1),
    });
    expect(path).not.toBeNull();
    for (const c of path!) expect(blocked.has(squareKey(c))).toBe(false);
    expect(squareSpace.equals(path![path!.length - 1]!, square(2, 0))).toBe(true);
  });

  test("reachable floods the Chebyshev disk: budget B = (2B+1)² cells", () => {
    const reach = reachable({ space: squareSpace, start: ORIGIN, budget: 2 });
    // unobstructed king-move flood within budget 2 = the 5×5 block = 25 cells.
    expect(reach.size).toBe(25);
    expect(reach.has(squareKey(square(2, 2)))).toBe(true); // diagonal corner, cost 2
    expect(reach.has(squareKey(square(3, 0)))).toBe(false); // cost 3 > budget
    expect(reach.get(squareKey(square(2, 2)))!.cost).toBe(2); // one cost per diagonal step
  });
});

describe("diagonalFlanks", () => {
  test("a diagonal step has the two orthogonal flank cells that bracket it", () => {
    // (0,0) → (1,1) is flanked by (1,0) and (0,1).
    expect(setOf(diagonalFlanks(square(0, 0), square(1, 1)))).toEqual(setOf([square(1, 0), square(0, 1)]));
    // (2,2) → (1,3) [down-left] is flanked by (1,2) and (2,3).
    expect(setOf(diagonalFlanks(square(2, 2), square(1, 3)))).toEqual(setOf([square(1, 2), square(2, 3)]));
  });

  test("an orthogonal step cuts no corner → no flanks", () => {
    expect(diagonalFlanks(square(0, 0), square(1, 0))).toEqual([]); // east
    expect(diagonalFlanks(square(0, 0), square(0, -1))).toEqual([]); // north
  });

  test("a non-adjacent or zero step has no flanks", () => {
    expect(diagonalFlanks(square(0, 0), square(2, 2))).toEqual([]); // two away
    expect(diagonalFlanks(square(0, 0), square(0, 0))).toEqual([]); // self
  });
});
