/**
 * {@link previewActivation} — the read-only pre-activation preview derivation
 * (`projects/pre-activation-affordances.md` D4).
 *
 * Two claims, and the second is the load-bearing one:
 *
 *   1. **It fires on exactly the `"ready"` set and nowhere else.** Every "now previews" assertion
 *      below is paired with a "still identity" one from the same fixture — an off-side unit, a
 *      unit that already acted, a destroyed unit, a non-actor (object/drone), and a unit whose
 *      side is mid-turn. A test asserting only the first would pass against a function that
 *      previews unconditionally, which is exactly the shape the room's reject arm must not have.
 *   2. **It cannot drift from the real reducer.** `activate()` (`./handlers/turns`) stays where it
 *      is; this file pins the correspondence empirically instead — the preview's `activation`
 *      block must be deep-equal to the one a real `activate_unit` command produces, for every
 *      shape that matters (fresh unit, held action to lapse, spent reaction slot, non-zero
 *      `turnOrdinal`). A field added to `activate()` and not mirrored here reddens THIS test, which
 *      is the whole reason it is written as a correspondence rather than as literal expectations.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { perUnitState, previewActivation } from "./activation";
import { ACTIONS_PER_TURN } from "./types";
import type { Combatant, EncounterState } from "./types";

const GM = "gm";

function mech(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 5,
      size: 1,
      attackBonus: 2,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    concealed: false,
    controllerSlotId: null,
    ...over,
  };
}

function npc(id: string): Combatant {
  return mech(id, { kind: "npc", base: { ...mech(id).base, allegiance: "npc" } });
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return s;
}

/** The real transition, through the real reducer — the thing the preview must agree with. */
function reallyActivate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

describe("previewActivation — it fires on exactly the `ready` set", () => {
  test("a ready unit previews an acting turn bound to it, with a full fresh budget", () => {
    const s = arena(mech("A"), npc("N"));
    expect(perUnitState(s).A).toBe("ready");
    const preview = previewActivation(s, "A");
    expect(preview.activation.turn).toEqual({
      phase: "acting",
      actor: "A",
      // `spent` joined the shape when `action-ordering-audit` landed `TurnBudget.spent`
      // (Phase 1.1) and `activate()` began minting it explicitly. Restated here rather than
      // relaxed to a partial match: this literal's job is to say what a fresh preview budget
      // IS, field for field, and the non-drift guarantee is the deep-equal-against-the-reducer
      // block below — which caught this and is what must never be loosened.
      budget: { actions: ACTIONS_PER_TURN, move: 5, actionUses: {}, protocolUses: {}, spent: { actions: 0, move: 0 } },
    });
    // …and the real state it was derived from is untouched (the never-commit invariant's
    // observable half: the derivation is a fresh object, never a mutation).
    expect(s.activation.turn).toEqual({ phase: "idle" });
  });

  test("PAIRED REFUSAL — an off-side unit is returned unchanged, by reference", () => {
    const s = arena(mech("A"), npc("N"));
    expect(perUnitState(s).N).toBe("on_deck"); // activeSide is "pc"
    expect(previewActivation(s, "N")).toBe(s);
  });

  test("PAIRED REFUSAL — a unit that has already acted is returned unchanged", () => {
    let s = arena(mech("A"), mech("B"), npc("N"));
    s = reallyActivate(s, "A");
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: GM, combatantId: "A" })).state;
    // A's own turn ended and the side flipped to npc; A is `activated`, B is `on_deck`.
    expect(perUnitState(s).A).toBe("activated");
    expect(previewActivation(s, "A")).toBe(s);
  });

  test("PAIRED REFUSAL — while someone else is mid-turn, nobody previews", () => {
    let s = arena(mech("A"), mech("B"), npc("N"));
    s = reallyActivate(s, "A");
    expect(perUnitState(s).B).toBe("on_deck");
    expect(previewActivation(s, "B")).toBe(s);
    // The acting unit itself is `active`, not `ready` — it needs no preview, it HAS a turn.
    expect(perUnitState(s).A).toBe("active");
    expect(previewActivation(s, "A")).toBe(s);
  });

  test("PAIRED REFUSAL — a destroyed unit is returned unchanged", () => {
    const s = arena(mech("A", { statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] }), npc("N"));
    expect(perUnitState(s).A).toBe("on_deck");
    expect(previewActivation(s, "A")).toBe(s);
  });

  test("PAIRED REFUSAL — a non-actor (object) has no `perUnitState` entry and never previews", () => {
    const s = arena(mech("A", { kind: "object" }), npc("N"));
    expect(perUnitState(s).A).toBeUndefined();
    expect(previewActivation(s, "A")).toBe(s);
  });

  test("PAIRED REFUSAL — an unknown id is returned unchanged", () => {
    const s = arena(mech("A"));
    expect(previewActivation(s, "nobody")).toBe(s);
  });

  test("only the `activation` block moves — combatants, order and the rest of state are the same objects", () => {
    const s = arena(mech("A"), npc("N"));
    const preview = previewActivation(s, "A");
    expect(preview.combatants).toBe(s.combatants);
    expect(preview.order).toBe(s.order);
    expect(preview.activation.activated).toBe(s.activation.activated);
  });
});

