/**
 * Dice module tests — hand-computed fixtures driven by a scripted source, so every
 * expected total is checkable by eye. Covers: accuracy keep-highest, difficulty
 * cancellation/netting, acc+diff net, crit doubling (keep-highest half), overkill
 * reroll (reroll 1s + heat), and basic NdM sums.
 */

import { describe, expect, test } from "bun:test";
import {
  netAccuracy,
  randomDiceSource,
  roll,
  rollD20,
  rollDamage,
  rollOverkill,
  scriptedDiceSource,
  recordingDiceSource,
} from "./dice";

describe("scriptedDiceSource", () => {
  test("replays values in order", () => {
    const s = scriptedDiceSource([3, 1, 6]);
    expect(s.roll(20)).toBe(3);
    expect(s.roll(6)).toBe(1);
    expect(s.roll(6)).toBe(6);
  });

  test("throws when exhausted (under-scripted fixture)", () => {
    const s = scriptedDiceSource([4]);
    expect(s.roll(6)).toBe(4);
    expect(() => s.roll(6)).toThrow(/exhausted/);
  });

  test("rejects a face the die cannot show, naming the die and the face", () => {
    expect(() => scriptedDiceSource([15]).roll(6)).toThrow("draw 1 is 15, which a d6 cannot roll");
    expect(() => scriptedDiceSource([0]).roll(20)).toThrow("draw 1 is 0, which a d20 cannot roll");
    expect(() => scriptedDiceSource([2.5]).roll(6)).toThrow("which a d6 cannot roll");
    // The bad draw is not consumed past: a d20 can take the 15 the d6 refused.
    const s = scriptedDiceSource([6, 15]);
    expect(s.roll(6)).toBe(6);
    expect(() => s.roll(6)).toThrow("draw 2 is 15, which a d6 cannot roll");
    expect(s.roll(20)).toBe(15);
  });
});

describe("randomDiceSource", () => {
  test("stays within [1, sides] and is seedable via injected random", () => {
    // random() = 0 -> floor(0*6)+1 = 1; random() -> .999 -> floor(5.99)+1 = 6
    expect(randomDiceSource(() => 0).roll(6)).toBe(1);
    expect(randomDiceSource(() => 0.999).roll(6)).toBe(6);
    expect(randomDiceSource(() => 0.5).roll(20)).toBe(11); // floor(10)+1
  });

  test("rejects invalid sides", () => {
    expect(() => randomDiceSource().roll(0)).toThrow();
    expect(() => randomDiceSource().roll(2.5)).toThrow();
  });
});

describe("basic NdM sums", () => {
  test("2d6 sums both dice", () => {
    const r = roll({ count: 2, sides: 6 }, scriptedDiceSource([4, 5]));
    expect(r.total).toBe(9);
    expect(r.draws).toEqual([
      { sides: 6, value: 4 },
      { sides: 6, value: 5 },
    ]);
    expect(r.kept).toEqual([true, true]);
  });

  test("3d6 records every draw as data", () => {
    const r = roll({ count: 3, sides: 6 }, scriptedDiceSource([1, 2, 3]));
    expect(r.total).toBe(6);
    expect(r.draws.length).toBe(3);
    expect(r.kept).toEqual([true, true, true]);
  });

  test("count 0 yields total 0, no draws", () => {
    const r = roll({ count: 0, sides: 6 }, scriptedDiceSource([]));
    expect(r.total).toBe(0);
    expect(r.draws).toEqual([]);
  });
});

