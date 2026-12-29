/**
 * BC-077 (`event-engine-damage` 3.5, R7; BC-011's remainder): a capped Resistance or Immunity is
 * spent by the damage packet that applies it. A "1/round" grant that halves one packet is used, so
 * the next packet that round takes the damage in full. A packet an uncapped grant already covers
 * spends nothing, and one attack spends a grant once however many of its packets it halves
 * (`decisions/0173`). The grants are test-only: none ships.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, emptyEncounter, type Combatant, type DamageStep, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { interpretEffect, SEED_OVERLAY, type OverlayEntry } from "./effects";
import { diceInputSource, resolve } from "./resolve";
import { resolveBurnTick } from "./resolve/burn";

const WARD: OverlayEntry = { id: "t_test_ward:1", effects: [{ kind: "modifier", mod: { resistance: "all", consumeResourceOnApply: { key: "test_ward", max: 1 } } }] };
const AEGIS: OverlayEntry = { id: "t_test_aegis:1", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage" }], consumeResourceOnApply: { key: "test_aegis", max: 1 } } }] };
const PLATING: OverlayEntry = { id: "t_test_plating:1", effects: [{ kind: "modifier", mod: { resistance: "all" } }] };
const RIDER: OverlayEntry = { id: "t_test_rider:1", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 4, dtype: "explosive", target: "target" }] }] };
const OVERLAY = { ...SEED_OVERLAY, [WARD.id]: WARD, [AEGIS.id]: AEGIS, [PLATING.id]: PLATING, [RIDER.id]: RIDER };

const spend = (key: string): ResolvedStep => ({ op: "resource_delta", target: "T", key: `consume_cap:${key}`, delta: 1 });
const KINETIC_6: WeaponProfile = { id: "w", name: "w", damage: { count: 0, sides: 0, bonus: 6, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

function mech(id: string, effects: string[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, weapons: [KINETIC_6], ...(effects.length > 0 ? { pilotEffectIds: effects } : {}) },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** A 6 kinetic `damage` atom from A to T: one packet. */
const sixKinetic = (state: EncounterState) =>
  interpretEffect([{ op: "damage", amount: 6, dtype: "kinetic", target: "target" }], { state, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY }).steps;
const finals = (steps: readonly ResolvedStep[]) => steps.filter((s): s is DamageStep => s.op === "damage" && s.target === "T").map((s) => s.final);

describe("a capped Resistance or Immunity is spent by the packet that applies it (BC-077)", () => {
  test("a capped Resistance halves the first packet and is spent; the next packet that round lands in full", () => {
    let state = arena(mech("A"), mech("T", [WARD.id]));
    const first = sixKinetic(state);
    expect(finals(first)).toEqual([3]);
    expect(first).toContainEqual(spend("test_ward"));
    state = applyResolved(state, first);
    const second = sixKinetic(state);
    expect(finals(second)).toEqual([6]);
    expect(second).not.toContainEqual(spend("test_ward"));
  });

  test("a capped Immunity cancels the packet and is spent", () => {
    const steps = sixKinetic(arena(mech("A"), mech("T", [AEGIS.id])));
    expect(steps.find((s) => s.op === "damage")).toMatchObject({ immune: true });
    expect(steps).toContainEqual(spend("test_aegis"));
  });

  test("an uncapped Resistance covering the packet leaves the capped one unspent", () => {
    const steps = sixKinetic(arena(mech("A"), mech("T", [WARD.id, PLATING.id])));
    expect(finals(steps)).toEqual([3]);
    expect(steps).not.toContainEqual(spend("test_ward"));
  });

  test("an `extra_damage` rider outside an attack spends the capped Resistance it applies", () => {
    const state = arena(mech("A"), mech("T", [WARD.id]));
    const steps = interpretEffect([{ op: "extra_damage", amount: 6, dtype: "kinetic", target: "target" }], { state, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY }).steps;
    expect(finals(steps)).toEqual([3]);
    expect(steps).toContainEqual(spend("test_ward"));
  });

  test("the burn tick spends the capped Resistance once (its ENGINEERING check's fold already counts it)", () => {
    const t = mech("T", [WARD.id]);
    const state = arena({ ...t, current: { ...t.current, burn: 4 } });
    const r = resolveBurnTick({ state, combatantId: "T", input: diceInputSource(scriptedDiceSource([1])), overlay: OVERLAY })!;
    expect(finals(r.command.steps)).toEqual([2]);
    expect(r.command.steps.filter((s) => s.op === "resource_delta" && s.key === "consume_cap:test_ward")).toEqual([spend("test_ward")]);
  });

  test("an attack's hit and its on-hit rider each halve, and the attack spends the grant once", () => {
    let state = arena(mech("A", [RIDER.id]), mech("T", [WARD.id]));
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const r = resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "T" }, accuracy: 0, choices: { "brace:T": "decline" } },
      input: diceInputSource(scriptedDiceSource([8])),
      effects: { overlay: OVERLAY },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(finals(r.steps)).toEqual([3, 2]);
    const spends = [...r.steps, ...(r.resourceCapConsumeSteps ?? [])].filter((s) => s.op === "resource_delta" && s.key === "consume_cap:test_ward");
    expect(spends).toEqual([spend("test_ward")]);
  });
});
