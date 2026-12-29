import { describe, expect, test } from "bun:test";
import { type Hex, axial, distance, hexKey } from "./coord";
import { hexSpace } from "./hexSpace";
import { type Square, square, squareKey } from "./square";
import { squareSpace } from "./squareSpace";
import { edgeKey } from "./edge";
import {
  type MovementContext,
  type Placement,
  anchorPathTo,
  canMoveTo,
  footprintEndpointFits,
  footprintFits,
  moveCostTo,
  movePathCost,
  occupancyKeys,
  reachableAnchors,
} from "./movement";

const ORIGIN = axial(0, 0);
/** A generous hex-disk map so footprints near the origin aren't bounded out. */
const onDisk =
  (radius: number) =>
  (h: Hex): boolean =>
    distance(ORIGIN, h) <= radius;

function ctx(blocked: Set<string>, radius = 6): MovementContext<Hex> {
  return { blocked, inBounds: onDisk(radius) };
}

describe("occupancyKeys", () => {
  test("indexes every cell of every placement's footprint", () => {
    const placements: Placement<Hex>[] = [
      { id: "a", anchor: axial(0, 0), size: 1 }, // 1 cell
      { id: "b", anchor: axial(3, 0), size: 3 }, // 7 cells
    ];
    const keys = occupancyKeys(hexSpace, placements);
    // 1 + 7 cells, all distinct (the two footprints don't overlap).
    expect(keys.size).toBe(8);
    expect(keys.has(hexKey(axial(0, 0)))).toBe(true);
    expect(keys.has(hexKey(axial(3, 0)))).toBe(true);
  });

  test("excludes the named placement (the mover never blocks itself)", () => {
    const placements: Placement<Hex>[] = [
      { id: "self", anchor: axial(0, 0), size: 3 },
      { id: "other", anchor: axial(5, 0), size: 1 },
    ];
    const keys = occupancyKeys(hexSpace, placements, "self");
    expect(keys.size).toBe(1);
    expect(keys.has(hexKey(axial(5, 0)))).toBe(true);
    expect(keys.has(hexKey(axial(0, 0)))).toBe(false);
  });
});

describe("footprintFits", () => {
  test("a size-1 footprint fits an empty, in-bounds cell", () => {
    expect(footprintFits({ space: hexSpace, anchor: axial(0, 0), size: 1, blocked: new Set(), inBounds: onDisk(2) })).toBe(true);
  });

  test("rejects when any covered cell is blocked", () => {
    // Size 3 = 7 cells (radius-1 disk). Block one of its ring cells.
    const blocked = new Set([hexKey(axial(1, 0))]);
    expect(footprintFits({ space: hexSpace, anchor: axial(0, 0), size: 3, blocked: blocked, inBounds: onDisk(6) })).toBe(false);
  });

  test("rejects when any covered cell is off-map", () => {
    // Anchor near the edge so part of the size-3 footprint spills off a radius-1 map.
    expect(footprintFits({ space: hexSpace, anchor: axial(1, 0), size: 3, blocked: new Set(), inBounds: onDisk(1) })).toBe(false);
  });
});

describe("reachableAnchors", () => {
  test("start is always included at cost 0", () => {
    const reach = reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 3, ctx: ctx(new Set()) });
    expect(reach.get(hexKey(ORIGIN))?.cost).toBe(0);
  });

  test("a blocking token's footprint cells are not reachable anchors", () => {
    // Other token (size 1) sits at (1,0); the mover (size 1) can't anchor there.
    const blocked = occupancyKeys(hexSpace, [{ id: "x", anchor: axial(1, 0), size: 1 }], "self");
    const reach = reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 4, ctx: ctx(blocked) });
    expect(reach.has(hexKey(axial(1, 0)))).toBe(false);
    // But cells around it are still reachable.
    expect(reach.has(hexKey(axial(0, 1)))).toBe(true);
  });

  test("budget bounds the reach", () => {
    const near = reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 1, ctx: ctx(new Set()) });
    // Speed-1 size-1: the origin + its 6 neighbours = 7 cells.
    expect(near.size).toBe(7);
  });
});

