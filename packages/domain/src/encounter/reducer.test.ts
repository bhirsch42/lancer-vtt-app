import { describe, expect, test } from "bun:test";
import { CommandError, unwrap, type Result } from "@lancer-vtt/shared";
import { hexKey } from "@lancer-vtt/space";
import { applyEncounter } from "./reducer";
import { CURRENT_ENCOUNTER_SCHEMA_VERSION, emptyEncounter } from "./migrate";
import { controlsCombatant, hexCell, squareCell, unactedOnSide, activeActor, isActor, isCharacter, sideOf, objectGroupMembers, rectContainsCell, roomContainsCell, roomFloorCells, roomVolume, roomBoundaryEdges, subtractRoomCells, ROOM_CELL_VOLUME_M3, UNPILOTED_STATUS, MAX_ANNOTATION_POINTS, freeActionUseKey, freeActionUses, encounterGround, reactionSlotOpen, canUseReaction } from "./types";
import { ableUnactedOnSide, activationCountsOnSide, isAble, maxActivations, openingSide, pcCountFor, perUnitState, roundComplete } from "./activation";
import { removeObjectGroupCommand } from "./objectGroups";
import { placements } from "./movement";
import { grantedAffordance } from "./model/affordance";
import type { Annotation, Cell, Combatant, EncounterState, Room, RoomRect, SitrepConfig, SitrepZone } from "./types";
import type { EncounterCommand } from "./commands";
import { customTerrainCell } from "./terrain";

const ACTOR = "actor-1";

/** The acting unit's per-turn budget (`activation.turn.budget`); throws if idle — tests
 * read it only when they've asserted/arranged an acting turn. */
function actingBudget(s: EncounterState) {
  if (s.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return s.activation.turn.budget;
}

/** Assert an `applyEncounter` result is an expected rejection (`ok: false`) — the
 * Result-channel form of a `.toThrow(CommandError)`. */
function expectRejected<V>(r: Result<V, CommandError>): CommandError {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("expected a rejection, got ok");
  expect(r.error).toBeInstanceOf(CommandError);
  return r.error;
}

/** A mech combatant fixture (has a heat track). */
function mech(id: string, name = id): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** An NPC combatant fixture (no heat track). */
function npc(id: string, name = id): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** An object combatant fixture — no character-ness at all. */
function object(id: string, name = id): Combatant {
  return {
    id,
    kind: "object",
    name,
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, maxStructure: undefined, maxStress: undefined, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * A drone combatant fixture — a non-actor CHARACTER: tech-targetable, saves at +0, but
 * excluded from activation. `controllerSlotId` defaults `null` (GM/NPC-owned); pass one for
 * a PC-owned drone — the one kind whose `sideOf` isn't purely kind-derived.
 */
function drone(id: string, controllerSlotId: string | null = null, name = id): Combatant {
  return {
    id,
    kind: "drone",
    name,
    base: {
      maxHp: 5,
      armor: 0,
      evasion: 10,
      edef: 8,
      speed: 0,
      size: 0.5,
      maxStructure: undefined,
      maxStress: undefined,
      // Mirrors `spawnDrone` — computed from the SAME `controllerSlotId` set below,
      // not a flat per-kind constant.
      allegiance: controllerSlotId != null ? "pc" : "npc",
    },
    current: { hp: 5, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId,
  };
}

/** A PC combatant fixture with an explicit `controllerSlotId` — `pcCountFor` counts
 * DISTINCT slots, so tests need to control which mechs share one. */
function mechWithSlot(id: string, slotId: string, name = id): Combatant {
  return { ...mech(id, name), controllerSlotId: slotId };
}

/** An ELITE-shaped NPC fixture — `base.extraActivations: 1`, hand-built (no spawn adapter;
 * these tests validate the engine only). */
function elite(id: string, name = id): Combatant {
  const base = npc(id, name);
  return { ...base, base: { ...base.base, extraActivations: 1 } };
}

/** An ULTRA-shaped NPC fixture — `base.activationsPctThreshold: threshold`, hand-built. */
function ultraNpc(id: string, threshold: number, name = id): Combatant {
  const base = npc(id, name);
  return { ...base, base: { ...base.base, activationsPctThreshold: threshold } };
}

/** Build an encounter with the given combatants added (in order). */
function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-hex");
  for (const c of cs) {
    const r = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c }));
    s = r.state;
  }
  return s;
}

/**
 * Round-trip assertion: applying `command` then its returned inverse must
 * restore the original state exactly (deep equality) — the core invariant, held by
 * every command's inverse.
 */
function expectRoundTrip(state: EncounterState, command: EncounterCommand): EncounterState {
  const fwd = unwrap(applyEncounter(state, command));
  const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
  expect(back.state).toEqual(state);
  return fwd.state;
}

describe("emptyEncounter", () => {
  test("fresh encounter shape", () => {
    const s = emptyEncounter("e", "Name");
    expect(s).toEqual({
      schemaVersion: CURRENT_ENCOUNTER_SCHEMA_VERSION,
      id: "e",
      name: "Name",
      gridMode: "2d-square",
      combatants: {},
      order: [],
      mapRadius: 8,
      terrain: {},
      edges: {},
      rooms: {},
      annotations: {},
      areaEffects: {},
      activation: { round: 1, activeSide: "pc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 },
    });
  });
});

describe("room geometry helpers (area / volume / membership)", () => {
  test("rectContainsCell — min-corner inclusive, far edge exclusive", () => {
    const rect = { x: 2, y: 3, w: 2, h: 2 }; // cells (2,3),(3,3),(2,4),(3,4)
    expect(rectContainsCell(rect, 2, 3)).toBe(true); // min corner
    expect(rectContainsCell(rect, 3, 4)).toBe(true); // far inclusive corner
    expect(rectContainsCell(rect, 4, 3)).toBe(false); // x == x+w (exclusive)
    expect(rectContainsCell(rect, 2, 5)).toBe(false); // y == y+h (exclusive)
    expect(rectContainsCell(rect, 1, 3)).toBe(false); // left of min
  });

  test("roomContainsCell — true when ANY rect covers the cell", () => {
    const room: Room = { id: "r", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 2, h: 2 }, { x: 5, y: 5, w: 1, h: 1 }] };
    expect(roomContainsCell(room, 1, 1)).toBe(true); // in first rect
    expect(roomContainsCell(room, 5, 5)).toBe(true); // in second rect
    expect(roomContainsCell(room, 3, 3)).toBe(false); // in neither
  });

  test("roomFloorCells dedupes overlapping rects (a union, never double-counted)", () => {
    // Two 2×2 rects overlapping in one cell (1,1): union = 4 + 4 − 1 = 7 cells.
    const room: Room = { id: "r", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 2, h: 2 }, { x: 1, y: 1, w: 2, h: 2 }] };
    expect(roomFloorCells(room)).toBe(7);
    // A single 2×3 rect → 6 cells; volume = 6 × 27 = 162 m³.
    const single: Room = { id: "s", name: "ROOM 2", rects: [{ x: 0, y: 0, w: 2, h: 3 }] };
    expect(roomFloorCells(single)).toBe(6);
    expect(roomVolume(single)).toBe(6 * ROOM_CELL_VOLUME_M3);
    expect(ROOM_CELL_VOLUME_M3).toBe(27);
  });

  test("roomBoundaryEdges — single 2×2 rect has 8 boundary edges (no interior)", () => {
    // A 2×2 solid square: perimeter is 4 sides × 2 edges = 8 unit edges, zero interior.
    const room: Room = { id: "r", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 2, h: 2 }] };
    const edges = roomBoundaryEdges(room);
    expect(edges.length).toBe(8);
  });

  test("roomBoundaryEdges — two abutting rects cancel their shared internal edge", () => {
    // Two 1×2 rects side-by-side forming a 2×2: each rect has 6 unit edges but the
    // two shared vertical edges (at x=1, y=0→1 and x=1, y=1→2) cancel. Result = 8.
    const side_by_side: Room = { id: "a", name: "ROOM A", rects: [{ x: 0, y: 0, w: 1, h: 2 }, { x: 1, y: 0, w: 1, h: 2 }] };
    const edges = roomBoundaryEdges(side_by_side);
    // Union = 2×2 rect → 8 boundary edges (same as a single 2×2).
    expect(edges.length).toBe(8);

    // Two 2×2 rects overlapping in one cell (1,1): union = 7 cells, perimeter = 16 edges.
    const overlapping: Room = { id: "b", name: "ROOM B", rects: [{ x: 0, y: 0, w: 2, h: 2 }, { x: 1, y: 1, w: 2, h: 2 }] };
    const oEdges = roomBoundaryEdges(overlapping);
    // Union is a Z-shaped 7-cell region: 3×3 grid minus the top-right and bottom-left corner cells.
    // Removing a corner cell from a rectangle adds 2 exposed edges but loses 2 boundary edges → net 0.
    // So perimeter = same as a 3×3 square = 12 unit edges.
    expect(oEdges.length).toBe(12);
    // Verify no interior edge survives: every edge should be on the union boundary.
    // Spot-check: the shared edge between (0,1)→(1,1) cells (y-axis, x=1, y=1..2) must NOT appear.
    const hasSharedInterior = oEdges.some(
      (e) =>
        ((e.x1 === 1 && e.y1 === 1 && e.x2 === 1 && e.y2 === 2) ||
         (e.x1 === 1 && e.y1 === 2 && e.x2 === 1 && e.y2 === 1)),
    );
    expect(hasSharedInterior).toBe(false);
  });
});

describe("subtractRoomCells (rect-set difference, re-compressed — Phase 2.1)", () => {
  /** Cell keys for a list of [x, y] pairs (the `"x,y"` convention subtractRoomCells uses). */
  const keys = (...pairs: [number, number][]): Set<string> => new Set(pairs.map(([x, y]) => `${x},${y}`));
  /** The full set of cell keys a `RoomRect[]` cover occupies — for asserting "covers exactly". */
  const cellsOf = (rects: RoomRect[]): Set<string> => {
    const s = new Set<string>();
    for (const r of rects) {
      for (let dy = 0; dy < r.h; dy++) for (let dx = 0; dx < r.w; dx++) s.add(`${r.x + dx},${r.y + dy}`);
    }
    return s;
  };
  /** Assert a cover is internally non-overlapping (no cell claimed twice). */
  const expectNoOverlap = (rects: RoomRect[]): void => {
    const seen = new Set<string>();
    let count = 0;
    for (const r of rects) {
      for (let dy = 0; dy < r.h; dy++) for (let dx = 0; dx < r.w; dx++) {
        seen.add(`${r.x + dx},${r.y + dy}`);
        count++;
      }
    }
    expect(seen.size).toBe(count); // every cell unique ⇒ no two rects overlap
  };

  test("carve-to-zero — removing every cell yields [] (the caller turns this into remove_room)", () => {
    const rects: RoomRect[] = [{ x: 0, y: 0, w: 2, h: 2 }];
    expect(subtractRoomCells(rects, keys([0, 0], [1, 0], [0, 1], [1, 1]))).toEqual([]);
  });

  test("full-overlap — removing a superset of the room's cells also yields []", () => {
    const rects: RoomRect[] = [{ x: 1, y: 1, w: 1, h: 1 }];
    // The removal box is bigger than the room; every room cell is covered ⇒ nothing survives.
    expect(subtractRoomCells(rects, keys([0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]))).toEqual([]);
  });

  test("hole-in-the-middle — a center cell removed from one 3×3 rect splits it into ≤4 rects", () => {
    const survivors = subtractRoomCells([{ x: 0, y: 0, w: 3, h: 3 }], keys([1, 1]));
    // Covers exactly the 8 surviving cells, the hole (1,1) is NOT covered, rects don't overlap.
    expect(survivors.length).toBeLessThanOrEqual(4);
    expectNoOverlap(survivors);
    expect(cellsOf(survivors).has("1,1")).toBe(false);
    expect(cellsOf(survivors)).toEqual(
      cellsOf([{ x: 0, y: 0, w: 3, h: 3 }]).difference(keys([1, 1])),
    );
  });

  test("carving across multiple rects — a removal spanning two rects re-compresses to a clean cover", () => {
    // Two 2×2 rects side by side forming a 2×4 strip; remove the two middle columns' top row.
    const rects: RoomRect[] = [{ x: 0, y: 0, w: 2, h: 2 }, { x: 2, y: 0, w: 2, h: 2 }];
    const survivors = subtractRoomCells(rects, keys([1, 0], [2, 0]));
    expectNoOverlap(survivors);
    // Original 8 cells minus the two removed = 6 surviving cells, covered exactly.
    expect(cellsOf(survivors)).toEqual(cellsOf(rects).difference(keys([1, 0], [2, 0])));
  });

  test("no-op carve — removing cells the room doesn't contain preserves its area (re-compressed)", () => {
    const rects: RoomRect[] = [{ x: 0, y: 0, w: 2, h: 3 }];
    const survivors = subtractRoomCells(rects, keys([100, 100]));
    // A solid rect re-compresses back to a single rect covering the same cells.
    expect(survivors).toEqual([{ x: 0, y: 0, w: 2, h: 3 }]);
  });

  test("re-compression — overlapping input rects are covered by a non-overlapping output", () => {
    // The 7-cell Z-union (two 2×2 rects overlapping at (1,1)), nothing removed.
    const rects: RoomRect[] = [{ x: 0, y: 0, w: 2, h: 2 }, { x: 1, y: 1, w: 2, h: 2 }];
    const survivors = subtractRoomCells(rects, new Set());
    expectNoOverlap(survivors);
    expect(cellsOf(survivors)).toEqual(cellsOf(rects)); // same 7 cells, now disjoint rects
  });
});

describe("set_room / remove_room (rooms — purely visual)", () => {
  const ROOM = { id: "room-1", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 2, h: 3 }] };

  test("set_room creates a new room; inverse removes it (round-trip)", () => {
    const s0 = emptyEncounter("e", "n");
    const fwd = unwrap(applyEncounter(s0, { type: "set_room", actorId: ACTOR, room: ROOM }));
    expect(fwd.state.rooms).toEqual({ "room-1": ROOM });
    // The inverse of a CREATE is a remove (it was new).
    expect(fwd.inverse).toEqual({ type: "remove_room", actorId: ACTOR, roomId: "room-1" });
    expectRoundTrip(s0, { type: "set_room", actorId: ACTOR, room: ROOM });
  });

  test("set_room replaces an existing room (rename / union-extend); inverse restores the prior", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "set_room", actorId: ACTOR, room: ROOM })).state;
    // Union-extend: same id, an extra rect appended (the start-cell union builds this at the call site).
    const extended = { ...ROOM, rects: [...ROOM.rects, { x: 5, y: 5, w: 1, h: 1 }] };
    const fwd = unwrap(applyEncounter(s0, { type: "set_room", actorId: ACTOR, room: extended }));
    expect(fwd.state.rooms!["room-1"]!.rects).toHaveLength(2);
    // The inverse of a REPLACE restores the prior room exactly.
    expect(fwd.inverse).toEqual({ type: "set_room", actorId: ACTOR, room: ROOM });
    expectRoundTrip(s0, { type: "set_room", actorId: ACTOR, room: extended });
    // A rename round-trips too.
    expectRoundTrip(s0, { type: "set_room", actorId: ACTOR, room: { ...ROOM, name: "Bridge" } });
  });

  test("remove_room removes by id; inverse re-adds it (round-trip)", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "set_room", actorId: ACTOR, room: ROOM })).state;
    const fwd = unwrap(applyEncounter(s0, { type: "remove_room", actorId: ACTOR, roomId: "room-1" }));
    expect(fwd.state.rooms).toEqual({});
    expect(fwd.inverse).toEqual({ type: "set_room", actorId: ACTOR, room: ROOM });
    expectRoundTrip(s0, { type: "remove_room", actorId: ACTOR, roomId: "room-1" });
  });

  test("remove_room rejects an unknown id (state unchanged)", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, { type: "remove_room", actorId: ACTOR, roomId: "ghost" });
    expectRejected(r);
  });

  test("rooms never touch movement/sight — a room over a cell does not block a placed unit", () => {
    // Purely-visual proof: a room covering (1,1) leaves the cell freely placeable (no mechanical fallout).
    let s = unwrap(applyEncounter(emptyEncounter("e", "sq", "2d-square"), { type: "add_combatant", actorId: ACTOR, combatant: mech("m1") })).state;
    s = unwrap(applyEncounter(s, { type: "set_room", actorId: ACTOR, room: { id: "r", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 3, h: 3 }] } })).state;
    const placed = applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: { grid: "square", x: 1, y: 1 } });
    expect(placed.ok).toBe(true);
  });
});

describe("add_annotation / remove_annotation / set_annotation (annotations — purely visual, player-writable)", () => {
  const STROKE: Annotation = {
    id: "anno-1",
    kind: "polyline",
    points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }],
    color: "cyan",
    authorSlotId: "alice",
  };

  test("add_annotation creates a new annotation; inverse removes it (round-trip)", () => {
    const s0 = emptyEncounter("e", "n");
    const fwd = unwrap(applyEncounter(s0, { type: "add_annotation", actorId: ACTOR, annotation: STROKE }));
    expect(fwd.state.annotations).toEqual({ "anno-1": STROKE });
    expect(fwd.inverse).toEqual({ type: "remove_annotation", actorId: ACTOR, annotationId: "anno-1" });
    expectRoundTrip(s0, { type: "add_annotation", actorId: ACTOR, annotation: STROKE });
  });

  test("add_annotation rejects a duplicate id (state unchanged) — use set_annotation to replace", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "add_annotation", actorId: ACTOR, annotation: STROKE })).state;
    const r = applyEncounter(s0, { type: "add_annotation", actorId: ACTOR, annotation: { ...STROKE, color: "amber" } });
    expectRejected(r);
    expect(s0.annotations).toEqual({ "anno-1": STROKE });
  });

  test("remove_annotation removes by id; inverse re-adds it (round-trip)", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "add_annotation", actorId: ACTOR, annotation: STROKE })).state;
    const fwd = unwrap(applyEncounter(s0, { type: "remove_annotation", actorId: ACTOR, annotationId: "anno-1" }));
    expect(fwd.state.annotations).toEqual({});
    expect(fwd.inverse).toEqual({ type: "add_annotation", actorId: ACTOR, annotation: STROKE });
    expectRoundTrip(s0, { type: "remove_annotation", actorId: ACTOR, annotationId: "anno-1" });
  });

  test("remove_annotation rejects an unknown id (state unchanged)", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, { type: "remove_annotation", actorId: ACTOR, annotationId: "ghost" });
    expectRejected(r);
  });

  test("set_annotation replaces (recolor) an existing annotation; inverse restores the prior (set↔set-prior)", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "add_annotation", actorId: ACTOR, annotation: STROKE })).state;
    const recolored: Annotation = { ...STROKE, color: "pink" };
    const fwd = unwrap(applyEncounter(s0, { type: "set_annotation", actorId: ACTOR, annotation: recolored }));
    expect(fwd.state.annotations!["anno-1"]!.color).toBe("pink");
    expect(fwd.inverse).toEqual({ type: "set_annotation", actorId: ACTOR, annotation: STROKE });
    expectRoundTrip(s0, { type: "set_annotation", actorId: ACTOR, annotation: recolored });
  });

  test("set_annotation rejects an unknown id (state unchanged) — add_annotation is the creation path", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, { type: "set_annotation", actorId: ACTOR, annotation: STROKE });
    expectRejected(r);
  });

  test("the point cap (256) is enforced on add_annotation and set_annotation, not remove_annotation", () => {
    const atCap: Annotation = { ...STROKE, id: "cap-ok", points: Array.from({ length: MAX_ANNOTATION_POINTS }, (_, i) => ({ x: i, y: 0 })) };
    const overCap: Annotation = { ...STROKE, id: "cap-bad", points: Array.from({ length: MAX_ANNOTATION_POINTS + 1 }, (_, i) => ({ x: i, y: 0 })) };

    // A pathological stroke sitting exactly at the cap is accepted.
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "add_annotation", actorId: ACTOR, annotation: atCap })).state;
    expect(s0.annotations!["cap-ok"]!.points).toHaveLength(MAX_ANNOTATION_POINTS);

    // One point over the cap is a hard reject on add_annotation.
    expectRejected(applyEncounter(emptyEncounter("e", "n"), { type: "add_annotation", actorId: ACTOR, annotation: overCap }));

    // And on set_annotation (recoloring/rewriting an existing one past the cap).
    expectRejected(applyEncounter(s0, { type: "set_annotation", actorId: ACTOR, annotation: { ...atCap, points: overCap.points } }));

    // remove_annotation never looks at points at all — it removes the at-cap stroke fine.
    const removed = unwrap(applyEncounter(s0, { type: "remove_annotation", actorId: ACTOR, annotationId: "cap-ok" }));
    expect(removed.state.annotations).toEqual({});
  });

  test("annotations never touch movement/sight — an annotation over a cell does not block a placed unit", () => {
    // Purely-visual proof, mirroring the room case above: an annotation drawn across (1,1)
    // leaves the cell freely placeable (no mechanical fallout).
    let s = unwrap(applyEncounter(emptyEncounter("e", "sq", "2d-square"), { type: "add_combatant", actorId: ACTOR, combatant: mech("m1") })).state;
    s = unwrap(applyEncounter(s, { type: "add_annotation", actorId: ACTOR, annotation: STROKE })).state;
    const placed = applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: { grid: "square", x: 1, y: 1 } });
    expect(placed.ok).toBe(true);
  });
});

