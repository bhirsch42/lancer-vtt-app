/** `armedHoverTarget` (token-command-menu 2c.10): the hovered legal target while an aim is armed. */
import { describe, expect, test } from "bun:test";
import type { ActionDraft } from "./combatInspector";
import { armedHoverTarget } from "./TargetingMode";

const aim = { attackerId: "m", mode: "skirmish", weaponId: "w", profileId: "", accuracy: 0 } as ActionDraft;

describe("armedHoverTarget", () => {
  test("an armed aim over a legal target carries both", () => {
    expect(armedHoverTarget({ aim, hoveredId: "e", legalTargetIds: ["e", "f"] })).toEqual({ aim, targetId: "e" });
  });

  test("nothing without an aim, off any token, or over a unit the aim can't target", () => {
    expect(armedHoverTarget({ aim: null, hoveredId: "e", legalTargetIds: ["e"] })).toBeNull();
    expect(armedHoverTarget({ aim, hoveredId: null, legalTargetIds: ["e"] })).toBeNull();
    expect(armedHoverTarget({ aim, hoveredId: "ally", legalTargetIds: ["e"] })).toBeNull();
    expect(armedHoverTarget({ aim, hoveredId: "e", legalTargetIds: null })).toBeNull();
  });
});
