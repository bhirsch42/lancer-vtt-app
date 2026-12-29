/**
 * Entry test — `npcf_graviton_lance_barricade` (Barricade, Main Cannon): "[rules text omitted]
 * ." A real Barricade fires the real weapon at a mech.
 */
import { describe, expect, test } from "bun:test";
import { statusCleanupSteps, verifyEntryCarrier } from "@lancer-vtt/rules";
import { arena, fire, npcWith, overlayOf, statusesOf, victim } from "../_helpers/npc-on-hit";

const ID = "npcf_graviton_lance_barricade";
const overlay = overlayOf(ID);

describe(`${ID}: a hit leaves the target Slowed until the end of its next turn`, () => {
  const barricade = npcWith({ classId: "npcc_barricade" });

  test("the real carrier is the frozen weapon", () => {
    expect(verifyEntryCarrier({ state: arena(barricade), combatantId: "npc", entryId: ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a hit lands Slowed, cleared at the end of the TARGET's next turn", () => {
    const shot = fire({ npc: barricade, featureId: ID, state: arena(barricade, victim({ x: 5, y: 0 })), overlay, d20: 12 });
    expect(statusesOf(shot.after, "tgt")).toContain("Slowed");
    expect(statusCleanupSteps(shot.after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 1 }).map((s) => (s as { status: string }).status)).toEqual(["Slowed"]);
  });

  test("a miss lands nothing", () => {
    const shot = fire({ npc: barricade, featureId: ID, state: arena(barricade, victim({ x: 5, y: 0 })), overlay, d20: 1 });
    expect(statusesOf(shot.after, "tgt")).toEqual([]);
  });
});
