/**
 * Entry test — `mw_impact_lance`: "You also attack all characters in a Line between you and your
 * target. You take 1 heat for each target past the first."
 *
 * Through `refereeIntent`: A at (0,0) lances C at (3,0); B at (1,0) stands in the Line and D at
 * (1,1) beside it does not. B and C each take an attack roll and the one damage roll (1d6 = 4), and
 * A takes 1 heat for the one target past the first. With the entity out of the overlay only C is
 * attacked and A takes no heat.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_impact_lance";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const LANCE: WeaponProfile = { id: ENTITY_ID, name: "Impact Lance", type: "Melee", damage: { count: 1, sides: 6, bonus: 0, type: "energy" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 3 }] };

function field(): EncounterState {
  const foe = (id: string, x: number, y: number) => combatant(id, { allegiance: "npc", pos: squareCell(x, y) });
  const s = arena(combatant("A", { pos: squareCell(0, 0), weapons: [LANCE] }), foe("B", 1, 0), foe("C", 3, 0), foe("D", 1, 1));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const INTENT: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "C" }, weapon: ENTITY_ID, accuracy: 0 };
const lance = (overlay: Record<string, OverlayEntry>, dice: number[]) => {
  const plan = refereeIntent(field(), INTENT as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });
  if (plan.rejection !== undefined) throw new Error(plan.rejection.message);
  const c = plan.finalState.combatants;
  return { hp: [c.B!.current.hp, c.C!.current.hp, c.D!.current.hp], heat: c.A!.current.heat ?? 0 };
};

describe("mw_impact_lance — every character in the Line to the target is attacked, 1 heat per extra", () => {
  test("B (in the Line) and C each take 4; D beside the Line takes nothing; A takes 1 heat", () => {
    // The shared damage pool first (the d6 4, and its crit extension's d6), then a d20 per target in id order.
    expect(lance(OVERLAY, [4, 1, 15, 15])).toEqual({ hp: [16, 16, 20], heat: 1 });
  });

  test("with the entity out of the overlay only C is attacked, and A takes no heat", () => {
    expect(lance(SEED_OVERLAY, [15, 4])).toEqual({ hp: [20, 16, 20], heat: 0 });
  });
});
