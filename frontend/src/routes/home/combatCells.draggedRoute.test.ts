/** `draggedRoute`: a dragged grapple partner slides along the drag's line instead of blinking (`projects/grapple-move-feel.md` Defect 6). */
import { describe, expect, test } from "bun:test";
import { GRAPPLED_STATUS, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { draggedRoute } from "./combatCells";

function unit(id: string, size: number, partner: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner }],
    pos: squareCell(0, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  return { ...emptyEncounter("e", "e", "2d-square"), combatants: Object.fromEntries(cs.map((c) => [c.id, c])) };
}

describe("draggedRoute", () => {
  const state = arena(unit("big", 2, "small"), unit("small", 1, "big"));

  test("the smaller party's displacement is the straight line it was dragged along", () => {
    const route = draggedRoute(state, state.combatants.small!, { from: squareCell(2, 0), to: squareCell(5, 0) });
    expect(route?.map((c) => ("x" in c ? [c.x, c.y] : null))).toEqual([[2, 0], [3, 0], [4, 0], [5, 0]]);
  });

  test("the dominant party, and anyone not grappled, gets no route (they walk, or blink)", () => {
    expect(draggedRoute(state, state.combatants.big!, { from: squareCell(0, 0), to: squareCell(3, 0) })).toBeNull();
    const loose = { ...state.combatants.small!, statuses: [] };
    expect(draggedRoute(arena(state.combatants.big!, loose), loose, { from: squareCell(2, 0), to: squareCell(5, 0) })).toBeNull();
  });
});