describe("difficult terrain (moveCost) — the obstacles seam", () => {
  test("difficult terrain costs extra budget through the same enterCost seam", () => {
    // (1,0) is difficult (cost 2). Cost is charged on ENTRY, so reaching (2,0) is
    // (1,0)=2 + (2,0)=1 → total 3.
    const difficult = new Set([hexKey(axial(1, 0))]);
    const c: MovementContext<Hex> = {
      blocked: new Set(),
      inBounds: onDisk(6),
      moveCost: (h) => (difficult.has(hexKey(h)) ? 2 : 1),
    };
    // Budget 2 reaches (1,0) (cost 2) but not (2,0) (cost 3).
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(1, 0), size: 1, budget: 2, ctx: c })).toBe(true);
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 2, ctx: c })).toBe(false);
    // Budget 3 reaches (2,0).
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 3, ctx: c })).toBe(true);
  });

  test("the cheaper path around difficult terrain is taken", () => {
    // One difficult cell at (1,0), cost 5: the flood reaches its open neighbours at
    // budget 1 but not the difficult cell itself.
    const difficult = new Set([hexKey(axial(1, 0))]);
    const withDifficult: MovementContext<Hex> = {
      blocked: new Set(),
      inBounds: onDisk(6),
      moveCost: (h) => (difficult.has(hexKey(h)) ? 5 : 1),
    };
    // (1,0) itself is reachable only with budget >= 5.
    expect(reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 1, ctx: withDifficult }).has(hexKey(axial(1, 0)))).toBe(false);
    // but (0,1) (an open neighbour) is reachable at budget 1.
    expect(reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 1, ctx: withDifficult }).has(hexKey(axial(0, 1)))).toBe(true);
  });
});

describe("edge walls (blocksEdge) — the two-arg enterCost seam, Increment B", () => {
  /** A `blocksEdge(to, from)` that walls the given canonical edges. */
  function walls(...pairs: [Hex, Hex][]): (to: Hex, from: Hex) => boolean {
    const keys = new Set(pairs.map(([a, b]) => edgeKey(hexSpace, a, b)));
    return (to, from) => keys.has(edgeKey(hexSpace, to, from));
  }

  test("a wall on the A↔B edge makes the direct step impassable while others stay cheap", () => {
    // Wall (0,0)|(1,0). Stepping east into (1,0) from the origin is blocked, but
    // (1,0) is still reachable the long way around (via (0,1)→(1,0) etc.), and
    // every OTHER neighbour of the origin is reachable at cost 1.
    const ctx: MovementContext<Hex> = {
      blocked: new Set(),
      inBounds: onDisk(6),
      blocksEdge: walls([axial(0, 0), axial(1, 0)]),
    };
    // The direct east neighbour is NOT reachable at budget 1 (its only 1-step edge
    // is walled).
    expect(reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 1, ctx: ctx }).has(hexKey(axial(1, 0)))).toBe(false);
    // But other neighbours are.
    expect(reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 1, ctx: ctx }).has(hexKey(axial(0, 1)))).toBe(true);
    // And (1,0) is reachable the long way with enough budget (2 steps: (1,-1) or
    // (0,1) then in).
    expect(reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 2, ctx: ctx }).has(hexKey(axial(1, 0)))).toBe(true);
  });

  test("the wall is order-independent (canonical edge key)", () => {
    const ctx: MovementContext<Hex> = {
      blocked: new Set(),
      inBounds: onDisk(6),
      blocksEdge: walls([axial(1, 0), axial(0, 0)]), // reversed
    };
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(1, 0), size: 1, budget: 1, ctx: ctx })).toBe(false);
  });

  test("a wall blocks only its own edge, not the reverse-direction approach", () => {
    // Wall (0,0)|(1,0). You can't go (0,0)→(1,0), but (1,0)→(2,0) is unaffected, so
    // a token starting at (1,0) can still move east.
    const ctx: MovementContext<Hex> = {
      blocked: new Set(),
      inBounds: onDisk(6),
      blocksEdge: walls([axial(0, 0), axial(1, 0)]),
    };
    expect(canMoveTo({ space: hexSpace, from: axial(1, 0), dest: axial(2, 0), size: 1, budget: 1, ctx: ctx })).toBe(true);
  });
});

