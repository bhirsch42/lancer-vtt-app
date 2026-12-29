/**
 * The `blocksFlight` full-height enforcement seam in `movement.ts`'s `movementContext`: a
 * `blocksFlight` cell/edge stays `blocked` even for a Flying mover, where an ordinary solid
 * cell/edge (no `blocksFlight`) exempts a flyer.
 *
 * The vocabulary: a **pit** is `{ blocksMovement: true }` (ground never enters, a flyer passes over
 * but can't end); a **low wall** is an edge with `{ blocksMovement: true }` only (ground can't
 * cross, a flyer clears it); a **full-height** cell/edge adds `blocksFlight: true` (solid to
 * EVERYONE — and per the sparsifier coupling, `blocksFlight` only survives
 * `setCellTerrain`/`setEdgeTerrain` alongside `blocksMovement: true`, pinned separately in
 * `terrain.test.ts`). A **full-height object** (`objectProfile.blocksFlight`, Phase 4) is the
 * occupant twin: `classifyOccupant` keeps it `blocked` for a flyer (last describe block).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { squareKey } from "@lancer-vtt/space";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { squareCell } from "./types";
import type { Combatant, EncounterState, ObjectProfile, SquareCell, StatusInstance } from "./types";
import { FLYING_STATUS, TERRAFORMING_STATUS, classifyOccupant, movementContext } from "./movement";
import { worldFor } from "./world";
import { customTerrainCell } from "./terrain";

const ACTOR = "actor-1";

/** The Flying status instance a fixture carries — mirrors `flight.test.ts`'s fixture. */
function flying(): StatusInstance {
  return { name: FLYING_STATUS, expiry: { kind: "until_removed" } };
}

/** A square-grid, Size-1 mech fixture (PC side), optionally Flying (unplaced). */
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

/** A SIZE-1 object section — the Wall preset's shape. `profile` decides full-height vs ordinary (unplaced). */
function wallObject(id: string, profile: ObjectProfile): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: profile, allegiance: "npc" },
    current: { hp: 10 },
    statuses: [],
    pos: null,
  };
}

const FULL_HEIGHT_OBJECT: ObjectProfile = { blocksMovement: true, blocksSight: true, cover: "hard", blocksFlight: true };
const ORDINARY_OBJECT: ObjectProfile = { blocksMovement: true, blocksSight: true, cover: "hard" };

function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

/** Force-apply placement (out-of-turn, no budget/reach check) — `place_token`. */
function placeAt(state: EncounterState, id: string, cell: SquareCell): EncounterState {
  return unwrap(applyEncounter(state, { type: "place_token", actorId: ACTOR, combatantId: id, to: cell })).state;
}

/** Activate a (PC-side) unit — the only state in which a real PLAY `move_token` is legal. */
function activate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

/** Author a cell's terrain flags via `set_terrain` (replace semantics). */
function setTerrain(state: EncounterState, cell: SquareCell, terrain: { blocksMovement?: boolean; blocksFlight?: boolean }): EncounterState {
  return unwrap(applyEncounter(state, { type: "set_terrain", actorId: ACTOR, cell, terrain: customTerrainCell(terrain) })).state;
}

/** Author an edge wall via `set_edge` between the adjacent cells in `endpoints`. */
function setEdge(state: EncounterState, endpoints: [SquareCell, SquareCell], edge: { blocksMovement?: boolean; blocksFlight?: boolean }): EncounterState {
  const [a, b] = endpoints;
  return unwrap(applyEncounter(state, { type: "set_edge", actorId: ACTOR, a, b, edge })).state;
}

describe("Ground movers — pit/low/full all block the same way (blocksFlight is inert on the ground)", () => {
  test("a pit ({ blocksMovement: true }) blocks a ground mover", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocked.has(squareKey(squareCell(2, 0)))).toBe(true);
  });

  test("a low wall (edge blocksMovement only) blocks a ground mover's crossing", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setEdge(s, [squareCell(0, 0), squareCell(1, 0)], { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocksEdge!(squareCell(1, 0), squareCell(0, 0))).toBe(true);
  });

  test("a full-height cell ({ blocksMovement, blocksFlight }) blocks a ground mover identically to a pit", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true, blocksFlight: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocked.has(squareKey(squareCell(2, 0)))).toBe(true);
  });

  test("a full-height edge blocks a ground mover's crossing identically to a low wall", () => {
    let s = withCombatants(mech("m1", 4));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setEdge(s, [squareCell(0, 0), squareCell(1, 0)], { blocksMovement: true, blocksFlight: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocksEdge!(squareCell(1, 0), squareCell(0, 0))).toBe(true);
  });
});

describe("Flying movers — pit/low wall stay noStop, full-height becomes blocked (D1)", () => {
  test("a pit is noStop for a flyer (passes over, per shipped teleport-and-flight-lite behavior)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(2, 0));
    expect(ctx.blocked.has(key)).toBe(false);
    expect(ctx.noStop!.has(key)).toBe(true);
  });

  test("a low wall is ignored (blocksEdge false) for a flyer", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setEdge(s, [squareCell(0, 0), squareCell(1, 0)], { blocksMovement: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocksEdge!(squareCell(1, 0), squareCell(0, 0))).toBe(false);
  });

  test("a full-height cell stays `blocked` for a flyer — NOT noStop (the new D1 gate)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true, blocksFlight: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(2, 0));
    expect(ctx.blocked.has(key)).toBe(true);
    expect(ctx.noStop!.has(key)).toBe(false);
  });

  test("a full-height edge blocks a flyer's crossing (blocksEdge true)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setEdge(s, [squareCell(0, 0), squareCell(1, 0)], { blocksMovement: true, blocksFlight: true });
    const ctx = movementContext(worldFor(s), s, "m1");
    expect(ctx.blocksEdge!(squareCell(1, 0), squareCell(0, 0))).toBe(true);
  });
});

