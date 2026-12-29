/**
 * The map-asset catalogue pin (`decisions/0193`, `projects/map-assets.md` Rulings table). An edit
 * here is a design change for new spawns only; placed assets keep their snapshot.
 */
import { describe, expect, test } from "bun:test";
import { MAP_ASSETS, MAP_ASSET_IDS, drawnAssetId, isMapAssetId, mapAsset } from "./mapAssets";
import { isTileTypeId } from "./tiles";

describe("MAP_ASSETS", () => {
  test("the catalogue, with the ruled Size, Evasion, Armor and profile", () => {
    const table = MAP_ASSET_IDS.map((id) => {
      const a = mapAsset(id)!;
      return [id, a.size, a.evasion, a.armor, a.objectProfile, a.sections ?? null];
    });
    expect(table).toEqual([
      ["scale-tree", 3, 5, 1, { blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "deadfall" }, null],
      ["seal-tree", 2, 5, 1, { blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "deadfall" }, null],
      ["horsetail-stand", 2, 5, 0, { blocksSight: true, cover: "soft", moveCost: 2, rooted: true }, null],
      ["fallen-trunk", 1, 5, 0, { cover: "hard", moveCost: 2, rooted: true }, { min: 3, max: 6 }],
      ["hauler-wreck", 1, 5, 0, { cover: "hard", blocksMovement: false, moveCost: 2, remains: "loose-debris" }, null],
      ["standing-dead", 3, 5, 1, { blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "deadfall" }, null],
      ["rockfall", 2, 5, 1, { blocksMovement: true, cover: "hard", rooted: true, remains: "scree" }, null],
      ["smelter", 3, 5, 1, { blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "lava-field" }, null],
      ["mech-cradle", 3, 5, 1, { blocksMovement: true, cover: "hard", rooted: true, remains: "wreckage" }, null],
      ["ore-cart", 1, 5, 1, { cover: "hard", moveCost: 2, remains: "loose-debris" }, null],
      ["reactor", 5, 5, 1, { blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "lava-field" }, null],
      ["mech-printer", 4, 5, 1, { blocksMovement: true, cover: "hard", rooted: true, remains: "wreckage" }, null],
      ["mech-printer-cataphract", 4, 5, 1, { blocksMovement: true, cover: "hard", rooted: true, remains: "wreckage" }, null],
      ["mech-printer-everest", 4, 5, 1, { blocksMovement: true, cover: "hard", rooted: true, remains: "wreckage" }, null],
      ["mech-printer-small", 2, 5, 1, { blocksMovement: true, cover: "hard", rooted: true, remains: "wreckage" }, null],
    ]);
  });

  test("each spawns under a plain label; the catalogue names stay unique for the BUILD palette", () => {
    expect(MAP_ASSET_IDS.map((id) => [id, mapAsset(id)!.label])).toEqual([
      ["scale-tree", "Tree"],
      ["seal-tree", "Tree"],
      ["horsetail-stand", "Plants"],
      ["fallen-trunk", "Log"],
      ["hauler-wreck", "Wreck"],
      ["standing-dead", "Dead tree"],
      ["rockfall", "Boulder"],
      ["smelter", "Furnace"],
      ["mech-cradle", "Mech frame"],
      ["ore-cart", "Cart"],
      ["reactor", "Reactor"],
      ["mech-printer", "Mech printer"],
      ["mech-printer-cataphract", "Mech printer"],
      ["mech-printer-everest", "Mech printer"],
      ["mech-printer-small", "Printer"],
    ]);
    const names = MAP_ASSET_IDS.map((id) => mapAsset(id)!.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test("no asset blocks flight, and every remains names a real tile", () => {
    for (const id of MAP_ASSET_IDS) {
      const { objectProfile } = MAP_ASSETS[id];
      expect("blocksFlight" in objectProfile).toBe(false);
      if ("remains" in objectProfile) expect(isTileTypeId(objectProfile.remains)).toBe(true);
    }
  });

  test("an unknown id resolves to nothing", () => {
    expect(isMapAssetId("giant-mushroom")).toBe(false);
    expect(mapAsset("giant-mushroom")).toBeUndefined();
    expect(mapAsset("toString")).toBeUndefined();
  });
});

describe("drawnAssetId", () => {
  test("a known assetId draws as itself", () => {
    expect(drawnAssetId({ kind: "object", name: "Anything", assetId: "seal-tree" })).toBe("seal-tree");
  });

  test("a plain object named Hauler Wreck, in any case, draws as the hauler wreck", () => {
    expect(drawnAssetId({ kind: "object", name: "Hauler Wreck" })).toBe("hauler-wreck");
    expect(drawnAssetId({ kind: "object", name: " hauler wreck " })).toBe("hauler-wreck");
  });

  test("another name, a non-object, or an unknown assetId draws as no asset", () => {
    expect(drawnAssetId({ kind: "object", name: "Crate" })).toBeUndefined();
    expect(drawnAssetId({ kind: "npc", name: "Hauler Wreck" })).toBeUndefined();
    expect(drawnAssetId({ kind: "object", name: "Hauler Wreck", assetId: "giant-mushroom" })).toBeUndefined();
  });
});
