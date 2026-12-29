/** The Director's SCENE card copy: narrative, a live fight, an ended one, and one still loading. */
import { describe, expect, test } from "bun:test";
import { sceneCard, wearUncommitted } from "./sceneStatus";

const FIGHT = { kind: "encounter", encounterId: "lz" } as const;

describe("sceneCard", () => {
  test("a narrative table shows no board and is simply on the table", () => {
    expect(sceneCard({ scene: { kind: "narrative" }, name: "Narrative", fight: null })).toEqual({
      kind: "NARRATIVE SCENE",
      name: "Narrative",
      detail: "No board on screen",
      state: "ON THE TABLE",
      line: "Narrative",
      isCombat: false,
    });
  });

  test("a live fight reads its round and who is still standing on each side", () => {
    const card = sceneCard({ scene: FIGHT, name: "landing-zone", fight: { round: 2, lancers: 3, hostiles: 1, over: false } });
    expect(card.detail).toBe("ROUND 2 · 3 LANCERS VS 1 HOSTILE");
    expect(card.state).toBe("LIVE");
    expect(card.line).toBe("landing-zone · combat live");
  });

  test("an ended fight says so ahead of the tally", () => {
    const card = sceneCard({ scene: FIGHT, name: "landing-zone", fight: { round: 4, lancers: 1, hostiles: 0, over: true } });
    expect(card.detail).toBe("COMBAT OVER · ROUND 4 · 1 LANCER VS 0 HOSTILES");
    expect(card.state).toBe("OVER");
    expect(card.line).toBe("landing-zone · combat over");
  });

  test("a fight still loading is live and linking", () => {
    const card = sceneCard({ scene: FIGHT, name: "landing-zone", fight: null });
    expect(card.detail).toBe("LINKING…");
    expect(card.state).toBe("LIVE");
  });
});

describe("wearUncommitted", () => {
  const ended = { id: "lz", combatEndedAt: "2026-10-05T00:00:00.000Z" };
  test("an ended fight with no commit recorded owes its wear", () => {
    expect(wearUncommitted({ encounter: ended, roster: {} })).toBe(true);
    expect(wearUncommitted({ encounter: ended, roster: { encounterCommits: { other: "x" } } })).toBe(true);
  });
  test("a committed fight, a live one, or a roster still loading owes nothing", () => {
    expect(wearUncommitted({ encounter: ended, roster: { encounterCommits: { lz: "2026-10-05T01:00:00.000Z" } } })).toBe(false);
    expect(wearUncommitted({ encounter: { id: "lz" }, roster: {} })).toBe(false);
    expect(wearUncommitted({ encounter: ended, roster: null })).toBe(false);
  });
});
