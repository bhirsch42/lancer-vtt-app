/**
 * `set_split_move` and `activation.splitMove` (`landing-zone-full-automation` 5.1, a movement held
 * partway for a Covering Fire shot): set and clear, the whole-activation inverse, the mover's
 * `end_turn` drop, the `end_round` backstop, the concealed-id scrub, and migration carry-through.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, emptyEncounter, loadEncounter, projectEncounterFor, squareCell, type Combatant, type EncounterCommand, type EncounterState, type SplitMove } from "../index";

function unit(id: string, side: "pc" | "npc", x: number): Combatant {
  return {
    id, kind: "mech", name: id, pos: squareCell(x, 0),
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: side },
    current: { hp: 10, heat: 0 }, statuses: [],
  };
}

function apply(s: EncounterState, command: Record<string, unknown>): { state: EncounterState; inverse: EncounterCommand } {
  const r = unwrap(applyEncounter(s, { actorId: "gm", ...command } as EncounterCommand));
  return { state: r.state, inverse: r.inverse };
}

const SPLIT: SplitMove = { moverId: "a", shooterId: "w", path: [squareCell(0, 0), squareCell(1, 0), squareCell(2, 0)], at: 1 };

function fight(): EncounterState {
  let s = emptyEncounter("d", "d", "2d-square");
  for (const c of [unit("a", "pc", 0), unit("w", "npc", 5)]) s = apply(s, { type: "add_combatant", combatant: c }).state;
  return apply(s, { type: "activate_unit", combatantId: "a" }).state;
}

describe("set_split_move", () => {
  test("sets the record, clears it, and each inverse restores the prior activation exactly", () => {
    const s0 = fight();
    const held = apply(s0, { type: "set_split_move", split: SPLIT });
    expect(held.state.activation.splitMove).toEqual(SPLIT);
    expect(apply(held.state, held.inverse as never).state).toEqual(s0);
    const cleared = apply(held.state, { type: "set_split_move" });
    expect("splitMove" in cleared.state.activation).toBe(false);
    expect(apply(cleared.state, cleared.inverse as never).state).toEqual(held.state);
  });

  test("the mover's end_turn drops a move still held; undoing end_turn brings it back", () => {
    const s = apply(fight(), { type: "set_split_move", split: SPLIT }).state;
    const { state: ended, inverse } = apply(s, { type: "end_turn", combatantId: "a" });
    expect("splitMove" in ended.activation).toBe(false);
    expect(apply(ended, inverse as never).state.activation.splitMove).toEqual(SPLIT);
  });

  test("another unit's end_turn leaves it, and end_round clears it", () => {
    let s = apply(fight(), { type: "end_turn", combatantId: "a" }).state;
    s = apply(s, { type: "activate_unit", combatantId: "w" }).state;
    s = apply(s, { type: "set_split_move", split: SPLIT }).state; // a GM-held move off a's turn.
    s = apply(s, { type: "end_turn", combatantId: "w" }).state;
    expect(s.activation.splitMove).toEqual(SPLIT);
    s = apply(s, { type: "end_round" }).state;
    expect(s.activation.splitMove).toBeUndefined();
  });

  test("a player's projection drops a record naming a concealed combatant", () => {
    let s = apply(fight(), { type: "set_split_move", split: SPLIT }).state;
    expect(projectEncounterFor(s, "p", "player").activation.splitMove).toEqual(SPLIT);
    s = apply(s, { type: "set_concealed", combatantId: "w", concealed: true }).state;
    expect(projectEncounterFor(s, "p", "player").activation.splitMove).toBeUndefined();
  });

  test("migration carries a well-formed record through and drops a malformed one", () => {
    const s = apply(fight(), { type: "set_split_move", split: SPLIT }).state;
    const blob = JSON.parse(JSON.stringify(s));
    expect(unwrap(loadEncounter(blob, "d")).activation.splitMove).toEqual(SPLIT);
    blob.activation.splitMove.at = 7;
    expect("splitMove" in unwrap(loadEncounter(blob, "d")).activation).toBe(false);
  });
});
