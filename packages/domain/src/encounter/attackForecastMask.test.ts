/**
 * `maskAttackForecast` per viewer (`target-hover-forecast` 1.4). The forecast literals here are
 * the shape `forecastAttack` returns (the rules package cannot be imported from here); the
 * real-engine half — a class-tier Aegis conferring −2 onto its ally, masked for a player — lives
 * in `packages/rules/src/encounter/attackForecast.parity.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { FORECAST_UNKNOWN, type AttackForecast } from "./attackForecast";
import { maskAttackForecast } from "./attackForecastMask";
import { emptyEncounter } from "./migrate";
import { UNDISCLOSED_FEATURE_NAME, UNDISCLOSED_WEAPON_NAME } from "./steps";
import type { Combatant, DisclosureLevel, EncounterState } from "./types";

function pc(id: string, slot: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    controllerSlotId: slot,
    base: { maxHp: 10, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", weapons: [{ id: "mw_heavy_machine_gun", name: "Heavy Machine Gun", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A hostile NPC carrying a feature (a conferred-accuracy source) and a weapon, at `disclosure`. */
function hostile(id: string, disclosure: DisclosureLevel | undefined, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: {
      maxHp: 12, armor: 2, evasion: 10, edef: 8, speed: 4, size: 1, allegiance: "npc",
      weapons: [{ id: "npcf_bombard_cannon_bombard", name: "Bombard Cannon", damage: { count: 0, sides: 0, bonus: 5, type: "explosive" }, ap: false, overkill: false, reliable: 0 }],
      npcFeatures: [{ name: "Guardian", type: "Trait" }],
      npcFeatureEffectIds: ["npcf_guardian_aegis"],
    },
    current: { hp: 12, heat: 0 },
    statuses: [],
    ...(disclosure !== undefined ? { disclosure } : {}),
    ...over,
  };
}

function stateOf(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena");
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])) };
}

/** P attacks H while H's ally G confers −2 (carried by G) and H itself is Stunned. */
function forecast(): AttackForecast {
  return {
    attackerId: "P",
    targetId: "H",
    weaponId: "mw_heavy_machine_gun",
    techAttack: false,
    contributions: [
      { kind: "modifier", name: "tg_inaccurate", carrier: "P", side: "attacker", value: -1 },
      { kind: "modifier", name: "Lock On", carrier: "H", side: "target", value: 1 },
      { kind: "modifier", name: "npcf_guardian_aegis", carrier: "G", side: "target", value: -2 },
      { kind: "cover", name: "soft cover", carrier: "H", side: "target", value: -1 },
    ],
    net: -3,
    bonus: 1,
    cover: "soft",
    defence: { vs: "evasion", value: 5, cappedFrom: 10, evasionCap: 5 },
    damage: { ap: false, armor: 2, armorIgnored: false, perType: [{ instance: 0, type: "kinetic", armor: 2, resistant: false, immune: false, doubled: false }], doubled: false, substituteStructure: false, overshield: 0 },
    riders: { advantage: false, consumeOnHit: ["Lock On"] },
    warnings: [],
    hitChance: { hit: 0.6, crit: 0.05 },
  };
}

const PLAYER = { viewerSlot: "p1", role: "player" as const };

describe("maskAttackForecast — GM, full view and allies see it unchanged", () => {
  test("the GM sees every number and every real name, even on a class-tier hostile", () => {
    const f = forecast();
    const masked = maskAttackForecast(f, { state: stateOf(pc("P", "p1"), hostile("H", "class"), hostile("G", "class")), viewerSlot: null, role: "gm" });
    expect(masked).toEqual(f);
  });

  test("a view grant on the target unmasks its numbers; the conferring ally's name stays masked (its own tier)", () => {
    const f = forecast();
    const state = stateOf(pc("P", "p1"), hostile("H", "class", { visibilityGrantSlotIds: ["p1"] }), hostile("G", "class"));
    const masked = maskAttackForecast(f, { state, ...PLAYER });
    expect(masked.defence).toEqual(f.defence);
    expect(masked.hitChance).toEqual(f.hitChance);
    expect(masked.damage).toEqual(f.damage);
    expect(masked.contributions[2]!.name).toBe(UNDISCLOSED_FEATURE_NAME);
  });

  test("an allied target (a PC shot by a PC) is never masked", () => {
    const f = { ...forecast(), targetId: "Q", contributions: [] };
    const masked = maskAttackForecast(f, { state: stateOf(pc("P", "p1"), pc("Q", "p2")), ...PLAYER });
    expect(masked).toEqual(f);
  });
});