describe("keep-highest", () => {
  test("keeps the N highest, drops the rest, sums kept only", () => {
    // roll 4d6 [2,6,3,5], keep highest 2 -> 6+5 = 11
    const r = roll({ count: 4, sides: 6, keep: 2 }, scriptedDiceSource([2, 6, 3, 5]));
    expect(r.total).toBe(11);
    expect(r.draws.map((d) => d.value)).toEqual([2, 6, 3, 5]);
    expect(r.kept).toEqual([false, true, false, true]);
  });

  test("ties broken by draw order (earlier kept first)", () => {
    // [5,5,5] keep 2 -> first two kept
    const r = roll({ count: 3, sides: 6, keep: 2 }, scriptedDiceSource([5, 5, 5]));
    expect(r.total).toBe(10);
    expect(r.kept).toEqual([true, true, false]);
  });

  test("keep >= count keeps everything", () => {
    const r = roll({ count: 2, sides: 6, keep: 5 }, scriptedDiceSource([3, 4]));
    expect(r.total).toBe(7);
    expect(r.kept).toEqual([true, true]);
  });
});

describe("accuracy / difficulty", () => {
  test("netAccuracy cancels 1:1", () => {
    expect(netAccuracy(2, 0)).toBe(2);
    expect(netAccuracy(0, 3)).toBe(-3);
    expect(netAccuracy(2, 1)).toBe(1);
    expect(netAccuracy(2, 2)).toBe(0);
  });

  test("accuracy: roll d20 + max of extra d6 (keep-highest accuracy die)", () => {
    // d20=12, accuracy 2 -> roll 2d6 [3,5], take max 5 -> 12+5 = 17
    const r = rollD20(scriptedDiceSource([12, 3, 5]), 2);
    expect(r.total).toBe(17);
    expect(r.accuracyMod).toBe(5);
    // recorded draws: the d20 then the two accuracy d6, only the highest acc die kept
    expect(r.draws.map((d) => d.value)).toEqual([12, 3, 5]);
    expect(r.kept).toEqual([true, false, true]);
  });

  test("difficulty: subtract max of extra d6", () => {
    // d20=15, difficulty 2 (acc -2) -> 2d6 [6,2], max 6 -> 15-6 = 9
    const r = rollD20(scriptedDiceSource([15, 6, 2]), -2);
    expect(r.total).toBe(9);
    expect(r.accuracyMod).toBe(-6);
    expect(r.kept).toEqual([true, true, false]);
  });

  test("acc+diff net: caller nets first, single die's worth applied", () => {
    // net = +1 accuracy (e.g. 2 acc - 1 diff) -> 1 extra d6
    const net = netAccuracy(2, 1);
    // d20=10, +1 acc -> 1d6 [4] -> 10+4 = 14
    const r = rollD20(scriptedDiceSource([10, 4]), net);
    expect(r.total).toBe(14);
    expect(r.accuracyMod).toBe(4);
  });

  test("net 0 accuracy rolls no extra dice", () => {
    const r = rollD20(scriptedDiceSource([13]), netAccuracy(2, 2));
    expect(r.total).toBe(13);
    expect(r.accuracyMod).toBeUndefined();
    expect(r.draws.length).toBe(1);
  });
});

describe("crit doubling", () => {
  test("rolls double the dice, keeps the highest half", () => {
    // 2d6 crit -> roll 4d6 [2,6,1,5], keep highest 2 -> 6+5 = 11
    const r = rollDamage({ source: scriptedDiceSource([2, 6, 1, 5]), count: 2, sides: 6, crit: true });
    expect(r.total).toBe(11);
    expect(r.draws.map((d) => d.value)).toEqual([2, 6, 1, 5]);
    expect(r.kept).toEqual([false, true, false, true]);
  });

  test("non-crit damage sums all dice", () => {
    const r = rollDamage({ source: scriptedDiceSource([3, 4]), count: 2, sides: 6, crit: false });
    expect(r.total).toBe(7);
    expect(r.kept).toEqual([true, true]);
  });

  test("crit and explicit keep are mutually exclusive", () => {
    expect(() => roll({ count: 2, sides: 6, crit: true, keep: 1 }, scriptedDiceSource([]))).toThrow(
      /mutually exclusive/,
    );
  });
});

