/**
 * {@link unitColumnTop} (`projects/unit-panel.md` 1.2): the unit column (x 16 to 296 at the card's
 * 280px) starts at the stage's top, and drops below the round header wherever the header reaches
 * over it. Boxes are in the stage's own coordinates.
 */
import { describe, expect, test } from "bun:test";
import { unitColumnTop } from "./UnitColumn";

const OVER = { left: 200, right: 760, top: 0, bottom: 46 };
const CLEAR = { left: 360, right: 920, top: 0, bottom: 46 };

describe("unitColumnTop", () => {
  test("a header over the column's span: the column starts 8px under it", () => {
    expect(unitColumnTop({ header: OVER, columnWidth: 280 })).toBe(54);
  });
  test("a header that starts past the column: the column starts at the stage's top", () => {
    expect(unitColumnTop({ header: CLEAR, columnWidth: 280 })).toBe(16);
  });
  test("a column wide enough to reach the header drops under it", () => {
    expect(unitColumnTop({ header: CLEAR, columnWidth: 440 })).toBe(54);
  });
  test("no header mounted: the stage's top", () => {
    expect(unitColumnTop({ header: null, columnWidth: 280 })).toBe(16);
  });
  test("a header shorter than the edge never lifts the column above it", () => {
    expect(unitColumnTop({ header: { ...OVER, bottom: 4 }, columnWidth: 280 })).toBe(16);
  });
});
