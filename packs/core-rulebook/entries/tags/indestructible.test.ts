/**
 * Entry test — `tg_indestructible` (Indestructible, Core p.105).
 *
 * **This entity ships `effects: []`** (see the entry module's doc comment) — its full
 * mechanization already lives one layer down, in `packages/rules/src/encounter/tables.ts`'s
 * System Trauma destroy-eligibility gates, NOT in overlay/combat-resolution content. There is
 * no sidecar overlay entry worth reading (an empty-effects overlay is a no-op), so this entry test
 * does NOT load a sidecar overlay — it pins the actual ENGINE behavior the prose describes,
 * mirroring `pg_assault_hardsuit`'s own "engine-native, no overlay footprint" entry test shape.
 * Per `TESTING.md`: "An entry test over engine behavior (compute/resolver, no overlay read) must be
 * green NOW."
 *
 * Mechanism traced (`packages/rules/src/encounter/tables.ts`, LL0 DSL Primitives III P2,
 * `destruction_immune`): `isIndestructible(tags)` reads the frozen `tg_indestructible` tag ref
 * off an equipped weapon/system's `tags` array; `isWeaponDestroyable`/`isSystemDestroyable`
 * (the System Trauma PICK-eligibility gates) and `mountLiveWeapons` (the same-mount COLLATERAL
 * wipe) all consult it — an absolute exclusion from destruction, unlike Limited's charge-gated
 * pick-only exemption. The exhaustive engine-layer proof already lives in `tables.test.ts`'s
 * "tg_indestructible exclusion (`destruction_immune`, P2)" describe block (mount-pick exclusion,
 * mount-collateral exclusion, system-pick exclusion, category-flip) — this colocated entry test
 * re-proves the two RAW-load-bearing shapes (pick exclusion + collateral survival) through the
 * SAME public `resolveStructureDamage` entry point, transcribed independently so the pack's own
 * entry test doesn't just import the engine test file.
 */
import { describe, expect, test } from "bun:test";
import type { Combatant, WeaponProfile } from "@lancer-vtt/domain";
import { resolveStructureDamage, scriptedDiceSource } from "@lancer-vtt/rules";

function weapon(id: string, instanceId: string, over: Partial<WeaponProfile> = {}): WeaponProfile {
  return {
    id,
    instanceId,
    name: id,
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    ...over,
  };
}

function mech(over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "M",
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      destructionOutcome: "wreck",
      allegiance: "pc",
      weapons: [],
      ...over,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

const destroyItemSteps = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "destroy_item") as unknown as { op: "destroy_item"; target: string; key: string; destroyed: boolean }[];

describe("tg_indestructible — engine-native System Trauma exclusion (no overlay footprint)", () => {
  test("mount PICK — a mount bearing ONLY an Indestructible weapon is skipped for a destroyable mount", () => {
    const wIndestructible = weapon("wpn_indestructible", "0:0", { tags: [{ id: "tg_indestructible" }] });
    const wNormal = weapon("wpn_normal", "1:0");
    const m = mech({
      weapons: [wIndestructible, wNormal],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Main", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /* cat */ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
  });

  test("mount COLLATERAL — an Indestructible weapon sharing a valid mount survives while its non-indestructible mount-mate dies", () => {
    const wNormal = weapon("wpn_a", "0:0");
    const wIndestructible = weapon("wpn_b", "0:1", { tags: [{ id: "tg_indestructible" }] });
    const m = mech({
      weapons: [wNormal, wIndestructible],
      mounts: [{ type: "Aux/Aux", slots: [{ weaponInstanceId: "0:0" }, { weaponInstanceId: "0:1" }] }],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /* cat */ 2]) , turnOrdinal: 0 });
    // ONLY the non-indestructible weapon dies — Indestructible is an absolute exemption from
    // the whole blast radius, unlike an out-of-charge Limited weapon (which dies as collateral).
    expect(destroyItemSteps(r.steps)).toEqual([{ op: "destroy_item", target: "M", key: "0:0", destroyed: true }]);
  });

  test("control: without the tag, BOTH mount-mates die as collateral (honest degrade — the tag is what carves out the exemption)", () => {
    const wA = weapon("wpn_a", "0:0");
    const wB = weapon("wpn_b", "0:1");
    const m = mech({
      weapons: [wA, wB],
      mounts: [{ type: "Aux/Aux", slots: [{ weaponInstanceId: "0:0" }, { weaponInstanceId: "0:1" }] }],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([3, /* cat */ 2]) , turnOrdinal: 0 });
    expect(destroyItemSteps(r.steps).length).toBe(2);
  });
});
