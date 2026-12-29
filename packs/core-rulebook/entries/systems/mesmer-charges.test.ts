/**
 * Entry test — `ms_mesmer_charges`. The Mesmer Beacon row (`:0`): a failed Systems save leaves the
 * target Mesmerized by the thrower, so `request_move` refuses any move that does not close on it.
 * The Mesmer Mine row (`:1`), deployed from a carrier with the
 * system in `equippedSystems`, armed, and set off by a character walking adjacent to it (the real
 * proximity trigger through `refereeCommand`). Each character in the Burst 2 makes a Systems save
 * against the deployer's save target: a fail is Immobilized until the end of its next turn, a pass
 * nothing, and a character outside the Burst is untouched. A flyer that fails lands. The wrong
 * carriers fail: a `pilotEffectIds` injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { applyEncounter } from "@lancer-vtt/domain";
import { diceInputSource, refereeCommand, refereeMove, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { deployArmedMine, turnAndWalk, walkInto } from "../_helpers/mine-golden";

const ENTITY_ID = "ms_mesmer_charges";

/** The deployer, with a frozen save target of 12 (the DC its mine's saves roll against). */
const deployer = (): Combatant => {
  const c = combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Mesmer Charges" }] });
  return { ...c, base: { ...c.base, saveTarget: 12 } };
};
const foe = (id: string, x: number, opts: { systems?: number; flying?: boolean } = {}): Combatant => {
  const c = combatant(id, { allegiance: "npc", pos: squareCell(x, 4), statuses: opts.flying ? [{ name: "Flying", expiry: { kind: "until_removed" } }] : [] });
  return { ...c, base: { ...c.base, systems: opts.systems ?? 0 } };
};
const names = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

describe("ms_mesmer_charges — the Mesmer Mine", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(deployer()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("walking adjacent sets it off: a failed Systems save is Immobilized until the end of its next turn, a pass and an outsider nothing", () => {
    // The mine at (1,0); B walks to (2,0), adjacent. C at (3,0) is in the Burst 2; FAR at (8,0) is not.
    const start = arena(deployer(), foe("B", 2), { ...foe("C", 3, { systems: 20 }), pos: squareCell(3, 0) }, { ...foe("FAR", 8), pos: squareCell(8, 0) });
    const { state, mineId } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    expect(state.combatants[mineId]!.mineProfile!.armed).toBe(true);
    // Saves in id order: B rolls 1 (fails 12), C rolls 1 + 20 (passes).
    const plan = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay, dice: [1, 1] });
    expect(plan.rejection).toBeUndefined();
    const after = plan.finalState;
    expect(after.combatants[mineId]).toBeUndefined(); // spent
    expect(names(after, "B")).toContain("Immobilized");
    expect(after.combatants.B!.statuses.find((s) => s.name === "Immobilized")!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(names(after, "C")).not.toContain("Immobilized");
    expect(names(after, "FAR")).not.toContain("Immobilized");
    expect(after.combatants.B!.current.hp).toBe(after.combatants.B!.base.maxHp); // no damage
  });

  test("a flyer that fails is Immobilized and lands", () => {
    const start = arena(deployer(), { ...foe("B", 2, { flying: true }), pos: squareCell(2, 4) });
    const { state } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    const after = turnAndWalk({ state, mover: "B", to: squareCell(2, 1), overlay, dice: [1] }).finalState;
    expect(names(after, "B")).toEqual(["Immobilized"]);
  });

  test("CONTROL — the entity out of the overlay: the row is refused, and a mine already down runs no clause", () => {
    const start = arena(deployer(), foe("B", 2));
    expect(() => resolveActivate({ state: start, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:1`, sites: [squareCell(1, 0)] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
    const { state } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    const after = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay: SEED_OVERLAY, dice: [1] }).finalState;
    expect(names(after, "B")).not.toContain("Immobilized");
  });
});

describe("ms_mesmer_charges — the Mesmer Beacon", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]) => refereeCommand(state, command, { actorId: "gm", dice: scriptedDiceSource([]), overlay }).finalState;
  /** A throws the beacon at B (Systems save, d20 `face`), then B takes its turn. */
  function thrown(face: number, fx: LoadedOverlay = overlay): EncounterState {
    const state = run(arena(deployer(), { ...foe("B", 4), pos: squareCell(4, 0) }), { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const r = resolveActivate({ state, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" }, input: diceInputSource(scriptedDiceSource([face])), effects: { overlay: fx } });
    if (r.kind !== "resolved") throw new Error(r.kind);
    return run(run(unwrap(applyEncounter(state, r.command)).state, { type: "end_turn", actorId: "gm", combatantId: "A" }), { type: "activate_unit", actorId: "gm", combatantId: "B" });
  }

  test("a failed Systems save: Mesmerized by the thrower until the end of B's next turn; moving away is refused, moving toward is not", () => {
    const s = thrown(1);
    const mesmer = s.combatants.B!.statuses.find((x) => x.name === "Mesmerized")!;
    expect(mesmer).toMatchObject({ source: "A", expiry: { kind: "turn", edge: "end", who: "target" } });
    const away = walkInto({ state: s, mover: "B", to: squareCell(6, 0), overlay, dice: [] });
    expect(away.rejection?.message).toContain("Mesmerized");
    const sideways = walkInto({ state: s, mover: "B", to: squareCell(4, 2), overlay, dice: [] });
    expect(sideways.rejection?.message).toContain("Mesmerized");
    // A path that ends closer but steps away on the way is refused too.
    const detour = refereeMove(s, { type: "request_move", combatantId: "B", to: squareCell(3, 1), path: [squareCell(4, 0), squareCell(5, 0), squareCell(4, 1), squareCell(3, 1)] }, { actorId: "gm", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    expect(detour.rejection?.message).toContain("Mesmerized");
    const toward = walkInto({ state: s, mover: "B", to: squareCell(2, 0), overlay, dice: [] });
    expect(toward.rejection).toBeUndefined();
    expect(toward.finalState.combatants.B!.pos).toEqual(squareCell(2, 0));
  });

  test("a passed save leaves B free to move away", () => {
    const s = thrown(20);
    expect(names(s, "B")).toEqual([]);
    expect(walkInto({ state: s, mover: "B", to: squareCell(6, 0), overlay, dice: [] }).rejection).toBeUndefined();
  });

  test("CONTROL — the entity out of the overlay refuses the throw", () => {
    expect(() => thrown(1, SEED_OVERLAY)).toThrow(ResolveError);
  });
});
