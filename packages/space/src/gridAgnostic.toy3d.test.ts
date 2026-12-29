/**
 * GRID-AGNOSTICISM REGRESSION GUARD.
 *
 * Binds a toy **3D stacked-hex** backend to the *unmodified* shipped generic engine —
 * `aStar`/`reachable` (path.ts), `reachableAnchors`/`canMoveTo`/`occupancyKeys`/
 * `footprintFits` (movement.ts), `sight`/`visibility` (los.ts). None of those engine
 * functions are touched: they take a `Space<P>`, and this hands them a
 * `Space<Cell3D>`. Green here means the generic surface is genuinely hot-swappable —
 * it never reads a coordinate, never counts a region, never branches on
 * dimensionality. **A failure here is that thesis being violated**: some coordinate
 * read, region count, or dimensionality branch has crept into the generic surface.
 *
 * The toy backend is a TEST fixture (not production geometry, not exported from
 * `index.ts`): stacked-hex `{q,r,s,z}` with real `distance`/`neighbors`/`line`, where
 * `neighbors` is deliberately **planar-pure** (6 in-plane, NO vertical — vertical
 * lives in a separate `verticalNeighbors` helper). A real 3D-lattice adapter is
 * downstream work.
 */

import { describe, expect, test } from "bun:test";
import { type Space, type Region, cellRegion } from "./space";
import { aStar, reachable } from "./path";
import { reachableAnchors, canMoveTo, occupancyKeys, footprintFits } from "./movement";
import { sight, visibility } from "./los";

// ── The toy 3D backend ────────────────────────────────────────────────────────────

/** A stacked-hex cell: a hex `{q,r,s}` (q+r+s=0) lifted onto a z plane. */
type Cell3D = {
  readonly q: number;
  readonly r: number;
  readonly s: number;
  readonly z: number;
}

function c3(q: number, r: number, z: number): Cell3D {
  return { q, r, s: -q - r, z };
}

/** The 6 in-plane hex direction vectors (z=0 — planar movement stays on a plane). */
const PLANAR_DIRS: readonly Cell3D[] = [
  c3(1, 0, 0),
  c3(1, -1, 0),
  c3(0, -1, 0),
  c3(-1, 0, 0),
  c3(-1, 1, 0),
  c3(0, 1, 0),
];

/**
 * The toy 3D stacked-hex `Space<Cell3D>`. A REAL adapter: it satisfies the shipped
 * `Space<P>` interface in full, so the generic engine binds to it with zero changes.
 *
 * `distance` here is the **stacked metric** the backend chooses (planar hex distance
 * PLUS |Δz|) — a backend-internal decision the engine never sees.
 * `neighbors` is the spec's **planar-pure** primitive: the 6 same-plane hex neighbors,
 * NO vertical. Vertical adjacency is `verticalNeighbors` (below), kept OFF `neighbors`
 * so movement-flood never leaks a free vertical step.
 */
