/** Where the Inspect readout sits: beside the cell, never over it (`InspectReadoutFrame.tsx`). */
import { describe, expect, test } from "bun:test";
import { INSPECT_GAP_PX, inspectPlacement } from "./InspectReadoutFrame";

const STAGE = { width: 1000, height: 600 };
const BOX = { width: 200, height: 120 };
const overlaps = (cell: { left: number; top: number; size: number }, at: { left: number; top: number }) =>
  at.left < cell.left + cell.size && at.left + BOX.width > cell.left && at.top < cell.top + cell.size && at.top + BOX.height > cell.top;

describe("inspectPlacement", () => {
  test("right of the cell, level with its top, when there is room", () => {
    const cell = { left: 100, top: 200, size: 40 };
    expect(inspectPlacement(cell, BOX, STAGE)).toEqual({ left: 140 + INSPECT_GAP_PX, top: 200 });
  });

  test("flips left of the cell near the stage's right edge", () => {
    const cell = { left: 900, top: 200, size: 40 };
    const at = inspectPlacement(cell, BOX, STAGE);
    expect(at.left).toBe(900 - INSPECT_GAP_PX - BOX.width);
    expect(overlaps(cell, at)).toBe(false);
  });

  test("stays inside the stage near its bottom, still clear of the cell", () => {
    const cell = { left: 100, top: 560, size: 40 };
    const at = inspectPlacement(cell, BOX, STAGE);
    expect(at.top).toBe(STAGE.height - BOX.height - INSPECT_GAP_PX);
    expect(overlaps(cell, at)).toBe(false);
  });

  test("never covers the cell at any zoom across the stage", () => {
    for (const size of [8, 40, 160]) {
      for (let left = 0; left < STAGE.width; left += 37) {
        for (let top = 0; top < STAGE.height; top += 53) {
          const cell = { left, top, size };
          expect(overlaps(cell, inspectPlacement(cell, BOX, STAGE))).toBe(false);
        }
      }
    }
  });
});
