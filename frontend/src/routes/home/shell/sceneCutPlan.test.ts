/** The broadcast cut's decision and card (`sceneCutPlan.ts`). */
import { describe, expect, test } from "bun:test";
import { NARRATIVE_SCENE, encounterScene } from "@lancer-vtt/domain";
import { cutCard, sceneCut } from "./sceneCutPlan";

const names = new Map([["e1", "Landing Zone"]]);
const nameOf = (id: string) => names.get(id);

describe("sceneCut", () => {
  test("the page's first scene plays no cut", () => {
    expect(sceneCut({ prev: undefined, next: encounterScene("e1"), reducedMotion: false })).toBeNull();
    expect(sceneCut({ prev: undefined, next: NARRATIVE_SCENE, reducedMotion: false })).toBeNull();
  });

  test("the same scene again plays no cut", () => {
    expect(sceneCut({ prev: NARRATIVE_SCENE, next: NARRATIVE_SCENE, reducedMotion: false })).toBeNull();
    expect(sceneCut({ prev: encounterScene("e1"), next: encounterScene("e1"), reducedMotion: false })).toBeNull();
  });

  test("any other change cuts: narrative to a fight, a fight to narrative, one fight to another", () => {
    expect(sceneCut({ prev: NARRATIVE_SCENE, next: encounterScene("e1"), reducedMotion: false })).toBe("broadcast");
    expect(sceneCut({ prev: encounterScene("e1"), next: NARRATIVE_SCENE, reducedMotion: false })).toBe("broadcast");
    expect(sceneCut({ prev: encounterScene("e1"), next: encounterScene("e2"), reducedMotion: false })).toBe("broadcast");
  });

  test("a Peek is a change of the shown scene, so it cuts (on the GM's client, the only one it moves)", () => {
    // The table stays on Narrative; the GM's shown scene becomes the peeked fight.
    expect(sceneCut({ prev: NARRATIVE_SCENE, next: encounterScene("e2"), reducedMotion: false })).toBe("broadcast");
  });

  test("reduced motion swaps the broadcast for a plain fade", () => {
    expect(sceneCut({ prev: NARRATIVE_SCENE, next: encounterScene("e1"), reducedMotion: true })).toBe("fade");
    expect(sceneCut({ prev: undefined, next: encounterScene("e1"), reducedMotion: true })).toBeNull();
  });
});

describe("cutCard", () => {
  test("an encounter's card is its upper-cased name, with no world line", () => {
    expect(cutCard({ scene: encounterScene("e1"), nameOf, world: "Aubade" })).toEqual({ title: "LANDING ZONE", world: null });
  });

  test("an unnamed (or not yet named) encounter falls back to its id", () => {
    expect(cutCard({ scene: encounterScene("e9"), nameOf, world: null })).toEqual({ title: "E9", world: null });
  });

  test("Narrative names the pinned world when there is one", () => {
    expect(cutCard({ scene: NARRATIVE_SCENE, nameOf, world: "Aubade" })).toEqual({ title: "NARRATIVE", world: "AUBADE" });
    expect(cutCard({ scene: NARRATIVE_SCENE, nameOf, world: null })).toEqual({ title: "NARRATIVE", world: null });
  });
});