const toy3d: Space<Cell3D> = {
  key: (p) => `${p.q},${p.r},${p.z}`,
  parse: (k) => {
    const [q, r, z] = k.split(",").map(Number);
    return c3(q!, r!, z!);
  },
  equals: (a, b) => a.q === b.q && a.r === b.r && a.z === b.z,

  // stacked metric: in-plane hex distance + vertical |Δz| (backend's own choice)
  distance: (a, b) => {
    const planar = (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.s - b.s)) / 2;
    return planar + Math.abs(a.z - b.z);
  },

  // PLANAR-PURE: 6 in-plane neighbors only. No vertical (that's verticalNeighbors).
  neighbors: (p) => PLANAR_DIRS.map((d) => c3(p.q + d.q, p.r + d.r, p.z)),

  // Planar hex steps are all edge-adjacent — no corner-cut, nothing to flank.
  diagonalFlanks: () => [],

  // 3D line: walk the planar hex line, holding z (degenerate — a real backend would
  // interpolate z too; the toy keeps both endpoints on one plane for the proof).
  line: (a, b) => {
    const n = Math.max(
      (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.s - b.s)) / 2,
      Math.abs(a.z - b.z),
    );
    if (n === 0) return [a];
    const out: Cell3D[] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const q = a.q + (b.q - a.q) * t;
      const r = a.r + (b.r - a.r) * t;
      const z = a.z + (b.z - a.z) * t;
      // hex-round q,r,s
      let rq = Math.round(q);
      let rr = Math.round(r);
      let rs = Math.round(-q - r);
      const dq = Math.abs(rq - q);
      const dr = Math.abs(rr - r);
      const ds = Math.abs(rs - (-q - r));
      if (dq > dr && dq > ds) rq = -rr - rs;
      else if (dr > ds) rr = -rq - rs;
      out.push({ q: rq, r: rr, s: -rq - rr, z: Math.round(z) });
    }
    return out;
  },

  disk: (center, r) => {
    const cells: Cell3D[] = [];
    for (let dq = -r; dq <= r; dq++) {
      for (let dr = Math.max(-r, -dq - r); dr <= Math.min(r, -dq + r); dr++) {
        cells.push(c3(center.q + dq, center.r + dr, center.z));
      }
    }
    return cellRegion(cells, toy3d.key);
  },

  // footprint as VOLUME: a Size-N unit occupies an N-tall hex column (tick-tock plane
  // × z-extent). The engine iterates .cells(); it never counts them to infer Size.
  footprint: (anchor, size): Region<Cell3D> => {
    const steps = Math.max(1, Math.ceil(size));
    // planar tick-tock (simplified: just a hex disk of radius steps-1 capped small)
    let plane: Cell3D[] = [anchor];
    const TICK = [PLANAR_DIRS[1]!, PLANAR_DIRS[2]!];
    const TOCK = [PLANAR_DIRS[4]!, PLANAR_DIRS[5]!];
    for (let step = 2; step <= steps; step++) {
      const dirs = step % 2 === 0 ? TICK : TOCK;
      const seen = new Map<string, Cell3D>(plane.map((p) => [toy3d.key(p), p]));
      for (const cell of plane)
        for (const d of dirs) {
          const n = c3(cell.q + d.q, cell.r + d.r, cell.z);
          seen.set(toy3d.key(n), n);
        }
      plane = [...seen.values()];
    }
    // extrude up by (steps-1) z levels — the VOLUME
    const vol: Cell3D[] = [];
    for (const cell of plane) for (let dz = 0; dz < steps; dz++) vol.push({ ...cell, z: cell.z + dz });
    return cellRegion(vol, toy3d.key);
  },

  // Vector add over q/r/z (s re-derived to hold the cube invariant) — filled here too
  // so the toy 3D backend stays a REAL `Space<Cell3D>`, not a partial stub.
  translate: (p, from, to) => c3(p.q + (to.q - from.q), p.r + (to.r - from.r), p.z + (to.z - from.z)),
};

/** Vertical adjacency, deliberately kept OFF the shipped `Space`. Toy: z±1. */
function verticalNeighbors(p: Cell3D): Cell3D[] {
  return [
    { ...p, z: p.z + 1 },
    { ...p, z: p.z - 1 },
  ];
}

// ── The load-bearing proof: unmodified engine, bound to the toy 3D backend ─────────

