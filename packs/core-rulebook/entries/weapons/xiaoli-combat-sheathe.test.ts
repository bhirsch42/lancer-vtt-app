/**
 * Entry test — `mw_xiaoli_combat_sheathe`: "This weapon can attack two targets at a time, and can be
 * used even while JAMMED."
 *
 * The two-target half, through `refereeIntent`: A names B and C (both adjacent), and each takes the
 * one damage roll; the entity out of the overlay refuses the second target. The Jammed half lives in
 * the room's status gate and is proved by `backend/src/weaponUsableWhileJammed.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_xiaoli_combat_sheathe";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const SHEATHE: WeaponProfile = { id: ENTITY_ID, name: "Tiger-Hunter Combat Sheathe", type: "Melee", damage: { count: 1, sides: 3, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 1 }] };

function field(): EncounterState {
  const foe = (id: string, x: number, y: number) => combatant(id, { allegiance: "npc", pos: squareCell(x, y) });
  const s = arena(combatant("A", { pos: squareCell(0, 0), weapons: [SHEATHE] }), foe("B", 1, 0), foe("C", 0, 1));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const INTENT: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, alsoTargets: ["C"], weapon: ENTITY_ID, accuracy: 0 };
const fire = (overlay: Record<string, OverlayEntry>) =>
  // The shared pool (d3 2, its crit extension's d3), then a d20 each.
  refereeIntent(field(), INTENT as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([2, 1, 15, 15]), overlay, checkpointConsumers: [] });

describe("mw_xiaoli_combat_sheathe — two targets at a time", () => {
  test("B and C each take the one damage roll (1d3+2 = 4)", () => {
    const s = fire(OVERLAY).finalState;
    expect([s.combatants.B!.current.hp, s.combatants.C!.current.hp]).toEqual([16, 16]);
  });

  test("with the entity out of the overlay the second target is refused", () => {
    expect(fire(SEED_OVERLAY).rejection?.message).toContain("one target at a time");
  });
});