describe("previewActivation — it cannot drift from the real `activate_unit` reducer", () => {
  test("a fresh unit: the preview's activation block is what the reducer produces", () => {
    const s = arena(mech("A"), npc("N"));
    expect(previewActivation(s, "A").activation).toEqual(reallyActivate(s, "A").activation);
  });

  test("a unit holding an action: the preview lapses the hold exactly as `activate()` does", () => {
    let s = arena(mech("A"), mech("B"), npc("N"));
    // Arm a hold on A the direct way — `set_activation` is the lossless authoring tier, which is
    // what lets this fixture reach the held-action shape without replaying a whole prepare.
    s = unwrap(
      applyEncounter(s, {
        type: "set_activation",
        actorId: GM,
        activation: { ...s.activation, heldActions: { A: { readiedActionId: "skirmish", weapon: "w1", triggerText: "when shot at" } } },
      }),
    ).state;
    expect(s.activation.heldActions.A).toBeDefined();
    const preview = previewActivation(s, "A");
    expect(preview.activation.heldActions.A).toBeUndefined();
    expect(preview.activation).toEqual(reallyActivate(s, "A").activation);
    // PAIRED: a hold belonging to someone ELSE survives the preview untouched (the lapse is the
    // activating unit's own, never a sweep).
    let t = arena(mech("A"), mech("B"), npc("N"));
    t = unwrap(
      applyEncounter(t, {
        type: "set_activation",
        actorId: GM,
        activation: { ...t.activation, heldActions: { B: { readiedActionId: "skirmish", weapon: "w1", triggerText: "when shot at" } } },
      }),
    ).state;
    expect(previewActivation(t, "A").activation.heldActions.B).toBeDefined();
  });

  test("a unit whose reaction slot is spent: the preview refreshes it exactly as `activate()` does", () => {
    let s = arena(mech("A"), npc("N"));
    s = unwrap(
      applyEncounter(s, {
        type: "set_activation",
        actorId: GM,
        activation: { ...s.activation, reactionSlot: { A: 0 }, turnOrdinal: 7 },
      }),
    ).state;
    const preview = previewActivation(s, "A");
    expect(preview.activation.reactionSlot).toEqual({});
    expect(preview.activation.turnOrdinal).toBe(8);
    expect(preview.activation).toEqual(reallyActivate(s, "A").activation);
  });

  test("a multi-activation unit's SECOND activation previews too (it is `ready` again)", () => {
    let s = arena(mech("A", { base: { ...mech("A").base, extraActivations: 1 } }), npc("N"));
    s = reallyActivate(s, "A");
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: GM, combatantId: "A" })).state;
    // `endTurn` leaves a partial multi-activation unit OUT of `activated`, so it reads `ready`
    // again on its side's next turn — nothing special-cases it here either.
    s = unwrap(applyEncounter(s, { type: "set_activation", actorId: GM, activation: { ...s.activation, activeSide: "pc" } })).state;
    expect(perUnitState(s).A).toBe("ready");
    expect(previewActivation(s, "A").activation).toEqual(reallyActivate(s, "A").activation);
  });
});
