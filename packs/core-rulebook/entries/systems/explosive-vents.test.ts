/**
 * Entry test — `ms_explosive_vents`: "When you clear all heat or take stress, your mech's cooling
 * vents open and unleash a burst 1 explosion. Characters within the affected area take 2 heat and 2
 * burn." 1/round.
 *
 * Both triggers come through the referee's track observer (`referee/trackObserver.ts`), driven by a
 * real intent through `refereeIntent`:
 * - **take stress:** A, at its Heat Cap, Overcharges into an overheat; B beside it takes 2 heat and
 *   2 burn (dealt and marked); C two spaces off takes nothing; A itself takes neither. The overheat
 *   also clears A's heat, and the 1/round cap vents once.
 * - **clear all heat:** A, at 3 heat, Stabilizes to Cool; B vents.
 * The wrong carriers do nothing: a mech without the system, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestOvercharge, type RequestStabilize } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_explosive_vents";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

/** A (heat `heat`/6, 4 Stress, the vents unless `bare`) at (0,0) on its turn; B at (1,0); C at (2,0). */
function field(heat: number, bare = false): EncounterState {
  const a = combatant("A", { pos: squareCell(0, 0), heat, ...(bare ? {} : { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Explosive Vents" }] }) });
  const s = arena({ ...a, base: { ...a.base, maxStress: 4 }, current: { ...a.current, stress: 4 } }, combatant("B", { allegiance: "npc", pos: squareCell(1, 0) }), combatant("C", { allegiance: "npc", pos: squareCell(2, 0) }));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const plan = (state: EncounterState, intent: RequestOvercharge | RequestStabilize, overlay = OVERLAY) => {
  const p = refereeIntent(state, intent, { actorId: "gm", dice: scriptedDiceSource([3, 3, 3, 3]), overlay, checkpointConsumers: [] });
  if (p.rejection !== undefined) throw new Error(p.rejection.message);
  return p.finalState;
};
const OVERCHARGE: RequestOvercharge = { type: "request_overcharge", actor: "A" };
const COOL: RequestStabilize = { type: "request_stabilize", actor: "A", primary: "cool" };
const vented = (s: EncounterState, id: string) => ({ heat: s.combatants[id]!.current.heat ?? 0, burn: s.combatants[id]!.current.burn ?? 0, hp: s.combatants[id]!.current.hp });

describe("ms_explosive_vents — the vents blow on stress taken or heat cleared, 1/round", () => {
  test("take stress: an overheating Overcharge vents once onto B (2 heat, 2 burn dealt and marked); C and A are untouched by it", () => {
    const s = plan(field(6), OVERCHARGE);
    expect(s.combatants.A!.current.stress).toBe(3);
    expect(vented(s, "B")).toEqual({ heat: 2, burn: 2, hp: 18 });
    expect(vented(s, "C")).toEqual({ heat: 0, burn: 0, hp: 20 });
    expect(s.combatants.A!.current.burn ?? 0).toBe(0);
  });

  test("clear all heat: Stabilize to Cool from 3 heat vents onto B", () => {
    const s = plan(field(3), COOL);
    expect(s.combatants.A!.current.heat).toBe(0);
    expect(vented(s, "B")).toEqual({ heat: 2, burn: 2, hp: 18 });
  });

  test("without the system, or with the entity out of the overlay, nothing vents", () => {
    expect(vented(plan(field(6, true), OVERCHARGE), "B")).toEqual({ heat: 0, burn: 0, hp: 20 });
    expect(vented(plan(field(3), COOL, SEED_OVERLAY), "B")).toEqual({ heat: 0, burn: 0, hp: 20 });
  });
});
