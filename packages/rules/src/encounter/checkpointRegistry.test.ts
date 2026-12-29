/**
 * The pure `gatherMoveCheckpoint` gather, proven here with **synthetic consumers injected through
 * the same optional `consumers` param a real consumer uses** (the `gatherReaction`-style injection
 * pattern). This is deliberately a FUNCTION proof
 * of `gatherMoveCheckpoint` itself, decoupled from any one real consumer's eligibility rules;
 * the real members' own eligibility matrices are proven separately (Overwatch's in
 * `overwatchCheckpoint.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects/interpret";
import {
  gatherMoveCheckpoint,
  moveCheckpointPromptId,
  isMoveCheckpointPromptId,
  moveCheckpointWatcherId,
  MOVE_CHECKPOINT_CONSUMERS,
  type MoveCheckpointConsumer,
  type MoveCheckpointContext,
  type MoveCheckpointOffer,
} from "./checkpointRegistry";

const DECLINE = "decline";
const TAKE = "take";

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

/** Build an encounter with `ids` added (and thus ordered) in the given order, mover activated. */
function encounterWith(ids: string[], mover: string): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const id of ids) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech(id) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: mover })).state;
}

const HERE: Cell = { grid: "square", x: 0, y: 0 };
const THERE: Cell = { grid: "square", x: 5, y: 5 };

/** A synthetic checkpoint consumer offering ONE offer per watcher id in `watcherIds`, unconditionally eligible. */
function syntheticConsumer(consumerId: string, watcherIds: string[]): MoveCheckpointConsumer {
  return {
    id: consumerId,
    compile: (_ctx: MoveCheckpointContext): MoveCheckpointOffer[] =>
      watcherIds.map((watcherId) => ({
        id: `${consumerId}:${watcherId}`,
        watcherId,
        who: () => watcherId,
        promptId: () => moveCheckpointPromptId(consumerId, watcherId),
        prompt: () => `${watcherId}: react to the declared move?`,
        options: [
          { id: TAKE, label: "Take it" },
          { id: DECLINE, label: "Decline" },
        ],
      })),
  };
}

function ctx(over: Partial<MoveCheckpointContext>): MoveCheckpointContext {
  const state = over.state ?? encounterWith(["mover", "watcher"], "mover");
  return {
    state,
    declaredMove: { moverId: "mover", from: HERE, to: THERE },
    choices: undefined,
    interactive: false,
    dice: scriptedDiceSource([]),
    ...over,
  };
}

