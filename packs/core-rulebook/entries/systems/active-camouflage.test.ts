/**
 * Entry test — `ms_active_camouflage`, Protocol: "You become Invisible until you take damage, or
 * until the end of your next turn." Authored under the BARE id: `spawnMech` freezes the granted
 * action as `ms_active_camouflage:0`, and `gatherActions` (`loader.ts`) falls back from a
 * composite `<bareId>:<index>` miss to the bare id.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { diceInputSource, gatherActions, refereeCommand, refereeIntent, resolveActivate, scriptedDiceSource, SEED_OVERLAY, type DiceSource } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

function combatant(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_active_camouflage — Protocol self-Invisible, source_next_turn_end", () => {
  const shipped = loadEntry("ms_active_camouflage");

  test("the shipped entry schema-validates and is the self-status Protocol action", () => {
    expect(shipped).toEqual({
      id: "ms_active_camouflage",
      effects: [
        {
          kind: "action",
          activation: "protocol",
          effect: [
            { op: "add_status", status: "Invisible", until: { kind: "turn", edge: "end", who: "source" }, target: "self", endsOn: [{ on: "damage" }] },
            { op: "add_heat", target: "self", amount: 2 },
          ],
        },
      ],
    });
  });

  test("activating (by the bare id) lands self-Invisible, and the user takes its printed 2 Heat (Self)", () => {
    // `appliedTurn: 0` (`decisions/0132`) is `add_status`'s
    // explicit-at-emission stamp of `state.activation.turnOrdinal` — the fix that lets Invisible
    // survive the caster's OWN turn end and clear only at its genuinely-next; the CLI proof is
    // `cli/proofs/active-camouflage.test.ts`.
    const state = arena(combatant("A"));
    const overlay = { ...SEED_OVERLAY, ms_active_camouflage: shipped };
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_active_camouflage" };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([
      { op: "status_add", target: "A", status: "Invisible", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0, source: "A", endsOn: [{ on: "damage" }] },
      { op: "heat_delta", target: "A", delta: 2 },
    ]);
  });

  test("REGRESSION NET: the loader's composite->bare fallback resolves ms_active_camouflage:0 (the real frozen granted-action id) against this bare-keyed entry", () => {
    const overlay = { ...SEED_OVERLAY, ms_active_camouflage: shipped };
    expect(gatherActions({ ownerId: "c1", entityId: "ms_active_camouflage:0", overlay })).toHaveLength(1);
    // The entry is STILL reachable under its own bare id — the fallback never shadows the exact match.
    expect(gatherActions({ ownerId: "c1", entityId: "ms_active_camouflage", overlay })).toHaveLength(1);
  });
});

/**
 * **"…until you take damage"** (`event-engine-lifecycle` 4.2, D8), through the referee: the
 * Invisible the Protocol lands carries `endsOn: [{ on: "damage" }]`, so the first damage A takes
 * ends it early, an attack's or a burn tick's alike; with no damage it still lasts to the end of
 * A's next turn. Red witness: dropping `endsOn` from the shipped entry leaves the hit case Invisible.
 */
describe("ms_active_camouflage — the Invisible ends when A takes damage", () => {
  const shipped = loadEntry("ms_active_camouflage");
  const overlay = { ...SEED_OVERLAY, ms_active_camouflage: shipped };
  /** Top faces: the attack hits, Invisible's miss coin included. Low faces: the burn check fails. */
  const TOP: DiceSource = { roll: (sides) => sides };
  const LOW: DiceSource = { roll: () => 1 };
  const GUN = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

  /** A camouflaged on its own turn (Invisible landed, appliedTurn = this turn), B a hostile with a gun. */
  function camouflaged(): EncounterState {
    const plain = combatant("A");
    const a: Combatant = { ...plain, base: { ...plain.base, equippedSystems: [{ id: "ms_active_camouflage", instanceId: "system:camo", name: "Active Camouflage" }] }, pos: squareCell(0, 0) };
    const b: Combatant = { ...combatant("B"), base: { ...combatant("B").base, allegiance: "npc", weapons: [GUN] }, kind: "npc", pos: squareCell(3, 0) };
    let state = arena(a, b);
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const plan = refereeIntent(state, { type: "request_activate", actor: "A", action: "ms_active_camouflage:0" }, { actorId: "gm", dice: TOP, overlay, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  }
  const invisible = (s: EncounterState) => s.combatants.A!.statuses.some((x) => x.name === "Invisible");

  test("the premise: the Protocol lands Invisible", () => {
    expect(invisible(camouflaged())).toBe(true);
  });

  test("a hit ends it", () => {
    let state = camouflaged();
    state = unwrap(applyEncounter(state, { type: "end_turn", actorId: "gm", combatantId: "A" })).state;
    state = { ...state, activation: { ...state.activation, activeSide: "npc" } };
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "B" })).state;
    const attack: RequestAttack = { type: "request_attack", attacker: "B", target: { kind: "unit", id: "A" }, weapon: GUN.id, accuracy: 0 };
    // A declines its Brace offer, so the hit lands in full.
    const offer = refereeIntent(state, attack, { actorId: "gm", dice: TOP, overlay, checkpointConsumers: [] }).needsDecision;
    expect(offer?.promptId).toBe("brace:A");
    const decline = offer!.options.find((o) => o.id !== "brace")!.id;
    const plan = refereeIntent(state, { ...(offer!.intent as RequestAttack), choices: { "brace:A": decline } }, { actorId: "gm", dice: TOP, overlay, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants.A!.current.hp).toBeLessThan(state.combatants.A!.current.hp);
    expect(invisible(plan.finalState)).toBe(false);
  });

  test("a burn tick ends it", () => {
    const base = camouflaged();
    const state: EncounterState = { ...base, combatants: { ...base.combatants, A: { ...base.combatants.A!, current: { ...base.combatants.A!.current, burn: 2 } } } };
    // The burn check fails on a 1, so A takes 2 burn damage at its own turn end.
    const plan = refereeCommand(state, { type: "end_turn", actorId: "gm", combatantId: "A" }, { actorId: "gm", dice: LOW, overlay });
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants.A!.current.hp).toBe(8);
    expect(invisible(plan.finalState)).toBe(false);
  });

  test("control: with no damage it survives A's own turn end, and ends at the end of A's next turn", () => {
    let state = refereeCommand(camouflaged(), { type: "end_turn", actorId: "gm", combatantId: "A" }, { actorId: "gm", dice: TOP, overlay }).finalState;
    expect(invisible(state)).toBe(true);
    state = { ...state, activation: { ...state.activation, round: 2, activeSide: "pc", activated: [] } };
    state = refereeCommand(state, { type: "activate_unit", actorId: "gm", combatantId: "A" }, { actorId: "gm", dice: TOP, overlay }).finalState;
    expect(invisible(state)).toBe(true);
    state = refereeCommand(state, { type: "end_turn", actorId: "gm", combatantId: "A" }, { actorId: "gm", dice: TOP, overlay }).finalState;
    expect(invisible(state)).toBe(false);
  });
});
