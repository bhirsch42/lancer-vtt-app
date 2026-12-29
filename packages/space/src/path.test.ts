import { describe, expect, test } from "bun:test";
import { type Hex, axial, distance, equals, hexKey, neighbors } from "./coord";
import { hexSpace } from "./hexSpace";
import { square, squareKey } from "./square";
import { squareSpace } from "./squareSpace";
import { type EnterCost, aStar, reachable } from "./path";

/** Block a fixed set of hexes (by key); everything else costs 1 to enter. */
function blocker(...blocked: Hex[]): EnterCost<Hex> {
  const set = new Set(blocked.map(hexKey));
  return (to) => (set.has(hexKey(to)) ? Infinity : 1);
}

describe("aStar", () => {
  test("start === goal is a single-hex path", () => {
    const p = aStar({ space: hexSpace, start: axial(2, 2), goal: axial(2, 2) });
    expect(p).toEqual([axial(2, 2)]);
  });

  test("open grid: path length is distance + 1 and is contiguous", () => {
    const start = axial(0, 0);
    const goal = axial(4, -2); // distance 4
    const p = aStar({ space: hexSpace, start, goal });
    expect(p).not.toBeNull();
    expect(p!).toHaveLength(distance(start, goal) + 1);
    expect(p![0]).toEqual(start);
    expect(p![p!.length - 1]).toEqual(goal);
    for (let i = 1; i < p!.length; i++) {
      expect(distance(p![i - 1]!, p![i]!)).toBe(1);
    }
  });

  test("routes around a blocker without entering it", () => {
    const start = axial(0, 0);
    const goal = axial(2, 0);
    // Block the direct stepping stone at (1,0).
    const p = aStar({ space: hexSpace, start, goal, enterCost: blocker(axial(1, 0)) });
    expect(p).not.toBeNull();
    expect(p!.some((h) => equals(h, axial(1, 0)))).toBe(false);
    // Detour costs one extra step than the straight-line distance-2.
    expect(p!).toHaveLength(4);
  });

  test("fully walled-off goal is unreachable", () => {
    const start = axial(0, 0);
    const goal = axial(2, 0);
    // A bounded arena: only hexes within distance 4 of start are passable
    // (off-map = impassable, as a real finite map), AND the goal's six
    // neighbours are walled — so the goal is enclosed and unreachable, and
    // the search stays finite.
    const walled = new Set(
      [
        axial(3, 0),
        axial(3, -1),
        axial(2, -1),
        axial(1, 0),
        axial(1, 1),
        axial(2, 1),
      ].map(hexKey),
    );
    const enterCost: EnterCost<Hex> = (to) =>
      distance(start, to) > 4 || walled.has(hexKey(to)) ? Infinity : 1;
    expect(aStar({ space: hexSpace, start, goal, enterCost })).toBeNull();
  });

  test("prefers the cheaper route when terrain costs differ", () => {
    // A 'wall' of difficult terrain (cost 5) at q=1 for r in [-1..1];
    // going around (cost 1 each) should be chosen over plowing through.
    const pricey = new Set([hexKey(axial(1, 0)), hexKey(axial(1, -1)), hexKey(axial(1, 1))]);
    const enterCost: EnterCost<Hex> = (to) => (pricey.has(hexKey(to)) ? 5 : 1);
    const p = aStar({ space: hexSpace, start: axial(0, 0), goal: axial(2, 0), enterCost });
    expect(p).not.toBeNull();
    // The optimal detour never steps on a pricey hex.
    expect(p!.some((h) => pricey.has(hexKey(h)))).toBe(false);
  });

  test("tieBreak picks among equal-cost routes without changing optimality", () => {
    // (0,0) → (3,0) on the square grid: a straight east run and a diagonal zag (e.g. via (1,1))
    // both cost 3 (Chebyshev — diagonals are 1 step). The orthogonal-preferring tiebreak (penalize
    // diagonal steps) keeps the path on row 0.
    const isDiagonal = (to: { x: number; y: number }, from: { x: number; y: number }) =>
      to.x !== from.x && to.y !== from.y ? 1 : 0;
    const p = aStar({ space: squareSpace, start: square(0, 0), goal: square(3, 0), tieBreak: isDiagonal });
    expect(p).not.toBeNull();
    expect(p!).toHaveLength(4); // still the optimal length (3 steps)
    expect(p!.map(squareKey)).toEqual([0, 1, 2, 3].map((x) => squareKey(square(x, 0))));
    // Without the tiebreak the cost/length is identical — the bias only chooses *which* equal route.
    const unbiased = aStar({ space: squareSpace, start: square(0, 0), goal: square(3, 0) });
    expect(unbiased!).toHaveLength(4);
  });
});

