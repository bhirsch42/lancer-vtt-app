/**
 * Entry test — `ms_javelin_rockets`: three rockets on picked free spaces within 15 and line of sight,
 * none adjacent to another, visible and live at once. A character moving into or across a space
 * takes 3 kinetic (armor applies, no save) through the real trigger (`refereeMove`, along the
 * declared path), and that space is spent; the rest lapse unfired at the start of the deployer's
 * next turn. The wrong carriers fail: a `pilotEffectIds` injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Cell, type Combatant, type EncounterState, type SpawnObjectStep } from "@lancer-vtt/domain";
import { diceInputSource, refereeCommand, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";
import { walkInto } from "../_helpers/mine-golden";

const ENTITY_ID = "ms_javelin_rockets";

const deployer = (): Combatant => combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Javelin Rockets" }] });
const row = (y: number, from: number, to: number): Cell[] => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => squareCell(from + (to > from ? i : -i), y));

describe("ms_javelin_rockets", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]) => {
    const plan = refereeCommand(state, command, ctx);
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const fire = (state: EncounterState, sites: Cell[], fx: LoadedOverlay = overlay) => resolvedOrThrow(resolveActivate({ state, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, sites }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: fx } }));
  const rockets = (s: EncounterState) => Object.values(s.combatants).filter((c) => c.mineProfile !== undefined).map((c) => c.pos);
  /** A's turn: fire at (5,0), (8,0) and (11,0); B, armor 1, waits at (8,3). */
  function volley(): EncounterState {
    const state = run(arena(deployer(), combatant("B", { allegiance: "npc", armor: 1, speed: 10, pos: squareCell(8, 3) })), { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const r = fire(state, [squareCell(5, 0), squareCell(8, 0), squareCell(11, 0)]);
    const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object").map((s) => s.combatant);
    expect(spawned.map((c) => [c.concealed, c.mineProfile?.armed, c.mineProfile?.reach, c.mineProfile?.expires])).toEqual(Array(3).fill([false, true, "over", "deployer_turn_start"]));
    return unwrap(applyEncounter(state, r.command)).state;
  }

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(deployer()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("the spaces must be within 15 and not adjacent to each other", () => {
    const state = run(arena(deployer()), { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const adjacent = fire(state, [squareCell(5, 0), squareCell(6, 0), squareCell(11, 0)]);
    expect(adjacent.steps.some((s) => s.op === "spawn_object")).toBe(false);
    const far = fire(state, [squareCell(5, 0), squareCell(8, 0), squareCell(17, 0)]);
    expect(far.steps.some((s) => s.op === "spawn_object")).toBe(false);
  });

  test("crossing a space takes 3 kinetic, once; the other spaces lapse at the start of A's next turn", () => {
    let s = run(volley(), { type: "end_turn", actorId: "gm", combatantId: "A" });
    s = run(s, { type: "activate_unit", actorId: "gm", combatantId: "B" });
    // B walks up column 8, across the rocket at (8,0), and on to (9,1).
    s = walkInto({ state: s, mover: "B", to: squareCell(9, 1), path: [squareCell(8, 3), squareCell(8, 2), squareCell(8, 1), squareCell(8, 0), squareCell(9, 1)], overlay, dice: [] }).finalState;
    expect(s.combatants.B!.current.hp).toBe(18); // 3 kinetic less armor 1
    expect(rockets(s)).toEqual([squareCell(5, 0), squareCell(11, 0)]);
    // Back across the spent space: nothing.
    s = walkInto({ state: s, mover: "B", to: squareCell(8, 2), path: [squareCell(9, 1), squareCell(8, 0), squareCell(8, 1), squareCell(8, 2)], overlay, dice: [] }).finalState;
    expect(s.combatants.B!.current.hp).toBe(18);
    s = run(run(s, { type: "end_turn", actorId: "gm", combatantId: "B" }), { type: "end_round", actorId: "gm" });
    s = run(s, { type: "activate_unit", actorId: "gm", combatantId: "A" });
    expect(rockets(s)).toEqual([]);
  });

  test("a move ending beside a space without entering it leaves the rocket", () => {
    let s = run(run(volley(), { type: "end_turn", actorId: "gm", combatantId: "A" }), { type: "activate_unit", actorId: "gm", combatantId: "B" });
    s = walkInto({ state: s, mover: "B", to: squareCell(8, 1), path: row(3, 8, 8).concat([squareCell(8, 2), squareCell(8, 1)]), overlay, dice: [] }).finalState;
    expect(s.combatants.B!.current.hp).toBe(20);
    expect(rockets(s)).toHaveLength(3);
  });

  test("CONTROL — the entity out of the overlay: the row is refused", () => {
    expect(() => fire(arena(deployer()), [squareCell(5, 0), squareCell(8, 0), squareCell(11, 0)], SEED_OVERLAY)).toThrow(ResolveError);
  });
});
