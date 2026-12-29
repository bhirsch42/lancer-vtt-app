import { describe, expect, test } from "bun:test";
import { PAD_LEFT, PAD_TOP } from "../../routes/home/windowGeometry";
import { inspectorSpec } from "./combatInspector";
import type { CombatWindowSpec } from "./windows";
import { firstOpenGeometry, LANE_GUTTER, LANE_MIN_W, windowLane, type Lane, type Span } from "./windowLane";

// COMBAT.app's PLAY layout at the two viewports the tracker names: the stage, COMMS (320px) on the
// right, and the unit column 16px into the stage, 280px wide (the unit panel's card; the command menu
// above it is 272). The `rail: true` cases model an extra 274px left-column span (the TURN rail's
// footprint, retired by `decisions/0190`), which keeps `windowLane` proven for a left column wider
// than the unit column; the live layout is `rail: false`.
const TURN_RAIL: Span = { left: 0, right: 274 };
const STAGE_TOP = 40;
const stageAt = (vpW: number, railOpen: boolean): Span & { top: number } => ({ left: railOpen ? TURN_RAIL.right : 0, right: vpW - 320, top: STAGE_TOP });
const columnIn = (stage: Span): Span => ({ left: stage.left + 16, right: stage.left + 16 + 280 });

const laneFor = (vpW: number, opts: { rail: boolean; column: boolean; right?: Span[] }): Lane => {
  const stage = stageAt(vpW, opts.rail);
  const leftColumn = [...(opts.rail ? [TURN_RAIL] : []), ...(opts.column ? [columnIn(stage)] : [])];
  return windowLane({ stage, leftColumn, rightColumn: opts.right ?? [] });
};

/** The card's left edge a placed spec opens at (the spec's x is the padded outer box). */
const cardLeft = (spec: { defaultPos: { x: number } }) => spec.defaultPos.x + PAD_LEFT;

const MECH = inspectorSpec("m1", 0, { kind: "mech" }); // the 500px unit sheet

describe("windowLane", () => {
  test("runs from the rightmost left-column edge to the stage's right edge, with a gutter each side", () => {
    expect(laneFor(1280, { rail: true, column: false })).toEqual({ left: 274 + LANE_GUTTER, right: 960 - LANE_GUTTER, top: STAGE_TOP });
    expect(laneFor(1280, { rail: true, column: true })).toEqual({ left: 570 + LANE_GUTTER, right: 960 - LANE_GUTTER, top: STAGE_TOP });
    expect(laneFor(1600, { rail: true, column: true })).toEqual({ left: 570 + LANE_GUTTER, right: 1280 - LANE_GUTTER, top: STAGE_TOP });
  });

  test("with the TURN rail closed the lane starts at the stage's edge", () => {
    expect(laneFor(1280, { rail: false, column: false }).left).toBe(LANE_GUTTER);
    expect(laneFor(1280, { rail: false, column: true }).left).toBe(296 + LANE_GUTTER);
  });

  test("chrome hanging over the stage (the round header) lowers the lane's top", () => {
    const stage = stageAt(1600, false);
    expect(windowLane({ stage, leftColumn: [], rightColumn: [], above: [{ bottom: STAGE_TOP + 64 }] }).top).toBe(STAGE_TOP + 64 + LANE_GUTTER);
  });

  test("a right-column member ends the lane at its left edge", () => {
    const rail: Span = { left: 904, right: 960 };
    expect(laneFor(1280, { rail: true, column: false, right: [rail] }).right).toBe(904 - LANE_GUTTER);
  });
});

describe("firstOpenGeometry", () => {
  test("1600: a mech sheet opens clear of the unit column at its default width", () => {
    const lane = laneFor(1600, { rail: true, column: true });
    const placed = firstOpenGeometry(MECH, lane);
    expect(cardLeft(placed)).toBe(lane.left);
    expect(placed.defaultSize.w).toBe(500);
    expect(placed.defaultPos.y).toBe(MECH.defaultPos.y);
  });

  test("1366: a mech sheet narrows to the lane rather than cover the unit column", () => {
    const lane = laneFor(1366, { rail: true, column: true });
    const placed = firstOpenGeometry(MECH, lane);
    expect(cardLeft(placed)).toBe(lane.left);
    expect(placed.defaultSize.w).toBe(lane.right - lane.left);
    expect(placed.defaultSize.h).toBe(MECH.defaultSize.h);
  });

  test("1280 with the unit column empty: the window opens right of the TURN rail", () => {
    const lane = laneFor(1280, { rail: true, column: false });
    const placed = firstOpenGeometry(MECH, lane);
    expect(cardLeft(placed)).toBe(274 + LANE_GUTTER);
    // The 500px sheet fits this lane, so it keeps its own width.
    expect(lane.right - lane.left).toBeGreaterThan(MECH.defaultSize.w);
    expect(placed.defaultSize.w).toBe(MECH.defaultSize.w);
  });

  test("below the floor the window keeps 360px and overhangs the right column, never the unit column", () => {
    const lane = laneFor(1280, { rail: true, column: true, right: [{ left: 904, right: 960 }] });
    expect(lane.right - lane.left).toBeLessThan(LANE_MIN_W);
    const placed = firstOpenGeometry(MECH, lane);
    expect(placed.defaultSize.w).toBe(LANE_MIN_W);
    expect(cardLeft(placed)).toBe(lane.left);
  });

  test("the cascade stagger survives where the lane has room", () => {
    const lane = laneFor(1600, { rail: true, column: false });
    const first = firstOpenGeometry(inspectorSpec("c1", 0), lane);
    const second = firstOpenGeometry(inspectorSpec("c2", 1), lane);
    expect(cardLeft(first)).toBe(lane.left);
    expect(second.defaultPos.x - first.defaultPos.x).toBe(28);
    expect(second.defaultPos.y - first.defaultPos.y).toBe(28);
  });

  test("a window that fills the lane keeps the y stagger and pins x to the lane's left edge", () => {
    const lane = laneFor(1280, { rail: true, column: true });
    const first = firstOpenGeometry(inspectorSpec("m1", 0, { kind: "mech" }), lane);
    const second = firstOpenGeometry(inspectorSpec("m2", 1, { kind: "mech" }), lane);
    expect(cardLeft(second)).toBe(lane.left);
    expect(second.defaultPos.y - first.defaultPos.y).toBe(28);
  });

  test("y stays the spec's unless the lane's top is lower, then the card opens at the lane's top", () => {
    const lane = laneFor(1600, { rail: false, column: false });
    expect(firstOpenGeometry(MECH, lane).defaultPos.y).toBe(MECH.defaultPos.y);
    const low = { ...lane, top: 300 };
    expect(firstOpenGeometry(MECH, low).defaultPos.y + PAD_TOP).toBe(300);
  });

  test("a singleton's offset shifts left to fit, but not past the lane's left edge", () => {
    // The shape of the retired prompt window (THE ACTION ASKS docked in `website-shell` 4.2).
    const SINGLETON: CombatWindowSpec = { id: "singleton", defaultPos: { x: 440, y: 240 }, defaultSize: { w: 380, h: 220 } };
    const lane = laneFor(1280, { rail: true, column: false });
    const placed = firstOpenGeometry(SINGLETON, lane);
    expect(cardLeft(placed)).toBe(lane.right - SINGLETON.defaultSize.w);
    expect(cardLeft(placed)).toBeGreaterThanOrEqual(lane.left);
    const wide = laneFor(1600, { rail: true, column: false });
    expect(cardLeft(firstOpenGeometry(SINGLETON, wide))).toBe(wide.left + SINGLETON.defaultPos.x);
  });
});
