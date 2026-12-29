/**
 * Entry test — `mw_fusion_rifle`: "This weapon deals damage equal to its RANGE from the target (up
 * to a maximum of 6 Energy Damage)."
 *
 * A hits B at distance 3 (3 damage), at 5 (5) and at 8 (capped at 6, with the range gate out of the
 * way: the frozen profile here reaches 10). The wrong carrier, the entity out of the overlay, deals
 * the frozen `"1-6"`, which parses to nothing.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type DamageStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_fusion_rifle";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
/** The frozen profile: `"1-6"` parses to no dice and no bonus. Range 10 so the cap case is in reach. */
const RIFLE: WeaponProfile = { id: ENTITY_ID, name: "Fusion Rifle", damage: { count: 0, sides: 0, bonus: 0, type: "energy" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };
const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: ENTITY_ID, accuracy: 0 };

/** A at (0,0) hits B at (`at`,0); the damage step's final. */
function dealt(at: number, overlay = OVERLAY): number {
  const state = arena(combatant("A", { pos: squareCell(0, 0), weapons: [RIFLE] }), combatant("B", { allegiance: "npc", pos: squareCell(at, 0) }));
  const r = resolvedOrThrow(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { overlay } }));
  return r.steps.find((s): s is DamageStep => s.op === "damage" && s.target === "B")?.final ?? 0;
}

describe("mw_fusion_rifle — damage equals the distance to the target, up to 6", () => {
  test("3 spaces off deals 3; 5 deals 5; 8 deals the cap, 6", () => {
    expect(dealt(3)).toBe(3);
    expect(dealt(5)).toBe(5);
    expect(dealt(8)).toBe(6);
  });

  test("with the entity out of the overlay the frozen '1-6' deals nothing", () => {
    expect(dealt(5, SEED_OVERLAY)).toBe(0);
  });
});
