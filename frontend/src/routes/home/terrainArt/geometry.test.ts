/**
 * The terrain-art geometry contracts (`projects/terrain-tile-art.md` 2.4):
 *
 * - **Cell-centre invariant.** A region's outline contains a cell's centre exactly when the cell
 *   is in the region, for random masks and every outline preset the spec uses. This is what lets
 *   the art merge and wobble cells while staying exact about which cells a tile covers.
 * - **Chunk invariance.** Geometry computed for one chunk plus its halo equals the whole board's
 *   geometry inside that chunk, so a chunk can repaint alone with no seam.
 * - **Prop containment.** A soft prop sits inside its own cell's inset; every hard-cover cell has
 *   exactly one big prop standing for it.
 *
 * Masks are random but seeded by coordinates (`rnd`), so every run checks the same boards.
 */
import { describe, expect, test } from "bun:test";
import { type EdgeMap, squareCell } from "@lancer-vtt/domain";
import { edgeKey, squareSpace } from "@lancer-vtt/space";
import { CELL } from "../combatCells";
import {
  type Board,
  type CellMask,
  type CellRect,
  type Field,
  CHUNK,
  CHUNK_HALO,
  HARD_PROP_MIN_R,
  SOFT_PROP_INSET,
  SOFT_PROP_R,
  STEP,
  boardRect,
  chebyshevField,
  chunkRect,
  clusterPlan,
  contourSegments,
  contours,
  coverageField,
  fieldAt,
  emptyMask,
  gridCrosses,
  groupRegions,
  insideLoops,
  maskCells,
  maskHas,
  regionField,
  regionKey,
  rnd,
  softProps,
  wallSegments,
} from "./geometry";
import { REGION_PRESETS, TERRACES } from "./tileArt";

/** A random mask: each cell set with probability `density`, plus blobs so regions merge. */
function randomMask(board: Board, seed: number, density: number): CellMask {
  const m = emptyMask(board);
  for (let y = 0; y < board.height; y++) {
    for (let x = 0; x < board.width; x++) {
      const blob = rnd(Math.floor(x / 3), Math.floor(y / 3), seed + 500) < density;
      if (blob || rnd(x, y, seed) < density / 2) m.cells[y * board.width + x] = 1;
    }
  }
  return m;
}

const MASKS: { name: string; board: Board; mask: CellMask }[] = [];
for (const [k, density] of [0.15, 0.35, 0.6].entries()) {
  for (let s = 0; s < 4; s++) {
    const board = { width: 18 + s * 3, height: 12 + k * 2 };
    MASKS.push({ name: `density ${density} seed ${s}`, board, mask: randomMask(board, 1000 * k + s, density) });
  }
}

function misclassified(mask: CellMask, loops: [number, number][][]): string[] {
  const wrong: string[] = [];
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (insideLoops(loops, (x + 0.5) * CELL, (y + 0.5) * CELL) !== maskHas(mask, x, y)) wrong.push(`${x},${y}`);
    }
  }
  return wrong;
}

describe("cell-centre invariant", () => {
  for (const [preset, params] of Object.entries(REGION_PRESETS)) {
    test(`outline preset "${preset}" contains exactly its cells' centres`, () => {
      let cells = 0;
      for (const { name, board, mask } of MASKS) {
        for (const seed of [3, 71]) {
          const loops = contours(regionField(mask, { rect: boardRect(board) }, { ...params, seed }), 0.5);
          expect({ name, seed, wrong: misclassified(mask, loops) }).toEqual({ name, seed, wrong: [] });
          cells += board.width * board.height;
        }
      }
      expect(cells).toBeGreaterThan(4000);
    });
  }

  test("an isolated cell, a one-cell hole and a checkerboard hold for every preset", () => {
    const board = { width: 9, height: 9 };
    const lone = emptyMask(board);
    lone.cells[4 * 9 + 4] = 1;
    const hole = emptyMask(board);
    hole.cells.fill(1);
    hole.cells[4 * 9 + 4] = 0;
    const checker = emptyMask(board);
    for (let i = 0; i < 81; i++) checker.cells[i] = (i % 9) % 2 === Math.floor(i / 9) % 2 ? 1 : 0;
    for (const params of Object.values(REGION_PRESETS)) {
      for (const mask of [lone, hole, checker]) expect(misclassified(mask, contours(regionField(mask, { rect: boardRect(board) }, { ...params, seed: 5 }), 0.5))).toEqual([]);
    }
  });

  test("the first Chebyshev band holds exactly the mask and its eight-neighbours", () => {
    for (const { board, mask } of MASKS) {
      const loops = contours(chebyshevField(mask, { rect: boardRect(board) }, 3 * CELL), -CELL);
      for (let y = 0; y < board.height; y++) {
        for (let x = 0; x < board.width; x++) {
          let near = false;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) near ||= maskHas(mask, x + dx, y + dy);
          expect([x, y, insideLoops(loops, (x + 0.5) * CELL, (y + 0.5) * CELL)]).toEqual([x, y, near]);
        }
      }
    }
  });
});

