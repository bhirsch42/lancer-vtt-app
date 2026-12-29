/**
 * COMMS.app's and-able feed filter (`commsFilter.ts`) — the derivation, over a mixed feed built
 * from REAL `FeedEntry` shapes (a chat line, a `/roll` card, a system event), not `{ kind }` stubs,
 * so the union's discriminant is exercised the way the live feed exercises it.
 */
import { describe, expect, test } from "bun:test";
import type { ChatFeedEntry, EmoteFeedEntry, FeedEntry, RollFeedEntry, SystemFeedEntry } from "@lancer-vtt/shared";
import {
  DEFAULT_FEED_FILTER,
  FEED_FILTER_KINDS,
  FEED_FILTER_OPTIONS,
  defaultFeedFilter,
  feedFilterBadge,
  feedVisibility,
  isDefaultFeedFilter,
  filterFeed,
  toggleFeedFilter,
} from "./commsFilter";

const chat: ChatFeedEntry = { id: "c1", authorSlotId: "slot-a", ts: 1, kind: "chat", text: "moving up" };
const chat2: ChatFeedEntry = { id: "c2", authorSlotId: "slot-b", ts: 4, kind: "chat", text: "copy" };
const roll: RollFeedEntry = {
  id: "r1",
  authorSlotId: "slot-a",
  ts: 2,
  kind: "roll",
  notation: "1d20+2",
  groups: [{ sides: 20, draws: [14], kept: [true], sign: 1 }],
  total: 16,
};
const system: SystemFeedEntry = {
  id: "s1",
  authorSlotId: "slot-b",
  ts: 3,
  kind: "system",
  event: "join",
  text: "NOMAD linked to OMNINET",
};
const command: SystemFeedEntry = { ...system, id: "s2", event: "command", text: "GM: Placed unit — Nomad" };
const resolution: SystemFeedEntry = {
  ...system,
  id: "s3",
  event: "resolution",
  text: "Nomad attacks Goblin",
  resolution: { id: "r-1", steps: [], names: {} },
};
const rollError: SystemFeedEntry = { ...system, id: "s4", event: "roll_error", text: "Bad roll — `0d6`: dice count must be at least 1" };
const refused: SystemFeedEntry = { ...system, id: "s6", event: "refused", text: "Refused — delete room is GM-only" };
const emote: EmoteFeedEntry = { id: "e1", authorSlotId: "slot-a", ts: 5, kind: "emote", emote: "kiss", target: "Sam" };

/** Interleaved, exactly like the live feed — chat, roll, system, chat. */
const feed: FeedEntry[] = [chat, roll, system, command, resolution, chat2];

const ids = (entries: readonly FeedEntry[]): string[] => entries.map((e) => e.id);
const sel = (...kinds: (typeof FEED_FILTER_KINDS)[number][]) => new Set(kinds);

describe("feed filter selection", () => {
  test("the default is chat + rolls + combat, with the activity log off", () => {
    expect([...defaultFeedFilter()].sort()).toEqual(["chat", "combat", "roll"]);
    expect(defaultFeedFilter().has("activity")).toBe(false);
  });

  test("there is no `all` pseudo-kind — the options are player-facing categories", () => {
    expect(FEED_FILTER_KINDS).toEqual(["chat", "roll", "combat", "activity"]);
  });

  test("every kind has a menu label and a description of what it shows", () => {
    expect(FEED_FILTER_KINDS.map((k) => FEED_FILTER_OPTIONS[k].label)).toEqual(["Messages", "Dice rolls", "Combat results", "Activity log"]);
    for (const k of FEED_FILTER_KINDS) expect(FEED_FILTER_OPTIONS[k].description.length).toBeGreaterThan(0);
  });

  test("each call hands back a fresh set (state is never aliased to the constant)", () => {
    const a = defaultFeedFilter();
    a.add("activity");
    expect([...defaultFeedFilter()].sort()).toEqual(["chat", "combat", "roll"]);
    expect([...DEFAULT_FEED_FILTER]).toEqual(["chat", "roll", "combat"]);
  });
});

