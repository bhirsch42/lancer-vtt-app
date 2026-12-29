/**
 * Pilot Reload tests — {@link checkReloadLegality} (the
 * gameplay-tier wall) and {@link reloadSteps} (the grounded `resource_clear` step builder),
 * including its undo/redo round-trip (restoring TRUE absence, per `steps.ts`'s
 * `resource_clear` doc).
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyResolved,
  invertSteps,
  hexCell,
  loadedResourceKey,
  weaponInstanceKey,
  isWeaponLoaded,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { checkReloadLegality, reloadSteps } from "./reload";

const LOADING_WEAPON: WeaponProfile = {
  id: "pg_heavy_signature",
  instanceId: "pilotgear:0",
  name: "Heavy Signature",
  damage: { count: 0, sides: 0, bonus: 4, type: "variable" },
  ap: false,
  overkill: false,
  reliable: 0,
  loading: true,
  ordnance: true,
};

const NON_LOADING_WEAPON: WeaponProfile = {
  id: "pg_light_a_c",
  instanceId: "pilotgear:1",
  name: "Light A/C",
  damage: { count: 0, sides: 0, bonus: 1, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  sidearm: true,
};

function reloader(args: { id?: string; weapons?: WeaponProfile[]; resources?: Record<string, number> } = {}): Combatant {
  const { id = "p1", weapons = [LOADING_WEAPON], resources } = args;
  return {
    id,
    kind: "pilot",
    name: id,
    base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, weapons, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
    current: { hp: 7, heat: 0, structure: 0, stress: 0, ...(resources !== undefined ? { resources } : {}) },
    statuses: [],
    pos: hexCell(0, 0, 0),
  };
}

function mechCombatant(id = "m1"): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: hexCell(1, 0, -1),
  };
}

/** A bare arena with the given combatants — no reducer, the gates read state directly. */
function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  const combatants = Object.fromEntries(cs.map((c) => [c.id, c]));
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

const UNLOADED_KEY = loadedResourceKey(weaponInstanceKey(LOADING_WEAPON));

describe("checkReloadLegality", () => {
  test("rejects an unknown actor", () => {
    expect(checkReloadLegality(arena(), "ghost").ok).toBe(false);
  });

  test("rejects a non-pilot actor (a mech reloads via Stabilize, not this action)", () => {
    const v = checkReloadLegality(arena(mechCombatant()), "m1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/not an on-foot pilot/);
  });

  test("rejects a pilot carrying no Loading weapon at all", () => {
    const v = checkReloadLegality(arena(reloader({ weapons: [NON_LOADING_WEAPON] })), "p1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/carries no Loading weapon/);
  });

  test("rejects naming a weapon id that isn't a Loading weapon on this pilot", () => {
    const v = checkReloadLegality(arena(reloader({ weapons: [LOADING_WEAPON, NON_LOADING_WEAPON] })), "p1", "pilotgear:1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/no Loading weapon matching/);
  });

  test("rejects reloading an ALREADY-loaded Loading weapon (absent resource key = loaded)", () => {
    // No `resources` at all — `isWeaponLoaded`'s `?? 1` default reads it as loaded.
    const v = checkReloadLegality(arena(reloader()), "p1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/already loaded/);
  });

  test("rejects reloading a Loading weapon whose resource key is explicitly >= 1 (also loaded)", () => {
    const v = checkReloadLegality(arena(reloader({ resources: { [UNLOADED_KEY]: 1 } })), "p1");
    expect(v.ok).toBe(false);
  });

  test("accepts a genuinely unloaded Loading weapon (explicit resource key < 1) — resolves the target", () => {
    const v = checkReloadLegality(arena(reloader({ resources: { [UNLOADED_KEY]: 0 } })), "p1");
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.value.actor.id).toBe("p1");
      expect(v.value.weapon).toEqual(LOADING_WEAPON);
    }
  });

  test("with no --weapon named, resolves the FIRST Loading weapon on the loadout", () => {
    const secondLoading: WeaponProfile = { ...LOADING_WEAPON, id: "w2", instanceId: "pilotgear:2", name: "Second Loading" };
    const v = checkReloadLegality(
      arena(reloader({ weapons: [LOADING_WEAPON, secondLoading], resources: { [UNLOADED_KEY]: 0, [loadedResourceKey("pilotgear:2")]: 0 } })),
      "p1",
    );
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value.weapon.instanceId).toBe("pilotgear:0");
  });

  test("naming a specific unloaded Loading weapon by instance key resolves exactly that one", () => {
    const secondLoading: WeaponProfile = { ...LOADING_WEAPON, id: "w2", instanceId: "pilotgear:2", name: "Second Loading" };
    const v = checkReloadLegality(
      arena(reloader({ weapons: [LOADING_WEAPON, secondLoading], resources: { [UNLOADED_KEY]: 0, [loadedResourceKey("pilotgear:2")]: 0 } })),
      "p1",
      "pilotgear:2",
    );
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value.weapon.instanceId).toBe("pilotgear:2");
  });
});

describe("reloadSteps", () => {
  test("emits a single resource_clear step for the resolved weapon's loaded:<key>", () => {
    const s = arena(reloader({ resources: { [UNLOADED_KEY]: 0 } }));
    const legal = checkReloadLegality(s, "p1");
    if (!legal.ok) throw new Error("expected legal");
    const steps = reloadSteps(legal.value);
    expect(steps).toEqual([{ op: "resource_clear", target: "p1", key: UNLOADED_KEY, restoreVal: 0 }]);
  });

  test("applying restores TRUE absence — isWeaponLoaded reads true again, and the key is gone entirely", () => {
    const s = arena(reloader({ resources: { [UNLOADED_KEY]: 0 } }));
    const legal = checkReloadLegality(s, "p1");
    if (!legal.ok) throw new Error("expected legal");
    const steps = reloadSteps(legal.value);
    const applied = applyResolved(s, steps);
    expect(isWeaponLoaded(applied.combatants.p1?.current.resources, "pilotgear:0")).toBe(true);
    expect(applied.combatants.p1?.current.resources).toBeUndefined();
  });

  test("undo (invertSteps) restores the exact pre-Reload unloaded state — a real round-trip", () => {
    const s = arena(reloader({ resources: { [UNLOADED_KEY]: 0 } }));
    const legal = checkReloadLegality(s, "p1");
    if (!legal.ok) throw new Error("expected legal");
    const steps = reloadSteps(legal.value);
    const applied = applyResolved(s, steps);
    const undone = applyResolved(applied, invertSteps(steps));
    expect(undone.combatants.p1?.current.resources).toEqual({ [UNLOADED_KEY]: 0 });
    expect(isWeaponLoaded(undone.combatants.p1?.current.resources, "pilotgear:0")).toBe(false);
  });

  test("redo (invert the undo) clears again — byte-identical to the first apply", () => {
    const s = arena(reloader({ resources: { [UNLOADED_KEY]: 0 } }));
    const legal = checkReloadLegality(s, "p1");
    if (!legal.ok) throw new Error("expected legal");
    const steps = reloadSteps(legal.value);
    const applied = applyResolved(s, steps);
    const undone = applyResolved(applied, invertSteps(steps));
    const redone = applyResolved(undone, invertSteps(invertSteps(steps)));
    expect(redone.combatants.p1?.current.resources).toBeUndefined();
    expect(isWeaponLoaded(redone.combatants.p1?.current.resources, "pilotgear:0")).toBe(true);
  });
});
