/**
 * Entry test — `mw_sharanga_missiles`: "This weapon can attack two targets at a time."
 *
 * Through `refereeIntent`: A names B and, with `alsoTargets`, C. Each takes its own attack roll (the
 * script holds two d20s) and the one damage roll (3 explosive) lands on both. The gates: a third target is refused (two at a
 * time), an extra target out of Range is refused, and the wrong carrier (the entity out of the
 * overlay) refuses any extra target. A Barrage shot carries the same `alsoTargets` and is gated
 * the same way (`ll1-readiness` 2.4).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack, type RequestBarrage } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_sharanga_missiles";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const SHARANGA: WeaponProfile = { id: ENTITY_ID, name: "Sharanga Missiles", damage: { count: 0, sides: 0, bonus: 3, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }], tags: [{ id: "tg_arcing" }] };

/** A at (0,0) on its turn; B at (3,0), C at (0,3), D at (4,4), E 20 spaces off. */
function field(): EncounterState {
  const foe = (id: string, x: number, y: number) => combatant(id, { allegiance: "npc", pos: squareCell(x, y) });
  const s = arena(combatant("A", { pos: squareCell(0, 0), weapons: [SHARANGA] }), foe("B", 3, 0), foe("C", 0, 3), foe("D", 4, 4), foe("E", 20, 0));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const fire = (alsoTargets: string[], overlay = OVERLAY) => {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: ENTITY_ID, accuracy: 0, alsoTargets };
  return refereeIntent(field(), intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([15, 15]), overlay, checkpointConsumers: [] });
};

describe("mw_sharanga_missiles — two targets at a time", () => {
  test("B and C each take an attack roll and the one damage roll", () => {
    const plan = fire(["C"]);
    expect(plan.rejection).toBeUndefined();
    const s = plan.finalState;
    expect([s.combatants.B!.current.hp, s.combatants.C!.current.hp, s.combatants.D!.current.hp]).toEqual([17, 17, 20]);
  });

  test("a third target, an extra target out of Range, and the entity out of the overlay are refused", () => {
    expect(fire(["C", "D"]).rejection?.message).toContain("at most 2 targets");
    expect(fire(["E"]).rejection?.category).toBe("range");
    expect(fire(["C"], SEED_OVERLAY).rejection?.message).toContain("one target at a time");
  });
});

describe("mw_sharanga_missiles — the second target from a Barrage shot", () => {
  const barrage = (alsoTargets: string[], overlay = OVERLAY) => {
    const intent: RequestBarrage = { type: "request_barrage", attacker: "A", weapon: ENTITY_ID, mounts: [ENTITY_ID], target: { kind: "unit", id: "B" }, accuracy: 0, alsoTargets };
    return refereeIntent(field(), intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([15, 15]), overlay, checkpointConsumers: [] });
  };

  test("a Barrage shot naming C as well hits B and C with the one damage roll", () => {
    const plan = barrage(["C"]);
    expect(plan.rejection).toBeUndefined();
    const s = plan.finalState;
    expect([s.combatants.B!.current.hp, s.combatants.C!.current.hp, s.combatants.D!.current.hp]).toEqual([17, 17, 20]);
  });

  test("the Barrage shot's extra targets are gated like a Skirmish's", () => {
    expect(barrage(["C", "D"]).rejection?.message).toContain("at most 2 targets");
    expect(barrage(["E"]).rejection?.category).toBe("range");
    expect(barrage(["C"], SEED_OVERLAY).rejection?.message).toContain("one target at a time");
  });
});