describe("canMoveTo", () => {
  const empty = ctx(new Set());

  test("a no-op move (dest === from) is always legal", () => {
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: ORIGIN, size: 1, budget: 0, ctx: empty })).toBe(true);
  });

  test("an in-budget, fitting destination is legal", () => {
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 4, ctx: empty })).toBe(true);
  });

  test("a destination beyond budget is illegal", () => {
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(5, 0), size: 1, budget: 3, ctx: empty })).toBe(false);
  });

  test("a destination whose footprint overlaps another token is illegal", () => {
    const blocked = occupancyKeys(hexSpace, [{ id: "x", anchor: axial(2, 0), size: 1 }], "self");
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 4, ctx: ctx(blocked) })).toBe(false);
  });

  test("a destination spilling off the map is illegal", () => {
    // radius-2 map; a size-3 footprint at (2,0) spills its ring off the edge.
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 3, budget: 6, ctx: ctx(new Set(), 2) })).toBe(false);
  });
});

// ── No-corner-squeeze (square diagonals) ─────────────────────────────────────────
describe("no-corner-squeeze on the square grid", () => {
  // A generous square bound so footprints aren't clipped by the map edge.
  const sqCtx = (blocked: Set<string>): MovementContext<Square> => ({
    blocked,
    inBounds: (p: Square) => p.x >= -2 && p.x <= 12 && p.y >= -2 && p.y <= 12,
  });
  // The reported layout: a 2×2 mover anchored at (4,4); 1×1 blockers diagonally off
  // its lower-right corner at (6,4) and (4,6) (the cells just past the mover's 2-wide
  // body). The dest (5,5) is the lone diagonal step that would slip the body past both.
  const MOVER = square(4, 4);
  const SQUEEZE = square(5, 5);
  const both = [
    { id: "b1", anchor: square(6, 4), size: 1 },
    { id: "b2", anchor: square(4, 6), size: 1 },
  ] as const;
  // Budget 2 keeps the only ≤2-step route to (5,5) the single blocked diagonal — going
  // around two point-blockers with a 2×2 body costs far more — so the assertion isolates
  // the corner rule, not budget exhaustion.
  const BUDGET = 2;

  test("a Size-2 mover cannot squeeze its 2×2 body through the 1-space diagonal gap", () => {
    const ctx = sqCtx(occupancyKeys(squareSpace, [...both]));
    expect(canMoveTo({ space: squareSpace, from: MOVER, dest: SQUEEZE, size: 2, budget: BUDGET, ctx })).toBe(false);
    // The reach overlay agrees (same rule): the squeezed-through anchor isn't reachable.
    const reach = reachableAnchors({ space: squareSpace, from: MOVER, size: 2, budget: BUDGET, ctx });
    expect(reach.has(squareKey(SQUEEZE))).toBe(false);
  });

  test("with only ONE diagonal blocker, the Size-2 mover MAY round the single corner", () => {
    // Drop b2 at (4,6): the (4,5) flank now fits → the diagonal is a legal single-corner round.
    const ctx = sqCtx(occupancyKeys(squareSpace, [both[0]]));
    expect(canMoveTo({ space: squareSpace, from: MOVER, dest: SQUEEZE, size: 2, budget: BUDGET, ctx })).toBe(true);
  });

  test("a Size-1 mover may round a single corner but not squeeze between two", () => {
    // Walls bracketing the (0,0)→(1,1) diagonal: one open ⇒ legal; both blocked ⇒ illegal.
    const oneWall = sqCtx(new Set([squareKey(square(1, 0))]));
    expect(canMoveTo({ space: squareSpace, from: square(0, 0), dest: square(1, 1), size: 1, budget: 2, ctx: oneWall })).toBe(true);
    const twoWalls = sqCtx(new Set([squareKey(square(1, 0)), squareKey(square(0, 1))]));
    expect(canMoveTo({ space: squareSpace, from: square(0, 0), dest: square(1, 1), size: 1, budget: 2, ctx: twoWalls })).toBe(false);
  });
});

