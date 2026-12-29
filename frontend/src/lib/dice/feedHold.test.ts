/**
 * Which COMMS cards wait for their dice, and — the half that matters more — which never do.
 *
 * A held card that never comes back is a strictly worse bug than the one this project fixes: the
 * spoiler costs a moment of drama, a stuck card costs the player the outcome of their attack. So
 * the release valves are pinned here as first-class cases, not as afterthoughts to the hold.
 */
import { describe, expect, test } from "bun:test";
import { selectFeedHolds } from "./feedHold";
import type { FeedEntry } from "@lancer-vtt/shared";

const BASE = 1000;

function resolutionCard(id: string, ts: number, opts: { resolutionId?: string; rolls?: boolean } = {}): FeedEntry {
  const { resolutionId = `res-${id}`, rolls = true } = opts;
  return {
    kind: "system",
    id,
    authorSlotId: "gm",
    ts,
    event: "resolution",
    text: "combat resolution — attack",
    resolution: {
      id: resolutionId,
      names: {},
      steps: rolls
        ? [{ op: "to_hit", attacker: "A", target: "B", d20: 14, accuracy: 0, bonus: 3, total: 17, vs: "evasion", defense: 10, result: "hit" }]
        : [{ op: "hp_delta", target: "B", delta: -3 }],
    },
  } as unknown as FeedEntry;
}

function rollCard(id: string, ts: number, draws: number[] = [4]): FeedEntry {
  return {
    kind: "roll",
    id,
    authorSlotId: "p1",
    ts,
    notation: "1d6",
    groups: [{ sides: 6, draws, kept: draws.map(() => true), sign: 1 }],
    total: draws.reduce((a, b) => a + b, 0),
  } as unknown as FeedEntry;
}

function chatLine(id: string, ts: number): FeedEntry {
  return { kind: "chat", id, authorSlotId: "p1", ts, text: "nice shot" } as unknown as FeedEntry;
}

describe("selectFeedHolds — what waits", () => {
  test("a live combat-resolution card holds on the SERVER-stamped resolution id, not its own entry id", () => {
    const { holds } = selectFeedHolds([resolutionCard("e1", BASE + 1, { resolutionId: "srv-abc" })], BASE, true);
    expect(holds).toEqual([{ entryId: "e1", throwKey: "srv-abc" }]);
  });

  /**
   * The scope rule in one assertion: only roll outcomes wait. A teammate typing while dice are in
   * the air still appears instantly — the whole feed is deliberately not held.
   */
  test("a chat line never holds, even sandwiched between two cards that do", () => {
    const feed = [resolutionCard("e1", BASE + 1), chatLine("c1", BASE + 2), rollCard("r1", BASE + 3)];
    const { holds } = selectFeedHolds(feed, BASE, true);
    expect(holds.map((h) => h.entryId)).toEqual(["e1", "r1"]);
  });

  /**
   * Ad-hoc `/roll` needs no server correlation field at all: `DiceFeedSubscriber` throws off the
   * feed entry, so the card and the dice are literally the same entry and its id is already the key.
   */
  test("an ad-hoc /roll card holds on its own entry id", () => {
    const { holds } = selectFeedHolds([rollCard("r1", BASE + 1)], BASE, true);
    expect(holds).toEqual([{ entryId: "r1", throwKey: "r1" }]);
  });

  test("a barrage's two cards hold independently, each on its own resolution", () => {
    const feed = [resolutionCard("e1", BASE + 1, { resolutionId: "srv-1" }), resolutionCard("e2", BASE + 2, { resolutionId: "srv-2" })];
    expect(selectFeedHolds(feed, BASE, true).holds).toEqual([
      { entryId: "e1", throwKey: "srv-1" },
      { entryId: "e2", throwKey: "srv-2" },
    ]);
  });
});

describe("selectFeedHolds — the release valves", () => {
  /**
   * Valve 1, and the bug class it belongs to. `feedBaselineTs`/`selectFreshRolls` exists because
   * the welcome backfill lands ASYNCHRONOUSLY after mount, so anything that seeds its baseline
   * from its own first observation sees `[]`, records nothing, and then reads the whole tail as
   * new. Here that would hold every result card in the scrollback on every single page load.
   */
  test("backfill and scrollback render immediately — nothing at or below the high-water mark holds", () => {
    const feed = [resolutionCard("old1", BASE - 10), rollCard("old2", BASE), resolutionCard("new", BASE + 1)];
    expect(selectFeedHolds(feed, BASE, true).holds.map((h) => h.entryId)).toEqual(["new"]);
  });

  test("the high-water mark only ever rises, so a reconnect re-delivering the tail holds nothing", () => {
    const feed = [resolutionCard("e1", BASE + 5)];
    const first = selectFeedHolds(feed, BASE, true);
    expect(first.holds).toHaveLength(1);
    expect(first.nextHighWater).toBe(BASE + 5);
    // The same tail arrives again after a reconnect, now judged against the raised mark.
    expect(selectFeedHolds(feed, first.nextHighWater, true).holds).toEqual([]);
  });

  /** Valve 2: a resolution that rolled no dice (a pure move / status application) has nothing to wait for. */
  test("a resolution that rolled no dice renders with no delay", () => {
    expect(selectFeedHolds([resolutionCard("e1", BASE + 1, { rolls: false })], BASE, true).holds).toEqual([]);
  });

  /**
   * Valve 2, the other shape, and the one that would otherwise be invisible: COMBAT.app is the only
   * thing that throws resolution dice. With the board closed no throw is coming, while COMMS.app is
   * still showing the card — so without this the whole feed would run 2.5s behind whenever someone
   * had the board shut.
   */
  test("with COMBAT.app closed, a resolution card renders immediately — no throw is coming", () => {
    expect(selectFeedHolds([resolutionCard("e1", BASE + 1)], BASE, false).holds).toEqual([]);
  });

  /** …but `/roll` is thrown by a peer of COMMS.app itself, so it still holds with the board closed. */
  test("an ad-hoc /roll still holds with COMBAT.app closed — its thrower is mounted beside COMMS", () => {
    expect(selectFeedHolds([rollCard("r1", BASE + 1)], BASE, false).holds.map((h) => h.entryId)).toEqual(["r1"]);
  });

  test("a /roll whose groups produced no drawable dice doesn't hold", () => {
    expect(selectFeedHolds([rollCard("r1", BASE + 1, [])], BASE, true).holds).toEqual([]);
  });

  test("a system entry that isn't a resolution (a join line) never holds", () => {
    const join = { kind: "system", id: "s1", authorSlotId: "gm", ts: BASE + 1, event: "join", text: "NOMAD linked" } as unknown as FeedEntry;
    expect(selectFeedHolds([join], BASE, true).holds).toEqual([]);
  });
});
