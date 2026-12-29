/**
 * {@link planningStateFor} (`projects/off-turn-planning.md` 2.1): the state a move affordance
 * reads. The pre-activation preview first; off-turn, for a unit the viewer may control by the
 * GM-inclusive rule, a fresh-turn planning state. Every "planning" case is paired with a refusal
 * from the same fixture so a function hardcoded to plan cannot pass.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  IMMOBILIZED_STATUS,
  mayPlayMove,
  movePathCells,
  reachableCells,
  squareCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { forecastMove } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { planningStateFor, previewIfControlled } from "./activationPreview";

const ALICE = "alice";
const BOB = "bob";
const GM = "gm";

function unit(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    ...over,
  };
}

const npcBase = { ...unit("x").base, allegiance: "npc" as const };

/**
 * Built through the real reducer. `mine` (alice's, ready), `theirs` (bob's, ready), `pinned`
 * (alice's, Immobilized), `npc` (GM-controlled, NPC side), `unplaced` (alice's, no pos).
 */
function arena(): EncounterState {
  let s = emptyEncounter("enc-1", "Arena", "2d-square");
  const add = (c: Combatant, cell?: [number, number]) => {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    if (cell) s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: c.id, to: squareCell(cell[0], cell[1]) })).state;
  };
  add(unit("mine", { controllerSlotId: ALICE }), [8, 8]);
  add(unit("theirs", { controllerSlotId: BOB }), [2, 2]);
  add(unit("pinned", { controllerSlotId: ALICE, statuses: [{ name: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" } }] }), [2, 8]);
  add(unit("npc", { base: npcBase }), [14, 14]);
  add(unit("unplaced", { controllerSlotId: ALICE }));
  return s;
}

const activate = (s: EncounterState, id: string) => unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;
const plan = (state: EncounterState, id: string, viewer: { actorId: string | null; isGm?: boolean }) =>
  planningStateFor({ state, combatant: state.combatants[id], actorId: viewer.actorId, isGm: viewer.isGm ?? false });

describe("planningStateFor", () => {
  test("a ready unit the viewer controls reads the pre-activation preview, not a planning state", () => {
    const s = arena();
    const r = plan(s, "mine", { actorId: ALICE });
    expect(r.planning).toBe(false);
    expect(r.state).toEqual(previewIfControlled(s, s.combatants.mine, { actorId: ALICE, isGm: false }));
    expect(mayPlayMove(r.state, r.state.combatants.mine!)).toBe(true);
  });

  test("off-turn, the controlling player plans a fresh full-Speed turn; the live state paints nothing", () => {
    const s = activate(arena(), "theirs");
    expect(reachableCells(s, s.combatants.mine!)).toBeNull();
    const r = plan(s, "mine", { actorId: ALICE });
    expect(r.planning).toBe(true);
    expect(reachableCells(r.state, r.state.combatants.mine!)?.size ?? 0).toBeGreaterThan(1);
    expect(s.activation.turn).toMatchObject({ phase: "acting", actor: "theirs" }); // input untouched.
  });

  test("off-turn, a player who does not control the unit gets no planning state", () => {
    const s = activate(arena(), "mine");
    expect(plan(s, "theirs", { actorId: ALICE })).toEqual({ state: s, planning: false });
    expect(plan(s, "theirs", { actorId: null })).toEqual({ state: s, planning: false });
  });

  test("the GM plans any unit off-turn (canControl, not controlsCombatant), including an NPC during a player's turn", () => {
    const s = activate(arena(), "mine");
    expect(plan(s, "npc", { actorId: GM }).planning).toBe(false);
    const r = plan(s, "npc", { actorId: GM, isGm: true });
    expect(r.planning).toBe(true);
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "npc" });
  });

  test("the acting unit itself never plans, even when a status bars its move", () => {
    const s = activate(arena(), "mine");
    expect(plan(s, "mine", { actorId: ALICE })).toEqual({ state: s, planning: false });
    const pinnedTurn = activate(arena(), "pinned");
    expect(plan(pinnedTurn, "pinned", { actorId: ALICE })).toEqual({ state: pinnedTurn, planning: false });
  });

  test("an Immobilized unit plans, but its planning wash stays empty", () => {
    const s = activate(arena(), "theirs");
    const r = plan(s, "pinned", { actorId: ALICE });
    expect(r.planning).toBe(true);
    expect(reachableCells(r.state, r.state.combatants.pinned!)).toBeNull();
  });

  test("an unplaced unit or no unit at all is never a planning state", () => {
    const s = activate(arena(), "theirs");
    expect(plan(s, "unplaced", { actorId: ALICE })).toEqual({ state: s, planning: false });
    expect(planningStateFor({ state: s, combatant: undefined, actorId: ALICE, isGm: true })).toEqual({ state: s, planning: false });
  });
});

/**
 * `useTargetingWashes` (2.2) composes the wash and the drag path against `planningStateFor`
 * (`moveStateFor`), while the commit gate (`CombatApp`'s `canPlayMove`, `canDrag`'s second conjunct)
 * keeps `previewIfControlled` alone. Each helper is the exact expression its call site evaluates.
 */
const wash = (s: EncounterState, id: string, actorId: string) => reachableCells(plan(s, id, { actorId }).state, s.combatants[id]!);
const trail = (s: EncounterState, id: string, args: { actorId: string; to: [number, number] }) =>
  movePathCells(plan(s, id, { actorId: args.actorId }).state, s.combatants[id]!, squareCell(args.to[0], args.to[1]));
const commitGate = (s: EncounterState, id: string, actorId: string) => mayPlayMove(previewIfControlled(s, s.combatants[id], { actorId, isGm: false }), s.combatants[id]!);

describe("the wash and path read the planning state; the commit gate does not (useTargetingWashes 2.2)", () => {
  test("off-turn, a controlled unit gets a wash and an in-Speed trail, yet the drag stays refused", () => {
    const s = activate(arena(), "theirs");
    expect(wash(s, "mine", ALICE)?.has("12,8")).toBe(true); // Speed 4 from 8,8
    expect(wash(s, "mine", ALICE)?.has("13,8")).toBe(false);
    expect(trail(s, "mine", { actorId: ALICE, to: [11, 8] })?.has("11,8")).toBe(true);
    expect(trail(s, "mine", { actorId: ALICE, to: [13, 8] })).toBeNull(); // past Speed: the wall is unchanged
    expect(commitGate(s, "mine", ALICE)).toBe(false); // nothing can dispatch: 2.3's planning drag must not either
  });

  test("off-turn, a viewer who may not control the unit gets no wash and no trail", () => {
    const s = activate(arena(), "theirs"); // bob's own unit is acting; alice's is not his to plan
    expect(wash(s, "mine", BOB)).toBeNull();
    expect(trail(s, "mine", { actorId: BOB, to: [11, 8] })).toBeNull();
  });

  test("on the unit's own turn the planning and commit states are the same, so all three halves agree", () => {
    const s = activate(arena(), "mine");
    expect(plan(s, "mine", { actorId: ALICE }).state).toBe(s);
    expect(trail(s, "mine", { actorId: ALICE, to: [11, 8] })).toEqual(movePathCells(s, s.combatants.mine!, squareCell(11, 8))!);
    expect(commitGate(s, "mine", ALICE)).toBe(true);
  });
});

/**
 * `useTargetingWashes`' `moveForecast` (3.1) runs `forecastMove` over the same planning state the
 * trail reads. Off-turn the live state has nothing to forecast (the mover is not acting), so a
 * forecast over the wrong state would show an empty list for a move that would provoke something.
 */
describe("the move forecast reads the planning state (useTargetingWashes 3.1)", () => {
  test("off-turn, a drop beside a hostile forecasts engagement over the planning state, and nothing over the live one", () => {
    let s = activate(arena(), "theirs");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: unit("grunt", { base: npcBase }) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: "grunt", to: squareCell(11, 8) })).state;
    const to = squareCell(10, 8);
    expect(forecastMove(s, { moverId: "mine", to })).toBeNull();
    const adjacency = (f: ReturnType<typeof forecastMove>) => f?.entries.filter((e) => e.kind === "engaged" || e.kind === "stops");
    expect(adjacency(forecastMove(plan(s, "mine", { actorId: ALICE }).state, { moverId: "mine", to }))).toEqual([{ kind: "stops", unitId: "grunt", unitName: "grunt" }]);
    expect(adjacency(forecastMove(plan(s, "mine", { actorId: ALICE }).state, { moverId: "mine", to: squareCell(8, 10) }))).toEqual([]);
  });
});
