/**
 * Entry test — `mw_annihilator`: "Make a secondary attack against all characters within burst 1 of
 * the target. These attacks can't deal bonus damage, and don't trigger the Annihilator's heat cost or
 * secondary attacks."
 *
 * Through `refereeIntent`: A (Range 5) hits B; C beside B is attacked by a secondary attack (its own
 * attack roll and damage roll), and D beside C but two spaces from B is not, so the secondary attack
 * did not fire its own secondaries. A takes the Heat 2 (Self) once. A test-local talent carrying an
 * on-hit bonus-damage rider adds 2 to the hit on B and nothing to the secondary on C. With the
 * entity out of the overlay only B is attacked.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_annihilator";
/** A test-local pilot talent: every hit deals +2 bonus damage. */
const BONUS = "TEST-LOCAL bonus damage";
const OVERLAY: Record<string, OverlayEntry> = {
  ...SEED_OVERLAY,
  [ENTITY_ID]: loadEntry(ENTITY_ID),
  [BONUS]: { id: BONUS, effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 2, dtype: "kinetic", bonusDamage: true, target: "target" }] }] },
};
const ANNIHILATOR: WeaponProfile = { id: ENTITY_ID, name: "Annihilator", damage: { count: 1, sides: 3, bonus: 2, type: "energy" }, ap: true, overkill: false, reliable: 0, selfHeat: 2, range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }], tags: [{ id: "tg_ap" }, { id: "tg_heat_self", val: 2 }] };

/** A at (0,0) on its turn; B at (4,0), C at (5,0), D at (6,0). */
function field(): EncounterState {
  const foe = (id: string, x: number) => combatant(id, { allegiance: "npc", pos: squareCell(x, 0) });
  const s = arena(combatant("A", { pos: squareCell(0, 0), maxHeat: 10, weapons: [ANNIHILATOR], pilotEffectIds: [BONUS] }), foe("B", 4), foe("C", 5), foe("D", 6));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const INTENT: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: ENTITY_ID, accuracy: 0 };
const fire = (overlay: Record<string, OverlayEntry>) => {
  // The hit on B (d20 15, d3 2 → 4 +2 bonus), then the secondary on C (d20 15, d3 1 → 3).
  const plan = refereeIntent(field(), INTENT as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([15, 2, 15, 1, 15, 1]), overlay, checkpointConsumers: [] });
  if (plan.rejection !== undefined) throw new Error(plan.rejection.message);
  const c = plan.finalState.combatants;
  return { hp: [c.B!.current.hp, c.C!.current.hp, c.D!.current.hp], heat: c.A!.current.heat ?? 0 };
};

describe("mw_annihilator — a secondary attack on each character within Burst 1 of the target", () => {
  test("C beside B takes a secondary attack without the bonus damage; D does not; A takes Heat 2 once", () => {
    expect(fire(OVERLAY)).toEqual({ hp: [14, 17, 20], heat: 2 });
  });

  test("with the entity out of the overlay only B is attacked", () => {
    const out = { ...OVERLAY };
    delete out[ENTITY_ID];
    expect(fire(out)).toEqual({ hp: [14, 20, 20], heat: 2 });
  });
});