describe("reachable", () => {
  test("budget 0 yields only the start", () => {
    const r = reachable({ space: hexSpace, start: axial(0, 0), budget: 0 });
    expect(r.size).toBe(1);
    expect(r.get(hexKey(axial(0, 0)))!.cost).toBe(0);
  });

  test("open grid budget n equals the range-n disk", () => {
    const r = reachable({ space: hexSpace, start: axial(0, 0), budget: 2 });
    // centered hexagonal number for n=2
    expect(r.size).toBe(19);
    expect(r.get(hexKey(axial(2, 0)))!.cost).toBe(2);
  });

  test("records the cheapest arrival cost, not the first found", () => {
    // (1,0) — the only 2-step stepping stone to (2,0) — is difficult (cost 3).
    // The direct route (1,0)→(2,0) costs 3+1=4; the 3-step detour
    // (1,-1)→(2,-1)→(2,0) costs 1+1+1=3. Dijkstra must record the cheaper 3.
    const enterCost: EnterCost<Hex> = (to) => (hexKey(to) === hexKey(axial(1, 0)) ? 3 : 1);
    const r = reachable({ space: hexSpace, start: axial(0, 0), budget: 4, enterCost });
    expect(r.get(hexKey(axial(2, 0)))!.cost).toBe(3);
  });

  test("blocked hexes never appear", () => {
    const r = reachable({ space: hexSpace, start: axial(0, 0), budget: 3, enterCost: blocker(axial(1, 0)) });
    expect(r.has(hexKey(axial(1, 0)))).toBe(false);
  });
});

