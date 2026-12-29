/** {@link heightSlide} (`projects/unit-panel.md` 1.5): when the menu's stack slides, and when it snaps. */
import { describe, expect, test } from "bun:test";
import { HEIGHT_SLIDE, heightSlide } from "./useAnimatedHeight";

describe("heightSlide", () => {
  test("a taller screen slides from the current height to the new one on a plain ease-out", () => {
    expect(heightSlide({ current: 260, target: 420, reduced: false })).toEqual({ from: 260, to: 420, transition: "height 200ms ease-out" });
    expect(HEIGHT_SLIDE).not.toContain("cubic-bezier");
  });
  test("a shorter screen slides down the same way", () => {
    expect(heightSlide({ current: 420, target: 260, reduced: false })).toEqual({ from: 420, to: 260, transition: HEIGHT_SLIDE });
  });
  test("reduced motion: no slide, so no transition is ever set", () => {
    expect(heightSlide({ current: 260, target: 420, reduced: true })).toBeNull();
  });
  test("a sub-pixel change is layout noise, not a slide", () => {
    expect(heightSlide({ current: 260, target: 260.4, reduced: false })).toBeNull();
  });
});