/** The samples of `part` that `whole` also covers must hold identical values. */
function expectFieldsAgree(part: Field, whole: Field): number {
  let compared = 0;
  for (let j = 0; j < part.ny; j++) {
    for (let i = 0; i < part.nx; i++) {
      const wi = part.i0 + i - whole.i0;
      const wj = part.j0 + j - whole.j0;
      expect(wi >= 0 && wj >= 0 && wi < whole.nx && wj < whole.ny).toBe(true);
      const a = part.v[j * part.nx + i];
      const b = whole.v[wj * whole.nx + wi];
      if (a !== b) throw new Error(`sample (${part.i0 + i}, ${part.j0 + j}): chunk ${a} vs board ${b}`);
      compared++;
    }
  }
  return compared;
}

/** Contour segments whose marching square starts inside `rect`, as comparable strings. */
function segmentsIn(F: Field, t: number, rect: CellRect): string[] {
  const per = CELL / STEP;
  return contourSegments(F, t)
    .filter((s) => s.gi >= rect.x0 * per && s.gi < rect.x1 * per && s.gj >= rect.y0 * per && s.gj < rect.y1 * per)
    .map((s) => `${s.gi},${s.gj}:${s.a.join(",")}>${s.b.join(",")}`)
    .sort();
}

const inRect = (rect: CellRect) => ([x, y]: [number, number]) => x >= rect.x0 && x < rect.x1 && y >= rect.y0 && y < rect.y1;