describe("toggleFeedFilter", () => {
  test("turns a kind on and off without mutating the previous selection", () => {
    const start = defaultFeedFilter();
    const withActivity = toggleFeedFilter(start, "activity");
    expect([...withActivity].sort()).toEqual(["activity", "chat", "combat", "roll"]);
    expect(start.has("activity")).toBe(false); // the prior state value is untouched

    const backOff = toggleFeedFilter(withActivity, "activity");
    expect([...backOff].sort()).toEqual(["chat", "combat", "roll"]);
  });

  test("the last selected option can be deselected — an empty selection is reachable, not clamped", () => {
    let s = defaultFeedFilter();
    s = toggleFeedFilter(s, "chat");
    s = toggleFeedFilter(s, "roll");
    s = toggleFeedFilter(s, "combat");
    expect(s.size).toBe(0);
  });
});

describe("isDefaultFeedFilter / feedFilterBadge", () => {
  test("the defaults carry no badge, and RESET has nothing to do", () => {
    expect(isDefaultFeedFilter(defaultFeedFilter())).toBe(true);
    expect(feedFilterBadge(defaultFeedFilter())).toBeNull();
  });

  test("turning the activity log on shows everything, which differs from the defaults", () => {
    const all = sel(...FEED_FILTER_KINDS);
    expect(isDefaultFeedFilter(all)).toBe(false);
    expect(feedFilterBadge(all)).toBe("SHOWING ALL");
  });

  test("counts the hidden types, singular and plural", () => {
    expect(feedFilterBadge(sel("chat", "roll", "activity"))).toBe("1 TYPE HIDDEN");
    expect(feedFilterBadge(sel("chat"))).toBe("3 TYPES HIDDEN");
    expect(feedFilterBadge(sel())).toBe("4 TYPES HIDDEN");
  });

  test("same size as the defaults but a different set is still customized", () => {
    const swapped = sel("chat", "roll", "activity");
    expect(isDefaultFeedFilter(swapped)).toBe(false);
  });
});

