/**
 * Entry test — `t_leader:2` (Leader rank 2, Open Channels): "you can now issue a command as a
 * reaction at the start of any other player's turn".
 *
 * Issue Command gives the same Leadership Die as Issue Order, as a reaction. Pinned: the gift
 * resolves (B gains the die and its status); the economy prices it as a reaction, so on another
 * PC's turn the leader may take it, with no 1/round cap of its own, where rank 1's free action is
 * refused out of turn; without the
 * entry in the overlay the action has no cost row and the activation is refused.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { checkBudget, diceInputSource, intentCost, resolveActivate, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const RANK1 = "t_leader:1";
const RANK2 = "t_leader:2";
const OVERLAY = { ...SEED_OVERLAY, [RANK1]: loadEntry(RANK1), [RANK2]: loadEntry(RANK2) };

function pc(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], pilotEffectIds: id === "A" ? [RANK1, RANK2] : [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A (the Leader) and B, with B's turn running. */
function bsTurn(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [pc("A"), pc("B")]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "B" })).state;
}
const issue = (action: string): RequestActivate => ({ type: "request_activate", actor: "A", action, target: "B" });

describe("t_leader:2 — Issue Command: a Leadership Die as a reaction", () => {
  test("it gives B a Leadership Die and the status that spends it", () => {
    const state = bsTurn();
    const r = resolveActivate({ state, intent: issue(RANK2), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.B!.current.resources?.leadership_die).toBe(1);
    expect(after.combatants.B!.statuses.map((s) => s.name)).toContain("Leadership Die");
  });

  test("on B's turn the Leader may take it (a reaction); rank 1's free action is refused out of turn", () => {
    const state = bsTurn();
    const command = intentCost(issue(RANK2), OVERLAY);
    expect(command.reaction).toBe(true);
    // "Any number of times per round": no named 1/round cap, only the reaction slot.
    expect(command.reactionId).toBeUndefined();
    expect(checkBudget(state, command).ok).toBe(true);
    expect(checkBudget(state, intentCost(issue(RANK1), OVERLAY)).ok).toBe(false);
  });

  test("without the entry in the overlay it prices as nothing and the activation is refused", () => {
    expect(intentCost(issue(RANK2), SEED_OVERLAY).reaction).toBe(false);
    expect(() => resolveActivate({ state: bsTurn(), intent: issue(RANK2), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } })).toThrow("no overlay action");
  });
});
