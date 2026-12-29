/**
 * **Armor against `extra_damage`** (BC-019 in the workspace's `projects/event-engine/behaviour-changes.md`).
 * RAW Core p.67: "ARMOR reduces all incoming damage from a single source", and the attack damage
 * order subtracts the target's ARMOR once "from the total", after the attacker "applies any relevant
 * reductions or increases". Bonus damage is "added onto melee or ranged attacks" (p.78), so it is
 * part of that total. Three cases follow:
 *
 * - **Damage fired on an attack's hit, against the attack's target** (Crack Shot, Hunter Lock,
 *   Cluster Munitions, Siege Ram's 2): part of the attack. Armor comes off the attack's total once,
 *   so the rider pays only the Armor the hit's own damage did not use up. A Ram, which deals no
 *   weapon damage, leaves all of it; an AP attack leaves none.
 * - **Standalone damage** (a grenade, a charge, a thrown rock, a turret drone's shot): its own
 *   source, so it pays the target's Armor in full, unless the entry prints AP (`ap: true`).
 * - **Bonus damage applied by an activation after the hit** (Overpower Caliber): no attack is in
 *   scope to share Armor with, so it keeps skipping Armor, as it did.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type DamageStep, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, parseOverlayEntry, type OverlayEntry } from "./effects";
import { interpretEffect } from "./effects/interpret";
import { diceInputSource, resolve } from "./resolve";

const GUN: WeaponProfile = { id: "w", name: "w", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const AP_GUN: WeaponProfile = { ...GUN, id: "w_ap", name: "AP gun", ap: true };

function mech(id: string, armor = 0, extra: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, allegiance: "pc", weapons: [GUN, AP_GUN], ...extra },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const riderFinal = (steps: readonly { op: string }[], dtype = "explosive") => steps.filter((s): s is DamageStep => s.op === "damage" && (s as DamageStep).dtype === dtype).map((s) => s.final);

describe("standalone extra_damage pays the target's Armor (Core p.67)", () => {
  const standalone = (atom: Record<string, unknown>, armor = 2) => {
    const s = arena(mech("A"), mech("T", armor));
    return interpretEffect([{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target", ...atom }], { state: s, actors: { self: "A", target: "T" }, dice: scriptedDiceSource([]) }).steps;
  };

  test("5 explosive against Armor 2 deals 3", () => {
    expect(riderFinal(standalone({}))).toEqual([3]);
    expect(standalone({})[0]).toMatchObject({ armor: 2, ap: false });
  });

  test("an AP entry ignores Armor: the full 5", () => {
    expect(riderFinal(standalone({ ap: true }))).toEqual([5]);
    expect(standalone({ ap: true })[0]).toMatchObject({ ap: true });
  });

  test("the overlay schema accepts `ap` on extra_damage", () => {
    const entry = { id: "t_ap_rider", effects: [{ kind: "action", activation: "quick", effect: [{ op: "extra_damage", amount: 1, dtype: "kinetic", ap: true, target: "target" }] }] };
    expect(parseOverlayEntry(entry).success).toBe(true);
  });

  test("burn ignores Armor (Core p.67): the full 5", () => {
    expect(riderFinal(standalone({ dtype: "burn" }), "burn")).toEqual([5]);
  });

  test("bonus damage an activation adds after the hit (Overpower Caliber) still skips Armor", () => {
    expect(riderFinal(standalone({ bonusDamage: true }))).toEqual([5]);
  });
});

describe("an on-hit rider shares the attack's Armor: it comes off the total once (Core p.67)", () => {
  const RIDER: OverlayEntry = { id: "t_armor_rider", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target" }] }] };
  const hit = (armor: number, faces: [number, number], weapon?: string) => {
    const s = arena(mech("A", 0, { pilotEffectIds: [RIDER.id] }), mech("T", armor));
    const r = resolve({ state: s, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "T" }, accuracy: 0, ...(weapon ? { weapon } : {}) }, input: diceInputSource(scriptedDiceSource([8, ...faces])), effects: { overlay: { ...SEED_OVERLAY, [RIDER.id]: RIDER } } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    return r.steps;
  };

  test("a hit of 2 against Armor 3 uses 2 of it; the rider pays the last 1: 5 → 4", () => {
    expect(riderFinal(hit(3, [1, 1]))).toEqual([4]);
  });

  test("a hit that used all the Armor leaves the rider whole: 6 against Armor 2, rider 5", () => {
    expect(riderFinal(hit(2, [3, 3]))).toEqual([5]);
  });

  test("an AP attack ignores Armor for its whole total, rider included", () => {
    expect(riderFinal(hit(3, [1, 1], "w_ap"))).toEqual([5]);
  });
});

describe("a turret drone's 3 kinetic is its own source and pays Armor", () => {
  test("Turret Attack against Armor 2 deals 1", () => {
    // The shipped clause's shape (`ms_turret_drones`), interpreted in the turret's own context the
    // way `toHitReactionRegistry.ts` runs it: RAW "the turret drone deals 3 Kinetic damage".
    const s = arena(mech("D"), mech("A"), mech("T", 2));
    const r = interpretEffect([{ op: "extra_damage", amount: 3, dtype: "kinetic" }], { state: s, actors: { self: "D", target: "T", attacker: "A" }, dice: scriptedDiceSource([]) });
    expect(riderFinal(r.steps, "kinetic")).toEqual([1]);
  });
});
