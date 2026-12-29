import { describe, expect, test } from "bun:test";
import type { ChatFeedEntry, FeedEntry, RollFeedEntry } from "@lancer-vtt/shared";
import { selectFreshRolls } from "./feedFreshness";

// The trap: "a die roll replays on page reload". These cases prove the freshness split against a
// caller-supplied high-water mark rather than anything observed at component mount (mirrors
// GameSession.feedBaselineTs, seeded from the game_welcome backfill).

function roll(id: string, ts: number): RollFeedEntry {
  return {
    id,
    authorSlotId: "p1",
    ts,
    kind: "roll",
    notation: "1d6",
    groups: [{ sides: 6, draws: [4], kept: [true], sign: 1 }],
    total: 4,
  };
}

function chat(id: string, ts: number): ChatFeedEntry {
  return { id, authorSlotId: "p1", ts, kind: "chat", text: "hi" };
}

describe("selectFreshRolls", () => {
  test("(a) reload with history incl. a recent roll: backfill baseline covers it -> zero throws", () => {
    // The welcome backfill itself, judged against the baseline it seeded (its own max ts) — the
    // reload case: the historical roll must NOT be thrown.
    const feed: FeedEntry[] = [chat("c1", 100), roll("r1", 500)];
    const highWater = 500; // GameSession.feedBaselineTs seeded from this same backfill's max ts
    const { rolls, nextHighWater } = selectFreshRolls(feed, highWater);
    expect(rolls).toEqual([]);
    expect(nextHighWater).toBe(500);
  });

  test("(b) then a genuine live /roll -> one throw", () => {
    // Continuing from (a): a new chat_appended roll lands with ts past the high-water mark.
    const highWaterAfterBackfill = 500;
    const feedWithLiveRoll: FeedEntry[] = [chat("c1", 100), roll("r1", 500), roll("r2", 600)];
    const { rolls, nextHighWater } = selectFreshRolls(feedWithLiveRoll, highWaterAfterBackfill);
    expect(rolls.map((r) => r.id)).toEqual(["r2"]);
    expect(nextHighWater).toBe(600);
  });

  test("(c) fresh empty game: baseline 0 -> first live roll (ts>0) -> one throw", () => {
    const emptyBackfillHighWater = 0;
    const { rolls: backfillRolls, nextHighWater: afterBackfill } = selectFreshRolls([], emptyBackfillHighWater);
    expect(backfillRolls).toEqual([]);
    expect(afterBackfill).toBe(0);

    const feedWithFirstLiveRoll: FeedEntry[] = [roll("r1", 50)];
    const { rolls, nextHighWater } = selectFreshRolls(feedWithFirstLiveRoll, afterBackfill);
    expect(rolls.map((r) => r.id)).toEqual(["r1"]);
    expect(nextHighWater).toBe(50);
  });

  test("(d) ws reconnect mid-session re-delivering the tail -> zero throws (baseline re-raised)", () => {
    // After (b), highWater sits at 600. A reconnect re-seeds a fresh welcome backfill containing
    // the SAME already-seen entries (same ts's) — the re-delivered tail must not replay.
    const highWaterBeforeReconnect = 600;
    const redeliveredTail: FeedEntry[] = [chat("c1", 100), roll("r1", 500), roll("r2", 600)];
    const reconnectBaseline = redeliveredTail.reduce((max, e) => Math.max(max, e.ts), 0);
    const raisedHighWater = Math.max(highWaterBeforeReconnect, reconnectBaseline); // the component's sync effect
    expect(raisedHighWater).toBe(600);

    const { rolls, nextHighWater } = selectFreshRolls(redeliveredTail, raisedHighWater);
    expect(rolls).toEqual([]);
    expect(nextHighWater).toBe(600);
  });

  test("(e) a re-render with unchanged feed -> no re-throw (dedup via the raised high-water mark)", () => {
    const feed: FeedEntry[] = [roll("r1", 500), roll("r2", 600)];
    const first = selectFreshRolls(feed, 0);
    expect(first.rolls.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(first.nextHighWater).toBe(600);

    // A second pass over the SAME feed (e.g. an unrelated re-render) must not re-throw either roll.
    const second = selectFreshRolls(feed, first.nextHighWater);
    expect(second.rolls).toEqual([]);
    expect(second.nextHighWater).toBe(600);
  });

  test("non-roll entries never throw but still raise the high-water mark", () => {
    const feed: FeedEntry[] = [chat("c1", 700)];
    const { rolls, nextHighWater } = selectFreshRolls(feed, 500);
    expect(rolls).toEqual([]);
    expect(nextHighWater).toBe(700);
  });

  test("a roll exactly at the high-water mark is already-seen, not fresh (strict >)", () => {
    const feed: FeedEntry[] = [roll("r1", 500)];
    const { rolls, nextHighWater } = selectFreshRolls(feed, 500);
    expect(rolls).toEqual([]);
    expect(nextHighWater).toBe(500);
  });

  test("an empty feed is a no-op regardless of high-water mark", () => {
    expect(selectFreshRolls([], 42)).toEqual({ rolls: [], nextHighWater: 42 });
  });
});