// ── No-corner-CUT (square diagonals vs EDGE walls) ────────────────────────────────
// A wall sits on the *edge* between two cells, but a diagonal step's own edge key is a
// diagonal cell-pair `blocksEdge` never walls — so without the flank check a wall would
// gate only orthogonal steps and a unit could slip diagonally past (or out of) walls.
describe("no-corner-cut: square diagonals respect edge walls", () => {
  const sqInBounds = (p: Square) => p.x >= -2 && p.x <= 12 && p.y >= -2 && p.y <= 12;
  /** A `blocksEdge(to, from)` walling the given canonical square edges. */
  const walls = (...pairs: [Square, Square][]): ((to: Square, from: Square) => boolean) => {
    const keys = new Set(pairs.map(([a, b]) => edgeKey(squareSpace, a, b)));
    return (to, from) => keys.has(edgeKey(squareSpace, to, from));
  };
  const ctxOf = (blocksEdge: (to: Square, from: Square) => boolean): MovementContext<Square> => ({
    blocked: new Set(),
    inBounds: sqInBounds,
    blocksEdge,
  });

  test("a continuous straight wall blocks a diagonal crossing it", () => {
    // Vertical wall on x=0.5 spanning two rows: (0,0)|(1,0) and (0,1)|(1,1). The diagonal
    // (0,0)→(1,1) would cut straight through that line; both flanks ((1,0),(0,1)) are
    // sealed (each has a walled leg), so the cut is blocked. (1,1) is still reachable the
    // long way with budget.
    const ctx = ctxOf(walls([square(0, 0), square(1, 0)], [square(0, 1), square(1, 1)]));
    expect(canMoveTo({ space: squareSpace, from: square(0, 0), dest: square(1, 1), size: 1, budget: 1, ctx })).toBe(false);
    expect(reachableAnchors({ space: squareSpace, from: square(0, 0), size: 1, budget: 1, ctx }).has(squareKey(square(1, 1)))).toBe(false);
  });

  test("a single wall can still be rounded past its endpoint", () => {
    // Only the (0,0)|(1,0) edge is walled. The (0,1) flank is open on both legs, so the
    // diagonal (0,0)→(1,1) is a legal single-corner round.
    const ctx = ctxOf(walls([square(0, 0), square(1, 0)]));
    expect(canMoveTo({ space: squareSpace, from: square(0, 0), dest: square(1, 1), size: 1, budget: 1, ctx })).toBe(true);
  });

  test("a unit walled in on all four sides cannot escape diagonally", () => {
    // Box (5,5) with four orthogonal walls; the only steps left are the four diagonals,
    // and every diagonal's flanks are both sealed — so nothing is reachable but its own cell.
    const ctx = ctxOf(
      walls(
        [square(5, 5), square(6, 5)],
        [square(5, 5), square(4, 5)],
        [square(5, 5), square(5, 6)],
        [square(5, 5), square(5, 4)],
      ),
    );
    const reach = reachableAnchors({ space: squareSpace, from: square(5, 5), size: 1, budget: 6, ctx });
    expect([...reach.keys()]).toEqual([squareKey(square(5, 5))]);
  });

  // A Size > 1 body translates as a rigid block: every cell it covers crosses an edge on a
  // step, not just the anchor's. A wall on its *leading face* away from the anchor must
  // still block the step, or part of the body slips through the wall.
  test("a Size-2 body is blocked by a wall on its leading face (not the anchor edge)", () => {
    // 2×2 anchored at (0,0) covers (0,0),(0,1),(1,0),(1,1). Stepping east to anchor (1,0),
    // the cell (1,0) crosses (1,0)|(2,0) — wall it. The anchor's own edge (0,0)|(1,0) is
    // open, so only the per-cell check catches this. Budget 1 isolates the direct step (a
    // detour around the segment would need more budget).
    const ctx = ctxOf(walls([square(1, 0), square(2, 0)]));
    expect(canMoveTo({ space: squareSpace, from: square(0, 0), dest: square(1, 0), size: 2, budget: 1, ctx })).toBe(false);
    // The same single-segment wall is rounded with budget to spare — blocked is the crossing,
    // not the destination.
    expect(canMoveTo({ space: squareSpace, from: square(0, 0), dest: square(1, 0), size: 2, budget: 6, ctx })).toBe(true);
  });

  test("a Size-2 body's free moves are unaffected away from any wall", () => {
    const ctx = ctxOf(walls([square(1, 0), square(2, 0)]));
    expect(canMoveTo({ space: squareSpace, from: square(5, 5), dest: square(6, 5), size: 2, budget: 1, ctx })).toBe(true);
  });
});

