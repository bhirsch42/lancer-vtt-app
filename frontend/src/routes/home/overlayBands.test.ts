import { describe, expect, test } from "bun:test";
import { CELL } from "./combatCells";
import { bandGeometry, dashLoop } from "./overlayBands";
import { insideLoops, rnd, type Point } from "./terrainArt/geometry";

const board = { cols: 12, rows: 8 };
const centre = (x: number, y: number): [number, number] => [x * CELL + CELL / 2, y * CELL + CELL / 2];

function bounds(loops: Point[][]) {
  const xs = loops.flat().map((p) => p[0]);
  const ys = loops.flat().map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

describe("bandGeometry", () => {
  test("no on-board cells, no loops", () => {
    expect(bandGeometry([], board)).toEqual({ loops: [], pieces: [] });
    expect(bandGeometry(["-1,0", "12,3"], board)).toEqual({ loops: [], pieces: [] });
  });

  test("one cell is one loop inside its own cell, softened at the corners", () => {
    const { loops, pieces } = bandGeometry(["3,2"], board);
    expect(loops).toHaveLength(1);
    expect(pieces).toEqual([{ outer: loops[0]!, holes: [] }]);
    expect(insideLoops(loops, ...centre(3, 2))).toBe(true);
    const b = bounds(loops);
    expect(b.x0).toBeGreaterThanOrEqual(3 * CELL - 1);
    expect(b.x1).toBeLessThanOrEqual(4 * CELL + 1);
    // A corner is cut, not square: the cell's own corner point is outside the outline.
    expect(insideLoops(loops, 3 * CELL + 0.5, 2 * CELL + 0.5)).toBe(false);
  });

  test("a ring is one piece with one hole", () => {
    const ring: string[] = [];
    for (let y = 2; y <= 4; y++) for (let x = 4; x <= 6; x++) if (x !== 5 || y !== 3) ring.push(`${x},${y}`);
    const { loops, pieces } = bandGeometry(ring, board);
    expect(loops).toHaveLength(2);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.holes).toHaveLength(1);
    expect(insideLoops(loops, ...centre(5, 3))).toBe(false);
    expect(insideLoops(loops, ...centre(4, 3))).toBe(true);
  });

  test("an island inside a hole is its own piece", () => {
    const keys: string[] = [];
    for (let y = 0; y <= 6; y++) for (let x = 0; x <= 6; x++) {
      const edge = x === 0 || y === 0 || x === 6 || y === 6;
      if (edge || (x === 3 && y === 3)) keys.push(`${x},${y}`);
    }
    const { pieces } = bandGeometry(keys, board);
    expect(pieces).toHaveLength(2);
    expect(pieces.map((p) => p.holes.length).sort()).toEqual([0, 1]);
  });

  test("a band on the board edge closes at the edge, not a cell beyond it", () => {
    const { loops } = bandGeometry(["0,0", "11,7"], board);
    expect(loops).toHaveLength(2);
    const b = bounds(loops);
    expect(b.x0).toBeGreaterThanOrEqual(0);
    expect(b.y0).toBeGreaterThanOrEqual(0);
    expect(b.x1).toBeLessThanOrEqual(12 * CELL);
    expect(b.y1).toBeLessThanOrEqual(8 * CELL);
  });

  test("on a scattered mask, a cell centre is inside the outline exactly when the cell is in the set", () => {
    const big = { cols: 44, rows: 26 };
    const set = new Set<string>();
    for (let y = 0; y < big.rows; y++) for (let x = 0; x < big.cols; x++) if (rnd(x, y, 5) < 0.45) set.add(`${x},${y}`);
    const { loops } = bandGeometry(set, big);
    let wrong = 0;
    for (let y = 0; y < big.rows; y++) for (let x = 0; x < big.cols; x++) {
      if (insideLoops(loops, ...centre(x, y)) !== set.has(`${x},${y}`)) wrong++;
    }
    expect(wrong).toBe(0);
  });
});

describe("dashLoop", () => {
  const square: Point[] = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const length = (run: Point[]) => run.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - run[i]![0], p[1] - run[i]![1]), 0);

  test("runs are the dash length, spaced by the gap, continuous round corners", () => {
    const runs = dashLoop(square, 8, 5);
    // 400 px of perimeter at a 13 px period: 30 whole dashes and a 10 px tail that holds a 8 px dash.
    expect(runs).toHaveLength(31);
    for (const run of runs) expect(length(run)).toBeCloseTo(8, 6);
    // The dash over the corner at 200 px (195–203) bends round it rather than restarting there.
    const bent = runs.find((r) => r.some((p) => p[0] === 100 && p[1] === 100));
    expect(bent?.length).toBe(3);
  });

  test("drawn length is dash / (dash + gap) of the perimeter, give or take one period", () => {
    const drawn = dashLoop(square, 10, 6).reduce((s, r) => s + length(r), 0);
    expect(Math.abs(drawn - (400 * 10) / 16)).toBeLessThan(16);
  });
});
