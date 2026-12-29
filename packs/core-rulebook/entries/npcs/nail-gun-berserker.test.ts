/**
 * Entry test — `npcf_nail_gun_berserker` (Berserker, optional Main CQB): "[rules text omitted]
 * ." A real
 * Berserker with the Nail Gun picked fires it at a mech (Agility +0) against its Save Target.
 */
import { describe, expect, test } from "bun:test";
import type { SaveStep } from "@lancer-vtt/domain";
import { statusCleanupSteps, verifyEntryCarrier } from "@lancer-vtt/rules";
import { arena, fire, npcWith, overlayOf, statusesOf, victim } from "../_helpers/npc-on-hit";

const ID = "npcf_nail_gun_berserker";
const overlay = overlayOf(ID);

describe(`${ID}: a hit forces an Agility save, Immobilized until the end of the target's next turn on a fail`, () => {
  const berserker = npcWith({ classId: "npcc_berserker", optional: [ID] });
  const state = arena(berserker, victim({ x: 3, y: 0 }));

  test("the real carrier is the frozen weapon", () => {
    expect(verifyEntryCarrier({ state: arena(berserker), combatantId: "npc", entryId: ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a failed Agility save lands Immobilized, cleared at the end of the TARGET's next turn", () => {
    const shot = fire({ npc: berserker, featureId: ID, state, overlay, d20: 12, then: [2] });
    expect(shot.resolved.steps.find((s): s is SaveStep => s.op === "save")).toMatchObject({ actor: "tgt", against: "agility", result: "fail" });
    expect(statusesOf(shot.after, "tgt")).toContain("Immobilized");
    expect(statusCleanupSteps(shot.after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 1 }).map((s) => (s as { status: string }).status)).toEqual(["Immobilized"]);
  });

  test("a passed save lands nothing", () => {
    const shot = fire({ npc: berserker, featureId: ID, state, overlay, d20: 12, then: [19] });
    expect(shot.resolved.steps.find((s): s is SaveStep => s.op === "save")).toMatchObject({ result: "pass" });
    expect(statusesOf(shot.after, "tgt")).toEqual([]);
  });

  test("a miss forces no save", () => {
    const shot = fire({ npc: berserker, featureId: ID, state, overlay, d20: 1 });
    expect(shot.resolved.steps.some((s) => s.op === "save")).toBe(false);
  });
});
