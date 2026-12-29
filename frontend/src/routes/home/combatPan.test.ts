/**
 * Unit coverage for the board's pan-button rules (`combatPan.ts`). Only the button decisions are
 * pinned here — the pan *math* is the shared `beginPan`/`onPanMove` path — because that's what a
 * headless tier can prove about the gesture. The interaction itself (does the board move under a
 * right-drag) is browser-tier and owed as a manual check.
 *
 * The expected values are derived from the DOM's own button numbering (`MouseEvent.button`: 0 =
 * primary/left, 1 = auxiliary/middle, 2 = secondary/right, 3/4 = the thumb buttons) and from the
 * `click`-is-primary-only rule that makes `panSuppressesClick`'s button check load-bearing.
 */
import { describe, expect, test } from "bun:test";
import { opensPan, panNeedsPreventDefault, panSuppressesClick, startsPan } from "./combatPan";

const LEFT = 0;
const MIDDLE = 1;
const RIGHT = 2;

describe("startsPan", () => {
  test("middle always pans, in any tool", () => {
    expect(startsPan(MIDDLE, false)).toBe(true);
    expect(startsPan(MIDDLE, true)).toBe(true);
  });

  test("right always pans, in any tool — the same always-available hand as middle", () => {
    expect(startsPan(RIGHT, false)).toBe(true);
    expect(startsPan(RIGHT, true)).toBe(true);
  });

  test("left pans only when the left button is currently a hand (Pan tool / held space)", () => {
    expect(startsPan(LEFT, true)).toBe(true);
    expect(startsPan(LEFT, false)).toBe(false);
  });

  test("the thumb buttons never pan", () => {
    for (const button of [3, 4]) {
      expect(startsPan(button, false)).toBe(false);
      expect(startsPan(button, true)).toBe(false);
    }
  });
});

describe("opensPan (the button rule AND the open-gesture guard)", () => {
  test("with nothing in flight it is exactly startsPan", () => {
    for (const button of [0, 1, 2, 3, 4]) {
      for (const canPanLeft of [true, false]) {
        expect(opensPan(button, canPanLeft, false)).toBe(startsPan(button, canPanLeft));
      }
    }
  });

  test("an open gesture declines EVERY pan press, whatever the button", () => {
    // The case that matters at the table: a GM mid-token-drag reaches for the right-drag pan.
    // Declining leaves the drag intact rather than stranding its ref under a pan that stole the
    // window-level mouseup.
    expect(opensPan(RIGHT, false, true)).toBe(false);
    expect(opensPan(MIDDLE, false, true)).toBe(false);
    expect(opensPan(LEFT, true, true)).toBe(false);
  });

  test("the guard is the only thing that changed — the same presses open a pan once it clears", () => {
    // Paired with the assertion above, this is what proves the guard gates rather than disables:
    // identical arguments, gesture flag flipped, opposite answer.
    expect(opensPan(RIGHT, false, false)).toBe(true);
    expect(opensPan(MIDDLE, false, false)).toBe(true);
    expect(opensPan(LEFT, true, false)).toBe(true);
  });

  test("a press that wouldn't pan anyway is still declined, gesture or no gesture", () => {
    expect(opensPan(LEFT, false, false)).toBe(false);
    expect(opensPan(LEFT, false, true)).toBe(false);
    expect(opensPan(3, true, false)).toBe(false);
    expect(opensPan(3, true, true)).toBe(false);
  });
});

describe("panNeedsPreventDefault", () => {
  test("middle and right cancel their defaults (autoscroll / native context menu)", () => {
    expect(panNeedsPreventDefault(MIDDLE)).toBe(true);
    expect(panNeedsPreventDefault(RIGHT)).toBe(true);
  });

  test("left has no default to cancel — a left pan must not eat its own press", () => {
    expect(panNeedsPreventDefault(LEFT)).toBe(false);
  });
});

describe("panSuppressesClick", () => {
  test("a moved LEFT pan swallows its trailing click", () => {
    expect(panSuppressesClick(LEFT, true)).toBe(true);
  });

  test("a stationary press is not a pan and keeps its click", () => {
    expect(panSuppressesClick(LEFT, false)).toBe(false);
  });

  test("a moved MIDDLE or RIGHT pan arms nothing — no `click` follows a non-primary release", () => {
    // The regression this guards: `click` fires for the primary button only, so a swallow armed
    // after a middle/right drag has nothing to consume it and instead eats the user's NEXT genuine
    // left click on the board.
    expect(panSuppressesClick(MIDDLE, true)).toBe(false);
    expect(panSuppressesClick(RIGHT, true)).toBe(false);
  });
});
