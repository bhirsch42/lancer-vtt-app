import { describe, expect, test } from "bun:test";
import type { RollFeedEntry } from "@lancer-vtt/shared";
import type { ResolvedStep } from "@lancer-vtt/domain";
import { roll, scriptedDiceSource } from "@lancer-vtt/rules";
import { rollToastContent } from "./rollToast";

const entry = (over: Partial<RollFeedEntry> = {}): RollFeedEntry => ({
  kind: "roll",
  id: "r1",
  authorSlotId: "pilot-1",
  ts: 0,
  notation: "1d20+1",
  groups: [{ sides: 20, draws: [6], kept: [true], sign: 1 }],
  total: 7,
  ...over,
});

describe("rollToastContent", () => {
  test("a feed roll names its author and label, with the notation and the total", () => {
    expect(rollToastContent({ kind: "feedRoll", entry: entry({ label: "AGILITY" }) })).toEqual({ authorSlotId: "pilot-1", label: "AGILITY", detail: "1d20+1", total: 7, tone: null });
    expect(rollToastContent({ kind: "feedRoll", entry: entry() })?.label).toBeNull();
  });

  test("an engine roll splits its summary into detail and total, and marks a crit roll", () => {
    const crit = roll({ count: 2, sides: 6, crit: true }, scriptedDiceSource([3, 5, 1, 2]));
    const c = rollToastContent({ kind: "roll", result: crit })!;
    expect(c.detail).toStartWith("2d6 crit");
    expect(c.total).toBe(crit.total);
    expect(c.tone).toBe("crit");
  });

  test("a resolution keeps its summary, carries no big total, and takes the to-hit's crit or miss", () => {
    const miss = { op: "to_hit", attacker: "a", target: "t", d20: 3, accuracy: 0, bonus: 0, total: 3, vs: "evasion", defense: 8, result: "miss" } as const;
    const c = rollToastContent({ kind: "steps", steps: [miss as unknown as ResolvedStep] })!;
    expect(c).toEqual({ authorSlotId: null, label: "COMBAT", detail: "to-hit 3 miss", total: null, tone: "miss" });
  });

  test("the dev d20 has no toast", () => {
    expect(rollToastContent({ kind: "d20" })).toBeNull();
  });
});
