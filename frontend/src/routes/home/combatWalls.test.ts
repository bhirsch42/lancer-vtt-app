/**
 * Unit coverage for the wall-vertex graph + terminal/junction/corner classification.
 * Render-only geometry: these nodes cap free wall ends and dot junctions/corners for the
 * holo art direction — they carry no rule. The classification is load-bearing for the
 * *look*, so it's locked the way `combatCells.ts` is: build a real `EdgeMap` through the
 * domain's canonical edge keys, derive the nodes, and assert the degree/axis classification
 * by hand.
 *
 * Geometry crib (mirrors `edgeSegment` in `combatCells.ts`): a wall between a *horizontal*
 * cell pair (cells differ in x) is a VERTICAL segment at their shared column; a wall between
 * a *vertical* cell pair (cells differ in y) is a HORIZONTAL segment at their shared row.
 * Vertices are lattice corners in cell units.
 */
import { describe, expect, test } from "bun:test";
import { type EdgeMap, squareCell } from "@lancer-vtt/domain";
import { edgeKey, squareSpace } from "@lancer-vtt/space";
import { type WallNode, wallNodes } from "./combatWalls";

/** Build an `EdgeMap` of solid (movement-blocking) walls from `[ax,ay,bx,by]` cell pairs. */
function walls(...pairs: [number, number, number, number][]): EdgeMap {
  const edges: EdgeMap = {};
  for (const [ax, ay, bx, by] of pairs) {
    edges[edgeKey(squareSpace, squareCell(ax, ay), squareCell(bx, by))] = { blocksMovement: true };
  }
  return edges;
}

/** A stable, order-independent comparison key for a classified node. */
const nodeKey = (n: WallNode) => `${n.x},${n.y}:${n.kind}`;
const asSet = (nodes: WallNode[]) => new Set(nodes.map(nodeKey));

describe("wallNodes", () => {
  test("empty edge map → no nodes", () => {
    expect(wallNodes({})).toEqual([]);
  });

  test("a lone wall segment is two free terminals", () => {
    // cells (0,0)|(1,0) → vertical segment at column x=1, corners (1,0) and (1,1), each degree 1.
    expect(asSet(wallNodes(walls([0, 0, 1, 0])))).toEqual(new Set(["1,0:terminal", "1,1:terminal"]));
  });

  test("two collinear segments share a straight pass-through (no node there) — only the two ends cap", () => {
    // Stacked vertical walls: (0,0)|(1,0) → corners (1,0),(1,1); (0,1)|(1,1) → corners (1,1),(1,2).
    // The shared corner (1,1) is degree-2 collinear (both vertical) → pass-through, not drawn.
    expect(asSet(wallNodes(walls([0, 0, 1, 0], [0, 1, 1, 1])))).toEqual(
      new Set(["1,0:terminal", "1,2:terminal"]),
    );
  });

  test("an L turn classifies the shared vertex as a corner, the far ends as terminals", () => {
    // vertical wall (0,0)|(1,0) → corners (1,0),(1,1) [axis v]
    // horizontal wall (1,0)|(1,1) → corners (1,1),(2,1) [axis h]  (cells differ in y)
    expect(asSet(wallNodes(walls([0, 0, 1, 0], [1, 0, 1, 1])))).toEqual(
      new Set(["1,0:terminal", "1,1:corner", "2,1:terminal"]),
    );
  });

  test("three walls meeting at a point is a junction (degree ≥ 3)", () => {
    // two vertical walls + one horizontal wall all sharing corner (1,1).
    const nodes = asSet(wallNodes(walls([0, 0, 1, 0], [0, 1, 1, 1], [1, 0, 1, 1])));
    expect(nodes).toEqual(new Set(["1,1:junction", "1,0:terminal", "1,2:terminal", "2,1:terminal"]));
  });

  test("a closed box (room outline) is four corners, zero terminals", () => {
    // the four walls bounding cell (0,0): left, right, top, bottom.
    const box = walls([-1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1]);
    expect(asSet(wallNodes(box))).toEqual(
      new Set(["0,0:corner", "1,0:corner", "0,1:corner", "1,1:corner"]),
    );
  });

  test("sight-only edges count as walls; non-blocking edges are ignored", () => {
    const edges: EdgeMap = {
      [edgeKey(squareSpace, squareCell(0, 0), squareCell(1, 0))]: { blocksSight: true },
      [edgeKey(squareSpace, squareCell(0, 2), squareCell(1, 2))]: {}, // neither flag → not rendered, no nodes
    };
    expect(asSet(wallNodes(edges))).toEqual(new Set(["1,0:terminal", "1,1:terminal"]));
  });

  test("a non-orthogonal (corner-only) edge has no segment, so contributes no vertices", () => {
    const edges: EdgeMap = {
      [edgeKey(squareSpace, squareCell(0, 0), squareCell(1, 1))]: { blocksMovement: true },
    };
    expect(wallNodes(edges)).toEqual([]);
  });
});