describe("rename_encounter / set_grid_mode (encounter meta)", () => {
  test("rename_encounter sets name, inverse restores prior", () => {
    const s0 = emptyEncounter("e", "Old");
    const r = unwrap(applyEncounter(s0, { type: "rename_encounter", actorId: ACTOR, name: "  New Name  " }));
    expect(r.state.name).toBe("New Name"); // trimmed
    expect(r.inverse).toEqual({ type: "rename_encounter", actorId: ACTOR, name: "Old" });
    const back = unwrap(applyEncounter(r.state, r.inverse as EncounterCommand));
    expect(back.state.name).toBe("Old");
  });

  test("rename_encounter rejects an empty name", () => {
    const s0 = emptyEncounter("e", "Old");
    const r = applyEncounter(s0, { type: "rename_encounter", actorId: ACTOR, name: "   " });
    expect(r.ok).toBe(false);
  });

  test("set_grid_mode sets the mode, inverse restores prior", () => {
    const s0 = emptyEncounter("e", "n"); // defaults to 2d-square
    const r = unwrap(applyEncounter(s0, { type: "set_grid_mode", actorId: ACTOR, gridMode: "2d-hex" }));
    expect(r.state.gridMode).toBe("2d-hex");
    expect(r.inverse).toEqual({ type: "set_grid_mode", actorId: ACTOR, gridMode: "2d-square" });
    const back = unwrap(applyEncounter(r.state, r.inverse as EncounterCommand));
    expect(back.state.gridMode).toBe("2d-square");
  });

  test("set_grid_mode rejects an unknown mode", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, { type: "set_grid_mode", actorId: ACTOR, gridMode: "isometric" as never });
    expect(r.ok).toBe(false);
  });

  test("resize_grid sets width/height; inverse restores the prior (inscribed-disk default)", () => {
    const s0 = emptyEncounter("e", "n"); // mapRadius 8 ⇒ default extent 17×17
    const r = unwrap(applyEncounter(s0, { type: "resize_grid", actorId: ACTOR, width: 24, height: 12 }));
    expect(r.state.gridWidth).toBe(24);
    expect(r.state.gridHeight).toBe(12);
    expect(r.state.mapRadius).toBe(8); // hex bound untouched
    // first-ever resize: inverse restores the effective prior extent, not `undefined`
    expect(r.inverse).toEqual({ type: "resize_grid", actorId: ACTOR, width: 17, height: 17 });
    const back = unwrap(applyEncounter(r.state, r.inverse as EncounterCommand));
    expect(back.state.gridWidth).toBe(17);
    expect(back.state.gridHeight).toBe(17);
  });

  test("resize_grid rejects a non-integer, out-of-range, or degenerate dimension", () => {
    const s0 = emptyEncounter("e", "n");
    expect(applyEncounter(s0, { type: "resize_grid", actorId: ACTOR, width: 0, height: 10 }).ok).toBe(false);
    expect(applyEncounter(s0, { type: "resize_grid", actorId: ACTOR, width: 10, height: 65 }).ok).toBe(false);
    expect(applyEncounter(s0, { type: "resize_grid", actorId: ACTOR, width: 4.5, height: 10 }).ok).toBe(false);
  });

  // The GM-facing set-environment command — the `scene_environment` predicate is
  // unreachable without it.
  test("set_environment sets the tag, inverse restores prior (undefined)", () => {
    const s0 = emptyEncounter("e", "n");
    expect(s0.environment).toBeUndefined();
    const r = unwrap(applyEncounter(s0, { type: "set_environment", actorId: ACTOR, environment: "zero_g" }));
    expect(r.state.environment).toBe("zero_g");
    expect(r.inverse).toEqual({ type: "set_environment", actorId: ACTOR, environment: null });
    const back = unwrap(applyEncounter(r.state, r.inverse as EncounterCommand));
    expect(back.state.environment).toBeUndefined();
  });

  test("set_environment round-trips a change between two known values, inverse restores the prior one", () => {
    const s0 = unwrap(
      applyEncounter(emptyEncounter("e", "n"), { type: "set_environment", actorId: ACTOR, environment: "zero_g" }),
    ).state;
    const r = unwrap(applyEncounter(s0, { type: "set_environment", actorId: ACTOR, environment: "underwater" }));
    expect(r.state.environment).toBe("underwater");
    expect(r.inverse).toEqual({ type: "set_environment", actorId: ACTOR, environment: "zero_g" });
    const back = unwrap(applyEncounter(r.state, r.inverse as EncounterCommand));
    expect(back.state.environment).toBe("zero_g");
  });

  test("set_environment { environment: null } clears an already-set tag", () => {
    const s0 = unwrap(
      applyEncounter(emptyEncounter("e", "n"), { type: "set_environment", actorId: ACTOR, environment: "underwater" }),
    ).state;
    const r = unwrap(applyEncounter(s0, { type: "set_environment", actorId: ACTOR, environment: null }));
    expect(r.state.environment).toBeUndefined();
    expect(r.inverse).toEqual({ type: "set_environment", actorId: ACTOR, environment: "underwater" });
  });

  test("set_environment rejects an unknown environment string", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, { type: "set_environment", actorId: ACTOR, environment: "vacuum" as never });
    expect(r.ok).toBe(false);
  });
});

describe("set_ground", () => {
  test("an unset encounter paints forest floor; set_ground sets the ground and its inverse clears it", () => {
    const s0 = emptyEncounter("e", "n");
    expect(encounterGround(s0)).toBe("forest-floor");
    const r = unwrap(applyEncounter(s0, { type: "set_ground", actorId: ACTOR, ground: "deck" }));
    expect(r.state.ground).toBe("deck");
    expect(r.inverse).toEqual({ type: "set_ground", actorId: ACTOR, ground: null });
    const back = unwrap(applyEncounter(r.state, r.inverse as EncounterCommand));
    expect(back.state.ground).toBeUndefined();
    expect(encounterGround(back.state)).toBe("forest-floor");
  });

  test("a change between two grounds inverts to the prior one; null clears", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "set_ground", actorId: ACTOR, ground: "dust" })).state;
    const r = unwrap(applyEncounter(s0, { type: "set_ground", actorId: ACTOR, ground: "deck" }));
    expect(r.inverse).toEqual({ type: "set_ground", actorId: ACTOR, ground: "dust" });
    const cleared = unwrap(applyEncounter(r.state, { type: "set_ground", actorId: ACTOR, ground: null }));
    expect(cleared.state.ground).toBeUndefined();
    expect(cleared.inverse).toEqual({ type: "set_ground", actorId: ACTOR, ground: "deck" });
  });

  test("an unknown ground is rejected", () => {
    expect(applyEncounter(emptyEncounter("e", "n"), { type: "set_ground", actorId: ACTOR, ground: "lava" as never }).ok).toBe(false);
  });
});

describe("set_sitrep", () => {
  const controlZone: SitrepZone = { id: "z1", kind: "control", rects: [{ x: 0, y: 0, w: 4, h: 4 }] };
  const controlSitrep: SitrepConfig = { type: "control", zones: [controlZone], roundLimit: 6 };
  const holdoutSitrep: SitrepConfig = {
    type: "holdout",
    zones: [{ id: "z1", kind: "control", rects: [{ x: 3, y: 3, w: 10, h: 5 }] }],
    roundLimit: 6,
  };

  test("absent sitrep ⇒ deathmatch (a fresh encounter carries neither field)", () => {
    const s0 = emptyEncounter("e", "n");
    expect(s0.sitrep).toBeUndefined();
    expect(s0.sitrepProgress).toBeUndefined();
  });

  test("authors a Control sitrep and seeds sitrepProgress { pc: 0, npc: 0 }", () => {
    const s0 = emptyEncounter("e", "n");
    const r = unwrap(applyEncounter(s0, { type: "set_sitrep", actorId: ACTOR, sitrep: controlSitrep }));
    expect(r.state.sitrep).toEqual(controlSitrep);
    expect(r.state.sitrepProgress).toEqual({ scores: { pc: 0, npc: 0 } });
  });

  test("authors a non-Control sitrep (Holdout) and leaves sitrepProgress absent", () => {
    const s0 = emptyEncounter("e", "n");
    const r = unwrap(applyEncounter(s0, { type: "set_sitrep", actorId: ACTOR, sitrep: holdoutSitrep }));
    expect(r.state.sitrep).toEqual(holdoutSitrep);
    expect(r.state.sitrepProgress).toBeUndefined();
  });

  test("round-trip: author then read back exactly, for every seeded sitrep type", () => {
    for (const sitrep of [controlSitrep, holdoutSitrep]) {
      const s0 = emptyEncounter("e", "n");
      const r = unwrap(applyEncounter(s0, { type: "set_sitrep", actorId: ACTOR, sitrep }));
      expect(r.state.sitrep).toEqual(sitrep);
    }
  });

  test("undo restores the prior (unset) sitrep + sitrepProgress exactly", () => {
    const s0 = emptyEncounter("e", "n");
    expectRoundTrip(s0, { type: "set_sitrep", actorId: ACTOR, sitrep: controlSitrep });
  });

  test("undo restores the prior sitrep + sitrepProgress across a re-author (Control → Holdout)", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "set_sitrep", actorId: ACTOR, sitrep: controlSitrep })).state;
    expect(s0.sitrepProgress).toEqual({ scores: { pc: 0, npc: 0 } });
    expectRoundTrip(s0, { type: "set_sitrep", actorId: ACTOR, sitrep: holdoutSitrep });
  });

  test("{ sitrep: null } clears back to deathmatch — sitrep AND sitrepProgress both gone", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "set_sitrep", actorId: ACTOR, sitrep: controlSitrep })).state;
    expect(s0.sitrepProgress).toEqual({ scores: { pc: 0, npc: 0 } });
    const r = unwrap(applyEncounter(s0, { type: "set_sitrep", actorId: ACTOR, sitrep: null }));
    expect(r.state.sitrep).toBeUndefined();
    expect(r.state.sitrepProgress).toBeUndefined();
    expect(r.inverse).toEqual({ type: "set_sitrep", actorId: ACTOR, sitrep: controlSitrep });
  });

  test("clear's inverse round-trips back to the exact prior sitrep + sitrepProgress", () => {
    const s0 = unwrap(applyEncounter(emptyEncounter("e", "n"), { type: "set_sitrep", actorId: ACTOR, sitrep: controlSitrep })).state;
    expectRoundTrip(s0, { type: "set_sitrep", actorId: ACTOR, sitrep: null });
  });

  test("clearing an already-unset sitrep is a no-op round-trip", () => {
    const s0 = emptyEncounter("e", "n");
    expectRoundTrip(s0, { type: "set_sitrep", actorId: ACTOR, sitrep: null });
  });

  test("rejects an unknown sitrep type", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, {
      type: "set_sitrep",
      actorId: ACTOR,
      sitrep: { ...controlSitrep, type: "deathmatch" as never },
    });
    expect(r.ok).toBe(false);
  });

  test("rejects a non-positive roundLimit", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, {
      type: "set_sitrep",
      actorId: ACTOR,
      sitrep: { ...controlSitrep, roundLimit: 0 },
    });
    expect(r.ok).toBe(false);
  });

  test("rejects a non-integer roundLimit", () => {
    const s0 = emptyEncounter("e", "n");
    const r = applyEncounter(s0, {
      type: "set_sitrep",
      actorId: ACTOR,
      sitrep: { ...controlSitrep, roundLimit: 6.5 },
    });
    expect(r.ok).toBe(false);
  });
});

describe("add_combatant / remove_combatant", () => {
  test("add appends to combatants + order", () => {
    const s0 = emptyEncounter("e", "n");
    const r = unwrap(applyEncounter(s0, { type: "add_combatant", actorId: ACTOR, combatant: mech("m1") }));
    expect(r.state.combatants["m1"]).toEqual(mech("m1"));
    expect(r.state.order).toEqual(["m1"]);
    expect(r.events).toEqual([{ type: "encounter_changed", combatantId: "m1" }]);
  });

  test("add rejects a duplicate id", () => {
    const s = withCombatants(mech("m1"));
    expectRejected(
      applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: mech("m1") }),
    );
  });

  test("add inverse round-trips", () => {
    const s0 = emptyEncounter("e", "n");
    expectRoundTrip(s0, { type: "add_combatant", actorId: ACTOR, combatant: mech("m1") });
  });

  test("remove unknown combatant rejected", () => {
    const s = emptyEncounter("e", "n");
    expectRejected(
      applyEncounter(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "nope" }),
    );
  });

  test("remove inverse restores the combatant at its order position", () => {
    const s = withCombatants(mech("m1"), mech("m2"), mech("m3"));
    // Remove the middle one; round-trip must put m2 back at index 1.
    expectRoundTrip(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "m2" });
  });

  // ── remove keeps `order` stable; no turn-pointer bookkeeping ───────────────────
  // There is no turn pointer — `order` is stable display order, and remove/restore
  // must round-trip it (and the whole state) exactly.

  test("remove keeps the surrounding display order intact", () => {
    const s = withCombatants(mech("m1"), mech("m2"), mech("m3"));
    const r = unwrap(applyEncounter(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "m1" }));
    expect(r.state.order).toEqual(["m2", "m3"]);
  });

  test("remove inverse round-trips the whole state exactly (order included)", () => {
    const s = withCombatants(mech("m1"), mech("m2"), mech("m3"));
    // Remove the middle one; round-trip must restore [m1,m2,m3] deep-equal.
    const fwd = unwrap(applyEncounter(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "m2" }));
    expect(fwd.state.order).toEqual(["m1", "m3"]);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  test("remove undo↔redo round-trips exactly (remove -> restore -> remove)", () => {
    const s = withCombatants(mech("m1"), mech("m2"), mech("m3"));
    const remove1 = unwrap(applyEncounter(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "m1" }));
    const restore = unwrap(applyEncounter(remove1.state, remove1.inverse)); // undo
    expect(restore.state).toEqual(s);
    const remove2 = unwrap(applyEncounter(restore.state, restore.inverse)); // redo
    expect(remove2.state).toEqual(remove1.state); // redo lands on the same post-remove state
  });
});

describe("set_hp", () => {
  test("sets within bounds + inverse round-trips", () => {
    const s = withCombatants(mech("m1"));
    const fwd = expectRoundTrip(s, { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: 4 });
    expect(fwd.combatants["m1"]!.current.hp).toBe(4);
  });

  test("clamps below 0 to 0", () => {
    const s = withCombatants(mech("m1"));
    const r = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: -5 }));
    expect(r.state.combatants["m1"]!.current.hp).toBe(0);
  });

  test("clamps above maxHp to maxHp", () => {
    const s = withCombatants(mech("m1"));
    const r = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: 999 }));
    expect(r.state.combatants["m1"]!.current.hp).toBe(10);
  });

  test("unknown combatant rejected", () => {
    const s = emptyEncounter("e", "n");
    expectRejected(
      applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "x", hp: 1 }),
    );
  });

  test("non-finite hp rejected", () => {
    const s = withCombatants(mech("m1"));
    expectRejected(
      applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: NaN }),
    );
  });

  test("clamped set's inverse restores the true prior value (not the clamped input)", () => {
    let s = withCombatants(mech("m1")); // hp 10
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: 3 })).state;
    // Now over-clamp upward; inverse should restore 3, not 999.
    const fwd = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: 999 }));
    expect(fwd.inverse).toEqual({ type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: 3 });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.combatants["m1"]!.current.hp).toBe(3);
  });
});

describe("set_heat", () => {
  test("mech: sets within bounds + inverse round-trips", () => {
    const s = withCombatants(mech("m1"));
    const fwd = expectRoundTrip(s, { type: "set_heat", actorId: ACTOR, combatantId: "m1", heat: 3 });
    expect(fwd.combatants["m1"]!.current.heat).toBe(3);
  });

  test("mech: clamps to maxHeat", () => {
    const s = withCombatants(mech("m1"));
    const r = unwrap(applyEncounter(s, { type: "set_heat", actorId: ACTOR, combatantId: "m1", heat: 99 }));
    expect(r.state.combatants["m1"]!.current.heat).toBe(6);
  });

  test("npc: rejected — no heat track", () => {
    const s = withCombatants(npc("n1"));
    expectRejected(
      applyEncounter(s, { type: "set_heat", actorId: ACTOR, combatantId: "n1", heat: 1 }),
    );
  });
});

describe("set_affordance_state", () => {
  const smoke = grantedAffordance("ms_pattern_a_smoke_charges", 0, {
    limited: { max: 3, pool: "ms_pattern_a_smoke_charges" },
  });
  const pooledMech = (): Combatant => {
    const m = mech("m1");
    return { ...m, base: { ...m.base, affordances: [smoke] } };
  };

  test("a pooled affordance key writes its uses to the pool slot the cap readers read; its discharge stays on the key", () => {
    const s = withCombatants(pooledMech());
    const fwd = expectRoundTrip(s, {
      type: "set_affordance_state", actorId: ACTOR, combatantId: "m1", key: smoke.key, entry: { uses: 3, discharged: true },
    });
    expect(fwd.combatants["m1"]!.current.affordanceState).toEqual({
      ms_pattern_a_smoke_charges: { uses: 3 },
      [smoke.key]: { discharged: true },
    });
    const cleared = unwrap(applyEncounter(fwd, { type: "set_affordance_state", actorId: ACTOR, combatantId: "m1", key: smoke.key }));
    expect(cleared.state.combatants["m1"]!.current.affordanceState).toBeUndefined();
  });

  test("a key not in the frozen table is written as given", () => {
    const s = withCombatants(pooledMech());
    const r = unwrap(applyEncounter(s, { type: "set_affordance_state", actorId: ACTOR, combatantId: "m1", key: "w0", entry: { discharged: true } }));
    expect(r.state.combatants["m1"]!.current.affordanceState).toEqual({ w0: { discharged: true } });
  });
});

describe("set_weapon_loaded (the GM reload setter, decisions/0209)", () => {
  const rifle = { id: "w_rifle", instanceId: "0:0", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range" as const, val: 10 }] };
  const armed = (): Combatant => {
    const m = mech("m1");
    return { ...m, base: { ...m.base, weapons: [{ ...rifle, loading: true }, { ...rifle, instanceId: "0:1", name: "Plain Rifle" }] }, current: { ...m.current, resources: { "loaded:0:0": 0 } } };
  };

  test("reloads a spent Loading weapon and unloads it again; each inverse round-trips", () => {
    const s = withCombatants(armed());
    const reloaded = expectRoundTrip(s, { type: "set_weapon_loaded", actorId: ACTOR, combatantId: "m1", weapon: "0:0", loaded: true });
    expect(reloaded.combatants["m1"]!.current.resources?.["loaded:0:0"]).toBe(1);
    const spent = expectRoundTrip(reloaded, { type: "set_weapon_loaded", actorId: ACTOR, combatantId: "m1", weapon: "0:0", loaded: false });
    expect(spent.combatants["m1"]!.current.resources?.["loaded:0:0"]).toBe(0);
  });

  test("a weapon that isn't Loading, or isn't carried, is rejected", () => {
    const s = withCombatants(armed());
    expect(expectRejected(applyEncounter(s, { type: "set_weapon_loaded", actorId: ACTOR, combatantId: "m1", weapon: "0:1", loaded: true })).message).toContain("not a Loading weapon");
    expect(expectRejected(applyEncounter(s, { type: "set_weapon_loaded", actorId: ACTOR, combatantId: "m1", weapon: "9:9", loaded: true })).message).toContain(`no weapon "9:9"`);
  });
});

describe("apply_status / remove_status", () => {
  test("apply adds + inverse round-trips", () => {
    const s = withCombatants(mech("m1"));
    const fwd = expectRoundTrip(s, {
      type: "apply_status",
      actorId: ACTOR,
      combatantId: "m1",
      status: "Lock On",
    });
    expect(fwd.combatants["m1"]!.statuses).toEqual([{ name: "Lock On", expiry: { kind: "until_removed" } }]);
  });

  test("apply duplicate rejected", () => {
    let s = withCombatants(mech("m1"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "m1", status: "Impaired" })).state;
    expectRejected(
      applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "m1", status: "Impaired" }),
    );
  });

  test("remove absent status rejected", () => {
    const s = withCombatants(mech("m1"));
    expectRejected(
      applyEncounter(s, { type: "remove_status", actorId: ACTOR, combatantId: "m1", status: "Prone" }),
    );
  });

  test("remove present status inverse round-trips", () => {
    let s = withCombatants(mech("m1"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "m1", status: "Prone" })).state;
    expectRoundTrip(s, { type: "remove_status", actorId: ACTOR, combatantId: "m1", status: "Prone" });
  });

  // The manual tier carries `source` on `apply_status`, mirroring `partner` — a GM-applied
  // status can carry an applying combatant, so a source-scoped third-party mark (e.g. the
  // Exemplar's Mark) can be stood up by the manual/CLI tier, not just auto-stamped by
  // `add_status`.
  test("apply_status with source stamps the instance's source + inverse round-trips", () => {
    const s = withCombatants(mech("m1"), mech("exemplar"));
    const fwd = expectRoundTrip(s, {
      type: "apply_status",
      actorId: ACTOR,
      combatantId: "m1",
      status: "Exemplar's Mark",
      source: "exemplar",
    });
    expect(fwd.combatants["m1"]!.statuses).toEqual([
      { name: "Exemplar's Mark", expiry: { kind: "until_removed" }, source: "exemplar" },
    ]);
  });

  test("apply_status without source omits it (the pre-existing default, unaffected)", () => {
    const s = withCombatants(mech("m1"));
    const fwd = expectRoundTrip(s, { type: "apply_status", actorId: ACTOR, combatantId: "m1", status: "Impaired" });
    expect(fwd.combatants["m1"]!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "until_removed" } }]);
  });

  test("remove present status with a source carries it onto the inverse verbatim (byte-stable undo)", () => {
    let s = withCombatants(mech("m1"), mech("exemplar"));
    s = unwrap(
      applyEncounter(s, {
        type: "apply_status",
        actorId: ACTOR,
        combatantId: "m1",
        status: "Exemplar's Mark",
        source: "exemplar",
      }),
    ).state;
    expectRoundTrip(s, { type: "remove_status", actorId: ACTOR, combatantId: "m1", status: "Exemplar's Mark" });
  });
});

describe("set_combatant_name", () => {
  test("renames + inverse round-trips", () => {
    const s = withCombatants(mech("m1", "Old"));
    const fwd = expectRoundTrip(s, {
      type: "set_combatant_name",
      actorId: ACTOR,
      combatantId: "m1",
      name: "New",
    });
    expect(fwd.combatants["m1"]!.name).toBe("New");
  });
});

describe("order_combatants", () => {
  test("reorders + inverse round-trips", () => {
    const s = withCombatants(mech("m1"), mech("m2"), mech("m3"));
    const fwd = expectRoundTrip(s, {
      type: "order_combatants",
      actorId: ACTOR,
      order: ["m3", "m1", "m2"],
    });
    expect(fwd.order).toEqual(["m3", "m1", "m2"]);
  });

  test("non-permutation (missing id) rejected", () => {
    const s = withCombatants(mech("m1"), mech("m2"));
    expectRejected(
      applyEncounter(s, { type: "order_combatants", actorId: ACTOR, order: ["m1"] }),
    );
  });

  test("non-permutation (extra/unknown id) rejected", () => {
    const s = withCombatants(mech("m1"), mech("m2"));
    expectRejected(
      applyEncounter(s, { type: "order_combatants", actorId: ACTOR, order: ["m1", "m2", "ghost"] }),
    );
  });

  test("non-permutation (duplicate id) rejected", () => {
    const s = withCombatants(mech("m1"), mech("m2"));
    expectRejected(
      applyEncounter(s, { type: "order_combatants", actorId: ACTOR, order: ["m1", "m1"] }),
    );
  });
});

// ── RAW activation machine: hard-enforced two-phase turns ───────────────────────────

/** Activate `id` then immediately end its turn (a full RAW turn). Asserts both legal. */
function takeTurn(state: EncounterState, id: string): EncounterState {
  let s = unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: id })).state;
  return s;
}

