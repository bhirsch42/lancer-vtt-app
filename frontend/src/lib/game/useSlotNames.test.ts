/**
 * `resolveSlotName` — the pure resolution rule behind {@link useSlotNames}. No React tree
 * needed: `useSlotNames` itself is a two-line `useMemo` wrapper this function does all the real
 * work for, so this covers the fallback contract directly and deterministically.
 *
 * The Pixi-level "a cursor's rendered chip updates in place when its resolved label changes after
 * the cursor already exists" mechanism (`pixiCombatBoard.ts`'s `setCursors` chip-rebuild branch)
 * is NOT covered here or by the two-client e2e flow — see `combat-cursor-names.e2e.ts`'s header
 * comment for why that race proved impractical to drive deterministically.
 */
import { describe, expect, test } from "bun:test";
import { resolveSlotName } from "./useSlotNames";

describe("resolveSlotName", () => {
  const nameById = new Map([
    ["gm", "GM"],
    ["pilot-1", "Pilot One"],
  ]);

  test("resolves a known slot id to its display name", () => {
    expect(resolveSlotName(nameById, "gm")).toBe("GM");
    expect(resolveSlotName(nameById, "pilot-1")).toBe("Pilot One");
  });

  test("the empty slot id (system/feed author) resolves to OMNINET", () => {
    expect(resolveSlotName(nameById, "")).toBe("OMNINET");
  });

  test("an id absent from the map — a name that hasn't arrived yet, or a genuinely unknown slot — resolves to the literal UNKNOWN, never the raw id", () => {
    const rawUuid = "3f9c1a2e-8b7d-4e11-9c2a-6d4f1e0a5b3c";
    expect(resolveSlotName(nameById, rawUuid)).toBe("UNKNOWN");
    expect(resolveSlotName(nameById, rawUuid)).not.toBe(rawUuid);
  });

  test("an empty map still resolves OMNINET (never falls through to UNKNOWN for the sentinel id)", () => {
    expect(resolveSlotName(new Map(), "")).toBe("OMNINET");
  });
});
