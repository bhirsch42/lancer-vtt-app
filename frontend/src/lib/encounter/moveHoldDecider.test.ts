/**
 * {@link deriveMoveHoldDecider}: the "who is deciding and why" line on the hold banners
 * (`projects/overwatch-mid-move.md` 3.3), derived from the live `game_decision` map. Pure, no DOM.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { AUTHORED_MOVE_REACTION_ID, COVERING_FIRE_SPLIT_ID, OVERWATCH_CHECKPOINT_ID, moveCheckpointPromptId } from "@lancer-vtt/rules";
import type { GameDecisionMessage } from "@lancer-vtt/shared";
import { deriveMoveHoldDecider } from "./moveHoldDecider";

function combatant(id: string, name: string): Combatant {
  return {
    id,
    kind: "mech",
    name,
    ...(id === "lrb" ? { controllerSlotId: "brin" } : {}),
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function stateWith(...combatants: Combatant[]): EncounterState {
  return { ...emptyEncounter("enc-1", "Fight"), combatants: Object.fromEntries(combatants.map((c) => [c.id, c])) };
}

function checkpoint(consumerId: string, who: string, source: string): GameDecisionMessage {
  const promptId = moveCheckpointPromptId(consumerId, who);
  return { type: "game_decision", promptId, who, kind: "…", options: [], names: {}, source };
}

const STATE = stateWith(combatant("lrb", "Little Red Bus"), combatant("ronin", "Ronin"), combatant("goliath", "Goliath"));

describe("deriveMoveHoldDecider", () => {
  test("Overwatch on my own move: 'Ronin threatens your start square'", () => {
    const d = checkpoint(OVERWATCH_CHECKPOINT_ID, "ronin", "lrb");
    expect(deriveMoveHoldDecider({ decisions: { [d.promptId]: d }, state: STATE, moverId: "lrb", viewer: "mover" })).toEqual({
      deciderName: "Ronin",
      why: "threatens your start square",
    });
  });

  test("a bystander reads the mover's name instead of 'your'", () => {
    const d = checkpoint(OVERWATCH_CHECKPOINT_ID, "ronin", "lrb");
    expect(deriveMoveHoldDecider({ decisions: { [d.promptId]: d }, state: STATE, moverId: "lrb", viewer: { slot: "kit" } })?.why).toBe("threatens Little Red Bus's start square");
  });

  test("the mover's own slot on the table banner still reads 'your' (its predicted hold cleared when a decline committed)", () => {
    const d = checkpoint(OVERWATCH_CHECKPOINT_ID, "goliath", "lrb");
    const decisions = { [d.promptId]: d };
    expect(deriveMoveHoldDecider({ decisions, state: STATE, moverId: "lrb", viewer: { slot: "brin" } })?.why).toBe("threatens your start square");
    // Witness: another slot, and the GM (who controls no slot on this mover), read the mover's name.
    expect(deriveMoveHoldDecider({ decisions, state: STATE, moverId: "lrb", viewer: { slot: "kit" } })?.why).toBe("threatens Little Red Bus's start square");
    expect(deriveMoveHoldDecider({ decisions, state: STATE, moverId: "lrb", viewer: { slot: "gm" } })?.why).toBe("threatens Little Red Bus's start square");
  });

  test("a move held for Covering Fire reads 'Goliath holds your move for Covering Fire' (landing-zone Q5)", () => {
    const d = checkpoint(COVERING_FIRE_SPLIT_ID, "goliath", "lrb");
    const decisions = { [d.promptId]: d };
    expect(deriveMoveHoldDecider({ decisions, state: STATE, moverId: "lrb", viewer: { slot: "brin" } })).toEqual({ deciderName: "Goliath", why: "holds your move for Covering Fire" });
    expect(deriveMoveHoldDecider({ decisions, state: STATE, moverId: "lrb", viewer: { slot: "kit" } })?.why).toBe("holds Little Red Bus's move for Covering Fire");
  });

  test("an authored movement reaction reads 'may react to the move'", () => {
    const d = checkpoint(AUTHORED_MOVE_REACTION_ID, "goliath", "lrb");
    expect(deriveMoveHoldDecider({ decisions: { [d.promptId]: d }, state: STATE, moverId: "lrb", viewer: "mover" })).toEqual({ deciderName: "Goliath", why: "may react to the move" });
  });

  test("the newest halt wins (the re-halt on the next watcher)", () => {
    const a = checkpoint(OVERWATCH_CHECKPOINT_ID, "ronin", "lrb");
    const b = checkpoint(OVERWATCH_CHECKPOINT_ID, "goliath", "lrb");
    expect(deriveMoveHoldDecider({ decisions: { [a.promptId]: a, [b.promptId]: b }, state: STATE, moverId: "lrb", viewer: "mover" })?.deciderName).toBe("Goliath");
  });

  test("ignores other movers' halts and non-checkpoint decisions", () => {
    const other = checkpoint(OVERWATCH_CHECKPOINT_ID, "ronin", "goliath");
    const brace: GameDecisionMessage = { type: "game_decision", promptId: "brace:lrb", who: "lrb", kind: "Brace?", options: [], names: {}, source: "ronin" };
    const mine = checkpoint(OVERWATCH_CHECKPOINT_ID, "goliath", "lrb");
    // Witness first: with the matching halt present, it is found past the two distractors.
    expect(deriveMoveHoldDecider({ decisions: { [mine.promptId]: mine, [other.promptId]: other, [brace.promptId]: brace }, state: STATE, moverId: "lrb", viewer: "mover" })?.deciderName).toBe("Goliath");
    expect(deriveMoveHoldDecider({ decisions: { [other.promptId]: other, [brace.promptId]: brace }, state: STATE, moverId: "lrb", viewer: "mover" })).toBeNull();
  });

  test("a decider this client can't see is not named", () => {
    const d = checkpoint(OVERWATCH_CHECKPOINT_ID, "hidden-sniper", "lrb");
    expect(deriveMoveHoldDecider({ decisions: { [d.promptId]: d }, state: STATE, moverId: "lrb", viewer: "mover" })).toBeNull();
  });
});
