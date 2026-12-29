/**
 * Entry test — `mw_chain_axe`, On Critical Hit: "Your target becomes Shredded until the end of the
 * current turn."
 *
 * A real Chain Axe crit leaves Shredded on the target, stamped with the turn in progress; a second
 * attack that turn hits through the target's armor; the turn's end takes it off. The wrong carriers
 * each leave nothing: a Chain Axe hit that is not a crit, another melee weapon's crit, and the
 * same crit with the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, statusCleanupSteps, resolve, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_chain_axe";
const TURN = 4;
const CHAIN_AXE: WeaponProfile = { id: ENTITY_ID, name: "Chain Axe", type: "Melee", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 2 };
const SWORD: WeaponProfile = { ...CHAIN_AXE, id: "mw_sword", name: "Sword", reliable: 0 };

/** A (both weapons) is mid-turn at ordinal 4 against B (armor 2), adjacent. */
function fixture(): EncounterState {
  const s = arena(combatant("A", { pos: squareCell(0, 0), weapons: [CHAIN_AXE, SWORD], attackBonus: 2 }), combatant("B", { allegiance: "npc", pos: squareCell(1, 0), evasion: 5, armor: 2 }));
  return { ...s, activation: { ...s.activation, turnOrdinal: TURN } };
}

const shreddedOn = (state: EncounterState, id: string) => state.combatants[id]!.statuses.find((st) => st.name === "Shredded");

describe("mw_chain_axe — a crit Shreds the target until the end of the current turn", () => {
  const shipped = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };
  const attack = ({ state, weapon, dice, effects = EFFECTS }: { state: EncounterState; weapon: string; dice: number[]; effects?: EffectsConfig }): Resolved =>
    resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon, accuracy: 0 }, input: diceInputSource(scriptedDiceSource(dice)), actorId: "A", effects }));
  const apply = (state: EncounterState, r: Resolved) => unwrap(applyEncounter(state, r.command)).state;

  test("a Chain Axe crit leaves Shredded stamped with this turn, and the turn's end removes it", () => {
    const state = fixture();
    const r = attack({ state, weapon: ENTITY_ID, dice: [20, 5, 3] });
    expect(toHitStepOf(r).result).toBe("crit");
    const after = apply(state, r);
    expect(shreddedOn(after, "B")).toMatchObject({ expiry: { kind: "this_turn" }, appliedTurn: TURN, source: "A" });
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "A", turnOrdinal: TURN })).toEqual([
      { op: "status_remove", target: "B", status: "Shredded", expiry: { kind: "this_turn" }, appliedTurn: TURN, source: "A" },
    ]);
  });

  test("a second attack the same turn ignores B's armor; without the Shred it would not", () => {
    const shredded = apply(fixture(), attack({ state: fixture(), weapon: ENTITY_ID, dice: [20, 5, 3] }));
    const hpBefore = shredded.combatants.B!.current.hp;
    const second = apply(shredded, attack({ state: shredded, weapon: "mw_sword", dice: [15, 4] }));
    expect(hpBefore - second.combatants.B!.current.hp).toBe(4);
    const plain = fixture();
    expect(plain.combatants.B!.current.hp - apply(plain, attack({ state: plain, weapon: "mw_sword", dice: [15, 4] })).combatants.B!.current.hp).toBe(2);
  });

  test("a Chain Axe hit that is not a crit leaves no Shred", () => {
    const state = fixture();
    const r = attack({ state, weapon: ENTITY_ID, dice: [15, 4] });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(shreddedOn(apply(state, r), "B")).toBeUndefined();
  });

  test("another melee weapon's crit leaves no Shred", () => {
    const state = fixture();
    const r = attack({ state, weapon: "mw_sword", dice: [20, 5, 3] });
    expect(toHitStepOf(r).result).toBe("crit");
    expect(shreddedOn(apply(state, r), "B")).toBeUndefined();
  });

  test("CONTROL — the same Chain Axe crit with the entity out of the overlay leaves no Shred", () => {
    const state = fixture();
    expect(shreddedOn(apply(state, attack({ state, weapon: ENTITY_ID, dice: [20, 5, 3], effects: { overlay: { ...SEED_OVERLAY } } })), "B")).toBeUndefined();
  });
});
