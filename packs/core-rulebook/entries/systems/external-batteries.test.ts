/**
 * Entry test — `ms_external_batteries`, its weapon half: "Weapons that deal any energy gain +5 RANGE
 * if they are ranged or +1 THREAT if they are melee."
 *
 * Read off the system's own weapon-scoped `range` rows at spawn (`resolveScopedRangeBonuses`): a real
 * Everest with the batteries freezes its Thermal Rifle (Energy, Range 5) at Range 10 and its Segment
 * Knife (Energy, Threat 1) at Threat 2; a kinetic Assault Rifle keeps Range 10; without the system
 * the Thermal Rifle stays at 5. The explosion: through the referee's track observer, losing a
 * Structure to the GM's damage destroys the system and deals the mech 1d6 explosive that ignores its
 * Armor; damage that takes no Structure, a mech without the system, and the entity out of the
 * overlay blow nothing.
 */
import { describe, expect, test } from "bun:test";
import { isItemDestroyed, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { refereeGmDamage, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { spawnEverest } from "../_helpers/spawn-mech";

const ENTITY_ID = "ms_external_batteries";
/** A test-local Resistance to explosive (the blast can't be reduced, so it must not halve it). */
const RESIST = "TEST-LOCAL explosive resistance";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), [RESIST]: { id: RESIST, effects: [{ kind: "modifier", mod: { resistance: ["explosive"] } }] } };
const range = (c: Combatant, id: string) => c.base.weapons!.find((w) => w.id === id)!.range;

describe("ms_external_batteries — energy weapons gain +5 Range or +1 Threat", () => {
  test("Thermal Rifle Range 5 → 10, Segment Knife Threat 1 → 2", () => {
    const c = spawnEverest({ id: "E", systems: [ENTITY_ID], main: { weaponId: "mw_thermal_rifle" }, aux: "mw_segment_knife" });
    expect(range(c, "mw_thermal_rifle")).toEqual([{ kind: "range", val: 10 }]);
    expect(range(c, "mw_segment_knife")).toEqual([{ kind: "threat", val: 2 }]);
  });

  test("a kinetic weapon is untouched, and without the system the Thermal Rifle stays at 5", () => {
    expect(range(spawnEverest({ id: "E", systems: [ENTITY_ID], main: { weaponId: "mw_assault_rifle" } }), "mw_assault_rifle")).toEqual([{ kind: "range", val: 10 }]);
    expect(range(spawnEverest({ id: "E", main: { weaponId: "mw_thermal_rifle" } }), "mw_thermal_rifle")).toEqual([{ kind: "range", val: 5 }]);
  });
});

describe("ms_external_batteries — structure damage blows the batteries", () => {
  /** A (Armor 2, 4 Structure, the batteries unless `bare`) takes `amount` kinetic from the GM. */
  function struck(args: { amount: number; bare?: boolean; resists?: boolean; overlay?: Record<string, OverlayEntry> }): EncounterState {
    const a = combatant("A", { armor: 2, ...(args.resists ? { statuses: [{ name: RESIST, expiry: { kind: "until_removed" } }] } : {}), ...(args.bare ? {} : { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "External Batteries" }] }) });
    const state = arena({ ...a, base: { ...a.base, maxStructure: 4 }, current: { ...a.current, structure: 4 } });
    const plan = refereeGmDamage(state, { type: "request_gm_damage", target: "A", amount: args.amount, damageType: "kinetic" }, { actorId: "gm", dice: scriptedDiceSource([5, 4, 4, 4]), overlay: args.overlay ?? OVERLAY });
    if (plan.rejection !== undefined) throw new Error(plan.rejection.message);
    return plan.finalState;
  }
  const destroyed = (s: EncounterState) => isItemDestroyed(s.combatants.A!.current.resources, "system:0");

  test("losing a Structure destroys the system and deals the mech 1d6 explosive through its Armor", () => {
    const s = struck({ amount: 24 });
    expect(s.combatants.A!.current.structure).toBe(3);
    expect(destroyed(s)).toBe(true);
    // 24 - 2 Armor = 22: 20 HP gone, Structure lost (its table rolls 5), 2 carried over → 18; then the blast rolls 4, Armor ignored → 14.
    expect(s.combatants.A!.current.hp).toBe(14);
  });

  test("the blast can't be reduced: Resistance to explosive does not halve it", () => {
    expect(struck({ amount: 24, resists: true }).combatants.A!.current.hp).toBe(14);
  });

  test("damage that takes no Structure, no system, or the entity out of the overlay: nothing blows", () => {
    expect(destroyed(struck({ amount: 10 }))).toBe(false);
    expect(struck({ amount: 24, bare: true }).combatants.A!.current.hp).toBe(18);
    const out = struck({ amount: 24, overlay: SEED_OVERLAY });
    expect(destroyed(out)).toBe(false);
    expect(out.combatants.A!.current.hp).toBe(18);
  });
});
