/**
 * `grant_move` and the `roll` atom's `bind` (Ace's Afterburners: "you may move an additional 1d6
 * spaces, but take heat equal to half that amount"). Interpreter-level, against synthetic atoms:
 * the grant lands as a `move_budget_delta` on the acting unit only, and a `RolledAmount` reads the
 * enclosing roll's total.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterState } from "@lancer-vtt/domain";
import { applyEncounter, applyResolved, emptyEncounter, invertSteps } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, type EffectContext } from "./interpret";
import type { EffectAtom } from "./atoms";

const ACTOR = "gm";

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2 },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A and B on the field, A taking its turn (move budget = Speed 4). */
function aActing(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [mech("A"), mech("B")]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "A" })).state;
}

const ctx = (state: EncounterState, dice: number[] = []): EffectContext => ({ state, actors: { self: "A", attacker: "A", target: "B" }, dice: scriptedDiceSource(dice) });
const budget = (s: EncounterState) => (s.activation.turn.phase === "acting" ? s.activation.turn.budget.move : null);

const afterburn: EffectAtom = {
  op: "roll",
  count: 1,
  sides: 6,
  threshold: 1,
  bind: "afterburn",
  on_hit: [
    { op: "grant_move", cells: { rolled: "afterburn" } },
    { op: "add_heat", target: "self", amount: { rolled: "afterburn", mult: 0.5 } },
  ],
};

describe("grant_move — grow the acting unit's move budget", () => {
  test("a plain grant emits a move_budget_delta that playback adds to the budget, and its inverse takes back", () => {
    const state = aActing();
    const r = interpretEffect([{ op: "grant_move", cells: 3 }], ctx(state));
    expect(r.steps).toEqual([{ op: "move_budget_delta", target: "A", delta: 3 }]);
    const applied = applyResolved(state, r.steps);
    expect(budget(state)).toBe(4);
    expect(budget(applied)).toBe(7);
    expect(applyResolved(applied, invertSteps(r.steps))).toEqual(state);
  });

  test("a grant aimed at a unit that is not taking its turn emits nothing and says why", () => {
    const state = aActing();
    const r = interpretEffect([{ op: "grant_move", cells: 3, who: "target" }], ctx(state));
    expect(r.steps).toEqual([]);
    expect(r.warnings).toEqual(["B: not taking its turn — no move budget to grant 3 more spaces to"]);
  });

  test("playback of a recorded grant for a unit no longer acting is a no-op", () => {
    const state = aActing();
    expect(applyResolved(state, [{ op: "move_budget_delta", target: "B", delta: 3 }])).toEqual(state);
  });
});

describe("roll.bind + RolledAmount — one die, read twice", () => {
  test("a 5 grants 5 spaces and half of it, rounded up, as 3 heat", () => {
    const r = interpretEffect([afterburn], ctx(aActing(), [5]));
    expect(r.steps).toEqual([
      { op: "move_budget_delta", target: "A", delta: 5 },
      { op: "heat_delta", target: "A", delta: 3 },
    ]);
  });

  test("a 2 grants 2 spaces and 1 heat", () => {
    const r = interpretEffect([afterburn], ctx(aActing(), [2]));
    expect(r.steps).toEqual([
      { op: "move_budget_delta", target: "A", delta: 2 },
      { op: "heat_delta", target: "A", delta: 1 },
    ]);
  });

  test("a RolledAmount with no binding roll in scope reads 0 and warns", () => {
    const r = interpretEffect([{ op: "grant_move", cells: { rolled: "afterburn" } }], ctx(aActing()));
    expect(r.steps).toEqual([]);
    expect(r.warnings).toEqual(['no roll bound as "afterburn" encloses this atom — reading 0 (advisory, rolled_magnitude_binding)']);
  });

  test("a roll without bind leaves its total unreadable", () => {
    const unbound: EffectAtom = { op: "roll", count: 1, sides: 6, threshold: 1, on_hit: [{ op: "grant_move", cells: { rolled: "afterburn" } }] };
    const r = interpretEffect([unbound], ctx(aActing(), [5]));
    expect(r.steps).toEqual([]);
  });
});