describe("chunk invariance", () => {
  // Three chunks wide and two high, with a partial last row and column.
  const board = { width: CHUNK * 2 + 9, height: CHUNK + 11 };
  const mask = randomMask(board, 77, 0.35);
  const haloPx = CHUNK_HALO * CELL;
  const chunks: CellRect[] = [];
  for (let cy = 0; cy * CHUNK < board.height; cy++) for (let cx = 0; cx * CHUNK < board.width; cx++) chunks.push(chunkRect(board, cx, cy));

  test("chunks tile the board", () => {
    expect(chunks.length).toBe(6);
    expect(chunks.reduce((n, r) => n + (r.x1 - r.x0) * (r.y1 - r.y0), 0)).toBe(board.width * board.height);
  });

  for (const [preset, params] of Object.entries(REGION_PRESETS)) {
    test(`region field and outline (${preset}) match the board inside every chunk`, () => {
      const whole = regionField(mask, { rect: boardRect(board), haloPx }, { ...params, seed: 9 });
      let segments = 0;
      for (const rect of chunks) {
        const part = regionField(mask, { rect, haloPx }, { ...params, seed: 9 });
        expect(expectFieldsAgree(part, whole)).toBeGreaterThan(0);
        const mine = segmentsIn(part, 0.5, rect);
        expect(mine).toEqual(segmentsIn(whole, 0.5, rect));
        segments += mine.length;
      }
      expect(segments).toBeGreaterThan(100);
    });
  }

  test("the sunken terraces and the Chebyshev bands match the board inside every chunk", () => {
    const terraces = { sigma: TERRACES.sigma, amp: 0, scale: 1, feather: 0, seed: 0 };
    const deep = regionField(mask, { rect: boardRect(board), haloPx }, terraces);
    const cheb = chebyshevField(mask, { rect: boardRect(board), haloPx }, 3 * CELL);
    for (const rect of chunks) {
      const deepPart = regionField(mask, { rect, haloPx }, terraces);
      expectFieldsAgree(deepPart, deep);
      for (const t of TERRACES.levels) expect(segmentsIn(deepPart, t, rect)).toEqual(segmentsIn(deep, t, rect));
      const chebPart = chebyshevField(mask, { rect, haloPx }, 3 * CELL);
      expectFieldsAgree(chebPart, cheb);
      expect(segmentsIn(chebPart, -CELL, rect)).toEqual(segmentsIn(cheb, -CELL, rect));
    }
  });

  test("hard-cover clusters, soft props and grid crosses match the board inside every chunk", () => {
    const key = (p: object) => JSON.stringify(p);
    const allClusters = clusterPlan(mask, boardRect(board), { salt: 100 });
    const allSoft = softProps(mask, boardRect(board), { perCell: 4, salt: 61 });
    const allCrosses = gridCrosses(board, boardRect(board));
    for (const rect of chunks) {
      const mineClusters = clusterPlan(mask, rect, { salt: 100 });
      expect(mineClusters.every((p) => p.cells.every(inRect(rect)))).toBe(true);
      expect(mineClusters.map(key).sort()).toEqual(allClusters.filter((p) => p.cells.every(inRect(rect))).map(key).sort());
      expect(softProps(mask, rect, { perCell: 4, salt: 61 }).map(key).sort()).toEqual(allSoft.filter((p) => inRect(rect)([p.x, p.y])).map(key).sort());
      const inside = (c: { x: number; y: number }) => c.x >= rect.x0 && c.x <= rect.x1 && c.y >= rect.y0 && c.y <= rect.y1;
      expect(gridCrosses(board, rect).map(key).sort()).toEqual(allCrosses.filter(inside).map(key).sort());
    }
  });

  test("wall segments for a chunk are the board's walls touching it", () => {
    const edges: EdgeMap = {};
    const wall = ([ax, ay, bx, by]: [number, number, number, number], flags: EdgeMap[string]) => {
      edges[edgeKey(squareSpace, squareCell(ax, ay), squareCell(bx, by))] = flags;
    };
    wall([15, 3, 16, 3], { blocksMovement: true, blocksSight: true });
    wall([4, 4, 4, 5], { blocksMovement: true, cover: "soft" });
    wall([20, 15, 20, 16], { blocksMovement: true, cover: "hard" });
    wall([30, 2, 31, 2], { cover: "soft" });
    const all = wallSegments(edges);
    expect(all.map((w) => w.visual)).toEqual(["full", "low-hard", "low-soft"]);
    const first = wallSegments(edges, chunkRect(board, 0, 0));
    expect(first.map((w) => [w.x1, w.y1, w.x2, w.y2, w.visual])).toEqual([
      [16 * CELL, 3 * CELL, 16 * CELL, 4 * CELL, "full"],
      [4 * CELL, 5 * CELL, 5 * CELL, 5 * CELL, "low-soft"],
    ]);
    // The wall on the chunk line belongs to both chunks it touches.
    expect(wallSegments(edges, chunkRect(board, 1, 0)).map((w) => w.visual)).toEqual(["full", "low-hard"]);
  });
});