describe("activate_unit / end_turn — two-phase, hard-enforced (decisions/0034)", () => {
  test("a fresh encounter opens players-first, nobody mid-turn, nobody acted", () => {
    const s = withCombatants(mech("m1"), npc("n1"));
    expect(s.activation).toEqual({ round: 1, activeSide: "pc", activated: [], reactionSlot: {}, reactionUses: {}, actionRoundUses: {}, turn: { phase: "idle" }, heldActions: {}, activationsUsed: {}, turnOrdinal: 0 });
  });

  test("activate_unit sets the acting turn, does NOT flip side or add to activated", () => {
    let s = withCombatants(mech("m1"), npc("n1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    expect(activeActor(s.activation)).toBe("m1");
    expect(s.activation.turn).toEqual({ phase: "acting", actor: "m1", budget: { actions: 2, move: 4, actionUses: {}, protocolUses: {}, spent: { actions: 0, move: 0 } } });
    expect(s.activation.activated).toEqual([]); // not yet ended
    expect(s.activation.activeSide).toBe("pc"); // side only flips on end_turn
  });

  test("end_turn adds to activated, returns the turn to idle, flips the side", () => {
    let s = withCombatants(mech("m1"), npc("n1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "m1" })).state;
    expect(s.activation.turn.phase).toBe("idle");
    expect(s.activation.activated).toEqual(["m1"]);
    expect(s.activation.activeSide).toBe("npc"); // flipped after the PC's turn ended
  });

  // ── activate_unit rejects (hard enforcement) ──────────────────────────────────
  test("activate_unit rejects an off-side unit (strict R4 alternation)", () => {
    // Active side is PC; activating the NPC is rejected.
    const s = withCombatants(mech("p1"), npc("e1"));
    expectRejected(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" }));
  });

  test("activate_unit rejects while another unit is mid-turn", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    // p2 is on-side and un-acted, but p1 is mid-turn → rejected.
    expectRejected(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p2" }));
  });

  test("activate_unit rejects an already-acted unit", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = takeTurn(s, "p1"); // p1 acts; side → npc
    s = takeTurn(s, "e1"); // e1 acts; side → pc (p2 still un-acted)
    expect(s.activation.activeSide).toBe("pc");
    // p1 already acted this round → rejected even though it's PC's turn.
    expectRejected(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" }));
  });

  test("activate_unit rejects a dead (0 HP) unit", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "p1", hp: 0 })).state;
    expectRejected(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" }));
  });

  // Unpiloted excludes a mech from activation entirely, mirroring the Destroyed/dead
  // exclusions above — `isAble`-level, not a special case here.
  test("activate_unit rejects an Unpiloted mech (isAble excludes it, D3)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: UNPILOTED_STATUS, partner: "on-foot-1" })).state;
    expect(isAble(s.combatants.p1!)).toBe(false);
    expectRejected(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" }));
  });

  test("an Unpiloted mech never blocks round completion (mirrors a dead/destroyed unit)", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: UNPILOTED_STATUS, partner: "on-foot-1" })).state;
    expect(ableUnactedOnSide(s, "pc")).toEqual([s.combatants.p2!]); // p1 excluded, p2 still able
    // p2 (the only able pc unit) takes its turn, flipping the side to npc since p1 (unpiloted)
    // no longer blocks the pc pool from emptying; e1 then takes its turn too.
    s = takeTurn(s, "p2");
    expect(s.activation.activeSide).toBe("npc");
    s = takeTurn(s, "e1");
    expect(roundComplete(s)).toBe(true);
  });

  test("Mount's `remove_status` clearing Unpiloted restores the mech to the able pool", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: UNPILOTED_STATUS, partner: "on-foot-1" })).state;
    expect(isAble(s.combatants.p1!)).toBe(false);
    s = unwrap(applyEncounter(s, { type: "remove_status", actorId: ACTOR, combatantId: "p1", status: UNPILOTED_STATUS })).state;
    expect(isAble(s.combatants.p1!)).toBe(true);
    // Now activatable again (still PC's side to open).
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expect(s.activation.turn).toMatchObject({ phase: "acting", actor: "p1" });
  });

  test("activate_unit rejects an unknown combatant", () => {
    const s = withCombatants(mech("p1"));
    expectRejected(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "ghost" }));
  });

  // ── end_turn rejects (hard enforcement) ───────────────────────────────────────
  test("end_turn rejects when no turn is in progress", () => {
    const s = withCombatants(mech("p1"), npc("e1"));
    expectRejected(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" }));
  });

  test("end_turn rejects the wrong unit (not the one mid-turn)", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expectRejected(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p2" }));
  });

  test("end_turn rejects an unknown combatant", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expectRejected(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "ghost" }));
  });

  // ── alternation ───────────────────────────────────────────────────────────────
  test("alternation: PC, NPC, PC, NPC across an even fight", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"), npc("e2"));
    expect(s.activation.activeSide).toBe("pc");
    s = takeTurn(s, "p1");
    expect(s.activation.activeSide).toBe("npc");
    s = takeTurn(s, "e1");
    expect(s.activation.activeSide).toBe("pc");
    s = takeTurn(s, "p2");
    expect(s.activation.activeSide).toBe("npc");
    s = takeTurn(s, "e2");
    expect(s.activation.activated.sort()).toEqual(["e1", "e2", "p1", "p2"]);
  });

  test("uneven sides: the larger side takes its remaining turns consecutively", () => {
    // 3 PCs vs 1 NPC. After PC, NPC, the NPC side is exhausted — PCs go consecutively.
    let s = withCombatants(mech("p1"), mech("p2"), mech("p3"), npc("e1"));
    s = takeTurn(s, "p1");
    expect(s.activation.activeSide).toBe("npc"); // NPC still has e1
    s = takeTurn(s, "e1");
    // NPC side now exhausted → active side stays PC (the consecutive case).
    expect(s.activation.activeSide).toBe("pc");
    s = takeTurn(s, "p2");
    expect(s.activation.activeSide).toBe("pc"); // still PC — no able NPCs left to alternate to
    s = takeTurn(s, "p3");
    expect(s.activation.activated.sort()).toEqual(["e1", "p1", "p2", "p3"]);
  });

  // ── inverse round-trips ─────────────────────────────────────────────────────────
  test("activate_unit inverse round-trips exactly (activation + budget; the budget reset is lossy)", () => {
    const s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    expectRoundTrip(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" });
  });

  test("end_turn inverse round-trips exactly (the side flip is lossy)", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expectRoundTrip(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" });
  });

  test("activate_unit undo↔redo round-trips (activate → set_activation → activate)", () => {
    const s = withCombatants(mech("p1"), npc("e1"));
    const fwd = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" }));
    const undone = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(undone.state).toEqual(s);
    const redone = unwrap(applyEncounter(undone.state, undone.inverse));
    expect(redone.state).toEqual(fwd.state);
  });
});

describe("end_round — hard-enforced, R5 cross-round alternation (decisions/0034)", () => {
  test("rejects while a unit is mid-turn", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expectRejected(applyEncounter(s, { type: "end_round", actorId: ACTOR }));
  });

  test("rejects while able un-acted units remain", () => {
    const s = withCombatants(mech("p1"), npc("e1")); // nobody acted yet
    expectRejected(applyEncounter(s, { type: "end_round", actorId: ACTOR }));
  });

  test("an empty encounter's round is vacuously complete → end_round is legal", () => {
    const s = emptyEncounter("e", "n");
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR }));
    expect(fwd.state.activation.round).toBe(2);
  });

  test("even fight: R5 alternates back to players-first 'for free'", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1"); // pc acted
    s = takeTurn(s, "e1"); // npc acted last
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR }));
    // NPC took the last turn → the new round opens on PC. e1's `activate` reopened every slot
    // (`decisions/0056`) and `end_round` carries `reactionSlot` forward unchanged; `reactionUses` clears.
    expect(fwd.state.activation).toEqual({
      round: 2,
      activeSide: "pc",
      activated: [],
      reactionSlot: {},
      reactionUses: {},
      actionRoundUses: {},
      turn: { phase: "idle" },
      heldActions: {},
      activationsUsed: {},
      turnOrdinal: 2, // p1 then e1 each activated once (`decisions/0132`); end_round carries it forward.
    });
  });

  test("uneven fight: R5 can open the new round on the NPC side (the RAW bug fix)", () => {
    // 2 PCs vs 1 NPC. Order: p1, e1, p2 (PC took the LAST turn) → next round opens NPC.
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = takeTurn(s, "p1"); // → npc
    s = takeTurn(s, "e1"); // npc exhausted → stays pc
    s = takeTurn(s, "p2"); // pc took the last turn
    expect(s.activation.activated.sort()).toEqual(["e1", "p1", "p2"]);
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR }));
    expect(fwd.state.activation.activeSide).toBe("npc"); // R5: the side that did NOT act last
    expect(fwd.state.activation.activated).toEqual([]);
    expect(fwd.state.activation.round).toBe(2);
  });

  test("end_round inverse round-trips exactly (whole activation — round + both reaction ledgers + turn all lossy)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    expectRoundTrip(s, { type: "end_round", actorId: ACTOR });
  });
});

// ── Control's per-round score, embedded roll-free-apply ─────────────────────────────
describe("end_round — Control's embedded controlDelta (sitrep-engine Phase 3.3)", () => {
  const cz: SitrepZone = { id: "z1", kind: "control", rects: [{ x: 0, y: 0, w: 4, h: 4 }] };
  const controlSitrep: SitrepConfig = { type: "control", zones: [cz], roundLimit: 6 };

  /** A completed-round Control fight: p1 + e1 have both acted, sitrepProgress seeded 0/0. */
  function controlFight(): EncounterState {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "set_sitrep", actorId: ACTOR, sitrep: controlSitrep })).state;
    expect(s.sitrepProgress).toEqual({ scores: { pc: 0, npc: 0 } });
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    return s;
  }

  test("applies the embedded controlDelta verbatim onto sitrepProgress.scores", () => {
    const s = controlFight();
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 2, npc: 0 } }));
    expect(fwd.state.sitrepProgress).toEqual({ scores: { pc: 2, npc: 0 } });
  });

  test("accumulates round over round (path-dependence — the whole point of Control)", () => {
    let s = controlFight();
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 2, npc: 0 } })).state;
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 1, npc: 1 } })).state;
    expect(s.sitrepProgress).toEqual({ scores: { pc: 3, npc: 1 } });
  });

  test("undo rolls the accumulated score back EXACTLY, alongside activation", () => {
    const s = controlFight();
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 1, npc: 2 } }));
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
    expect(back.state.sitrepProgress).toEqual({ scores: { pc: 0, npc: 0 } });
  });

  test("redo re-applies the post-end-round score exactly (undo↔redo via the generic history walk)", () => {
    const s = controlFight();
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 1, npc: 2 } }));
    const undone = unwrap(applyEncounter(fwd.state, fwd.inverse));
    const redone = unwrap(applyEncounter(undone.state, undone.inverse));
    expect(redone.state).toEqual(fwd.state);
    expect(redone.state.sitrepProgress).toEqual({ scores: { pc: 1, npc: 2 } });
  });

  test("end_round inverse round-trips exactly with the embedded delta", () => {
    const s = controlFight();
    expectRoundTrip(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 1, npc: 0 } });
  });

  test("a no-sitrep end_round ignores a stray controlDelta — nothing to accumulate onto (the floor)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 5, npc: 5 } }));
    expect(fwd.state.sitrepProgress).toBeUndefined();
  });

  test("a non-Control sitrep (Holdout) end_round ignores a stray controlDelta", () => {
    const holdoutSitrep: SitrepConfig = { type: "holdout", zones: [cz], roundLimit: 6 };
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "set_sitrep", actorId: ACTOR, sitrep: holdoutSitrep })).state;
    expect(s.sitrepProgress).toBeUndefined();
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR, controlDelta: { pc: 5, npc: 5 } }));
    expect(fwd.state.sitrepProgress).toBeUndefined();
  });

  test("existing (pre-3.3) end_round shape is unchanged — no controlDelta ⇒ sitrepProgress absent, activation identical", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    const fwd = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR }));
    expect(fwd.state.sitrepProgress).toBeUndefined();
    expect(fwd.state.activation.round).toBe(2);
  });
});

// ── action economy on the activation path (budget reset / spend / refill) ────────────
describe("action economy — turn budget on the activation path (A5)", () => {
  test("a fresh encounter starts idle (no acting turn, no budget)", () => {
    const s = withCombatants(mech("m1"), mech("m2"));
    expect(s.activation.turn).toEqual({ phase: "idle" });
    expect(s.activation.reactionSlot).toEqual({});
    expect(s.activation.reactionUses).toEqual({});
  });

  test("activate_unit binds the acting unit and refills its action points (the preserved seam)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expect(activeActor(s.activation)).toBe("p1");
    expect(actingBudget(s).actions).toBe(2);
    // p1 spends both points, ends its turn; activating the NPC resets the budget for IT.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2 })).state;
    expect(actingBudget(s).actions).toBe(0);
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    expect(activeActor(s.activation)).toBe("e1");
    expect(actingBudget(s).actions).toBe(2);
  });

  test("spend_action floors points at 0 (a Full from 1 point doesn't go negative)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1 })).state; // 1 left
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2 })).state; // floors
    expect(actingBudget(s).actions).toBe(0);
  });

  // ── reaction-refresh-cadence: the global slot reopens at turn start, not end_round ──
  test("the global reaction slot reopens at the combatant's own turn start (activate), not at end_round", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    // e1 reacts out of turn (Overwatch) — spends its global reaction slot + records an
    // "overwatch" use onto the round-scoped named cap.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, reactionBy: "e1" })).state;
    expect(s.activation.reactionSlot["e1"]).toBe(0);
    expect(s.activation.reactionUses["e1"]?.overwatch).toBe(1);
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    // e1's OWN turn starting reopens ITS slot immediately — mid-round, before end_round.
    // A flat 1/round model would wrongly reject this sequence.
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    expect(reactionSlotOpen(s.activation, "e1")).toBe(true);
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    // Round complete → end_round carries reactionSlot forward unchanged.
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    expect(s.activation.turn.phase).toBe("idle");
    expect(reactionSlotOpen(s.activation, "e1")).toBe(true);
    expect(reactionSlotOpen(s.activation, "p1")).toBe(true);
  });

  // ── session-stable 1.8: named uses refresh at the reactor's own turn start (RAW Core p.73) ──
  test("a named reaction taken AFTER the reactor's turn stays spent across end_round until its next turn starts", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1");
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    // p1 Overwatches on e1's turn, after its own round-1 turn.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, reactionBy: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    // Round 2 opens on PC (e1 acted last), but before p1's own turn: still spent.
    expect(canUseReaction(s.activation.reactionUses["p1"], "overwatch")).toBe(false);
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expect(canUseReaction(s.activation.reactionUses["p1"], "overwatch")).toBe(true);
  });

  test("a named reaction taken BEFORE the reactor's turn refreshes when that same round's turn starts", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, reactionBy: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    expect(canUseReaction(s.activation.reactionUses["e1"], "overwatch")).toBe(false);
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    expect(canUseReaction(s.activation.reactionUses["e1"], "overwatch")).toBe(true);
  });

  test("another combatant's turn start does not refresh a named reaction", () => {
    let s = withCombatants(mech("p1"), npc("e1"), npc("e2"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, reactionBy: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e2" })).state;
    expect(canUseReaction(s.activation.reactionUses["e1"], "overwatch")).toBe(false);
  });

  test("end_round drops a non-actor's named uses: an object never takes a turn, so the round boundary is its refresh", () => {
    let s = withCombatants(mech("p1"), npc("e1"), object("o1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: ACTOR, combatantId: "o1", name: "granted" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = takeTurn(s, "e1");
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    expect(s.activation.reactionUses["o1"]).toBeUndefined();
  });

  test("the reaction slot reopens at EVERY turn start, not only the reactor's own (RAW: one reaction per turn, anyone's turn)", () => {
    // session-stable 1.5: e1 Overwatches on p1's turn, then Braces on e2's turn of the same
    // round without having acted itself. Two reactions inside one turn stay closed.
    let s = withCombatants(mech("p1"), npc("e1"), npc("e2"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, reactionBy: "e1" })).state;
    expect(reactionSlotOpen(s.activation, "e1")).toBe(false);
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    // Still closed in the idle gap: no new turn has started.
    expect(reactionSlotOpen(s.activation, "e1")).toBe(false);
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e2" })).state;
    expect(reactionSlotOpen(s.activation, "e1")).toBe(true);
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: ACTOR, combatantId: "e1" })).state;
    expect(reactionSlotOpen(s.activation, "e1")).toBe(false);
    expect(s.activation.reactionUses["e1"]).toEqual({ overwatch: 1, brace: 1 });
  });

  test("spend_action inverse round-trips exactly (points + reaction: both ledgers)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expectRoundTrip(s, { type: "spend_action", actorId: ACTOR, points: 1, reactionBy: "e1" });
  });

  // ── the dedicated reaction-spender (Brace's defender) ────────────────────────────
  test("spend_reaction decrements the global slot AND records a 'brace' use (lazy default 1 → 0)", () => {
    let s = withCombatants(mech("p1"), mech("p2"));
    // p1 attacks while it is acting; p2 Braces out of turn — the room folds spend_reaction { p2 }.
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: ACTOR, combatantId: "p2" })).state;
    expect(s.activation.reactionSlot["p2"]).toBe(0);
    expect(s.activation.reactionUses["p2"]?.brace).toBe(1);
    // Spending the defender's reaction does NOT touch the acting unit's action points.
    expect(actingBudget(s).actions).toBe(2);
  });

  test("spend_reaction floors at 0 (a second Brace in one round can't go negative)", () => {
    let s = withCombatants(mech("p1"), mech("p2"));
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: ACTOR, combatantId: "p2" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: ACTOR, combatantId: "p2" })).state;
    expect(s.activation.reactionSlot["p2"]).toBe(0);
    expect(s.activation.reactionUses["p2"]?.brace).toBe(2); // the count keeps climbing even though the slot floors
  });

  test("spend_reaction inverse REFUNDS the reaction (undoing the attack restores the Brace)", () => {
    const s = withCombatants(mech("p1"), mech("p2"));
    expectRoundTrip(s, { type: "spend_reaction", actorId: ACTOR, combatantId: "p2" });
  });

  test("a multi-activation NPC's named uses refresh at EACH of its activations (each one is a turn)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, reactionBy: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    expect(reactionSlotOpen(s.activation, "e1")).toBe(true);
    expect(s.activation.reactionUses["e1"]).toBeUndefined();
  });

  // ── the protocol-safe ledger ─────────────────────────────────────────────────────
  test("spend_action's protocolActionId bumps turnBudget.protocolUses, NEVER actionUses", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, protocolActionId: "sys:0" })).state;
    const budget = s.activation.turn.phase === "acting" ? s.activation.turn.budget : undefined;
    expect(budget?.protocolUses).toEqual({ "sys:0": 1 });
    expect(budget?.actionUses ?? {}).toEqual({}); // the SEPARATE, non-protocol ledger stays untouched
    expect(actingBudget(s).actions).toBe(2); // a 0-point spend leaves the action-point budget alone
  });

  test("a second protocolActionId spend increments the SAME ledger entry (a caller re-checks the cap before issuing a 2nd)", () => {
    let s = withCombatants(mech("p1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, protocolActionId: "sys:0" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, protocolActionId: "sys:0" })).state;
    const budget = s.activation.turn.phase === "acting" ? s.activation.turn.budget : undefined;
    expect(budget?.protocolUses).toEqual({ "sys:0": 2 });
  });

  test("protocolUses resets on the next activate — required for npc-multi-activation composition (decisions/0071)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, protocolActionId: "sys:0" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state; // p1's fresh turn
    const budget = s.activation.turn.phase === "acting" ? s.activation.turn.budget : undefined;
    expect(budget?.protocolUses).toEqual({});
  });

  test("spend_action's protocolActionId inverse round-trips exactly (restore_budget)", () => {
    let s = withCombatants(mech("p1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expectRoundTrip(s, { type: "spend_action", actorId: ACTOR, points: 0, protocolActionId: "sys:0" });
  });
});

// ── pure selectors (perUnitState / roundComplete / unactedOnSide) ───────────────────
describe("activation selectors (decisions/0034)", () => {
  test("perUnitState: ready ▶ on-deck / active / activated track the machine", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    // Fresh: PC side ready, NPC on-deck.
    expect(perUnitState(s)).toEqual({ p1: "ready", p2: "ready", e1: "on_deck" });
    // p1 mid-turn: p1 active, nobody else ready (a turn is in progress).
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expect(perUnitState(s)).toEqual({ p1: "active", p2: "on_deck", e1: "on_deck" });
    // p1 ends: p1 activated, side flips to NPC → e1 ready, p2 on-deck.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    expect(perUnitState(s)).toEqual({ p1: "activated", p2: "on_deck", e1: "ready" });
  });

  test("perUnitState: a dead on-side un-acted unit is on_deck, not ready (legality mirror)", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "p1", hp: 0 })).state;
    const states = perUnitState(s);
    expect(states["p1"]).toBe("on_deck"); // dead → not a legal activate target → not ready
    expect(states["p2"]).toBe("ready");
  });

  test("perUnitState: a DESTROYED on-side un-acted unit is on_deck, not ready (destroyed keeps its HP)", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    // Destruction is the "Destroyed" status marker, NOT hp<=0 — a structure-0 / catastrophic
    // kill overflows HP back to full, so a destroyed mech routinely has hp>0.
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: "Destroyed" })).state;
    expect(s.combatants["p1"]!.current.hp).toBeGreaterThan(0); // alive by HP — the trap
    const states = perUnitState(s);
    expect(states["p1"]).toBe("on_deck"); // destroyed → not a legal activate target → not ready
    expect(states["p2"]).toBe("ready");
  });

  test("roundComplete: false with able un-acted units, true once all able units have acted", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    expect(roundComplete(s)).toBe(false);
    s = takeTurn(s, "p1");
    expect(roundComplete(s)).toBe(false); // e1 still un-acted
    s = takeTurn(s, "e1");
    expect(roundComplete(s)).toBe(true);
  });

  test("roundComplete: a dead un-acted unit does not block completion", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1");
    // e1 dies before acting; it is not able, so the round is complete.
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "e1", hp: 0 })).state;
    expect(roundComplete(s)).toBe(true);
    expect(unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state.activation.round).toBe(2);
  });

  test("roundComplete: a DESTROYED un-acted unit (still hp>0) does not block completion", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1");
    // e1 is destroyed before ever acting, but keeps its HP (structure-0 / catastrophic
    // destruction overflows HP back to full). The old hp-only `isAble` counted it as still
    // owing an activation and deadlocked round-end — the "End Round stays disabled" bug.
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "e1", status: "Destroyed" })).state;
    expect(s.combatants["e1"]!.current.hp).toBeGreaterThan(0); // still alive by HP — the trap
    expect(roundComplete(s)).toBe(true);
    expect(unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state.activation.round).toBe(2);
  });

  test("roundComplete: a unit DELETED mid-round does not block completion", () => {
    let s = withCombatants(mech("p1"), npc("e1"), npc("e2"));
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    expect(roundComplete(s)).toBe(false); // e2 has not acted — still owes an activation
    // The GM removes e2 from the encounter mid-round; a deleted unit is gone from
    // order/combatants, so it can never take an activation and must not block round-end.
    s = unwrap(applyEncounter(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "e2" })).state;
    expect(roundComplete(s)).toBe(true);
    expect(unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state.activation.round).toBe(2);
  });

  test("roundComplete: false while a unit is mid-turn", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    expect(roundComplete(s)).toBe(false);
  });

  // ── a placed object never enters the turn tracker / never blocks round-end —
  // `isActor` filters it out of exactly the three selector call sites, NOT `state.order`.
  describe("isActor exclusion (destructible-objects Phase 1)", () => {
    test("isActor: true for mech/npc/pilot, false for object/deployable", () => {
      expect(isActor(mech("m"))).toBe(true);
      expect(isActor(npc("n"))).toBe(true);
      expect(isActor(object("o"))).toBe(false);
      expect(isActor({ ...object("d"), kind: "deployable" })).toBe(false);
    });

    test("perUnitState: a placed object never gets an entry at all (not even on_deck)", () => {
      const s = withCombatants(mech("p1"), npc("e1"), object("wall"));
      const states = perUnitState(s);
      expect(states).toEqual({ p1: "ready", e1: "on_deck" });
      expect(states["wall"]).toBeUndefined();
      expect(Object.keys(states)).not.toContain("wall");
    });

    test("ableUnactedOnSide: excludes an object even though sideOf folds it to npc", () => {
      const s = withCombatants(mech("p1"), object("wall"));
      // The object folds to the "npc" side via `sideOf` (kind !== mech/pilot), but
      // `ableUnactedOnSide` must not surface it as an un-acted npc-side participant.
      expect(ableUnactedOnSide(s, "npc").map((c) => c.id)).toEqual([]);
      expect(ableUnactedOnSide(s, "pc").map((c) => c.id)).toEqual(["p1"]);
    });

    test("roundComplete: an un-acted object never blocks round-end (only mech/npc/pilot owe an activation)", () => {
      let s = withCombatants(mech("p1"), object("wall"));
      s = takeTurn(s, "p1");
      // "wall" never activates (it can't) and is still un-acted — round-end must not care.
      expect(roundComplete(s)).toBe(true);
      expect(unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state.activation.round).toBe(2);
    });

    test("activate_unit: rejects an object/deployable outright (not an activation participant)", () => {
      const s = withCombatants(mech("p1"), object("wall"));
      const r = applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "wall" });
      const e = expectRejected(r);
      expect(e.message).toMatch(/not an actor/);
    });

    test("unactedOnSide (the unfiltered DISPLAY pool) still includes the object — the exclusion is selector-scoped, not order-scoped", () => {
      const s = withCombatants(mech("p1"), object("wall"));
      // `state.order` and the raw display pool are untouched by `isActor` — only the
      // three legality/activation selectors filter it (design call 4's "selector
      // filter, not an order carve-out").
      expect(s.order).toContain("wall");
      expect(unactedOnSide(s, "npc").map((c) => c.id)).toEqual(["wall"]);
    });
  });

  // ── a drone is the kind where isCharacter ≠ isActor — a character (tech-targetable,
  // saves) that is NOT an actor (no turn, excluded from activation exactly like
  // object/deployable).
  describe("drone: isCharacter/isActor split + sideOf (drones-and-mines Phase 1, decisions/0074)", () => {
    test("isCharacter: true for mech/npc/pilot/drone, false for object/deployable", () => {
      expect(isCharacter(mech("m"))).toBe(true);
      expect(isCharacter(npc("n"))).toBe(true);
      expect(isCharacter(drone("d"))).toBe(true);
      expect(isCharacter(object("o"))).toBe(false);
      expect(isCharacter({ ...object("dep"), kind: "deployable" })).toBe(false);
    });

    test("isActor: false for a drone (a character, but not an actor)", () => {
      expect(isActor(drone("d"))).toBe(false);
    });

    test("sideOf: a PC-owned drone (controllerSlotId set) reads pc; a GM/NPC-owned drone (null) reads npc", () => {
      expect(sideOf(drone("d1", "slot-1"))).toBe("pc");
      expect(sideOf(drone("d2", null))).toBe("npc");
    });

    test("perUnitState: a placed drone never gets an entry at all (not even on_deck) — same exclusion as object", () => {
      const s = withCombatants(mech("p1"), npc("e1"), drone("d1"));
      const states = perUnitState(s);
      expect(states).toEqual({ p1: "ready", e1: "on_deck" });
      expect(states["d1"]).toBeUndefined();
    });

    test("ableUnactedOnSide: excludes a drone from BOTH sides, even a pc-owned one that sideOf reads as pc", () => {
      const s = withCombatants(mech("p1"), drone("d1", "slot-1"), npc("e1"), drone("d2", null));
      expect(sideOf(s.combatants["d1"]!)).toBe("pc");
      expect(sideOf(s.combatants["d2"]!)).toBe("npc");
      expect(ableUnactedOnSide(s, "pc").map((c) => c.id)).toEqual(["p1"]);
      expect(ableUnactedOnSide(s, "npc").map((c) => c.id)).toEqual(["e1"]);
    });

    test("roundComplete: an un-acted drone never blocks round-end", () => {
      let s = withCombatants(mech("p1"), drone("d1"));
      s = takeTurn(s, "p1");
      expect(roundComplete(s)).toBe(true);
      expect(unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state.activation.round).toBe(2);
    });

    test("activate_unit: rejects a drone outright (not an activation participant)", () => {
      const s = withCombatants(mech("p1"), drone("d1"));
      const r = applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "d1" });
      const e = expectRejected(r);
      expect(e.message).toMatch(/not an actor/);
    });

    test("unactedOnSide (the unfiltered DISPLAY pool) still includes the drone — the exclusion is selector-scoped, not order-scoped", () => {
      const s = withCombatants(mech("p1"), drone("d1", "slot-1"));
      expect(s.order).toContain("d1");
      expect(unactedOnSide(s, "pc").map((c) => c.id)).toEqual(["p1", "d1"]);
    });
  });

  describe("object groups (destructible-objects Phase 2.1, decisions/0057 design call 5)", () => {
    test("objectGroupMembers: every combatant sharing objectGroupId, sorted by id; ungrouped/unknown ⇒ []", () => {
      const s = withCombatants(
        { ...object("s2"), objectGroupId: "wall-1" },
        { ...object("s1"), objectGroupId: "wall-1" },
        object("solo"), // no group at all
      );
      expect(objectGroupMembers(s, "wall-1").map((c) => c.id)).toEqual(["s1", "s2"]);
      expect(objectGroupMembers(s, "no-such-group")).toEqual([]);
    });

    test("removeObjectGroupCommand: a single-member group builds a plain remove_combatant (no batch wrapper)", () => {
      const s = withCombatants({ ...object("s1"), objectGroupId: "solo-wall" });
      const r = removeObjectGroupCommand(s, ACTOR, "solo-wall");
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value).toEqual({ type: "remove_combatant", actorId: ACTOR, combatantId: "s1" });
    });

    test("removeObjectGroupCommand: a multi-section group builds a batch that removes/restores every section as ONE thing", () => {
      const s = withCombatants(
        { ...object("s1"), objectGroupId: "wall-1" },
        { ...object("s2"), objectGroupId: "wall-1" },
        { ...object("s3"), objectGroupId: "wall-1" },
        mech("p1"), // an unrelated combatant that must survive untouched.
      );
      const r = removeObjectGroupCommand(s, ACTOR, "wall-1");
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.type).toBe("batch");
      const fwd = expectRoundTrip(s, r.value);
      expect(Object.keys(fwd.combatants)).toEqual(["p1"]);
    });

    test("removeObjectGroupCommand rejects an empty/unknown group", () => {
      const s = withCombatants(mech("p1"));
      expect(removeObjectGroupCommand(s, ACTOR, "no-such-group").ok).toBe(false);
    });

    test("destroying (marking) one section of a group leaves the other sections live and still queryable", () => {
      const s = withCombatants(
        { ...object("s1"), objectGroupId: "wall-1" },
        { ...object("s2"), objectGroupId: "wall-1" },
      );
      const destroyed = unwrap(
        applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "s1", status: "Destroyed" }),
      );
      expect(destroyed.state.combatants["s1"]?.statuses.some((st) => st.name === "Destroyed")).toBe(true);
      expect(destroyed.state.combatants["s2"]?.statuses.some((st) => st.name === "Destroyed")).toBe(false);
      // Both sections still exist and are still members of the group — only combat/attack
      // steps (out of this reducer test's scope) remove HP; the group identity persists.
      expect(objectGroupMembers(destroyed.state, "wall-1").map((c) => c.id)).toEqual(["s1", "s2"]);
    });
  });

  test("openingSide: the one place R5 lives", () => {
    expect(openingSide("pc")).toBe("npc");
    expect(openingSide("npc")).toBe("pc");
    expect(openingSide(null)).toBe("pc"); // a round nobody acted in opens players-first
  });

  test("unactedOnSide excludes both the acted set AND the unit mid-turn", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    // p1 is mid-turn (excluded); only p2 is left un-acted on the PC side.
    expect(unactedOnSide(s, "pc").map((c) => c.id)).toEqual(["p2"]);
  });

  test("a mid-round-added unit is un-acted this round (derived pool picks it up)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1"); // side → npc
    // A reinforcement NPC spawns mid-round.
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: npc("e2") })).state;
    expect(unactedOnSide(s, "npc").map((c) => c.id).sort()).toEqual(["e1", "e2"]);
  });
});

