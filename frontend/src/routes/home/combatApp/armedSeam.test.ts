/** The one-armed-thing transition (`decisions/0189` point 5): arming any layer-3 member disarms the others. */
import { describe, expect, test } from "bun:test";
import { disarmOnArm, type BoardArmed } from "./armedSeam";

const armed = (on: Partial<BoardArmed> = {}): BoardArmed => ({ aim: false, draw: false, terrain: false, measure: false, inspect: false, ...on });

describe("disarmOnArm", () => {
  test("arming an aim with Draw armed disarms Draw", () => {
    expect(disarmOnArm(armed({ draw: true }), armed({ draw: true, aim: true }))).toEqual(["draw"]);
  });

  test("arming Draw with an aim armed disarms the aim", () => {
    expect(disarmOnArm(armed({ aim: true }), armed({ aim: true, draw: true }))).toEqual(["aim"]);
  });

  test("arming a terrain tool disarms the aim and Draw", () => {
    expect(disarmOnArm(armed({ aim: true, draw: true }), armed({ aim: true, draw: true, terrain: true }))).toEqual(["aim", "draw"]);
  });

  test("arming Measure disarms the aim", () => {
    expect(disarmOnArm(armed({ aim: true }), armed({ aim: true, measure: true }))).toEqual(["aim"]);
  });

  test("arming an aim disarms Measure", () => {
    expect(disarmOnArm(armed({ measure: true }), armed({ measure: true, aim: true }))).toEqual(["measure"]);
  });

  test("arming Inspect disarms Measure and Draw", () => {
    expect(disarmOnArm(armed({ measure: true, draw: true }), armed({ measure: true, draw: true, inspect: true }))).toEqual(["draw", "measure"]);
  });

  test("arming an aim disarms Inspect", () => {
    expect(disarmOnArm(armed({ inspect: true }), armed({ inspect: true, aim: true }))).toEqual(["inspect"]);
  });

  test("re-arming an aim that stays armed (a new weapon) disarms nothing", () => {
    expect(disarmOnArm(armed({ aim: true, draw: true }), armed({ aim: true, draw: true }))).toEqual([]);
  });

  test("a disarm arms nothing, so it disarms nothing else", () => {
    expect(disarmOnArm(armed({ aim: true, draw: true }), armed({ draw: true }))).toEqual([]);
  });

  test("arming with nothing else armed disarms nothing", () => {
    expect(disarmOnArm(armed(), armed({ aim: true }))).toEqual([]);
  });
});
