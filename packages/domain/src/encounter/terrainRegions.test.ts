import { describe, expect, test } from "bun:test";
import type { TerrainCell, TerrainMap } from "./terrain";
import { terrainPropertiesKey } from "./terrain";
import { TERRAIN_TILES, TILE_TYPE_IDS, type TileTypeId } from "./tiles";
import { terrainMechanicsRegions, terrainRegionLabel, tilePropertyList, type TerrainRegion } from "./terrainRegions";

const board = { width: 12, height: 10 };

/** A terrain map painting `tile` on every listed `"x,y"` cell. */
function paint(...runs: [TerrainCell, string[]][]): TerrainMap {
  const out: TerrainMap = {};
  for (const [cell, keys] of runs) for (const k of keys) out[k] = cell;
  return out;
}
const tile = (id: TileTypeId): TerrainCell => ({ tile: id });
const row = (y: number, x0: number, x1: number): string[] => Array.from({ length: x1 - x0 + 1 }, (_, i) => `${x0 + i},${y}`);
const labels = (regions: TerrainRegion[]): string[] => regions.map((r) => terrainRegionLabel(r.properties)).sort();

// The tracker's worked example: a brush field between mud and dead growth.
const brushField = paint([tile("mud"), row(0, 0, 2)], [tile("thick-brush"), row(0, 3, 5)], [tile("dead-growth"), row(0, 6, 8)]);

describe("terrainMechanicsRegions by set", () => {
  test("brush between mud and dead growth is three pieces, each labelled with its whole set", () => {
    const regions = terrainMechanicsRegions(brushField, board, { by: "set" });
    expect(labels(regions)).toEqual(["DIFFICULT", "DIFFICULT · SOFT COVER", "SOFT COVER"]);
    const brush = regions.find((r) => terrainRegionLabel(r.properties) === "DIFFICULT · SOFT COVER")!;
    expect(brush.cells).toEqual(["3,0", "4,0", "5,0"]);
  });

  test("equal property sets merge across tiles: dead growth beside scrub is one piece", () => {
    const regions = terrainMechanicsRegions(paint([tile("dead-growth"), ["0,0", "1,0"]], [tile("scrub"), ["2,0"]]), board, { by: "set" });
    expect(regions.map((r) => r.cells)).toEqual([["0,0", "1,0", "2,0"]]);
  });

  test("a custom cell whose set equals a catalogue tile's joins that tile's piece", () => {
    const custom: TerrainCell = { tile: "custom", properties: { cover: "soft", moveCost: 2 } };
    const regions = terrainMechanicsRegions(paint([tile("thick-brush"), ["0,0"]], [custom, ["1,0"]]), board, { by: "set" });
    expect(regions.map((r) => r.cells)).toEqual([["0,0", "1,0"]]);
  });

  test("two same-set cells touching only at a corner are one piece", () => {
    const regions = terrainMechanicsRegions(paint([tile("mud"), ["0,0", "1,1"]]), board, { by: "set" });
    expect(regions.map((r) => r.cells)).toEqual([["0,0", "1,1"]]);
  });

  test("a gap splits a set into two pieces, ordered by their first cell", () => {
    const regions = terrainMechanicsRegions(paint([tile("mud"), ["5,5", "0,0"]]), board, { by: "set" });
    expect(regions.map((r) => r.cells)).toEqual([["0,0"], ["5,5"]]);
  });

  test("open ground, an empty custom cell and off-board cells produce nothing", () => {
    const empty: TerrainCell = { tile: "custom", properties: {} };
    const terrain = paint([tile("open-ground"), ["0,0"]], [empty, ["1,0"]], [tile("mud"), ["12,0", "-1,3", "0,10"]]);
    expect(terrainMechanicsRegions(terrain, board, { by: "set" })).toEqual([]);
  });

  test("the key is the property set's key", () => {
    const [r] = terrainMechanicsRegions(paint([tile("thick-brush"), ["0,0"]]), board, { by: "set" });
    expect(r!.key).toBe(terrainPropertiesKey(TERRAIN_TILES["thick-brush"].properties));
  });
});

describe("terrainMechanicsRegions by property", () => {
  test("a brush cell sits in a difficult layer and a soft-cover layer", () => {
    const regions = terrainMechanicsRegions(brushField, board, { by: "property" });
    const byKey = Object.fromEntries(regions.map((r) => [r.key, r.cells]));
    expect(byKey).toEqual({
      difficult: [...row(0, 0, 5)],
      "soft-cover": [...row(0, 3, 8)],
    });
  });

  test("dangerous layers split by damage type", () => {
    const regions = terrainMechanicsRegions(paint([tile("lava-field"), ["0,0"]], [tile("minefield"), ["1,0"]]), board, { by: "property" });
    expect(regions.map((r) => [r.key, terrainRegionLabel(r.properties)])).toEqual([
      ["dangerous:burn", "DANGEROUS: BURN"],
      ["dangerous:explosive", "DANGEROUS: EXPLOSIVE"],
      ["difficult", "DIFFICULT"],
    ]);
  });
});

describe("labelCell", () => {
  test("is the centre of a 5×5 block", () => {
    const block = [0, 1, 2, 3, 4].flatMap((y) => row(y, 0, 4));
    const [r] = terrainMechanicsRegions(paint([tile("mud"), block]), board, { by: "set" });
    expect(r!.labelCell).toBe("2,2");
  });

  test("ties go to the first row, then the first column", () => {
    const block = [0, 1, 2, 3].flatMap((y) => row(y + 2, 3, 6));
    const [r] = terrainMechanicsRegions(paint([tile("mud"), block]), board, { by: "set" });
    // The 2×2 core (4..5, 3..4) ties at distance 2.
    expect(r!.labelCell).toBe("4,3");
  });

  test("a two-row strip is all edge, so its first cell labels it", () => {
    const [r] = terrainMechanicsRegions(paint([tile("mud"), [...row(3, 2, 6), ...row(4, 2, 6)]]), board, { by: "set" });
    expect(r!.labelCell).toBe("2,3");
  });

  test("a lone cell labels itself", () => {
    const [r] = terrainMechanicsRegions(paint([tile("minefield"), ["7,7"]]), board, { by: "set" });
    expect(r!.labelCell).toBe("7,7");
  });
});

describe("terrainRegionLabel", () => {
  test("every catalogue tile's full label names every chip it has", () => {
    for (const id of TILE_TYPE_IDS) {
      const chips = tilePropertyList(TERRAIN_TILES[id].properties);
      if (chips.length === 0) continue;
      const label = terrainRegionLabel(chips);
      for (const c of chips) expect(label).toContain(c.chip.toUpperCase());
      expect(label.split(" · ").length).toBe(chips.length);
    }
  });

  test("the compact form", () => {
    expect(terrainRegionLabel(tilePropertyList(TERRAIN_TILES["thick-brush"].properties), { compact: true })).toBe("DIF·SOFT");
    expect(terrainRegionLabel(tilePropertyList(TERRAIN_TILES["lava-field"].properties), { compact: true })).toBe("DIF·DGR:BURN");
    expect(terrainRegionLabel(tilePropertyList(TERRAIN_TILES.bulkhead.properties), { compact: true })).toBe("IMP·NO FLY·NO LOS");
    expect(terrainRegionLabel(tilePropertyList(TERRAIN_TILES.boulders.properties), { compact: true })).toBe("HARD");
  });
});
