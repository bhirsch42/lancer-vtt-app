/**
 * Entry test — `npcf_stinger_pistol_hornet` (Hornet, Auxiliary CQB): "On Hit: [rules text omitted]
 * ." A real Hornet fires the real weapon at a mech.
 */
import { describe, expect, test } from "bun:test";
import { statusCleanupSteps, verifyEntryCarrier } from "@lancer-vtt/rules";
import { arena, fire, npcWith, overlayOf, statusesOf, victim } from "../_helpers/npc-on-hit";

const ID = "npcf_stinger_pistol_hornet";
const overlay = overlayOf(ID);

describe(`${ID}: a hit leaves the target Impaired until the end of its next turn`, () => {
  const hornet = npcWith({ classId: "npcc_hornet" });

  test("the real carrier is the frozen weapon", () => {
    expect(verifyEntryCarrier({ state: arena(hornet), combatantId: "npc", entryId: ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a hit lands Impaired, cleared at the end of the TARGET's next turn", () => {
    const shot = fire({ npc: hornet, featureId: ID, state: arena(hornet, victim({ x: 3, y: 0 })), overlay, d20: 12 });
    expect(statusesOf(shot.after, "tgt")).toContain("Impaired");
    expect(statusCleanupSteps(shot.after, { kind: "turn_end", combatant: "npc", turnOrdinal: 1 })).toHaveLength(0);
    expect(statusCleanupSteps(shot.after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 1 }).map((s) => (s as { status: string }).status)).toEqual(["Impaired"]);
  });

  test("a miss lands nothing", () => {
    const shot = fire({ npc: hornet, featureId: ID, state: arena(hornet, victim({ x: 3, y: 0 })), overlay, d20: 1 });
    expect(statusesOf(shot.after, "tgt")).toEqual([]);
  });
});
