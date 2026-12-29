/**
 * An overlay `activation: "reaction"` action spends a named 1/round cap keyed by the activated id
 * (`overlayActivationCost`, `ll1-granted-reactions` S4 / 10.1), on top of the global reaction slot.
 * `frequency: "unlimited"` opts out of the named cap (Leader 2's "any number of times per round").
 *
 * The scene: A reacts on B's turn, then C's turn starts (A's global slot reopens there), and A
 * tries the same reaction again before its own turn. The capped reaction is refused; the
 * unlimited one is allowed.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { checkBudget, intentCost, refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent, type OverlayEntry } from "../../index";

const CAPPED = "test_capped_reaction";
const UNLIMITED = "test_unlimited_reaction";
const gift = [{ op: "add_resource" as const, target: "target" as const, delta: 1, key: "gift" }];
const OVERLAY: Record<string, OverlayEntry> = {
  ...SEED_OVERLAY,
  [CAPPED]: { id: CAPPED, effects: [{ kind: "action", activation: "reaction", effect: gift }] },
  [UNLIMITED]: { id: UNLIMITED, effects: [{ kind: "action", activation: "reaction", frequency: "unlimited", effect: gift }] },
};

function pc(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], pilotEffectIds: id === "A" ? [CAPPED, UNLIMITED] : [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

const apply = (s: EncounterState, cmd: EncounterCommand): EncounterState => unwrap(applyEncounter(s, cmd)).state;

function bsTurn(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [pc("A"), pc("B"), pc("C")]) s = apply(s, { type: "add_combatant", actorId: "gm", combatant: c });
  return apply(s, { type: "activate_unit", actorId: "gm", combatantId: "B" });
}

const react = (action: string): RequestActivate => ({ type: "request_activate", actor: "A", action, target: "B" });

function run(state: EncounterState, action: string) {
  return refereeIntent(state, react(action) as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
}

/** A reacts on B's turn, B ends, and C's turn starts with A's reaction slot reopened. */
function reactedThenNextTurn(action: string): EncounterState {
  const plan = run(bsTurn(), action);
  expect(plan.rejection).toBeUndefined();
  let s = apply(plan.finalState, { type: "end_turn", actorId: "gm", combatantId: "B" });
  s = apply(s, { type: "activate_unit", actorId: "gm", combatantId: "C" });
  return s;
}

describe("an overlay reaction's named 1/round key", () => {
  test("the cost names the activated id; an unlimited reaction names none", () => {
    expect(intentCost(react(CAPPED), OVERLAY)).toMatchObject({ reaction: true, reactionId: CAPPED });
    const unlimited = intentCost(react(UNLIMITED), OVERLAY);
    expect(unlimited.reaction).toBe(true);
    expect(unlimited.reactionId).toBeUndefined();
  });

  test("the spend records the key", () => {
    const after = run(bsTurn(), CAPPED).finalState;
    expect(after.activation.reactionUses.A?.[CAPPED]).toBe(1);
  });

  test("a second use before A's own turn is refused once the slot has reopened", () => {
    const verdict = checkBudget(reactedThenNextTurn(CAPPED), intentCost(react(CAPPED), OVERLAY));
    expect(verdict.ok ? undefined : verdict.error).toContain(`already used ${CAPPED} (it refreshes`);
  });

  test("an unlimited reaction is taken again before A's own turn", () => {
    const state = reactedThenNextTurn(UNLIMITED);
    expect(checkBudget(state, intentCost(react(UNLIMITED), OVERLAY)).ok).toBe(true);
    const plan = run(state, UNLIMITED);
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants.B!.current.resources?.gift).toBe(2);
  });
});
