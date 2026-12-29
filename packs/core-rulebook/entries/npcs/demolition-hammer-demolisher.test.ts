/**
 * Entry test — `npcf_demolition_hammer_demolisher` (Demolisher, Superheavy Melee): "[rules text omitted]
 *  turn." A real Demolisher
 * swings at an adjacent mech (Hull +0) against its Save Target.
 */
import { describe, expect, test } from "bun:test";
import type { SaveStep } from "@lancer-vtt/domain";
import { statusCleanupSteps, verifyEntryCarrier } from "@lancer-vtt/rules";
import { arena, fire, npcWith, overlayOf, statusesOf, victim } from "../_helpers/npc-on-hit";

const ID = "npcf_demolition_hammer_demolisher";
const overlay = overlayOf(ID);

describe(`${ID}: a hit forces a Hull save, Stunned until the end of the target's next turn on a fail`, () => {
  const demolisher = npcWith({ classId: "npcc_demolisher" });
  const state = arena(demolisher, victim({ x: 1, y: 0 }));

  test("the real carrier is the frozen weapon", () => {
    expect(verifyEntryCarrier({ state: arena(demolisher), combatantId: "npc", entryId: ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a failed Hull save lands Stunned, cleared at the end of the TARGET's next turn", () => {
    const shot = fire({ npc: demolisher, featureId: ID, state, overlay, d20: 15, then: [2] });
    expect(shot.resolved.steps.find((s): s is SaveStep => s.op === "save")).toMatchObject({ actor: "tgt", against: "hull", result: "fail" });
    expect(statusesOf(shot.after, "tgt")).toContain("Stunned");
    expect(statusCleanupSteps(shot.after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 1 }).map((s) => (s as { status: string }).status)).toEqual(["Stunned"]);
  });

  test("a passed save lands nothing", () => {
    const shot = fire({ npc: demolisher, featureId: ID, state, overlay, d20: 15, then: [19] });
    expect(statusesOf(shot.after, "tgt")).toEqual([]);
  });

  test("a miss forces no save", () => {
    const shot = fire({ npc: demolisher, featureId: ID, state, overlay, d20: 1 });
    expect(shot.resolved.steps.some((s) => s.op === "save")).toBe(false);
  });
});