describe("2.3 LOAD-BEARING: unmodified Space<P> engine binds to toy 3D stacked-hex", () => {
  const ORIGIN = c3(0, 0, 0);

  test("toy backend satisfies Space<Cell3D> (it IS a real adapter)", () => {
    // round-trip identity
    const p = c3(2, -1, 3);
    expect(toy3d.parse(toy3d.key(p))).toEqual(p);
    expect(toy3d.equals(p, c3(2, -1, 3))).toBe(true);
    expect(toy3d.equals(p, c3(2, -1, 4))).toBe(false); // distinct z = distinct cell
    // neighbors is PLANAR-PURE: 6 cells, all on z=0, none vertical
    const ns = toy3d.neighbors(ORIGIN);
    expect(ns).toHaveLength(6);
    expect(ns.every((n) => n.z === 0)).toBe(true);
  });

  test("aStar (UNMODIFIED path.ts) finds a planar path on the 3D backend", () => {
    const goal = c3(3, 0, 0);
    const path = aStar({ space: toy3d, start: ORIGIN, goal: goal });
    expect(path).not.toBeNull();
    expect(toy3d.equals(path![0]!, ORIGIN)).toBe(true);
    expect(toy3d.equals(path![path!.length - 1]!, goal)).toBe(true);
    expect(path!.length).toBe(4); // origin + 3 steps
    // CRITICAL: the path never leaves z=0 — movement flood never leaks a vertical step,
    // because neighbors() is planar-pure. This is the split paying off empirically.
    expect(path!.every((p) => p.z === 0)).toBe(true);
  });

  test("reachable (UNMODIFIED path.ts) floods one plane, no vertical leak", () => {
    const reach = reachable({ space: toy3d, start: ORIGIN, budget: 2 });
    // every reachable cell stays on z=0 — vertical is NOT a free move
    for (const { cell } of reach.values()) expect(cell.z).toBe(0);
    // a stacked cell directly above must NOT be reachable as a planar move
    expect(reach.has(toy3d.key(c3(0, 0, 1)))).toBe(false);
    // budget-2 hex flood = 19 cells (centered hex number 3*2*3+1)
    expect(reach.size).toBe(19);
  });

  test("reachableAnchors / canMoveTo (UNMODIFIED movement.ts) on the 3D backend", () => {
    const ctx = {
      blocked: new Set<string>(),
      inBounds: (p: Cell3D) => toy3d.distance(c3(0, 0, p.z), p) <= 5, // disk of radius 5 per plane
    };
    const anchors = reachableAnchors({ space: toy3d, from: ORIGIN, size: 1, budget: 3, ctx: ctx });
    expect(anchors.size).toBeGreaterThan(1);
    expect(canMoveTo({ space: toy3d, from: ORIGIN, dest: c3(2, 0, 0), size: 1, budget: 3, ctx: ctx })).toBe(true);
    expect(canMoveTo({ space: toy3d, from: ORIGIN, dest: c3(9, 0, 0), size: 1, budget: 3, ctx: ctx })).toBe(false); // out of budget+bounds
  });

  test("occupancyKeys / footprintFits (UNMODIFIED movement.ts) over 3D VOLUME footprints", () => {
    // a Size-2 token at origin occupies a VOLUME (planar plane × 2 z-levels)
    const occ = occupancyKeys(toy3d, [{ id: "t", anchor: ORIGIN, size: 2 }]);
    expect(occ.size).toBeGreaterThan(0);
    // the engine NEVER counts these cells to infer Size — it just unions keys
    expect(occ.has(toy3d.key(c3(0, 0, 1)))).toBe(true); // the volume extends up a z-level
    const fits = footprintFits({ space: toy3d, anchor: c3(5, 0, 0), size: 1, blocked: occ, inBounds: () => true });
    expect(fits).toBe(true); // far away, clear
    const collides = footprintFits({ space: toy3d, anchor: ORIGIN, size: 1, blocked: occ, inBounds: () => true });
    expect(collides).toBe(false); // sits inside the occupied volume
  });

  test("sight / visibility (UNMODIFIED los.ts) walk the 3D line spine", () => {
    // clear line of sight (no blockers) across the 3D backend
    const clear = sight({ space: toy3d, a: ORIGIN, b: c3(4, 0, 0) });
    expect(clear.visible).toBe(true);
    // a blocker mid-line blocks it
    const blocked = sight({ space: toy3d, a: ORIGIN, b: c3(4, 0, 0), blocksCell: (p) => p.q === 2 && p.r === 0 && p.z === 0, });
    expect(blocked.visible).toBe(false);
    // footprint-folding visibility over 3D footprints (degenerate sight: no cover)
    const vis = visibility({ space: toy3d, from: [ORIGIN], to: [c3(3, 0, 0)] });
    expect(vis.visible).toBe(true);
    expect(vis.cover).toBe("none");
  });
});

// ── The split, exercised: neighbors planar-pure, verticalNeighbors carries vertical ──

describe("port-spec neighbors/verticalNeighbors split holds on the toy 3D backend", () => {
  test("neighbors is planar-pure (6, all same z); verticalNeighbors carries z±1", () => {
    const p = c3(1, 1, 4);
    const planar = toy3d.neighbors(p);
    expect(planar).toHaveLength(6);
    expect(planar.every((n) => n.z === 4)).toBe(true); // NO vertical leak

    const vert = verticalNeighbors(p);
    expect(vert).toHaveLength(2);
    expect(vert.map((v) => v.z).sort()).toEqual([3, 5]);

    // "all adjacency" (engagement/melee) = the explicit union — the engine composes
    // this ONLY where vertical adjacency matters; movement uses planar neighbors only.
    const allAdj = [...planar, ...vert];
    expect(allAdj).toHaveLength(8); // 6 planar + 2 vertical, cardinality the engine never reads
  });

  test("the degenerate-2D identity: a 2D backend's verticalNeighbors is [] (same composition)", () => {
    // model a 2D adapter's verticalNeighbors as the identity element
    const verticalNeighbors2D = (_p: Cell3D): Cell3D[] => [];
    const p = c3(0, 0, 0);
    const allAdj2D = [...toy3d.neighbors(p), ...verticalNeighbors2D(p)];
    // identical composition runs; 2D just contributes nothing → planar adjacency only.
    // The CONCATENATION runs in both worlds — no `if (is3D)`.
    expect(allAdj2D).toHaveLength(6);
  });
});
