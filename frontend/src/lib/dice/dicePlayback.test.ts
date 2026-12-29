/**
 * The dice stage's **batch lifecycle** — one throw, one batch, one clock.
 *
 * The defect this pins: with a single ever-growing die list and one shared settle timestamp, a
 * Lancer **barrage** (two weapon attacks = two separate server round trips = two throws) piles
 * shot 2's dice on top of shot 1's. Shot 1's dice sit frozen at rest — unfaded, never cleared —
 * until shot 2 also settles, and only then does the whole pile fade and tear down at once.
 *
 * The contract:
 *  - a new throw **retires any already-settled batch** (its dice are gone the moment the next
 *    throw begins — nothing accumulates);
 *  - a batch that is still tumbling is **left alone** to finish (a new throw never yanks dice
 *    mid-air off the table);
 *  - every batch runs its **own** settle → fade → reap clock, so shot 1 disappears on schedule
 *    whether or not shot 2 has landed;
 *  - playback advances by a **rate** (frames per tick), not a hardcoded one-frame step — that's
 *    the knob that sets tumble length.
 *
 * Pure state machine, no `three`/DOM/cannon — the stage is a thin adapter over it (the same split
 * `throwProjection.ts` / `feedFreshness.ts` / `diceFade.ts` already use, and the only way any of
 * this is provable at all: `DiceStage` needs a real WebGL context to construct).
 */
import { describe, expect, test } from "bun:test";
import { addBatch, advance, batchFade, createPlayback, isIdle, reap } from "./dicePlayback";

const LINGER = 300;

/** A batch of `n` dice, each `frames` long, payloads labelled `${tag}0`, `${tag}1`, … */
function batchOf(tag: string, n: number, frames: number): { payload: string; frameCount: number }[] {
  return Array.from({ length: n }, (_, i) => ({ payload: `${tag}${i}`, frameCount: frames }));
}

/** Step a batch to completion at `now` (one advance big enough to exhaust every buffer). */
function runToRest(pb: ReturnType<typeof createPlayback<string>>, now: number): void {
  advance(pb, 10_000, now);
}

describe("dice playback — one throw, one batch, one clock", () => {
  test("a fresh playback is not idle until something has actually been thrown", () => {
    const pb = createPlayback<string>();
    expect(isIdle(pb)).toBe(false);
    addBatch(pb, batchOf("a", 1, 3));
    expect(isIdle(pb)).toBe(false);
    runToRest(pb, 1000);
    reap(pb, 1000 + LINGER, LINGER);
    expect(isIdle(pb)).toBe(true);
  });

  test("a new throw RETIRES an already-settled batch instead of accumulating onto it", () => {
    const pb = createPlayback<string>();
    addBatch(pb, batchOf("a", 2, 3));
    runToRest(pb, 1000);

    // Shot 2 arrives while shot 1's dice are settled but still lingering on the table.
    const { retired } = addBatch(pb, batchOf("b", 3, 8));
    expect(retired.sort()).toEqual(["a0", "a1"]);
    expect(pb.batches).toHaveLength(1);
    expect(pb.batches[0]!.dice.map((d) => d.payload)).toEqual(["b0", "b1", "b2"]);
  });

  test("a still-tumbling batch is NOT yanked off the table by a new throw", () => {
    const pb = createPlayback<string>();
    addBatch(pb, batchOf("a", 1, 100));
    advance(pb, 10, 1000); // barely started
    const { retired } = addBatch(pb, batchOf("b", 1, 100));
    expect(retired).toEqual([]);
    expect(pb.batches).toHaveLength(2);
  });

  test("each batch fades on its OWN clock — shot 1 doesn't wait for shot 2 to land", () => {
    const pb = createPlayback<string>();
    addBatch(pb, batchOf("a", 1, 3));
    addBatch(pb, batchOf("b", 1, 600)); // a long second throw, still tumbling

    advance(pb, 5, 1000); // exhausts `a`'s 3 frames, leaves `b` at frame 5
    const [a, b] = pb.batches as [(typeof pb.batches)[number], (typeof pb.batches)[number]];
    expect(a.settledAt).toBe(1000);
    expect(b.settledAt).toBeNull();

    // Halfway through `a`'s linger: `a` is half faded, `b` is untouched at full opacity.
    expect(batchFade(a, 1000 + LINGER / 2, LINGER)).toBeCloseTo(0.5, 5);
    expect(batchFade(b, 1000 + LINGER / 2, LINGER)).toBe(0);
  });

  test("a settled batch is reaped on its own linger while a sibling is still tumbling", () => {
    const pb = createPlayback<string>();
    addBatch(pb, batchOf("a", 2, 3));
    addBatch(pb, batchOf("b", 1, 600));
    advance(pb, 5, 1000);

    expect(reap(pb, 1000 + LINGER - 1, LINGER)).toEqual([]); // not yet
    expect(reap(pb, 1000 + LINGER, LINGER).sort()).toEqual(["a0", "a1"]);
    expect(pb.batches).toHaveLength(1);
    expect(isIdle(pb)).toBe(false); // `b` is still going
  });

  test("advance moves by the given RATE, and reports each die exactly once when it lands", () => {
    const pb = createPlayback<string>();
    addBatch(pb, batchOf("a", 1, 10));
    expect(advance(pb, 3, 100).finished).toEqual([]);
    expect(pb.batches[0]!.dice[0]!.frameIndex).toBe(3);
    expect(advance(pb, 3, 200).finished).toEqual([]);
    expect(pb.batches[0]!.dice[0]!.frameIndex).toBe(6);

    const { finished } = advance(pb, 6, 300); // overshoots the 10-frame buffer
    expect(finished.map((d) => d.payload)).toEqual(["a0"]);
    expect(pb.batches[0]!.dice[0]!.frameIndex).toBe(9); // clamped to the last recorded frame
    expect(advance(pb, 6, 400).finished).toEqual([]); // already done — never reported twice
  });

  test("a batch settles at the moment its LAST die lands, not its first", () => {
    const pb = createPlayback<string>();
    addBatch(pb, [
      { payload: "short", frameCount: 4 },
      { payload: "long", frameCount: 40 },
    ]);
    advance(pb, 5, 1000);
    expect(pb.batches[0]!.settledAt).toBeNull(); // `long` is still going
    advance(pb, 40, 1700);
    expect(pb.batches[0]!.settledAt).toBe(1700);
  });
});

