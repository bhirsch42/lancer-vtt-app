/**
 * `runSpaceContract` — the conformance kit for {@link Space}. Drives a concrete
 * `Space<P>` implementation against the laws every grid must satisfy, so a new
 * impl proves itself by calling this once instead of re-deriving a hex test
 * file's assertions by hand.
 *
 * It is an *exported test helper*, not a test file — it `import`s `bun:test`'s
 * `expect` and registers `test(...)` cases when called, so a thin per-grid test
 * (`hexSpace.test.ts`) is just `runSpaceContract(hexSpace, samplePoints)`.
 *
 * **The laws** (the rules/encounter layers lean on each):
 * - serialization round-trips: `equals(parse(key(p)), p)` and `key(parse(k)) === k`;
 * - `distance` is symmetric and zero on the diagonal;
 * - `neighbors(p)` are each at distance 1 (and distinct from `p`);
 * - `line(a, b)` starts at `a`, ends at `b`, has length `distance(a,b)+1`, and is
 *   connected (consecutive cells adjacent);
 * - `disk(c, r)` contains only cells within `r` (and contains `c`);
 * - `footprint(anchor, size)` contains its `anchor`;
 * - `translate`: identity when `from === to`, maps `from` itself onto `to`, and is
 *   an isometry (distance-preserving) — the three laws the grapple-drag mirror
 *   geometry leans on.
 *
 * Plus the **edge-key conformance** law `edge.ts` relies on: a `Space`'s `key`
 * strings must (a) never contain the `|` edge separator, and (b) sort by `<=`
 * such that `edgeKey` canonicalizes order-independently. The kit asserts both so
 * `edgeKey` stays grid-agnostic without a per-impl `edgeKey` seam.
 */
import { expect, test } from "bun:test";
import { edgeKey } from "./edge";
import type { Space } from "./space";

/** The `|` separator `edgeKey` joins two cell keys with; a conforming key must exclude it. */
const EDGE_SEP = "|";

/**
 * Sample points to drive the contract with — the per-grid input the generic kit
 * can't synthesize for itself.
 */
export type SpaceSamples<P> = {
  /** A spread of cells: origin, +/- coords. Used for round-trip / distance / neighbors / disk. */
  points: P[];
  /** Well-separated `[a, b]` pairs — exercises `line` over a real span. */
  linePairs: [P, P][];
}

/**
 * Register the {@link Space} conformance suite for `space`, driven by `samples`.
 * Call inside a test file; it adds `test(...)` cases (no `describe` wrapper — the
 * caller supplies that context). `label` prefixes each case so multiple impls in
 * one run stay distinguishable.
 */
export function runSpaceContract<P>(space: Space<P>, samples: SpaceSamples<P>, label = "Space"): void {
  const { points, linePairs } = samples;

  test(`${label}: key/parse/equals round-trip`, () => {
    for (const p of points) {
      const k = space.key(p);
      expect(space.equals(space.parse(k), p)).toBe(true);
      expect(space.key(space.parse(k))).toBe(k);
    }
  });

  test(`${label}: equals is reflexive and key-consistent`, () => {
    for (const a of points) {
      expect(space.equals(a, a)).toBe(true);
      for (const b of points) {
        expect(space.equals(a, b)).toBe(space.key(a) === space.key(b));
      }
    }
  });

  test(`${label}: distance is symmetric and zero on the diagonal`, () => {
    for (const a of points) {
      expect(space.distance(a, a)).toBe(0);
      for (const b of points) {
        expect(space.distance(a, b)).toBe(space.distance(b, a));
      }
    }
  });

  test(`${label}: neighbors are distinct cells each at distance 1`, () => {
    for (const p of points) {
      const ns = space.neighbors(p);
      const keys = new Set(ns.map((n) => space.key(n)));
      expect(keys.size).toBe(ns.length);
      for (const n of ns) {
        expect(space.equals(n, p)).toBe(false);
        expect(space.distance(p, n)).toBe(1);
      }
    }
  });

  test(`${label}: diagonalFlanks are adjacent to both endpoints and bracket the step`, () => {
    for (const p of points) {
      for (const n of space.neighbors(p)) {
        const flanks = space.diagonalFlanks(p, n);
        const keys = new Set(flanks.map((f) => space.key(f)));
        expect(keys.size).toBe(flanks.length); // distinct
        for (const f of flanks) {
          expect(space.equals(f, p)).toBe(false);
          expect(space.equals(f, n)).toBe(false);
          expect(space.distance(p, f)).toBe(1);
          expect(space.distance(f, n)).toBe(1);
        }
      }
    }
  });

  test(`${label}: line endpoints, length distance+1, and connectedness`, () => {
    for (const [a, b] of linePairs) {
      const cells = space.line(a, b);
      const d = space.distance(a, b);
      expect(cells.length).toBe(d + 1);
      expect(space.equals(cells[0] as P, a)).toBe(true);
      expect(space.equals(cells[cells.length - 1] as P, b)).toBe(true);
      for (let i = 1; i < cells.length; i++) {
        expect(space.distance(cells[i - 1] as P, cells[i] as P)).toBe(1);
      }
    }
  });

  test(`${label}: disk contains its center and only cells within r`, () => {
    for (const center of points) {
      for (const r of [0, 1, 2, 3]) {
        const region = space.disk(center, r);
        expect(region.contains(center)).toBe(true);
        for (const cell of region.cells()) {
          expect(space.distance(center, cell)).toBeLessThanOrEqual(r);
          expect(region.contains(cell)).toBe(true);
        }
      }
    }
  });

  test(`${label}: footprint contains its anchor`, () => {
    for (const anchor of points) {
      for (const size of [1, 2, 3, 4]) {
        const region = space.footprint(anchor, size);
        expect(region.contains(anchor)).toBe(true);
      }
    }
  });

  // --- translate ---

  test(`${label}: translate(p, from, from) is the identity`, () => {
    for (const [from] of linePairs) {
      for (const p of points) {
        expect(space.equals(space.translate(p, from, from), p)).toBe(true);
      }
    }
  });

  test(`${label}: translate(from, from, to) === to`, () => {
    for (const [from, to] of linePairs) {
      expect(space.equals(space.translate(from, from, to), to)).toBe(true);
    }
  });

  test(`${label}: translate is an isometry (distance-preserving)`, () => {
    // Every pair's distance survives the same from→to displacement — the property
    // the drag mirror leans on to preserve the pair's relative offset.
    for (const [from, to] of linePairs) {
      for (const a of points) {
        for (const b of points) {
          const ta = space.translate(a, from, to);
          const tb = space.translate(b, from, to);
          expect(space.distance(ta, tb)).toBe(space.distance(a, b));
        }
      }
    }
  });

  // --- Edge-key conformance ---

  test(`${label}: keys never contain the edge separator "${EDGE_SEP}"`, () => {
    for (const p of points) {
      expect(space.key(p).includes(EDGE_SEP)).toBe(false);
    }
  });

  test(`${label}: edgeKey canonicalizes order-independently (key sort is stable)`, () => {
    // For every cell and each of its neighbors, the shared edge has ONE key
    // regardless of approach direction — the load-bearing property of edge.ts.
    for (const p of points) {
      for (const n of space.neighbors(p)) {
        expect(edgeKey(space, p, n)).toBe(edgeKey(space, n, p));
      }
    }
  });
}
