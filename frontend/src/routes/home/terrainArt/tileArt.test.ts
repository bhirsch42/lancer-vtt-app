/**
 * The shared visual language pin (`projects/terrain-tile-art.md` 2.4). For every catalogue tile
 * and a table of custom property sets, the layers `artLayers` derives must match the language
 * table (`tileArt.ts` header; the tracker's "Shared visual language" as amended by rulings 4 and 5).
 *
 * The per-tile table below is written by hand from the catalogue on purpose: a catalogue edit
 * (a rules change, `decisions/0185`) turns this red, and the reviewer then confirms the art
 * change it implies is the one wanted.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TERRAIN_TILES, TILE_TYPE_IDS, type TerrainProperties } from "@lancer-vtt/domain";
import { type ArtLayers, MATERIAL_IDS, REGION_PRESETS, TILE_ART, artLayers, cellArtLayers } from "./tileArt";

/** The mechanical reading of a region's layers, flavour stripped. */
function language(l: ArtLayers): string[] {
  const out: string[] = [];
  if (l.surface) out.push(l.surface.rough ? `rough surface to the edge (move ${l.surface.moveCost})` : "calm surface");
  if (l.cover?.grade === "soft") out.push(`small props, ${l.cover.shadow} shadows`);
  if (l.cover?.grade === "hard") out.push(`one big prop per cell, ${l.cover.shadow} shadow${l.cover.clustered ? ", clustered" : ""}`);
  if (l.impassable) out.push(l.impassable.form);
  if (l.rim) out.push(`${l.rim} dark rim`);
  if (l.hazard) out.push(`emissive ${l.hazard.type} rim`);
  if (l.veil) out.push("sight veil");
  return out;
}

const SOFT = "small props, short shadows";
const HARD = "one big prop per cell, long shadow, clustered";

const CATALOGUE: Record<Exclude<keyof typeof TERRAIN_TILES, "open-ground">, string[]> = {
  scrub: ["calm surface", SOFT],
  "scattered-rocks": ["calm surface", SOFT],
  "dead-growth": ["calm surface", SOFT],
  "thick-brush": ["rough surface to the edge (move 2)", SOFT],
  scree: ["rough surface to the edge (move 2)"],
  mud: ["rough surface to the edge (move 2)"],
  "oil-slick": ["rough surface to the edge (move 2)"],
  "tangled-roots": ["rough surface to the edge (move 2)"],
  boulders: ["calm surface", HARD],
  // One dead trunk top per cell: hard cover that doesn't merge.
  trees: ["calm surface", "one big prop per cell, long shadow"],
  wreckage: ["rough surface to the edge (move 2)", HARD],
  deadfall: ["rough surface to the edge (move 2)", HARD],
  // Impassable tiles draw no cover props even where the catalogue gives cover: the wall is the cover.
  "rock-outcrop": ["raised", "single dark rim"],
  "giant-trunk": ["raised", "single dark rim"],
  bulkhead: ["raised", "double dark rim"],
  "rock-wall": ["raised", "double dark rim"],
  chasm: ["sunken", "single dark rim"],
  "lava-field": ["rough surface to the edge (move 2)", "emissive burn rim"],
  "acid-pool": ["calm surface", "emissive energy rim"],
  minefield: ["calm surface", "emissive explosive rim"],
  crates: [SOFT],
  "cargo-stacks": [HARD],
  "cable-snarl": ["rough surface to the edge (move 2)", SOFT],
  "loose-debris": ["rough surface to the edge (move 2)"],
};