describe("set_activation — Tier-2 GM override (decisions/0034)", () => {
  test("sets the whole activation (incl. round + turn) wholesale, bypassing legality; inverse round-trips", () => {
    const s = withCombatants(mech("p1"), npc("e1"));
    // A GM override fast-forwards to NPC's turn, round 3, p1 already acted — illegal as a
    // play sequence, but the override sets it directly.
    const target = {
      round: 3,
      activeSide: "npc" as const,
      activated: ["p1"],
      reactionSlot: {},
      reactionUses: {},
      actionRoundUses: {},
      turn: { phase: "idle" as const },
      heldActions: {},
      activationsUsed: {},
      turnOrdinal: 0,
    };
    const override: EncounterCommand = {
      type: "set_activation",
      actorId: ACTOR,
      activation: target,
    };
    const fwd = unwrap(applyEncounter(s, override));
    expect(fwd.state.activation).toEqual(target);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });
});

// ── NPC multi-activation (ELITE/ULTRA extra turns) — the engine spine ──────────────
//
// All fixtures are hand-built (`elite`/`ultraNpc`/`mechWithSlot`) — no spawn adapter needed.

/** Open the round directly on the NPC side via the Tier-2 `set_activation` override — a
 * fresh round opens players-first, and several tests below need to
 * drive an NPC's turns in isolation from the PC-side alternation (which is exercised on
 * its own in the "alternation" test). */
function openNpcSide(s: EncounterState): EncounterState {
  return unwrap(
    applyEncounter(s, { type: "set_activation", actorId: ACTOR, activation: { ...s.activation, activeSide: "npc" } }),
  ).state;
}

/** Activate `id`, then end its turn — one raw activation, no assumption about whether it
 * lands `id` in `activated` (unlike the file-level `takeTurn`, which is a plain single-
 * activation unit's whole turn). */
function oneActivation(s: EncounterState, id: string): EncounterState {
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  return unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: id })).state;
}

describe("NPC multi-activation — gated entry into `activated` (npc-multi-activation Phase 1, decisions/0071)", () => {
  test("ELITE (extraActivations: 1) takes two turns via activate -> endTurn -> activate -> endTurn", () => {
    let s = withCombatants(elite("e1"));
    s = openNpcSide(s);

    // Turn 1: a partial activation. Tally increments, but e1 stays OUT of `activated` —
    // so it stays in the un-acted pool, `roundComplete` stays false, and `perUnitState` shows
    // it legal to activate again right now (nothing else is able on either side).
    s = oneActivation(s, "e1");
    expect(s.activation.activationsUsed["e1"]).toBe(1);
    expect(s.activation.activated).not.toContain("e1");
    expect(perUnitState(s)["e1"]).toBe("ready");
    expect(roundComplete(s)).toBe(false);
    // `activate_unit` re-accepts it — the `activated.includes` reject doesn't fire.
    expect(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" }).ok).toBe(true);

    // Turn 2: the final activation. Tally reaches `maxActivations` (2) -> lands in `activated`
    // -> round complete.
    s = oneActivation(s, "e1");
    expect(s.activation.activationsUsed["e1"]).toBe(2);
    expect(s.activation.activated).toContain("e1");
    expect(perUnitState(s)["e1"]).toBe("activated");
    expect(roundComplete(s)).toBe(true);
  });

  test("alternation: an ELITE's turns flip sides mid-round like any other unit; it only re-goes once the OTHER side is exhausted", () => {
    let s = withCombatants(mech("p1"), mech("p2"), elite("e1"));
    // p1 (PC, opens first by default) takes its only turn -> flips to npc (only e1 there).
    s = takeTurn(s, "p1");
    expect(s.activation.activeSide).toBe("npc");

    // e1's FIRST activation is partial (tally 1 < max 2) -> stays OUT of `activated` -> but
    // the side still flips to PC (p2 is still able + un-acted there): alternation is
    // per-TURN, not gated on the acting unit being "fully done" for the round.
    s = oneActivation(s, "e1");
    expect(s.activation.activationsUsed["e1"]).toBe(1);
    expect(s.activation.activated).not.toContain("e1");
    expect(s.activation.activeSide).toBe("pc");

    // p2 takes its only turn -> PC side is now exhausted -> flips back to npc, where only the
    // still-partial e1 remains un-acted.
    s = takeTurn(s, "p2");
    expect(s.activation.activeSide).toBe("npc");

    // e1's SECOND activation is the final one -> lands in `activated`. PC is already
    // exhausted, so the side STAYS on npc (nothing left to flip to) — the "only stays
    // NPC-side once the PC side is exhausted" half of RAW alternation.
    s = oneActivation(s, "e1");
    expect(s.activation.activationsUsed["e1"]).toBe(2);
    expect(s.activation.activated).toContain("e1");
    expect(s.activation.activeSide).toBe("npc");
    expect(roundComplete(s)).toBe(true);
  });

  test("R5: when the ELITE takes the round's last turn, end_round's openingSide is correct", () => {
    // Same sequence as the alternation test above — e1's second (final) activation is the
    // round's last turn, and it's an NPC, so the next round opens on PC.
    let s = withCombatants(mech("p1"), mech("p2"), elite("e1"));
    s = takeTurn(s, "p1");
    s = oneActivation(s, "e1"); // e1 turn 1 (partial)
    s = takeTurn(s, "p2");
    s = oneActivation(s, "e1"); // e1 turn 2 (final) — the round's last turn
    expect(roundComplete(s)).toBe(true);

    const ended = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR }));
    expect(ended.state.activation.round).toBe(2);
    expect(ended.state.activation.activeSide).toBe("pc"); // NPC acted last -> R5 opens PC
  });

  test("set_activation round-trips activationsUsed (override + inverse)", () => {
    const s = withCombatants(mech("p1"), elite("e1"));
    const fwd = unwrap(
      applyEncounter(s, {
        type: "set_activation",
        actorId: ACTOR,
        activation: { ...s.activation, activationsUsed: { e1: 1 } },
      }),
    );
    expect(fwd.state.activation.activationsUsed).toEqual({ e1: 1 });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  describe("pcCountFor — the live party-size derivation ULTRA's threshold reads (decisions/0071 D3)", () => {
    test("counts DISTINCT controllerSlotId among PC-side combatants — a shared slot counts once", () => {
      const s = withCombatants(
        mechWithSlot("p1", "alice"),
        mechWithSlot("p2", "alice"), // same slot as p1 — e.g. a mech + its on-foot pilot
        mechWithSlot("p3", "bob"),
        npc("e1"),
      );
      expect(pcCountFor(s)).toBe(2); // alice (once) + bob
    });

    test("is destroyed-inclusive — a destroyed PC still counts toward the threshold", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), mechWithSlot("p2", "bob"), npc("e1"));
      expect(pcCountFor(s)).toBe(2);
      s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: "Destroyed" })).state;
      expect(s.combatants["p1"]!.statuses.some((st) => st.name === "Destroyed")).toBe(true);
      expect(pcCountFor(s)).toBe(2); // still counted — round-stable
    });

    test("NPC-side combatants never count, regardless of controllerSlotId", () => {
      const s = withCombatants(mechWithSlot("p1", "alice"), { ...npc("e1"), controllerSlotId: "alice" });
      expect(pcCountFor(s)).toBe(1);
    });

    // EXTRA PIN. Party size is already accepted to diverge from the "real" table headcount in
    // rare comps (a GM-owned ally adds a phantom bucket) — we don't engineer around those.
    // `set_controller` opens another way into the same class: a GM re-homing an EXISTING PC
    // mech onto a slot that ALREADY controls another PC mech collapses what were two distinct
    // `Set` buckets into one, live, mid-fight — dropping `pcCountFor` by 1 and potentially
    // dropping an ULTRA below its `activationsPctThreshold` the instant the reassignment
    // lands. This is a PIN of the observed behavior, not a fix — `pcCountFor`'s logic is
    // correct as it stands; do not "solve" this.
    test("re-homing an EXISTING PC mech onto a slot that already controls another PC mech COLLAPSES two buckets into one and DROPS the count by 1 (known and accepted, same class of comp as decisions/0071 — pinned, not fixed)", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), mechWithSlot("p2", "bob"), npc("e1"));
      expect(pcCountFor(s)).toBe(2); // alice + bob — two distinct buckets, positive witness

      // A GM hands p1 (alice's mech) to bob via set_controller — both mechs now share ONE slot.
      s = unwrap(applyEncounter(s, { type: "set_controller", actorId: ACTOR, combatantId: "p1", controllerSlotId: "bob" })).state;
      expect(s.combatants["p1"]!.controllerSlotId).toBe("bob"); // the reassignment itself landed

      // Party size drops from 2 to 1 — the Set collapsed "alice"+"bob" into just "bob".
      expect(pcCountFor(s)).toBe(1);
    });

    // G.1.7 (was E.3). The REGRESSION PIN for arbitrary control grants: `pcCountFor` reads the
    // scalar owner of record and nothing else (`decisions/0154`), so a CONTROL GRANT — a
    // co-controller entry, which `decisions/0179` makes the carrier of the whole feature —
    // never reaches it. That is the property the additive carrier was chosen for: a flat
    // controller list would have counted every grantee as another party-size bucket, inflating
    // ULTRA's `activationsPctThreshold` and cutting against `decisions/0071`. Both sides are in
    // ONE test on purpose: an NPC-side grant and a PC-side grant, because a version that
    // accidentally reached the co-list would still pass an NPC-side-only case (NPC-side units
    // are filtered out before control is ever read).
    test("a control GRANT never moves party size — neither an NPC-side nor a PC-side grantee adds a bucket (the co-list never reaches the scalar)", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), npc("e1"), { ...mech("ally"), controllerSlotId: null });
      // 2 = alice + the GM's own null bucket, which the PC-side GM-owned ally contributes.
      // That phantom bucket is `decisions/0071`'s already-accepted rare-comp behavior and is
      // NOT what this test is about — it is the baseline the grants must not move.
      expect(pcCountFor(s)).toBe(2);
      const before = pcCountFor(s);

      // (a) Grant carol control of a HOSTILE NPC. Nothing about party size should move: the
      // NPC side is filtered out of the count entirely.
      s = unwrap(
        applyEncounter(s, { type: "set_controller", actorId: ACTOR, combatantId: "e1", controllerSlotId: null, coControllerSlotIds: ["carol"] }),
      ).state;
      expect(controlsCombatant(s.combatants["e1"]!, "carol")).toBe(true); // the grant landed
      expect(pcCountFor(s)).toBe(before);

      // (b) Grant carol control of a PC-SIDE unit — the case that WOULD move the count if the
      // derivation ever read the co-list. The owner of record is untouched, so it must not.
      s = unwrap(
        applyEncounter(s, { type: "set_controller", actorId: ACTOR, combatantId: "ally", controllerSlotId: null, coControllerSlotIds: ["carol", "dave"] }),
      ).state;
      expect(controlsCombatant(s.combatants["ally"]!, "carol")).toBe(true);
      expect(controlsCombatant(s.combatants["ally"]!, "dave")).toBe(true);
      expect(s.combatants["ally"]!.controllerSlotId).toBeNull(); // still GM-owned of record
      expect(pcCountFor(s)).toBe(before);
    });
  });

  describe("maxActivations — 1 + extraActivations + (pct threshold met ? 1 : 0) (decisions/0071 D3)", () => {
    test("a plain NPC/mech (no bonuses) always has max 1", () => {
      const s = withCombatants(mech("p1"), npc("e1"));
      expect(maxActivations(s, s.combatants["e1"]!)).toBe(1);
      expect(maxActivations(s, s.combatants["p1"]!)).toBe(1);
    });

    test("ELITE's extraActivations is a flat +1, independent of party size", () => {
      const s = withCombatants(elite("e1"));
      expect(maxActivations(s, s.combatants["e1"]!)).toBe(2);
    });

    test("ULTRA's activationsPctThreshold grants +1 ONLY once pcCountFor meets it — never scaled (D2)", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), ultraNpc("e1", 2));
      expect(pcCountFor(s)).toBe(1);
      expect(maxActivations(s, s.combatants["e1"]!)).toBe(1); // below threshold — no bonus

      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: mechWithSlot("p2", "bob") })).state;
      expect(pcCountFor(s)).toBe(2);
      expect(maxActivations(s, s.combatants["e1"]!)).toBe(2); // meets threshold — exactly +1, not more
    });
  });

  describe("ULTRA-shaped fixture — engine-level threshold gating end to end", () => {
    test("below threshold: takes exactly one turn", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), ultraNpc("e1", 2)); // 1 PC slot, threshold 2
      s = openNpcSide(s);
      s = oneActivation(s, "e1");
      expect(s.activation.activationsUsed["e1"]).toBe(1);
      expect(s.activation.activated).toContain("e1"); // maxActivations === 1 -> done after one turn
    });

    test("at threshold: takes two turns", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), mechWithSlot("p2", "bob"), ultraNpc("e1", 2)); // 2 PC slots, threshold 2
      s = openNpcSide(s);
      s = oneActivation(s, "e1");
      expect(s.activation.activationsUsed["e1"]).toBe(1);
      expect(s.activation.activated).not.toContain("e1"); // maxActivations === 2 -> not done yet
      // Re-open the NPC side for e1's second turn — the flip itself is exercised by the
      // "alternation" test above; this isolates the threshold-gating logic.
      s = openNpcSide(s);
      s = oneActivation(s, "e1");
      expect(s.activation.activationsUsed["e1"]).toBe(2);
      expect(s.activation.activated).toContain("e1");
    });

    test("a destroyed PC still counts toward the threshold, at engine level", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), mechWithSlot("p2", "bob"), ultraNpc("e1", 2));
      s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: "Destroyed" })).state;
      s = openNpcSide(s);
      s = oneActivation(s, "e1");
      // Threshold still met (2 distinct slots present, one destroyed) -> still partial.
      expect(s.activation.activationsUsed["e1"]).toBe(1);
      expect(s.activation.activated).not.toContain("e1");
    });

    test("two PC combatants sharing one controllerSlotId count once — threshold not met", () => {
      let s = withCombatants(mechWithSlot("p1", "alice"), mechWithSlot("p2", "alice"), ultraNpc("e1", 2)); // 1 distinct slot
      s = openNpcSide(s);
      s = oneActivation(s, "e1");
      expect(s.activation.activationsUsed["e1"]).toBe(1);
      expect(s.activation.activated).toContain("e1"); // threshold (2) never met -> single turn
    });
  });
});

