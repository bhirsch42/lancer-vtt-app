import { describe, expect, test } from "bun:test";
import type { ChatFeedEntry, EmoteFeedEntry, FeedEntry } from "@lancer-vtt/shared";
import { selectFreshEmotes } from "./emoteFreshness";

// The backfill trap: "a reload with an existing kiss in the feed must be silent." These cases
// prove the freshness split against a caller-supplied high-water mark rather than anything
// observed at component mount.

function kiss(id: string, ts: number, target?: string): EmoteFeedEntry {
  return { id, authorSlotId: "p1", ts, kind: "emote", emote: "kiss", target };
}

function chat(id: string, ts: number): ChatFeedEntry {
  return { id, authorSlotId: "p1", ts, kind: "chat", text: "hi" };
}

describe("selectFreshEmotes", () => {
  test("(a) reload with history incl. a recent kiss: backfill baseline covers it -> zero sounds — THE REQUIRED SILENT CASE", () => {
    // The welcome backfill itself, judged against the baseline it seeded (its own max ts) — the
    // reload case: the historical kiss must NOT sound.
    const feed: FeedEntry[] = [chat("c1", 100), kiss("k1", 500, "Sam")];
    const highWater = 500; // GameSession.feedBaselineTs seeded from this same backfill's max ts
    const { emotes, nextHighWater } = selectFreshEmotes(feed, highWater);
    expect(emotes).toEqual([]);
    expect(nextHighWater).toBe(500);
  });

  test("(b) then a genuine live /kiss -> one sound — the POSITIVE WITNESS the silent case above is meaningful against", () => {
    // Continuing from (a): a new chat_appended kiss lands with ts past the high-water mark.
    const highWaterAfterBackfill = 500;
    const feedWithLiveKiss: FeedEntry[] = [chat("c1", 100), kiss("k1", 500, "Sam"), kiss("k2", 600)];
    const { emotes, nextHighWater } = selectFreshEmotes(feedWithLiveKiss, highWaterAfterBackfill);
    expect(emotes.map((e) => e.id)).toEqual(["k2"]);
    expect(nextHighWater).toBe(600);
  });

  test("(c) fresh empty game: baseline 0 -> first live /kiss (ts>0) -> one sound", () => {
    const emptyBackfillHighWater = 0;
    const { emotes: backfillEmotes, nextHighWater: afterBackfill } = selectFreshEmotes([], emptyBackfillHighWater);
    expect(backfillEmotes).toEqual([]);
    expect(afterBackfill).toBe(0);

    const feedWithFirstLiveKiss: FeedEntry[] = [kiss("k1", 50)];
    const { emotes, nextHighWater } = selectFreshEmotes(feedWithFirstLiveKiss, afterBackfill);
    expect(emotes.map((e) => e.id)).toEqual(["k1"]);
    expect(nextHighWater).toBe(50);
  });

  test("(d) ws reconnect mid-session re-delivering the tail -> zero sounds (baseline re-raised)", () => {
    // After (b), highWater sits at 600. A reconnect re-seeds a fresh welcome backfill containing
    // the SAME already-seen entries (same ts's) — the re-delivered tail must not re-sound.
    const highWaterBeforeReconnect = 600;
    const redeliveredTail: FeedEntry[] = [chat("c1", 100), kiss("k1", 500, "Sam"), kiss("k2", 600)];
    const reconnectBaseline = redeliveredTail.reduce((max, e) => Math.max(max, e.ts), 0);
    const raisedHighWater = Math.max(highWaterBeforeReconnect, reconnectBaseline); // the component's sync effect
    expect(raisedHighWater).toBe(600);

    const { emotes, nextHighWater } = selectFreshEmotes(redeliveredTail, raisedHighWater);
    expect(emotes).toEqual([]);
    expect(nextHighWater).toBe(600);
  });

  test("(e) a re-render with unchanged feed -> no re-sound (dedup via the raised high-water mark)", () => {
    const feed: FeedEntry[] = [kiss("k1", 500), kiss("k2", 600)];
    const first = selectFreshEmotes(feed, 0);
    expect(first.emotes.map((e) => e.id)).toEqual(["k1", "k2"]);
    expect(first.nextHighWater).toBe(600);

    // A second pass over the SAME feed (e.g. an unrelated re-render) must not re-sound either kiss.
    const second = selectFreshEmotes(feed, first.nextHighWater);
    expect(second.emotes).toEqual([]);
    expect(second.nextHighWater).toBe(600);
  });

  test("(f) non-emote entries (chat/roll/system) never sound, even when fresh", () => {
    const feed: FeedEntry[] = [chat("c1", 700)];
    const { emotes, nextHighWater } = selectFreshEmotes(feed, 0);
    expect(emotes).toEqual([]);
    // The high-water mark still advances off any entry's ts, emote or not.
    expect(nextHighWater).toBe(700);
  });
});
