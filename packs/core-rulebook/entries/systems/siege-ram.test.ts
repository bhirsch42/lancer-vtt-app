/**
 * Entry test — `ms_siege_ram`: "When you Ram, you deal 2 kinetic damage on hit, and you deal 10 AP
 * kinetic damage when you Ram objects and terrain."
 *
 * With the system in its real vector (`equippedSystems`): a Ram hit on a character deals 2, a Ram
 * hit on an object deals 10, and each wrong carrier deals nothing extra — a Ram miss, a melee
 * Skirmish hit with a real weapon, and the same Ram with the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_siege_ram";
const BLADE: WeaponProfile = { id: "mw_blade", name: "Blade", type: "Melee", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };

const rammer = (opts: { systems?: boolean } = {}): Combatant =>
  combatant("A", { pos: squareCell(0, 0), weapons: [BLADE], ...(opts.systems === false ? {} : { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Siege Ram" }] }) });
const foe = combatant("B", { allegiance: "npc", pos: squareCell(1, 0), evasion: 5 });
const crateShell = combatant("O", { allegiance: "npc", kind: "object", pos: squareCell(0, 1), evasion: 5 });
/** An object on the board: `objectProfile` is the terrain capability the rider reads. */
const crate: Combatant = { ...crateShell, base: { ...crateShell.base, objectProfile: { blocksMovement: true, blocksSight: false, cover: "hard" } } };

const fixture = (opts: { systems?: boolean } = {}): EncounterState => arena(rammer(opts), foe, crate);

function hpLoss(state: EncounterState, r: Resolved): Record<string, number> {
  const after = unwrap(applyEncounter(state, r.command)).state;
  return Object.fromEntries(Object.keys(state.combatants).map((id) => [id, state.combatants[id]!.current.hp - after.combatants[id]!.current.hp]));
}

describe("ms_siege_ram — a Ram hit deals 2 kinetic to a character and 10 AP kinetic to an object", () => {
  const shipped = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };
  const attack = ({ state, target, weapon, dice, effects = EFFECTS }: { state: EncounterState; target: string; weapon: string; dice: number[]; effects?: EffectsConfig }) =>
    resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: target }, weapon, accuracy: 0 }, input: diceInputSource(scriptedDiceSource(dice)), actorId: "A", effects }));

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: fixture(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    const injected = arena({ ...rammer({ systems: false }), base: { ...rammer({ systems: false }).base, pilotEffectIds: [ENTITY_ID] } });
    expect(verifyEntryCarrier({ state: injected, combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("a Ram hit on a character deals 2", () => {
    const state = fixture();
    const r = attack({ state, target: "B", weapon: "act_ram", dice: [15] });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(hpLoss(state, r)).toEqual({ A: 0, B: 2, O: 0 });
  });

  // BC-019: a Ram rolls no weapon damage, so its 2 is the attack's whole total and Armor comes off
  // it (Core p.67); the object's 10 is AP and ignores Armor.
  test("against Armor 1 the character takes 1, and an Armor 3 object still takes the AP 10", () => {
    const armored = (c: Combatant, armor: number): Combatant => ({ ...c, base: { ...c.base, armor } });
    const state = arena(rammer(), armored(foe, 1), armored(crate, 3));
    expect(hpLoss(state, attack({ state, target: "B", weapon: "act_ram", dice: [15] }))).toEqual({ A: 0, B: 1, O: 0 });
    expect(hpLoss(state, attack({ state, target: "O", weapon: "act_ram", dice: [15] }))).toEqual({ A: 0, B: 0, O: 10 });
  });

  test("a Ram hit on an object deals 10", () => {
    const state = fixture();
    const r = attack({ state, target: "O", weapon: "act_ram", dice: [15] });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(hpLoss(state, r)).toEqual({ A: 0, B: 0, O: 10 });
  });

  test("a Ram miss deals nothing", () => {
    const state = fixture();
    const r = attack({ state, target: "B", weapon: "act_ram", dice: [1] });
    expect(toHitStepOf(r).result).toBe("miss");
    expect(hpLoss(state, r)).toEqual({ A: 0, B: 0, O: 0 });
  });

  test("a melee Skirmish hit with a real weapon is not a Ram: only the weapon's own damage", () => {
    const state = fixture();
    const r = attack({ state, target: "B", weapon: "mw_blade", dice: [15, 4] });
    expect(toHitStepOf(r).result).toBe("hit");
    expect(hpLoss(state, r)).toEqual({ A: 0, B: 4, O: 0 });
  });

  test("CONTROL — the same Ram with the entity out of the overlay deals nothing", () => {
    const state = fixture();
    expect(hpLoss(state, attack({ state, target: "B", weapon: "act_ram", dice: [15], effects: { overlay: { ...SEED_OVERLAY } } }))).toEqual({ A: 0, B: 0, O: 0 });
    expect(hpLoss(state, attack({ state, target: "O", weapon: "act_ram", dice: [15], effects: { overlay: { ...SEED_OVERLAY } } }))).toEqual({ A: 0, B: 0, O: 0 });
  });
});
