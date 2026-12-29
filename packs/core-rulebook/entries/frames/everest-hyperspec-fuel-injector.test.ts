/**
 * Entry test — `everest_hyperspec_fuel_injector` (Everest core system, Power Up, Protocol,
 * 1/scene): "For the rest of this scene, you gain +1 Accuracy on all attacks, checks, and saves;
 * additionally, 1/turn, you can Boost as a free action."
 *
 * Two Protocol `action` clauses, run together by one activation against the pre-activation state:
 * - `add_status self "Power Up"` until the scene ends. The status's own entry
 *   (`entries/statuses/power-up.ts`) carries `attackerAccuracy: 1` and `saveCheckBonus: 1`; the
 *   latter covers saves and checks.
 * - the free-Boost grant for the activation turn, which the sibling
 *   `everest_hyperspec_fuel_injector_boost` turn-start trigger misses. Guarded by `not(has_status
 *   self "Power Up")` so it never stacks with the trigger's grant; the guard doesn't rely on the
 *   1/scene cap, because a Power Up applied out of band leaves the cap unspent.
 *   `backend/src/encounterRoom.test.ts`'s IDEMPOTENCY test drives that sequence.
 *
 * **This test proves the schema and the reachability/resolution/modifier-fold half.** The 1/scene
 * cap, the rider's `has_status` gate and `enumerateActions` surfacing both ids are proven in
 * `packages/rules/src/encounter/spawn.test.ts` ("core_system" describe blocks) and
 * `backend/src/encounterRoom.test.ts`'s "EncounterRoom — Power Up" describe block.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  freeActionUseKey,
  grantedActionAllowanceKey,
  type Combatant,
  type EncounterState,
  type ResourceDeltaStep,
  type StatusAddStep,
} from "@lancer-vtt/domain";
import {
  attackPredicateContext,
  diceInputSource,
  foldModifiers,
  gatherActions,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  seedModifiers,
  SEED_OVERLAY,
  type EffectsConfig,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "everest_hyperspec_fuel_injector";
const STATUS_ID = "Power Up";

/** A mech combatant carrying `frameEffectIds` — the G.1/G.3 seam this entity's id addresses. */
function mech(id: string, opts: { frameEffectIds?: string[]; statuses?: Combatant["statuses"] }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      ...(opts.frameEffectIds ? { frameEffectIds: opts.frameEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: opts.statuses ?? [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("everest_hyperspec_fuel_injector — the Everest's 'Power Up' CORE Protocol, 1/scene scene-long +1 Accuracy buff", () => {
  const shipped = loadEntry(ENTITY_ID);
  const statusEntry = loadEntry(STATUS_ID);

  test("the shipped entry schema-validates as TWO Protocol action clauses: the scene-long self-buff, and the activation-turn free-Boost grant behind its idempotency guard", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "protocol",
          effect: [{ op: "add_status", status: "Power Up", target: "self", until: { kind: "scene" } }],
        },
        {
          kind: "action",
          activation: "protocol",
          condition: { op: "not", pred: { op: "has_status", who: "self", status: "Power Up" } },
          effect: [
            { op: "grant_free_action_use", verb: "boost" },
            { op: "grant_action_allowance", actionId: "boost" },
          ],
        },
      ],
    });
    // The guard, asserted on its own rather than left implied by the `toEqual` above: this is the
    // single field that stops a later Power Up press from stacking a second free Boost on top of
    // the turn-start trigger's grant, and it is the field a future edit would most plausibly drop
    // as redundant with the 1/scene cap.
    const grant = shipped.effects[1]!;
    if (grant.kind !== "action") throw new Error("expected an action-kind clause");
    expect(grant.condition).toEqual({ op: "not", pred: { op: "has_status", who: "self", status: "Power Up" } });
  });

  test("the shipped 'Power Up' status entry schema-validates as a modifier carrying BOTH attackerAccuracy AND saveCheckBonus", () => {
    expect(statusEntry).toEqual({
      id: STATUS_ID,
      effects: [{ kind: "modifier", mod: { attackerAccuracy: 1, saveCheckBonus: 1 } }],
    });
  });

  test("reachable off a real combatant's own frameEffectIds address — gatherActions finds BOTH Protocol clauses, and one activation applies the status AND plants the boost-earmarked grant", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID] });
    const state = arena(A);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [STATUS_ID]: statusEntry };

    const actionId = A.base.frameEffectIds![0]!;
    expect(actionId).toBe(shipped.id);
    const gathered = gatherActions({ ownerId: A.id, entityId: actionId, overlay });
    expect(gathered).toHaveLength(2);
    expect(gathered.map((g) => g.effect.activation)).toEqual(["protocol", "protocol"]);

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: actionId };
    const effects: EffectsConfig = { overlay };
    const r = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects }));

    expect(r.command.steps.length).toBeGreaterThan(0);
    const add = r.steps.find((s): s is StatusAddStep => s.op === "status_add");
    if (!add) throw new Error("expected a status_add step");
    expect(add.target).toBe("A");
    expect(add.status).toBe("Power Up");
    expect(add.expiry).toEqual({ kind: "scene" });

    // The activation-turn grant, both halves, each earmarked to `boost` by key. The clause's own
    // `not(has_status "Power Up")` guard is met here because the sibling clause's status_add is a
    // recorded STEP — `resolveActivate` evaluates every condition against the immutable
    // pre-activation state and folds the steps only afterwards.
    const deltas = r.steps.filter((s): s is ResourceDeltaStep => s.op === "resource_delta");
    expect(deltas.map((d) => ({ target: d.target, key: d.key, delta: d.delta }))).toEqual([
      { target: "A", key: freeActionUseKey("boost"), delta: 1 },
      { target: "A", key: grantedActionAllowanceKey("boost"), delta: 1 },
    ]);
  });

  test("THE GUARD, from the other side: activating with 'Power Up' ALREADY held plants NO grant — only the (idempotent) status clause runs", () => {
    // The refusal that pairs with the grant above, from the same shipped clause pair. Without the
    // `not(has_status)` condition this activation would plant a SECOND free Boost on top of
    // whatever the turn-start trigger already granted. Asserting only the grant above would pass
    // against an unguarded clause and prove nothing about idempotency.
    const A = mech("A", { frameEffectIds: [ENTITY_ID], statuses: [{ name: "Power Up", expiry: { kind: "scene" } }] });
    const state = arena(A);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [STATUS_ID]: statusEntry };
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID };
    const r = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    expect(r.steps.filter((s) => s.op === "resource_delta")).toEqual([]);
    expect(r.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
  });

  test("once applied, 'Power Up' folds BOTH +1 attackerAccuracy (attacks) AND +1 saveCheckBonus (saves AND checks, one facet) — the numbers RAW promises", () => {
    // Apply the resolved status directly (mirrors what the room would do with the resolved
    // step above) so we can gather/fold modifiers off a combatant that's carrying it.
    const A = mech("A", { statuses: [{ name: "Power Up", expiry: { kind: "scene" } }] });
    const state = arena(A);
    const overlay = { ...SEED_OVERLAY, [STATUS_ID]: statusEntry };

    const folded = foldModifiers(seedModifiers(state, "A", overlay), "attacker", attackPredicateContext({ state, attacker: "A", target: "A" }));
    expect(folded.attackerAccuracy).toBe(1);
    expect(folded.saveCheckBonus).toBe(1);
    // Deliberately NOT consumed on use (unlike Bolster) — Power Up lasts the whole scene.
    expect(folded.consumeOnSaveCheck).toEqual([]);
  });

  test("control: the SAME arena/intent with NO everest_hyperspec_fuel_injector overlay entry throws (not free-floating engine behavior)", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID] });
    const state = arena(A);
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
    expect(gatherActions({ ownerId: A.id, entityId: ENTITY_ID, overlay: SEED_OVERLAY })).toEqual([]);
  });
});
