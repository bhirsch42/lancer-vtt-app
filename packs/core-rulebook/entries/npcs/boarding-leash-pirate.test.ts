/**
 * Entry test — `npcf_boarding_leash_pirate` (Pirate template, Heavy Melee, Thrown 5): "[rules text omitted]
 * ."
 *
 * A real Assault with the Pirate template and the Boarding Leash picked throws it at a mech 4 spaces
 * east. A failed Hull save pulls the mech adjacent and binds the pair the way GRAPPLE does; a pull
 * stopped short by a hostile in the line grapples nothing; a passed save does nothing.
 */
import { describe, expect, test } from "bun:test";
import { grapplePartner, squareCell } from "@lancer-vtt/domain";
import { verifyEntryCarrier } from "@lancer-vtt/rules";
import { arena, fire, npcWith, overlayOf, statusesOf, victim } from "../_helpers/npc-on-hit";
import { combatant } from "../_helpers/test-helpers";

const ID = "npcf_boarding_leash_pirate";
const overlay = overlayOf(ID);

describe(`${ID}: a Hull save or pulled to the Pirate and Grappled`, () => {
  const pirate = npcWith({ classId: "npcc_assault", templateIds: ["npct_pirate"], optional: [ID] });

  test("the real carrier is the frozen weapon", () => {
    expect(verifyEntryCarrier({ state: arena(pirate), combatantId: "npc", entryId: ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a failed save pulls the target adjacent and grapples both, each pointing at the other", () => {
    const shot = fire({ npc: pirate, featureId: ID, state: arena(pirate, victim({ x: 4, y: 0 })), overlay, d20: 12, then: [2] });
    expect(shot.after.combatants.tgt!.pos).toEqual(squareCell(1, 0));
    expect(grapplePartner(shot.after, "tgt")).toBe("npc");
    expect(grapplePartner(shot.after, "npc")).toBe("tgt");
    expect(statusesOf(shot.after, "tgt")).toContain("Engaged");
    expect(statusesOf(shot.after, "npc")).toContain("Engaged");
  });

  test("a hostile in the line stops the pull short, and nothing is grappled", () => {
    const blocker = { ...combatant("wall", { allegiance: "npc" }), pos: squareCell(2, 0) };
    const shot = fire({ npc: pirate, featureId: ID, state: arena(pirate, blocker, victim({ x: 4, y: 0 })), overlay, d20: 12, then: [2] });
    expect(shot.after.combatants.tgt!.pos).toEqual(squareCell(3, 0));
    expect(grapplePartner(shot.after, "tgt")).toBeUndefined();
    expect(statusesOf(shot.after, "tgt")).not.toContain("Grappled");
  });

  test("a passed save: no pull, no grapple", () => {
    const shot = fire({ npc: pirate, featureId: ID, state: arena(pirate, victim({ x: 4, y: 0 })), overlay, d20: 12, then: [19] });
    expect(shot.after.combatants.tgt!.pos).toEqual(squareCell(4, 0));
    expect(statusesOf(shot.after, "tgt")).toEqual([]);
  });
});