describe("maskAttackForecast — per disclosure tier", () => {
  test("class: the target's numbers are unknown and a class-tier carrier's feature becomes the sentinel, value kept", () => {
    const f = forecast();
    const masked = maskAttackForecast(f, { state: stateOf(pc("P", "p1"), hostile("H", "class"), hostile("G", "class")), ...PLAYER });
    expect(masked.defence).toEqual({ vs: "evasion", value: FORECAST_UNKNOWN, evasionCap: 5 });
    expect(masked.hitChance).toBe(FORECAST_UNKNOWN);
    expect(masked.damage).toEqual({ ap: false, armor: FORECAST_UNKNOWN, armorIgnored: false, perType: FORECAST_UNKNOWN, doubled: false, substituteStructure: false, overshield: FORECAST_UNKNOWN });
    expect(masked.contributions.map((c) => c.name)).toEqual(["tg_inaccurate", "Lock On", UNDISCLOSED_FEATURE_NAME, "soft cover"]);
    // Replace, never drop: the itemization still balances the net.
    expect(masked.contributions.reduce((a, c) => a + c.value, 0)).toBe(masked.net);
  });

  test("an unset disclosure reads as class (the RAW default)", () => {
    const masked = maskAttackForecast(forecast(), { state: stateOf(pc("P", "p1"), hostile("H", undefined), hostile("G", undefined)), ...PLAYER });
    expect(masked.defence.value).toBe(FORECAST_UNKNOWN);
    expect(masked.contributions[2]!.name).toBe(UNDISCLOSED_FEATURE_NAME);
  });

  test("loadout: names are real, but the stat block is still unknown", () => {
    const masked = maskAttackForecast(forecast(), { state: stateOf(pc("P", "p1"), hostile("H", "loadout"), hostile("G", "loadout")), ...PLAYER });
    expect(masked.contributions[2]!.name).toBe("npcf_guardian_aegis");
    expect(masked.defence.value).toBe(FORECAST_UNKNOWN);
    expect(masked.hitChance).toBe(FORECAST_UNKNOWN);
  });

  test("full: everything shows", () => {
    const f = forecast();
    const masked = maskAttackForecast(f, { state: stateOf(pc("P", "p1"), hostile("H", "full"), hostile("G", "full")), ...PLAYER });
    expect(masked).toEqual(f);
  });

  test("a class-tier hostile's own weapon earns the weapon sentinel", () => {
    const f = { ...forecast(), attackerId: "H", targetId: "P", contributions: [{ kind: "weapon" as const, name: "npcf_bombard_cannon_bombard", carrier: "H", side: "attacker" as const, value: -1 }], net: -1 };
    const masked = maskAttackForecast(f, { state: stateOf(pc("P", "p1"), hostile("H", "class")), ...PLAYER });
    expect(masked.contributions[0]!.name).toBe(UNDISCLOSED_WEAPON_NAME);
    // The target is the viewer's own mech: its numbers are known.
    expect(masked.defence.value).toBe(5);
  });

  test("a co-controller of the class-tier hostile still sees the mask (decisions/0179)", () => {
    const state = stateOf(pc("P", "p1"), hostile("H", "class", { coControllerSlotIds: ["p1"] }), hostile("G", "class"));
    const masked = maskAttackForecast(forecast(), { state, ...PLAYER });
    expect(masked.defence.value).toBe(FORECAST_UNKNOWN);
  });

  test("a target the state no longer has fails closed", () => {
    const masked = maskAttackForecast(forecast(), { state: stateOf(pc("P", "p1")), ...PLAYER });
    expect(masked.hitChance).toBe(FORECAST_UNKNOWN);
  });

  test("it never mutates the forecast it was handed", () => {
    const f = forecast();
    const before = structuredClone(f);
    maskAttackForecast(f, { state: stateOf(pc("P", "p1"), hostile("H", "class"), hostile("G", "class")), ...PLAYER });
    expect(f).toEqual(before);
  });
});
