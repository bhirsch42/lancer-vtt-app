import { describe, expect, test } from "bun:test";
import { applyBonus, evaluateModifier, makeBonusApplier, type Bonus } from "./bonus";
import type { ModifierVars } from "./bonus";

const vars: ModifierVars = { grit: 2, ll: 3, hull: 2, agi: 1, sys: 4, eng: 2 };

describe("evaluateModifier — formula round-trips", () => {
  test("plain number passes through (ceil'd)", () => {
    expect(evaluateModifier(3, vars)).toBe(3);
    expect(evaluateModifier(2.4, vars)).toBe(3); // ceil, matching Bonus.Evaluate
  });

  test("every substitution variable resolves", () => {
    expect(evaluateModifier("{grit}", vars)).toBe(2);
    expect(evaluateModifier("{ll}", vars)).toBe(3);
    expect(evaluateModifier("{hull}", vars)).toBe(2);
    expect(evaluateModifier("{agi}", vars)).toBe(1);
    expect(evaluateModifier("{sys}", vars)).toBe(4);
    expect(evaluateModifier("{eng}", vars)).toBe(2);
  });

  test("arithmetic over variables", () => {
    expect(evaluateModifier("{grit}+1", vars)).toBe(3);
    expect(evaluateModifier("{ll}*2", vars)).toBe(6);
    expect(evaluateModifier("{sys}/2", vars)).toBe(2);
    expect(evaluateModifier("{hull}+{eng}", vars)).toBe(4);
    expect(evaluateModifier("({ll}-{grit})*2", vars)).toBe(2);
    expect(evaluateModifier("-{grit}", vars)).toBe(-2);
  });

  test("array values sum", () => {
    expect(evaluateModifier(["{grit}", 1, "{eng}"], vars)).toBe(5);
  });

  test("malformed expression throws", () => {
    expect(() => evaluateModifier("{grit}+", vars)).toThrow();
    expect(() => evaluateModifier("(1+2", vars)).toThrow();
  });
});

describe("applyBonus — stacking modes", () => {
  test("no bonuses returns base", () => {
    expect(applyBonus({ id: "hp", base: 10, bonuses: [], vars })).toBe(10);
  });

  test("additive: summed on top of base", () => {
    const bonuses: Bonus[] = [
      { id: "hp", val: 2 },
      { id: "hp", val: 3 },
      { id: "evasion", val: 1 }, // different id, ignored
    ];
    expect(applyBonus({ id: "hp", base: 10, bonuses, vars })).toBe(15);
  });

  test("additive: formula values evaluated then summed", () => {
    const bonuses: Bonus[] = [{ id: "hp", val: "{grit}" }, { id: "hp", val: "{hull}" }];
    // base 10 + grit(2) + hull(2)
    expect(applyBonus({ id: "hp", base: 10, bonuses, vars })).toBe(14);
  });

  test("overwrite: ignores base and additive, takes max overwrite value", () => {
    const bonuses: Bonus[] = [
      { id: "size", val: 2, overwrite: true },
      { id: "size", val: 3, overwrite: true },
      { id: "size", val: 5 }, // additive, ignored when overwrite present
    ];
    expect(applyBonus({ id: "size", base: 1, bonuses, vars })).toBe(3);
  });

  test("replace: sum of replace bonuses becomes the new base", () => {
    const bonuses: Bonus[] = [
      { id: "hp", val: 4, replace: true },
      { id: "hp", val: 5, replace: true },
    ];
    // replaces sum (9) becomes base, ignoring original base 10
    expect(applyBonus({ id: "hp", base: 10, bonuses, vars })).toBe(9);
  });

  test("replace then additive: additive stacks on the replaced base", () => {
    const bonuses: Bonus[] = [
      { id: "hp", val: 8, replace: true },
      { id: "hp", val: 2 },
    ];
    // replaced base 8 + additive 2 = 10 (original base 10 displaced)
    expect(applyBonus({ id: "hp", base: 10, bonuses, vars })).toBe(10);
  });

  test("overwrite wins over replace and additive together", () => {
    const bonuses: Bonus[] = [
      { id: "hp", val: 20, overwrite: true },
      { id: "hp", val: 8, replace: true },
      { id: "hp", val: 2 },
    ];
    expect(applyBonus({ id: "hp", base: 10, bonuses, vars })).toBe(20);
  });

  test("makeBonusApplier binds bonuses + vars", () => {
    const apply = makeBonusApplier([{ id: "hp", val: "{grit}" }], vars);
    expect(apply("hp", 10)).toBe(12);
    expect(apply("evasion", 8)).toBe(8);
  });
});

describe("applyBonus — accuracy-only bonuses", () => {
  // lancer-data's Goblin traits: Liturgicode `{id: "tech_attack", accuracy: 1}` and Fragile
  // `{id: "hull", accuracy: -1}`. They shift a roll's Accuracy/Difficulty, not the stat.
  const liturgicode = { id: "tech_attack", accuracy: 1 } as Bonus;

  test("leaves the stat's number alone", () => {
    expect(applyBonus({ id: "tech_attack", base: 3, bonuses: [liturgicode], vars })).toBe(3);
  });

  test("does not block a valued bonus on the same id", () => {
    const plusOne: Bonus = { id: "tech_attack", val: 1 };
    expect(applyBonus({ id: "tech_attack", base: 3, bonuses: [liturgicode, plusOne], vars })).toBe(4);
  });
});
