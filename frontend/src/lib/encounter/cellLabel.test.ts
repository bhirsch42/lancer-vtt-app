/**
 * `cellLabel` proofs — the ABSOLUTE values of the board-style cell label, pinned as literals rather
 * than re-derived from the formatter under test. An off-by-one row or a wrong wrap past `Z` would
 * make every advisor suggestion point at a plausible-looking wrong cell.
 *
 * The expectations below are read off the board's own ruler (`pixiCombatBoard.ts`'s `buildBoard`:
 * cells draw at `(x*CELL, y*CELL)`, column `c` is labelled `columnLabel(c)`, row `r` is labelled
 * `String(r+1)`) — so engine `(0,0)` is `A1`, NOT `A0` and NOT `B1`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, hexCell, squareCell, worldFor, type EncounterState } from "@lancer-vtt/domain";
import { cellLabel, columnLabel } from "./cellLabel";

const squareArena = (): EncounterState => emptyEncounter("e", "Arena", "2d-square");
const hexArena = (): EncounterState => emptyEncounter("e", "Arena", "2d-hex");

describe("columnLabel — spreadsheet-style, bijective base-26", () => {
  test("single letters cover 0..25", () => {
    expect(columnLabel(0)).toBe("A");
    expect(columnLabel(1)).toBe("B");
    expect(columnLabel(25)).toBe("Z");
  });

  test("wraps to two letters past Z the way a spreadsheet does — 26 is AA, not BA or A0", () => {
    expect(columnLabel(26)).toBe("AA");
    expect(columnLabel(27)).toBe("AB");
    expect(columnLabel(51)).toBe("AZ");
    expect(columnLabel(52)).toBe("BA");
    expect(columnLabel(701)).toBe("ZZ");
    expect(columnLabel(702)).toBe("AAA");
  });
});

describe("cellLabel — letter column + number row, on the board's origin", () => {
  test("the origin cell is A1 — the column letter is zero-derived, the row number is one-based", () => {
    expect(cellLabel(squareArena(), squareCell(0, 0))).toBe("A1");
  });

  test("a mid-board cell reads column-then-row", () => {
    // x=6 ⇒ the 7th column ⇒ "G"; y=4 ⇒ the 5th row ⇒ "5".
    expect(cellLabel(squareArena(), squareCell(6, 4))).toBe("G5");
    expect(cellLabel(squareArena(), squareCell(2, 0))).toBe("C1");
    expect(cellLabel(squareArena(), squareCell(0, 11))).toBe("A12");
  });

  test("labels an untagged, world-derived cell — the tag is NOT what picks the format", () => {
    // Cells the world geometry returns are structurally right but need not carry `grid` at runtime
    // (`Cell`'s own doc). The advisor's destinations are exactly these, so a tag-driven branch would
    // silently drop them to the raw-key fallback — this pins that they don't.
    const untagged = { x: 3, y: 7 } as ReturnType<typeof squareCell>;
    expect(cellLabel(squareArena(), untagged)).toBe("D8");
  });

  test("a hex encounter falls back to the world key — the board prints no lettered ruler for hex", () => {
    const state = hexArena();
    const cell = hexCell(1, -2);
    expect(cellLabel(state, cell)).toBe(worldFor(state).key(cell));
  });
});
