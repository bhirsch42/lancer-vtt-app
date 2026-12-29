/**
 * Entry test — `cb_auto_stabilizing_hardpoints`: "Choose one mount. Weapons attached to this mount
 * gain +1 Accuracy." Modeled as an unconditional +1 attacker accuracy; the mount choice is out of
 * the overlay's remit.
 *
 * **Gather vector.** A core bonus lives in `base.pilotEffectIds`, and `verifyEntryCarrier` confirms
 * the fixture carries it there. Follows the `tg_inaccurate` shape (TESTING.md) otherwise.
 *
 * Over-grant, unfielded: no attack-kind gate exists for "weapons", so the +1 also reaches tech
 * attacks and Ram/Grapple, not only the chosen mount's weapons.
 */
import { describe, expect, test } from "bun:test";
import { type Combatant, type ToHitStep } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

function fireAt(attacker: Combatant, overlay: Record<string, OverlayEntry>): ToHitStep {
  const state = arena(attacker, combatant("B", { hp: 10, maxHp: 10 }));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 4, 3])), actorId: "authority", effects: { overlay } }));
  return toHitStepOf(r);
}

describe("cb_auto_stabilizing_hardpoints — unconditional +1 attacker accuracy", () => {
  const shipped = loadEntry("cb_auto_stabilizing_hardpoints");

  test("the shipped entry schema-validates and is the flat +1 modifier", () => {
    expect(shipped).toEqual({ id: "cb_auto_stabilizing_hardpoints", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] });
  });

  test("the core bonus in its real vector (pilotEffectIds): +1 accuracy folds in unconditionally", () => {
    const attacker = combatant("A", { hp: 10, maxHp: 10, pilotEffectIds: ["cb_auto_stabilizing_hardpoints"] });
    expect(verifyEntryCarrier({ state: arena(attacker), combatantId: "A", entryId: "cb_auto_stabilizing_hardpoints" }).ok).toBe(true);
    const toHit = fireAt(attacker, { ...SEED_OVERLAY, cb_auto_stabilizing_hardpoints: shipped });
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
  });

  test("control: a mech without the core bonus — no bonus", () => {
    const toHit = fireAt(combatant("A", { hp: 10, maxHp: 10 }), { ...SEED_OVERLAY, cb_auto_stabilizing_hardpoints: shipped });
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });
});
