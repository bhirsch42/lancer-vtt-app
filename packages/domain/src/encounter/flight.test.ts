/**
 * Flight core (RAW Core p.63 FLIGHT): the `FLYING_STATUS` runtime status +
 * `movementContext`'s flyer branch (`classifyOccupant` + the solid-terrain union +
 * `blocksEdge` + `moveCost`, all in `movement.ts`).
 *
 * Prone-immunity (the other flight-adjacent exemption) is proven separately at
 * `packages/rules/src/encounter/effects/immunity.test.ts` (the `statusBlockedByImmunity`
 * seam over the real `FLYING` seed entry) — a rules-package concern; this file stays
 * domain-only.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { squareKey } from "@lancer-vtt/space";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { squareCell } from "./types";
import type { Combatant, EncounterState, SquareCell, StatusInstance } from "./types";
import { FLYING_STATUS, movementContext, reachableCells } from "./movement";
import { worldFor } from "./world";
import { customTerrainCell } from "./terrain";

const ACTOR = "actor-1";

/** The Flying status instance a fixture carries — `until_removed`, mirroring the GM's `apply_status` default. */
function flying(): StatusInstance {
  return { name: FLYING_STATUS, expiry: { kind: "until_removed" } };
}

/** A square-grid, Size-1 mech fixture (PC side) at the given Speed, optionally carrying statuses (unplaced). */
function mech(id: string, speed: number, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: null,
  };
}

/** A square-grid NPC fixture (hostile to `mech` — `sideOf` differs). */
function npc(id: string, speed: number, size = 1): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed, size, allegiance: "npc" },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A genuinely-blocking object fixture (`objectProfile.blocksMovement: true` — a Wall/Boulder shape). */
function obstacle(id: string, size = 1): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 0, edef: 0, speed: 0, size, objectProfile: { blocksMovement: true }, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-square");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  }
  return s;
}

/** Force-apply placement (out-of-turn, no budget/reach check) — `place_token`. */
function placeAt(state: EncounterState, id: string, cell: SquareCell): EncounterState {
  return unwrap(applyEncounter(state, { type: "place_token", actorId: ACTOR, combatantId: id, to: cell })).state;
}

/** A real PLAY move — `move_token` — the tactical, budget-metered tier under test. */
function moveTo(state: EncounterState, id: string, cell: SquareCell): EncounterState {
  return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
}

/** Activate a (PC-side) unit — the only state in which a real PLAY `move_token` is legal. */
function activate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

/** Author a solid/difficult cell via `set_terrain` (replace semantics). */
function setTerrain(state: EncounterState, cell: SquareCell, terrain: { blocksMovement?: boolean; moveCost?: number }): EncounterState {
  return unwrap(applyEncounter(state, { type: "set_terrain", actorId: ACTOR, cell, terrain: customTerrainCell(terrain) })).state;
}

/** Author an edge wall via `set_edge` between the adjacent cells in `endpoints`. */
function setEdge(state: EncounterState, endpoints: [SquareCell, SquareCell], edge: { blocksMovement?: boolean }): EncounterState {
  const [a, b] = endpoints;
  return unwrap(applyEncounter(state, { type: "set_edge", actorId: ACTOR, a, b, edge })).state;
}

/** The acting unit's per-turn move budget; throws if idle. */
function moveBudget(s: EncounterState): number {
  const turn = s.activation.turn;
  if (turn.phase !== "acting") throw new Error("expected an acting turn");
  return turn.budget.move;
}

