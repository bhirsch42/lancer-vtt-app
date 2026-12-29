/**
 * Entry test — `cb_overpower_caliber`: "Choose one weapon. 1/round, when you hit with an attack,
 * you can cause it to deal +1d6 bonus damage." An `action` (the activate intent) gated by a
 * 1/round `overpower_caliber` resource charge, dealing a ROLLED 1d6 (`extra_damage` `dice`), not a
 * flat 6.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "cb_overpower_caliber";

function combatant(id: string, resources: Record<string, number> = {}, hp = 20): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
    current: { hp, heat: 0, resources },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

const activate: RequestActivate = { type: "request_activate", actor: "A", action: "cb_overpower_caliber", target: "B" };

describe("cb_overpower_caliber — 1/round resource-gated rolled +1d6 bonus damage", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates and is the resource-gated free action with a ROLLED 1d6 (not a flat amount)", () => {
    expect(shipped).toEqual({
      id: "cb_overpower_caliber",
      effects: [
        {
          kind: "action",
          activation: "free",
          condition: { op: "resource", who: "self", key: "overpower_caliber", cmp: ">=", value: 1 },
          effect: [
            { op: "add_resource", key: "overpower_caliber", delta: -1, target: "self" },
            { op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", bonusDamage: true, target: "target" },
          ],
        },
      ],
    });
  });

  // ── RAW's area halving (Core p.67 BONUS DAMAGE sidebar; restated in COMBAT TERMINOLOGY,
  // p.78): "If an attack that targets more than one character deals bonus damage, the bonus
  // damage is halved." Overpower Caliber's +1d6 IS bonus damage — RAW prints the words ("cause
  // it to deal +1d6 bonus damage") — so the atom carries `bonusDamage: true`.
  //
  // KNOWN GAP, flagged rather than fixed: this entry is a `kind:"action"` and resolves through
  // `resolveActivate` as its OWN activation with NO attack in scope, so nothing supplies the
  // `areaAttack` fact the halving reads. The flag is authored for data honesty and because it
  // is what a future fix would read; today it changes nothing here. Pinned as live behaviour so
  // that a later fix has to come past this test deliberately rather than by accident.
  test("KNOWN GAP (disclosed): flagged as bonus damage, but resolveActivate has no attack in scope — the +1d6 lands WHOLE even off the back of an area attack", () => {
    const state = arena(combatant("A", { overpower_caliber: 1 }), combatant("B"));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const r = resolveActivate({ state, intent: activate, input: diceInputSource(scriptedDiceSource([5])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    // Halved it would be ceil(5/2) = 3. It is 5 — the activation path carries no `areaAttack`.
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ dice: [5], preMitigation: 5, final: 5 });
  });

  test("with the charge available: consumes it and deals a ROLLED 1d6 (scripted low roll = 1 damage)", () => {
    const state = arena(combatant("A", { overpower_caliber: 1 }), combatant("B"));
    const overlay = { ...SEED_OVERLAY, cb_overpower_caliber: shipped };
    const r = resolveActivate({ state, intent: activate, input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.map((s) => s.op)).toEqual(["resource_delta", "damage", "hp_delta"]);
    expect(r.steps.find((s) => s.op === "resource_delta")).toMatchObject({ key: "overpower_caliber", delta: -1, target: "A" });
    const damage = r.steps.find((s) => s.op === "damage");
    expect(damage).toMatchObject({ dtype: "kinetic", dice: [1], bonus: 0, final: 1 });
    expect(r.steps.find((s) => s.op === "hp_delta")).toMatchObject({ target: "B", delta: -1 });
  });

  test("with the charge available: a scripted high roll (6) deals 6 damage — proves the roll is genuinely the 1d6 range, not a hardcoded flat 6", () => {
    const state = arena(combatant("A", { overpower_caliber: 1 }), combatant("B"));
    const overlay = { ...SEED_OVERLAY, cb_overpower_caliber: shipped };
    const r = resolveActivate({ state, intent: activate, input: diceInputSource(scriptedDiceSource([6])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const damage = r.steps.find((s) => s.op === "damage");
    expect(damage).toMatchObject({ dtype: "kinetic", dice: [6], bonus: 0, final: 6 });
    expect(r.steps.find((s) => s.op === "hp_delta")).toMatchObject({ target: "B", delta: -6 });
  });

  test("control: without the charge (resource 0), the condition gates it out — no steps (and no dice drawn)", () => {
    const state = arena(combatant("A", { overpower_caliber: 0 }), combatant("B"));
    const overlay = { ...SEED_OVERLAY, cb_overpower_caliber: shipped };
    // An empty scripted dice source: if this path drew a die despite the gate, it would throw
    // "scriptedDiceSource: exhausted" instead of cleanly no-op'ing.
    const r = resolveActivate({ state, intent: activate, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([]);
  });
});