describe("activationCountsOnSide — the { used, remaining, inProgress } readout (activation-count-readouts Phase 1, R2/R4)", () => {
  test("single-activation unit: fresh -> activate -> end_turn", () => {
    let s = withCombatants(npc("e1"));
    s = openNpcSide(s);
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 1, inProgress: 0 });
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 0, inProgress: 1 });
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 1, remaining: 0, inProgress: 0 });
  });

  test("ELITE (extraActivations: 1): {0,2,0} -> activate {0,1,1} -> end_turn (partial) {1,1,0} -> other side acts -> activate {1,0,1} -> end_turn (final) {2,0,0}", () => {
    let s = withCombatants(mech("p1"), mech("p2"), elite("e1"));
    // p1's turn ends -> side flips to npc (e1 is able there), even though p2 hasn't acted yet
    // (R5 alternation is per-turn, not gated on the same side being fully done).
    s = takeTurn(s, "p1");
    expect(s.activation.activeSide).toBe("npc");
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 2, inProgress: 0 });

    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 1, inProgress: 1 });

    // First (partial) end_turn: tally 1 < max 2, e1 stays out of `activated`. Side flips
    // back to pc (p2 is still able + un-acted there).
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    expect(s.activation.activeSide).toBe("pc");
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 1, remaining: 1, inProgress: 0 });

    // Other side acts: p2 takes its only turn -> pc exhausted -> side flips back to npc.
    s = takeTurn(s, "p2");
    expect(s.activation.activeSide).toBe("npc");

    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 1, remaining: 0, inProgress: 1 });

    // Final (second) end_turn: tally reaches max 2 -> e1 lands in `activated`.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 2, remaining: 0, inProgress: 0 });
    expect(roundComplete(s)).toBe(true);
  });

  test("a dead un-acted unit and a Destroyed-status un-acted unit both contribute 0 to remaining", () => {
    let s = withCombatants(mech("p1"), npc("e1"), npc("e2"));
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "e1", hp: 0 })).state;
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "e2", status: "Destroyed" })).state;
    expect(s.combatants["e2"]!.current.hp).toBeGreaterThan(0); // destroyed keeps its HP — the trap
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 0, inProgress: 0 });
  });

  test("a dead unit that acted once before dying keeps used:1 — a turn already taken stays taken", () => {
    let s = withCombatants(npc("e1"));
    s = openNpcSide(s);
    s = oneActivation(s, "e1"); // single-activation unit's whole (only) turn -> activated, tally 1
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "e1", hp: 0 })).state;
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 1, remaining: 0, inProgress: 0 });
  });

  test("an object-kind combatant (including a wreck-shaped id) and a drone contribute nothing to any field", () => {
    const s = withCombatants(mech("p1"), npc("e1"), object("e1:wreck"), object("wall"), drone("d1", null));
    // Both objects and the GM-owned drone fold to the "npc" side via `sideOf`, but none are
    // `isActor` — only e1's own contribution should show up.
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 1, inProgress: 0 });
    expect(activationCountsOnSide(s, "pc")).toEqual({ used: 0, remaining: 1, inProgress: 0 });
  });

  test("an Unpiloted mech contributes nothing (mirrors isAble)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: UNPILOTED_STATUS, partner: "on-foot-1" })).state;
    expect(isAble(s.combatants["p1"]!)).toBe(false);
    expect(activationCountsOnSide(s, "pc")).toEqual({ used: 0, remaining: 0, inProgress: 0 });
  });

  test("used iterates state.combatants, not activationsUsed's keys — a remove_combatant'd unit's stale tally entry does not count", () => {
    let s = withCombatants(npc("e1"), npc("e2"));
    s = openNpcSide(s);
    s = oneActivation(s, "e1"); // single-activation -> activated, tally 1
    s = unwrap(applyEncounter(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "e1" })).state;
    // remove_combatant does not clean up activation.activationsUsed/activated — the stale
    // entry survives, but e1 has no side to charge it to anymore.
    expect(s.activation.activationsUsed["e1"]).toBe(1);
    expect(s.combatants["e1"]).toBeUndefined();
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 1, inProgress: 0 });
  });

  test("set_activation force-apply with activationsUsed above maxActivations clamps remaining to 0, never negative", () => {
    let s = withCombatants(npc("e1")); // maxActivations === 1
    s = unwrap(
      applyEncounter(s, {
        type: "set_activation",
        actorId: ACTOR,
        activation: { ...s.activation, activationsUsed: { e1: 5 } },
      }),
    ).state;
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 5, remaining: 0, inProgress: 0 });
  });

  test("inProgress stays 1 for a dead mid-turn actor — the actor still owns the in-progress activation until end_turn", () => {
    let s = withCombatants(npc("e1")); // single-activation
    s = openNpcSide(s);
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "e1", hp: 0 })).state;
    expect(isAble(s.combatants["e1"]!)).toBe(false);
    // Still mid-turn (set_hp doesn't end a turn), and still dead: inProgress must NOT drop
    // to 0 just because the actor is no longer able — that would prematurely collapse the
    // rail denominator to used/used while the CLI still prints `mid-turn: e1`.
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 0, remaining: 0, inProgress: 1 });

    // end_turn must still be legal for a dead mid-turn actor (endTurn's legality gate is
    // `turn.phase === "acting" && turn.actor === c.id`, with no isAble check) and must land
    // it in `activated` normally.
    const r = applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" });
    expect(r.ok).toBe(true);
    s = unwrap(r).state;
    expect(s.activation.activated).toContain("e1");
    expect(activationCountsOnSide(s, "npc")).toEqual({ used: 1, remaining: 0, inProgress: 0 });
  });

  test("invariant: remaining === 0 && inProgress === 0 on BOTH sides at every idle boundary iff roundComplete (two-round fight, an ELITE, a mid-round kill)", () => {
    const assertInvariant = (s: EncounterState) => {
      if (s.activation.turn.phase !== "idle") return; // only meaningful at idle boundaries
      const pc = activationCountsOnSide(s, "pc");
      const npcCounts = activationCountsOnSide(s, "npc");
      const bothZero = pc.remaining === 0 && pc.inProgress === 0 && npcCounts.remaining === 0 && npcCounts.inProgress === 0;
      expect(bothZero).toBe(roundComplete(s));
    };

    let s = withCombatants(mech("p1"), mech("p2"), elite("e1"));
    assertInvariant(s); // fresh round — nobody idle-complete

    s = takeTurn(s, "p1");
    assertInvariant(s); // p2 (pc) and e1 (npc, x2) still owe activations

    // p2 dies before it ever acts — its future activation drops out of `remaining`, not `used`.
    s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ACTOR, combatantId: "p2", hp: 0 })).state;
    assertInvariant(s); // pc side now empty, but e1 (npc) still owes two

    s = oneActivation(s, "e1"); // e1 turn 1 (partial)
    assertInvariant(s);
    s = oneActivation(s, "e1"); // e1 turn 2 (final) — round complete
    assertInvariant(s);
    expect(roundComplete(s)).toBe(true);

    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    assertInvariant(s); // fresh round 2 — activationsUsed reset, p1 and e1 owe activations again

    s = takeTurn(s, "p1");
    assertInvariant(s);
    s = oneActivation(s, "e1");
    assertInvariant(s);
    s = oneActivation(s, "e1");
    assertInvariant(s);
    expect(roundComplete(s)).toBe(true);
    expect(s.activation.round).toBe(2);
  });
});

describe("batch atomicity (inherited from the generic bus)", () => {
  test("a batch applies all children + its inverse round-trips", () => {
    const s = withCombatants(mech("m1"), mech("m2"));
    const batch: EncounterCommand = {
      type: "batch",
      commands: [
        { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: 5 },
        { type: "apply_status", actorId: ACTOR, combatantId: "m2", status: "Lock On" },
        { type: "activate_unit", actorId: ACTOR, combatantId: "m1" },
      ],
    };
    const fwd = unwrap(applyEncounter(s, batch));
    expect(fwd.state.combatants["m1"]!.current.hp).toBe(5);
    expect(fwd.state.combatants["m2"]!.statuses).toEqual([{ name: "Lock On", expiry: { kind: "until_removed" } }]);
    expect(activeActor(fwd.state.activation)).toBe("m1");
    // Inverse round-trips.
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });

  test("a batch aborts atomically when a child rejects (no partial mutation)", () => {
    const s = withCombatants(mech("m1"));
    const batch: EncounterCommand = {
      type: "batch",
      commands: [
        { type: "set_hp", actorId: ACTOR, combatantId: "m1", hp: 5 }, // ok
        { type: "set_hp", actorId: ACTOR, combatantId: "ghost", hp: 1 }, // rejects
      ],
    };
    expectRejected(applyEncounter(s, batch));
    // No partial commit: the first child's hp:5 is discarded when the second child
    // rejects (the batch fold short-circuits on the first `err`, never the partial ok).
    expect(s.combatants["m1"]!.current.hp).toBe(10);
  });
});

describe("move_token", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  /** Place a combatant at `cell` (first placement) and return the new state. */
  function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  /** Activate a (PC-side) unit — the only state in which a real PLAY move_token of a placed unit is legal. */
  function activate(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }

  test("first placement sets pos (null → cell); inverse restores null", () => {
    const s = withCombatants(mech("m1"));
    expect(s.combatants["m1"]!.pos).toBeNull();
    const cmd: EncounterCommand = { type: "move_token", actorId: ACTOR, combatantId: "m1", to: ORIGIN };
    const fwd = unwrap(applyEncounter(s, cmd));
    expect(fwd.state.combatants["m1"]!.pos).toEqual(ORIGIN);
    expect(fwd.events).toEqual([{ type: "encounter_changed", combatantId: "m1" }]);
    // Inverse is a restore_pos back to the unplaced (null) state.
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
    expect(back.state.combatants["m1"]!.pos).toBeNull();
  });

  test("a legal move within speed updates pos and round-trips", () => {
    // mech speed = 4; (0,0) → (3,0) is distance 3, within budget.
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    s = activate(s, "m1"); // a real PLAY move is legal only during the unit's own turn
    const dest = hexCell(3, 0);
    expectRoundTrip(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: dest });
    const moved = placeAt(s, "m1", dest);
    expect(moved.combatants["m1"]!.pos).toEqual(dest);
  });

  test("a move beyond the speed budget is rejected", () => {
    // mech speed = 4; (0,0) → (5,0) is distance 5, out of budget.
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    s = activate(s, "m1");
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(5, 0) }),
    );
  });

  test("a move onto another token's footprint is rejected", () => {
    let s = withCombatants(mech("m1"), mech("m2"));
    s = placeAt(s, "m1", ORIGIN);
    s = placeAt(s, "m2", hexCell(2, 0));
    s = activate(s, "m1");
    // m1 (speed 4) could reach (2,0) by budget, but m2 occupies it.
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(2, 0) }),
    );
  });

  test("a move whose footprint spills off the map is rejected", () => {
    // Shrink the map so a size-1 token can be pushed to its edge.
    let s: EncounterState = { ...withCombatants(mech("m1")), mapRadius: 1 };
    s = placeAt(s, "m1", ORIGIN); // size 1 fits at origin on a radius-1 map
    s = activate(s, "m1");
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(2, 0) }),
    );
  });

  test("first placement is exempt from the speed budget but still footprint-validated", () => {
    // Place far from the origin in one shot (no budget check on first placement)…
    const s = placeAt(withCombatants(mech("m1")), "m1", hexCell(7, 0));
    expect(s.combatants["m1"]!.pos).toEqual(hexCell(7, 0));
    // …but a placement off the map is still rejected.
    const off: EncounterState = { ...withCombatants(mech("m2")), mapRadius: 1 };
    expectRejected(
      applyEncounter(off, { type: "move_token", actorId: ACTOR, combatantId: "m2", to: hexCell(3, 3) }),
    );
  });

  test("a no-op move (already at destination) is accepted and round-trips", () => {
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    s = activate(s, "m1");
    expectRoundTrip(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: ORIGIN });
  });

  test("rejects an unknown combatant", () => {
    const s = withCombatants(mech("m1"));
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "ghost", to: ORIGIN }),
    );
  });

  test("a multi-token move respects others' footprints in occupancy", () => {
    // A size-3 token (7-cell footprint) blocks a wider area; verify hexKey-level overlap.
    let s = withCombatants(mech("m1"), { ...mech("big"), base: { ...mech("big").base, size: 3 } });
    s = placeAt(s, "big", hexCell(3, 0)); // 7-cell footprint centred at (3,0)
    s = placeAt(s, "m1", ORIGIN);
    s = activate(s, "m1");
    // (2,0) is in big's footprint ring — m1 can't anchor there.
    const ringCell = hexCell(2, 0);
    expect(hexKey(ringCell)).toBe("2,0");
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: ringCell }),
    );
  });
});

describe("move_token — per-activation move budget (raw-movement-enforcement)", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  function activate(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }
  function move(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }

  test("activate_unit resets the active unit's move budget to its Speed", () => {
    let s = placeAt(withCombatants(mech("p1")), "p1", ORIGIN); // mech speed = 4
    s = activate(s, "p1");
    expect(activeActor(s.activation)).toBe("p1");
    expect(actingBudget(s).move).toBe(4);
  });

  test("a move consumes the budget by the path cost, splittable across multiple moves until exhausted", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // budget 4
    // Move 3 → 1 remaining.
    s = move(s, "p1", hexCell(3, 0));
    expect(actingBudget(s).move).toBe(1);
    // A further move of 2 is rejected against the REMAINING budget — even though 2 ≤ full Speed 4
    // (the v1 untracked bug: each call was independently bounded by full Speed from the new cell).
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(5, 0) }));
    // …but a move of 1 fits, exhausting the budget.
    s = move(s, "p1", hexCell(4, 0));
    expect(actingBudget(s).move).toBe(0);
    // Exhausted → any further move is rejected.
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(5, 0) }));
  });

  test("an interleaved action leaves the move budget untouched; it resets at the unit's next activation", () => {
    let s = placeAt(withCombatants(mech("p1"), npc("e1")), "p1", ORIGIN);
    s = placeAt(s, "e1", hexCell(8, 0));
    s = activate(s, "p1");          // budget 4
    s = move(s, "p1", hexCell(2, 0)); // → 2 remaining
    expect(actingBudget(s).move).toBe(2);
    // A Quick action spends action points, NOT move points.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1 })).state;
    expect(actingBudget(s).move).toBe(2);
    // Move again within the remaining budget, exhausting it.
    s = move(s, "p1", hexCell(4, 0)); // cost 2 → 0
    expect(actingBudget(s).move).toBe(0);
    // Run the round out and re-activate p1 next round: budget resets to full Speed.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state; // npc acted last → pc opens
    s = activate(s, "p1");
    expect(actingBudget(s).move).toBe(4);
  });

  test("undo of a partial move restores BOTH position and the move budget (lossless round-trip)", () => {
    const s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // budget 4
    // The inverse round-trips the whole state (pos + budget).
    expectRoundTrip(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(3, 0) });
    // Explicit: forward spends, undo restores.
    const fwd = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(3, 0) }));
    expect(fwd.state.combatants["p1"]!.pos).toEqual(hexCell(3, 0));
    expect(actingBudget(fwd.state).move).toBe(1);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.combatants["p1"]!.pos).toEqual(ORIGIN);
    expect(actingBudget(back.state).move).toBe(4);
  });

  test("a non-active unit's move_token is a hard reject while another unit is mid-turn (the activation wall)", () => {
    let s = placeAt(withCombatants(mech("p1"), mech("p2")), "p1", ORIGIN);
    s = placeAt(s, "p2", hexCell(0, 4));
    s = activate(s, "p1");            // p1 is mid-turn — RAW: only p1 may PLAY-move
    s = move(s, "p1", hexCell(3, 0)); // p1 moves within its budget → 1 remaining
    expect(actingBudget(s).move).toBe(1);
    // p2 is NOT the active unit: its move_token is rejected outright, even though p2 owns a
    // full Speed of its own (a unit moves during ITS activation — Core p.60). Repositioning a
    // non-active unit out of turn is the GM's EDIT-mode `place_token`, not `move_token`. p1's
    // tracked budget is untouched by the rejected attempt.
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p2", to: hexCell(4, 4) }));
    expect(s.combatants["p2"]!.pos).toEqual(hexCell(0, 4)); // unmoved
    expect(actingBudget(s).move).toBe(1);
  });

  test("with nobody mid-turn, EVERY placed unit's move_token is a hard reject (no PLAY movement until a unit activates)", () => {
    // No activation in progress (`activating === null`): a fresh fight before the first
    // activation, or the gap between turns. There is no "free movement when nobody's active"
    // state — a unit moves only during its OWN activation (Core p.60), so both placed units are
    // frozen for PLAY moves. (Out-of-turn repositioning is EDIT `place_token`, not `move_token`.)
    let s = placeAt(withCombatants(mech("p1"), mech("p2")), "p1", ORIGIN);
    s = placeAt(s, "p2", hexCell(0, 4));
    expect(s.activation.turn.phase).toBe("idle");
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(4, 0) }));
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p2", to: hexCell(4, 4) }));
    expect(s.combatants["p1"]!.pos).toEqual(ORIGIN); // unmoved
    expect(s.combatants["p2"]!.pos).toEqual(hexCell(0, 4)); // unmoved
  });

  test("activation flips which unit may PLAY-move (the active unit moves; the other is rejected)", () => {
    let s = placeAt(withCombatants(mech("p1"), npc("e1")), "p1", ORIGIN);
    s = placeAt(s, "e1", hexCell(0, 5));
    // p1's turn: p1 moves, the non-active e1 is rejected.
    s = activate(s, "p1");
    s = move(s, "p1", hexCell(2, 0));
    expect(s.combatants["p1"]!.pos).toEqual(hexCell(2, 0));
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "e1", to: hexCell(1, 5) }));
    // End p1's turn (side flips to npc), activate e1: now e1 moves, the non-active p1 is rejected.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = activate(s, "e1");
    s = move(s, "e1", hexCell(1, 5));
    expect(s.combatants["e1"]!.pos).toEqual(hexCell(1, 5));
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(3, 0) }));
  });

  test("first placement (deploy) is budget-exempt: it neither needs nor decrements the budget", () => {
    let s = activate(placeAt(withCombatants(mech("p1"), npc("e1")), "p1", ORIGIN), "p1");
    // e1 deploys far in one shot mid-fight — no budget, and p1's tracked budget is untouched.
    const fwd = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "e1", to: hexCell(7, 0) }));
    expect(fwd.state.combatants["e1"]!.pos).toEqual(hexCell(7, 0));
    expect(actingBudget(fwd.state).move).toBe(4); // p1's budget unchanged
    // …and the deploy carries no budget in its inverse (pos-only restore).
    expect(fwd.inverse).toEqual({ type: "restore_pos", actorId: ACTOR, combatantId: "e1", pos: null });
  });
});

