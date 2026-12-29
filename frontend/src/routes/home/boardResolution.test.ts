/**
 * `boardResolution.ts` — the board's resolution, text level and view-settled pieces, headless. The
 * debounce runs on an injected fake clock; the text walk builds `Text` nodes but never renders them.
 */
import { describe, expect, test } from "bun:test";
import { Container, Text } from "pixi.js";
import { applyTextResolution, boardResolution, createViewSettled, textLevel, textResolution, VIEW_SETTLE_MS, type SettledView, type Timers } from "./boardResolution";

describe("boardResolution", () => {
  test("follows the device pixel ratio up to the cap of 2", () => {
    expect([1, 1.25, 2, 3].map(boardResolution)).toEqual([1, 1.25, 2, 2]);
  });
  test("a missing or nonsense ratio renders at 1", () => {
    expect([0, -1, Number.NaN].map(boardResolution)).toEqual([1, 1, 1]);
  });
});

describe("textLevel", () => {
  test("is the power of two at or above the scale, clamped to 1..4", () => {
    expect([0.25, 1, 1.01, 2, 2.5, 4].map(textLevel)).toEqual([1, 1, 2, 2, 4, 4]);
  });
  test("never exceeds 4 even past the board's max zoom", () => {
    expect(textLevel(9)).toBe(4);
  });
  test("textResolution multiplies the level by the renderer resolution", () => {
    expect(textResolution(4, 2)).toBe(8);
    expect(textResolution(1.5, 1)).toBe(2);
  });
});

describe("applyTextResolution", () => {
  function tree(): { root: Container; skip: Container; texts: Text[]; skipped: Text } {
    const root = new Container();
    const layer = new Container();
    const nested = new Container();
    const texts = [new Text({ text: "A1" }), new Text({ text: "B2" }), new Text({ text: "Everest One" })];
    layer.addChild(texts[0]!, nested);
    nested.addChild(texts[1]!);
    root.addChild(layer, texts[2]!);
    const skip = new Container();
    const skipped = new Text({ text: "cursor" });
    skip.addChild(skipped);
    root.addChild(skip);
    return { root, skip, texts, skipped };
  }

  test("sets every text at any depth and leaves the skipped subtree on auto", () => {
    const { root, skip, texts, skipped } = tree();
    expect(applyTextResolution(root, 8, skip)).toEqual({ count: 3, changed: 3 });
    expect(texts.map((t) => t.resolution)).toEqual([8, 8, 8]);
    expect(skipped.resolution).toBeNull();
  });

  test("touches only the texts whose value differs", () => {
    const { root, skip, texts } = tree();
    texts[0]!.resolution = 4;
    expect(applyTextResolution(root, 4, skip)).toEqual({ count: 3, changed: 2 });
    expect(applyTextResolution(root, 4, skip)).toEqual({ count: 3, changed: 0 });
  });
});

/** A manual clock: `advance` runs every timer that comes due, in order. */
function fakeTimers(): Timers & { advance: (ms: number) => void; pending: () => number } {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id as number);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
    pending: () => timers.size,
  };
}

const view = (scale: number, dpr = 1): SettledView => ({ x: 0, y: 0, scale, dpr });

describe("createViewSettled", () => {
  test("fires once, with the last view, after the view holds still", () => {
    const clock = fakeTimers();
    const settled = createViewSettled({ timers: clock });
    const seen: SettledView[] = [];
    settled.subscribe((v) => seen.push(v));

    settled.note(view(1.08));
    clock.advance(100);
    settled.note(view(1.17));
    clock.advance(100);
    settled.note(view(1.26));
    clock.advance(VIEW_SETTLE_MS - 1);
    expect(seen).toEqual([]);

    clock.advance(1);
    expect(seen).toEqual([view(1.26)]);
    expect(settled.last()).toEqual(view(1.26));
    expect(clock.pending()).toBe(0);
  });

  test("flush fires at once and cancels the pending fire", () => {
    const clock = fakeTimers();
    const settled = createViewSettled({ timers: clock });
    const seen: SettledView[] = [];
    settled.subscribe((v) => seen.push(v));

    settled.note(view(2));
    settled.flush(view(2, 2));
    expect(seen).toEqual([view(2, 2)]);
    clock.advance(VIEW_SETTLE_MS * 2);
    expect(seen).toEqual([view(2, 2)]);
  });

  test("an unsubscribed listener stops hearing, and dispose cancels the pending fire", () => {
    const clock = fakeTimers();
    const settled = createViewSettled({ timers: clock });
    const a: number[] = [];
    const b: number[] = [];
    const offA = settled.subscribe((v) => a.push(v.scale));
    settled.subscribe((v) => b.push(v.scale));

    settled.note(view(2));
    clock.advance(VIEW_SETTLE_MS);
    offA();
    settled.note(view(3));
    clock.advance(VIEW_SETTLE_MS);
    expect(a).toEqual([2]);
    expect(b).toEqual([2, 3]);

    settled.note(view(4));
    settled.dispose();
    clock.advance(VIEW_SETTLE_MS);
    expect(b).toEqual([2, 3]);
    expect(clock.pending()).toBe(0);
  });

  test("last() is null before the first settle", () => {
    expect(createViewSettled({ timers: fakeTimers() }).last()).toBeNull();
  });
});
