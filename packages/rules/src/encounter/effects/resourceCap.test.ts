/**
 * `modifier_consume_resource_on_apply` — the shared "1/round" usage cap the
 * vanguard/centimane/tactician/hunter demand cluster all need. One mechanism, gated + consumed
 * automatically off the facet's mere presence (mirrors `consumeOnHit`'s "no `and`-composition
 * needed" idiom), attached at TWO authoring sites:
 *
 *  (a) `ModifierContribution.consumeResourceOnApply` — a passive `modifier` clause (vanguard's CQB
 *      Range-3 Accuracy). Gated + tracked inside `foldModifiers` (`modifiers.ts`).
 *  (b) `TriggeredEffect.consumeResourceOnApply` — a `triggered` clause (centimane's on-crit
 *      save-or-debuff). Gated + tracked inside `fireTrigger` (`triggerBus.ts`).
 *
 * This file is the PURE unit-test floor for the gate + consume-tracking + reset in isolation
 * (no room, no dice-scripted attack pipeline). The end-to-end proof through a real
 * `EncounterRoom` — refusal across a whole attack resolution, the reset riding the fired
 * `round_start` boundary, and replay-determinism — lives in `backend/src/resourceCap.test.ts`
 * (mirrors `attackOrdinal.test.ts`'s own split).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, resourceCapAvailable, resourceCapKey, resourceCapRawKey, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { foldModifiers, type BoundModifier } from "./modifiers";
import { fireTrigger, staticHandlers, type Handler } from "./triggerBus";
import { resolveResourceCapReset } from "../resolve";

function mech(id: string, resources?: Record<string, number>): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("foldModifiers — modifier_consume_resource_on_apply (ll0-dsl-primitives-2 Phase E, decisions/0085)", () => {
  test("under cap: the modifier folds AND reports the consumed cap", () => {
    const bound: BoundModifier[] = [
      {
        name: "Vanguard",
        carrier: "X",
        effect: { kind: "modifier", mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "vanguard_cqb", max: 1 } } },
      },
    ];
    const folded = foldModifiers(bound, "attacker", { state: arena(mech("X")), actors: { self: "X" } });
    expect(folded.attackerAccuracy).toBe(1);
    expect(folded.consumedResourceCaps).toEqual([{ carrier: "X", key: "vanguard_cqb" }]);
  });

  test("at cap: the (max+1)th application is REFUSED — no math folds, nothing consumed", () => {
    const bound: BoundModifier[] = [
      {
        name: "Vanguard",
        carrier: "X",
        effect: { kind: "modifier", mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "vanguard_cqb", max: 1 } } },
      },
    ];
    const state = arena(mech("X", { [resourceCapKey("vanguard_cqb")]: 1 }));
    const folded = foldModifiers(bound, "attacker", { state, actors: { self: "X" } });
    expect(folded.attackerAccuracy).toBe(0); // refused entirely — not a partial fold
    expect(folded.consumedResourceCaps).toEqual([]);
  });

  test("max > 1: the cap admits multiple applications per cadence before refusing", () => {
    const bound: BoundModifier[] = [
      {
        name: "Opportunist",
        carrier: "X",
        effect: { kind: "modifier", mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "opportunist", max: 2 } } },
      },
    ];
    // Already used once (1 of 2) — still admits the second application.
    const underCap = arena(mech("X", { [resourceCapKey("opportunist")]: 1 }));
    const foldedUnder = foldModifiers(bound, "attacker", { state: underCap, actors: { self: "X" } });
    expect(foldedUnder.attackerAccuracy).toBe(1);
    expect(foldedUnder.consumedResourceCaps).toEqual([{ carrier: "X", key: "opportunist" }]);

    // Already used twice (2 of 2) — the third is refused.
    const atCap = arena(mech("X", { [resourceCapKey("opportunist")]: 2 }));
    const foldedAt = foldModifiers(bound, "attacker", { state: atCap, actors: { self: "X" } });
    expect(foldedAt.attackerAccuracy).toBe(0);
    expect(foldedAt.consumedResourceCaps).toEqual([]);
  });

  test("an authored `match` composes with the automatic cap — both must hold", () => {
    const bound: BoundModifier[] = [
      {
        name: "Vanguard",
        carrier: "X",
        effect: {
          kind: "modifier",
          match: { family: "attack", ranged: true },
          mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "vanguard_cqb", max: 1 } },
        },
      },
    ];
    // Cap available, but the authored match fails (not a ranged attack) — no contribution,
    // and (load-bearing) the cap is NOT spent on a match-failed attempt.
    const folded = foldModifiers(bound, "attacker", {
      state: arena(mech("X")),
      actors: { self: "X" },
      event: { family: "attack", ranged: false },
    });
    expect(folded.attackerAccuracy).toBe(0);
    expect(folded.consumedResourceCaps).toEqual([]);
  });

  test("at cap: the authored `condition` is never evaluated — an unanswered GM ruling does not halt a refused modifier", () => {
    const bound: BoundModifier[] = [
      {
        name: "Tactician",
        carrier: "X",
        effect: {
          kind: "modifier",
          condition: { op: "gm_ruling", id: "higher_elevation", prompt: "Is {self} higher?" },
          mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "tactician", max: 1 } },
        },
      },
    ];
    // An interactive ruling source with no answer: evaluating the condition would throw NeedsDecisionSignal.
    const rulings = { choose: () => undefined, requireAnswer: true };
    const atCap = arena(mech("X", { [resourceCapKey("tactician")]: 1 }));
    const folded = foldModifiers(bound, "attacker", { state: atCap, actors: { self: "X" }, rulings });
    expect(folded.attackerAccuracy).toBe(0);
    expect(folded.consumedResourceCaps).toEqual([]);
    // Under cap the same modifier still asks (the condition is live there).
    expect(() => foldModifiers(bound, "attacker", { state: arena(mech("X")), actors: { self: "X" }, rulings })).toThrow();
  });

  test("a modifier with no consumeResourceOnApply facet is unaffected (the common case, pre-Phase-E)", () => {
    const bound: BoundModifier[] = [{ name: "Impaired", carrier: "X", effect: { kind: "modifier", mod: { attackerAccuracy: -1 } } }];
    const folded = foldModifiers(bound, "attacker", { state: arena(mech("X")), actors: { self: "X" } });
    expect(folded.attackerAccuracy).toBe(-1);
    expect(folded.consumedResourceCaps).toEqual([]);
  });
});

describe("fireTrigger — modifier_consume_resource_on_apply gates a triggered clause (ll0-dsl-primitives-2 Phase E, decisions/0085)", () => {
  test("under cap: the triggered clause fires AND reports the consumed cap", () => {
    const handler: Handler = {
      source: "X",
      effect: {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", crit: true },
        consumeResourceOnApply: { key: "centimane_crit", max: 1 },
        effect: [{ op: "add_status", status: "Impaired", target: "target" }],
      },
    };
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([handler]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
    });
    expect(r.steps).toEqual([{ op: "status_add", target: "Y", status: "Impaired", source: "X" }]);
    expect(r.consumedCaps).toEqual([{ carrier: "X", key: "centimane_crit" }]);
  });

  test("at cap: the (max+1)th firing is REFUSED — no steps, nothing consumed", () => {
    const handler: Handler = {
      source: "X",
      effect: {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", crit: true },
        consumeResourceOnApply: { key: "centimane_crit", max: 1 },
        effect: [{ op: "add_status", status: "Impaired", target: "target" }],
      },
    };
    const s = arena(mech("X", { [resourceCapKey("centimane_crit")]: 1 }), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([handler]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
    });
    expect(r.steps).toEqual([]);
    expect(r.consumedCaps).toEqual([]);
  });

  test("a handler with no consumeResourceOnApply facet is unaffected (the common case, pre-Phase-E)", () => {
    const handler: Handler = {
      source: "X",
      effect: { kind: "triggered", on: "attack", match: { family: "attack", crit: true }, effect: [{ op: "add_status", status: "Impaired", target: "target" }] },
    };
    const s = arena(mech("X"), mech("Y"));
    const r = fireTrigger("attack", staticHandlers([handler]), {
      state: s,
      primaryTarget: "Y",
      attacker: "X",
      dice: scriptedDiceSource([]),
      event: { family: "attack", crit: true },
    });
    expect(r.steps).toEqual([{ op: "status_add", target: "Y", status: "Impaired", source: "X" }]);
    expect(r.consumedCaps).toEqual([]);
  });
});

describe("resolveResourceCapReset — the cadence reset (pure, ridden at the room's fired round_start)", () => {
  test("sweeps EVERY consume_cap:-namespaced key off one combatant in a single pass", () => {
    const s = arena(mech("X", { [resourceCapKey("vanguard_cqb")]: 1, [resourceCapKey("opportunist")]: 2, unrelated_resource: 5 }));
    const resolved = resolveResourceCapReset({ state: s, carriers: ["X"] });
    expect(resolved).not.toBeNull();
    // Both cap counters reset to 0 (deleted, per resource_delta's floor-at-0 convention);
    // an unrelated (non-prefixed) resource key is untouched.
    expect(resolved!.steps).toEqual(
      expect.arrayContaining([
        { op: "resource_delta", target: "X", key: resourceCapKey("vanguard_cqb"), delta: -1 },
        { op: "resource_delta", target: "X", key: resourceCapKey("opportunist"), delta: -2 },
      ]),
    );
    expect(resolved!.steps).toHaveLength(2); // unrelated_resource never touched
  });

  test("resets across MULTIPLE carriers in one call", () => {
    const s = arena(mech("X", { [resourceCapKey("vanguard_cqb")]: 1 }), mech("Y", { [resourceCapKey("centimane_crit")]: 1 }));
    const resolved = resolveResourceCapReset({ state: s, carriers: ["X", "Y"] });
    expect(resolved!.steps).toEqual(
      expect.arrayContaining([
        { op: "resource_delta", target: "X", key: resourceCapKey("vanguard_cqb"), delta: -1 },
        { op: "resource_delta", target: "Y", key: resourceCapKey("centimane_crit"), delta: -1 },
      ]),
    );
  });

  test("a no-op when nothing needs resetting — the overwhelming common case", () => {
    const s = arena(mech("X"), mech("Y"));
    const resolved = resolveResourceCapReset({ state: s, carriers: ["X", "Y"] });
    expect(resolved).toBeNull();
  });
  test("a scene cap (event-engine-costs 6.1) outlives every sweep, and a per-target key counts each target apart", () => {
    const scene = { key: "stasis", per: "scene" as const };
    expect(resourceCapRawKey(scene, "B")).toBe("scene:stasis@B");
    expect(resourceCapRawKey({ key: "k" }, "B")).toBe("k@B");
    const s = arena(mech("X", { [resourceCapKey(resourceCapRawKey(scene, "B"))]: 1, [resourceCapKey("round_cap")]: 1 }));
    expect(resolveResourceCapReset({ state: s, carriers: ["X"] })!.steps).toEqual([{ op: "resource_delta", target: "X", key: resourceCapKey("round_cap"), delta: -1 }]);
    for (const per of ["own_turn", "turn", "scene"] as const) expect(resolveResourceCapReset({ state: s, carriers: ["X"], per })).toBeNull();
    const resources = s.combatants["X"]!.current.resources;
    expect(resourceCapAvailable(resources, resourceCapRawKey(scene, "B"), 1)).toBe(false);
    expect(resourceCapAvailable(resources, resourceCapRawKey(scene, "C"), 1)).toBe(true);
  });
});
