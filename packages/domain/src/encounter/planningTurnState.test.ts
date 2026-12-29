/**
 * {@link planningTurnState}: the off-turn planning hypothetical (`projects/off-turn-planning.md` 1.1).
 * Reach over it equals a fresh turn's full-Speed reach from where the unit stands, for a unit that
 * is `on_deck` or `activated`; statuses still bar the move; the input is never mutated.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { perUnitState, planningTurnState } from "./activation";
import { reachableCells } from "./movement";
import { IMMOBILIZED_STATUS, squareCell } from "./types";
import type { Combatant, EncounterState } from "./types";

const GM = "gm";

function unit(id: string, allegiance: "pc" | "npc", speed = 3): Combatant {
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size: 1, allegiance },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function apply(s: EncounterState, cmd: Parameters<typeof applyEncounter>[1]): EncounterState {
  return unwrap(applyEncounter(s, cmd)).state;
}

/** Pc mechs `A` at (4,4) and `P` at (12,4), an npc `N` at (12,12), all placed, nobody acting (pc side opens). */
function board(): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = apply(s, { type: "add_combatant", actorId: GM, combatant: unit("A", "pc") });
  s = apply(s, { type: "add_combatant", actorId: GM, combatant: unit("P", "pc") });
  s = apply(s, { type: "add_combatant", actorId: GM, combatant: unit("N", "npc") });
  s = apply(s, { type: "place_token", actorId: GM, combatantId: "A", to: squareCell(4, 4) });
  s = apply(s, { type: "place_token", actorId: GM, combatantId: "P", to: squareCell(12, 4) });
  s = apply(s, { type: "place_token", actorId: GM, combatantId: "N", to: squareCell(12, 12) });
  return s;
}

const activate = (s: EncounterState, id: string) => apply(s, { type: "activate_unit", actorId: GM, combatantId: id });
const endTurn = (s: EncounterState, id: string) => apply(s, { type: "end_turn", actorId: GM, combatantId: id });

/** Full-Speed reach: `A` really activated on the same board. */
function freshReach(): Set<string> {
  const s = activate(board(), "A");
  return reachableCells(s, s.combatants.A!)!;
}

describe("planningTurnState", () => {
  test("an on_deck unit reaches a fresh turn's full Speed from where it stands", () => {
    const s = activate(board(), "P");
    expect(perUnitState(s).A).toBe("on_deck");
    expect(reachableCells(s, s.combatants.A!)).toBeNull();

    const planned = planningTurnState(s, "A");
    expect(planned.activation.turn).toMatchObject({ phase: "acting", actor: "A", budget: { move: 3 } });
    const reach = reachableCells(planned, planned.combatants.A!);
    expect(reach).toEqual(freshReach());
    expect(reach!.size).toBe(49); // Speed 3 on an open board: a 7x7 square
  });

  test("an activated unit reaches a fresh turn's full Speed from where it stands", () => {
    let s = activate(board(), "A");
    s = endTurn(s, "A");
    s = activate(s, "N");
    expect(perUnitState(s).A).toBe("activated");

    const planned = planningTurnState(s, "A");
    expect(reachableCells(planned, planned.combatants.A!)).toEqual(freshReach());
  });

  test("an Immobilized unit still gets no reach", () => {
    let s = apply(board(), { type: "apply_status", actorId: GM, combatantId: "A", status: IMMOBILIZED_STATUS });
    s = activate(s, "P");
    const planned = planningTurnState(s, "A");
    expect(planned.activation.turn).toMatchObject({ phase: "acting", actor: "A" });
    expect(reachableCells(planned, planned.combatants.A!)).toBeNull();
  });

  test("the input state is not mutated", () => {
    const s = activate(board(), "P");
    const before = structuredClone(s);
    planningTurnState(s, "A");
    expect(s).toEqual(before);
  });

  test("an unknown id or an unplaced unit returns the state unchanged", () => {
    let s = emptyEncounter("enc", "Arena", "2d-square");
    s = apply(s, { type: "add_combatant", actorId: GM, combatant: unit("A", "pc") });
    expect(planningTurnState(s, "A")).toBe(s);
    expect(planningTurnState(s, "nobody")).toBe(s);
  });
});
