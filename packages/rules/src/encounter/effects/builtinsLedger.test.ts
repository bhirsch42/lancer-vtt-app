/**
 * Shape guards for the hand-curated {@link BUILTINS_LEDGER}. This is NOT a correctness check
 * against the source tree (the ledger is deliberately not introspected, see the module doc) —
 * just the structural invariants that keep it a usable, non-degenerate inventory: non-empty,
 * unique names, and every entry classified.
 */

import { describe, expect, test } from "bun:test";
import { BUILTINS_LEDGER, renderBuiltinsLedger, type BuiltinClassification } from "./builtinsLedger";

describe("BUILTINS_LEDGER", () => {
  test("is non-empty", () => {
    expect(BUILTINS_LEDGER.length).toBeGreaterThan(0);
  });

  test("every entry name is unique", () => {
    const names = BUILTINS_LEDGER.map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test("every entry has a non-empty summary + pointer + a valid classification", () => {
    const valid: readonly BuiltinClassification[] = ["fixed", "content-shaped", "borderline"];
    for (const e of BUILTINS_LEDGER) {
      expect(e.summary.length).toBeGreaterThan(0);
      expect(e.pointer.length).toBeGreaterThan(0);
      expect(valid).toContain(e.classification);
    }
  });

  test("includes the load-bearing seams decisions/0055 names (REACTION_OFFERS, actionAllowances)", () => {
    const names = BUILTINS_LEDGER.map((e) => e.name);
    expect(names).toContain("REACTION_OFFERS");
    expect(names).toContain("actionAllowances ledger");
  });
});

describe("renderBuiltinsLedger", () => {
  test("groups by classification with an uppercase header per group present", () => {
    const text = renderBuiltinsLedger();
    expect(text).toContain("Built-ins ledger");
    expect(text).toContain("FIXED");
    expect(text).toContain("CONTENT-SHAPED");
    expect(text).toContain("BORDERLINE");
  });
});
