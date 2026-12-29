/**
 * `boostRingCells` (v20): the cells only a Boost reaches, off `reachableCells` before and after the
 * real `boost` reducer. Little Red Bus on an empty board (`commandMenuFixtures.ts`).
 */
import { describe, expect, test } from "bun:test";
import { moveBoostFold, reachableCells, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { boostDropRiders, boostRingCells, moveVerbReach } from "./boostRing";
import { FLY_RIDER, LITTLE_RED_BUS, PLAYER, activated, afterBoost, apply, placed, withBoostRider } from "./commandMenuFixtures";

describe("boostRingCells", () => {
  test("an active unit's ring is non-empty, lies wholly outside its move wash, and together they are the post-Boost reach", () => {
    const state = activated(LITTLE_RED_BUS);
    const c = state.combatants["m"]!;
    const inner = reachableCells(state, c)!;
    const ring = boostRingCells({ isGm: false, state, combatant: c, actorId: PLAYER })!;
    expect(ring.size).toBeGreaterThan(0);
    for (const k of ring) expect(inner.has(k)).toBe(false);
    const boosted = afterBoost(state);
    const outer = reachableCells(boosted, boosted.combatants["m"]!)!;
    expect(new Set([...inner, ...ring])).toEqual(outer);
  });

  test("a ready unit's controller sees the ring through the pre-activation fold", () => {
    const state = placed(LITTLE_RED_BUS);
    expect(boostRingCells({ isGm: false, state, combatant: state.combatants["m"]!, actorId: PLAYER })?.size ?? 0).toBeGreaterThan(0);
  });

  test("no ring once Boost is used this turn (the reducer refuses a second)", () => {
    const state = afterBoost(activated(LITTLE_RED_BUS));
    expect(boostRingCells({ isGm: false, state, combatant: state.combatants["m"]!, actorId: PLAYER })).toBeNull();
  });
});

describe("boostDropRiders (a dragged Boost asks for its opt-ins)", () => {
  const ringCell = (state: EncounterState) => {
    const key = [...boostRingCells({ isGm: false, state, combatant: state.combatants["m"]!, actorId: PLAYER })!][0]!;
    const [x, y] = key.split(",").map(Number);
    return squareCell(x!, y!);
  };
  const reachCell = (state: EncounterState) => {
    const key = [...reachableCells(state, state.combatants["m"]!)!].find((k) => k !== "0,0")!;
    const [x, y] = key.split(",").map(Number);
    return squareCell(x!, y!);
  };
  const ask = (state: EncounterState, to: ReturnType<typeof squareCell>) => boostDropRiders({ state, combatantId: "m", to, actorId: PLAYER, isGm: false });

  test("a drop into the Boost ring by a unit whose Boost has riders returns those riders", () => {
    const state = withBoostRider(activated(LITTLE_RED_BUS));
    expect(ask(state, ringCell(state))).toEqual([FLY_RIDER]);
  });

  test("a ready unit's drop reads the pre-activation fold, as dispatchMove does", () => {
    const state = withBoostRider(placed(LITTLE_RED_BUS));
    expect(ask(state, ringCell(activated(LITTLE_RED_BUS)))).toEqual([FLY_RIDER]);
  });

  test("a drop inside base move asks nothing", () => {
    const state = withBoostRider(activated(LITTLE_RED_BUS));
    expect(ask(state, reachCell(state))).toBeNull();
  });

  test("a Boost-ring drop by a unit with no Boost riders asks nothing", () => {
    const state = activated(LITTLE_RED_BUS);
    expect(ask(state, ringCell(state))).toBeNull();
  });

  test("a drop that needs a Boost the reducer refuses asks nothing (the drop is refused for its own reason)", () => {
    const fresh = activated(LITTLE_RED_BUS);
    const to = ringCell(fresh);
    const spent = apply(fresh, { type: "spend_action", actorId: "gm", points: 2 });
    expect(moveBoostFold(spent, { moverId: "m", to, actorId: PLAYER }).kind).toBe("refused");
    expect(ask(withBoostRider(spent), to)).toBeNull();
  });
});

/** Little Red Bus active at (0,0) with a hostile NPC two cells east, whose engagement stops a move. */
function withHostileAt2(): EncounterState {
  const base = activated(LITTLE_RED_BUS);
  const bus = base.combatants["m"]!;
  // A full fixture (the cast gate): the bus's own build, re-sided as a GM-owned hostile.
  const npc: Combatant = { ...bus, id: "e", name: "e", controllerSlotId: null, pos: null, base: { ...bus.base, allegiance: "npc" } };
  const s = apply(base, { type: "add_combatant", actorId: "gm", combatant: npc });
  return apply(s, { type: "place_token", actorId: "gm", combatantId: "e", to: squareCell(2, 0) });
}

describe("moveVerbReach (the Boost / Disengage rows' hover preview)", () => {
  test("Boost: the reach after the real boost reducer, a strict superset of the move wash", () => {
    const state = activated(LITTLE_RED_BUS);
    const c = state.combatants["m"]!;
    const boosted = afterBoost(state);
    const reach = moveVerbReach({ state, combatant: c, verb: "boost", actorId: PLAYER })!;
    expect(reach).toEqual(reachableCells(boosted, boosted.combatants["m"]!)!);
    expect(reach.size).toBeGreaterThan(reachableCells(state, c)!.size);
  });

  test("Boost: null once the reducer refuses (already boosted this turn)", () => {
    const state = afterBoost(activated(LITTLE_RED_BUS));
    expect(moveVerbReach({ state, combatant: state.combatants["m"]!, verb: "boost", actorId: PLAYER })).toBeNull();
  });

  test("Disengage: engagement no longer stops the move, so the reach grows past an adjacent hostile", () => {
    const state = withHostileAt2();
    const c = state.combatants["m"]!;
    const before = reachableCells(state, c)!;
    const reach = moveVerbReach({ state, combatant: c, verb: "disengage", actorId: PLAYER })!;
    for (const k of before) expect(reach.has(k)).toBe(true);
    expect(reach.size).toBeGreaterThan(before.size);
  });
});
