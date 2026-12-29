/**
 * `roundFlow` — the GM's round advance behind the round header's NEXT ROUND.
 * The load-bearing case is the two-press path: with a unit mid-turn, the first press ends that turn
 * and only the next press, once the turn has cleared, opens the round.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { roundFlow } from "./roundFlow";

function unit(id: string, side: "pc" | "npc", x: number): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: side },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(x, 0),
    controllerSlotId: null,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const apply = (s: EncounterState, cmd: Parameters<typeof applyEncounter>[1]) => unwrap(applyEncounter(s, cmd)).state;

describe("roundFlow", () => {
  test("a fresh round: not openable, both sides owe, and the to-act list is every able unit", () => {
    const flow = roundFlow(arena(unit("A", "pc", 0), unit("N", "npc", 3)), "gm");
    expect(flow.canOpenRound).toBe(false);
    expect(flow.toAct).toBe(2);
    expect(flow.toActUnits.map((c) => c.id)).toEqual(["A", "N"]);
  });

  test("the two-press path: end the mid-turn unit's turn, then open the round", () => {
    let s = arena(unit("A", "pc", 0));
    s = apply(s, { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const mid = roundFlow(s, "gm");
    expect(mid.canOpenRound).toBe(true);
    expect(mid.toActUnits.map((c) => c.id)).toEqual(["A"]);
    const first = mid.press()!;
    expect(first).toEqual({ type: "end_turn", actorId: "gm", combatantId: "A" });
    s = apply(s, first);
    const after = roundFlow(s, "gm");
    expect(after.toAct).toBe(0);
    const second = after.press()!;
    expect(second).toEqual({ type: "end_round", actorId: "gm" });
    expect(apply(s, second).activation.round).toBe(2);
  });

  test("no actor bound yet: a press sends nothing", () => {
    expect(roundFlow(arena(unit("A", "pc", 0)), "").press()).toBeNull();
  });
});
