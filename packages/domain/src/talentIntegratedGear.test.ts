/**
 * Talent-integrated gear — auto-grant derivation + exclusive-replace + the
 * manual-equip block predicate. Real core compendium (Engineer, Nuclear
 * Cavalier, Walking Armory, Technophile all ship in core data).
 */
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData } from "./types";
import { seededGmsLicense } from "./licenses";
import { talentIntegratedGrants, isIntegratedTalentItem } from "./talentIntegratedGear";

const compendium: Compendium = loadCoreCompendium();

function pilot(over: Partial<PilotData>): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [seededGmsLicense()],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [],
    owner: null,
    ...over,
  };
}

describe("talentIntegratedGrants", () => {
  test("Engineer r3 grants Prototype Weapon III ONLY — I and II are absent (D2 exclusive-skip)", () => {
    const p = pilot({ talents: { t_engineer: 3 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.weaponIds).toEqual(["mw_prototype_3"]);
    expect(grant.weaponIds).not.toContain("mw_prototype_1");
    expect(grant.weaponIds).not.toContain("mw_prototype_2");
    expect(grant.systemIds).toEqual([]);
  });

  test("Engineer r1 grants Prototype Weapon I only", () => {
    const p = pilot({ talents: { t_engineer: 1 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.weaponIds).toEqual(["mw_prototype_1"]);
  });

  test("Engineer r2 grants Prototype Weapon II only (I superseded)", () => {
    const p = pilot({ talents: { t_engineer: 2 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.weaponIds).toEqual(["mw_prototype_2"]);
  });

  test("Nuclear Cavalier r3 grants Fuel Rod Gun", () => {
    const p = pilot({ talents: { t_nuclear_cavalier: 3 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.weaponIds).toEqual(["mw_fuel_rod_gun"]);
  });

  test("Nuclear Cavalier r1/r2 grants nothing (only r3 carries an integrated item)", () => {
    const p = pilot({ talents: { t_nuclear_cavalier: 2 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.weaponIds).toEqual([]);
    expect(grant.systemIds).toEqual([]);
  });

  test("Walking Armory r3 grants Ammo Case III only (systems split, D2 exclusive-skip)", () => {
    const p = pilot({ talents: { t_walking_armory: 3 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.systemIds).toEqual(["ms_walking_armory_3"]);
    expect(grant.systemIds).not.toContain("ms_walking_armory_1");
    expect(grant.systemIds).not.toContain("ms_walking_armory_2");
    expect(grant.weaponIds).toEqual([]);
  });

  test("a talentless pilot grants nothing", () => {
    const p = pilot({ talents: {} });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant).toEqual({ weaponIds: [], systemIds: [] });
  });

  test("Technophile (special_equipment, not integrated) grants nothing — the NHP carve-out", () => {
    const p = pilot({ talents: { t_technophile: 3 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.weaponIds).toEqual([]);
    expect(grant.systemIds).toEqual([]);
  });

  test("multiple integrated talents combine, each independently exclusive-replaced", () => {
    const p = pilot({ talents: { t_engineer: 3, t_walking_armory: 2, t_nuclear_cavalier: 3 } });
    const grant = talentIntegratedGrants(p, compendium);
    expect(grant.weaponIds.sort()).toEqual(["mw_fuel_rod_gun", "mw_prototype_3"]);
    expect(grant.systemIds).toEqual(["ms_walking_armory_2"]);
  });

  test("an unresolved/unheld talent id contributes nothing (honest no-op, not a crash)", () => {
    const p = pilot({ talents: { t_not_a_real_talent: 3 } });
    expect(() => talentIntegratedGrants(p, compendium)).not.toThrow();
    expect(talentIntegratedGrants(p, compendium)).toEqual({ weaponIds: [], systemIds: [] });
  });
});

describe("isIntegratedTalentItem", () => {
  test("mw_prototype_1 (Engineer r1 integrated weapon) is integrated", () => {
    const item = compendium.getById("weapon", "mw_prototype_1")!;
    expect(isIntegratedTalentItem(item, compendium)).toBe(true);
  });

  test("mw_fuel_rod_gun (Nuclear Cavalier r3 integrated weapon) is integrated", () => {
    const item = compendium.getById("weapon", "mw_fuel_rod_gun")!;
    expect(isIntegratedTalentItem(item, compendium)).toBe(true);
  });

  test("ms_walking_armory_1 (Walking Armory r1 integrated system) is integrated", () => {
    const item = compendium.getById("system", "ms_walking_armory_1")!;
    expect(isIntegratedTalentItem(item, compendium)).toBe(true);
  });

  test("ms_technophile_1 (special_equipment, NOT integrated) is NOT integrated — the G4 carve-out", () => {
    const item = compendium.getById("system", "ms_technophile_1")!;
    expect(isIntegratedTalentItem(item, compendium)).toBe(false);
  });

  test("a plain GMS weapon (no talent_id at all) is NOT integrated", () => {
    // GMS SSC, or any core rank-0 weapon with no talent link.
    const item = compendium.list("weapon").find((w) => !("talent_id" in w) || w.talent_id === undefined);
    expect(item).toBeDefined();
    expect(isIntegratedTalentItem(item!, compendium)).toBe(false);
  });
});
