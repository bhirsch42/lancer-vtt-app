/**
 * Entry test — `ms_cable_winch_system`'s tow (`ll1-features` 9.4): "Either character can tow the
 * other, obeying the normal rules for lifting and dragging, and becoming Slowed while doing so."
 * Lifting and Dragging (Core p.63): "Mechs can drag characters or objects up to twice their SIZE but
 * are SLOWED while doing so … While dragging or lifting, characters can't take reactions."
 *
 * Through the referee: A attaches its cable to B (an ally, so it lands outright), then takes Tow
 * (`:1`) at B. A is Slowed and can't take reactions. A's 7-space move east would stretch the
 * 5-space cable; towing, B follows by the same displacement. The wrong cases: without Tow the
 * move is refused (the tether), and a Size-3 B, more than twice A's Size, does not follow, so the
 * move is refused too. Stop Towing (`:2`) ends it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, isSlowed, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { checkReactionStatusLegality, refereeCommand, refereeIntent, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_cable_winch_system";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), Towing: loadEntry("Towing"), "Cable Winch Attached": loadEntry("Cable Winch Attached") };
const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] };

/** A (Speed 8, the winch) at (1,0) on its turn with B (Size `bSize`) at (0,0); B's cable attached. */
function cabled(bSize = 1): EncounterState {
  const a = combatant("A", { pos: squareCell(1, 0), speed: 8, equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Cable Winch System" }] });
  let s = arena(a, combatant("B", { pos: squareCell(0, 0), size: bSize }));
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  return activate(s, `${ENTITY_ID}:0`);
}
function activate(state: EncounterState, action: string): EncounterState {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action, target: "B" };
  const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
  if (plan.rejection !== undefined) throw new Error(plan.rejection.message);
  return plan.finalState;
}
function moveA(state: EncounterState, x: number) {
  return refereeCommand(state, { type: "move_token", actorId: "gm", combatantId: "A", to: squareCell(x, 0) }, ctx);
}
const at = (s: EncounterState, id: string) => s.combatants[id]!.pos;

describe("ms_cable_winch_system — Tow: the cabled end follows, the tower is Slowed and has no reactions", () => {
  test("Tow plants Towing on A with B as partner; A is Slowed and its reactions are refused", () => {
    const s = activate(cabled(), `${ENTITY_ID}:1`);
    expect(s.combatants.A!.statuses.find((x) => x.name === "Towing")?.partner).toBe("B");
    expect(isSlowed(s.combatants.A!)).toBe(true);
    expect(checkReactionStatusLegality(s, "A").ok).toBe(false);
  });

  test("towing, A's 7-space move drags B along by the same displacement", () => {
    const plan = moveA(activate(cabled(), `${ENTITY_ID}:1`), 8);
    expect(plan.rejection).toBeUndefined();
    expect([at(plan.finalState, "A"), at(plan.finalState, "B")]).toEqual([squareCell(8, 0), squareCell(7, 0)]);
  });

  test("without Tow, or with a Size-3 B (more than twice A's Size), the same move would stretch the cable and is refused", () => {
    expect(moveA(cabled(), 8).rejection?.message).toContain("tethered");
    expect(moveA(activate(cabled(3), `${ENTITY_ID}:1`), 9).rejection?.message).toContain("tethered");
  });

  test("Stop Towing ends it: A is no longer Slowed and the tether holds again", () => {
    const s = activate(activate(cabled(), `${ENTITY_ID}:1`), `${ENTITY_ID}:2`);
    expect(isSlowed(s.combatants.A!)).toBe(false);
    expect(moveA(s, 8).rejection?.message).toContain("tethered");
  });
});

describe("ms_cable_winch_system — dragging an object (ll1-readiness 2.8)", () => {
  test("a hostile crate is cabled outright and, towed, follows A's move", () => {
    const a = combatant("A", { pos: squareCell(1, 0), speed: 8, equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Cable Winch System" }] });
    let s = arena(a, combatant("B", { allegiance: "npc", kind: "object", pos: squareCell(0, 0), size: 1 }));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    s = activate(activate(s, `${ENTITY_ID}:0`), `${ENTITY_ID}:1`);
    const plan = moveA(s, 8);
    expect(plan.rejection).toBeUndefined();
    expect([at(plan.finalState, "A"), at(plan.finalState, "B")]).toEqual([squareCell(8, 0), squareCell(7, 0)]);
  });
});