// ── stopsAt: terminal edges ──────────────────────────────────────────────────────
// A `stopsAt(from, to)` edge is enterable (joins the result / can be a goal) but
// never a thoroughfare — nothing is reached BY WAY OF the cell it lands on. This
// is the generic graph-search shape behind Lancer's engagement mid-move stop;
// `path.ts` itself has no notion of engagement, only that some edges terminate a
// search branch. See `PathOptions.stopsAt`'s doc comment for the corner cases.
describe("stopsAt — terminal edges (generic graph-search primitive)", () => {
  // A strict single-file hallway: five hexes in a line, walled on both sides (every
  // neighbour of a corridor cell that ISN'T itself a corridor cell is impassable).
  // This guarantees the corridor is the ONLY route end to end — no detour exists —
  // so "nothing beyond the stop" is provable outright, not just "costs more."
  const CORRIDOR = [axial(0, 0), axial(1, 0), axial(2, 0), axial(3, 0), axial(4, 0)];
  const STOP = axial(2, 0); // the third cell — the corridor's midpoint
  function corridorEnterCost(): EnterCost<Hex> {
    const corridorKeys = new Set(CORRIDOR.map(hexKey));
    const blocked = new Set<string>();
    for (const c of CORRIDOR) {
      for (const n of neighbors(c)) {
        if (!corridorKeys.has(hexKey(n))) blocked.add(hexKey(n));
      }
    }
    return (to) => (blocked.has(hexKey(to)) ? Infinity : 1);
  }
  /** Stops entering STOP from anywhere — deterministic regardless of flood order. */
  const stopsAtCorridorMidpoint = (_from: Hex, to: Hex) => hexKey(to) === hexKey(STOP);

  test("the flood marks a stop-entered anchor terminal and paints nothing beyond it", () => {
    const r = reachable({ space: hexSpace, start: axial(0, 0), budget: 10, enterCost: corridorEnterCost(), stopsAt: stopsAtCorridorMidpoint });
    // The stop anchor itself is enterable and endpoint-legal, at its ordinary cost.
    expect(r.get(hexKey(STOP))?.cost).toBe(2);
    // Nothing past it is reached — the corridor is walled, so there is no detour;
    // the ONLY way to (3,0)/(4,0) is through the terminal anchor, and that's cut.
    expect(r.has(hexKey(axial(3, 0)))).toBe(false);
    expect(r.has(hexKey(axial(4, 0)))).toBe(false);
    expect([...r.keys()].sort()).toEqual([axial(0, 0), axial(1, 0), STOP].map(hexKey).sort());
    // Control: absent `stopsAt`, the whole corridor is reachable (same map, same budget).
    const baseline = reachable({ space: hexSpace, start: axial(0, 0), budget: 10, enterCost: corridorEnterCost() });
    expect([...baseline.keys()].sort()).toEqual(CORRIDOR.map(hexKey).sort());
  });

  test("a corridor whose only route threads a stop anchor dead-ends there", () => {
    // Same corridor; from the FAR end, the only way home also threads the stop
    // anchor — the dead-end reads identically regardless of approach direction.
    const r = reachable({ space: hexSpace, start: axial(4, 0), budget: 10, enterCost: corridorEnterCost(), stopsAt: stopsAtCorridorMidpoint });
    expect(r.has(hexKey(STOP))).toBe(true);
    expect(r.has(hexKey(axial(1, 0)))).toBe(false);
    expect(r.has(hexKey(axial(0, 0)))).toBe(false);
  });

  test("stopsAt absent (or a no-op) ⇒ identical results to before", () => {
    const enterCost = corridorEnterCost();
    const withoutField = reachable({ space: hexSpace, start: axial(0, 0), budget: 10, enterCost });
    const withNoOpPredicate = reachable({ space: hexSpace, start: axial(0, 0), budget: 10, enterCost, stopsAt: () => false });
    expect([...withoutField.keys()].sort()).toEqual([...withNoOpPredicate.keys()].sort());
    for (const [k, v] of withoutField) expect(withNoOpPredicate.get(k)?.cost).toBe(v.cost);

    const pathWithoutField = aStar({ space: hexSpace, start: axial(0, 0), goal: axial(4, 0), enterCost });
    const pathWithNoOp = aStar({ space: hexSpace, start: axial(0, 0), goal: axial(4, 0), enterCost, stopsAt: () => false });
    expect(pathWithNoOp).toEqual(pathWithoutField);
  });

  test("aStar reaches the stop anchor; beyond it returns null", () => {
    const enterCost = corridorEnterCost();
    const toStop = aStar({ space: hexSpace, start: axial(0, 0), goal: STOP, enterCost, stopsAt: stopsAtCorridorMidpoint });
    expect(toStop).not.toBeNull();
    expect(toStop![toStop!.length - 1]).toEqual(STOP);

    const beyond = aStar({ space: hexSpace, start: axial(0, 0), goal: axial(3, 0), enterCost, stopsAt: stopsAtCorridorMidpoint });
    expect(beyond).toBeNull();
  });

  // ── The flood-cost-order corner (decided behavior, not an accident) ────────────
  // A "diamond": two equal-cost 2-step routes from the origin converge on T — one
  // via A=(1,0), one via B=(0,1) — with a tail cell U beyond T reachable ONLY
  // through T (every other cell is walled off). Marking ONE arm's edge into T as
  // stopping does not deterministically make T terminal: `reachable`'s Dijkstra
  // relaxes a tie only on the FIRST edge that reaches a cell at its cheapest cost
  // (equal-cost arrivals after that are no-ops) — and hex `neighbors()` visits
  // DIRECTIONS in a fixed order where (1,0) (A's direction, index 0) is discovered
  // before (0,1) (B's direction, index 5) whenever both are direct neighbours of
  // the same predecessor. So **A's edge always wins the tie into T** in this
  // geometry: marking A→T stopping cuts U off; marking B→T (only) stopping does
  // NOT, because A's non-stopping relaxation of T already won by the time B's
  // (tied, and therefore ignored) relaxation is considered. This is the pinned,
  // decided resolution for this corner — not something to "fix" into a two-state
  // flood without a fresh decision.
  describe("the flood-cost-order corner", () => {
    const ORIGIN = axial(0, 0);
    const A = axial(1, 0);
    const B = axial(0, 1);
    const T = axial(1, 1); // adjacent to both A and B — confirmed by the fixture-sanity test below
    const U = axial(2, 1); // a real neighbour of T, reachable ONLY by way of T here

    function diamondEnterCost(): EnterCost<Hex> {
      const allowed = new Set([ORIGIN, A, B, T, U].map(hexKey));
      return (to) => (allowed.has(hexKey(to)) ? 1 : Infinity);
    }

    test("fixture sanity: T is adjacent to both A and B, and U is a real neighbour of T", () => {
      expect(distance(A, T)).toBe(1);
      expect(distance(B, T)).toBe(1);
      expect(neighbors(T).some((h) => equals(h, U))).toBe(true);
    });

    test("marking A's edge into T stopping cuts off U (A's edge wins the flood-order tie)", () => {
      const stopsAt = (from: Hex, to: Hex) => equals(from, A) && equals(to, T);
      const r = reachable({ space: hexSpace, start: ORIGIN, budget: 3, enterCost: diamondEnterCost(), stopsAt });
      expect(r.get(hexKey(T))?.cost).toBe(2); // T itself stays reachable, endpoint-legal
      expect(r.has(hexKey(U))).toBe(false); // but nothing beyond it is
    });

    test("marking only B's edge into T stopping does NOT cut off U (A's non-stopping edge already won)", () => {
      const stopsAt = (from: Hex, to: Hex) => equals(from, B) && equals(to, T);
      const r = reachable({ space: hexSpace, start: ORIGIN, budget: 3, enterCost: diamondEnterCost(), stopsAt });
      expect(r.get(hexKey(T))?.cost).toBe(2);
      expect(r.has(hexKey(U))).toBe(true); // A's edge (non-stopping) recorded the arrival first
      expect(r.get(hexKey(U))?.cost).toBe(3);
    });

    test("marking BOTH edges into T stopping cuts off U regardless of which wins", () => {
      const stopsAt = (_from: Hex, to: Hex) => equals(to, T);
      const r = reachable({ space: hexSpace, start: ORIGIN, budget: 3, enterCost: diamondEnterCost(), stopsAt });
      expect(r.has(hexKey(U))).toBe(false);
    });
  });
});
