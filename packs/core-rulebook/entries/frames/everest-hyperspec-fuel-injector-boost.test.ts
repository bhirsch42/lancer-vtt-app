/**
 * Entry test — `everest_hyperspec_fuel_injector_boost` (Power Up's rider, the Everest core system's
 * `active_actions[0]`): "additionally, 1/turn, you can Boost as a free action", only while Power Up
 * is up (`condition: has_status self "Power Up"`).
 *
 * A `triggered` clause `on: "start_turn"`, not a pressable row, with two atoms:
 *   1. `grant_free_action_use{verb:"boost"}` — the COST half, an earmark that zeroes this Boost's
 *      cost (Core p.60: free actions "don't count toward the number of quick or full actions").
 *   2. `grant_action_allowance{actionId:"boost"}` — the USE half, a bonus use past the
 *      once-per-turn wall (p.60; p.62 names a granted second BOOST as the worked example).
 *
 * **No `action` clause.** `enumerateActions` only mints a row for an id with an `action`-kind
 * clause, so this entry adds no second "Boost (Hyperspec Fuel Injector)" row beside the core BOOST.
 *
 * **Half the grant, on purpose.** The trigger misses the turn Power Up is activated on; the other
 * half rides `everest_hyperspec_fuel_injector`'s activation behind a `not(has_status "Power Up")`
 * guard.
 *
 * **Neither atom may name the reserved `GRANT_FREE_QUICK_ACTION_SENTINEL`.** That point folds into
 * an unearmarked +1 Quick action, which would let the free Boost be spent on a SKIRMISH.
 *
 * **Cadence.** The frozen `cap = {grain:"turn", max:1}` is inert (nothing activates this id).
 * 1/turn is structural: the trigger fires once per carrier turn start, after
 * `resolveFreeActionUseReset` sweeps any unused earmark (`refereeCommand.ts`'s `driveActivation`
 * runs the resets first).
 *
 * **This test proves the schema and the condition gate.** The trigger firing at a real turn start,
 * the grant landing, the idempotency guard and the missing duplicate row are proven in
 * `backend/src/encounterRoom.test.ts`'s "EncounterRoom — Power Up" describe block and
 * `packages/rules/src/encounter/everestFreeBoost.reachability.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  grantedActionAllowanceKey,
  freeActionUseKey,
  GRANT_FREE_QUICK_ACTION_SENTINEL,
  type Combatant,
  type EncounterState,
  type ResourceDeltaStep,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  diceInputSource,
  gatherActions,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "everest_hyperspec_fuel_injector_boost";

/** A mech combatant carrying `frameEffectIds` + (optionally) the "Power Up" status. */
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

/** Fire the carrier's own `turn_start`, the one point this clause is authored on. */
function fireTurnStart(state: EncounterState, overlay: Record<string, OverlayEntry>, carrierId: string) {
  return resolveLifecycleTrigger({
    state,
    point: "turn_start",
    carriers: [carrierId],
    input: diceInputSource(scriptedDiceSource([])),
    overlay,
  });
}

describe("everest_hyperspec_fuel_injector_boost — Power Up's granted 'free Boost' rider, planted at TURN START while Power Up is up", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a turn-START TRIGGER gated on has_status self 'Power Up', granting a boost-earmarked zero COST and a boost-earmarked bonus USE", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          condition: { op: "has_status", who: "self", status: "Power Up" },
          effect: [
            { op: "grant_free_action_use", verb: "boost" },
            { op: "grant_action_allowance", actionId: "boost" },
          ],
        },
      ],
    });
    // The shape claim, asserted on its own: NO `action`-kind clause. That is what
    // retires the duplicate "Boost (Hyperspec Fuel Injector)" bar row, since `enumerateActions`'
    // pilot/frame-effect branch only enumerates an id that gathers one.
    expect(shipped.effects.some((e) => e.kind === "action")).toBe(false);
    // The regression this entry exists to prevent: NEITHER atom may name the unearmarked
    // free-quick-action sentinel, whose granted point is spendable on any quick action (a
    // Skirmish). Asserted explicitly rather than left implied by the toEqual above, because this
    // is the exact shape a future edit would most plausibly reintroduce.
    const clause = shipped.effects[0]!;
    if (clause.kind !== "triggered") throw new Error("expected a triggered-kind clause");
    expect(JSON.stringify(clause.effect)).not.toContain(GRANT_FREE_QUICK_ACTION_SENTINEL);
  });

  test("the entity mints NO bar affordance — gatherActions finds nothing to press, which is how the duplicate BOOST row was retired", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID], statuses: [{ name: "Power Up", expiry: { kind: "scene" } }] });
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // Even with Power Up up — the condition is not what suppresses the row; the absence of an
    // `action`-kind clause is.
    expect(gatherActions({ ownerId: A.id, entityId: ENTITY_ID, overlay })).toEqual([]);
  });

  test("BEFORE Power Up is active: the carrier's turn start fires nothing (condition unmet)", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID] }); // no "Power Up" status
    const state = arena(A);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // `resolveLifecycleTrigger` returns null rather than an empty command when no handler
    // contributed a step — the room then skips applying and broadcasting anything at all.
    expect(fireTurnStart(state, overlay, "A")).toBeNull();
  });

  test("ONCE Power Up is active: the carrier's turn start plants BOTH halves, each earmarked to boost", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID], statuses: [{ name: "Power Up", expiry: { kind: "scene" } }] });
    const state = arena(A);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    const r = fireTurnStart(state, overlay, "A");
    if (r === null) throw new Error("expected the turn_start trigger to fire");
    const deltas = r.steps.filter((s): s is ResourceDeltaStep => s.op === "resource_delta");
    expect(deltas.map((d) => ({ target: d.target, key: d.key, delta: d.delta }))).toEqual([
      { target: "A", key: freeActionUseKey("boost"), delta: 1 },
      { target: "A", key: grantedActionAllowanceKey("boost"), delta: 1 },
    ]);
  });

  test("control: the SAME arena with NO everest_hyperspec_fuel_injector_boost overlay entry fires nothing (not free-floating engine behavior)", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID], statuses: [{ name: "Power Up", expiry: { kind: "scene" } }] });
    const state = arena(A);
    expect(fireTurnStart(state, SEED_OVERLAY, "A")).toBeNull();
  });
});
