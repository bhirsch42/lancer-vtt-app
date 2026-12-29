/**
 * The terrain layer's plan (`chunks.ts`), checked without a canvas. The load-bearing case is the
 * dirty reach: a chunk the plan leaves alone after a terrain change must see exactly the same
 * geometry as before, or the board would show a stale seam.
 */
import { describe, expect, test } from "bun:test";
import type { TerrainCell, TerrainMap } from "@lancer-vtt/domain";
import landingZone from "./fixtures/landing-zone.json";
import { CELL } from "../combatCells";
import { type ChunkKey, DIRTY_REACH, allChunks, chunkBytes, chunkDensity, chunkRectOf, dirtyChunks, planEviction, visibleChunks } from "./chunks";
import { type Board, CHUNK_HALO, coverageField, emptyMask, growRect } from "./geometry";
import { type PreparedScene, coverProps, prepareScene } from "./scene";
import { TERRACES } from "./tileArt";

const board: Board = { width: landingZone.width, height: landingZone.height };
const lz = landingZone.terrain as TerrainMap;

/** What a chunk's pixels are drawn from: the widest blur of every region's mask over the chunk
 *  plus a cell of shadow reach, the cover props and wall heights over its halo. */
function chunkInputs(scene: PreparedScene, key: ChunkKey): { fields: Float64Array[]; rest: string } {
  const rect = chunkRectOf(board, key);
  const wide = growRect(rect, CHUNK_HALO);
  const regions = [...new Set([...scene.regions.map((r) => r.key), "trees", "chasm", "mud"])].sort();
  const fields = regions.map((k) => {
    const mask = scene.regions.find((r) => r.key === k)?.mask ?? emptyMask(board);
    return coverageField(mask, { rect: growRect(rect, 1) }, TERRACES.sigma).v;
  });
  return { fields, rest: JSON.stringify({ props: coverProps(scene, wide) }) };
}

/**
 * Field samples may differ only in the Gaussian's far tail (about 1e-6 at the shadow-reach
 * samples), far below one 8-bit alpha step and a hundredth of a pixel of outline.
 */
function expectSameInputs(a: ReturnType<typeof chunkInputs>, b: ReturnType<typeof chunkInputs>): void {
  expect(a.rest).toBe(b.rest);
  let worst = 0;
  a.fields.forEach((f, k) => f.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - b.fields[k]![i]!)))));
  expect(worst).toBeLessThan(1 / 1024);
}

describe("dirtyChunks", () => {
  test("a chunk left clean by a change draws from exactly the same geometry", () => {
    const edits: TerrainCell[] = [{ tile: "chasm" }, { tile: "mud" }];
    const base = prepareScene({ board, terrain: lz, edges: {} });
    const baseline = new Map(allChunks(board).map((c) => [c, chunkInputs(base, c)]));
    let checked = 0;
    // Cells on a line crossing both vertical chunk lines, each edited two ways and removed.
    for (let x = 9; x <= 39; x += 2) {
      const key = `${x},${(x * 7) % board.height}`;
      for (const edit of [...edits, null]) {
        const next = { ...lz };
        if (edit) next[key] = edit;
        else delete next[key];
        const dirty = dirtyChunks(board, { terrain: lz, edges: {} }, { terrain: next, edges: {} });
        const scene = prepareScene({ board, terrain: next, edges: {} });
        for (const chunk of allChunks(board)) {
          if (dirty.has(chunk)) continue;
          expectSameInputs(chunkInputs(scene, chunk), baseline.get(chunk)!);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  }, 30_000);

  test("a change dirties only chunks within reach", () => {
    // Cell 19,5 is 4 cells from chunk 0,0 (its last column is 15) and 11 from chunk row 1.
    const next = { ...lz, "19,5": { tile: "chasm" } as TerrainCell };
    expect([...dirtyChunks(board, { terrain: lz, edges: {} }, { terrain: next, edges: {} })].sort()).toEqual(["0,0", "1,0"]);
    expect(dirtyChunks(board, { terrain: lz, edges: {} }, { terrain: { ...lz }, edges: {} }).size).toBe(0);
  });

  test("an edge wall dirties the chunks of its two cells", () => {
    const edges = { "15,3|16,3": { blocksMovement: true, blocksSight: true } };
    expect([...dirtyChunks(board, { terrain: lz, edges: {} }, { terrain: lz, edges })].sort()).toEqual(["0,0", "1,0"]);
  });
});

describe("view planning", () => {
  test("visible chunks are the ones the view overlaps, nearest the centre first", () => {
    const span = 16 * CELL;
    expect(visibleChunks(board, { x: span * 1.2, y: 10, w: span * 0.5, h: span * 0.4 })).toEqual(["1,0"]);
    expect(visibleChunks(board, { x: -500, y: -500, w: 10000, h: 10000 }).length).toBe(allChunks(board).length);
    expect(visibleChunks(board, { x: span * 0.9, y: span * 0.1, w: span * 0.4, h: span * 0.2 })[0]).toBe("1,0");
  });

  test("density is 2 above 1.5 device px per board px, else 1", () => {
    expect(chunkDensity(1, 1)).toBe(1);
    expect(chunkDensity(1.5, 1)).toBe(1);
    expect(chunkDensity(0.8, 2)).toBe(2);
    expect(chunkDensity(4, 2)).toBe(2);
  });

  test("a full chunk at 2× is 1280² texels", () => {
    expect(chunkBytes({ x0: 0, y0: 0, x1: 16, y1: 16 }, 2)).toBe(1280 * 1280 * 4);
  });

  test("eviction drops off-screen textures, oldest first, and refuses when only visible ones remain", () => {
    const held = [
      { key: "0,0" as ChunkKey, bytes: 10, seen: 5, visible: false },
      { key: "1,0" as ChunkKey, bytes: 10, seen: 1, visible: false },
      { key: "2,0" as ChunkKey, bytes: 10, seen: 0, visible: true },
    ];
    expect(planEviction(held, 10, 40)).toEqual([]);
    expect(planEviction(held, 10, 30)).toEqual(["1,0"]);
    expect(planEviction(held, 20, 30)).toEqual(["1,0", "0,0"]);
    expect(planEviction(held, 30, 30)).toBeNull();
  });
});
