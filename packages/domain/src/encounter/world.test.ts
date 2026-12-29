/**
 * The per-encounter spatial PORT (`worldFor` + the two adapter arms). Proves: (1) the hex arm
 * bounds on the `mapRadius` disk and answers `regionDistance`; (2) the square arm is square
 * Chebyshev geometry with a `gridWidth × gridHeight` rectangle bound and `regionDistance` over
 * square cells; (3) `worldFor` routes each `gridMode` to its matching arm.
 */
import { describe, expect, test } from "bun:test";
import { cellRegion, squareKey, type Square } from "@lancer-vtt/space";
import { emptyEncounter } from "./migrate";
import { hexWorldFor, squareWorldFor, worldFor } from "./world";
import { hexCell, squareCell, type EncounterState } from "./types";

const base = (over: Partial<EncounterState> = {}): EncounterState => ({
  ...emptyEncounter("e", "E"),
  ...over,
});

describe("hexWorldFor — the hex arm (live today)", () => {
  test("inBounds is the mapRadius disk", () => {
    const w = hexWorldFor(base({ mapRadius: 2 }));
    expect(w.inBounds(hexCell(0, 0, 0))).toBe(true);
    expect(w.inBounds(hexCell(2, 0, -2))).toBe(true);
    expect(w.inBounds(hexCell(3, 0, -3))).toBe(false);
  });

  test("regionDistance is the min footprint-to-footprint distance (B2)", () => {
    const w = hexWorldFor(base());
    const a = w.footprint(hexCell(0, 0, 0), 1);
    const b = w.footprint(hexCell(3, 0, -3), 1);
    expect(w.regionDistance(a, b)).toBe(3);
  });

  test("worldFor routes a 2d-hex mode to the hex arm (disk bound + hex distance)", () => {
    const w = worldFor(base({ gridMode: "2d-hex" }));
    expect(w.inBounds(hexCell(0, 0, 0))).toBe(true);
    // Hex distance (not Chebyshev) confirms the hex arm is live.
    expect(w.distance(hexCell(0, 0, 0), hexCell(2, -1, -1))).toBe(2);
  });

  test("worldFor routes a 2d-square mode to the SQUARE arm (Phase 3.1 flip — live now)", () => {
    // A 2d-square encounter binds the square world (Chebyshev / rectangle bound), not the hex arm.
    const w = worldFor(base({ gridMode: "2d-square", gridWidth: 8, gridHeight: 8 }));
    // Square geometry: Chebyshev distance (max), 8 neighbours.
    expect(w.distance(squareCell(0, 0), squareCell(3, 2))).toBe(3);
    expect(w.neighbors(squareCell(0, 0))).toHaveLength(8);
    // Rectangle bound (not a hex disk): (7,7) in, (8,0) out.
    expect(w.inBounds(squareCell(7, 7))).toBe(true);
    expect(w.inBounds(squareCell(8, 0))).toBe(false);
  });
});

describe("squareWorldFor — the square arm (built + proven, held until Phase 3.1)", () => {
  test("inBounds is the gridWidth × gridHeight rectangle", () => {
    const w = squareWorldFor(base({ gridWidth: 4, gridHeight: 3 }));
    expect(w.inBounds({ x: 0, y: 0 })).toBe(true);
    expect(w.inBounds({ x: 3, y: 2 })).toBe(true);
    expect(w.inBounds({ x: 4, y: 0 })).toBe(false); // x == width is off
    expect(w.inBounds({ x: 0, y: 3 })).toBe(false); // y == height is off
    expect(w.inBounds({ x: -1, y: 0 })).toBe(false);
  });

  test("geometry is square Chebyshev (8-neighbour)", () => {
    const w = squareWorldFor(base({ gridWidth: 8, gridHeight: 8 }));
    expect(w.distance({ x: 0, y: 0 }, { x: 3, y: 2 })).toBe(3); // Chebyshev max(3,2)
    expect(w.neighbors({ x: 0, y: 0 })).toHaveLength(8);
  });

  test("regionDistance over square footprints (B2)", () => {
    const w = squareWorldFor(base({ gridWidth: 16, gridHeight: 16 }));
    const a = w.footprint({ x: 0, y: 0 }, 1);
    const b = w.footprint({ x: 5, y: 0 }, 1);
    expect(w.regionDistance(a, b)).toBe(5);
    // Empty region → Infinity (the "no answer" sentinel).
    const empty = cellRegion<Square>([], squareKey);
    expect(w.regionDistance(a, empty)).toBe(Infinity);
  });
});
