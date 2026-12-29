import { describe, expect, test } from "bun:test";
import { partialCombatant } from "./partialCombatant";

describe("partialCombatant", () => {
  test("returns the fields it was given, unchanged and unfilled", () => {
    const fields = { id: "c1", name: "Everest One", base: { size: 1, allegiance: "pc" as const } };
    const c = partialCombatant(fields);
    expect(c as unknown).toBe(fields);
    // No defaults are filled in: absence stays absence (decisions/0168).
    expect(c.base.maxHeat).toBeUndefined();
    expect("current" in c).toBe(false);
  });

  test("keeps excess-property checking — the property a bare `as Combatant` switches off", () => {
    // These are compile-time assertions; `bun run typecheck` fails if either stops erroring.
    // @ts-expect-error — `save` was deleted from CombatantBase (save-bonus-vs-save-target).
    partialCombatant({ id: "c1", base: { size: 1, save: 10 } });
    // @ts-expect-error — a wrong-typed value is still an error at depth.
    partialCombatant({ id: "c1", base: { size: "1" } });
    expect(true).toBe(true);
  });
});
