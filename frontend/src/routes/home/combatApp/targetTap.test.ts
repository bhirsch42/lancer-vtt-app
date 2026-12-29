/**
 * The touch two-tap rule (`projects/target-mini-forecasts.md` 2.1): a mouse click commits; the
 * first tap on a legal target expands its forecast and a second tap on the same target commits.
 */
import { describe, expect, test } from "bun:test";
import { targetTapStep } from "./targetTap";

const step = (pointerType: string | null, expandedId: string | null, hasForecast = true) => targetTapStep({ pointerType, targetId: "h1", expandedId, hasForecast });

describe("targetTapStep", () => {
  test("a mouse click commits at once, card open or not", () => {
    expect(step("mouse", null)).toBe("commit");
    expect(step("mouse", "h1")).toBe("commit");
    expect(step("mouse", "h2")).toBe("commit");
  });

  test("a pen hovers, so it commits like a mouse", () => {
    expect(step("pen", null)).toBe("commit");
  });

  test("no pointer seen (a synthetic click) commits", () => {
    expect(step(null, null)).toBe("commit");
  });

  test("touch: the first tap expands, the second tap on the same target commits", () => {
    expect(step("touch", null)).toBe("expand");
    expect(step("touch", "h1")).toBe("commit");
  });

  test("touch: a tap on another target moves the card there instead of firing", () => {
    expect(step("touch", "h2")).toBe("expand");
  });

  test("touch: a target with no forecast to expand commits on the first tap", () => {
    expect(step("touch", null, false)).toBe("commit");
  });
});