/**
 * Batch **identity**. The clock rules above give each throw its own timeline; the id gives each
 * throw a name, so "shot 1's dice have stopped" is an addressable event rather than something
 * only `isIdle` — which a barrage reaches after BOTH shots — can say.
 */
describe("dice playback — batch identity and per-batch settle reporting", () => {
  test("each throw gets its own id, and an empty throw gets none", () => {
    const pb = createPlayback<string>();
    expect(addBatch(pb, batchOf("a", 1, 10)).id).toBe(0);
    expect(addBatch(pb, batchOf("b", 1, 10)).id).toBe(1);
    expect(addBatch(pb, []).id).toBeNull();
    // …and the empty call really added nothing, so the id counter didn't move either.
    expect(addBatch(pb, batchOf("c", 1, 10)).id).toBe(2);
  });

  test("a retired batch's id is never reissued to the throw that replaced it", () => {
    const pb = createPlayback<string>();
    const first = addBatch(pb, batchOf("a", 1, 3)).id;
    runToRest(pb, 1000);
    const second = addBatch(pb, batchOf("b", 1, 3)).id; // retires `a`
    expect(second).not.toBe(first);
    expect(pb.batches.map((b) => b.id)).toEqual([second!]);
  });

  test("advance names the batch that just settled, exactly once, on the step it settled", () => {
    const pb = createPlayback<string>();
    const { id } = addBatch(pb, [
      { payload: "short", frameCount: 4 },
      { payload: "long", frameCount: 40 },
    ]);
    expect(advance(pb, 5, 1000).settled).toEqual([]); // `long` still tumbling — not settled yet
    expect(advance(pb, 40, 1700).settled).toEqual([id!]);
    expect(advance(pb, 40, 1800).settled).toEqual([]); // never announced a second time
  });

  /**
   * The barrage property, at the level the reveal gate consumes. Shot 1 settles while shot 2 is
   * still in the air, and it is named on its OWN step — the difference between "the card waits
   * for its own dice" and "every card waits for the last die of the barrage."
   */
  test("two overlapping throws settle independently, each named in its own order", () => {
    const pb = createPlayback<string>();
    const shot1 = addBatch(pb, batchOf("a", 2, 6)).id;
    const shot2 = addBatch(pb, batchOf("b", 2, 60)).id;

    expect(advance(pb, 6, 1000).settled).toEqual([shot1!]); // shot 1 down, shot 2 still going
    expect(pb.batches.find((b) => b.id === shot2)!.settledAt).toBeNull();
    expect(advance(pb, 60, 1600).settled).toEqual([shot2!]);
  });

  test("two batches landing on the SAME step are both named", () => {
    const pb = createPlayback<string>();
    const a = addBatch(pb, batchOf("a", 1, 5)).id;
    const b = addBatch(pb, batchOf("b", 1, 5)).id;
    expect(advance(pb, 5, 1000).settled.sort()).toEqual([a!, b!].sort());
  });
});
