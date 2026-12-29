/**
 * `resolveWeaponProfile` — the display-tier weapon+mod profile composition. Proves
 * the COMP/CON concat semantics over real core data: the mod's
 * `added_damage`/`added_range`/`added_tags` are appended to the host weapon's own
 * profile, and an unmodded/unresolved weapon is unchanged.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { resolveWeaponProfile } from "./weaponProfileResolve";

const compendium = loadCoreCompendium();

const ASSAULT_RIFLE = "mw_assault_rifle"; // type Rifle: dmg 1d6 Kinetic, range 10, tag reliable 2
const MORTAR = "mw_mortar"; // type Cannon: range [Range 15, Blast 1]
const MOD_TAGS = "wm_nanocomposite_adaptation"; // adds tags smart + seeking (Rifle-fit)
const MOD_RANGE = "wm_stabilizer_mod"; // adds range Range 5 + tag ordnance (Launcher/Cannon)

describe("resolveWeaponProfile", () => {
  test("an unmodded weapon returns its own damage/range/tags unchanged", () => {
    const p = resolveWeaponProfile(ASSAULT_RIFLE, null, compendium);
    expect(p.name).toBe("Assault Rifle");
    expect(p.modId).toBeNull();
    expect(p.damage).toEqual([{ type: "Kinetic", val: "1d6" }]);
    expect(p.range).toEqual([{ type: "Range", val: 10 }]);
    expect(p.tags).toEqual([{ id: "tg_reliable", val: 2 }]);
  });

  test("a mod's added_tags are concatenated onto the weapon's tags", () => {
    const p = resolveWeaponProfile(ASSAULT_RIFLE, MOD_TAGS, compendium);
    expect(p.modId).toBe(MOD_TAGS);
    // Weapon's own reliable tag stays, the mod's smart+seeking append.
    expect(p.tags).toEqual([
      { id: "tg_reliable", val: 2 },
      { id: "tg_smart" },
      { id: "tg_seeking" },
    ]);
    // Damage/range unchanged (this mod adds no damage/range).
    expect(p.damage).toEqual([{ type: "Kinetic", val: "1d6" }]);
    expect(p.range).toEqual([{ type: "Range", val: 10 }]);
  });

  test("a mod's added_range is concatenated onto the weapon's range", () => {
    const p = resolveWeaponProfile(MORTAR, MOD_RANGE, compendium);
    // Mortar's own [Range 15, Blast 1] plus the mod's Range 5.
    expect(p.range).toEqual([
      { type: "Range", val: 15 },
      { type: "Blast", val: 1 },
      { type: "Range", val: 5 },
    ]);
    // And the mod's added tag (ordnance) appends.
    expect(p.tags.some((t) => t.id === "tg_ordnance")).toBe(true);
  });

  test("an unresolved weapon id yields a null name and empty profile", () => {
    const p = resolveWeaponProfile("mw_nope", null, compendium);
    expect(p.name).toBeNull();
    expect(p.damage).toEqual([]);
    expect(p.range).toEqual([]);
    expect(p.tags).toEqual([]);
  });

  test("an unresolved mod id is ignored (weapon profile unchanged)", () => {
    const p = resolveWeaponProfile(ASSAULT_RIFLE, "wm_nope", compendium);
    expect(p.tags).toEqual([{ id: "tg_reliable", val: 2 }]);
    expect(p.modName).toBeNull();
  });
});
