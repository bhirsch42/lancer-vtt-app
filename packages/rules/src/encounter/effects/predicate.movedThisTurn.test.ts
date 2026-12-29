/**
 * `moved_this_turn` (Spotter's Panopticon: "if you did not move"): true only for the acting unit,
 * and only once its own movement has spent from the turn's budget.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterState } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { evaluatePredicate } from "./predicate";
import { predicateContextFrom } from "./interpret";
import { scriptedDiceSource } from "../../dice";

function mech(id: string, x: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(x, 0),
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 10 };
  for (const c of [mech("A", 0), mech("B", 5)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const moved = (state: EncounterState, who: "self" | "target") =>
  evaluatePredicate({ op: "moved_this_turn", who }, predicateContextFrom({ state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) }));

describe("moved_this_turn", () => {
  test("false for the acting unit before it moves, true after a move, false for anyone else", () => {
    const acting = unwrap(applyEncounter(arena(), { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    expect(moved(acting, "self")).toBe(false);
    const after = unwrap(applyEncounter(acting, { type: "move_token", actorId: "gm", combatantId: "A", to: squareCell(1, 0) })).state;
    expect(moved(after, "self")).toBe(true);
    expect(moved(after, "target")).toBe(false);
  });

  test("a Boost alone is not moving", () => {
    const acting = unwrap(applyEncounter(arena(), { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const boosted = unwrap(applyEncounter(acting, { type: "boost", actorId: "gm", combatantId: "A" })).state;
    expect(moved(boosted, "self")).toBe(false);
  });

  test("no turn running reads false", () => {
    expect(moved(arena(), "self")).toBe(false);
  });
});
