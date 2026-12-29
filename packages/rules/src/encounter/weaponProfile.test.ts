/**
 * Weapon-profile parsing tests. The
 * compendium-weapon → frozen `WeaponProfile` parse layer: damage-val parsing
 * (`"2d6"`, `"1d3+3"`, flat number), damage-type normalization, and the
 * mitigation tags (`tg_ap` / `tg_overkill` / `tg_reliable {N}`).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  freezeWeaponProfile,
  freezeNpcWeapon,
  weaponProfileId,
  parseDamageVal,
  normalizeDamageType,
  normalizeWeaponType,
  sidearmFightAllowance,
  type RawWeapon,
  type RawNpcFeature,
} from "./weaponProfile";
import type { WeaponProfile } from "@lancer-vtt/domain";

describe("parseDamageVal", () => {
  test("NdM → count/sides, no bonus", () => {
    expect(parseDamageVal("2d6")).toEqual({ count: 2, sides: 6, bonus: 0 });
  });
  test("NdM+K → count/sides + bonus", () => {
    expect(parseDamageVal("1d3+3")).toEqual({ count: 1, sides: 3, bonus: 3 });
  });
  test("NdM-K → negative bonus", () => {
    expect(parseDamageVal("2d6-1")).toEqual({ count: 2, sides: 6, bonus: -1 });
  });
  test("a plain number string → flat bonus", () => {
    expect(parseDamageVal("3")).toEqual({ count: 0, sides: 0, bonus: 3 });
  });
  test("a numeric val → flat bonus", () => {
    expect(parseDamageVal(2)).toEqual({ count: 0, sides: 0, bonus: 2 });
  });
  test("garbage → all-zero", () => {
    expect(parseDamageVal("???")).toEqual({ count: 0, sides: 0, bonus: 0 });
    expect(parseDamageVal(undefined)).toEqual({ count: 0, sides: 0, bonus: 0 });
  });
});

describe("normalizeDamageType", () => {
  test("lowercases the capitalized compendium types", () => {
    expect(normalizeDamageType("Kinetic")).toBe("kinetic");
    expect(normalizeDamageType("Energy")).toBe("energy");
    expect(normalizeDamageType("Explosive")).toBe("explosive");
    expect(normalizeDamageType("Burn")).toBe("burn");
    expect(normalizeDamageType("Heat")).toBe("heat");
    expect(normalizeDamageType("Variable")).toBe("variable");
  });
  test("unknown/absent → kinetic (the ordinary default)", () => {
    expect(normalizeDamageType("Quantum")).toBe("kinetic");
    expect(normalizeDamageType(undefined)).toBe("kinetic");
  });
});

describe("freezeWeaponProfile", () => {
  test("freezes the first damage entry + mitigation tags", () => {
    const raw: RawWeapon = {
      id: "mw_assault_rifle",
      name: "Assault Rifle",
      damage: [{ type: "Kinetic", val: "1d6" }],
      tags: [{ id: "tg_reliable", val: 2 }],
    };
    expect(freezeWeaponProfile(raw, "fallback")).toEqual({
      id: "mw_assault_rifle",
      name: "Assault Rifle",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 2,
      // The frozen tag refs the overlay loader binds against.
      tags: [{ id: "tg_reliable", val: 2 }],
    });
  });

  test("AP + overkill tags flatten to booleans", () => {
    const raw: RawWeapon = {
      id: "mw_segment_knife",
      name: "Segment Knife",
      damage: [{ type: "Energy", val: "1d3+1" }],
      tags: [{ id: "tg_overkill" }, { id: "tg_ap" }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.ap).toBe(true);
    expect(p.overkill).toBe(true);
    expect(p.reliable).toBe(0);
    expect(p.damage).toEqual({ count: 1, sides: 3, bonus: 1, type: "energy" });
  });

  test("a weapon with no damage/tags freezes a 0-damage no-tag profile", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare" }, "fallback");
    expect(p.damage).toEqual({ count: 0, sides: 0, bonus: 0, type: "kinetic" });
    expect(p.ap).toBe(false);
    expect(p.overkill).toBe(false);
    expect(p.reliable).toBe(0);
    expect(p.selfHeat).toBeUndefined();
  });

  // Heat (Self) (`tg_heat_self {N}`): freezes to a flattened
  // numeric field, the same shape `tg_reliable {N}` uses.
  test("tg_heat_self {N} freezes to selfHeat: N", () => {
    const raw: RawWeapon = {
      id: "mw_thermal_lance",
      name: "Thermal Lance",
      damage: [{ type: "Energy", val: "2d6" }],
      tags: [{ id: "tg_heat_self", val: 2 }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.selfHeat).toBe(2);
    expect(p.tags).toEqual([{ id: "tg_heat_self", val: 2 }]); // the frozen tag ref survives too
  });

  // Loading — flattened at `freezeProfileCore`, shared by both
  // the mech (`freezeWeaponProfile`) and NPC (`freezeNpcWeapon`) freeze sites.
  test("tg_loading freezes to loading: true (mech freeze)", () => {
    const raw: RawWeapon = {
      id: "mw_thumper_cannon",
      name: "Thumper Cannon",
      damage: [{ type: "Explosive", val: "3d6" }],
      tags: [{ id: "tg_loading" }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.loading).toBe(true);
    expect(p.tags).toEqual([{ id: "tg_loading" }]);
  });

  test("no tg_loading tag → loading is omitted (additive/optional, the common case)", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(p.loading).toBeUndefined();
  });

  test("tg_loading freezes to loading: true on the NPC weapon-feature freeze path too (shared core)", () => {
    const feature: RawNpcFeature = {
      id: "npcf_thumper",
      name: "Thumper Cannon",
      type: "Weapon",
      damage: [{ type: "Explosive", val: [10, 12, 14] }],
      tags: [{ id: "tg_loading" }],
    };
    const p = freezeNpcWeapon(feature, 1, "npc:0");
    expect(p.loading).toBe(true);
    expect(p.damage).toEqual({ count: 0, sides: 0, bonus: 10, type: "explosive" });
  });

  // Smart — flattened at `freezeProfileCore`, shared by both
  // the mech (`freezeWeaponProfile`) and NPC (`freezeNpcWeapon`) freeze sites, exactly like Loading.
  test("tg_smart freezes to smart: true (mech freeze)", () => {
    const raw: RawWeapon = {
      id: "mw_smartgun",
      name: "Smartgun",
      damage: [{ type: "Kinetic", val: "4" }],
      tags: [{ id: "tg_accurate" }, { id: "tg_seeking" }, { id: "tg_smart" }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.smart).toBe(true);
    expect(p.tags).toEqual([{ id: "tg_accurate" }, { id: "tg_seeking" }, { id: "tg_smart" }]);
  });

  test("no tg_smart tag → smart is omitted (additive/optional, the common case)", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(p.smart).toBeUndefined();
  });

  test("tg_smart freezes to smart: true on the NPC weapon-feature freeze path too (shared core)", () => {
    const feature: RawNpcFeature = {
      id: "npcf_nexus",
      name: "Nexus",
      type: "Weapon",
      damage: [{ type: "Kinetic", val: [3, 4, 5] }],
      tags: [{ id: "tg_smart" }],
    };
    const p = freezeNpcWeapon(feature, 1, "npc:0");
    expect(p.smart).toBe(true);
  });

  // Ordnance — flattened at `freezeProfileCore`, shared by
  // both the mech (`freezeWeaponProfile`) and NPC (`freezeNpcWeapon`) freeze sites, exactly
  // like Loading/Smart.
  test("tg_ordnance freezes to ordnance: true (mech freeze)", () => {
    const raw: RawWeapon = {
      id: "mw_railgun",
      name: "Railgun",
      mount: "Heavy",
      damage: [{ type: "Kinetic", val: "1d6+4" }],
      tags: [{ id: "tg_ap" }, { id: "tg_ordnance" }, { id: "tg_heat_self", val: 2 }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.ordnance).toBe(true);
    expect(p.tags).toEqual([{ id: "tg_ap" }, { id: "tg_ordnance" }, { id: "tg_heat_self", val: 2 }]);
  });

  test("no tg_ordnance tag → ordnance is omitted (additive/optional, the common case)", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(p.ordnance).toBeUndefined();
  });

  test("tg_ordnance freezes to ordnance: true on the NPC weapon-feature freeze path too (shared core)", () => {
    const feature: RawNpcFeature = {
      id: "npcf_ordnance",
      name: "Siege Cannon",
      type: "Weapon",
      damage: [{ type: "Explosive", val: [8, 10, 12] }],
      tags: [{ id: "tg_ordnance" }],
    };
    const p = freezeNpcWeapon(feature, 1, "npc:0");
    expect(p.ordnance).toBe(true);
  });

  // ── tg_sidearm ──
  test("tg_sidearm freezes to sidearm: true (pilot-gear freeze — same freezeWeaponProfile path)", () => {
    const raw: RawWeapon = {
      id: "pg_light_a_c",
      name: "Light A/C",
      damage: [{ type: "Kinetic", val: 1 }],
      tags: [{ id: "tg_sidearm" }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.sidearm).toBe(true);
    expect(p.tags).toEqual([{ id: "tg_sidearm" }]);
  });

  test("no tg_sidearm tag → sidearm is omitted (additive/optional, the common case)", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(p.sidearm).toBeUndefined();
  });

  // ── weapon CLASS (`type`) freeze ──
  test("a Rifle-typed weapon carries type: \"Rifle\" on the frozen profile", () => {
    const raw: RawWeapon = {
      id: "mw_assault_rifle",
      name: "Assault Rifle",
      type: "Rifle",
      damage: [{ type: "Kinetic", val: "1d6" }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.type).toBe("Rifle");
  });

  test("every closed-set weapon-class value freezes verbatim (title case, matching the compendium spelling)", () => {
    for (const t of ["CQB", "Cannon", "Launcher", "Melee", "Nexus", "Rifle", "Special", "Spool Weapon", "???"]) {
      const p = freezeWeaponProfile({ id: "w", name: "W", type: t, damage: [{ type: "Kinetic", val: "1" }] }, "fallback");
      expect(p.type).toBe(t);
    }
  });

  test("no type field → type is omitted (additive/optional, a pre-Phase-B frozen base)", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(p.type).toBeUndefined();
  });

  test("the LANDMINE: a pilot-gear entry's type: \"Weapon\" (the gear-kind classifier, not a weapon class) does NOT leak onto the frozen profile", () => {
    const raw: RawWeapon = {
      id: "pg_light_a_c",
      name: "Light A/C",
      type: "Weapon",
      damage: [{ type: "Kinetic", val: 1 }],
      tags: [{ id: "tg_sidearm" }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.type).toBeUndefined();
  });

  test("an unrecognized/homebrew type string is dropped, not passed through raw", () => {
    const p = freezeWeaponProfile(
      { id: "w", name: "Homebrew", type: "Quantum Blaster", damage: [{ type: "Kinetic", val: "1" }] },
      "fallback",
    );
    expect(p.type).toBeUndefined();
  });

  test("an alternate firing profile does NOT inherit the parent's type (mirrors mount — the compendium never carries a per-profile type either)", () => {
    const raw: RawWeapon = {
      id: "mw_multi",
      name: "Multi",
      type: "Cannon",
      damage: [{ type: "Kinetic", val: "1d6" }],
      profiles: [{ name: "Alt Mode", damage: [{ type: "Energy", val: "1d3" }] }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.type).toBe("Cannon");
    expect(p.profiles?.[0]!.type).toBeUndefined();
  });

  test("normalizeWeaponType: known values pass through verbatim, unknown/absent normalize away", () => {
    expect(normalizeWeaponType("Rifle")).toBe("Rifle");
    expect(normalizeWeaponType("Nexus")).toBe("Nexus");
    expect(normalizeWeaponType("Weapon")).toBeUndefined(); // the pilot-gear-kind collision
    expect(normalizeWeaponType("rifle")).toBeUndefined(); // case-sensitive, matches compendium spelling exactly
    expect(normalizeWeaponType(undefined)).toBeUndefined();
    expect(normalizeWeaponType(123)).toBeUndefined();
  });

  // Multi-profile weapons freeze their alternate `profiles`, each
  // with a derived `${baseId}__${slug(name)}` id the overlay `select` references.
  test("freezes alternate firing profiles with slug ids (the Apocalypse Rail shape)", () => {
    const raw: RawWeapon = {
      id: "mw_barbarossa_integrated",
      name: "Apocalypse Rail",
      damage: [{ type: "Explosive", val: "N/A" }], // default "cannot be fired"
      profiles: [
        { name: "Charge Rail: 4", damage: [{ type: "Explosive", val: "N/A" }] },
        { name: "Charge Rail: 3", damage: [{ type: "Explosive", val: "2d6" }] },
        { name: "Charge Rail: 2", damage: [{ type: "Explosive", val: "3d6" }] },
        { name: "Charge Rail: 1", damage: [{ type: "Explosive", val: "4d6" }] },
      ],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.profiles?.map((x) => x.id)).toEqual([
      "mw_barbarossa_integrated__charge_rail_4",
      "mw_barbarossa_integrated__charge_rail_3",
      "mw_barbarossa_integrated__charge_rail_2",
      "mw_barbarossa_integrated__charge_rail_1",
    ]);
    expect(p.profiles?.find((x) => x.id === "mw_barbarossa_integrated__charge_rail_2")?.damage).toEqual({
      count: 3,
      sides: 6,
      bonus: 0,
      type: "explosive",
    });
    // The unfireable "Charge Rail: 4" tier freezes to 0 damage (its "N/A" val).
    expect(p.profiles?.[0]?.damage).toEqual({ count: 0, sides: 0, bonus: 0, type: "explosive" });
  });

  test("a single-profile weapon omits `profiles` (the common case, unchanged)", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Rifle", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(p.profiles).toBeUndefined();
  });

  test("freezes the range/area entries, normalized to kind + numeric val", () => {
    const raw: RawWeapon = {
      id: "mw_mortar",
      name: "Mortar",
      damage: [{ type: "Explosive", val: "2d6" }],
      range: [
        { type: "Range", val: 15 },
        { type: "Blast", val: "1" }, // numeric string coerces
      ],
    };
    expect(freezeWeaponProfile(raw, "fallback").range).toEqual([
      { kind: "range", val: 15 },
      { kind: "blast", val: 1 },
    ]);
  });

  test("drops unknown patterns and non-positive vals; a no-range weapon omits the field", () => {
    const raw: RawWeapon = {
      id: "mw_x",
      name: "X",
      damage: [{ type: "Kinetic", val: "1d6" }],
      range: [
        { type: "Quantum", val: 5 }, // unknown pattern → dropped
        { type: "Range", val: 0 }, // 0 → no template → dropped
        { type: "Threat", val: 1 },
      ],
    };
    expect(freezeWeaponProfile(raw, "fallback").range).toEqual([{ kind: "threat", val: 1 }]);
    expect(freezeWeaponProfile({ id: "w", name: "Bare" }, "fallback").range).toBeUndefined();
  });

  test("alternate firing profiles carry their own range (falling back to the base weapon's)", () => {
    const raw: RawWeapon = {
      id: "mw_multi",
      name: "Multi",
      damage: [{ type: "Energy", val: "1d6" }],
      range: [{ type: "Range", val: 5 }],
      profiles: [
        { name: "Focused", damage: [{ type: "Energy", val: "1d6" }], range: [{ type: "Line", val: 5 }] },
        { name: "Default Reach", damage: [{ type: "Energy", val: "1d6" }] }, // no own range → inherits base
      ],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.profiles?.find((x) => x.id === "mw_multi__focused")?.range).toEqual([{ kind: "line", val: 5 }]);
    expect(p.profiles?.find((x) => x.id === "mw_multi__default_reach")?.range).toEqual([{ kind: "range", val: 5 }]);
  });

  // Limited — flattened at
  // `freezeProfileCore`, shared by both the mech (`freezeWeaponProfile`) and NPC
  // (`freezeNpcWeapon`) freeze sites, exactly like Loading/Smart/Ordnance. REAL content:
  // `mw_fuel_rod_gun` (GMS, Main mount — Range 3/Threat 3, 1d3+2 Energy, `tg_limited {3}` +
  // `tg_unique`), which ships in `@massif/lancer-data` (the CLI proof's real weapon too).
  test("tg_limited {N} freezes to limited: N (mech freeze, real mw_fuel_rod_gun data)", () => {
    const raw: RawWeapon = {
      id: "mw_fuel_rod_gun",
      name: "Fuel Rod Gun",
      mount: "Main",
      damage: [{ type: "Energy", val: "1d3+2" }],
      range: [{ type: "Range", val: 3 }, { type: "Threat", val: 3 }],
      tags: [{ id: "tg_limited", val: 3 }, { id: "tg_unique" }],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.limited).toBe(3);
    expect(p.tags).toEqual([{ id: "tg_limited", val: 3 }, { id: "tg_unique" }]);
  });

  test("no tg_limited tag → limited is omitted (additive/optional, the common case)", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(p.limited).toBeUndefined();
  });

  test("tg_limited {N} freezes to limited: N on the NPC weapon-feature freeze path too (shared core)", () => {
    const feature: RawNpcFeature = {
      id: "npcf_stub_cannon",
      name: "Stub Cannon",
      type: "Weapon",
      damage: [{ type: "Explosive", val: [3, 4, 5] }],
      tags: [{ id: "tg_limited", val: 6 }, { id: "tg_knockback", val: 1 }],
    };
    const p = freezeNpcWeapon(feature, 1, "npc:0");
    expect(p.limited).toBe(6);
  });
});

describe("weaponProfileId", () => {
  test("slugs the profile name onto the base id", () => {
    expect(weaponProfileId("mw_x", "Charge Rail: 2")).toBe("mw_x__charge_rail_2");
    expect(weaponProfileId("mw_y", "Spin-Up")).toBe("mw_y__spin_up");
  });
});

// ── the allowance-override seam's first real content ──
describe("sidearmFightAllowance — decisions/0052's allowance seam, first populated for real", () => {
  const sidearm: WeaponProfile = { id: "w1", name: "Sidearm", damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, sidearm: true };
  const plain: WeaponProfile = { id: "w2", name: "Plain", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

  test("a loadout carrying a Sidearm weapon bumps fight's allowance to 2", () => {
    expect(sidearmFightAllowance([sidearm])).toEqual({ fight: 2 });
    expect(sidearmFightAllowance([plain, sidearm])).toEqual({ fight: 2 });
  });

  test("a loadout with no Sidearm weapon returns undefined — no override, the ordinary once-per-turn default", () => {
    expect(sidearmFightAllowance([plain])).toBeUndefined();
    expect(sidearmFightAllowance([])).toBeUndefined();
  });
});

// ── Rider damage — freeze layer ────────────────────────────────────────────────────
//
// Every `damage[]` entry freezes: the first → `damage`, the rest → `riders`, in
// source order. This is a pure
// freeze-layer proof.
describe("riders — mech weapon freeze (freezeProfileCore, synthetic data)", () => {
  test("a multi-entry weapon freezes the first entry as damage and the rest as riders, in source order", () => {
    const raw: RawWeapon = {
      id: "mw_synthetic_multi",
      name: "Synthetic Multi",
      damage: [
        { type: "Energy", val: "1d6" },
        { type: "Burn", val: "2" },
        { type: "Heat", val: "1" },
      ],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.damage).toEqual({ count: 1, sides: 6, bonus: 0, type: "energy" });
    expect(p.riders).toEqual([
      { count: 0, sides: 0, bonus: 2, type: "burn" },
      { count: 0, sides: 0, bonus: 1, type: "heat" },
    ]);
  });

  test("a single-entry weapon omits `riders` entirely (not `riders: []`)", () => {
    const p = freezeWeaponProfile(
      { id: "mw_single", name: "Single", damage: [{ type: "Kinetic", val: "1d6" }] },
      "fallback",
    );
    expect(p.riders).toBeUndefined();
    expect("riders" in p).toBe(false);
  });

  test("a no-damage weapon also omits `riders`", () => {
    const p = freezeWeaponProfile({ id: "w", name: "Bare" }, "fallback");
    expect(p.riders).toBeUndefined();
  });

  test("alternate firing profiles (effects-engine E1) each freeze their own riders independently", () => {
    const raw: RawWeapon = {
      id: "mw_multi_profile",
      name: "Multi Profile",
      damage: [{ type: "Kinetic", val: "1d6" }], // default profile: single-entry, no rider
      profiles: [
        {
          name: "Overcharge",
          damage: [
            { type: "Energy", val: "2d6" },
            { type: "Burn", val: "3" },
          ],
        },
      ],
    };
    const p = freezeWeaponProfile(raw, "fallback");
    expect(p.riders).toBeUndefined();
    const alt = p.profiles?.find((x) => x.id === "mw_multi_profile__overcharge");
    expect(alt?.damage).toEqual({ count: 2, sides: 6, bonus: 0, type: "energy" });
    expect(alt?.riders).toEqual([{ count: 0, sides: 0, bonus: 3, type: "burn" }]);
  });
});

describe("riders — NPC weapon freeze (freezeNpcWeapon, synthetic data)", () => {
  test("per-entry tier resolution: a scalar primary mixed with a per-tier rider each resolve independently", () => {
    const feature: RawNpcFeature = {
      id: "npcf_synthetic_mixed",
      name: "Synthetic Mixed",
      type: "Weapon",
      damage: [
        { type: "Energy", val: 3 }, // scalar — tier-invariant
        { type: "Burn", val: [4, 5, 6] }, // per-tier
      ],
    };
    expect(freezeNpcWeapon(feature, 1, "npc:0").damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "energy" });
    expect(freezeNpcWeapon(feature, 1, "npc:0").riders).toEqual([{ count: 0, sides: 0, bonus: 4, type: "burn" }]);
    expect(freezeNpcWeapon(feature, 3, "npc:0").damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "energy" });
    expect(freezeNpcWeapon(feature, 3, "npc:0").riders).toEqual([{ count: 0, sides: 0, bonus: 6, type: "burn" }]);
  });

  test("a single-entry NPC weapon omits `riders`", () => {
    const feature: RawNpcFeature = {
      id: "npcf_synthetic_single",
      name: "Synthetic Single",
      type: "Weapon",
      damage: [{ type: "Kinetic", val: [3, 4, 5] }],
    };
    const p = freezeNpcWeapon(feature, 2, "npc:0");
    expect(p.riders).toBeUndefined();
    expect("riders" in p).toBe(false);
  });
});

describe("riders — real v3 NPC pack fixtures (npc-weapon-rider-damage Phase 1 data survey)", () => {
  const FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");
  const v3 = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, "lancer-npc-data-v3.lcp"))))]);
  const feature = (id: string): RawNpcFeature => {
    const f = v3.getById("npc_feature", id) as RawNpcFeature | undefined;
    if (!f) throw new Error(`fixture feature not found: ${id}`);
    return f;
  };

  test("Aegis Light Laser: Energy 3 primary (tier-invariant) + Burn rider, tier-resolved", () => {
    const f = feature("npcf_light_laser_aegis");
    const t1 = freezeNpcWeapon(f, 1, "npc:0");
    expect(t1.damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "energy" });
    expect(t1.riders).toEqual([{ count: 0, sides: 0, bonus: 2, type: "burn" }]);
    const t3 = freezeNpcWeapon(f, 3, "npc:0");
    expect(t3.damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "energy" });
    expect(t3.riders).toEqual([{ count: 0, sides: 0, bonus: 6, type: "burn" }]);
  });

  test("Ultra Hellfire Projector: scalar Energy 3 primary + per-tier Burn rider — the mixed scalar/per-tier fixture", () => {
    const f = feature("npcf_hellfire_projector_ultra");
    const t1 = freezeNpcWeapon(f, 1, "npc:0");
    expect(t1.damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "energy" });
    expect(t1.riders).toEqual([{ count: 0, sides: 0, bonus: 4, type: "burn" }]);
    const t3 = freezeNpcWeapon(f, 3, "npc:0");
    // The Energy primary stays 3 at every tier (scalar); only the Burn rider scales.
    expect(t3.damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "energy" });
    expect(t3.riders).toEqual([{ count: 0, sides: 0, bonus: 6, type: "burn" }]);
  });

  test("Pyro Napalm Bomb: Burn primary + Heat rider, both tier-resolved", () => {
    const f = feature("npcf_napalm_bomb_pyro");
    const t2 = freezeNpcWeapon(f, 2, "npc:0");
    expect(t2.damage).toEqual({ count: 0, sides: 0, bonus: 4, type: "burn" });
    expect(t2.riders).toEqual([{ count: 0, sides: 0, bonus: 4, type: "heat" }]);
  });

  test("Hornet Hex Missiles (single-entry Heat primary) omits `riders` (the heat-routing fixture, unaffected by this phase)", () => {
    const f = feature("npcf_hex_missiles_hornet");
    const p = freezeNpcWeapon(f, 1, "npc:0");
    expect(p.damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "heat" });
    expect(p.riders).toBeUndefined();
  });

  // ── innate weapon Accuracy/Difficulty (npc-features-fielded-roster Phase 3.2, RAW Core p.281) ──
  test("Anti-Materiel Rifle: scalar accuracy 2 (every tier)", () => {
    const f = feature("npcf_anti_materiel_rifle_sniper");
    expect(f.accuracy).toBe(2);
    expect(freezeNpcWeapon(f, 1, "npc:0").accuracy).toBe(2);
    expect(freezeNpcWeapon(f, 3, "npc:0").accuracy).toBe(2);
  });

  test("Bombard Cannon: scalar accuracy -1 (Difficulty, every tier)", () => {
    const f = feature("npcf_bombard_cannon_bombard");
    expect(f.accuracy).toBe(-1);
    expect(freezeNpcWeapon(f, 1, "npc:0").accuracy).toBe(-1);
  });

  test("Combat Knife: no accuracy field at all — omitted, never a 0 sentinel", () => {
    const f = feature("npcf_combat_knife_assault");
    expect(f.accuracy).toBeUndefined();
    const p = freezeNpcWeapon(f, 1, "npc:0");
    expect(p.accuracy).toBeUndefined();
    expect("accuracy" in p).toBe(false);
  });

  test("Ram Cannon: per-tier accuracy [1,2,3] — tier-resolved like attack_bonus", () => {
    const f = feature("npcf_ram_cannon_cataphract");
    expect(f.accuracy).toEqual([1, 2, 3]);
    expect(freezeNpcWeapon(f, 1, "npc:0").accuracy).toBe(1);
    expect(freezeNpcWeapon(f, 2, "npc:0").accuracy).toBe(2);
    expect(freezeNpcWeapon(f, 3, "npc:0").accuracy).toBe(3);
  });
});
