/**
 * Unit coverage for the camera clamp (`combatView.ts`). Per that module's header, the invariant is
 * "the viewport's centre point, in world coordinates, lies inside the board rect" — D2. For the
 * bounds cases below we deliberately do NOT re-derive `clampView`'s own formula as the expected
 * value (a test whose expected side re-computes the formula under test proves nothing); instead we
 * independently recompute the world coordinates of the viewport centre from the CLAMPED output and
 * assert that property holds. Case 3 (the pan-then-zoom-out escape) is the one exception where exact
 * output values are asserted — those are hand-derived arithmetic literals, not calls into
 * `clampView` or a restatement of its internals.
 */
import { describe, expect, test } from "bun:test";
import { clampView, type Board, type View, type Viewport } from "./combatView";

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

/** The world coordinates of `viewport`'s centre point under `view`'s transform (the invariant's LHS). */
const worldCentre = (view: View, viewport: Viewport): { wx: number; wy: number } => ({
  wx: (viewport.width / 2 - view.x) / view.scale,
  wy: (viewport.height / 2 - view.y) / view.scale,
});

/** Assert D2 holds: the viewport centre (in world coords) lies inside the closed board rect. */
const expectCentreInsideBoard = (view: View, viewport: Viewport, board: Board) => {
  const { wx, wy } = worldCentre(view, viewport);
  expect(wx).toBeGreaterThanOrEqual(-1e-9);
  expect(wx).toBeLessThanOrEqual(board.width + 1e-9);
  expect(wy).toBeGreaterThanOrEqual(-1e-9);
  expect(wy).toBeLessThanOrEqual(board.height + 1e-9);
};

describe("clampView — D2 invariant (viewport centre lies inside the board rect)", () => {
  test("board LARGER than viewport at MAX_SCALE: an absurdly out-of-bounds request still satisfies the invariant after clamping", () => {
    const viewport: Viewport = { width: 800, height: 600 };
    const board: Board = { width: 2000, height: 1500 };
    // Way past both the high and low bound in one shot.
    for (const requested of [
      { x: 999_999, y: 999_999, scale: MAX_SCALE },
      { x: -999_999, y: -999_999, scale: MAX_SCALE },
    ]) {
      const clamped = clampView(requested, viewport, board);
      expect(clamped.scale).toBe(MAX_SCALE); // scale passes through untouched — not this function's business
      expectCentreInsideBoard(clamped, viewport, board);
    }
  });

  test("board SMALLER than viewport at MIN_SCALE: the legal x/y interval is narrow but never empty", () => {
    const viewport: Viewport = { width: 800, height: 600 };
    const board: Board = { width: 200, height: 100 };
    for (const requested of [
      { x: 0, y: 1000, scale: MIN_SCALE },
      { x: -5000, y: -5000, scale: MIN_SCALE },
    ]) {
      const clamped = clampView(requested, viewport, board);
      expect(clamped.scale).toBe(MIN_SCALE);
      expectCentreInsideBoard(clamped, viewport, board);
    }
  });

  test("an already-legal view passes through unchanged", () => {
    const viewport: Viewport = { width: 800, height: 600 };
    const board: Board = { width: 2000, height: 1500 };
    // x = 0 puts the viewport centre at world (400, ...), comfortably inside [0, 2000].
    const legal: View = { x: 0, y: 0, scale: 1 };
    expect(clampView(legal, viewport, board)).toEqual(legal);
  });
});