describe("Flying — classifyOccupant/movementContext exemptions (resolved decisions 7-9)", () => {
  test("routes an equal-or-greater-Size hostile occupant to noStop, not blocked", () => {
    let s = withCombatants(mech("m1", 4, [flying()]), npc("foe", 0, 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "foe", squareCell(3, 0));
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(3, 0));
    expect(ctx.blocked.has(key)).toBe(false);
    expect(ctx.noStop!.has(key)).toBe(true);
  });

  test("routes a genuinely-blocking object (a Wall/Boulder shape) to noStop too", () => {
    let s = withCombatants(mech("m1", 4, [flying()]), obstacle("wall", 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "wall", squareCell(2, 0));
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(2, 0));
    expect(ctx.blocked.has(key)).toBe(false);
    expect(ctx.noStop!.has(key)).toBe(true);
  });

  test("regression control: a non-Flying mover still gets the ordinary blocked classification", () => {
    let s = withCombatants(mech("m1", 4), npc("foe", 0, 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "foe", squareCell(3, 0));
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(3, 0));
    expect(ctx.blocked.has(key)).toBe(true);
    expect(ctx.noStop!.has(key)).toBe(false);
  });

  test("routes solid terrain into noStop instead of blocked", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(2, 0));
    expect(ctx.blocked.has(key)).toBe(false);
    expect(ctx.noStop!.has(key)).toBe(true);
  });

  test("regression control: a non-Flying mover still treats solid terrain as blocked", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(2, 0));
    expect(ctx.blocked.has(key)).toBe(true);
  });

  test("ignores an edge wall (blocksEdge suppressed)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setEdge(s, [squareCell(0, 0), squareCell(1, 0)], { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocksEdge!(squareCell(1, 0), squareCell(0, 0))).toBe(false);
  });

  test("regression control: a non-Flying mover still respects the edge wall", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setEdge(s, [squareCell(0, 0), squareCell(1, 0)], { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocksEdge!(squareCell(1, 0), squareCell(0, 0))).toBe(true);
  });

  test("moveCost is a flat 1 on difficult terrain (resolved decision 9 — a labelled non-RAW inference)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(1, 0), { moveCost: 3 });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.moveCost!(squareCell(1, 0))).toBe(1);
  });

  test("regression control: a non-Flying mover still pays the difficult-terrain cost", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(1, 0), { moveCost: 3 });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.moveCost!(squareCell(1, 0))).toBe(3);
  });

  test("engagement stopsAt stays INSTALLED for a Flying mover (resolved decision 10 — FLIGHT claims no exemption)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.stopsAt).toBeDefined();
  });
});

