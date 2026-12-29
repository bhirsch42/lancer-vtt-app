/**
 * Apparent die-size guard. The overlay's top-down orthographic camera maps `2 * VIEW_HALF_MIN`
 * world units onto the **shorter** viewport dimension, and a die is `2 * RADIUS` units across —
 * so a die occupies `2*RADIUS / (2*VIEW_HALF_MIN)` of the shorter screen dimension on ANY aspect
 * ratio. This pins that fraction under a ceiling so nobody silently zooms the camera in and
 * reintroduces enormous dice. At RADIUS=1.5 / VIEW_HALF_MIN=16 a die sits at ~9.4%; halving the
 * half-extent to 8 would put it at 18.75% of viewport height, and worse on a tall window. The
 * exact value is a judgment call the developer eyeball-confirms; this test only guards the bounds.
 */
import { describe, expect, test } from "bun:test";
import { RADIUS, VIEW_HALF_MIN } from "./DiceStage";

describe("die apparent size", () => {
  test("a die is a sensible fraction of the shorter viewport dimension", () => {
    const fraction = (2 * RADIUS) / (2 * VIEW_HALF_MIN);
    // Ceiling: keep dice comfortably under ~1/9 of the shorter screen dimension.
    expect(fraction).toBeLessThanOrEqual(0.11);
    // Floor: not so tiny they're hard to read (guards an over-correction).
    expect(fraction).toBeGreaterThanOrEqual(0.06);
  });
});
