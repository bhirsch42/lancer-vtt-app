/**
 * Unit tests for the pure weapon-card formatters. The fixture is a real frozen NPC weapon shape —
 * the exact output of `freezeNpcWeapon` (`packages/rules/src/encounter/weaponProfile.ts`) for the
 * pack's `npcw_assault_rifle`-style weapon at tier 2, tags included — not a synthetic mock.
 */
import { describe, expect, test } from "bun:test";
import type { WeaponProfile } from "@lancer-vtt/domain";
import { formatTagChip, formatWeaponDamage, formatWeaponRange, weaponChips } from "./weaponFormat";

/** A real frozen NPC weapon shape (tier-2 Assault Rifle, `freezeNpcWeapon`'s output shape). */
const assaultRifle: WeaponProfile = {
  id: "npcw_assault_rifle",
  instanceId: "npc:0",
  name: "Assault Rifle",
  damage: { count: 2, sides: 6, bonus: 2, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  tags: [
    { id: "tg_accurate" },
    { id: "tg_ap" },
  ],
  attackBonus: 2,
  ap: false,
  overkill: false,
  reliable: 0,
};

describe("formatWeaponDamage", () => {
  test("dice + bonus + abbreviated damage type", () => {
    expect(formatWeaponDamage(assaultRifle.damage)).toBe("2d6+2 KIN");
  });

  test("zero-count damage (flat number) omits the dice term", () => {
    expect(formatWeaponDamage({ count: 0, sides: 0, bonus: 3, type: "explosive" })).toBe("3 EXP");
  });

  test("no dice and no bonus falls back to an em-dash", () => {
    expect(formatWeaponDamage({ count: 0, sides: 0, bonus: 0, type: "energy" })).toBe("— NRG");
  });

  test("an unmapped damage type upper-cases verbatim (defensive path — DamageType is closed to the six mapped types today, so this forces the fallback with an unknown-cast)", () => {
    expect(
      formatWeaponDamage({ count: 1, sides: 4, bonus: 0, type: "radiant" as unknown as WeaponProfile["damage"]["type"] }),
    ).toBe("1d4 RADIANT");
  });
});

describe("formatWeaponRange", () => {
  test("a single range band", () => {
    expect(formatWeaponRange(assaultRifle.range!)).toBe("Range 10");
  });

  test("multiple bands join with a comma", () => {
    expect(
      formatWeaponRange([
        { kind: "range", val: 10 },
        { kind: "blast", val: 1 },
      ]),
    ).toBe("Range 10, Blast 1");
  });

  test("an empty range list formats to an empty string", () => {
    expect(formatWeaponRange([])).toBe("");
  });
});

describe("formatTagChip", () => {
  test("strips the tg_ prefix, underscores to spaces, upper-cases", () => {
    expect(formatTagChip("tg_ap")).toBe("AP");
    expect(formatTagChip("tg_indirect")).toBe("INDIRECT");
  });

  test("appends a value when present", () => {
    expect(formatTagChip("tg_accurate", 1)).toBe("ACCURATE 1");
  });

  test("omits the value when absent", () => {
    expect(formatTagChip("tg_accurate")).toBe("ACCURATE");
  });
});

describe("weaponChips", () => {
  test("a real frozen NPC weapon with tags renders its tag refs as chips", () => {
    expect(weaponChips(assaultRifle)).toEqual(["ACCURATE", "AP"]);
  });

  test("a tagless profile falls back to the flattened ap/overkill/reliable flags", () => {
    const tagless: WeaponProfile = { ...assaultRifle, tags: [], ap: true, overkill: true, reliable: 2 };
    expect(weaponChips(tagless)).toEqual(["AP", "OVERKILL", "RELIABLE 2"]);
  });

  test("a tagless profile with no flags set renders no chips", () => {
    const bare: WeaponProfile = { ...assaultRifle, tags: [], ap: false, overkill: false, reliable: 0 };
    expect(weaponChips(bare)).toEqual([]);
  });

  test("an undefined tags array also falls back to the flags", () => {
    const { tags: _tags, ...rest } = assaultRifle;
    const noTagsField = { ...rest, ap: true } as WeaponProfile;
    expect(weaponChips(noTagsField)).toEqual(["AP"]);
  });
});