describe("D2 (`granted-movement-allowances`) — `movementContext`'s per-walk `{ exceptId, as }` spec form, no status required", () => {
  test("`{ exceptId: \"m1\", as: \"flying\" }` grants the SAME exemptions as FLYING_STATUS, with NO status on the mover at all", () => {
    let s = withCombatants(mech("m1", 4), npc("foe", 0, 1)); // no `flying()` status anywhere
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "foe", squareCell(3, 0));
    const ctx = movementContext(worldFor(s), s, { exceptId: "m1", as: "flying" });
    const key = squareKey(squareCell(3, 0));
    expect(ctx.blocked.has(key)).toBe(false);
    expect(ctx.noStop!.has(key)).toBe(true);
    expect(s.combatants.m1!.statuses).toEqual([]); // never stamped — this is the whole point of D2
  });

  test("regression: a bare-string exceptId (no `as` at all) still gets the ordinary blocked classification — the pre-D2 call shape, unchanged", () => {
    let s = withCombatants(mech("m1", 4), npc("foe", 0, 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "foe", squareCell(3, 0));
    const ctx = movementContext(worldFor(s), s, "m1"); // bare string — every pre-D2 call site's shape
    const key = squareKey(squareCell(3, 0));
    expect(ctx.blocked.has(key)).toBe(true);
    expect(ctx.noStop!.has(key)).toBe(false);
  });

  test("`as` and the status COMPOSE via OR, not replace — a status-Flying mover is unaffected by an absent `as`", () => {
    let s = withCombatants(mech("m1", 4, [flying()]), npc("foe", 0, 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "foe", squareCell(3, 0));
    const ctx = movementContext(worldFor(s), s, { exceptId: "m1" }); // spec form present, `as` unset
    const key = squareKey(squareCell(3, 0));
    expect(ctx.blocked.has(key)).toBe(false); // the STATUS alone already grants the exemption
    expect(ctx.noStop!.has(key)).toBe(true);
  });
});

describe("Flying — move_token reducer end-to-end", () => {
  // A genuine dead end for a WALKER: solid terrain directly on the straight path PLUS
  // edge walls sealing off every detour around it (bare solid terrain alone is NOT
  // enough on a square grid — Chebyshev distance lets a walker detour diagonally around
  // a single solid cell at no extra cost, exactly `movement-pass-through.test.ts`'s Round 3
  // note; the edge wall is what forces a true dead end). Deliberately NO hostile
  // combatant here — an equal-or-greater-Size hostile would trigger the engagement
  // STOP (still respected under Flight) before the mover ever
  // reached the far side, conflating this "passes over an obstruction" proof with the
  // separate "still stopped by engagement" one below.
  function wallOffCorridor(state: EncounterState): EncounterState {
    let s = setTerrain(state, squareCell(2, 0), { blocksMovement: true });
    for (let y = -6; y <= 6; y++) s = setEdge(s, [squareCell(1, y), squareCell(2, y)], { blocksMovement: true });
    return s;
  }

  test("reaches a destination beyond solid terrain + edge walls that reject a walker (Phase 2 Validate line)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = wallOffCorridor(s);
    s = activate(s, "m1");
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 0) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.state.combatants.m1!.pos).toEqual(squareCell(4, 0));
  });

  test("regression control: the identical geometry rejects a non-Flying mover (no route around the wall)", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = wallOffCorridor(s);
    s = activate(s, "m1");
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 0) });
    expect(r.ok).toBe(false);
  });

  test("still cannot END its move on an occupied cell (endpoint-blocked, RAW p.63)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]), npc("foe", 0, 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "foe", squareCell(2, 0));
    s = activate(s, "m1");
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(2, 0) });
    expect(r.ok).toBe(false);
  });

  test("ignores difficult terrain end-to-end — 4 cells of moveCost-3 terrain still charge only budget 4 (flat 1/cell)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    for (const x of [1, 2, 3, 4]) s = setTerrain(s, squareCell(x, 0), { moveCost: 3 });
    s = activate(s, "m1"); // budget 4
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 0) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(moveBudget(r.value.state)).toBe(0); // charged flat 4 (1/cell), not 12 (3/cell) — which would exceed budget and reject
  });

  test("is STILL stopped by engagement (resolved decision 10 — no exemption; identical to the non-Flying case)", () => {
    let s = withCombatants(mech("m1", 6, [flying()]), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget 6
    s = moveTo(s, "m1", squareCell(4, 5)); // cost 4, newly engages e1 — a stop, even while Flying
    expect(s.combatants.m1!.pos).toEqual(squareCell(4, 5));
    expect(moveBudget(s)).toBe(0); // zeroed exactly like the non-Flying engagement-stop case (engagement.test.ts)
  });
});

describe("Flying — reachableCells/reachableForCombatant inherit the exemptions with ZERO frontend change", () => {
  // Same "genuine dead end" discipline as the reducer describe above: a bare single-cell
  // object can be detoured around diagonally at no extra Chebyshev cost, so the corridor
  // is fully sealed with edge walls too (both exemptions the overlay must inherit at once).
  function wallOffCorridor(state: EncounterState): EncounterState {
    let s = state;
    for (let y = -6; y <= 6; y++) s = setEdge(s, [squareCell(0, y), squareCell(1, y)], { blocksMovement: true });
    return s;
  }

  test("reachableCells for a Flying combatant includes cells beyond a genuinely-blocking object + walled corridor", () => {
    let s = withCombatants(mech("m1", 3, [flying()]), obstacle("wall", 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "wall", squareCell(1, 0));
    s = wallOffCorridor(s);
    s = activate(s, "m1");
    const cells = reachableCells(s, s.combatants.m1!)!;
    expect(cells.has(squareKey(squareCell(3, 0)))).toBe(true); // beyond the wall, reached by flying over the object + through the sealed edge
    expect(cells.has(squareKey(squareCell(1, 0)))).toBe(false); // still can't STOP on the object's own cell
  });

  test("regression control: the identical geometry excludes anything beyond the wall for a non-Flying combatant", () => {
    let s = withCombatants(mech("m1", 3), obstacle("wall", 1));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "wall", squareCell(1, 0));
    s = wallOffCorridor(s);
    s = activate(s, "m1");
    const cells = reachableCells(s, s.combatants.m1!)!;
    expect(cells.has(squareKey(squareCell(3, 0)))).toBe(false); // unreachable — the sealed corridor path-blocks a walker
  });
});
