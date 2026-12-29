import { describe, expect, test } from "bun:test";
import { terrainMechanicsRegions, type TerrainMap } from "@lancer-vtt/domain";
import { CELL } from "./combatCells";
import { mechanicsLabelText, mechanicsLabelWidth, piecesContaining, terrainMechanicsPieces } from "./terrainMechanics";

const board = { width: 20, height: 10 };
const row = (y: number, x0: number, x1: number): string[] => Array.from({ length: x1 - x0 + 1 }, (_, i) => `${x0 + i},${y}`);

describe("terrainMechanicsPieces", () => {
  test("pieces by property set, each with its run through the label cell", () => {
    const terrain: TerrainMap = {};
    for (const k of row(0, 0, 1)) terrain[k] = { tile: "mud" };
    for (const k of [...row(2, 3, 9), ...row(3, 3, 9), ...row(4, 3, 9)]) terrain[k] = { tile: "thick-brush" };
    const pieces = terrainMechanicsPieces(terrain, board);
    expect(pieces.map((p) => [p.label, p.compact, p.labelCell, p.runCells])).toEqual([
      ["DIFFICULT · SOFT COVER", "DIF·SOFT", "4,3", 7],
      ["DIFFICULT", "DIF", "0,0", 2],
    ]);
  });
});

describe("mechanicsLabelText", () => {
  const piece = { label: "DIFFICULT · SOFT COVER", compact: "DIF·SOFT", cells: [], labelCell: "0,0", runCells: 4 };
  // The full label needs this many cells of run at scale 1.
  const cellsNeeded = mechanicsLabelWidth(piece.label) / CELL;

  test("shows the full label when it fits across the run on screen", () => {
    expect(mechanicsLabelText(piece, cellsNeeded / piece.runCells)).toBe(piece.label);
    expect(mechanicsLabelText(piece, 2)).toBe(piece.label);
  });

  test("drops to the compact form when the run is too narrow on screen", () => {
    expect(mechanicsLabelText(piece, (cellsNeeded / piece.runCells) * 0.99)).toBe(piece.compact);
    expect(mechanicsLabelText({ ...piece, runCells: 1 }, 1)).toBe(piece.compact);
  });

  test("a lone cell keeps its compact label even when it doesn't fit", () => {
    expect(mechanicsLabelText({ ...piece, runCells: 1 }, 0.1)).toBe(piece.compact);
  });
});

describe("piecesContaining", () => {
  // Thick brush (difficult + soft cover) beside mud (difficult), with open ground past both.
  const terrain: TerrainMap = {};
  for (const k of row(0, 0, 2)) terrain[k] = { tile: "thick-brush" };
  for (const k of row(0, 3, 5)) terrain[k] = { tile: "mud" };

  test("a cell in one group outlines just that group", () => {
    const pieces = terrainMechanicsPieces(terrain, board);
    expect(piecesContaining(pieces, "1,0").map((p) => p.label)).toEqual(["DIFFICULT · SOFT COVER"]);
    expect(piecesContaining(pieces, "4,0").map((p) => p.label)).toEqual(["DIFFICULT"]);
  });

  test("a cell in two groups outlines both", () => {
    // By property, a brush cell sits in the difficult layer (brush + mud) and the soft-cover layer.
    const layers = terrainMechanicsRegions(terrain, board, { by: "property" });
    expect(piecesContaining(layers, "1,0").map((p) => p.key).sort()).toEqual(["difficult", "soft-cover"]);
    expect(piecesContaining(layers, "4,0").map((p) => p.key)).toEqual(["difficult"]);
  });

  test("a cell in no group outlines none", () => {
    expect(piecesContaining(terrainMechanicsPieces(terrain, board), "8,5")).toEqual([]);
  });
});
