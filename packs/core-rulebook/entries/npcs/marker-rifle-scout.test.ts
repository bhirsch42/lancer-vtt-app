/**
 * Entry test — `npcf_marker_rifle_scout` (Scout, Main Rifle, Smart): "[rules text omitted]
 * ."
 *
 * A real Scout fires the real rifle at an Armor 2 mech. The hit lands Lock On and the Marker Rifle
 * Mark; while the Lock On holds, a follow-up attack ignores the mech's Armor, Invisible is refused
 * and Hide is refused. Once the Lock On is gone, the mark does nothing.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type DamageStep, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { checkHideCover, diceInputSource, refereeCommand, resolve, scriptedDiceSource, statusBlockedByImmunity, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, fire, npcWith, overlayOf, statusesOf, victim } from "../_helpers/npc-on-hit";
import { combatant, resolvedOrThrow } from "../_helpers/test-helpers";
import { MARKER_RIFLE_MARK } from "./marker-rifle-scout";

const ID = "npcf_marker_rifle_scout";
const overlay = overlayOf(ID, MARKER_RIFLE_MARK);

const CLUB: WeaponProfile = { id: "w_club", instanceId: "club", name: "Club", damage: { count: 0, sides: 0, bonus: 5, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };

/** A second attacker's flat 5 Kinetic at `tgt`; returns the damage step. */
function clubHit(state: EncounterState, ov: Record<string, OverlayEntry>): DamageStep {
  const intent: RequestAttack = { type: "request_attack", attacker: "ally", target: { kind: "unit", id: "tgt" }, weapon: "club", accuracy: 0 };
  const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 1, 1, 1])), actorId: "authority", effects: { interactive: false, overlay: ov } }));
  return r.steps.find((s): s is DamageStep => s.op === "damage")!;
}

describe(`${ID}: Lock On, and Shredded and no Hide/Invisible while the Lock On holds`, () => {
  const scout = npcWith({ classId: "npcc_scout" });
  const ally = { ...combatant("ally", { allegiance: "npc", weapons: [CLUB] }), pos: squareCell(0, 2) };
  const state = arena(scout, ally, victim({ x: 6, y: 0 }, 2));

  test("the real carrier is the frozen weapon", () => {
    expect(verifyEntryCarrier({ state: arena(scout), combatantId: "npc", entryId: ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a hit lands Lock On and the mark; the next attack ignores Armor and Invisible and Hide are refused", () => {
    const shot = fire({ npc: scout, featureId: ID, state, overlay, d20: 12 });
    expect(statusesOf(shot.after, "tgt")).toEqual(["Lock On", MARKER_RIFLE_MARK]);
    // Armor 2 is ignored: the full 5 lands.
    expect(clubHit(shot.after, overlay)).toMatchObject({ armor: 0, final: 5 });
    expect(statusBlockedByImmunity({ state: shot.after, targetId: "tgt", name: "Invisible", overlay })).toBe(true);
    // The refusal is the mark's, not a lack of cover: the message names it.
    expect(checkHideCover(shot.after, "tgt")).toMatchObject({ ok: false, error: expect.stringContaining("Marker Rifle") });
  });

  test("control: without the mark, the same follow-up loses 2 to Armor", () => {
    expect(clubHit(state, overlay)).toMatchObject({ armor: 2, final: 3 });
  });

  test("once the Lock On is gone the mark does nothing", () => {
    const shot = fire({ npc: scout, featureId: ID, state, overlay, d20: 12 });
    const tgt = shot.after.combatants.tgt!;
    const noLock: EncounterState = { ...shot.after, combatants: { ...shot.after.combatants, tgt: { ...tgt, statuses: tgt.statuses.filter((s) => s.name !== "Lock On") } } };
    expect(clubHit(noLock, overlay)).toMatchObject({ armor: 2, final: 3 });
    expect(statusBlockedByImmunity({ state: noLock, targetId: "tgt", name: "Invisible", overlay })).toBe(false);
    const hide = checkHideCover(noLock, "tgt");
    expect(hide.ok ? "allowed" : hide.error).not.toContain("Marker Rifle");
  });

  // ll1-readiness 3.7: "For as long as they have Lock On": the mark goes when the Lock On does.
  test("the GM removing the Lock On takes the mark with it", () => {
    const shot = fire({ npc: scout, featureId: ID, state, overlay, d20: 12 });
    const plan = refereeCommand(shot.after, { type: "remove_status", actorId: "gm", combatantId: "tgt", status: "Lock On" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    expect(plan.rejection).toBeUndefined();
    expect(statusesOf(plan.finalState, "tgt")).toEqual([]);
  });

  test("a miss lands nothing", () => {
    const shot = fire({ npc: scout, featureId: ID, state, overlay, d20: 1 });
    expect(statusesOf(shot.after, "tgt")).toEqual([]);
  });
});