const CUSTOM: [TerrainProperties, string[]][] = [
  [{ cover: "soft" }, [SOFT]],
  [{ cover: "hard" }, [HARD]],
  [{ moveCost: 2 }, ["rough surface to the edge (move 2)"]],
  // Property sets no catalogue tile has must still draw every property.
  [{ moveCost: 3 }, ["rough surface to the edge (move 3)"]],
  [{ blocksSight: true }, ["sight veil"]],
  [{ blocksSight: true, cover: "soft", moveCost: 2 }, ["rough surface to the edge (move 2)", SOFT, "sight veil"]],
  [{ dangerous: true }, ["emissive kinetic rim"]],
  [{ dangerous: true, hazard: "heat", cover: "hard" }, [HARD, "emissive heat rim"]],
  [{ moveCost: 2, cover: "soft", dangerous: true, hazard: "energy" }, ["rough surface to the edge (move 2)", SOFT, "emissive energy rim"]],
  [{ blocksMovement: true }, ["sunken", "single dark rim"]],
  [{ blocksMovement: true, blocksSight: true }, ["raised", "single dark rim"]],
  [{ blocksMovement: true, blocksSight: true, blocksFlight: true }, ["raised", "double dark rim"]],
  [{ blocksMovement: true, blocksFlight: true }, ["sunken", "double dark rim"]],
  [{ blocksMovement: true, cover: "hard", moveCost: 2 }, ["sunken", "single dark rim"]],
  [{ blocksMovement: true, dangerous: true, hazard: "burn" }, ["sunken", "single dark rim", "emissive burn rim"]],
];

describe("shared visual language", () => {
  test("every catalogue tile has art, and the pin table covers exactly the catalogue", () => {
    const stored = TILE_TYPE_IDS.filter((id) => id !== "open-ground").sort();
    expect(Object.keys(TILE_ART).sort()).toEqual(stored);
    expect(Object.keys(CATALOGUE).sort()).toEqual(stored);
  });

  for (const [id, expected] of Object.entries(CATALOGUE)) {
    test(`${id} draws its properties`, () => {
      expect(language(cellArtLayers({ tile: id as keyof typeof CATALOGUE }))).toEqual(expected);
    });
  }

  for (const [props, expected] of CUSTOM) {
    test(`a custom cell ${JSON.stringify(props)} draws every property`, () => {
      expect(language(cellArtLayers({ tile: "custom", properties: props }))).toEqual(expected);
    });
  }

  test("a custom cell takes the neutral flavour", () => {
    const l = cellArtLayers({ tile: "custom", properties: { moveCost: 2, cover: "hard" } });
    expect([l.surface?.material, l.cover?.prop, l.cover?.material]).toEqual(["scree", "boulder", "rock-dark"]);
    const wall = cellArtLayers({ tile: "custom", properties: { blocksMovement: true, blocksSight: true } }).impassable;
    expect(wall).toEqual({ form: "raised", cap: "cliff", face: "cliff-face", height: [6, 12], region: REGION_PRESETS.raised, capMarks: null });
  });

  test("a catalogue edit changes the art with no art edit", () => {
    // Scrub made difficult: its own surface turns rough and reaches the edge.
    const rough = artLayers(TILE_ART.scrub, { cover: "soft", moveCost: 2 });
    expect(rough.surface).toMatchObject({ material: "scrub", rough: true, alpha: 1, region: REGION_PRESETS.rough });
    // Boulders downgraded to soft: the same prop kind, drawn small with short shadows.
    expect(artLayers(TILE_ART.boulders, { cover: "soft" }).cover).toMatchObject({ grade: "soft", prop: "boulder", size: "small", shadow: "short" });
    // Mud no longer difficult: a calm surface that feathers.
    expect(artLayers(TILE_ART.mud, {}).surface).toMatchObject({ material: "mud", rough: false, region: REGION_PRESETS.feathered });
    // Trees lose their cover: no trunks.
    expect(artLayers(TILE_ART.trees, {}).cover).toBeNull();
  });

  test("flush details never carry a cover grade", () => {
    // Tangled roots is difficult only: its roots are a flush detail, not a cover prop.
    const roots = cellArtLayers({ tile: "tangled-roots" });
    expect([roots.detail?.kind, roots.cover]).toEqual(["roots", null]);
    expect(cellArtLayers({ tile: "minefield" }).cover).toBeNull();
  });
});

describe("the atlas", () => {
  const atlas = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "..", "public", "terrain", "atlas.json"), "utf8")) as Record<string, unknown>;

  // `MaterialId` is typed from MATERIAL_IDS, so this is what ties every material the spec names to
  // a square the import script actually built.
  test("MATERIAL_IDS is exactly the atlas's recipes", () => {
    const recipes: string[] = [...MATERIAL_IDS];
    expect(recipes.sort()).toEqual(Object.keys(atlas).sort());
  });
});
