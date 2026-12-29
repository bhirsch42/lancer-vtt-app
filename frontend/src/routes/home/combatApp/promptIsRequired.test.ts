/**
 * `promptIsRequired` (`decisions/0189` point 6): a prompt the table waits on takes no Esc. The
 * decider decides, not the answer kind, so each direction pick below lands on the side its decider
 * puts it: Ace's on-miss Acrobatics (the defender moves, the attacker's resolution waits) is
 * required; Hunter's Lunge's magnitude and an attacker-chosen push pause only the viewer's own action.
 */
import { describe, expect, test } from "bun:test";
import { moveCheckpointPromptId, moveTowardPromptId, OVERWATCH_CHECKPOINT_CONSUMER, reactionPromptId } from "@lancer-vtt/rules";
import type { EncounterIntent, RequestAttack, RequestMove } from "@lancer-vtt/shared";
import { promptIsRequired } from "./predicates";

const attack = (attacker: string): RequestAttack => ({ type: "request_attack", attacker, target: { kind: "unit", id: "defender" }, accuracy: 0 });
const move = (mover: string): RequestMove => ({ type: "request_move", combatantId: mover, to: { grid: "square", x: 3, y: 3 } });
const prompt = (who: string, promptId: string, intent: EncounterIntent) => ({ who, promptId, intent });

describe("promptIsRequired", () => {
  test("Brace: the defender decides on the attacker's resolution: required", () => {
    expect(promptIsRequired(prompt("defender", reactionPromptId("brace", "defender"), attack("attacker")))).toBe(true);
  });

  test("an Overwatch checkpoint offer: the watcher decides on the mover's move: required", () => {
    const id = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_CONSUMER.id, "watcher");
    expect(promptIsRequired(prompt("watcher", id, move("mover")))).toBe(true);
  });

  test("a checkpoint offer is required even if its decider were the mover (its ✕ is a server decline)", () => {
    const id = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_CONSUMER.id, "mover");
    expect(promptIsRequired(prompt("mover", id, move("mover")))).toBe(true);
  });

  test("a same-actor choose on the viewer's own attack (an ammo pick): dismissible", () => {
    expect(promptIsRequired(prompt("attacker", "ammo", attack("attacker")))).toBe(false);
  });

  test("Ace's on-miss Acrobatics: the defender picks where it moves, on the attacker's resolution: required", () => {
    expect(promptIsRequired(prompt("defender", moveTowardPromptId("defender"), attack("attacker")))).toBe(true);
  });

  test("Hunter's Lunge's magnitude: the attacker moves itself: dismissible", () => {
    expect(promptIsRequired(prompt("attacker", moveTowardPromptId("attacker"), attack("attacker")))).toBe(false);
  });

  test("a forced_move push toward a chosen cell, chosen by the attacker (the default chooser): dismissible", () => {
    expect(promptIsRequired(prompt("attacker", moveTowardPromptId("defender"), attack("attacker")))).toBe(false);
  });
});
