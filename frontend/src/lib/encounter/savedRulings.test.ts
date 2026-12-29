/**
 * The pure data behind the saved-ruling library — id minting, the GM gate, and the fire-time →
 * library-entry conversion. Kept out of a render harness for the same reason `slotAdmin.test.ts`
 * is: these are rules, not rendering.
 */
import { describe, expect, test } from "bun:test";
import { canManageSavedRulings, mintSavedRulingId, savedRulingFrom } from "./savedRulings";

describe("mintSavedRulingId", () => {
  test("slugifies the typed label", () => {
    expect(mintSavedRulingId("High Ground", [])).toBe("high-ground");
    expect(mintSavedRulingId("+1 Accuracy · flanking!", [])).toBe("1-accuracy-flanking");
  });

  test("a label that slugifies to nothing still gets a usable id", () => {
    expect(mintSavedRulingId("!!!", [])).toBe("ruling");
  });

  test("appends -2, -3, … past an existing id", () => {
    expect(mintSavedRulingId("Flanking", ["flanking"])).toBe("flanking-2");
    expect(mintSavedRulingId("Flanking", ["flanking", "flanking-2"])).toBe("flanking-3");
  });

  test("is deterministic — same label + same existing set gives the same id", () => {
    expect(mintSavedRulingId("Flanking", ["flanking"])).toBe(mintSavedRulingId("Flanking", ["flanking"]));
  });
});

describe("canManageSavedRulings", () => {
  test("GM only", () => {
    expect(canManageSavedRulings("gm")).toBe(true);
    expect(canManageSavedRulings("player")).toBe(false);
    expect(canManageSavedRulings(null)).toBe(false);
  });
});

describe("savedRulingFrom", () => {
  test("captures the typed reason as the entry's defaultReason", () => {
    const entry = savedRulingFrom({
      id: "flank",
      label: "Flanking",
      status: "GM Ruling: Flank",
      reason: "you flanked them",
      ruling: { accuracy: 1 },
    });
    expect(entry.defaultReason).toBe("you flanked them");
    expect(entry.ruling).toEqual({ accuracy: 1 });
  });

  test("carries an expiry when given, and omits the key entirely when not", () => {
    const withExpiry = savedRulingFrom({
      id: "a", label: "A", status: "S", reason: "r",
      ruling: {}, expiry: { kind: "turn", edge: "end", who: "target" },
    });
    expect(withExpiry.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(savedRulingFrom({ id: "b", label: "B", status: "S", reason: "r", ruling: {} })).not.toHaveProperty("expiry");
  });

  /**
   * The client-side half of the no-aliasing discipline the reducer enforces at the grant site.
   * A library entry must not share a spec object with the palette row it was built from, or
   * editing the entry would silently rewrite the row (and vice versa). Mutates a NESTED field, so
   * a shallow copy would not satisfy this.
   */
  test("deep-copies the spec — the entry never shares an object with its source row", () => {
    const source = { accuracy: 1, extraDamage: { dice: { count: 1, sides: 6 } } };
    const entry = savedRulingFrom({ id: "a", label: "A", status: "S", reason: "r", ruling: source });
    source.accuracy = 99;
    source.extraDamage.dice.count = 99;
    expect(entry.ruling.accuracy).toBe(1);
    expect(entry.ruling.extraDamage?.dice?.count).toBe(1);
  });
});