describe("anchorPathTo", () => {
  const empty = ctx(new Set());

  test("a no-op move yields the single-cell path [from]", () => {
    expect(anchorPathTo({ space: hexSpace, from: ORIGIN, dest: ORIGIN, size: 1, budget: 0, ctx: empty })).toEqual([ORIGIN]);
  });

  test("an in-budget destination yields a contiguous, optimal-length anchor path", () => {
    const path = anchorPathTo({ space: hexSpace, from: ORIGIN, dest: axial(3, 0), size: 1, budget: 4, ctx: empty });
    expect(path).not.toBeNull();
    expect(path![0]).toEqual(ORIGIN); // starts at the origin
    expect(path![path!.length - 1]).toEqual(axial(3, 0)); // ends at the destination
    expect(path!.length).toBe(4); // origin + 3 steps (the shortest route)
    // Each hop is to an adjacent cell (a real, walkable trail — no teleports).
    for (let i = 1; i < path!.length; i++) expect(distance(path![i - 1]!, path![i]!)).toBe(1);
  });

  test("an out-of-budget destination yields null (same gate canMoveTo enforces)", () => {
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(5, 0), size: 1, budget: 3, ctx: empty })).toBe(false);
    expect(anchorPathTo({ space: hexSpace, from: ORIGIN, dest: axial(5, 0), size: 1, budget: 3, ctx: empty })).toBeNull();
  });

  test("the path detours around a blocking footprint", () => {
    // A blocker straight ahead at (2,0); the path to (3,0) must route around it.
    const blocked = occupancyKeys(hexSpace, [{ id: "x", anchor: axial(2, 0), size: 1 }], "self");
    const path = anchorPathTo({ space: hexSpace, from: ORIGIN, dest: axial(3, 0), size: 1, budget: 6, ctx: ctx(blocked) });
    expect(path).not.toBeNull();
    expect(path!.some((p) => hexKey(p) === hexKey(axial(2, 0)))).toBe(false); // never steps on the blocker
    expect(path![path!.length - 1]).toEqual(axial(3, 0));
  });
});

