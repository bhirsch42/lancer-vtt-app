/**
 * Entry test — `ms_webjaw_snare`: a snare deployed from a carrier with the system in
 * `equippedSystems`, armed at the deployer's turn end, and set off by a character whose move walks
 * over its space (the real trigger through `refereeMove`, along the declared path). A failed Hull
 * save takes 1d6 kinetic and is Immobilized until the snare, left on the map as an attackable
 * object, is destroyed or removed; a pass takes nothing. A character passing beside it does not set
 * it off. The wrong carriers fail: a `pilotEffectIds` injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, refereeCommand, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { deployArmedMine, turnAndWalk } from "../_helpers/mine-golden";

const ENTITY_ID = "ms_webjaw_snare";

const deployer = (): Combatant => {
  const c = combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Webjaw Snare" }] });
  return { ...c, base: { ...c.base, saveTarget: 12 } };
};
const names = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);
/** B's walk west along row 0, from (3,0) across the snare at (1,0) to (0,1). */
const ACROSS: Cell[] = [squareCell(3, 0), squareCell(2, 0), squareCell(1, 0), squareCell(0, 1)];

describe("ms_webjaw_snare", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  // C stands beside the snare and never moves: only the character that crosses it is caught.
  const armed = (fx: LoadedOverlay = overlay) => deployArmedMine({ state: arena(deployer(), combatant("B", { allegiance: "npc", pos: squareCell(3, 0) }), combatant("C", { allegiance: "npc", pos: squareCell(2, 1) })), actor: "A", action: `${ENTITY_ID}:0`, site: squareCell(1, 0), away: squareCell(0, 6), overlay: fx });

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(deployer()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("crossing it on a failed Hull save: 1d6 kinetic, Immobilized until the snare left behind is gone", () => {
    const { state, mineId } = armed();
    // The Hull save (1, fails 12), then the 1d6 (4).
    const plan = turnAndWalk({ state, mover: "B", to: squareCell(0, 1), path: ACROSS, overlay, dice: [1, 4] });
    expect(plan.rejection).toBeUndefined();
    let s = plan.finalState;
    expect(s.combatants[mineId]).toBeUndefined();
    const snare = s.combatants[`${mineId}:left`]!;
    expect(snare).toMatchObject({ name: "Webjaw Snare", pos: squareCell(1, 0), current: { hp: 10 } });
    expect(snare.mineProfile).toBeUndefined();
    expect(snare.concealed).toBeUndefined();
    expect(snare.base.evasion).toBe(5);
    expect(s.combatants.B!.current.hp).toBe(16);
    expect(s.combatants.C!.current.hp).toBe(20);
    expect(names(s, "C")).toEqual([]);
    expect(s.combatants.B!.statuses.find((x) => x.name === "Immobilized")?.source).toBe(snare.id);
    // A turn of the snare's never comes, so the hold outlasts B's own turns until the snare goes.
    s = refereeCommand(s, { type: "end_turn", actorId: "gm", combatantId: "B" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay }).finalState;
    expect(names(s, "B")).toEqual(["Immobilized"]);
    s = refereeCommand(s, { type: "remove_combatant", actorId: "gm", combatantId: snare.id }, { actorId: "gm", dice: scriptedDiceSource([]), overlay }).finalState;
    expect(names(s, "B")).toEqual([]);
  });

  test("a passed Hull save takes nothing, and the snare is still left", () => {
    const { state, mineId } = armed();
    const s = turnAndWalk({ state, mover: "B", to: squareCell(0, 1), path: ACROSS, overlay, dice: [20] }).finalState;
    expect(s.combatants.B!.current.hp).toBe(20);
    expect(names(s, "B")).toEqual([]);
    expect(s.combatants[`${mineId}:left`]).toBeDefined();
  });

  test("passing beside it, not over it, leaves it set", () => {
    const { state, mineId } = armed();
    const beside = [squareCell(3, 0), squareCell(2, 1), squareCell(1, 1), squareCell(0, 1)];
    const s = turnAndWalk({ state, mover: "B", to: squareCell(0, 1), path: beside, overlay, dice: [] }).finalState;
    expect(s.combatants[mineId]?.mineProfile).toBeDefined();
    expect(s.combatants.B!.current.hp).toBe(20);
  });

  test("CONTROL — the entity out of the overlay: the row is refused", () => {
    expect(() => resolveActivate({ state: arena(deployer()), intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, sites: [squareCell(1, 0)] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
  });
});