describe("Flying — move_token reducer end-to-end against full-height terrain", () => {
  test("a flyer is genuinely blocked (not just endpoint-blocked) by a full-height cell sealing the only path", () => {
    // Wall a full-height cell directly on the path, plus full-height edges sealing every
    // square-grid diagonal detour — a lone solid cell is detourable diagonally at no extra
    // Chebyshev cost on a square grid.
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true, blocksFlight: true });
    for (let y = -6; y <= 6; y++) s = setEdge(s, [squareCell(1, y), squareCell(2, y)], { blocksMovement: true, blocksFlight: true });
    s = activate(s, "m1");
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 0) });
    expect(r.ok).toBe(false);
  });

  test("regression control: the identical geometry WITHOUT blocksFlight still lets the flyer pass (shipped behavior unchanged)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true });
    for (let y = -6; y <= 6; y++) s = setEdge(s, [squareCell(1, y), squareCell(2, y)], { blocksMovement: true });
    s = activate(s, "m1");
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 0) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.state.combatants.m1!.pos).toEqual(squareCell(4, 0));
  });

  test("a flyer is endpoint-blocked over a pit — can't END its move there (RAW p.63, same as an occupant)", () => {
    let s = withCombatants(mech("m1", 4, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = setTerrain(s, squareCell(2, 0), { blocksMovement: true }); // a pit — not full-height
    s = activate(s, "m1");
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(2, 0) });
    expect(r.ok).toBe(false);
    // But the flyer CAN still reach past it — the pit is pass-over, not a route block.
    const past = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(3, 0) });
    expect(past.ok).toBe(true);
  });
});

describe("Full-height OBJECTS (Phase 4) — `objectProfile.blocksFlight` survives classifyOccupant's Flying tier", () => {
  test("classifyOccupant: a Flying mover is `blocked` by a full-height object, not `noStop`", () => {
    const flyer = mech("m1", 4, [flying()]);
    expect(classifyOccupant(flyer, wallObject("w", FULL_HEIGHT_OBJECT))).toBe("blocked");
  });

  test("classifyOccupant: the per-walk flight override (a Lunge's `as: \"flying\"`) is blocked the same way", () => {
    const walker = mech("m1", 4); // no Flying status — the override alone makes this walk fly
    expect(classifyOccupant(walker, wallObject("w", FULL_HEIGHT_OBJECT), true)).toBe("blocked");
  });

  test("regression control: an ordinary (no blocksFlight) object is still `noStop` for a flyer", () => {
    const flyer = mech("m1", 4, [flying()]);
    expect(classifyOccupant(flyer, wallObject("w", ORDINARY_OBJECT))).toBe("noStop");
  });

  test("regression control: a Terraforming rig still drives through a full-height object (clearance overhead is a flyer's rule)", () => {
    const rig = mech("m1", 4, [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }]);
    expect(classifyOccupant(rig, wallObject("w", FULL_HEIGHT_OBJECT))).toBe("noStop");
  });

  test("movementContext: a full-height object's cell lands in `blocked` for a flyer", () => {
    let s = withCombatants(mech("m1", 4, [flying()]), wallObject("w", FULL_HEIGHT_OBJECT));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = placeAt(s, "w", squareCell(2, 0));
    const ctx = movementContext(worldFor(s), s, "m1");
    const key = squareKey(squareCell(2, 0));
    expect(ctx.blocked.has(key)).toBe(true);
    expect(ctx.noStop!.has(key)).toBe(false);
  });

  /** A vertical run of object sections at x=2 spanning y=2..14 (the default 17×17 board), the flyer at (0,8) — no detour fits its Speed 4. */
  function sealedByObjects(profile: ObjectProfile): EncounterState {
    const ids: string[] = [];
    for (let y = 2; y <= 14; y++) ids.push(`w${y}`);
    let s = withCombatants(mech("m1", 4, [flying()]), ...ids.map((id) => wallObject(id, profile)));
    s = placeAt(s, "m1", squareCell(0, 8));
    for (let y = 2; y <= 14; y++) s = placeAt(s, `w${y}`, squareCell(2, y));
    return activate(s, "m1");
  }

  test("move_token end-to-end: a flyer cannot cross a sealed run of full-height Wall sections", () => {
    const r = applyEncounter(sealedByObjects(FULL_HEIGHT_OBJECT), { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 8) });
    expect(r.ok).toBe(false);
  });

  test("regression control: the identical run WITHOUT blocksFlight still lets the flyer pass over it", () => {
    const r = applyEncounter(sealedByObjects(ORDINARY_OBJECT), { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 8) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.state.combatants.m1!.pos).toEqual(squareCell(4, 8));
  });

  test("a DESTROYED full-height section stops blocking the flyer (the destroyed-object gate still runs first)", () => {
    let s = sealedByObjects(FULL_HEIGHT_OBJECT);
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "w8", status: "Destroyed" })).state;
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 8) });
    expect(r.ok).toBe(true);
  });
});
