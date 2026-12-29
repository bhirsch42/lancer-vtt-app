import { describe, expect, test } from "bun:test";
import { fadeAt } from "./diceFade";

// The fade itself just drives material opacity (see DiceStage.ts's buildMesh), so there's no
// render-loop machinery to test headlessly — this pure progress ramp is the whole contract.

describe("fadeAt", () => {
  test("starts fully opaque at the top of the linger window", () => {
    expect(fadeAt(0, 600)).toBe(0);
  });

  test("is fully faded once the linger window has elapsed", () => {
    expect(fadeAt(600, 600)).toBe(1);
  });

  test("ramps monotonically in between", () => {
    expect(fadeAt(150, 600)).toBeCloseTo(0.25, 5);
    expect(fadeAt(300, 600)).toBeCloseTo(0.5, 5);
    expect(fadeAt(450, 600)).toBeCloseTo(0.75, 5);
  });

  test("clamps past the end of the window rather than overshooting 1", () => {
    expect(fadeAt(5000, 600)).toBe(1);
  });

  test("clamps a negative elapsed (clock skew) to 0 rather than going negative", () => {
    expect(fadeAt(-50, 600)).toBe(0);
  });

  test("degenerates to an immediate full fade for a non-positive linger window", () => {
    expect(fadeAt(1, 0)).toBe(1);
    expect(fadeAt(0, 0)).toBe(0);
    expect(fadeAt(1, -10)).toBe(1);
  });
});