// ── noStop: traversable-but-not-stoppable ────────────────────────────────────────
// RAW p.62: a mover may pass THROUGH an ally/smaller-hostile's space, but may not
// END a movement there. `noStop` cells stay OUT of `footprintEnterCost`'s `fits`
// gate (the flood/A* still travel through them) and are
// filtered only at the wrapper layer: the map `reachableAnchors` returns, and
// (inherited automatically, since both read that map) `moveCostTo`/`canMoveTo`'s
// dest check and `anchorPathTo`'s gate.
describe("noStop — traversable but not stoppable", () => {
  const budgetCtx = (noStop: Set<string>, radius = 6): MovementContext<Hex> => ({
    blocked: new Set(),
    inBounds: onDisk(radius),
    noStop,
  });

  test("the flood reaches BEYOND a noStop cell it can't stop on, and the noStop anchor itself is absent", () => {
    // A single noStop occupant at (2,0), directly on the line from the origin.
    const noStop = new Set([hexKey(axial(2, 0))]);
    const reach = reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 5, ctx: budgetCtx(noStop) });
    // The noStop anchor itself never appears as a legal stop...
    expect(reach.has(hexKey(axial(2, 0)))).toBe(false);
    // ...but a cell beyond it is still reached, at the same cost as if noStop
    // were absent (traversal is free — noStop never scales `moveCost`).
    const beyond = reach.get(hexKey(axial(3, 0)));
    expect(beyond).toBeDefined();
    expect(beyond!.cost).toBe(3);
  });

  test("dest-on-noStop rejects via moveCostTo/canMoveTo", () => {
    const noStop = new Set([hexKey(axial(2, 0))]);
    const c = budgetCtx(noStop);
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 5, ctx: c })).toBe(false);
    expect(moveCostTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 5, ctx: c })).toBeNull();
    // The cell beyond is still a legal destination.
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(3, 0), size: 1, budget: 5, ctx: c })).toBe(true);
  });

  test("A* threads a noStop corridor: the path to a cell beyond steps THROUGH the noStop cell", () => {
    const noStop = new Set([hexKey(axial(2, 0))]);
    const path = anchorPathTo({ space: hexSpace, from: ORIGIN, dest: axial(3, 0), size: 1, budget: 5, ctx: budgetCtx(noStop) });
    expect(path).not.toBeNull();
    expect(path!.some((p) => hexKey(p) === hexKey(axial(2, 0)))).toBe(true); // the trail crosses it
    expect(path![path!.length - 1]).toEqual(axial(3, 0));
  });

  test("Size>1 footprints may overlap a noStop cell mid-path but not end overlapping it", () => {
    // Hex Size-2 footprints form a sliding 3-cell window; anchors (2,0) and (3,0)
    // both cover (3,-1) (confirmed: footprint(2,0)={2,0;3,-1;2,-1},
    // footprint(3,0)={3,0;4,-1;3,-1}), while (1,0) and (4,0) don't. So marking
    // (3,-1) noStop endpoint-blocks exactly the two anchors whose footprint
    // touches it, without blocking the corridor beyond.
    const noStop = new Set([hexKey(axial(3, -1))]);
    const reach = reachableAnchors({ space: hexSpace, from: axial(0, 0), size: 2, budget: 4, ctx: budgetCtx(noStop) });
    expect(reach.has(hexKey(axial(2, 0)))).toBe(false); // footprint touches (3,-1) — can't stop here
    expect(reach.has(hexKey(axial(3, 0)))).toBe(false); // same
    expect(reach.has(hexKey(axial(4, 0)))).toBe(true); // clean footprint, reached by passing through
    expect(reach.get(hexKey(axial(4, 0)))!.cost).toBe(4); // no traversal penalty
    // canMoveTo/anchorPathTo agree: the run past the noStop-touching anchors is legal.
    expect(canMoveTo({ space: hexSpace, from: axial(0, 0), dest: axial(4, 0), size: 2, budget: 4, ctx: budgetCtx(noStop) })).toBe(true);
    const path = anchorPathTo({ space: hexSpace, from: axial(0, 0), dest: axial(4, 0), size: 2, budget: 4, ctx: budgetCtx(noStop) });
    expect(path).not.toBeNull();
    expect(path![path!.length - 1]).toEqual(axial(4, 0));
  });

  test("noStop absent ⇒ identical results to before (field omitted vs. explicit empty set)", () => {
    // A mixed blocked scenario, run three ways: no `noStop` key at all, an
    // explicit empty `Set`, and (as a control) a real blocked cell to make sure
    // the comparison isn't vacuous.
    const blocked = occupancyKeys(hexSpace, [{ id: "x", anchor: axial(2, 0), size: 1 }], "self");
    const withoutField: MovementContext<Hex> = { blocked, inBounds: onDisk(6) };
    const withEmptySet: MovementContext<Hex> = { blocked, inBounds: onDisk(6), noStop: new Set() };

    const reachA = reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 4, ctx: withoutField });
    const reachB = reachableAnchors({ space: hexSpace, from: ORIGIN, size: 1, budget: 4, ctx: withEmptySet });
    expect([...reachA.keys()].sort()).toEqual([...reachB.keys()].sort());
    for (const [k, v] of reachA) expect(reachB.get(k)?.cost).toBe(v.cost);

    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(3, 0), size: 1, budget: 4, ctx: withoutField })).toBe(
      canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(3, 0), size: 1, budget: 4, ctx: withEmptySet }),
    );
    // The blocked cell itself is still rejected identically either way (the
    // control: this isn't just two empty scenarios agreeing trivially).
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 4, ctx: withoutField })).toBe(false);
    expect(canMoveTo({ space: hexSpace, from: ORIGIN, dest: axial(2, 0), size: 1, budget: 4, ctx: withEmptySet })).toBe(false);
  });
});