describe("overkill reroll", () => {
  test("rerolls 1s, sums final values, counts heat per reroll", () => {
    // 2d6 overkill: die1 = 1->1->4 (2 rerolls, final 4); die2 = 3 (0 rerolls)
    // total = 4 + 3 = 7; heat = 2
    const r = rollOverkill(scriptedDiceSource([1, 1, 4, 3]), 2, 6);
    expect(r.total).toBe(7);
    expect(r.heat).toBe(2);
    expect(r.dice[0]).toEqual({ values: [1, 1, 4], final: 4, rerolls: 2 });
    expect(r.dice[1]).toEqual({ values: [3], final: 3, rerolls: 0 });
  });

  test("no 1s rolled -> no heat, straight sum", () => {
    const r = rollOverkill(scriptedDiceSource([5, 2]), 2, 6);
    expect(r.total).toBe(7);
    expect(r.heat).toBe(0);
  });

  test("single die rerolling once", () => {
    // 1d6: 1 -> 6 (1 reroll, final 6)
    const r = rollOverkill(scriptedDiceSource([1, 6]), 1, 6);
    expect(r.total).toBe(6);
    expect(r.heat).toBe(1);
    expect(r.dice[0]).toEqual({ values: [1, 6], final: 6, rerolls: 1 });
  });
});

describe("recordingDiceSource — the monotonic input log (decisions/0047 point 1)", () => {
  test("replays the recorded prefix, then draws fresh past it", () => {
    // Fresh faces are legal d6 faces distinct from the prefix, so each draw's origin is visible.
    const fresh = scriptedDiceSource([4, 5, 6]);
    const s = recordingDiceSource([1, 2], fresh);
    // First two replay the prefix (ignoring `sides`)…
    expect(s.roll(20)).toBe(1);
    expect(s.roll(6)).toBe(2);
    // …then draws come from the underlying fresh source.
    expect(s.roll(6)).toBe(4);
    expect(s.roll(6)).toBe(5);
  });

  test("log() is every yielded value (replayed + fresh), in draw order, growing monotonically", () => {
    const s = recordingDiceSource([4], scriptedDiceSource([5, 6]));
    expect(s.log()).toEqual([]); // nothing drawn yet
    s.roll(6); // replays 4
    expect(s.log()).toEqual([4]);
    s.roll(6); // fresh 5
    s.roll(6); // fresh 6
    expect(s.log()).toEqual([4, 5, 6]);
  });

  test("a re-run that replays a captured log lands the SAME numbers despite a different fresh source", () => {
    // Run 1: capture the draws against one random stream.
    // d20, d6, d6.
    const run1 = recordingDiceSource([], scriptedDiceSource([13, 2, 5]));
    const captured = [run1.roll(20), run1.roll(6), run1.roll(6)];
    expect(captured).toEqual([13, 2, 5]);
    // Run 2: replay the captured log over a TOTALLY different fresh stream — the replay
    // wins, so the same numbers come back (this is what stabilizes a paused resolution).
    const run2 = recordingDiceSource(run1.log(), scriptedDiceSource([99, 99, 99]));
    expect([run2.roll(20), run2.roll(6), run2.roll(6)]).toEqual([13, 2, 5]);
  });

  test("log() returns a copy — mutating it never corrupts the source", () => {
    const s = recordingDiceSource([1], scriptedDiceSource([2]));
    s.roll(6);
    const snap = s.log();
    snap.push(999);
    expect(s.log()).toEqual([1]);
  });
});

describe("malformed descriptors", () => {
  test("rejects bad count/sides", () => {
    expect(() => roll({ count: -1, sides: 6 }, scriptedDiceSource([]))).toThrow();
    expect(() => roll({ count: 2, sides: 0 }, scriptedDiceSource([]))).toThrow();
    expect(() => roll({ count: 1.5, sides: 6 }, scriptedDiceSource([]))).toThrow();
  });
});
