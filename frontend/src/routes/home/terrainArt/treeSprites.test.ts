/**
 * The tree sprites (`projects/map-assets.md` 3.5): which assets draw from a generated sprite, which
 * file at which damage band, the four seeded variants, and the painter fallback before the load.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ASSET_VARIANTS, placedAssets } from "./assetLook";
import { assetCombatants } from "./fixtures/assets";
import { TREE_SPRITE_DIR, TREE_SPRITE_FILES, treeArt, treeSprite } from "./treeSprites";

const lookOf = (assetId: string, hp?: number) => placedAssets(assetCombatants({ assetId, id: "t", at: [5, 5], hp }))[0]!.look;

describe("treeArt", () => {
  test("a scale tree draws from its intact sprite above half HP and its damaged one at half or below", () => {
    expect(treeArt(lookOf("scale-tree"))?.file).toMatch(/^scale-tree-[ac]-intact$/);
    expect(treeArt(lookOf("scale-tree", 16))?.file).toMatch(/^scale-tree-[ac]-intact$/);
    expect(treeArt(lookOf("scale-tree", 15))?.file).toMatch(/^scale-tree-[ac]-damaged$/);
  });

  test("a seal tree likewise: 10 of 20 HP is damaged, 11 is not", () => {
    expect(treeArt(lookOf("seal-tree", 11))?.file).toMatch(/^seal-tree-[abc]-intact$/);
    expect(treeArt(lookOf("seal-tree", 10))?.file).toMatch(/^seal-tree-[abc]-damaged$/);
  });

  test("a big printer draws its one drawing upright for every seed", () => {
    for (let seed = 0; seed < ASSET_VARIANTS; seed++)
      expect(treeArt({ ...lookOf("mech-printer-everest"), seed })).toEqual({ file: "mech-printer-everest-a-intact", turn: 0, mirror: false });
  });

  test("a destroyed tree still placed draws damaged", () => {
    expect(treeArt({ ...lookOf("seal-tree"), band: "destroyed" })?.file).toMatch(/-damaged$/);
  });

  test("the trunk, the horsetail and the wreck keep the painter", () => {
    for (const assetId of ["fallen-trunk", "horsetail-stand", "hauler-wreck"]) expect(treeArt(lookOf(assetId))).toBeNull();
  });

  test("each sprite-drawn asset's four seeds are four distinct drawings, the scale tree's from its two files turned and mirrored", () => {
    for (const assetId of ["scale-tree", "seal-tree", "standing-dead", "rockfall", "smelter", "mech-cradle", "ore-cart", "reactor", "mech-printer-small"] as const) {
      const arts = Array.from({ length: ASSET_VARIANTS }, (_, seed) => treeArt({ ...lookOf(assetId), seed })!);
      expect(new Set(arts.map((a) => `${a.file}|${a.turn}|${a.mirror}`)).size).toBe(ASSET_VARIANTS);
    }
    const scale = Array.from({ length: ASSET_VARIANTS }, (_, seed) => treeArt({ ...lookOf("scale-tree"), seed })!.file);
    expect(new Set(scale)).toEqual(new Set(["scale-tree-a-intact", "scale-tree-c-intact"]));
  });

  test("every file a look can name is served from public/", () => {
    const named = new Set<string>();
    for (const assetId of ["scale-tree", "seal-tree", "standing-dead", "rockfall", "smelter", "mech-cradle", "ore-cart", "reactor", "mech-printer", "mech-printer-cataphract", "mech-printer-everest", "mech-printer-small"])
      for (const hp of [undefined, 1])
        for (let seed = 0; seed < ASSET_VARIANTS; seed++) named.add(treeArt({ ...lookOf(assetId, hp), seed })!.file);
    expect([...named].sort()).toEqual([...TREE_SPRITE_FILES].sort());
    for (const file of TREE_SPRITE_FILES) expect(existsSync(join(import.meta.dir, "../../../../public", TREE_SPRITE_DIR, `${file}.webp`))).toBe(true);
  });
});

describe("treeSprite", () => {
  test("is null, so the painter draws, until the sprites land, and for a non-tree", () => {
    expect(treeSprite(lookOf("scale-tree"), null, 2)).toBeNull();
    expect(treeSprite(lookOf("fallen-trunk"), new Map(), 2)).toBeNull();
  });
});