describe("gatherMoveCheckpoint — the movement checkpoint registry (haltable-movement Phase 2)", () => {
  test("MOVE_CHECKPOINT_CONSUMERS carries exactly the Overwatch, authored-move-reaction and interrupt consumers in production (reaction-interrupt-window Phase 1, third-party-reaction-offer Phase 2, npc-gaps 2.1)", () => {
    expect(MOVE_CHECKPOINT_CONSUMERS.map((c) => c.id)).toEqual(["overwatch", "authored_move_reaction", "interrupt"]);
  });

  test("no eligible watcher (a same-side, unplaced pair) never halts — production's silent pass-through, unchanged for the common case", () => {
    expect(() => gatherMoveCheckpoint(ctx({ interactive: true }))).not.toThrow();
  });

  test("a single eligible, unanswered, interactive offer halts with NeedsDecisionSignal carrying who/promptId/options", () => {
    const consumers = [syntheticConsumer("overwatch", ["watcher"])];
    let signal: NeedsDecisionSignal | undefined;
    try {
      gatherMoveCheckpoint(ctx({ interactive: true }), consumers);
    } catch (err) {
      if (err instanceof NeedsDecisionSignal) signal = err;
      else throw err;
    }
    expect(signal).toBeDefined();
    expect(signal!.who).toBe("watcher");
    expect(signal!.promptId).toBe(moveCheckpointPromptId("overwatch", "watcher"));
    expect(signal!.options.map((o) => o.id)).toEqual([TAKE, DECLINE]);
  });

  test("non-interactive with no recorded answer defaults to decline (the deterministic replay/pass-through default)", () => {
    const consumers = [syntheticConsumer("overwatch", ["watcher"])];
    expect(() => gatherMoveCheckpoint(ctx({ interactive: false }), consumers)).not.toThrow();
  });

  test("a recorded DECLINE answer is honored — the gather clears without re-raising", () => {
    const consumers = [syntheticConsumer("overwatch", ["watcher"])];
    const choices = { [moveCheckpointPromptId("overwatch", "watcher")]: DECLINE };
    expect(() => gatherMoveCheckpoint(ctx({ interactive: true, choices }), consumers)).not.toThrow();
  });

  test("a recorded TAKE answer is honored just as deterministically — the gather clears (the sibling attack's consequences live off this gather entirely)", () => {
    const consumers = [syntheticConsumer("overwatch", ["watcher"])];
    const choices = { [moveCheckpointPromptId("overwatch", "watcher")]: TAKE };
    expect(() => gatherMoveCheckpoint(ctx({ interactive: true, choices }), consumers)).not.toThrow();
  });

  test("an answer with an option id the offer doesn't list is NOT honored — still halts", () => {
    const consumers = [syntheticConsumer("overwatch", ["watcher"])];
    const choices = { [moveCheckpointPromptId("overwatch", "watcher")]: "bogus" };
    expect(() => gatherMoveCheckpoint(ctx({ interactive: true, choices }), consumers)).toThrow(NeedsDecisionSignal);
  });

  test("outside sequenced combat (turn.phase !== 'acting') the gather never halts — mirrors gatherReaction's own gate", () => {
    const consumers = [syntheticConsumer("overwatch", ["watcher"])];
    const idleState = emptyEncounter("enc", "Arena");
    const s1 = unwrap(applyEncounter(idleState, { type: "add_combatant", actorId: "gm", combatant: mech("mover") })).state;
    const s2 = unwrap(applyEncounter(s1, { type: "add_combatant", actorId: "gm", combatant: mech("watcher") })).state;
    expect(s2.activation.turn.phase).not.toBe("acting");
    expect(() => gatherMoveCheckpoint(ctx({ state: s2, interactive: true }), consumers)).not.toThrow();
  });

  describe("one-prompt-at-a-time + deterministic multi-watcher ordering (initiative order, then id)", () => {
    test("two eligible unanswered watchers: the gather halts on the FIRST in initiative order, never reaching the second", () => {
      // add_combatant order is initiative order (`state.order`): mover, then alpha, then beta.
      const state = encounterWith(["mover", "alpha", "beta"], "mover");
      const consumers = [syntheticConsumer("overwatch", ["beta", "alpha"])]; // compiled out of initiative order
      let signal: NeedsDecisionSignal | undefined;
      try {
        gatherMoveCheckpoint(ctx({ state, interactive: true }), consumers);
      } catch (err) {
        if (err instanceof NeedsDecisionSignal) signal = err;
        else throw err;
      }
      // alpha precedes beta in `state.order`, so alpha's offer is consulted first regardless of
      // the consumer's own compile-time enumeration order.
      expect(signal!.who).toBe("alpha");
    });

    test("answering the first watcher (in initiative order) advances the halt to the second — never both at once", () => {
      const state = encounterWith(["mover", "alpha", "beta"], "mover");
      const consumers = [syntheticConsumer("overwatch", ["beta", "alpha"])];
      const choices = { [moveCheckpointPromptId("overwatch", "alpha")]: DECLINE };
      let signal: NeedsDecisionSignal | undefined;
      try {
        gatherMoveCheckpoint(ctx({ state, interactive: true, choices }), consumers);
      } catch (err) {
        if (err instanceof NeedsDecisionSignal) signal = err;
        else throw err;
      }
      expect(signal!.who).toBe("beta");
    });

    test("both watchers answered: the gather clears fully", () => {
      const state = encounterWith(["mover", "alpha", "beta"], "mover");
      const consumers = [syntheticConsumer("overwatch", ["beta", "alpha"])];
      const choices = {
        [moveCheckpointPromptId("overwatch", "alpha")]: DECLINE,
        [moveCheckpointPromptId("overwatch", "beta")]: TAKE,
      };
      expect(() => gatherMoveCheckpoint(ctx({ state, interactive: true, choices }), consumers)).not.toThrow();
    });

    test("a watcher off state.order (defensive) sorts last, after every on-order watcher", () => {
      const state = encounterWith(["mover", "alpha"], "mover");
      // "ghost" is never added to the encounter — it can't be resolved off `state.order`.
      const consumers = [syntheticConsumer("overwatch", ["ghost", "alpha"])];
      let signal: NeedsDecisionSignal | undefined;
      try {
        gatherMoveCheckpoint(ctx({ state, interactive: true }), consumers);
      } catch (err) {
        if (err instanceof NeedsDecisionSignal) signal = err;
        else throw err;
      }
      expect(signal!.who).toBe("alpha");
    });

    test("two consumer TYPES on the SAME watcher tiebreak by offer id (deterministic, not consumer-registration order)", () => {
      const state = encounterWith(["mover", "watcher"], "mover");
      const consumers = [syntheticConsumer("zzz-consumer", ["watcher"]), syntheticConsumer("aaa-consumer", ["watcher"])];
      let signal: NeedsDecisionSignal | undefined;
      try {
        gatherMoveCheckpoint(ctx({ state, interactive: true }), consumers);
      } catch (err) {
        if (err instanceof NeedsDecisionSignal) signal = err;
        else throw err;
      }
      // "aaa-consumer:watcher" < "zzz-consumer:watcher" lexicographically — the tiebreak fires
      // since both offers share the same watcherId (so initiative alone can't order them).
      expect(signal!.promptId).toBe(moveCheckpointPromptId("aaa-consumer", "watcher"));
    });
  });

  describe("replay determinism", () => {
    test("re-gathering from scratch against the SAME (state, choices) always halts on the same prompt", () => {
      const state = encounterWith(["mover", "alpha", "beta"], "mover");
      const consumers = [syntheticConsumer("overwatch", ["beta", "alpha"])];
      const choices = { [moveCheckpointPromptId("overwatch", "alpha")]: DECLINE };
      const runOnce = (): string | undefined => {
        try {
          gatherMoveCheckpoint(ctx({ state, interactive: true, choices }), consumers);
          return undefined;
        } catch (err) {
          if (err instanceof NeedsDecisionSignal) return err.promptId;
          throw err;
        }
      };
      const first = runOnce();
      const second = runOnce();
      const third = runOnce();
      expect(first).toBe(moveCheckpointPromptId("overwatch", "beta"));
      expect(first).toBe(second);
      expect(second).toBe(third);
    });

    test("a fully-answered gather replays clear every time (non-interactive, mirrors a completed replay)", () => {
      const state = encounterWith(["mover", "alpha", "beta"], "mover");
      const consumers = [syntheticConsumer("overwatch", ["beta", "alpha"])];
      const choices = {
        [moveCheckpointPromptId("overwatch", "alpha")]: DECLINE,
        [moveCheckpointPromptId("overwatch", "beta")]: TAKE,
      };
      for (let i = 0; i < 3; i++) {
        expect(() => gatherMoveCheckpoint(ctx({ state, interactive: false, choices }), consumers)).not.toThrow();
      }
    });
  });
});

describe("isMoveCheckpointPromptId / moveCheckpointWatcherId — the cross-actor attribution seam", () => {
  test("recognizes a well-formed checkpoint prompt id and extracts the watcher", () => {
    const key = moveCheckpointPromptId("overwatch", "watcher-7");
    expect(isMoveCheckpointPromptId(key)).toBe(true);
    expect(moveCheckpointWatcherId(key)).toBe("watcher-7");
  });

  test("does NOT recognize an ordinary same-actor choice key (no shared namespace prefix)", () => {
    expect(isMoveCheckpointPromptId("some_other_prompt:x")).toBe(false);
    expect(moveCheckpointWatcherId("some_other_prompt:x")).toBeUndefined();
  });

  test("does NOT recognize a reaction-registry prompt id (brace:<id>) — distinct namespaces", () => {
    expect(isMoveCheckpointPromptId("brace:B")).toBe(false);
  });
});
