/**
 * The authoring ghost for the **tile brush** (`terrain-tile-types` Phase 4.2): a tile paint previews
 * as the tile's own swatch (`terrain-tile-art` 5.5) — the spec carries the cell the press would write
 * — and the add-vs-remove read follows the same tile-reference toggle the commit uses. Erase stays red.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type TerrainMap } from "@lancer-vtt/domain";
import { squareKey } from "@lancer-vtt/space";
import { authoringPreviewSpecs } from "./authoringPreviewSpecs";
import { PREVIEW_ADD_FILL, REMOVE_FILL } from "./constants";

function boxSpec(args: { tile: Parameters<typeof authoringPreviewSpecs>[0]["tile"]; terrain?: TerrainMap; erase?: boolean }) {
  const [spec] = authoringPreviewSpecs({
    tileBoxPreview: { start: squareCell(0, 0), end: squareCell(1, 1), erase: args.erase ?? false },
    tilePreview: null,
    hoverCell: null,
    hoverTarget: null,
    wallPreview: null,
    roomPreview: null,
    brush: "tile",
    terrain: args.terrain ?? {},
    tile: args.tile,
    coverGrade: "hard",
    hazard: "kinetic",
    wallHeight: "full",
    wallCoverGrade: "soft",
    cols: 10,
    rows: 10,
    edges: {},
  });
  if (!spec || spec.kind !== "box") throw new Error("expected one box spec");
  return spec;
}

function cellsSpec(args: { brush: "tile" | "cover"; tile?: Parameters<typeof authoringPreviewSpecs>[0]["tile"] }) {
  const target = args.brush === "tile" ? { tile: args.tile ?? "mud" } : ({ tile: "custom", properties: { cover: "soft" } } as const);
  const [spec] = authoringPreviewSpecs({
    tileBoxPreview: null,
    tilePreview: { cells: [squareCell(2, 2), squareCell(3, 2)], target },
    hoverCell: null,
    hoverTarget: null,
    wallPreview: null,
    roomPreview: null,
    brush: args.brush,
    terrain: {},
    tile: args.tile ?? "mud",
    coverGrade: "soft",
    hazard: "kinetic",
    wallHeight: "full",
    wallCoverGrade: "soft",
    cols: 10,
    rows: 10,
    edges: {},
  });
  if (!spec || spec.kind !== "cells") throw new Error("expected one cells spec");
  return spec;
}

describe("tile brush preview", () => {
  test("a tile box previews as the tile's swatch over the add tint", () => {
    const spec = boxSpec({ tile: "boulders" });
    expect(spec.swatch).toEqual({ tile: "boulders" });
    expect(spec.fill).toBe(PREVIEW_ADD_FILL);
    expect(boxSpec({ tile: "lava-field" }).swatch).toEqual({ tile: "lava-field" });
  });

  test("a stroke carries the cell it would write: a tile, or a custom brush's composed cell", () => {
    const tile = cellsSpec({ brush: "tile", tile: "scree" });
    expect(tile.add).toBe(true);
    expect(tile.swatch).toEqual({ tile: "scree" });
    expect(cellsSpec({ brush: "cover" }).swatch).toEqual({ tile: "custom", properties: { cover: "soft" } });
  });

  test("pressing on the tile already there previews a removal (the toggle-off), with no swatch", () => {
    const terrain: TerrainMap = { [squareKey(squareCell(0, 0))]: { tile: "mud" } };
    expect(boxSpec({ tile: "mud", terrain }).fill).toBe(REMOVE_FILL);
    expect(boxSpec({ tile: "mud", terrain }).swatch).toBeNull();
    // A different tile with the same mechanics is a repaint, not a removal.
    expect(boxSpec({ tile: "scree", terrain }).swatch).toEqual({ tile: "scree" });
  });

  test("open ground previews a removal", () => {
    expect(boxSpec({ tile: "open-ground" }).fill).toBe(REMOVE_FILL);
    expect(boxSpec({ tile: "open-ground" }).swatch).toBeNull();
  });
});
