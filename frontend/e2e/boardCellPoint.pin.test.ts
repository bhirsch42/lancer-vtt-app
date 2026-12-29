// Pins `steps.ts`'s `boardCellPoint` — the cell-aiming helper a flow calls at click time — against a
// scripted fake page, so no browser runs. The property that matters is that it asks the LIVE camera
// every time and only answers once the camera has stopped: `doors-toggle.e2e.ts` used to rebuild the
// board offset from one early `.combat-stage-wrap` measurement, and under load its Door click
// landed off the board (`e2e-flake-doors-toggle`).
import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { boardCellPoint } from "./steps";

type Pt = { x: number; y: number };

/** A fake page whose `getCellScreenPos` answers from `reads` in order (the last one repeats), with
 *  the canvas at `canvas`. Both are mutable so a test can move the camera between calls. */
function fakeBoard(init: { reads: (Pt | null)[]; canvas: Pt }) {
  const state = { reads: [...init.reads], canvas: init.canvas, keys: [] as string[] };
  const page = {
    evaluate: async (_fn: unknown, key: string) => {
      state.keys.push(key);
      return state.reads.length > 1 ? state.reads.shift()! : state.reads[0]!;
    },
    locator: () => ({ first: () => ({ boundingBox: async () => ({ ...state.canvas, width: 800, height: 600 }) }) }),
  } as unknown as Page;
  return { page, state };
}

describe("boardCellPoint", () => {
  test("waits out a moving camera and a not-yet-mounted board, then adds the canvas origin", async () => {
    const { page, state } = fakeBoard({
      reads: [null, { x: 60, y: 380 }, { x: 100, y: 380 }, { x: 100, y: 380 }],
      canvas: { x: 240, y: 48 },
    });
    expect(await boardCellPoint(page, { x: 1, y: 9 })).toEqual({ x: 340, y: 428 });
    expect(new Set(state.keys)).toEqual(new Set(["1,9"]));
  });

  test("re-measures on every call: a camera/layout shift between gestures moves the aim with it", async () => {
    const { page, state } = fakeBoard({ reads: [{ x: 100, y: 380 }], canvas: { x: 240, y: 48 } });
    expect(await boardCellPoint(page, { x: 1, y: 9 })).toEqual({ x: 340, y: 428 });
    // A layout change moves the canvas origin left and the board sits at a
    // different canvas-relative spot. An aim cached from the first call would miss by the difference.
    state.reads = [{ x: 60, y: 380 }];
    state.canvas = { x: 0, y: 48 };
    expect(await boardCellPoint(page, { x: 1, y: 9 })).toEqual({ x: 60, y: 428 });
  });
});