describe("footprintEndpointFits", () => {
  test("fits when the footprint is clear of both blocked and noStop", () => {
    expect(
      footprintEndpointFits({
        space: hexSpace,
        anchor: axial(0, 0),
        size: 1,
        blocked: new Set(),
        noStop: new Set([hexKey(axial(1, 0))]),
        inBounds: onDisk(6),
      }),
    ).toBe(true);
  });

  test("rejects when the footprint overlaps blocked", () => {
    expect(
      footprintEndpointFits({
        space: hexSpace,
        anchor: axial(0, 0),
        size: 1,
        blocked: new Set([hexKey(axial(0, 0))]),
        inBounds: onDisk(6),
      }),
    ).toBe(false);
  });

  test("rejects when the footprint overlaps noStop, even though blocked is clear", () => {
    expect(
      footprintEndpointFits({
        space: hexSpace,
        anchor: axial(0, 0),
        size: 1,
        blocked: new Set(),
        noStop: new Set([hexKey(axial(0, 0))]),
        inBounds: onDisk(6),
      }),
    ).toBe(false);
  });

  test("noStop omitted behaves exactly like footprintFits (blocked-only)", () => {
    const blocked = new Set([hexKey(axial(1, 0))]);
    expect(footprintEndpointFits({ space: hexSpace, anchor: axial(0, 0), size: 3, blocked, inBounds: onDisk(6) })).toBe(
      footprintFits({ space: hexSpace, anchor: axial(0, 0), size: 3, blocked, inBounds: onDisk(6) }),
    );
  });
});

