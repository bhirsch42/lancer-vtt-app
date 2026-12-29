import { describe, expect, test } from "bun:test";
import { rollVerdict, saveVerdictText } from "./verdict";

describe("rollVerdict", () => {
  test.each([
    ["a hit over the defense beats it", 18, 10, "hit", "beats"],
    ["a hit on the defense exactly meets it", 10, 10, "hit", "meets"],
    ["a miss under the defense is short of it", 8, 10, "miss", "short of"],
    ["a crit over the defense beats it (the stamp carries the crit)", 22, 10, "crit", "beats"],
    ["a crit on the defense exactly meets it", 20, 20, "crit", "meets"],
    // Stunned: the record's `defense` is already the capped value, so the compare runs against it.
    ["a hit against a Stunned-capped Evasion beats the capped value", 6, 5, "hit", "beats"],
    ["a passed save over the DC beats it", 14, 10, "pass", "beats"],
    ["a passed save on the DC meets it", 10, 10, "pass", "meets"],
    ["a failed save under the DC is short of it", 8, 10, "fail", "short of"],
    ["a recorded hit the arithmetic calls a miss falls back to vs", 7, 10, "hit", "vs"],
    ["a recorded miss the arithmetic calls a hit falls back to vs", 12, 10, "miss", "vs"],
    ["a recorded miss on the defense exactly falls back to vs", 10, 10, "miss", "vs"],
    ["a recorded failed save over the DC falls back to vs", 16, 10, "fail", "vs"],
  ] as const)("%s", (...[, total, target, result, verb]) => {
    expect(rollVerdict(total, target, result)).toBe(verb);
  });
});

describe("saveVerdictText", () => {
  test("a rolled save prints its total, the verb and the DC; a skipped one prints no total and no verb", () => {
    expect(saveVerdictText({ total: 10, dc: 10, result: "pass" })).toBe("10 meets DC 10");
    expect(saveVerdictText({ total: 4, dc: 10, result: "fail" })).toBe("4 short of DC 10");
    expect(saveVerdictText({ total: 2, dc: 10, result: "fail", autoFailed: true })).toBe("no die drawn · DC 10");
    expect(saveVerdictText({ total: 2, dc: 10, result: "fail", conceded: true })).toBe("no die drawn · DC 10");
  });
});
