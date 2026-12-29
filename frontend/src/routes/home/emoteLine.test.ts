/**
 * `emoteLine`/`emoteLineParts` — the pure composition of an emote's display line, over a REAL
 * `EmoteFeedEntry` shape (mirrors `commsFilter.test.ts`'s "no stubs" convention).
 *
 * `toContain` is banned here on purpose: every assertion pins a byte-exact string — either a part,
 * or the full composed line — never a substring match that would tolerate the composition silently
 * drifting.
 */
import { describe, expect, test } from "bun:test";
import type { EmoteFeedEntry } from "@lancer-vtt/shared";
import { emoteLine, emoteLineParts } from "./emoteLine";

const base: Omit<EmoteFeedEntry, "target"> = {
  id: "e1",
  authorSlotId: "slot-a",
  ts: 1,
  kind: "emote",
  emote: "kiss",
};

describe("emoteLine (the full composed string)", () => {
  test("with a target: '<name> kissed <target> 💋'", () => {
    const entry: EmoteFeedEntry = { ...base, target: "Sam" };
    expect(emoteLine(entry, "Ben")).toBe("Ben kissed Sam 💋");
  });

  test("with no target: '<name> blew a kiss 💋'", () => {
    const entry: EmoteFeedEntry = { ...base };
    expect(emoteLine(entry, "Ben")).toBe("Ben blew a kiss 💋");
  });
});

describe("emoteLineParts (the span-split boundary)", () => {
  test("with a target: text is 'Ben kissed Sam ', emoji is '💋'", () => {
    const entry: EmoteFeedEntry = { ...base, target: "Sam" };
    const parts = emoteLineParts(entry, "Ben");
    expect(parts.text).toBe("Ben kissed Sam ");
    expect(parts.emoji).toBe("💋");
    // The split must recombine to the exact same string emoteLine() pins above — the two
    // functions describe one composition, not two independently-drifting ones.
    expect(`${parts.text}${parts.emoji}`).toBe("Ben kissed Sam 💋");
  });

  test("with no target: text is 'Ben blew a kiss ', emoji is '💋'", () => {
    const entry: EmoteFeedEntry = { ...base };
    const parts = emoteLineParts(entry, "Ben");
    expect(parts.text).toBe("Ben blew a kiss ");
    expect(parts.emoji).toBe("💋");
    expect(`${parts.text}${parts.emoji}`).toBe("Ben blew a kiss 💋");
  });
});
