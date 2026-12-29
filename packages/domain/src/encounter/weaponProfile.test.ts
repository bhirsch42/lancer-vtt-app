/**
 * `selectWeaponProfile` — the multi-profile weapon selection seam. A weapon object IS its own
 * default firing profile; `profiles` lists the alternates (Spin-Up, the Charge-Rail tiers).
 * Selection is a pure function of the frozen weapon + a recorded `profileId`. The state-lookup
 * selector (Apocalypse Die) lives in the atom interpreter; this file proves the recorded-choice
 * seam.
 */
import { describe, expect, test } from "bun:test";
import { describeWeaponInstance, selectWeaponProfile, weaponInstanceKey } from "./types";
import type { WeaponProfile } from "./types";

/** A single-profile weapon (the common case — no `profiles`). */
function singleProfile(): WeaponProfile {
  return {
    id: "mw_assault_rifle",
    name: "Assault Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
  };
}

/** A multi-profile weapon: a default (Standard) + one alternate (Spin-Up). */
function multiProfile(): WeaponProfile {
  return {
    id: "mw_assault_cannon",
    name: "Assault Cannon (Standard)",
    damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
    profiles: [
      {
        id: "mw_assault_cannon_spinup",
        name: "Assault Cannon (Spin-Up)",
        damage: { count: 4, sides: 6, bonus: 0, type: "explosive" },
        ap: true,
        overkill: false,
        reliable: 0,
      },
    ],
  };
}

describe("selectWeaponProfile (effects-engine E1, D6)", () => {
  test("a single-profile weapon always resolves as itself", () => {
    const w = singleProfile();
    expect(selectWeaponProfile(w, undefined)).toBe(w);
    expect(selectWeaponProfile(w, "anything")).toBe(w);
  });

  test("no profileId picks the weapon's default profile (itself)", () => {
    const w = multiProfile();
    expect(selectWeaponProfile(w, undefined)).toBe(w);
  });

  test("the weapon's own id selects the default profile (itself)", () => {
    const w = multiProfile();
    expect(selectWeaponProfile(w, "mw_assault_cannon")).toBe(w);
  });

  test("a matching profileId selects the named alternate", () => {
    const w = multiProfile();
    const selected = selectWeaponProfile(w, "mw_assault_cannon_spinup");
    expect(selected.name).toBe("Assault Cannon (Spin-Up)");
    expect(selected.damage.count).toBe(4);
    expect(selected.ap).toBe(true);
  });

  test("an unmatched profileId falls back to the default profile", () => {
    const w = multiProfile();
    expect(selectWeaponProfile(w, "no_such_profile")).toBe(w);
  });
});

describe("describeWeaponInstance (npc-gear-destruction Phase 3 — decodes the npc: scheme)", () => {
  test("a mount/slot instance key decodes to a 1-based mount/slot phrase", () => {
    const w: WeaponProfile = { ...singleProfile(), instanceId: "0:0" };
    expect(describeWeaponInstance(w)).toBe("mount 1 slot 1");
  });

  test("an npc: instance key (freezeNpcWeapon's flat synthetic-mount scheme) decodes to a 1-based NPC weapon phrase", () => {
    const w: WeaponProfile = { ...singleProfile(), instanceId: "npc:0" };
    expect(weaponInstanceKey(w)).toBe("npc:0");
    expect(describeWeaponInstance(w)).toBe("NPC weapon 1");
    const second: WeaponProfile = { ...singleProfile(), instanceId: "npc:3" };
    expect(describeWeaponInstance(second)).toBe("NPC weapon 4");
  });

  test("an unrecognized instance-key scheme falls back to the raw key", () => {
    const w: WeaponProfile = { ...singleProfile(), instanceId: "manual-ish-but-not-quite" };
    expect(describeWeaponInstance(w)).toBe("manual-ish-but-not-quite");
  });
});