describe("prop containment", () => {
  test("every soft prop sits inside its own cell's inset and fits the cell", () => {
    let n = 0;
    for (const { board, mask } of MASKS) {
      for (const p of softProps(mask, boardRect(board), { perCell: 5, salt: 71 })) {
        expect(maskHas(mask, p.x, p.y)).toBe(true);
        expect(p.cx).toBeGreaterThanOrEqual(p.x * CELL + SOFT_PROP_INSET);
        expect(p.cx).toBeLessThanOrEqual((p.x + 1) * CELL - SOFT_PROP_INSET);
        expect(p.cy).toBeGreaterThanOrEqual(p.y * CELL + SOFT_PROP_INSET);
        expect(p.cy).toBeLessThanOrEqual((p.y + 1) * CELL - SOFT_PROP_INSET);
        expect(p.r).toBeGreaterThanOrEqual(SOFT_PROP_R[0]);
        expect(p.r).toBeLessThanOrEqual(Math.min(SOFT_PROP_R[1], SOFT_PROP_INSET));
        n++;
      }
    }
    expect(n).toBeGreaterThan(1000);
  });

  for (const clustered of [true, false]) {
    test(`every hard-cover cell has exactly one big prop over it (clustered: ${clustered})`, () => {
      const kinds = new Set<string>();
      for (const { board, mask } of MASKS) {
        const plan = clusterPlan(mask, boardRect(board), { salt: 200, clustered });
        const covered = plan.flatMap((p) => p.cells.map(([x, y]) => `${x},${y}`));
        expect(covered.sort()).toEqual(maskCells(mask, boardRect(board)).map(([x, y]) => `${x},${y}`).sort());
        for (const p of plan) {
          kinds.add(p.kind);
          expect(p.r).toBeGreaterThanOrEqual(HARD_PROP_MIN_R);
          expect(p.r).toBeGreaterThan(2 * SOFT_PROP_R[1]);
          // Over its cells: the centre inside their bounding box.
          const xs = p.cells.map(([x]) => x);
          const ys = p.cells.map(([, y]) => y);
          expect(p.cx).toBeGreaterThan(Math.min(...xs) * CELL);
          expect(p.cx).toBeLessThan((Math.max(...xs) + 1) * CELL);
          expect(p.cy).toBeGreaterThan(Math.min(...ys) * CELL);
          expect(p.cy).toBeLessThan((Math.max(...ys) + 1) * CELL);
          // A pair or slab joins orthogonal neighbours.
          if (p.kind === "pair") expect(Math.abs(xs[0]! - xs[1]!) + Math.abs(ys[0]! - ys[1]!)).toBe(1);
        }
      }
      expect([...kinds].sort()).toEqual(clustered ? ["pair", "single", "slab"] : ["single"]);
    });
  }
});

describe("regions", () => {
  test("catalogue cells group by tile id, custom cells by their normalized property set", () => {
    const board = { width: 6, height: 4 };
    const regions = groupRegions(
      {
        "0,0": { tile: "boulders" },
        "1,0": { tile: "boulders" },
        "5,3": { tile: "boulders" },
        "2,0": { tile: "custom", properties: { cover: "soft", moveCost: 2 } },
        "3,0": { tile: "custom", properties: { moveCost: 2, cover: "soft", blocksFlight: true } },
        "4,0": { tile: "custom", properties: { moveCost: 3 } },
        "9,9": { tile: "mud" },
      },
      board,
    );
    expect(regions.map((r) => [r.key, maskCells(r.mask, boardRect(board)).length])).toEqual([
      ["boulders", 3],
      ['custom:{"cover":"soft","moveCost":2}', 2],
      ['custom:{"moveCost":3}', 1],
    ]);
    expect(regionKey({ tile: "custom", properties: { moveCost: 2, cover: "soft" } })).toBe(regionKey({ tile: "custom", properties: { cover: "soft", moveCost: 2 } }));
  });
});

describe("fieldAt", () => {
  const mask = emptyMask({ width: 6, height: 6 });
  for (const [x, y] of [[2, 2], [3, 2], [2, 3], [3, 3]] as const) mask.cells[y * 6 + x] = 1;
  const F = coverageField(mask, { rect: { x0: 0, y0: 0, x1: 6, y1: 6 } }, 10);

  test("reads a lattice sample exactly and interpolates between samples", () => {
    const i = 12;
    const j = 12;
    const at = (gi: number, gj: number) => F.v[(gj - F.j0) * F.nx + gi - F.i0]!;
    expect(fieldAt(F, i * STEP, j * STEP)).toBeCloseTo(at(i, j), 12);
    expect(fieldAt(F, (i + 0.5) * STEP, j * STEP)).toBeCloseTo((at(i, j) + at(i + 1, j)) / 2, 12);
  });

  test("is high inside the region, low well outside it, and `outside` beyond the window", () => {
    expect(fieldAt(F, 3 * CELL, 3 * CELL)).toBeGreaterThan(0.9);
    expect(fieldAt(F, 0.5 * CELL, 0.5 * CELL)).toBeLessThan(0.05);
    expect(fieldAt(F, -5 * CELL, 0)).toBe(F.outside);
  });
});