// ── stopsAt: the terminal-edge seam wiring ───────────────────────────────────────
// The space package's third orthogonal seam component, alongside `blocked` (solid,
// never enterable) and `noStop` (enterable, never endpoint-legal): `stopsAt`'s
// anchor is enterable AND endpoint-legal, but never a thoroughfare — nothing
// beyond it is reached through it. This layer has no notion of engagement,
// hostiles, or Size — it's a pure `(from, to) => boolean` over anchors, wired
// straight through to `path.ts`'s generic flood/A* terminal-node handling (see
// `path.test.ts`'s `stopsAt` describe block for the core graph-search mechanics
// and the pinned flood-cost-order corner). These tests only prove the seam
// threads correctly at the footprint layer: `reachableAnchors`, `canMoveTo`,
// `moveCostTo`, and `anchorPathTo` all agree.
describe("stopsAt — terminal edges at the footprint-aware seam", () => {
  // Same walled single-file hallway as path.test.ts's stopsAt corridor, reused
  // here to prove the footprint wrapper (size 1, so anchors == raw hex cells)
  // relays `ctx.stopsAt` through unchanged.
  const CORRIDOR = [axial(0, 0), axial(1, 0), axial(2, 0), axial(3, 0), axial(4, 0)];
  const STOP = axial(2, 0);
  function corridorCtx(stopsAt?: (from: Hex, to: Hex) => boolean): MovementContext<Hex> {
    const corridorKeys = new Set(CORRIDOR.map(hexKey));
    const blocked = new Set<string>();
    for (const c of CORRIDOR) {
      for (const n of hexSpace.neighbors(c)) {
        if (!corridorKeys.has(hexKey(n))) blocked.add(hexKey(n));
      }
    }
    return { blocked, inBounds: onDisk(6), stopsAt };
  }
  const stopsAtMidpoint = (_from: Hex, to: Hex) => hexKey(to) === hexKey(STOP);

  test("the stop anchor joins reachableAnchors (enterable, endpoint-legal); nothing beyond it does", () => {
    const ctx = corridorCtx(stopsAtMidpoint);
    const reach = reachableAnchors({ space: hexSpace, from: axial(0, 0), size: 1, budget: 10, ctx });
    expect(reach.get(hexKey(STOP))?.cost).toBe(2);
    expect(reach.has(hexKey(axial(3, 0)))).toBe(false);
    expect(reach.has(hexKey(axial(4, 0)))).toBe(false);
  });

  test("canMoveTo/moveCostTo: the stop anchor is a legal dest, beyond it is unreachable", () => {
    const ctx = corridorCtx(stopsAtMidpoint);
    expect(canMoveTo({ space: hexSpace, from: axial(0, 0), dest: STOP, size: 1, budget: 10, ctx })).toBe(true);
    expect(moveCostTo({ space: hexSpace, from: axial(0, 0), dest: STOP, size: 1, budget: 10, ctx })).toBe(2);
    expect(canMoveTo({ space: hexSpace, from: axial(0, 0), dest: axial(3, 0), size: 1, budget: 10, ctx })).toBe(false);
    expect(moveCostTo({ space: hexSpace, from: axial(0, 0), dest: axial(3, 0), size: 1, budget: 10, ctx })).toBeNull();
  });

  test("anchorPathTo: succeeds to the stop anchor, null beyond it", () => {
    const ctx = corridorCtx(stopsAtMidpoint);
    const toStop = anchorPathTo({ space: hexSpace, from: axial(0, 0), dest: STOP, size: 1, budget: 10, ctx });
    expect(toStop).not.toBeNull();
    expect(toStop![toStop!.length - 1]).toEqual(STOP);
    expect(anchorPathTo({ space: hexSpace, from: axial(0, 0), dest: axial(3, 0), size: 1, budget: 10, ctx })).toBeNull();
  });

  test("stopsAt absent ⇒ identical results to before (field omitted vs. explicit no-op)", () => {
    const withoutField = corridorCtx(undefined);
    const withNoOp = corridorCtx(() => false);
    const reachA = reachableAnchors({ space: hexSpace, from: axial(0, 0), size: 1, budget: 10, ctx: withoutField });
    const reachB = reachableAnchors({ space: hexSpace, from: axial(0, 0), size: 1, budget: 10, ctx: withNoOp });
    expect([...reachA.keys()].sort()).toEqual([...reachB.keys()].sort());
    for (const [k, v] of reachA) expect(reachB.get(k)?.cost).toBe(v.cost);
    expect([...reachA.keys()].sort()).toEqual(CORRIDOR.map(hexKey).sort()); // the whole corridor, unstopped
  });

  test("stopsAt is orthogonal to blocked/noStop — composing all three touches only its own anchor", () => {
    // A noStop occupant sits ahead of the stop anchor; both filters apply where
    // they should, independently — the stop doesn't leak into noStop's endpoint
    // filtering, nor vice versa.
    const corridorKeys = new Set(CORRIDOR.map(hexKey));
    const blocked = new Set<string>();
    for (const c of CORRIDOR) {
      for (const n of hexSpace.neighbors(c)) {
        if (!corridorKeys.has(hexKey(n))) blocked.add(hexKey(n));
      }
    }
    const noStop = new Set([hexKey(axial(1, 0))]); // an ally on the way to the stop anchor
    const ctx: MovementContext<Hex> = { blocked, inBounds: onDisk(6), noStop, stopsAt: stopsAtMidpoint };
    const reach = reachableAnchors({ space: hexSpace, from: axial(0, 0), size: 1, budget: 10, ctx });
    // noStop still filters its own cell out of legal endpoints...
    expect(reach.has(hexKey(axial(1, 0)))).toBe(false);
    // ...while the stop anchor beyond it is still legal (traveled through the
    // noStop cell, which never scales cost or blocks passage)...
    expect(reach.get(hexKey(STOP))?.cost).toBe(2);
    // ...and nothing beyond the stop anchor is reached, exactly as without noStop.
    expect(reach.has(hexKey(axial(3, 0)))).toBe(false);
  });
});

describe("endpointOk — an endpoint rule beyond occupancy", () => {
  const sq = (refuse: Square): MovementContext<Square> => ({
    blocked: new Set(),
    inBounds: (p) => p.x >= 0 && p.y >= 0 && p.x < 8 && p.y < 8,
    endpointOk: (a) => squareKey(a) !== squareKey(refuse),
  });

  test("a refused anchor is traversable but not a destination, in the flood and on a chosen path", () => {
    const ctx = sq(square(2, 0));
    const reach = reachableAnchors({ space: squareSpace, from: square(0, 0), size: 1, budget: 4, ctx });
    expect(reach.has(squareKey(square(2, 0)))).toBe(false);
    expect(reach.has(squareKey(square(3, 0)))).toBe(true); // reached THROUGH the refused anchor's row.
    expect(reach.has(squareKey(square(0, 0)))).toBe(true); // standing still is always legal.
    const path = [square(0, 0), square(1, 0), square(2, 0)];
    expect(movePathCost({ space: squareSpace, path, size: 1, ctx })).toMatchObject({ ok: false, cause: "endpoint_occupied" });
    expect(movePathCost({ space: squareSpace, path: [...path, square(3, 0)], size: 1, ctx }).ok).toBe(true);
  });
});
