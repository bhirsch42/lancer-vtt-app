/** The Measure tool's pure ruler transitions (`measureTool.ts`) and its readout wording. */
import { describe, expect, test } from "bun:test";
import { squareCell } from "@lancer-vtt/domain";
import { MEASURE_CLICK_SLOP_PX, isMeasureDrag, measureEndFor, measureMove, measurePress, measureReadout, measureRelease, type MeasureEnd, type MeasureRuler } from "./measureTool";

const cell = (x: number, y: number): MeasureEnd => ({ cell: squareCell(x, y) });
const unit = (id: string): MeasureEnd => ({ unit: id });

describe("the rail ruler (developer, 2026-09-28: it never sits on the board untouched)", () => {
  test("press, drag, release: the line follows the drag and the release dismisses it", () => {
    let r: MeasureRuler | null = measurePress(null, unit("barb"));
    expect(r).toEqual({ from: unit("barb"), to: unit("barb"), phase: "dragging" });
    r = measureMove(r, cell(4, 4));
    r = measureMove(r, cell(7, 8));
    expect(r?.to).toEqual(cell(7, 8));
    expect(measureRelease(r, true)).toBeNull();
  });

  test("click, move, click: the end follows the pointer and the second click dismisses it", () => {
    let r: MeasureRuler | null = measureRelease(measurePress(null, cell(1, 1)), false);
    expect(r).toEqual({ from: cell(1, 1), to: cell(1, 1), phase: "open" });
    r = measureMove(r, unit("ronin"));
    expect(r).toEqual({ from: cell(1, 1), to: unit("ronin"), phase: "open" });
    r = measurePress(r, unit("ronin"));
    expect(r).toBeNull();
    // The dismissing click's own release starts nothing.
    expect(measureRelease(r, false)).toBeNull();
  });

  test("a release with no press in flight changes nothing", () => {
    const open = measureRelease(measurePress(null, cell(1, 1)), false);
    expect(measureRelease(open, true)).toBe(open);
    expect(measureRelease(null, true)).toBeNull();
  });

  test("touch, tap then tap: the second touch closes the ruler on the finger, the lift leaves it fading, and a new press starts fresh", () => {
    let r: MeasureRuler | null = measureRelease(measurePress(null, cell(1, 1), true), false);
    expect(r).toEqual({ from: cell(1, 1), to: cell(1, 1), phase: "open" });
    r = measurePress(r, cell(4, 1), true);
    expect(r).toEqual({ from: cell(1, 1), to: cell(4, 1), phase: "closing" });
    r = measureMove(r, cell(5, 2));
    expect(r?.to).toEqual(cell(5, 2));
    r = measureRelease(r, false);
    expect(r).toEqual({ from: cell(1, 1), to: cell(5, 2), phase: "fading" });
    expect(measureMove(r, cell(9, 9))).toBe(r);
    expect(measurePress(r, cell(7, 7), true)).toEqual({ from: cell(7, 7), to: cell(7, 7), phase: "dragging" });
  });

  test("touch press-drag: the lift dismisses it, as a mouse drag's release does", () => {
    const r = measureMove(measurePress(null, cell(1, 1), true), cell(4, 4));
    expect(measureRelease(r, true)).toBeNull();
  });

  test(`a press and release more than ${MEASURE_CLICK_SLOP_PX} screen px apart is a drag; within it, a click`, () => {
    expect(isMeasureDrag({ x: 100, y: 100 }, { x: 100 + MEASURE_CLICK_SLOP_PX, y: 100 })).toBe(false);
    expect(isMeasureDrag({ x: 100, y: 100 }, { x: 104, y: 104 })).toBe(false);
    expect(isMeasureDrag({ x: 100, y: 100 }, { x: 100, y: 101 + MEASURE_CLICK_SLOP_PX })).toBe(true);
    expect(isMeasureDrag({ x: 100, y: 100 }, { x: 105, y: 105 })).toBe(true);
  });

  test("a move to another cell of the same unit moves the end (the ruler anchors on the pointed cell)", () => {
    const r = measurePress(null, cell(0, 0));
    const onUnit = measureMove(r, measureEndFor("big", squareCell(4, 4)));
    expect(measureMove(onUnit, measureEndFor("big", squareCell(4, 4)))).toBe(onUnit);
    expect(measureMove(onUnit, measureEndFor("big", squareCell(5, 4)))?.to).toEqual({ unit: "big", at: squareCell(5, 4) });
  });

  test("a move inside the same end returns the same ruler, so nothing redraws", () => {
    const r = measurePress(null, cell(0, 0));
    expect(measureMove(r, cell(0, 0))).toBe(r);
    const onUnit = measureMove(r, unit("a"));
    expect(measureMove(onUnit, unit("a"))).toBe(onUnit);
    expect(measureMove(null, cell(1, 1))).toBeNull();
  });
});

describe("the hold ruler", () => {
  test("its end follows the pointer", () => {
    const h = { from: unit("a"), to: unit("a") };
    expect(measureMove(h, cell(5, 5))).toEqual({ from: unit("a"), to: cell(5, 5) });
  });
});

describe("the pointer's end", () => {
  test("a unit under the pointer binds with the pointed cell as `at`; bare ground is the cell", () => {
    expect(measureEndFor("big", squareCell(4, 5))).toEqual({ unit: "big", at: squareCell(4, 5) });
    expect(measureEndFor(null, squareCell(4, 5))).toEqual({ cell: squareCell(4, 5) });
  });
});

describe("the readout", () => {
  test("reads like `lvtt encounter measure`", () => {
    expect(measureReadout({ distance: 7, range: 7, sight: { visible: true, cover: "soft" } })).toBe("7 spaces · line of sight · soft cover");
    expect(measureReadout({ distance: 1, range: 1, sight: { visible: true, cover: "none" } })).toBe("1 space · line of sight · no cover");
    expect(measureReadout({ distance: 4, range: 4, sight: { visible: false, cover: "hard" } })).toBe("4 spaces · no line of sight");
  });

  test("names the unit range when the pointed cells read further than the footprints' nearest edges", () => {
    expect(measureReadout({ distance: 5, range: 4, sight: { visible: true, cover: "none" } })).toBe("5 spaces · range 4 · line of sight · no cover");
  });
});