describe("filterFeed", () => {
  test("the default selection shows chat + rolls + combat, hides activity, and drops presence noise", () => {
    expect(ids(filterFeed(feed, defaultFeedFilter()))).toEqual(["c1", "r1", "s3", "c2"]);
  });

  test("rolls only", () => {
    expect(ids(filterFeed(feed, sel("roll")))).toEqual(["r1"]);
  });

  test("combat only", () => {
    expect(ids(filterFeed(feed, sel("combat")))).toEqual(["s3"]);
  });

  test("chat + activity ORs the two, skipping rolls, combat, and debug presence", () => {
    expect(ids(filterFeed(feed, sel("chat", "activity")))).toEqual(["c1", "s2", "c2"]);
  });

  test("all categories show every player-facing entry in order", () => {
    expect(ids(filterFeed(feed, sel(...FEED_FILTER_KINDS)))).toEqual(["c1", "r1", "s2", "s3", "c2"]);
  });

  test("an empty selection shows nothing, when nothing in the feed is unfilterable", () => {
    expect(filterFeed(feed, sel())).toEqual([]);
  });

  test("feedVisibility categorizes option-scoped entries and hides joins/leaves by name", () => {
    expect(feedVisibility(system)).toBe("hidden"); // event: "join"
    expect(feedVisibility({ ...system, event: "leave" })).toBe("hidden");
    expect(feedVisibility(command)).toBe("activity");
    expect(feedVisibility(resolution)).toBe("combat");
    // A resolved-decision outcome line rides COMBAT RESULTS — it's combat story, not the activity log.
    expect(feedVisibility({ ...system, event: "decision", text: "Little Red Bus · Brace: Decline" })).toBe("combat");
    // An undo/redo line sits beside the combat cards it strikes.
    expect(feedVisibility({ ...system, event: "undo", text: "GM undid: Carapace's Pistol" })).toBe("combat");
    expect(feedVisibility({ ...system, event: "redo", text: "GM redid: Carapace's Pistol" })).toBe("combat");
    expect(feedVisibility(chat)).toBe("chat");
    expect(feedVisibility(roll)).toBe("roll");
  });

  test("a roll_error is 'always' — a private refusal survives filterFeed under the default selection", () => {
    const withError: FeedEntry[] = [...feed, rollError];
    expect(feedVisibility(rollError)).toBe("always");
    expect(ids(filterFeed(withError, defaultFeedFilter()))).toContain(rollError.id);
  });

  test("the discriminating case: with EVERY option off, a roll_error is the only survivor of [chat, roll, roll_error]", () => {
    // This is what distinguishes "unfilterable" from "rides an existing option" — a check against
    // only the default selection would pass either way (roll_error would ride the "roll" option's
    // default-on state) and prove nothing about whether it's actually unfilterable.
    const mixed: FeedEntry[] = [chat, roll, rollError];
    expect(ids(filterFeed(mixed, sel()))).toEqual([rollError.id]);
  });

  test("a refused (GM-only-gate refusal, Phase 2) is 'always' — same treatment as roll_error", () => {
    const withRefusal: FeedEntry[] = [...feed, refused];
    expect(feedVisibility(refused)).toBe("always");
    expect(ids(filterFeed(withRefusal, defaultFeedFilter()))).toContain(refused.id);
  });

  test("the discriminating case: with EVERY option off, a refused is the only survivor of [chat, roll, refused]", () => {
    const mixed: FeedEntry[] = [chat, roll, refused];
    expect(ids(filterFeed(mixed, sel()))).toEqual([refused.id]);
  });

  test("join/leave stay hidden even with every option on", () => {
    const leave: SystemFeedEntry = { ...system, id: "s5", event: "leave", text: "Nomad dropped from OMNINET" };
    const withPresence: FeedEntry[] = [...feed, leave];
    expect(ids(filterFeed(withPresence, sel(...FEED_FILTER_KINDS)))).not.toContain(system.id);
    expect(ids(filterFeed(withPresence, sel(...FEED_FILTER_KINDS)))).not.toContain(leave.id);
  });

  test("an emote (kiss-emote Phase 1) rides MESSAGES", () => {
    expect(feedVisibility(emote)).toBe("chat");
  });

  test("filterFeed INCLUDES an emote under the default filter (the gotcha: the server posts it, the client must not silently drop it)", () => {
    const withEmote: FeedEntry[] = [...feed, emote];
    expect(ids(filterFeed(withEmote, defaultFeedFilter()))).toContain(emote.id);
  });

  test("filterFeed EXCLUDES an emote with CHAT toggled off", () => {
    const withEmote: FeedEntry[] = [...feed, emote];
    const withoutChat = toggleFeedFilter(defaultFeedFilter(), "chat");
    expect(ids(filterFeed(withEmote, withoutChat))).not.toContain(emote.id);
  });

  test("preserves feed order rather than grouping by category", () => {
    expect(ids(filterFeed(feed, sel("chat", "roll")))).toEqual(["c1", "r1", "c2"]);
  });

  test("feed order is preserved with an always-visible entry interleaved among filtered ones", () => {
    const interleaved: FeedEntry[] = [chat, rollError, roll, chat2];
    // Every option off: only the always-visible entry survives, in its original position relative
    // to nothing else — but with chat + roll also selected, order is preserved end-to-end.
    expect(ids(filterFeed(interleaved, sel()))).toEqual([rollError.id]);
    expect(ids(filterFeed(interleaved, sel("chat", "roll")))).toEqual(["c1", rollError.id, "r1", "c2"]);
  });
});