describe("clampView — the pan-then-zoom-out escape (hand-derived literals, not the formula under test)", () => {
  test("an x pinned to the scale-1 bound goes back out of bounds when the SAME x is reused at a smaller scale, and must re-clamp", () => {
    const viewport: Viewport = { width: 800, height: 600 };
    const board: Board = { width: 2000, height: 1500 };

    // Pan to the x bound at scale 1: legal x range is [viewport.width/2 - board.width*scale, viewport.width/2]
    // = [400 - 2000*1, 400] = [-1600, 400]. Panning to the low bound lands x = -1600 — legal at scale 1.
    const pannedToBoundAtScale1: View = { x: -1600, y: 0, scale: 1 };
    expect(clampView(pannedToBoundAtScale1, viewport, board)).toEqual(pannedToBoundAtScale1);

    // Now apply that SAME x at scale 0.25 (the zoom-out writer, unclamped in a naive pan-only fix,
    // would produce exactly this request). The bound at scale 0.25 is
    // [400 - 2000*0.25, 400] = [400 - 500, 400] = [-100, 400] — LESS negative than at scale 1, so the
    // previously-legal x = -1600 is now out of bounds and must clamp up to the new low bound, -100.
    const sameXAtSmallerScale: View = { x: -1600, y: 0, scale: MIN_SCALE };
    const clamped = clampView(sameXAtSmallerScale, viewport, board);
    expect(clamped).toEqual({ x: -100, y: 0, scale: MIN_SCALE });
  });
});

describe("clampView — idempotence: clamp(clamp(v)) === clamp(v)", () => {
  test("over several views, including out-of-bounds ones, on both size relations", () => {
    const viewport: Viewport = { width: 800, height: 600 };
    const boardLarger: Board = { width: 2000, height: 1500 };
    const boardSmaller: Board = { width: 200, height: 100 };

    const views: View[] = [
      { x: 0, y: 0, scale: 1 }, // legal
      { x: 999_999, y: -999_999, scale: MAX_SCALE }, // wildly out of bounds
      { x: -1600, y: 300, scale: 1 }, // exactly on the low x bound (boardLarger)
      { x: 400, y: -1200, scale: 1 }, // exactly on the high x / low y bound (boardLarger)
      { x: 50, y: 50, scale: MIN_SCALE }, // arbitrary, boardSmaller
    ];

    for (const board of [boardLarger, boardSmaller]) {
      for (const v of views) {
        const once = clampView(v, viewport, board);
        const twice = clampView(once, viewport, board);
        expect(twice).toEqual(once);
      }
    }
  });
});

describe("clampView — D3: identity at the default centered view", () => {
  test("the `:1507`-style default centered view (board larger than viewport) is returned unchanged", () => {
    const size: Viewport = { width: 800, height: 600 };
    const board: Board = { width: 2000, height: 1500 };
    const defaultView: View = {
      scale: 1,
      x: Math.round((size.width - board.width) / 2),
      y: Math.round((size.height - board.height) / 2),
    };
    expect(clampView(defaultView, size, board)).toEqual(defaultView);
  });

  test("the same default-centered construction is also identity when the board is SMALLER than the viewport", () => {
    const size: Viewport = { width: 800, height: 600 };
    const board: Board = { width: 200, height: 100 };
    const defaultView: View = {
      scale: 1,
      x: Math.round((size.width - board.width) / 2),
      y: Math.round((size.height - board.height) / 2),
    };
    expect(clampView(defaultView, size, board)).toEqual(defaultView);
  });
});

describe("clampView — degenerate zero-viewport input", () => {
  test("a {0,0} viewport (CombatStage's initial `size`, before ResizeObserver fires) still returns a finite, well-defined view", () => {
    const viewport: Viewport = { width: 0, height: 0 };
    const board: Board = { width: 2000, height: 1500 };
    // viewport.width/2 === 0, so each interval's HIGH end collapses to 0 while the LOW end stays
    // -board.dimension * scale — a non-empty [-2000, 0] / [-1500, 0] range, not a single point.
    // x = 12345 sits above the high end (0) -> clamps down to 0. y = -9999 sits below the low end
    // (-1500) -> clamps up to -1500.
    const clamped = clampView({ x: 12_345, y: -9_999, scale: 1 }, viewport, board);
    expect(clamped).toEqual({ x: 0, y: -1500, scale: 1 });
    expect(Number.isFinite(clamped.x)).toBe(true);
    expect(Number.isFinite(clamped.y)).toBe(true);
  });

  test("zero viewport AND zero board never produces NaN", () => {
    const clamped = clampView({ x: 5, y: -5, scale: 1 }, { width: 0, height: 0 }, { width: 0, height: 0 });
    expect(clamped).toEqual({ x: 0, y: 0, scale: 1 });
  });
});
