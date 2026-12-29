import { describe, expect, test } from "bun:test";
import type { TerrainCell } from "@lancer-vtt/domain";
import { CELL, edgeTreatment } from "../combatCells";
import { type Swatch, createSwatchCache, swatchKey, swatchScene, wallSwatchScene } from "./swatches";

const scrub: TerrainCell = { tile: "scrub" };
const chip = { kind: "tile", cell: scrub, shape: "chip" } as const;

describe("swatchScene", () => {
  test("a chip is a 2×2 patch on a 4×4 board, kept half a cell outside the patch, with no grid", () => {
    const { scene, crop } = swatchScene(scrub, { shape: "chip" });
    expect(scene.board).toEqual({ width: 4, height: 4 });
    expect(Object.keys(scene.terrain).sort()).toEqual(["1,1", "1,2", "2,1", "2,2"]);
    expect(crop).toEqual({ x: CELL / 2, y: CELL / 2, size: 3 * CELL });
    expect(scene.grid).toBe(false);
  });

  test("a fill covers its whole board and keeps all of it", () => {
    const { scene, crop } = swatchScene(scrub, { shape: "fill", ground: "deck" });
    expect(Object.keys(scene.terrain)).toHaveLength(scene.board.width * scene.board.height);
    expect(crop).toEqual({ x: 0, y: 0, size: scene.board.width * CELL });
    expect(scene.ground).toBe("deck");
  });
});

describe("wallSwatchScene", () => {
  test("each wall class's scene draws as that class", () => {
    for (const visual of ["full", "low", "low-soft", "low-hard"] as const) {
      const { scene } = wallSwatchScene(visual);
      const drawn = Object.values(scene.edges).map(edgeTreatment);
      expect(drawn).toEqual([visual, visual]);
    }
  });
});

describe("swatchKey", () => {
  test("separates shape, ground and tile, and merges custom cells with the same mechanics", () => {
    const keys = new Set([
      swatchKey({ kind: "tile", cell: scrub, shape: "chip" }),
      swatchKey({ kind: "tile", cell: scrub, shape: "fill" }),
      swatchKey({ kind: "tile", cell: scrub, shape: "chip", ground: "dust" }),
      swatchKey({ kind: "tile", cell: { tile: "mud" }, shape: "chip" }),
      swatchKey({ kind: "wall", visual: "low" }),
      swatchKey({ kind: "wall", visual: "full" }),
    ]);
    expect(keys.size).toBe(6);
    const a = swatchKey({ kind: "tile", cell: { tile: "custom", properties: { cover: "soft", moveCost: 2 } }, shape: "chip" });
    const b = swatchKey({ kind: "tile", cell: { tile: "custom", properties: { moveCost: 2, cover: "soft" } }, shape: "chip" });
    expect(a).toBe(b);
  });
});

describe("createSwatchCache", () => {
  const fake = (n: number): Swatch => ({ bitmap: {} as ImageBitmap, url: `blob:${n}`, size: 120 });

  test("paints once per key, shares a paint in flight, and peeks what has landed", async () => {
    let calls = 0;
    const cache = createSwatchCache(async () => fake(++calls));
    expect(cache.peek(chip)).toBeUndefined();
    const [x, y] = await Promise.all([cache.get(chip), cache.get(chip)]);
    expect(x).toBe(y);
    expect(calls).toBe(1);
    expect(cache.peek(chip)).toBe(x);
    await cache.get({ ...chip, shape: "fill" });
    expect(calls).toBe(2);
  });

  test("a failed paint is forgotten, so the next get paints again", async () => {
    let calls = 0;
    const cache = createSwatchCache(async () => {
      calls++;
      if (calls === 1) throw new Error("atlas fetch failed");
      return fake(calls);
    });
    await expect(cache.get(chip)).rejects.toThrow("atlas fetch failed");
    expect((await cache.get(chip)).url).toBe("blob:2");
  });
});
