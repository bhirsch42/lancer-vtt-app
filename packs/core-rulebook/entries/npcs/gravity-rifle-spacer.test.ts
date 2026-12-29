/**
 * Entry test — `npcf_gravity_rifle_spacer` (Spacer template, Main Rifle): "[rules text omitted]
 *
 * ."
 *
 * A real Assault with the Spacer template and the Gravity Rifle picked fires at a mech 6 spaces east.
 * A failed Hull save pulls it adjacent; a hostile mech standing in the line stops it short and knocks
 * it Prone; a passed save leaves it where it was.
 */
import { describe, expect, test } from "bun:test";
import { squareCell } from "@lancer-vtt/domain";
import { verifyEntryCarrier } from "@lancer-vtt/rules";
import { arena, fire, npcWith, overlayOf, statusesOf, victim } from "../_helpers/npc-on-hit";
import { combatant } from "../_helpers/test-helpers";

const ID = "npcf_gravity_rifle_spacer";
const overlay = overlayOf(ID);

describe(`${ID}: a Hull save or a 10-space pull toward the Spacer, Prone if an obstruction stops it`, () => {
  const spacer = npcWith({ classId: "npcc_assault", templateIds: ["npct_spacer"], optional: [ID] });
  const posOf = (s: ReturnType<typeof fire>["after"]) => s.combatants.tgt!.pos;

  test("the real carrier is the frozen weapon", () => {
    expect(verifyEntryCarrier({ state: arena(spacer), combatantId: "npc", entryId: ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a failed save pulls the target to the Spacer, and reaching it is no collision: no Prone", () => {
    const shot = fire({ npc: spacer, featureId: ID, state: arena(spacer, victim({ x: 6, y: 0 })), overlay, d20: 12, then: [2] });
    expect(posOf(shot.after)).toEqual(squareCell(1, 0));
    expect(statusesOf(shot.after, "tgt")).not.toContain("Prone");
  });

  test("a hostile in the line stops the pull short, and the target is knocked Prone", () => {
    const blocker = { ...combatant("wall", { allegiance: "npc" }), pos: squareCell(3, 0) };
    const shot = fire({ npc: spacer, featureId: ID, state: arena(spacer, blocker, victim({ x: 6, y: 0 })), overlay, d20: 12, then: [2] });
    expect(posOf(shot.after)).toEqual(squareCell(4, 0));
    expect(statusesOf(shot.after, "tgt")).toContain("Prone");
  });

  test("a passed save: no pull, no Prone", () => {
    const shot = fire({ npc: spacer, featureId: ID, state: arena(spacer, victim({ x: 6, y: 0 })), overlay, d20: 12, then: [19] });
    expect(posOf(shot.after)).toEqual(squareCell(6, 0));
    expect(statusesOf(shot.after, "tgt")).toEqual([]);
  });
});
