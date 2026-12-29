/**
 * {@link compileMoveCheckpointOffers}: the sorted offer list `gatherMoveCheckpoint` consults
 * (`projects/off-turn-planning.md` 1.2). Pinned against the gather itself: the list's order is the
 * order the gather halts in.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects/interpret";
import {
  compileMoveCheckpointOffers,
  gatherMoveCheckpoint,
  moveCheckpointPromptId,
  type MoveCheckpointConsumer,
  type MoveCheckpointContext,
} from "./checkpointRegistry";

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function encounterWith(ids: string[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const id of ids) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech(id) })).state;
  return s;
}

const activate = (s: EncounterState, id: string) =>
  unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: id })).state;

const HERE: Cell = { grid: "square", x: 0, y: 0 };
const THERE: Cell = { grid: "square", x: 5, y: 5 };

function consumer(consumerId: string, watcherIds: string[]): MoveCheckpointConsumer {
  return {
    id: consumerId,
    compile: () =>
      watcherIds.map((watcherId) => ({
        id: `${consumerId}:${watcherId}`,
        watcherId,
        who: () => watcherId,
        promptId: () => moveCheckpointPromptId(consumerId, watcherId),
        prompt: () => `${watcherId}: react?`,
        options: [
          { id: "take", label: "Take" },
          { id: "decline", label: "Decline" },
        ],
      })),
  };
}

function ctx(state: EncounterState, choices?: Record<string, string>): MoveCheckpointContext {
  return { state, declaredMove: { moverId: "mover", from: HERE, to: THERE }, choices, interactive: true, dice: scriptedDiceSource([]) };
}

/** Drive the gather interactively, answering each halt, and collect the halts' `who` in order. */
function haltOrder(state: EncounterState, consumers: MoveCheckpointConsumer[]): string[] {
  const choices: Record<string, string> = {};
  const who: string[] = [];
  for (;;) {
    try {
      gatherMoveCheckpoint(ctx(state, choices), consumers);
      return who;
    } catch (e) {
      if (!(e instanceof NeedsDecisionSignal)) throw e;
      who.push(String(e.who));
      choices[e.promptId] = "decline";
    }
  }
}

describe("compileMoveCheckpointOffers", () => {
  const consumers = [consumer("b", ["w3", "w1"]), consumer("a", ["w2"])];

  test("sorts every consumer's offers by initiative, and the gather halts in exactly that order", () => {
    const state = activate(encounterWith(["mover", "w1", "w2", "w3"]), "mover");
    const offers = compileMoveCheckpointOffers(ctx(state), consumers);
    expect(offers.map((o) => o.watcherId)).toEqual(["w1", "w2", "w3"]);
    expect(haltOrder(state, consumers)).toEqual(offers.map((o) => o.who(ctx(state))));
  });

  test("is empty outside the acting phase", () => {
    const state = encounterWith(["mover", "w1", "w2", "w3"]);
    expect(compileMoveCheckpointOffers(ctx(state), consumers)).toEqual([]);
  });
});
