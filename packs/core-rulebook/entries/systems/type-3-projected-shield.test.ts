/**
 * Entry test — `ms_type_3_projected_shield`, Protocol: "Nominate a character within line of sight:
 * all ranged or melee attacks that they make against you or that you make against them gain +2
 * Difficulty until the start of your next turn." Plants the `Projected Shield` marker on the
 * nominee, `partner: "self"`, until the start of the user's next turn.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  customTerrainCell,
  emptyEncounter,
  grantedAffordance,
  squareCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { diceInputSource, refereeIntent, resolveActivate, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

function combatant(id: string, x: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_type_3_projected_shield — Protocol plants Projected Shield, source_next_turn_start", () => {
  const shipped = loadEntry("ms_type_3_projected_shield");

  test("the shipped entry schema-validates and is the Protocol plant", () => {
    expect(shipped).toEqual({
      id: "ms_type_3_projected_shield",
      effects: [
        {
          kind: "action",
          activation: "protocol",
          effect: [
            { op: "add_status", status: "Projected Shield", until: { kind: "turn", edge: "start", who: "source" }, target: "target", partner: "self" },
            { op: "add_heat", target: "self", amount: 1 },
          ],
          condition: {
            op: "and",
            preds: [
              { op: "not", pred: { op: "target_is", who: "self" } },
              { op: "line_of_sight", who: "self", relativeTo: "target" },
            ],
          },
        },
      ],
    });
  });

  test("activating plants Projected Shield on the nominee, partnered to the Protocol user, and the user takes its printed 1 Heat (Self)", () => {
    const state = arena(combatant("A", 0), combatant("B", 3));
    const overlay = { ...SEED_OVERLAY, ms_type_3_projected_shield: shipped };
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_type_3_projected_shield", target: "B" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([
      { op: "status_add", target: "B", status: "Projected Shield", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0, source: "A", partner: "A" },
      { op: "heat_delta", target: "A", delta: 1 },
    ]);
  });

  const overlay = { ...SEED_OVERLAY, ms_type_3_projected_shield: shipped };
  const activate = (state: EncounterState, target?: string) =>
    resolveActivate({
      state,
      intent: { type: "request_activate", actor: "A", action: "ms_type_3_projected_shield", ...(target ? { target } : {}) },
      input: diceInputSource(scriptedDiceSource([])),
      actorId: "authority",
      effects: { overlay },
    });
  /** A wall on (1,0) blocks the sightline A(0,0) -> B(3,0). */
  const walled = () => unwrap(applyEncounter(arena(combatant("A", 0), combatant("B", 3)), { type: "set_terrain", actorId: "gm", cell: squareCell(1, 0), terrain: customTerrainCell({ blocksSight: true }) })).state;

  test("no nominee: activating with no target is gated, with no status and no Heat (RAW nominates another character)", () => {
    const r = activate(arena(combatant("A", 0), combatant("B", 3)));
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.disposition).toBe("gated");
    expect(r.steps).toEqual([]);
  });

  test("self as nominee is gated the same way", () => {
    const r = activate(arena(combatant("A", 0), combatant("B", 3)), "A");
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.disposition).toBe("gated");
    expect(r.steps).toEqual([]);
  });

  test("a nominee behind sight-blocking terrain is gated, and the gate names line of sight", () => {
    const r = activate(walled(), "B");
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.disposition).toBe("gated");
    expect(r.steps).toEqual([]);
    expect(r.unmetCondition).toBe("A has line of sight to B");
  });

  /** The referee pass over a real granted affordance (`ms_type_3_projected_shield:0`), A's turn. */
  const referee = (base: EncounterState) => {
    const a = base.combatants.A!;
    const carried = { ...base, combatants: { ...base.combatants, A: { ...a, base: { ...a.base, affordances: [grantedAffordance("ms_type_3_projected_shield", 0)] } } } };
    const state = unwrap(applyEncounter(carried, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const intent = { type: "request_activate", actor: "A", action: "ms_type_3_projected_shield:0", target: "B" };
    return { state, plan: refereeIntent(state, intent as GenericResolutionIntent, { actorId: "A", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] }) };
  };

  test("referee: a nominee out of sight is rejected by name and commits nothing, so no Heat and no Protocol are spent", () => {
    const { state, plan } = referee(walled());
    expect(plan.rejection?.message).toBe("ms_type_3_projected_shield:0: A can't use this now (requires: A has line of sight to B)");
    expect(plan.entries).toEqual([]);
    expect(plan.finalState).toBe(state);
  });

  test("referee, paired: the same nomination in the open commits, planting the status and charging the Heat", () => {
    const { state, plan } = referee(arena(combatant("A", 0), combatant("B", 3)));
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants.A!.current.heat).toBe((state.combatants.A!.current.heat ?? 0) + 1);
    expect(plan.finalState.combatants.B!.statuses.map((x) => x.name)).toContain("Projected Shield");
  });
});
