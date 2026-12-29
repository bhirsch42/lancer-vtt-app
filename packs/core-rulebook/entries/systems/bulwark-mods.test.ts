/**
 * Entry test — `ms_bulwark_mods`: "Your mech's extended limbs, additional armor, redundant motor
 * systems, and other reinforcements allow you to ignore difficult terrain."
 *
 * With the system in its real vector (`equippedSystems`), the carrier's turn start grants Ignore
 * Difficult Terrain and the movement cost of an authored difficult space drops from 2 to 1; the
 * turn end takes it back. The wrong carriers get nothing: a mech without the system, a
 * `pilotEffectIds` injection (refused by `verifyEntryCarrier`), and the same turn start with the
 * entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, customTerrainCell, hasStatus, IGNORE_DIFFICULT_TERRAIN_STATUS, movementContext, squareCell, worldFor, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, resolveLifecycleTrigger, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_bulwark_mods";
const DIFFICULT = squareCell(1, 0);

const carrier = (id: string, pos = squareCell(0, 0)): Combatant => combatant(id, { pos, equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Bulwark Mods" }] });

/** A carrier and a plain mech side by side, each next to an authored difficult space. */
function fixture(): EncounterState {
  const s = arena(carrier("A"), combatant("P", { pos: squareCell(0, 2) }));
  const withA = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: DIFFICULT, terrain: customTerrainCell({ moveCost: 2 }) })).state;
  return unwrap(applyEncounter(withA, { type: "set_terrain", actorId: "gm", cell: squareCell(1, 2), terrain: customTerrainCell({ moveCost: 2 }) })).state;
}

const costInto = (state: EncounterState, mover: string, cell = DIFFICULT) => movementContext(worldFor(state), state, mover).moveCost!(cell);

describe("ms_bulwark_mods — the carrier ignores difficult terrain on its turn", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
  const fire = (args: { state: EncounterState; point: "turn_start" | "turn_end"; carriers: string[]; overlay?: LoadedOverlay }) =>
    resolveLifecycleTrigger({ ...args, overlay: args.overlay ?? overlay, input: diceInputSource(scriptedDiceSource([])) });

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: fixture(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    const injected = arena(combatant("A", { pilotEffectIds: [ENTITY_ID] }));
    expect(verifyEntryCarrier({ state: injected, combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("the turn start grants the status, and the carrier then pays 1 into a difficult space instead of 2", () => {
    const state = fixture();
    expect(costInto(state, "A")).toBe(2);
    const started = fire({ state, point: "turn_start", carriers: ["A"] });
    if (!started) throw new Error("expected turn_start to fire");
    const after = unwrap(applyEncounter(state, started.command)).state;
    expect(hasStatus(after.combatants.A!.statuses, IGNORE_DIFFICULT_TERRAIN_STATUS)).toBe(true);
    expect(costInto(after, "A")).toBe(1);
  });

  test("the turn end takes it back, and the cost returns to 2", () => {
    const state = fixture();
    const started = unwrap(applyEncounter(state, fire({ state, point: "turn_start", carriers: ["A"] })!.command)).state;
    const ended = fire({ state: started, point: "turn_end", carriers: ["A"] });
    if (!ended) throw new Error("expected turn_end to fire");
    const after = unwrap(applyEncounter(started, ended.command)).state;
    expect(hasStatus(after.combatants.A!.statuses, IGNORE_DIFFICULT_TERRAIN_STATUS)).toBe(false);
    expect(costInto(after, "A")).toBe(2);
  });

  test("a mech without the system gets nothing from its own turn start", () => {
    const state = fixture();
    const r = fire({ state, point: "turn_start", carriers: ["P"] });
    const after = r ? unwrap(applyEncounter(state, r.command)).state : state;
    expect(hasStatus(after.combatants.P!.statuses, IGNORE_DIFFICULT_TERRAIN_STATUS)).toBe(false);
    expect(costInto(after, "P", squareCell(1, 2))).toBe(2);
  });

  test("CONTROL — the carrier's turn start with the entity out of the overlay grants nothing", () => {
    const state = fixture();
    const r = fire({ state, point: "turn_start", carriers: ["A"], overlay: { ...SEED_OVERLAY } });
    const after = r ? unwrap(applyEncounter(state, r.command)).state : state;
    expect(hasStatus(after.combatants.A!.statuses, IGNORE_DIFFICULT_TERRAIN_STATUS)).toBe(false);
  });
});
