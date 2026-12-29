/**
 * `acted_this_turn` (the Kraul Rifle's "after your target takes any action or movement during their
 * next turn"): true only for the acting unit, once it has moved, spent an action, or used a free or
 * Protocol action. And `has_status`'s `appliedBefore: "this_turn"`, which skips an instance applied
 * during the turn in progress.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant, EncounterCommand, EncounterState, StatusInstance } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { evaluatePredicate, type Predicate } from "./predicate";
import { predicateContextFrom } from "./interpret";
import { scriptedDiceSource } from "../../dice";

function mech(id: string, x: number, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(x, 0),
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(bStatuses: StatusInstance[] = []): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 10 };
  for (const c of [mech("A", 0), mech("B", 5, bStatuses)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const apply = (s: EncounterState, cmd: EncounterCommand): EncounterState => unwrap(applyEncounter(s, cmd)).state;
const evaluate = (state: EncounterState, pred: Predicate) => evaluatePredicate(pred, predicateContextFrom({ state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) }));
const acted = (state: EncounterState, who: "self" | "target") => evaluate(state, { op: "acted_this_turn", who });
const aActing = () => apply(arena(), { type: "activate_unit", actorId: "gm", combatantId: "A" });

describe("acted_this_turn", () => {
  test("false before anything, true after a move, and false for anyone but the acting unit", () => {
    const acting = aActing();
    expect(acted(acting, "self")).toBe(false);
    const after = apply(acting, { type: "move_token", actorId: "gm", combatantId: "A", to: squareCell(1, 0) });
    expect(acted(after, "self")).toBe(true);
    expect(acted(after, "target")).toBe(false);
  });

  test("an action point spent is acting", () => {
    expect(acted(apply(aActing(), { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" }), "self")).toBe(true);
  });

  test("a free action counts: a zero-point use on the per-turn ledger", () => {
    expect(acted(apply(aActing(), { type: "spend_action", actorId: "gm", points: 0, actionId: "t_leader:1" }), "self")).toBe(true);
  });

  test("a Boost counts, though it moves nothing", () => {
    expect(acted(apply(aActing(), { type: "boost", actorId: "gm", combatantId: "A" }), "self")).toBe(true);
  });

  test("no turn running reads false", () => {
    expect(acted(arena(), "self")).toBe(false);
  });
});

describe("has_status appliedBefore: this_turn", () => {
  const impaled = (appliedTurn: number | undefined): StatusInstance => ({ name: "Pin", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A", ...(appliedTurn === undefined ? {} : { appliedTurn }) });
  const pred: Predicate = { op: "has_status", who: "target", status: "Pin", source: { actor: "self" }, appliedBefore: "this_turn" };

  test("an instance stamped with the turn in progress does not count; an earlier or unstamped one does", () => {
    const state = aActing();
    const now = state.activation.turnOrdinal;
    const withPin = (appliedTurn: number | undefined) => ({ ...state, combatants: { ...state.combatants, B: { ...state.combatants.B!, statuses: [impaled(appliedTurn)] } } });
    expect(evaluate(withPin(now), pred)).toBe(false);
    expect(evaluate(withPin(now), { ...pred, appliedBefore: undefined })).toBe(true);
    expect(evaluate(withPin(now - 1), pred)).toBe(true);
    expect(evaluate(withPin(undefined), pred)).toBe(true);
  });
});
