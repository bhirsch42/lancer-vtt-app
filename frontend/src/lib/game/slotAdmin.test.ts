/**
 * Pure unit tests for `slotAdmin.ts`'s id-minting. No DOM,
 * no socket — `mintSlotId` is deterministic, so these pin the rule directly.
 */
import { describe, expect, test } from "bun:test";
import { canAdminSlots, isOnlyGmSlot, mintSlotId } from "./slotAdmin";

describe("mintSlotId", () => {
  test("slugifies a fresh name (lower-case, spaces → hyphens)", () => {
    expect(mintSlotId("Alice", [])).toBe("alice");
    expect(mintSlotId("Cass Vantage", [])).toBe("cass-vantage");
  });

  test("collapses punctuation/symbols to hyphens and trims leading/trailing ones", () => {
    expect(mintSlotId("  Bob!! O'Reilly  ", [])).toBe("bob-o-reilly");
  });

  test("a name that slugifies to nothing (symbols/emoji only) falls back to 'slot'", () => {
    expect(mintSlotId("★★★", [])).toBe("slot");
  });

  test("a collision with an existing id appends -2, then -3, …", () => {
    expect(mintSlotId("Alice", ["alice"])).toBe("alice-2");
    expect(mintSlotId("Alice", ["alice", "alice-2"])).toBe("alice-3");
    // out-of-order existing ids still resolve to the first free suffix
    expect(mintSlotId("Alice", ["alice-2", "alice"])).toBe("alice-3");
  });

  test("is deterministic: same name + same existing set → same id", () => {
    const existing = ["alice", "alice-2"];
    expect(mintSlotId("Alice", existing)).toBe(mintSlotId("Alice", existing));
  });

  test("no collision when the base slug isn't taken, even if a suffixed variant is", () => {
    // "alice-2" being taken shouldn't block the bare "alice" mint for a distinct name.
    expect(mintSlotId("alice", ["alice-2"])).toBe("alice");
  });
});

describe("canAdminSlots", () => {
  test("GM only", () => {
    expect(canAdminSlots("gm")).toBe(true);
    expect(canAdminSlots("player")).toBe(false);
    expect(canAdminSlots(null)).toBe(false);
  });
});

describe("isOnlyGmSlot", () => {
  test("true for the sole gm slot", () => {
    const slots = [
      { id: "gm", role: "gm" as const },
      { id: "alice", role: "player" as const },
    ];
    expect(isOnlyGmSlot(slots, "gm")).toBe(true);
  });

  test("false for a gm slot when a second gm slot exists", () => {
    const slots = [
      { id: "gm", role: "gm" as const },
      { id: "gm2", role: "gm" as const },
      { id: "alice", role: "player" as const },
    ];
    expect(isOnlyGmSlot(slots, "gm")).toBe(false);
    expect(isOnlyGmSlot(slots, "gm2")).toBe(false);
  });

  test("false for a player slot regardless of gm count", () => {
    const slots = [{ id: "gm", role: "gm" as const }, { id: "alice", role: "player" as const }];
    expect(isOnlyGmSlot(slots, "alice")).toBe(false);
  });

  test("false for an id not present in the list", () => {
    const slots = [{ id: "gm", role: "gm" as const }];
    expect(isOnlyGmSlot(slots, "nonexistent")).toBe(false);
  });
});