describe("boost — Quick action, +Speed of move budget (raw-movement-enforcement Phase 2)", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  function activate(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }
  function boost(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "boost", actorId: ACTOR, combatantId: id })).state;
  }
  function move(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }

  test("Boost tops the move budget up by Speed and charges one action point", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // move 4/4, actions 2
    s = boost(s, "p1");
    expect(actingBudget(s).move).toBe(8);    // +Speed (4) on top of the standard 4
    expect(actingBudget(s).actions).toBe(1); // a Quick action spent
  });

  test("THE ACCEPTANCE: move → Boost → move-again against the topped-up budget", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // move 4/4
    // Spend the whole standard move (cost 4).
    s = move(s, "p1", hexCell(4, 0));
    expect(actingBudget(s).move).toBe(0);
    // A further move is rejected — the standard budget is exhausted.
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(5, 0) }));
    // Boost: +Speed (4) of fresh budget, a Quick action spent.
    s = boost(s, "p1");
    expect(actingBudget(s).move).toBe(4);
    expect(actingBudget(s).actions).toBe(1);
    // Now the move that was just rejected fits against the boosted budget.
    s = move(s, "p1", hexCell(8, 0)); // cost 4 → 0
    expect(actingBudget(s).move).toBe(0);
    expect(s.combatants["p1"]!.pos).toEqual(hexCell(8, 0));
  });

  test("a SECOND Boost the same turn is rejected — once per turn (`once-per-turn-action-enforcement`, decisions/0052)", () => {
    // Boost is a RAW named action like any other, capped at once per turn unless an ability
    // overrides it (the next test).
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // move 4, actions 2
    s = boost(s, "p1"); // move 8, actions 1
    // A second Boost is rejected even though a Quick action remains — the once-per-turn wall,
    // not the point budget, is what stops it.
    expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
    expect(actingBudget(s).move).toBe(8); // unchanged by the rejected second Boost
    expect(actingBudget(s).actions).toBe(1); // unchanged
  });

  test("a synthetic actionAllowances: { boost: 2 } override lets a unit Boost twice (the exception seam, decisions/0052)", () => {
    const p1 = mech("p1");
    const overridden = { ...p1, base: { ...p1.base, actionAllowances: { boost: 2 } } };
    let s = activate(placeAt(withCombatants(overridden), "p1", ORIGIN), "p1"); // move 4, actions 2
    s = boost(s, "p1"); // move 8, actions 1 — 1st use, allowance 2
    s = boost(s, "p1"); // move 12, actions 0 — 2nd use, still within the override
    expect(actingBudget(s).move).toBe(12);
    expect(actingBudget(s).actions).toBe(0);
    // A third Boost is rejected — no Quick action left (the point budget, not the ledger, is
    // what stops it here; the allowance override only lifted the once-per-turn cap to 2).
    expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
  });

  test("Boost rejects with no Quick action left (budget untouched)", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2 })).state; // actions 0
    expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
    expect(actingBudget(s).move).toBe(4); // unchanged
  });

  test("Boost rejects a unit that is NOT the active actor", () => {
    let s = placeAt(withCombatants(mech("p1"), mech("p2")), "p1", ORIGIN);
    s = placeAt(s, "p2", hexCell(0, 4));
    s = activate(s, "p1"); // actor = p1
    // p2 isn't the active actor — the move budget exists only for p1.
    expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p2" }));
    expect(actingBudget(s).move).toBe(4); // p1's budget unchanged
  });

  test("Boost rejects when nobody is mid-turn (no active actor)", () => {
    const s = placeAt(withCombatants(mech("p1")), "p1", ORIGIN); // fresh: turnBudget.actor null
    expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
  });

  test("Boost rejects an unknown combatant", () => {
    const s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "ghost" }));
  });

  test("undo of a Boost restores BOTH the move budget AND the spent action point (lossless)", () => {
    const s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // move 4, actions 2
    expectRoundTrip(s, { type: "boost", actorId: ACTOR, combatantId: "p1" });
    // Explicit: forward grants + charges, undo restores both.
    const fwd = unwrap(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
    expect(actingBudget(fwd.state).move).toBe(8);
    expect(actingBudget(fwd.state).actions).toBe(1);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(actingBudget(back.state).move).toBe(4);
    expect(actingBudget(back.state).actions).toBe(2);
  });

  // ── status-keyed Boost gate ──────────────────────────────────────────────────────
  // Boost is the ONE action that self-enforces inside the pure domain reducer, so its
  // status wall lives here rather than the room/economy.ts `check*` family.
  describe("status-keyed legality (Stunned/Down-and-Out can't-act; Slowed/Grappled no-Boost)", () => {
    function withStatus(name: string): Combatant {
      return { ...mech("p1"), statuses: [{ name, expiry: { kind: "until_removed" } as const }] };
    }

    test("Stunned rejects Boost outright", () => {
      let s = activate(placeAt(withCombatants(withStatus("Stunned")), "p1", ORIGIN), "p1");
      const rejection = expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
      expect(rejection.message).toMatch(/Stunned/);
      expect(actingBudget(s).move).toBe(4); // unchanged
    });

    test("Shut Down (the composite Stunned-via isStunned()) also rejects Boost — never the literal name", () => {
      const s = activate(placeAt(withCombatants(withStatus("Shut Down")), "p1", ORIGIN), "p1");
      expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
    });

    test("Down and Out rejects Boost", () => {
      const s = activate(placeAt(withCombatants(withStatus("Down and Out")), "p1", ORIGIN), "p1");
      expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
    });

    test("Slowed rejects Boost (only the standard move is legal)", () => {
      const s = activate(placeAt(withCombatants(withStatus("Slowed")), "p1", ORIGIN), "p1");
      const rejection = expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
      expect(rejection.message).toMatch(/Slowed/);
    });

    test("Prone ALONE (no explicit Slowed instance) also rejects Boost — RAW p.77 'PRONE characters are SLOWED' (isSlowed composite)", () => {
      const s = activate(placeAt(withCombatants(withStatus("Prone")), "p1", ORIGIN), "p1");
      const rejection = expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
      expect(rejection.message).toMatch(/Slowed/);
      expect(actingBudget(s).move).toBe(4); // unchanged
    });

    test("Grappled rejects Boost (the decisions/0054 no-Boost half)", () => {
      const s = activate(placeAt(withCombatants(withStatus("Grappled")), "p1", ORIGIN), "p1");
      expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
    });

    // Boost's granted movement is voluntary movement, and Immobilized bars ALL
    // voluntary movement (RAW p.78), so an Immobilized carrier cannot Boost either.
    test("Immobilized rejects Boost (status-movement-gates Phase 2, RAW p.78)", () => {
      let s = activate(placeAt(withCombatants(withStatus("Immobilized")), "p1", ORIGIN), "p1");
      const rejection = expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
      expect(rejection.message).toMatch(/Immobilized/);
      expect(actingBudget(s).move).toBe(4); // unchanged

      // Legal again once Immobilized clears via remove_status.
      s = unwrap(applyEncounter(s, { type: "remove_status", actorId: ACTOR, combatantId: "p1", status: "Immobilized" })).state;
      s = boost(s, "p1");
      expect(actingBudget(s).move).toBe(8);
      expect(actingBudget(s).actions).toBe(1);
    });

    test("a combatant with none of these statuses Boosts normally (the legal set stays intact)", () => {
      let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
      s = boost(s, "p1");
      expect(actingBudget(s).move).toBe(8);
      expect(actingBudget(s).actions).toBe(1);
    });
  });
});

describe("prepare / drop_prepare — held actions (`prepare-held-actions` Phase 1, decisions/0069)", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  function activate(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }
  const HELD_SKIRMISH = { readiedActionId: "skirmish", triggerText: "when an ally moves adjacent, fire" };
  function prepareCmd(combatantId: string, held: typeof HELD_SKIRMISH = HELD_SKIRMISH): EncounterCommand {
    return { type: "prepare", actorId: ACTOR, combatantId, held };
  }
  function dropCmd(combatantId: string): EncounterCommand {
    return { type: "drop_prepare", actorId: ACTOR, combatantId };
  }

  test("prepare arms heldActions, charges 1 action point, and stamps the readied id onto the once-per-turn ledger", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // actions 2
    s = unwrap(applyEncounter(s, prepareCmd("p1"))).state;
    expect(s.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
    expect(actingBudget(s).actions).toBe(1);
    expect(actingBudget(s).actionUses?.skirmish).toBe(1);
  });

  test("prepare rejects a combatant that is NOT the active actor", () => {
    let s = withCombatants(mech("p1"), mech("p2"));
    s = placeAt(s, "p1", ORIGIN);
    s = placeAt(s, "p2", hexCell(0, 4));
    s = activate(s, "p1"); // actor = p1
    expectRejected(applyEncounter(s, prepareCmd("p2")));
    expect(s.activation.heldActions["p2"]).toBeUndefined();
  });

  test("prepare rejects when nobody is mid-turn", () => {
    const s = placeAt(withCombatants(mech("p1")), "p1", ORIGIN);
    expectRejected(applyEncounter(s, prepareCmd("p1")));
  });

  test("prepare rejects with no Quick action left", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2 })).state; // actions 0
    expectRejected(applyEncounter(s, prepareCmd("p1")));
    expect(s.activation.heldActions["p1"]).toBeUndefined();
  });

  test("prepare rejects once-per-turn — the readied id was already used this turn (via a prior spend_action stamp)", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // actions 2
    // Simulate a Skirmish already fired this turn (the room's normal ledger stamp for a live attack).
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "skirmish" })).state;
    expect(actingBudget(s).actions).toBe(1); // a Quick action remains — the ledger, not the budget, must be what rejects
    const rejection = expectRejected(applyEncounter(s, prepareCmd("p1")));
    expect(rejection.message).toMatch(/already used skirmish/);
    expect(s.activation.heldActions["p1"]).toBeUndefined();
  });

  test("prepare of a readied Invade counts the per-option quick_tech slot, not the collapsed one (RAW Core p.69)", () => {
    const HELD_INVADE = { readiedActionId: "quick_tech", weapon: "act_invade", triggerText: "when foe moves, invade" };
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1"); // actions 2
    // A Scan already taken this turn: the live ledger stamps both the action and its option slot.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "quick_tech" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, actionId: "quick_tech:act_scan" })).state;
    const armed = unwrap(applyEncounter(s, { type: "prepare", actorId: ACTOR, combatantId: "p1", held: HELD_INVADE })).state;
    expect(armed.activation.heldActions["p1"]).toEqual(HELD_INVADE);
    expect(actingBudget(armed).actionUses?.["quick_tech"]).toBe(2);
    expect(actingBudget(armed).actionUses?.["quick_tech:act_invade"]).toBe(1);

    // An Invade already taken this turn: Preparing another is the same option twice.
    let t = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    t = unwrap(applyEncounter(t, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "quick_tech" })).state;
    t = unwrap(applyEncounter(t, { type: "spend_action", actorId: ACTOR, points: 0, actionId: "quick_tech:act_invade" })).state;
    const rejection = expectRejected(applyEncounter(t, { type: "prepare", actorId: ACTOR, combatantId: "p1", held: HELD_INVADE }));
    expect(rejection.message).toMatch(/already used this Quick Tech option \(quick_tech:act_invade\)/);
  });

  test("prepare rejects re-Preparing while already holding (at most one per combatant)", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, prepareCmd("p1"))).state; // actions 1, holding skirmish
    const rejection = expectRejected(applyEncounter(s, prepareCmd("p1", { readiedActionId: "boost", triggerText: "when hit, boost away" })));
    expect(rejection.message).toMatch(/already holding/);
    expect(s.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH); // untouched by the rejected second Prepare
  });

  test("prepare rejects mid-attack — the gotcha, explicitly gated (RAW Core p.62)", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "p1", action: "barrage", weapon: "w1" })).state;
    const rejection = expectRejected(applyEncounter(s, prepareCmd("p1")));
    expect(rejection.message).toMatch(/mid-attack/);
    expect(s.activation.heldActions["p1"]).toBeUndefined();
  });

  test("prepare rejects an unknown combatant", () => {
    const s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    expectRejected(applyEncounter(s, prepareCmd("ghost")));
  });

  test("undo of a prepare restores the action point, the ledger stamp, AND clears heldActions (lossless)", () => {
    const s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    expectRoundTrip(s, prepareCmd("p1"));
    const fwd = unwrap(applyEncounter(s, prepareCmd("p1")));
    expect(fwd.state.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.activation.heldActions["p1"]).toBeUndefined();
    expect(actingBudget(back.state).actions).toBe(2);
  });

  test("drop_prepare clears the hold — a no-op (never rejects) when nothing is held", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, prepareCmd("p1"))).state;
    expect(s.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
    s = unwrap(applyEncounter(s, dropCmd("p1"))).state;
    expect(s.activation.heldActions["p1"]).toBeUndefined();
    // The prepare-time spend is NOT refunded — drop carries no economy cost/refund (RAW attaches none).
    expect(actingBudget(s).actions).toBe(1);
    // Dropping again is a clean no-op, not a rejection.
    const r = applyEncounter(s, dropCmd("p1"));
    expect(r.ok).toBe(true);
    expect(s.activation.heldActions["p1"]).toBeUndefined();
  });

  test("undo of drop_prepare re-arms the exact dropped record", () => {
    let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, prepareCmd("p1"))).state;
    expectRoundTrip(s, dropCmd("p1"));
    const fwd = unwrap(applyEncounter(s, dropCmd("p1")));
    expect(fwd.state.activation.heldActions["p1"]).toBeUndefined();
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
  });

  describe("lockout — while heldActions[actor] exists, move and Boost (self-enforcing, decision 0052 point 5) are rejected", () => {
    test("move_token is rejected for the holder", () => {
      let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
      s = unwrap(applyEncounter(s, prepareCmd("p1"))).state;
      const rejection = expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(1, 0) }));
      expect(rejection.message).toMatch(/holding a prepared action/);
      expect(s.combatants["p1"]!.pos).toEqual(ORIGIN); // unmoved
    });

    test("boost is rejected for the holder", () => {
      let s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
      s = unwrap(applyEncounter(s, prepareCmd("p1"))).state; // actions 1
      const rejection = expectRejected(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
      expect(rejection.message).toMatch(/holding a prepared action/);
      expect(actingBudget(s).actions).toBe(1); // unchanged by the rejected Boost
    });

    test("a non-holding unit's move/Boost are unaffected by another combatant's hold", () => {
      let s = withCombatants(mech("p1"), mech("p2"));
      s = placeAt(s, "p1", ORIGIN);
      s = placeAt(s, "p2", hexCell(0, 4));
      s = activate(s, "p1");
      s = unwrap(applyEncounter(s, prepareCmd("p1"))).state; // p1 holds
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
      s = activate(s, "p2"); // p2's turn — unaffected by p1's hold
      s = unwrap(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p2" })).state;
      expect(actingBudget(s).actions).toBe(1); // p2 Boosted successfully
    });
  });

  describe("the LAPSE — a holder's own next activate() clears the leftover hold (Phase 1.4)", () => {
    test("end_round carries a leftover hold FORWARD (not a round-boundary concern — only the holder's own activate() lapses it)", () => {
      let s = activate(placeAt(withCombatants(mech("p1"), npc("p2")), "p1", ORIGIN), "p1");
      s = unwrap(applyEncounter(s, prepareCmd("p1"))).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
      s = placeAt(s, "p2", hexCell(0, 4));
      s = activate(s, "p2");
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p2" })).state;
      s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
      // `freshActivation` (which `end_round` mints from) defaults `heldActions` to `{}` — this
      // pins that `end_round` splices the PRIOR held map back in rather than losing it.
      expect(s.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
    });

    test("activate() clears heldActions for the activating combatant, beside the reaction-slot refresh", () => {
      // p2 is an NPC (not a second PC mech) so side-alternation opens round 2 back on
      // pc — the same `mech + npc` shape the round-end tests above use.
      let s = activate(placeAt(withCombatants(mech("p1"), npc("p2")), "p1", ORIGIN), "p1");
      s = unwrap(applyEncounter(s, prepareCmd("p1"))).state;
      expect(s.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
      // p1's hold survives the idle gap and another combatant's turn (a top-level ActivationState
      // sibling, not scoped to `acting`).
      expect(s.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
      s = placeAt(s, "p2", hexCell(0, 4));
      s = activate(s, "p2");
      expect(s.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH); // still armed — not p1's own turn yet
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p2" })).state;
      s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
      // p1's OWN next activation is the lapse boundary.
      s = activate(s, "p1");
      expect(s.activation.heldActions["p1"]).toBeUndefined();
      // The lapse is a pure clear — nothing further is spent/refunded; the fresh turn's budget
      // and reaction slot are the ordinary `activate` reset, untouched by the lapse itself.
      expect(actingBudget(s).actions).toBe(2);
      expect(reactionSlotOpen(s.activation, "p1")).toBe(true);
    });

    test("undo of the lapsing activate() restores the lapsed hold (the whole-activation `set_activation` inverse)", () => {
      let s = activate(placeAt(withCombatants(mech("p1"), npc("p2")), "p1", ORIGIN), "p1");
      s = unwrap(applyEncounter(s, prepareCmd("p1"))).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
      s = placeAt(s, "p2", hexCell(0, 4));
      s = activate(s, "p2");
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p2" })).state;
      s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
      const fwd = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" }));
      expect(fwd.state.activation.heldActions["p1"]).toBeUndefined();
      const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
      expect(back.state.activation.heldActions["p1"]).toEqual(HELD_SKIRMISH);
    });
  });
});

describe("stand_up — Prone stand mechanic (status-movement-gates Phase 3, RAW Core p.77)", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  function prone(id: string, extra: Partial<Combatant["statuses"][number]> = {}): Combatant {
    const p = mech(id);
    return { ...p, statuses: [{ name: "Prone", expiry: { kind: "until_removed" } as const, ...extra }] };
  }
  function withStatuses(id: string, names: string[]): Combatant {
    const p = mech(id);
    return { ...p, statuses: names.map((name) => ({ name, expiry: { kind: "until_removed" } as const })) };
  }
  function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  function activate(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }
  function move(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  function boost(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "boost", actorId: ACTOR, combatantId: id })).state;
  }

  test("THE HAPPY PATH: an acting, Prone unit with its standard move unspent stands up — Prone clears, move zeroes, pos/actions untouched", () => {
    let s = activate(placeAt(withCombatants(prone("p1")), "p1", ORIGIN), "p1"); // move 4/4, actions 2
    const before = s.combatants["p1"]!.pos;
    s = unwrap(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" })).state;
    expect(s.combatants["p1"]!.statuses).toEqual([]);
    expect(actingBudget(s).move).toBe(0);
    expect(actingBudget(s).actions).toBe(2); // no action spent — it replaces the standard move
    expect(s.combatants["p1"]!.pos).toEqual(before); // pos is NEVER touched
  });

  // ── the full legality matrix — one reject per resolved-decision-4 requirement ──────────

  test("REJECT 1/5: not the acting unit (out of turn)", () => {
    let s = withCombatants(prone("p1"), mech("p2"));
    s = placeAt(s, "p1", ORIGIN);
    s = placeAt(s, "p2", hexCell(0, 4));
    s = activate(s, "p2"); // p2 is acting, not p1
    const rejection = expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
    expect(rejection.message).toMatch(/turn/);
    expect(s.combatants["p1"]!.statuses).toEqual([{ name: "Prone", expiry: { kind: "until_removed" } }]); // unchanged
  });

  test("REJECT 1/5 (idle variant): rejected when nobody is mid-turn at all", () => {
    const s = placeAt(withCombatants(prone("p1")), "p1", ORIGIN); // never activated
    expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
  });

  test("REJECT 2/5: not Prone — nothing to stand up from", () => {
    const s = activate(placeAt(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    const rejection = expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
    expect(rejection.message).toMatch(/not Prone/);
  });

  test("REJECT 3/5: Immobilized — RAW-explicit, its own distinct message", () => {
    const s = activate(placeAt(withCombatants(withStatuses("p1", ["Prone", "Immobilized"])), "p1", ORIGIN), "p1");
    const rejection = expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
    expect(rejection.message).toMatch(/Immobilized/);
  });

  test("Immobilized + Stunned together are never double-reported — Immobilized's message wins", () => {
    const s = activate(placeAt(withCombatants(withStatuses("p1", ["Prone", "Immobilized", "Stunned"])), "p1", ORIGIN), "p1");
    const rejection = expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
    expect(rejection.message).toMatch(/Immobilized/);
    expect(rejection.message).not.toMatch(/Stunned/);
  });

  test("REJECT 4/5: Stunned bars voluntary standing (the voluntaryMoveBar Stunned arm)", () => {
    const s = activate(placeAt(withCombatants(withStatuses("p1", ["Prone", "Stunned"])), "p1", ORIGIN), "p1");
    const rejection = expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
    expect(rejection.message).toMatch(/Stunned/);
  });

  test("REJECT 4/5 (Shut Down variant): the isStunned() composite, never the literal name alone", () => {
    const s = activate(placeAt(withCombatants(withStatuses("p1", ["Prone", "Shut Down"])), "p1", ORIGIN), "p1");
    expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
  });

  test("REJECT 4/5 (Down and Out variant)", () => {
    const s = activate(placeAt(withCombatants(withStatuses("p1", ["Prone", "Down and Out"])), "p1", ORIGIN), "p1");
    expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
  });

  test("REJECT 5/5 (THE STRICT-STAND FORK, decisions/0065): a unit that already crawled this turn cannot stand", () => {
    let s = activate(placeAt(withCombatants(prone("p1")), "p1", ORIGIN), "p1"); // move 4/4
    // Crawl one hex: Prone's crawl-cost rider charges max(terrainCost, 2) = 2.
    s = move(s, "p1", hexCell(1, 0));
    expect(actingBudget(s).move).toBe(2); // spent part of the standard move
    const rejection = expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
    expect(rejection.message).toMatch(/already spent/);
    expect(s.combatants["p1"]!.statuses).toEqual([{ name: "Prone", expiry: { kind: "until_removed" } }]); // still Prone
  });

  test("stand_up rejects an unknown combatant", () => {
    const s = activate(placeAt(withCombatants(prone("p1")), "p1", ORIGIN), "p1");
    expectRejected(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "ghost" }));
  });

  // ── RAW plays exactly right after a strict stand ───────────────────────────────────────

  test("STAND-THEN-BOOST plays as RAW: stand zeroes the pool, a subsequent Boost grants a fresh Speed", () => {
    let s = activate(placeAt(withCombatants(prone("p1")), "p1", ORIGIN), "p1"); // move 4/4, actions 2
    s = unwrap(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" })).state;
    expect(actingBudget(s).move).toBe(0);
    expect(actingBudget(s).actions).toBe(2);
    s = boost(s, "p1");
    expect(actingBudget(s).move).toBe(4); // a fresh Speed, exactly as RAW
    expect(actingBudget(s).actions).toBe(1); // Boost's own Quick-action cost
  });

  // ── the inverse-forgery trap: undo/redo must restore the EXACT StatusInstance + budget ──

  test("undo restores the EXACT removed StatusInstance (verbatim expiry/source) AND the prior move budget — never re-derived via apply_status", () => {
    const withSource = prone("p1", { expiry: { kind: "end_of_round" } as const, source: "npc1" });
    const s0 = activate(placeAt(withCombatants(withSource), "p1", ORIGIN), "p1"); // move 4/4
    expectRoundTrip(s0, { type: "stand_up", actorId: ACTOR, combatantId: "p1" });
    // Explicit: forward removes Prone + zeroes the pool; undo restores the instance byte-for-byte.
    const fwd = unwrap(applyEncounter(s0, { type: "stand_up", actorId: ACTOR, combatantId: "p1" }));
    expect(fwd.state.combatants["p1"]!.statuses).toEqual([]);
    expect(actingBudget(fwd.state).move).toBe(0);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.combatants["p1"]!.statuses).toEqual([{ name: "Prone", expiry: { kind: "end_of_round" }, source: "npc1" }]);
    expect(actingBudget(back.state).move).toBe(4);
    // Redo (apply the inverse's own inverse) re-reaches the exact post-stand state.
    const redone = unwrap(applyEncounter(back.state, back.inverse));
    expect(redone.state).toEqual(fwd.state);
  });
});

describe("place_token (authoring placement — edit mode, decisions/0028)", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  /** First-place a combatant via the tactical move_token (the play-path placement). */
  function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  /** Mark a cell movement-solid (terrain wall). */
  function solidify(state: EncounterState, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "set_terrain", actorId: ACTOR, cell, terrain: customTerrainCell({ blocksMovement: true }) })).state;
  }

  test("drops the speed budget — a placement out of movement range is accepted (where move_token rejects)", () => {
    // mech speed = 4; (0,0) → (5,0) is distance 5. move_token rejects this exact move
    // (see the move_token suite); place_token accepts it — the tactical tier is gone.
    const s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    const far = hexCell(5, 0);
    const fwd = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: far }));
    expect(fwd.state.combatants["m1"]!.pos).toEqual(far);
    expect(fwd.events).toEqual([{ type: "encounter_changed", combatantId: "m1" }]);
  });

  test("drops pathing — a placement with no available path is accepted", () => {
    // Ring the destination with movement-solid terrain so move_token can't reach it
    // (no path in), then place there anyway. The dest cell itself stays open (footprint fits).
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    const dest = hexCell(2, 0);
    // The six axial neighbors of (2,0) — fully enclose it.
    for (const n of [hexCell(3, 0), hexCell(1, 0), hexCell(2, 1), hexCell(2, -1), hexCell(3, -1), hexCell(1, 1)]) {
      s = solidify(s, n);
    }
    // move_token can't path into the enclosed cell…
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: dest }));
    // …but place_token sets it directly (footprint of the open dest cell still fits).
    const fwd = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: dest }));
    expect(fwd.state.combatants["m1"]!.pos).toEqual(dest);
  });

  test("keeps the footprint invariant — placing onto another token is rejected", () => {
    let s = withCombatants(mech("m1"), mech("m2"));
    s = placeAt(s, "m1", ORIGIN);
    s = placeAt(s, "m2", hexCell(2, 0));
    expectRejected(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: hexCell(2, 0) }));
  });

  test("keeps the footprint invariant — placing off the map is rejected", () => {
    let s: EncounterState = { ...withCombatants(mech("m1")), mapRadius: 1 };
    s = placeAt(s, "m1", ORIGIN);
    expectRejected(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: hexCell(2, 0) }));
  });

  test("first-places an unplaced token (null → cell); inverse restores null", () => {
    const s = withCombatants(mech("m1"));
    expect(s.combatants["m1"]!.pos).toBeNull();
    const fwd = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: ORIGIN }));
    expect(fwd.state.combatants["m1"]!.pos).toEqual(ORIGIN);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
    expect(back.state.combatants["m1"]!.pos).toBeNull();
  });

  test("round-trips a reposition via its restore_pos inverse", () => {
    const s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    expectRoundTrip(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: hexCell(6, 0) });
  });

  test("repositions a NON-active unit while another is mid-turn — the GM out-of-turn escape (where move_token's activation wall rejects)", () => {
    // Activate m1; m2 is now non-active, so its PLAY-path move_token hits the activation wall.
    // place_token — the EDIT authoring path — repositions m2 anyway (drops budget AND activation).
    let s = withCombatants(mech("m1"), mech("m2"));
    s = placeAt(s, "m1", ORIGIN);
    s = placeAt(s, "m2", hexCell(0, 4));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    // move_token on the non-active m2 is walled off…
    expectRejected(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m2", to: hexCell(1, 4) }));
    // …but place_token (the authoring escape) repositions it freely, mid-turn or not.
    const fwd = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m2", to: hexCell(1, 4) }));
    expect(fwd.state.combatants["m2"]!.pos).toEqual(hexCell(1, 4));
  });

  test("a no-op placement (already at destination) is accepted and round-trips", () => {
    const s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    expectRoundTrip(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: ORIGIN });
  });

  test("rejects an unknown combatant", () => {
    const s = withCombatants(mech("m1"));
    expectRejected(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "ghost", to: ORIGIN }));
  });
});

