/**
 * Entry test — `ms_flash_charges`. The Flash Grenade row (`:0`): a Blast 3 `blind_out` zone until the
 * end of the thrower's next turn, out of which nobody but the thrower can draw line of sight.
 * The Flash Mine row (`:1`), deployed from a carrier with the
 * system in `equippedSystems`, armed, and set off by a character walking adjacent to it (the real
 * proximity trigger). Each character in the Burst 1 makes an Agility save: a fail is Blinded until
 * the end of its next turn, which lets it draw line of sight only to adjacent spaces, so an attack
 * past them is refused; a pass sees as before. The wrong carriers fail: a `pilotEffectIds`
 * injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { applyEncounter, areaContributions, worldFor } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { checkAttackLoS, diceInputSource, refereeCommand, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { deployArmedMine, turnAndWalk } from "../_helpers/mine-golden";

const ENTITY_ID = "ms_flash_charges";

const deployer = (): Combatant => {
  const c = combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Flash Charges" }] });
  return { ...c, base: { ...c.base, saveTarget: 12 } };
};
/** A Range 10 rifle, so the attack LoS wall has a reach to gate. */
const RIFLE: WeaponProfile = { id: "mw_test_flash_rifle", name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };
const foe = (id: string, at: [number, number], agility = 0): Combatant => {
  const c = combatant(id, { allegiance: "npc", pos: squareCell(...at), weapons: [RIFLE] });
  return { ...c, base: { ...c.base, agility } };
};
const names = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

describe("ms_flash_charges — the Flash Mine", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(deployer()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("walking adjacent sets it off: a failed Agility save is Blinded and sees only adjacent spaces; a pass sees as before", () => {
    // The mine at (1,0); B walks to (2,0). C at (1,1) is in the Burst 1 and passes. A waits at (0,6).
    const start = arena(deployer(), foe("B", [2, 4]), foe("C", [1, 1], 20));
    const { state, mineId } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    // Saves in id order: B rolls 1 (fails 12), C rolls 1 + 20 (passes).
    const plan = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay, dice: [1, 1] });
    expect(plan.rejection).toBeUndefined();
    const after = plan.finalState;
    expect(after.combatants[mineId]).toBeUndefined();
    expect(names(after, "B")).toEqual(["Blinded"]);
    expect(after.combatants.B!.statuses[0]!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(names(after, "C")).toEqual([]);
    // B sees C, adjacent, and not A, six away across open ground; C still sees A.
    expect(checkAttackLoS({ state: after, attacker: "B", target: "C" }).ok).toBe(true);
    const blind = checkAttackLoS({ state: after, attacker: "B", target: "A" });
    expect(blind.ok ? "" : blind.error).toContain("Blinded");
    expect(checkAttackLoS({ state: after, attacker: "C", target: "A" }).ok).toBe(true);
  });

  test("CONTROL — the entity out of the overlay: the row is refused, and a mine already down runs no clause", () => {
    const start = arena(deployer(), foe("B", [2, 4]));
    expect(() => resolveActivate({ state: start, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:1`, sites: [squareCell(1, 0)] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
    const { state } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    const after = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay: SEED_OVERLAY, dice: [1] }).finalState;
    expect(names(after, "B")).toEqual([]);
  });
});

describe("ms_flash_charges — the Flash Grenade", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]) => {
    const plan = refereeCommand(state, command, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const sees = (state: EncounterState, attacker: string, target: string) => checkAttackLoS({ state, attacker, target }).ok;
  /** A (with a rifle) throws at (5,0): a Blast 3 over x 2..8. B and C stand inside it, D outside at (12,0). */
  function thrown(fx: LoadedOverlay = overlay): EncounterState {
    const a = { ...deployer(), base: { ...deployer().base, weapons: [RIFLE] }, pos: squareCell(4, 0) };
    const state = run(arena(a, foe("B", [6, 0]), foe("C", [5, 2]), foe("D", [12, 0])), { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const r = resolveActivate({ state, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, site: squareCell(5, 0) }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: fx } });
    if (r.kind !== "resolved") throw new Error(r.kind);
    return unwrap(applyEncounter(state, r.command)).state;
  }

  test("characters inside other than the thrower can't draw line of sight out; inside to inside, outside in, and the thrower out are unaffected", () => {
    const s = thrown();
    expect(Object.values(s.areaEffects ?? {}).map((a) => [a.grants, a.size, a.source])).toEqual([["blind_out", 3, "A"]]);
    const out = checkAttackLoS({ state: s, attacker: "B", target: "D" });
    expect(out.ok ? "" : out.error).toContain("blinding light");
    expect(sees(s, "B", "C")).toBe(true);
    expect(sees(s, "D", "B")).toBe(true);
    expect(sees(s, "A", "D")).toBe(true);
    // A zone of light is not a smoke cloud: it grants no cover.
    expect(areaContributions(worldFor(s), s.areaEffects ?? {}).softCoverCells.size).toBe(0);
  });

  test("the zone lasts until the end of the thrower's next turn", () => {
    let s = run(thrown(), { type: "end_turn", actorId: "gm", combatantId: "A" });
    expect(sees(s, "B", "D")).toBe(false);
    for (const id of ["B", "C", "D"]) s = run(run(s, { type: "activate_unit", actorId: "gm", combatantId: id }), { type: "end_turn", actorId: "gm", combatantId: id });
    s = run(s, { type: "end_round", actorId: "gm" });
    s = run(run(s, { type: "activate_unit", actorId: "gm", combatantId: "A" }), { type: "end_turn", actorId: "gm", combatantId: "A" });
    expect(s.areaEffects ?? {}).toEqual({});
    expect(sees(s, "B", "D")).toBe(true);
  });

  test("CONTROL — the entity out of the overlay refuses the throw", () => {
    expect(() => thrown(SEED_OVERLAY)).toThrow(ResolveError);
  });
});
