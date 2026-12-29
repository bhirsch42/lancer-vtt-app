import { describe, expect, test } from "bun:test";
import { type GameDecisionMessage, type PromptRequest } from "@lancer-vtt/shared";
import { PendingDecisionLedger, type PendingDecisionEntry } from "./pendingDecisionLedger";

const entry = (fold?: string): PendingDecisionEntry => ({
  target: "all",
  decider: "bmech",
  turn: "0:acting",
  meta: { prompt: "brace", deciderName: "bmech", options: [] },
  request: {} as PromptRequest,
  card: { promptId: "brace:bmech" } as Omit<GameDecisionMessage, "type">,
  ...(fold !== undefined ? { fold } : {}),
});

describe("PendingDecisionLedger.record", () => {
  test("a re-raise of the same promptId without a fold clears the earlier raise's fold (rv2-ledger-fold-reraise)", () => {
    const ledger = new PendingDecisionLedger();
    ledger.record("brace:bmech", entry("foe"));
    expect(ledger.foldFor("brace:bmech")).toBe("foe");
    ledger.record("brace:bmech", entry());
    expect(ledger.foldFor("brace:bmech")).toBeUndefined();
    expect(ledger.resolve("brace:bmech").fold).toBeUndefined();
  });

  test("a re-raise with a fold replaces the earlier one", () => {
    const ledger = new PendingDecisionLedger();
    ledger.record("brace:bmech", entry("foe"));
    ledger.record("brace:bmech", entry("other"));
    expect(ledger.foldFor("brace:bmech")).toBe("other");
  });
});

describe("PendingDecisionLedger.cardsFor", () => {
  test("a card re-offers only to a slot its original target reached, and not after teardown", () => {
    const ledger = new PendingDecisionLedger();
    ledger.record("brace:a", { ...entry(), card: { promptId: "brace:a" } as Omit<GameDecisionMessage, "type"> });
    ledger.record("brace:b", { ...entry(), target: { slotIds: ["gm", "alice"] }, card: { promptId: "brace:b" } as Omit<GameDecisionMessage, "type"> });
    expect(ledger.cardsFor("alice").map((c) => c.promptId)).toEqual(["brace:a", "brace:b"]);
    expect(ledger.cardsFor("bob").map((c) => c.promptId)).toEqual(["brace:a"]); // fogged card stays narrowed
    ledger.resolve("brace:a");
    expect(ledger.cardsFor("bob")).toEqual([]);
  });
});