describe("unknown command type", () => {
  test("rejected with CommandError", () => {
    const s = emptyEncounter("e", "n");
    expectRejected(
      applyEncounter(s, { type: "bogus_command", actorId: ACTOR } as unknown as EncounterCommand),
    );
  });
});

// ── square-mode encounter ───────────────────────────────────────────────────────
// The SAME reducer code runs a `2d-square` encounter: tokens place/move on square
// cells over a Chebyshev metric + rectangle bound, terrain/edges key by `"x,y"`, and
// the tagged-`Position` union is asserted against the encounter's grid. (`withCombatants`
// above builds a 2d-hex encounter; here we build square ones explicitly.)
describe("square-mode encounter — the same reducer, a square grid (Phase 3)", () => {
  /** A fresh square encounter (default mode; default extent 17×17 via gridExtent). */
  const squareEnc = () => emptyEncounter("sq", "Square", "2d-square");
  function withSquare(...cs: Combatant[]): EncounterState {
    let s = squareEnc();
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
    return s;
  }

  test("move_token places a token at a square cell (footprint fits) — pos is a tagged square cell", () => {
    const s = withSquare(mech("m1"));
    const r = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(2, 3) }));
    expect(r.state.combatants["m1"]!.pos).toEqual(squareCell(2, 3));
  });

  test("move_token honors the Chebyshev speed budget (diagonal costs 1)", () => {
    let s = withSquare(mech("m1")); // speed 4
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(0, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state; // real PLAY move needs m1 mid-turn
    // (0,0)→(3,3): Chebyshev distance 3 ≤ 4 → allowed (a pure-diagonal move).
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(3, 3) })).state;
    expect(s.combatants["m1"]!.pos).toEqual(squareCell(3, 3));
    // (3,3)→(3,9): Chebyshev distance 6 > 4 → rejected, anchor unchanged.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(3, 9) }).ok).toBe(false);
  });

  test("move_token rejects a destination outside the rectangle (out-of-bounds)", () => {
    const s = withSquare(mech("m1"));
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(17, 0) }).ok).toBe(false); // x == width
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(-1, 0) }).ok).toBe(false);
    // (16,16) is the far corner, in bounds.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(16, 16) }).ok).toBe(true);
  });

  test("occupancy: a second token can't be placed onto the first's footprint", () => {
    let s = withSquare(mech("m1"), mech("m2"));
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) })).state;
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m2", to: squareCell(5, 5) }).ok).toBe(false);
  });

  test("set_terrain keys by square coords and the inverse round-trips", () => {
    const s = squareEnc();
    const fwd = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(2, 1), terrain: customTerrainCell({ blocksMovement: true }) }));
    expect(fwd.state.terrain).toEqual({ "2,1": customTerrainCell({ blocksMovement: true }) });
    expect(unwrap(applyEncounter(fwd.state, fwd.inverse)).state).toEqual(s);
  });

  test("set_edge on an adjacent square pair (incl. diagonal) round-trips; rejects non-adjacent", () => {
    const s = squareEnc();
    // Orthogonal neighbours are Chebyshev distance 1.
    const e = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: squareCell(2, 1), b: squareCell(3, 1), edge: { blocksMovement: true } }));
    expect(Object.keys(e.state.edges)).toHaveLength(1);
    expect(unwrap(applyEncounter(e.state, e.inverse)).state).toEqual(s);
    // A diagonal neighbour is also adjacent on a square grid (Chebyshev distance 1).
    expect(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: squareCell(2, 1), b: squareCell(3, 2), edge: { blocksMovement: true } }).ok).toBe(true);
    // Two cells apart → not an edge.
    expect(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: squareCell(0, 0), b: squareCell(2, 0), edge: { blocksMovement: true } }).ok).toBe(false);
  });

  test("tagged-Position matches the grid: a hex cell is rejected in a square encounter (and vice versa)", () => {
    const sq = withSquare(mech("m1"));
    const r1 = applyEncounter(sq, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0, -1) });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error.message).toContain("hex cell");
    // The mirror: a square cell into a hex encounter (the `withCombatants` helper is 2d-hex).
    const hex = withCombatants(mech("m1"));
    expect(applyEncounter(hex, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(1, 0) }).ok).toBe(false);
  });

  test("set_grid_mode empty-map guard: accepts on an empty map, rejects once there's content", () => {
    // Empty square map → switching to hex is allowed (and round-trips).
    expect(applyEncounter(squareEnc(), { type: "set_grid_mode", actorId: ACTOR, gridMode: "2d-hex" }).ok).toBe(true);
    // A placed combatant blocks the switch.
    let placed = withSquare(mech("m1"));
    placed = unwrap(applyEncounter(placed, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(1, 1) })).state;
    expect(applyEncounter(placed, { type: "set_grid_mode", actorId: ACTOR, gridMode: "2d-hex" }).ok).toBe(false);
    // Terrain content blocks the switch.
    const terr = unwrap(applyEncounter(squareEnc(), { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ blocksMovement: true }) })).state;
    expect(applyEncounter(terr, { type: "set_grid_mode", actorId: ACTOR, gridMode: "2d-hex" }).ok).toBe(false);
    // A no-op (same mode) is always allowed, even with content.
    expect(applyEncounter(placed, { type: "set_grid_mode", actorId: ACTOR, gridMode: "2d-square" }).ok).toBe(true);
  });

  test("move_token inverse round-trips a square placement (undo of a first placement → unplaced)", () => {
    const s = withSquare(mech("m1"));
    const fwd = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 4) }));
    expect(unwrap(applyEncounter(fwd.state, fwd.inverse)).state).toEqual(s);
  });
});

describe("grant_overcharge (project overcharge — the +1 Quick action grant)", () => {
  // Activate a mech so a per-turn budget is bound (the only state where the grant is meaningful).
  function acting(): EncounterState {
    let s = withCombatants(mech("m1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    return s;
  }

  test("activate seeds an empty actionUses ledger (the once-per-turn gate resets each turn)", () => {
    const s = acting();
    if (s.activation.turn.phase !== "acting") throw new Error("expected acting");
    expect(s.activation.turn.budget.actionUses).toEqual({});
    expect(s.activation.turn.budget.actions).toBe(2);
  });

  test("grant_overcharge grants +1 Quick action AND records actionUses.overcharge", () => {
    const s = acting();
    const r = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: ACTOR, combatantId: "m1" }));
    if (r.state.activation.turn.phase !== "acting") throw new Error("expected acting");
    expect(r.state.activation.turn.budget.actions).toBe(3); // 2 + 1
    expect(r.state.activation.turn.budget.actionUses?.overcharge).toBe(1);
  });

  test("inverse round-trips both the granted action and the cleared flag", () => {
    expectRoundTrip(acting(), { type: "grant_overcharge", actorId: ACTOR, combatantId: "m1" });
  });

  test("a no-op when no one is acting (idle turn) — round-trips cleanly", () => {
    const s = withCombatants(mech("m1")); // deployed, not activated → turn idle
    const r = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: ACTOR, combatantId: "m1" }));
    expect(r.state.activation.turn.phase).toBe("idle");
    expectRoundTrip(s, { type: "grant_overcharge", actorId: ACTOR, combatantId: "m1" });
  });
});

describe("grant_action_allowance (ll0-dsl-primitives-2 Phase G.2, Initiative — the +1 Quick action grant, MINUS grant_overcharge's own ledger stamp)", () => {
  function acting(): EncounterState {
    let s = withCombatants(mech("m1"));
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    return s;
  }

  test("grants +1 Quick action, WITHOUT touching actionUses (the 1/scene cadence rides a different ledger — the frozen affordance cap + spend_action_use, folded separately by the room)", () => {
    const s = acting();
    const r = unwrap(applyEncounter(s, { type: "grant_action_allowance", actorId: ACTOR, combatantId: "m1" }));
    if (r.state.activation.turn.phase !== "acting") throw new Error("expected acting");
    expect(r.state.activation.turn.budget.actions).toBe(3); // 2 + 1
    expect(r.state.activation.turn.budget.actionUses).toEqual({});
  });

  test("inverse round-trips the granted action", () => {
    expectRoundTrip(acting(), { type: "grant_action_allowance", actorId: ACTOR, combatantId: "m1" });
  });

  test("a no-op when no one is acting (idle turn) — round-trips cleanly", () => {
    const s = withCombatants(mech("m1")); // deployed, not activated → turn idle
    const r = unwrap(applyEncounter(s, { type: "grant_action_allowance", actorId: ACTOR, combatantId: "m1" }));
    expect(r.state.activation.turn.phase).toBe("idle");
    expectRoundTrip(s, { type: "grant_action_allowance", actorId: ACTOR, combatantId: "m1" });
  });
});

// ── doors ─────────────────────────────────────────────────────────────────────────

describe("set_door_state", () => {
  /** A door object combatant fixture — authored SHUT (objectProfile.door: true). */
  function door(id: string, name = id): Combatant {
    return {
      id,
      kind: "object",
      name,
      base: {
        maxHp: 10, armor: 2,
        evasion: 5,
        edef: 0,
        speed: 0,
        size: 1,
        maxStructure: undefined,
        maxStress: undefined,
        objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard", door: true },
        allegiance: "npc",
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: null,
    };
  }

  test("rejects a target that isn't door-marked", () => {
    const s = withCombatants(object("wall"));
    const r = applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "wall", open: true });
    const e = expectRejected(r);
    expect(e.message).toMatch(/not a door/);
  });

  test("opens a single (ungrouped) door — adds the \"Open\" status with expiry until_removed", () => {
    let s = withCombatants(door("d"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d", to: hexCell(1, 0) })).state;
    const r = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true }));
    const status = r.state.combatants["d"]?.statuses.find((st) => st.name === "Open");
    expect(status).toBeDefined();
    expect(status?.expiry).toEqual({ kind: "until_removed" }); // NOT "scene" — Destroyed's expiry, never copied here.
  });

  test("shuts an open door — removes the \"Open\" status", () => {
    let s = withCombatants(door("d"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d", to: hexCell(1, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true })).state;
    const r = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: false }));
    expect(r.state.combatants["d"]?.statuses.some((st) => st.name === "Open")).toBe(false);
  });

  test("rejects a no-op toggle — opening an already-open door (idempotent-reject, like apply_status)", () => {
    let s = withCombatants(door("d"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d", to: hexCell(1, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true })).state;
    const r = applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true });
    const e = expectRejected(r);
    expect(e.message).toMatch(/already open/);
  });

  test("rejects a no-op shut on a freshly-authored (already-shut) door", () => {
    const s = withCombatants(door("d"));
    const r = applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: false });
    const e = expectRejected(r);
    expect(e.message).toMatch(/already shut/);
  });

  test("rejects when every section is Destroyed — \"rubble has no door\"", () => {
    let s = withCombatants(door("d"));
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "d", status: "Destroyed" })).state;
    const r = applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true });
    const e = expectRejected(r);
    expect(e.message).toMatch(/rubble has no door/);
  });

  test("group toggle: resolves objectGroupMembers and flips every LIVE section, skipping a Destroyed one", () => {
    let s = withCombatants(
      { ...door("s1"), objectGroupId: "gate-1" },
      { ...door("s2"), objectGroupId: "gate-1" },
    );
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "s1", to: hexCell(1, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "s2", to: hexCell(2, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "s2", status: "Destroyed" })).state;
    const r = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "s1", open: true }));
    expect(r.state.combatants["s1"]?.statuses.some((st) => st.name === "Open")).toBe(true);
    // s2 is destroyed — untouched (no Open status added to a section that no longer has one).
    expect(r.state.combatants["s2"]?.statuses.some((st) => st.name === "Open")).toBe(false);
  });

  test("shut hard-rejects when a live actor occupies a live section's footprint — names the section + cell", () => {
    let s = withCombatants(door("d"), mech("intruder"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d", to: hexCell(1, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true })).state;
    // The doorway is now free — a unit may legitimately stand there.
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "intruder", to: hexCell(1, 0) })).state;
    const r = applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: false });
    const e = expectRejected(r);
    expect(e.message).toMatch(/intruder/);
    expect(e.message).toMatch(/section d/);
  });

  test("an open door's cell accepts place_token and a gameplay path-through", () => {
    let s = withCombatants(door("d"), mech("m1", "m1"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d", to: hexCell(2, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    // m1's base speed is 4 by the `mech()` fixture — one step onto the open doorway succeeds.
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(2, 0) });
    expect(r.ok).toBe(true);
  });

  test("shut restores block + hard cover once the doorway is vacated", () => {
    let s = withCombatants(door("d"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d", to: hexCell(1, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true })).state;
    expect(placements(s).some((p) => p.id === "d")).toBe(false);
    s = unwrap(applyEncounter(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: false })).state;
    expect(placements(s).some((p) => p.id === "d")).toBe(true);
  });

  test("undo round-trips a single-entry open, and a single-entry shut", () => {
    let s = withCombatants(door("d"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d", to: hexCell(1, 0) })).state;
    const opened = expectRoundTrip(s, { type: "set_door_state", actorId: ACTOR, unit: "d", open: true });
    expectRoundTrip(opened, { type: "set_door_state", actorId: ACTOR, unit: "d", open: false });
  });

  test("undo round-trips a multi-section group toggle in one entry", () => {
    let s = withCombatants(
      { ...door("s1"), objectGroupId: "gate-1" },
      { ...door("s2"), objectGroupId: "gate-1" },
    );
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "s1", to: hexCell(1, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "s2", to: hexCell(2, 0) })).state;
    expectRoundTrip(s, { type: "set_door_state", actorId: ACTOR, unit: "s1", open: true });
  });
});

describe("stamp_activated / unstamp_activated (pilots-on-foot-combat D4 — the double-activation guard)", () => {
  test("a genuine first stamp adds the combatant to `activated`", () => {
    const s = withCombatants(mech("p1"));
    const r = unwrap(applyEncounter(s, { type: "stamp_activated", actorId: ACTOR, combatantId: "p1" }));
    expect(r.state.activation.activated).toEqual(["p1"]);
    expect(r.inverse).toEqual({ type: "unstamp_activated", actorId: ACTOR, combatantId: "p1" });
  });

  test("stamping an ALREADY-activated combatant is an idempotent no-op — inverts to itself", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1"); // p1 ends its own turn -> already in `activated`
    const before = s.activation.activated;
    const r = unwrap(applyEncounter(s, { type: "stamp_activated", actorId: ACTOR, combatantId: "p1" }));
    expect(r.state.activation.activated).toEqual(before); // unchanged, not duplicated
    expect(r.inverse).toEqual({ type: "stamp_activated", actorId: ACTOR, combatantId: "p1" });
  });

  test("the double-activation guard: a stamped combatant can't activate_unit this round (D4's real exploit fix)", () => {
    let s = withCombatants(mech("p1"), mech("p2"), npc("e1"));
    s = unwrap(applyEncounter(s, { type: "stamp_activated", actorId: ACTOR, combatantId: "p1" })).state;
    // p1 is stamped WITHOUT having taken a turn — it must still be excluded from activation.
    expectRejected(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" }));
    // p2 (never stamped) activates fine — the stamp is per-combatant, not global.
    const r2 = applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p2" });
    expect(r2.ok).toBe(true);
  });

  test("unstamp_activated (the inverse) removes the combatant from `activated`", () => {
    let s = withCombatants(mech("p1"));
    s = unwrap(applyEncounter(s, { type: "stamp_activated", actorId: ACTOR, combatantId: "p1" })).state;
    const r = unwrap(applyEncounter(s, { type: "unstamp_activated", actorId: ACTOR, combatantId: "p1" }));
    expect(r.state.activation.activated).toEqual([]);
    expect(r.inverse).toEqual({ type: "stamp_activated", actorId: ACTOR, combatantId: "p1" });
  });

  test("stamp_activated round-trips through undo -> redo (a genuine stamp)", () => {
    const s = withCombatants(mech("p1"));
    expectRoundTrip(s, { type: "stamp_activated", actorId: ACTOR, combatantId: "p1" });
  });

  test("stamp_activated round-trips through undo -> redo (the idempotent-no-op case)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = takeTurn(s, "p1");
    expectRoundTrip(s, { type: "stamp_activated", actorId: ACTOR, combatantId: "p1" });
  });

  test("rejects an unknown combatant (sanity check, like every other combatant-keyed command)", () => {
    const s = withCombatants(mech("p1"));
    expectRejected(applyEncounter(s, { type: "stamp_activated", actorId: ACTOR, combatantId: "ghost" }));
  });
});

