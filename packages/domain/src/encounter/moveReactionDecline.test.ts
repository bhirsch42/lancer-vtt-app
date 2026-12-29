/**
 * `record_move_reaction_decline` and the `activation.moveReactionDeclines` ledger
 * (`overwatch-mid-move` 2.1): append + dedupe, the whole-activation inverse, the mover's
 * `end_turn` clear, the `end_round` backstop, the concealed-id scrub, and migration carry-through.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, emptyEncounter, loadEncounter, projectEncounterFor, type Combatant, type EncounterCommand, type EncounterState } from "../index";

function unit(id: string, side: "pc" | "npc", x: number): Combatant {
  return {
    id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: side },
    current: { hp: 10, heat: 0 }, statuses: [],
  };
}

function apply(s: EncounterState, command: Record<string, unknown>): { state: EncounterState; inverse: EncounterCommand } {
  const r = unwrap(applyEncounter(s, { actorId: "gm", ...command } as EncounterCommand));
  return { state: r.state, inverse: r.inverse };
}

const decline = (watcherId: string, moverId: string) => ({ type: "record_move_reaction_decline", watcherId, moverId, consumerId: "overwatch" });

function fight(): EncounterState {
  let s = emptyEncounter("d", "d", "2d-square");
  for (const c of [unit("a", "pc", 0), unit("b", "pc", 1), unit("w1", "npc", 5), unit("w2", "npc", 6)]) s = apply(s, { type: "add_combatant", combatant: c }).state;
  return apply(s, { type: "activate_unit", combatantId: "a" }).state;
}

describe("record_move_reaction_decline", () => {
  test("appends one entry per (watcher, mover, consumer), dedupes a repeat, and spends no reaction", () => {
    const s0 = fight();
    const s1 = apply(s0, decline("w1", "a")).state;
    const s2 = apply(s1, decline("w1", "a")).state;
    const s3 = apply(s2, { ...decline("w1", "a"), consumerId: "authored_move_reaction" }).state;
    expect(s3.activation.moveReactionDeclines).toEqual([
      { watcherId: "w1", moverId: "a", consumerId: "overwatch" },
      { watcherId: "w1", moverId: "a", consumerId: "authored_move_reaction" },
    ]);
    expect(s3.activation.reactionSlot).toEqual(s0.activation.reactionSlot);
    expect(s3.activation.reactionUses).toEqual(s0.activation.reactionUses);
  });

  test("its inverse restores the prior activation exactly", () => {
    const s0 = fight();
    const { state, inverse } = apply(s0, decline("w1", "a"));
    expect(apply(state, inverse as never).state).toEqual(s0);
  });

  test("the mover's end_turn drops only that mover's declines; undoing end_turn brings them back", () => {
    let s = fight();
    s = apply(s, decline("w1", "a")).state;
    s = apply(s, decline("w2", "b")).state; // a decline against a unit moving off its own turn.
    const { state: ended, inverse } = apply(s, { type: "end_turn", combatantId: "a" });
    expect(ended.activation.moveReactionDeclines).toEqual([{ watcherId: "w2", moverId: "b", consumerId: "overwatch" }]);
    expect(apply(ended, inverse as never).state.activation.moveReactionDeclines).toHaveLength(2);
  });

  test("the field disappears when the last decline clears, and end_round clears whatever is left", () => {
    let s = fight();
    s = apply(s, decline("w1", "a")).state;
    s = apply(s, { type: "end_turn", combatantId: "a" }).state;
    expect("moveReactionDeclines" in s.activation).toBe(false);
    s = apply(s, decline("w1", "b")).state;
    for (const id of ["w1", "b", "w2"]) {
      s = apply(s, { type: "activate_unit", combatantId: id }).state;
      s = apply(s, { type: "end_turn", combatantId: id }).state;
    }
    // b's own end_turn already cleared its entry; seed one against a unit whose turn is over.
    s = apply(s, decline("w2", "a")).state;
    s = apply(s, { type: "end_round" }).state;
    expect(s.activation.moveReactionDeclines).toBeUndefined();
  });

  test("a player's projection drops entries naming a concealed combatant", () => {
    let s = fight();
    s = apply(s, decline("w1", "a")).state;
    s = apply(s, decline("w2", "a")).state;
    s = apply(s, { type: "set_concealed", combatantId: "w2", concealed: true }).state;
    const seen = projectEncounterFor(s, "p", "player");
    expect(seen.activation.moveReactionDeclines).toEqual([{ watcherId: "w1", moverId: "a", consumerId: "overwatch" }]);
  });

  test("migration carries well-formed entries through and drops malformed ones", () => {
    let s = fight();
    s = apply(s, decline("w1", "a")).state;
    const blob = JSON.parse(JSON.stringify(s));
    blob.activation.moveReactionDeclines.push({ watcherId: 3, moverId: "a" });
    expect(unwrap(loadEncounter(blob, "d")).activation.moveReactionDeclines).toEqual([{ watcherId: "w1", moverId: "a", consumerId: "overwatch" }]);
    delete blob.activation.moveReactionDeclines;
    expect("moveReactionDeclines" in unwrap(loadEncounter(blob, "d")).activation).toBe(false);
  });
});
