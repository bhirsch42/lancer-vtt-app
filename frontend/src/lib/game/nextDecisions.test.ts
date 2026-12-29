/**
 * The client's pending-decision map across `/ws/game` messages (`stuck-brace`): a re-welcome clears
 * every card, because the server re-sends the ones still open right after it. Without the clear, a
 * card whose decision died with a restarted server stays up with nothing behind it.
 */
import { describe, expect, test } from "bun:test";
import type { GameDecisionMessage, GameWelcomeMessage } from "@lancer-vtt/shared";
import { nextDecisions } from "./useGameSession";

const brace = (promptId: string): GameDecisionMessage => ({
  type: "game_decision", promptId, who: "beakman", kind: "Brace?", options: [], names: {},
});
const welcome = { type: "game_welcome" } as GameWelcomeMessage;

describe("nextDecisions", () => {
  test("a decision pins, its resolution clears it", () => {
    const pinned = nextDecisions({}, brace("brace:beakman"));
    expect(Object.keys(pinned)).toEqual(["brace:beakman"]);
    expect(nextDecisions(pinned, { type: "game_decision_resolved", promptId: "brace:beakman" })).toEqual({});
  });

  test("a re-welcome clears every card; what the server re-sends after it comes back", () => {
    const before = nextDecisions(nextDecisions({}, brace("brace:beakman")), brace("brace:other"));
    const afterWelcome = nextDecisions(before, welcome);
    expect(afterWelcome).toEqual({});
    expect(Object.keys(nextDecisions(afterWelcome, brace("brace:other")))).toEqual(["brace:other"]);
  });
});