// ── round + scene cadence substrates ─────────────────────────────────────────────────
describe("spend_action_use — round/scene action-usage grains (action-usage-limits Phase 2, decisions/0072)", () => {
  function spendUse(
    state: EncounterState,
    combatantId: string,
    args: { actionId: string; grain: "round" | "scene"; max?: number },
  ): ReturnType<typeof applyEncounter> {
    return applyEncounter(state, {
      type: "spend_action_use",
      actorId: ACTOR,
      combatantId,
      actionId: args.actionId,
      grain: args.grain,
      ...(args.max !== undefined ? { max: args.max } : {}),
    });
  }

  test("round grain: legal on the 1st use, REJECTED on the 2nd use in the same round, legal again after end_round", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(spendUse(s, "p1", { actionId: "synthetic_1_round", grain: "round" })).state;
    expect(s.activation.actionRoundUses).toEqual({ p1: { synthetic_1_round: 1 } });
    // 2nd use this round: rejected, ledger unchanged.
    expectRejected(spendUse(s, "p1", { actionId: "synthetic_1_round", grain: "round" }));
    expect(s.activation.actionRoundUses).toEqual({ p1: { synthetic_1_round: 1 } });
    // Complete the round (both sides take a turn) and end it — the round-scoped ledger clears.
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    expect(s.activation.actionRoundUses).toEqual({});
    // Legal again next round.
    const again = unwrap(spendUse(s, "p1", { actionId: "synthetic_1_round", grain: "round" }));
    expect(again.state.activation.actionRoundUses).toEqual({ p1: { synthetic_1_round: 1 } });
  });

  test("round grain: a synthetic max: 2 override permits a second use before rejecting the third", () => {
    let s = withCombatants(mech("p1"));
    s = unwrap(spendUse(s, "p1", { actionId: "x", grain: "round", max: 2 })).state;
    s = unwrap(spendUse(s, "p1", { actionId: "x", grain: "round", max: 2 })).state;
    expect(s.activation.actionRoundUses).toEqual({ p1: { x: 2 } });
    expectRejected(spendUse(s, "p1", { actionId: "x", grain: "round", max: 2 }));
  });

  test("round grain: independent per-combatant ledgers — p2's use doesn't touch p1's", () => {
    let s = withCombatants(mech("p1"), mech("p2"));
    s = unwrap(spendUse(s, "p1", { actionId: "x", grain: "round" })).state;
    s = unwrap(spendUse(s, "p2", { actionId: "x", grain: "round" })).state;
    expect(s.activation.actionRoundUses).toEqual({ p1: { x: 1 }, p2: { x: 1 } });
    expectRejected(spendUse(s, "p1", { actionId: "x", grain: "round" }));
    expectRejected(spendUse(s, "p2", { actionId: "x", grain: "round" }));
  });

  test("round grain: undo/redo round-trips exactly (the restore_budget whole-activation snapshot)", () => {
    const s = withCombatants(mech("p1"));
    expectRoundTrip(s, { type: "spend_action_use", actorId: ACTOR, combatantId: "p1", actionId: "synthetic_1_round", grain: "round" });
  });

  test("scene grain: spent for the encounter — 2nd use rejected, NOT cleared by end_round (scene = encounter)", () => {
    let s = withCombatants(mech("p1"), npc("e1"));
    s = unwrap(spendUse(s, "p1", { actionId: "synthetic_1_scene", grain: "scene" })).state;
    expect(s.combatants["p1"]!.current.affordanceState).toEqual({ ["synthetic_1_scene"]: { uses: 1 } });
    expectRejected(spendUse(s, "p1", { actionId: "synthetic_1_scene", grain: "scene" }));
    // Complete + end the round — unlike the round grain, the scene ledger survives untouched.
    s = takeTurn(s, "p1");
    s = takeTurn(s, "e1");
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    expect(s.combatants["p1"]!.current.affordanceState).toEqual({ ["synthetic_1_scene"]: { uses: 1 } });
    expectRejected(spendUse(s, "p1", { actionId: "synthetic_1_scene", grain: "scene" }));
  });

  test("scene grain: undo/redo round-trips exactly (the resource_delta self-inversion)", () => {
    const s = withCombatants(mech("p1"));
    expectRoundTrip(s, { type: "spend_action_use", actorId: ACTOR, combatantId: "p1", actionId: "synthetic_1_scene", grain: "scene" });
  });

  test("scene grain: absent resource key reads as full — a combatant that never spent it is untouched", () => {
    const s = withCombatants(mech("p1"));
    expect(s.combatants["p1"]!.current.resources).toBeUndefined();
  });

  test("rejects an unknown combatant for either grain", () => {
    const s = withCombatants(mech("p1"));
    expectRejected(spendUse(s, "ghost", { actionId: "x", grain: "round" }));
    expectRejected(spendUse(s, "ghost", { actionId: "x", grain: "scene" }));
  });

  // ── charge pooling ──────────────────────────────────────────────────────────────
  // One item can mint MORE THAN ONE composite id (Smoke/HEX Charges' grenade + mine); both
  // draw from the SAME RAW charge pool. The caller threads the frozen cap's `pool` through;
  // `spend_action_use` stamps the ledger under `pool ?? actionId`. **Two tests that each assert a
  // cap of 3 pass identically whether the pool is shared or split — the DISCRIMINATING assertion
  // is spending a MIX of two different actionIds sharing one pool and hitting the SAME wall.**
  describe("charge pooling (`decisions/0123` D4)", () => {
    function spendPooled(
      state: EncounterState,
      combatantId: string,
      args: { actionId: string; grain: "round" | "scene"; max?: number; pool?: string },
    ): ReturnType<typeof applyEncounter> {
      return applyEncounter(state, {
        type: "spend_action_use",
        actorId: ACTOR,
        combatantId,
        actionId: args.actionId,
        grain: args.grain,
        ...(args.max !== undefined ? { max: args.max } : {}),
        ...(args.pool !== undefined ? { pool: args.pool } : {}),
      });
    }

    test("THE DISCRIMINATING PROOF: two DIFFERENT actionIds sharing one `pool` draw from ONE 3-charge counter — a MIX of both exhausts it, and a 4th use of EITHER is rejected", () => {
      let s = withCombatants(mech("p1"));
      const POOL = "ms_pattern_a_smoke_charges";
      // Use A twice, then B once — three total uses across two distinct composite ids, all pooled.
      s = unwrap(spendPooled(s, "p1", { actionId: "ms_pattern_a_smoke_charges:0", grain: "scene", max: 3, pool: POOL })).state;
      s = unwrap(spendPooled(s, "p1", { actionId: "ms_pattern_a_smoke_charges:0", grain: "scene", max: 3, pool: POOL })).state;
      s = unwrap(spendPooled(s, "p1", { actionId: "ms_pattern_a_smoke_charges:1", grain: "scene", max: 3, pool: POOL })).state;
      // The pool's ONE ledger key is at 3/3 — the same key regardless of which actionId spent it.
      expect(s.combatants["p1"]!.current.affordanceState).toEqual({ [POOL]: { uses: 3 } });
      // A 4th use of EITHER id is rejected — this is the assertion a per-id-independent (unpooled)
      // implementation would pass FALSELY: each id individually only has 2/1 uses, well under 3.
      expectRejected(spendPooled(s, "p1", { actionId: "ms_pattern_a_smoke_charges:0", grain: "scene", max: 3, pool: POOL }));
      expectRejected(spendPooled(s, "p1", { actionId: "ms_pattern_a_smoke_charges:1", grain: "scene", max: 3, pool: POOL }));
    });

    test("round-grain pooling: the SAME discriminating proof on the round substrate", () => {
      let s = withCombatants(mech("p1"), npc("e1"));
      const POOL = "ms_pattern_b_hex_charges";
      s = unwrap(spendPooled(s, "p1", { actionId: "ms_pattern_b_hex_charges:0", grain: "round", max: 3, pool: POOL })).state;
      s = unwrap(spendPooled(s, "p1", { actionId: "ms_pattern_b_hex_charges:0", grain: "round", max: 3, pool: POOL })).state;
      s = unwrap(spendPooled(s, "p1", { actionId: "ms_pattern_b_hex_charges:1", grain: "round", max: 3, pool: POOL })).state;
      expect(s.activation.actionRoundUses).toEqual({ p1: { [POOL]: 3 } });
      expectRejected(spendPooled(s, "p1", { actionId: "ms_pattern_b_hex_charges:0", grain: "round", max: 3, pool: POOL }));
      expectRejected(spendPooled(s, "p1", { actionId: "ms_pattern_b_hex_charges:1", grain: "round", max: 3, pool: POOL }));
    });

    // **The negative twin:** without `pool` (the common, non-pooled case — e.g. a system whose
    // actions carry DIFFERING per-action `frequency`), two distinct actionIds on the SAME
    // combatant stay properly
    // INDEPENDENT — pooling must never be the accidental default. Without this test, a future
    // "just pool everything by default" simplification would pass every other test in this file.
    test("NEGATIVE TWIN: no `pool` (absent) — two different actionIds keep SEPARATE counters, never merged", () => {
      let s = withCombatants(mech("p1"));
      s = unwrap(spendPooled(s, "p1", { actionId: "ms_stasis_bolt:0", grain: "scene", max: 1 })).state; // e.g. Charge Stasis Bolt
      // A SEPARATE action on the same item (e.g. Interdiction Point, a differing-frequency
      // sibling) is UNAFFECTED — its own counter starts fresh.
      expect(
        unwrap(spendPooled(s, "p1", { actionId: "ms_stasis_bolt:1", grain: "scene", max: 1 })).state.combatants["p1"]!.current.affordanceState,
      ).toEqual({
        ["ms_stasis_bolt:0"]: { uses: 1 },
        ["ms_stasis_bolt:1"]: { uses: 1 },
      });
      // Re-spending the FIRST id again is rejected on its OWN counter — not saved by the second
      // id's independent room.
      expectRejected(spendPooled(s, "p1", { actionId: "ms_stasis_bolt:0", grain: "scene", max: 1 }));
    });
  });
});

/**
 * **Boost's cost earmark** (`grant_free_action_use{verb:"boost"}`) — e.g. Everest's Hyperspec
 * Fuel Injector, "1/turn, you can Boost as a free action."
 *
 * This lives in `packages/domain` and not in the rules-layer economy tests for a load-bearing
 * reason: **Boost bypasses `intentCost` entirely.** It rides in as an `encounter_command` and
 * self-enforces inside this reducer, so a `rules`-only implementation of the earmark passes
 * its whole suite while the flagship carrier still charges a Quick action.
 *
 * Every test pairs its grant with a refusal, for non-circularity: "Boost was free" alone
 * passes against an unearmarked sentinel too.
 */
describe("boost — the cost earmark (decisions/0119)", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  function place(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  function activate(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }
  /** Plant `n` Boost earmarks on `id`, through the same key helper the DSL atom writes. */
  function earmark(state: EncounterState, id: string, n = 1): EncounterState {
    return unwrap(
      applyEncounter(state, {
        type: "apply_resolved",
        actorId: ACTOR,
        steps: [{ op: "resource_delta", target: id, key: freeActionUseKey("boost"), delta: n }],
        kind: "test_seed",
      }),
    ).state;
  }
  const boostCmd = { type: "boost", actorId: ACTOR, combatantId: "p1" } as const;

  test("a held earmark makes Boost FREE — the move is granted with no action point spent", () => {
    let s = earmark(activate(place(withCombatants(mech("p1")), "p1", ORIGIN), "p1"), "p1"); // move 4, actions 2
    s = unwrap(applyEncounter(s, boostCmd)).state;
    expect(actingBudget(s).move).toBe(8);    // the Speed grant landed, exactly as unearmarked
    expect(actingBudget(s).actions).toBe(2); // and NOTHING was charged — this is the fix
    // The refusal half: the earmark was actually burnt, not merely read. Without this, a
    // re-grantable earmark would free every Boost forever.
    expect(freeActionUses(s.combatants["p1"]!.current.resources, "boost")).toBe(0);
  });

  test("WITHOUT the earmark the identical Boost costs a point — the fixture discriminates", () => {
    let s = activate(place(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, boostCmd)).state;
    expect(actingBudget(s).actions).toBe(1);
  });

  test("an earmark does NOT lift the once-per-turn wall — the two axes are orthogonal", () => {
    // The cost axis and the ALLOWANCE axis (`grant_action_allowance`) are independent. A carrier
    // that wants both a free Boost and a legal second one authors both atoms; the earmark alone
    // must not silently grant a second use, or it re-creates the over-grant in a new place.
    let s = earmark(activate(place(withCombatants(mech("p1")), "p1", ORIGIN), "p1"), "p1");
    s = unwrap(applyEncounter(s, boostCmd)).state; // free, 1st use
    expectRejected(applyEncounter(s, boostCmd));   // 2nd use blocked by the ledger, not the budget
    expect(actingBudget(s).actions).toBe(2);       // still unspent — the reject changed nothing
  });

  test("both atoms together give RAW's shape: a free first Boost, then a second that costs", () => {
    // The flagship carrier's actual authored behaviour, and the tracker's 1.4 acceptance:
    // "Boosts free once per turn; a second Boost costs a point."
    const p1 = mech("p1");
    const both = { ...p1, base: { ...p1.base, actionAllowances: { boost: 2 } } };
    let s = earmark(activate(place(withCombatants(both), "p1", ORIGIN), "p1"), "p1");
    s = unwrap(applyEncounter(s, boostCmd)).state;
    expect(actingBudget(s).actions).toBe(2); // 1st: free (earmark)
    s = unwrap(applyEncounter(s, boostCmd)).state;
    expect(actingBudget(s).actions).toBe(1); // 2nd: charged — the earmark was spent on the 1st
    expect(actingBudget(s).move).toBe(12);
  });

  test("a free Boost is legal with ZERO action points left — the earmark excuses the budget floor", () => {
    // The case the trait exists for. Pre-fix this rejected outright, since the budget check ran
    // before any earmark was consulted.
    let s = activate(place(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2 })).state; // actions 0
    expectRejected(applyEncounter(s, boostCmd)); // refusal: no earmark, no points → no Boost
    s = earmark(s, "p1");
    const ok2 = unwrap(applyEncounter(s, boostCmd));
    expect(actingBudget(ok2.state).move).toBe(8);
    expect(actingBudget(ok2.state).actions).toBe(0);
  });

  test("THE COMPOUND INVERSE: undoing a free Boost restores the earmark, not just the budget", () => {
    // `restore_budget` restores `state.activation` ONLY — it never touches `current.resources`.
    // So Boost's ordinary inverse is insufficient here, and an undo that "worked" on the budget
    // while silently leaving the earmark burnt would let undo-then-redo charge a point the
    // player was owed for free. This is the gotcha the tracker calls out by name.
    const s = earmark(activate(place(withCombatants(mech("p1")), "p1", ORIGIN), "p1"), "p1");
    expectRoundTrip(s, boostCmd); // full state round-trip, resources included
    const fwd = unwrap(applyEncounter(s, boostCmd));
    expect(freeActionUses(fwd.state.combatants["p1"]!.current.resources, "boost")).toBe(0);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(freeActionUses(back.state.combatants["p1"]!.current.resources, "boost")).toBe(1);
    expect(actingBudget(back.state).move).toBe(4);
    expect(actingBudget(back.state).actions).toBe(2);
    // And redo re-burns it, so the pair is stable rather than merely reversible once.
    const again = unwrap(applyEncounter(back.state, boostCmd));
    expect(freeActionUses(again.state.combatants["p1"]!.current.resources, "boost")).toBe(0);
    expect(actingBudget(again.state).actions).toBe(2);
  });

  test("an unearmarked Boost keeps its plain (non-batch) inverse — no needless compounding", () => {
    const s = activate(place(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    const fwd = unwrap(applyEncounter(s, boostCmd));
    expect(fwd.inverse.type).toBe("restore_budget");
  });
});

// ── TurnBudget.spent — the cost-keyed spend counter (action-ordering-audit Phase 1.1, D2) ──
//
// These tests pin the WRITER at every site. As of Phase 1.2/1.3 the "must be done first"
// window (`turnBudgetVirgin`, `model/actionEconomy.ts`) READS this counter, so a counter that
// is wrong at one site is worse than no counter at all. The reader's own contract is pinned
// separately in `turnBudgetVirgin.test.ts`, and `turns.ts`'s `movedNothing` (Flying grounding)
// reads it as of Phase 2.1 — pinned in `flightFall.test.ts`.
//
// The load-bearing pair is the "grant absorbs a spend" case: it is the whole reason D2 chose
// a counter over the cheap `>=` fix, so it is asserted directly rather than left implied.
describe("TurnBudget.spent — the cost-keyed spend counter (action-ordering-audit Phase 1.1, D2)", () => {
  const ORIGIN: Cell = hexCell(0, 0);

  function place(state: EncounterState, id: string, cell: Cell): EncounterState {
    return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
  }
  function activate(state: EncounterState, id: string): EncounterState {
    return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }
  /** An activated mech at the origin with a full 2-action / 4-move budget and a 0/0 counter. */
  function acting(c: Combatant = mech("p1")): EncounterState {
    return activate(place(withCombatants(c), c.id, ORIGIN), c.id);
  }
  /** Plant `n` Boost earmarks, through the same key helper the DSL atom writes. */
  function earmark(state: EncounterState, id: string, n = 1): EncounterState {
    return unwrap(applyEncounter(state, {
      type: "apply_resolved",
      actorId: ACTOR,
      steps: [{ op: "resource_delta", target: id, key: freeActionUseKey("boost"), delta: n }],
      kind: "test_seed",
    })).state;
  }
  const spent = (s: EncounterState) => actingBudget(s).spent;

  test("activate resets the counter to 0/0 — including a second activation after a fully spent first", () => {
    let s = place(place(withCombatants(mech("p1"), npc("e1")), "p1", ORIGIN), "e1", hexCell(8, 0));
    s = activate(s, "p1");
    expect(spent(s)).toEqual({ actions: 0, move: 0 });
    // Spend everything, then run the round out and re-activate. A carried-over counter would
    // keep the "must be done first" window closed for the rest of the fight.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2 })).state;
    s = place(s, "p1", hexCell(4, 0));
    expect(spent(s)).toEqual({ actions: 2, move: 4 });
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "p1" })).state;
    s = activate(s, "e1");
    // The counter is per-turn and per-actor: e1's own turn starts clean even though p1 just
    // emptied its budget.
    expect(spent(s)).toEqual({ actions: 0, move: 0 });
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ACTOR, combatantId: "e1" })).state;
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: ACTOR })).state;
    s = activate(s, "p1");
    expect(spent(s)).toEqual({ actions: 0, move: 0 });
  });

  // ── site 1/6: spend_action ────────────────────────────────────────────────────────────
  test("spend_action with points > 0 counts the points CHARGED", () => {
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1 })).state;
    expect(spent(s)).toEqual({ actions: 1, move: 0 });
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1 })).state;
    expect(spent(s)).toEqual({ actions: 2, move: 0 });
  });

  test("a ZERO-point spend_action leaves the counter alone — the grant-only row case D1 turns on", () => {
    // Every non-Protocol granted `request_activate` folds `spend_action{points: 0, actionId}`,
    // including rows that grant rather than act (Everest's Initiative, the Hyperspec rider).
    // Those stamp `actionUses` — which is exactly why the window can't read `actionUses` — but
    // they spend nothing, so they must leave this counter at 0.
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, actionId: "everest_initiative" })).state;
    expect(spent(s)).toEqual({ actions: 0, move: 0 });
    // The paired positive: the SAME fold with a real cost does move the counter, so this test
    // can't pass against a writer that simply never fires.
    expect(actingBudget(s).actionUses?.["everest_initiative"]).toBe(1);
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "skirmish" })).state;
    expect(spent(s)).toEqual({ actions: 1, move: 0 });
  });

  test("an out-of-turn reaction spend_action (nobody acting) touches no counter", () => {
    const s = place(withCombatants(mech("p1"), npc("e1")), "p1", ORIGIN);
    const after = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 0, reactionBy: "e1" })).state;
    expect(after.activation.turn).toEqual({ phase: "idle" });
  });

  test("an over-spend still counts as spent, even though the subtraction floors at 0", () => {
    // `actions` floors so replay stays total; the counter must NOT floor with it, or a Full
    // action taken with one point left would read as "nothing done yet".
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1 })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2 })).state;
    expect(actingBudget(s).actions).toBe(0);
    expect(spent(s)).toEqual({ actions: 3, move: 0 });
  });

  // ── site 2/6: boost ───────────────────────────────────────────────────────────────────
  test("a PAID Boost counts its action point and NO move (Boost grants move, never spends it)", () => {
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" })).state;
    expect(actingBudget(s).move).toBe(8);
    expect(spent(s)).toEqual({ actions: 1, move: 0 });
  });

  test("an EARMARKED (free) Boost counts nothing — cost-keying, per D1's knowing divergence", () => {
    let s = earmark(acting(), "p1");
    s = unwrap(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" })).state;
    expect(actingBudget(s).actions).toBe(2); // nothing charged…
    expect(actingBudget(s).move).toBe(8);    // …but the grant landed
    expect(spent(s)).toEqual({ actions: 0, move: 0 });
  });

  // ── site 3/6: move_token ──────────────────────────────────────────────────────────────
  test("a move counts the path cost, accumulating across a split move", () => {
    let s = acting();
    s = place(s, "p1", hexCell(3, 0));
    expect(spent(s)).toEqual({ actions: 0, move: 3 });
    s = place(s, "p1", hexCell(4, 0));
    expect(spent(s)).toEqual({ actions: 0, move: 4 });
  });

  test("a first placement (deploy, pos == null) is budget-exempt and counts nothing", () => {
    // `move_token` doubles as deploy; that arm never touches the budget, so it must never
    // touch the counter either — otherwise every unit starts its turn looking non-virgin.
    const s = activate(place(withCombatants(mech("p1")), "p1", ORIGIN), "p1");
    expect(spent(s)).toEqual({ actions: 0, move: 0 });
  });

  // ── site 4/6: teleport_token ──────────────────────────────────────────────────────────
  test("a teleport counts the flat 1 space, however far it actually travelled", () => {
    const base = mech("p1");
    const blinker: Combatant = { ...base, base: { ...base.base, teleport: { range: 5 } } };
    let s = acting(blinker);
    s = unwrap(applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "p1", to: hexCell(4, 0) })).state;
    expect(actingBudget(s).move).toBe(3);
    expect(spent(s)).toEqual({ actions: 0, move: 1 });
  });

  // ── site 5/6: stand_up (NOT in D2's list of four — see the handler comment) ────────────
  test("stand_up counts the whole standard move it zeroes", () => {
    const p1 = mech("p1");
    const prone: Combatant = { ...p1, statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }] };
    let s = acting(prone);
    s = unwrap(applyEncounter(s, { type: "stand_up", actorId: ACTOR, combatantId: "p1" })).state;
    expect(actingBudget(s).move).toBe(0);
    expect(actingBudget(s).actions).toBe(2); // no action charged — it replaces the standard move
    expect(spent(s)).toEqual({ actions: 0, move: 4 });
  });

  // ── site 6/6: prepare (NOT in D2's list of four — see the handler comment) ─────────────
  test("prepare counts the Quick action it charges directly (it never goes through spend_action)", () => {
    let s = acting();
    s = unwrap(applyEncounter(s, {
      type: "prepare",
      actorId: ACTOR,
      combatantId: "p1",
      held: { readiedActionId: "skirmish", triggerText: "when an ally moves adjacent, fire" },
    })).state;
    expect(actingBudget(s).actions).toBe(1);
    expect(spent(s)).toEqual({ actions: 1, move: 0 });
  });

  // ── the grants: they raise the remaining budget and are NOT spends ─────────────────────
  test("grant_overcharge / grant_action_allowance / grant_move all leave the counter at 0", () => {
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "grant_action_allowance", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "grant_move", actorId: ACTOR, combatantId: "p1", cells: 2 })).state;
    expect(actingBudget(s).actions).toBe(4);
    expect(actingBudget(s).move).toBe(6);
    expect(spent(s)).toEqual({ actions: 0, move: 0 });
  });

  // ── THE case D2 exists for ────────────────────────────────────────────────────────────
  test("a grant absorbs a spend: the REMAINING budget is indistinguishable from pristine, the counter is not", () => {
    // This is the proof that no `===`/`>=` test over what remains can work. Initiative grants
    // +1 Quick (actions 3), a Skirmish takes it back to 2 — byte-identical to a turn in which
    // nothing happened. Same for Overcharge-then-Skirmish.
    const pristine = acting();
    let s = unwrap(applyEncounter(pristine, { type: "grant_action_allowance", actorId: ACTOR, combatantId: "p1" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "skirmish" })).state;
    // The remaining budget: identical. (The refusal half — this is what the old predicate saw.)
    expect(actingBudget(s).actions).toBe(actingBudget(pristine).actions);
    expect(actingBudget(s).move).toBe(actingBudget(pristine).move);
    // The counter: different. (The grant half.)
    expect(spent(s)).toEqual({ actions: 1, move: 0 });
    expect(spent(pristine)).toEqual({ actions: 0, move: 0 });
  });

  // ── the inverses ──────────────────────────────────────────────────────────────────────
  //
  // D2 claims every inverse here is FREE because each command snapshots the whole
  // `ActivationState` rather than a delta. That claim is load-bearing (a narrowed snapshot
  // would silently leave the counter un-undone), and the project risks register asks for it
  // to be pinned, so it is asserted per site rather than assumed.
  test("restore_budget round-trips the counter — spend_action, boost, and a free Boost's compound inverse", () => {
    const s = acting();
    expectRoundTrip(s, { type: "spend_action", actorId: ACTOR, points: 1, actionId: "skirmish" });
    expectRoundTrip(s, { type: "boost", actorId: ACTOR, combatantId: "p1" });
    expectRoundTrip(earmark(s, "p1"), { type: "boost", actorId: ACTOR, combatantId: "p1" });
    expectRoundTrip(s, { type: "prepare", actorId: ACTOR, combatantId: "p1", held: { readiedActionId: "skirmish", triggerText: "t" } });
  });

  test("restore_budget still carries the WHOLE ActivationState — the assumption the free inverse rests on", () => {
    // If `restore_budget` ever narrows to a delta or a field subset, this fails and the spend
    // counter needs an inverse of its own. Stated as an explicit tripwire, not left implicit
    // in the round-trips above.
    let s = acting();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 1 })).state;
    const fwd = unwrap(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "p1" }));
    expect(fwd.inverse).toEqual({ type: "restore_budget", actorId: ACTOR, activation: s.activation });
    // …and the captured activation carries the mid-turn counter, not a rebuilt fresh one.
    const captured = fwd.inverse as { activation: EncounterState["activation"] };
    if (captured.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
    expect(captured.activation.turn.budget.spent).toEqual({ actions: 1, move: 0 });
  });

  test("restore_pos round-trips the counter for both movement sites", () => {
    let s = acting();
    expectRoundTrip(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: hexCell(2, 0) });
    const base = mech("t1");
    const blinker: Combatant = { ...base, base: { ...base.base, teleport: { range: 5 } } };
    s = acting(blinker);
    expectRoundTrip(s, { type: "teleport_token", actorId: ACTOR, combatantId: "t1", to: hexCell(4, 0) });
  });

  test("restore_stand round-trips the counter", () => {
    const p1 = mech("p1");
    const prone: Combatant = { ...p1, statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }] };
    expectRoundTrip(acting(prone), { type: "stand_up", actorId: ACTOR, combatantId: "p1" });
  });
});
