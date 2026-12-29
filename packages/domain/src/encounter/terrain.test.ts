import { describe, expect, test } from "bun:test";
import { CommandError, unwrap, type Result } from "@lancer-vtt/shared";
import { hexKey, hexSpace, type Space } from "@lancer-vtt/space";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import {
  blocksMovement as _blocksMovement,
  blocksSight as _blocksSight,
  cellDangerous as _cellDangerous,
  cellHazard as _cellHazard,
  edgeBlocksMovement as _edgeBlocksMovement,
  edgeBlocksSight as _edgeBlocksSight,
  edgeCover as _edgeCover,
  emptyEdges,
  emptyTerrain,
  moveCost as _moveCost,
  setCellTerrain as _setCellTerrain,
  setEdgeTerrain as _setEdgeTerrain,
  solidTerrainKeys,
  terrainSight as _terrainSight,
  terrainVisibility as _terrainVisibility,
  type TerrainProperties,
  propertiesAtKey,
  type EdgeTerrain,
  type TerrainMap,
  type EdgeMap,
  customTerrainCell,
} from "./terrain";
import { hexCell, type AreaEffect, type Cell, type Combatant, type EncounterState } from "./types";
import type { EncounterCommand } from "./commands";

// These tests exercise the terrain functions on a HEX encounter; bind them to
// `hexSpace` through thin wrappers that keep the pre-Phase-3.3 call shapes (the
// space is threaded in production by the reducer/answerer via `worldFor`). Cells are
// built tagged via `hexCell` (the `axial` constructor of the tagged `Cell` union).
const HS = hexSpace as unknown as Space<Cell>;
const blocksMovement = (t: TerrainMap, c: Cell) => _blocksMovement(HS, t, c);
const blocksSight = (t: TerrainMap, c: Cell) => _blocksSight(HS, t, c);
const moveCost = (t: TerrainMap, c: Cell) => _moveCost(HS, t, c);
const setCellTerrain = (t: TerrainMap, c: Cell, f: TerrainProperties) => _setCellTerrain({ space: HS, terrain: t, cell: c, entry: customTerrainCell(f) });
const cellDangerous = (t: TerrainMap, c: Cell) => _cellDangerous(HS, t, c);
const cellHazard = (t: TerrainMap, c: Cell) => _cellHazard(HS, t, c);
const edgeBlocksMovement = (e: EdgeMap, a: Cell, b: Cell) => _edgeBlocksMovement({ space: HS, edges: e, a, b });
const edgeBlocksSight = (e: EdgeMap, a: Cell, b: Cell) => _edgeBlocksSight({ space: HS, edges: e, a, b });
const edgeCover = (e: EdgeMap, a: Cell, b: Cell) => _edgeCover({ space: HS, edges: e, a, b });
const setEdgeTerrain = (args: { edges: EdgeMap; a: Cell; b: Cell; flags: EdgeTerrain }) => _setEdgeTerrain({ space: HS, ...args });
const terrainSight = (args: { terrain: TerrainMap; a: Cell; b: Cell; edges?: EdgeMap }) => _terrainSight({ space: HS, ...args });
const terrainVisibility = (args: { terrain: TerrainMap; from: Cell[]; to: Cell[]; edges?: EdgeMap; combatants?: Record<string, Combatant>; excludeCoverFrom?: string; areaEffects?: Record<string, AreaEffect> }) =>
  _terrainVisibility({ space: HS, ...args });

const ACTOR = "actor-1";

/** Assert an `applyEncounter` result is an expected rejection (`ok: false`). */
function expectRejected<V>(r: Result<V, CommandError>): CommandError {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("expected a rejection, got ok");
  expect(r.error).toBeInstanceOf(CommandError);
  return r.error;
}
const ORIGIN: Cell = hexCell(0, 0);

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

function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
  return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
}

/** Activate a (PC-side) unit — the only state in which a real PLAY move_token of a placed unit is legal. */
function activate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

function expectRoundTrip(state: EncounterState, command: EncounterCommand): EncounterState {
  const fwd = unwrap(applyEncounter(state, command));
  const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
  expect(back.state).toEqual(state);
  return fwd.state;
}

// ── pure terrain helpers ──────────────────────────────────────────────────────

describe("terrain helpers (pure)", () => {
  test("setCellTerrain replaces flags and stays sparse", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { blocksMovement: true });
    expect(blocksMovement(t, hexCell(1, 0))).toBe(true);
    expect(Object.keys(t)).toEqual(["1,0"]);
  });

  test("clearing a cell ({}) removes it from the map", () => {
    let t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { blocksMovement: true });
    t = setCellTerrain(t, hexCell(1, 0), {});
    expect(t).toEqual({});
  });

  test("normalizes away default/invalid flags (moveCost 1, cover none)", () => {
    const t = setCellTerrain(emptyTerrain(), ORIGIN, { moveCost: 1, cover: "none" });
    expect(t).toEqual({}); // nothing meaningful → cell dropped
  });

  test("moveCost defaults to 1, honors >= 2", () => {
    expect(moveCost(emptyTerrain(), ORIGIN)).toBe(1);
    const t = setCellTerrain(emptyTerrain(), ORIGIN, { moveCost: 3 });
    expect(moveCost(t, ORIGIN)).toBe(3);
  });

  test("solidTerrainKeys collects only movement-blocking cells", () => {
    let t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { blocksMovement: true });
    t = setCellTerrain(t, hexCell(2, 0), { blocksSight: true }); // sight-only, not solid
    expect([...solidTerrainKeys(t)]).toEqual([hexKey(hexCell(1, 0))]);
  });
});

// ── dangerous terrain (`dangerous-terrain`, Core p.62) ────────────────────────

describe("dangerous terrain helpers (pure) — orthogonal to movement/sight", () => {
  test("cellDangerous is false on open ground and on a plain difficult/solid cell", () => {
    expect(cellDangerous(emptyTerrain(), ORIGIN)).toBe(false);
    const t = setCellTerrain(emptyTerrain(), ORIGIN, { moveCost: 2, blocksMovement: true });
    expect(cellDangerous(t, ORIGIN)).toBe(false);
  });

  test("cellHazard defaults to kinetic when unset (even on a dangerous cell)", () => {
    expect(cellHazard(emptyTerrain(), ORIGIN)).toBe("kinetic");
    const t = setCellTerrain(emptyTerrain(), ORIGIN, { dangerous: true });
    expect(cellHazard(t, ORIGIN)).toBe("kinetic");
  });

  test("dangerous + an explicit non-kinetic hazard round-trips through setCellTerrain", () => {
    const t = setCellTerrain(emptyTerrain(), ORIGIN, { dangerous: true, hazard: "burn" });
    expect(cellDangerous(t, ORIGIN)).toBe(true);
    expect(cellHazard(t, ORIGIN)).toBe("burn");
  });

  test("normalizeFlags sparsifies away a kinetic hazard (the default) but keeps a non-default one", () => {
    const kinetic = setCellTerrain(emptyTerrain(), ORIGIN, { dangerous: true, hazard: "kinetic" });
    expect(kinetic).toEqual({ [hexKey(ORIGIN)]: customTerrainCell({ dangerous: true }) });
    const burn = setCellTerrain(emptyTerrain(), ORIGIN, { dangerous: true, hazard: "burn" });
    expect(burn).toEqual({ [hexKey(ORIGIN)]: customTerrainCell({ dangerous: true, hazard: "burn" }) });
  });

  test("hazard is dropped when dangerous is absent/false (meaningless without it)", () => {
    const t = setCellTerrain(emptyTerrain(), ORIGIN, { hazard: "burn" });
    expect(t).toEqual({}); // dangerous absent ⇒ nothing meaningful to store
  });

  test("dangerous is orthogonal to movement: a dangerous-only cell costs 1 and doesn't block", () => {
    const t = setCellTerrain(emptyTerrain(), ORIGIN, { dangerous: true });
    expect(moveCost(t, ORIGIN)).toBe(1);
    expect(blocksMovement(t, ORIGIN)).toBe(false);
    // ...and a cell can independently be BOTH dangerous and difficult, movement cost unaffected by danger.
    const both = setCellTerrain(emptyTerrain(), ORIGIN, { dangerous: true, moveCost: 3 });
    expect(cellDangerous(both, ORIGIN)).toBe(true);
    expect(moveCost(both, ORIGIN)).toBe(3);
  });

  test("dangerous terrain does NOT change move_token's cost/legality (data-layer proof)", () => {
    // A dangerous (but otherwise open) cell costs the ordinary 1 to enter — movement legality is
    // untouched by the `dangerous-terrain` trigger, which lives entirely in `@lancer-vtt/rules`.
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    s = activate(s, "m1");
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: hexCell(1, 0), terrain: customTerrainCell({ dangerous: true, hazard: "energy" }) })).state;
    const ok = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0) }));
    expect(ok.state.combatants["m1"]!.pos).toEqual(hexCell(1, 0));
  });
});

// ── terrainSight (the LoS binding) ────────────────────────────────────────────

describe("terrainSight (center-to-center LoS over terrain)", () => {
  test("clear line is visible", () => {
    expect(terrainSight({ terrain: emptyTerrain(), a: ORIGIN, b: hexCell(3, 0) })).toEqual({ visible: true, cover: "none" });
  });

  test("a sight-blocking cell on the line hides the target", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { blocksSight: true });
    expect(terrainSight({ terrain: t, a: ORIGIN, b: hexCell(2, 0) }).visible).toBe(false);
  });

  test("a solid-but-not-sight cell does NOT block sight", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { blocksMovement: true });
    expect(terrainSight({ terrain: t, a: ORIGIN, b: hexCell(2, 0) }).visible).toBe(true);
  });
});

// ── set_terrain command + reducer ─────────────────────────────────────────────

describe("set_terrain command", () => {
  test("sets a cell's flags and event is encounter-wide", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const fwd = unwrap(applyEncounter(s, {
      type: "set_terrain",
      actorId: ACTOR,
      cell: hexCell(2, -1),
      terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }),
    }));
    expect(fwd.state.terrain).toEqual({ "2,-1": customTerrainCell({ blocksMovement: true, blocksSight: true }) });
    expect(fwd.events).toEqual([{ type: "encounter_changed", combatantId: null }]);
  });

  test("inverse restores prior flags (round-trip on a fresh cell → cleared)", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    expectRoundTrip(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell({ blocksMovement: true }) });
  });

  test("inverse restores prior flags (round-trip overwriting an existing cell)", () => {
    let s = emptyEncounter("e", "n", "2d-hex");
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell({ moveCost: 2 }) })).state;
    expectRoundTrip(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell({ blocksMovement: true }) });
  });

  test("clearing a cell round-trips", () => {
    let s = emptyEncounter("e", "n", "2d-hex");
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell({ blocksSight: true }) })).state;
    expectRoundTrip(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: { tile: "open-ground" } });
  });
});

// ── move_token through terrain (the unified seam) ─────────────────────────────

describe("move_token respects terrain (unified isBlocked seam)", () => {
  test("solid terrain blocks a move into it", () => {
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    s = activate(s, "m1");
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: hexCell(2, 0), terrain: customTerrainCell({ blocksMovement: true }) })).state;
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(2, 0) }),
    );
  });

  test("solid terrain blocks a move THROUGH it (a walled-in target is unreachable)", () => {
    // Wall every neighbour of (3,0) so it's enclosed — even at full speed there's
    // no passable path in, proving terrain gates the *route*, not just the destination.
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN);
    s = activate(s, "m1");
    const target = hexCell(3, 0);
    for (const cell of [hexCell(2, 0), hexCell(3, -1), hexCell(2, 1), hexCell(4, -1), hexCell(4, 0), hexCell(3, 1)]) {
      s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell, terrain: customTerrainCell({ blocksMovement: true }) })).state;
    }
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: target }),
    );
  });

  test("difficult terrain consumes extra speed budget", () => {
    // Make (1,0) difficult (cost 3). mech speed 4. (0,0)→(2,0) direct via (1,0)
    // costs 3 + 1 = 4 (within budget); but a detour also exists. Assert the cell
    // itself respects cost: a speed-2 mech can't reach (1,0) (cost 3 > 2).
    let s = withCombatants({ ...mech("slow"), base: { ...mech("slow").base, speed: 2 } });
    s = placeAt(s, "slow", ORIGIN);
    s = activate(s, "slow");
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: hexCell(1, 0), terrain: customTerrainCell({ moveCost: 3 }) })).state;
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "slow", to: hexCell(1, 0) }),
    );
    // The same mech CAN reach an open neighbour at distance 1 (cost 1).
    const ok = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "slow", to: hexCell(0, 1) }));
    expect(ok.state.combatants["slow"]!.pos).toEqual(hexCell(0, 1));
  });

  test("first placement onto solid terrain is rejected (footprint-validated)", () => {
    let s = withCombatants(mech("m1"));
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell({ blocksMovement: true }) })).state;
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: ORIGIN }),
    );
  });
});

// ── edge layer helpers ───────────────────────────────────────────────────────

describe("edge terrain helpers (pure)", () => {
  test("setEdgeTerrain stores a wall, order-independently", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { blocksMovement: true } });
    expect(edgeBlocksMovement(e, hexCell(0, 0), hexCell(1, 0))).toBe(true);
    // Found from the other side too.
    expect(edgeBlocksMovement(e, hexCell(1, 0), hexCell(0, 0))).toBe(true);
  });

  test("clearing an edge ({}) removes it and stays sparse", () => {
    let e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { blocksSight: true } });
    e = setEdgeTerrain({ edges: e, a: hexCell(1, 0), b: hexCell(0, 0), flags: {} }); // cleared from the reverse side
    expect(e).toEqual({});
  });

  test("sight-only and movement-only edges are distinct flags", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { blocksSight: true } });
    expect(edgeBlocksSight(e, hexCell(0, 0), hexCell(1, 0))).toBe(true);
    expect(edgeBlocksMovement(e, hexCell(0, 0), hexCell(1, 0))).toBe(false);
  });

  test("edgeCover defaults to 'none' on an open boundary", () => {
    expect(edgeCover(emptyEdges(), hexCell(0, 0), hexCell(1, 0))).toBe("none");
  });

  test("edgeCover reads a stored soft/hard grade, found from either side", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { cover: "soft" } });
    expect(edgeCover(e, hexCell(0, 0), hexCell(1, 0))).toBe("soft");
    expect(edgeCover(e, hexCell(1, 0), hexCell(0, 0))).toBe("soft");
  });

  test("edgeCover is orthogonal to blocksMovement — a solid wall with no cover set still reads 'none'", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { blocksMovement: true } });
    expect(edgeCover(e, hexCell(0, 0), hexCell(1, 0))).toBe("none");
  });

  test("a cover-only edge (no blocksMovement) is stored and blocks nothing", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { cover: "hard" } });
    expect(edgeCover(e, hexCell(0, 0), hexCell(1, 0))).toBe("hard");
    expect(edgeBlocksMovement(e, hexCell(0, 0), hexCell(1, 0))).toBe(false);
    expect(edgeBlocksSight(e, hexCell(0, 0), hexCell(1, 0))).toBe(false);
  });
});

// ── terrainSight + terrainVisibility with edges ───────────────────────────────

describe("edge-aware terrainSight + footprint-folding terrainVisibility", () => {
  test("a sight-blocking edge on the line hides the target", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { blocksSight: true } });
    expect(terrainSight({ terrain: emptyTerrain(), a: ORIGIN, b: hexCell(2, 0), edges: e }).visible).toBe(false);
  });

  test("terrainVisibility: clear field ⇒ visible, no cover", () => {
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(3, 0)] });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("terrainVisibility: soft-cover cell on the line ⇒ soft", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "soft" });
    expect(terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(2, 0)] })).toEqual({ visible: true, cover: "soft" });
  });

  test("terrainVisibility: hard cover adjacent to target ⇒ hard", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "hard" });
    expect(terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(2, 0)] })).toEqual({ visible: true, cover: "hard" });
  });

  test("terrainVisibility: distant hard cover ⇒ degrades to soft (RAW adjacency)", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "hard" });
    expect(terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(4, 0)] })).toEqual({ visible: true, cover: "soft" });
  });

  test("terrainVisibility: a sight-blocking edge cuts all lines ⇒ not visible", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(1, 0), b: hexCell(2, 0), flags: { blocksSight: true } });
    expect(terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], edges: e }).visible).toBe(false);
  });

  // ── edge cover ───────────────────────────────────────────────────────────────

  test("a soft-cover edge on the line ⇒ soft, sight stays clear (a fence you can shoot over)", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(1, 0), b: hexCell(2, 0), flags: { cover: "soft" } });
    expect(terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(3, 0)], edges: e }))
      .toEqual({ visible: true, cover: "soft" });
  });

  test("a hard-cover edge on the boundary of the target's footprint ⇒ hard (RAW adjacency, the edge-layer twin of the cell case)", () => {
    // Edge (2,0)|(3,0) sits flush against the target cell (3,0) — the edge-layer
    // adjacency the cell case gets from a neighboring hard-cover cell.
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(2, 0), b: hexCell(3, 0), flags: { cover: "hard" } });
    expect(terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(3, 0)], edges: e }))
      .toEqual({ visible: true, cover: "hard" });
  });

  test("a hard-cover edge NOT touching the target's footprint degrades to soft (same RAW adjacency clause as cells)", () => {
    // Edge (1,0)|(2,0) is on the line but nowhere near the target (5,0) — same
    // degrade-to-soft the cell-layer "distant hard cover" test above exercises.
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(1, 0), b: hexCell(2, 0), flags: { cover: "hard" } });
    expect(terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(5, 0)], edges: e }))
      .toEqual({ visible: true, cover: "soft" });
  });

  test("adjacent attacker/target (2-cell spine): the single crossed edge's cover lands with NO occupancy floor needed", () => {
    // Unlike the cell occupancy floor, edges need no floor: the
    // spine walk between two ADJACENT cells is length 2, and `visibility()`'s edge
    // loop is endpoint-inclusive — the one edge between them is already walked.
    const e = setEdgeTerrain({ edges: emptyEdges(), a: ORIGIN, b: hexCell(1, 0), flags: { cover: "soft" } });
    expect(terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(1, 0)], edges: e }))
      .toEqual({ visible: true, cover: "soft" });
  });

  test("a solid (blocksMovement) edge with no cover set grants none — cover is orthogonal, not inherited from blocksMovement", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(1, 0), b: hexCell(2, 0), flags: { blocksMovement: true } });
    expect(terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(3, 0)], edges: e }))
      .toEqual({ visible: true, cover: "none" });
  });
});

// ── occupancy floor ────────────────────────────────────────────────────────────
// "[rules text omitted] cover" (Core
// p.66) is an occupancy grant, not just a line-intersection one: a target standing
// ON a cover cell gets soft cover even with zero intermediate cells between it and
// the attacker (the near rim of a cloud, or any adjacent shot into foliage/smoke).

describe("terrainVisibility: the occupancy floor (D3)", () => {
  test("target ON a soft-cover cell, attacker adjacent (no intermediate cells at all) ⇒ soft", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "soft" });
    expect(terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(1, 0)] })).toEqual({ visible: true, cover: "soft" });
  });

  test("target ON a hard-cover cell floors to soft, never hard (RAW hard→soft degradation, p.66)", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "hard" });
    expect(terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(1, 0)] })).toEqual({ visible: true, cover: "soft" });
  });

  test("the floor is a floor, never an override — hard cover ON the line stays hard even when the target also occupies a soft cell", () => {
    let t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "hard" }); // on the line, adjacent to target ⇒ hard per the existing fold
    t = setCellTerrain(t, hexCell(2, 0), { cover: "soft" }); // the target's own cell
    expect(terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(2, 0)] })).toEqual({ visible: true, cover: "hard" });
  });

  test("the floor never flips `visible` — a blocked line stays not-visible even when the target occupies a cover cell (decisions/0110)", () => {
    const e = setEdgeTerrain({ edges: emptyEdges(), a: hexCell(0, 0), b: hexCell(1, 0), flags: { blocksSight: true } });
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "soft" });
    expect(terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(1, 0)], edges: e })).toEqual({ visible: false, cover: "none" });
  });
});

// ── object contributions ────────────────────────────────────────────────────────

/** A placed object combatant fixture carrying an `objectProfile`, at `pos`. */
function wallObject(id: string, pos: Cell, profile: Combatant["base"]["objectProfile"]): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, maxStructure: undefined, maxStress: undefined, objectProfile: profile, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

/** A multi-cell (`size`-footprint) hard-cover wall — the {@link wallObject} twin used ONLY by the
 * Size-2+ self-shielding fixture below, which needs a footprint wider than one cell. */
function sizedWallObject(id: string, pos: Cell, size: number): Combatant {
  return { ...wallObject(id, pos, { cover: "hard" }), base: { ...wallObject(id, pos, { cover: "hard" }).base, size } };
}

describe("terrainVisibility folds live object contributions into the SAME closures terrain feeds", () => {
  test("no `combatants` arg ⇒ unaffected (a pure terrain-only query, existing callers)", () => {
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)] });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("a live object with cover:hard grants hard cover exactly like a terrain cell would", () => {
    const wall = wallObject("wall", hexCell(1, 0), { cover: "hard" });
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], combatants: { wall } });
    expect(r).toEqual({ visible: true, cover: "hard" });
  });

  test("a live object with blocksSight fully blocks the sightline (not visible)", () => {
    const wall = wallObject("wall", hexCell(1, 0), { blocksSight: true });
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], combatants: { wall } });
    expect(r.visible).toBe(false);
  });

  test("a DESTROYED object contributes NOTHING — cover/LoS recompute live, the very next query already reflects it", () => {
    const wall: Combatant = { ...wallObject("wall", hexCell(1, 0), { blocksSight: true, cover: "hard" }), statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] };
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], combatants: { wall } });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("a live object with no objectProfile at all (a cosmetic prop) contributes nothing", () => {
    const wall = wallObject("wall", hexCell(1, 0), undefined);
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], combatants: { wall } });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("an OPEN door contributes NOTHING — the twin of the Destroyed exclusion (doors Phase 1, decision 1)", () => {
    const door: Combatant = {
      ...wallObject("door", hexCell(1, 0), { blocksSight: true, cover: "hard", door: true }),
      statuses: [{ name: "Open", expiry: { kind: "until_removed" } }],
    };
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], combatants: { door } });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("a SHUT door (no Open status) contributes exactly like any other wall", () => {
    const door = wallObject("door", hexCell(1, 0), { blocksSight: true, cover: "hard", door: true });
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], combatants: { door } });
    expect(r.visible).toBe(false);
  });

  test("inert-Open containment (decision 4): a raw \"Open\" status on a NON-door wall changes NOTHING — it still blocks", () => {
    const wall: Combatant = {
      ...wallObject("wall", hexCell(1, 0), { blocksSight: true, cover: "hard" }),
      statuses: [{ name: "Open", expiry: { kind: "until_removed" } }],
    };
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(2, 0)], combatants: { wall } });
    expect(r.visible).toBe(false);
  });

  test("terrain and object contributions fold into the SAME query (an unplaced object contributes nothing)", () => {
    const parked: Combatant = { ...wallObject("wall", hexCell(1, 0), { blocksSight: true }), pos: null };
    const t = setCellTerrain(emptyTerrain(), hexCell(1, 0), { cover: "soft" });
    const r = terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(2, 0)], combatants: { wall: parked } });
    // The unplaced object contributes nothing; terrain's own soft cover still applies.
    expect(r).toEqual({ visible: true, cover: "soft" });
  });
});

// ── the self-target fix ─────────────────────────────────────────────────────────
//
// Without a self-exclusion in `objectContributions`, a TARGET that is itself the cover
// object has its own footprint cells in `hardCoverCells`/`softCoverCells` and gains cover
// from its own bulk — every wall/boulder/Jericho-cover section would be -1 Difficulty to
// shoot down. `excludeCoverFrom` (optional, default-undefined) fixes it: pass the target's
// id, and ONLY that combatant's own contribution drops out of the cover sets — never the
// cell itself, so an overlapping second source on the same cell still counts, and terrain
// (never a combatant) is untouched either way.

describe("terrainVisibility: excludeCoverFrom — the self-target fix (D3 amendment, decisions/0118)", () => {
  test("BUG REPRODUCTION (no excludeCoverFrom): a lone hard-cover object gains soft cover from its OWN bulk", () => {
    // The counterfactual: a lone hard-cover object at (3,0), attacker at (0,0), nothing else on
    // the map. Without `excludeCoverFrom` the occupancy floor reads `cover: "soft"` — the object
    // covering itself.
    const wall = wallObject("wall", hexCell(3, 0), { cover: "hard" });
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(3, 0)], combatants: { wall } });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("FIXED: the same lone hard-cover object, targeted directly, grants itself NO cover", () => {
    const wall = wallObject("wall", hexCell(3, 0), { cover: "hard" });
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(3, 0)], combatants: { wall }, excludeCoverFrom: "wall" });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("excludeCoverFrom scopes to the ONE named combatant — a character standing on the SAME object's cell still gets floored", () => {
    // The object is a third party to an attack on the character standing on it — the fix must
    // not blanket-suppress the cell, only the excluded combatant's own contribution to it.
    const wall = wallObject("wall", hexCell(3, 0), { cover: "hard" });
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [ORIGIN], to: [hexCell(3, 0)], combatants: { wall }, excludeCoverFrom: "someone-else" });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("excludeCoverFrom on ONE of two overlapping cover objects leaves the OTHER's cover intact on the same cell", () => {
    const excluded = wallObject("excluded", hexCell(3, 0), { cover: "hard" });
    const other = wallObject("other", hexCell(3, 0), { cover: "soft" });
    const r = terrainVisibility({
      terrain: emptyTerrain(),
      from: [ORIGIN],
      to: [hexCell(3, 0)],
      combatants: { excluded, other },
      excludeCoverFrom: "excluded",
    });
    // "excluded"'s hard cover drops out, but "other"'s soft cover on the SAME cell still counts.
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("excludeCoverFrom never touches TERRAIN cover — terrain is never the target", () => {
    const t = setCellTerrain(emptyTerrain(), hexCell(3, 0), { cover: "hard" });
    // Even naming an id that happens to match a live combatant elsewhere: terrain cover has no
    // combatant identity to exclude, so the floor still applies from the terrain cell alone.
    const r = terrainVisibility({ terrain: t, from: [ORIGIN], to: [hexCell(3, 0)], excludeCoverFrom: "wall" });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  // The bug-reproduction test above only exercises the OCCUPANCY FLOOR (a single-cell object
  // shielding itself by standing on its own cell). A Size-2+ object's footprint is more than one
  // cell, so a shot at ONE of its cells can pass THROUGH ANOTHER of its own cells as an
  // intermediate point on `visibility()`'s spine walk — not the floor at all. `excludeCoverFrom`
  // strips a combatant's cells from `hardCoverCells`/`softCoverCells` unconditionally
  // (`objectContributions`), so it fixes this case too, for free — and this is what pins it.
  test("Size-2+ self-shielding via an INTERMEDIATE footprint cell (not the occupancy floor) — excludeCoverFrom fixes this too", () => {
    // A Size-2 hex object anchored at (3,0): the hex `footprint` "tick-tock" dilation yields
    // THREE cells — (3,0), (4,-1), (3,-1) — derived by running `hexSpace.footprint({q:3,r:0,s:-3}, 2)`,
    // not assumed. Unlike a single-cell object, a line to one of its cells can cross ANOTHER.
    const wall = sizedWallObject("wall", hexCell(3, 0), 2);
    // Attacker at (2,0) — adjacent to the footprint's anchor (3,0) — shoots at (4,-1), the
    // footprint's OTHER cell. The straight hex line from (2,0) to (4,-1) passes through (3,0) as
    // an INTERMEDIATE cell (not an endpoint) — the wall's own other half.
    const withoutExclude = terrainVisibility({ terrain: emptyTerrain(), from: [hexCell(2, 0)], to: [hexCell(4, -1)], combatants: { wall } });
    // BUG REPRODUCTION: without `excludeCoverFrom` this reads "hard" — the wall's own near cell,
    // sitting on the spine between attacker and far cell, shields the far cell from the SAME
    // object's bulk.
    expect(withoutExclude).toEqual({ visible: true, cover: "hard" });
    const withExclude = terrainVisibility({ terrain: emptyTerrain(), from: [hexCell(2, 0)], to: [hexCell(4, -1)], combatants: { wall }, excludeCoverFrom: "wall" });
    // FIXED: excluding the wall's id strips ALL of its cells from the cover sets, not just the
    // `to` endpoint — so the intermediate self-shield drops out too: consistent with the
    // occupancy-floor fix above — an object shouldn't shield itself on either path.
    expect(withExclude).toEqual({ visible: true, cover: "none" });
  });
});

// ── area contributions ──────────────────────────────────────────────────────────
//
// `areaContributions.ts` derives `softCoverCells` from every LIVE `AreaEffect` record
// via `space.disk` and ORs it into the SAME `softCell` closure terrain/object
// contributions already feed `terrainVisibility`. The structural bet is that once areas
// feed that closure, the occupancy floor covers them with **zero** area-specific code —
// walking in/out of a cloud is just a different `to` cell on the SAME query, nothing
// re-registers or re-triggers. These tests PROVE that bet rather than assert it.

/** A Blast-2-shaped smoke cloud fixture, centered on `origin` (default `ORIGIN`). */
function smokeCloud(id: string, overrides: Partial<AreaEffect> = {}): AreaEffect {
  return { id, origin: ORIGIN, shape: "disk", size: 2, grants: "soft_cover", source: "thrower", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0, ...overrides };
}

describe("terrainVisibility folds live area effects into the SAME closure terrain/objects feed (D2/D4)", () => {
  test("no `areaEffects` arg ⇒ unaffected (a pure terrain/object-only query, every pre-Phase-2 caller)", () => {
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [hexCell(6, 0)], to: [hexCell(2, 0)] });
    expect(r).toEqual({ visible: true, cover: "none" });
  });

  test("a target standing INSIDE a live cloud gains soft cover — the occupancy floor covering an area with zero area-specific code", () => {
    const cloud = smokeCloud("cloud-1");
    // hex distance (2,0)->(0,0) = 2 — ON the radius-2 disk's rim, still inside it.
    const r = terrainVisibility({ terrain: emptyTerrain(), from: [hexCell(6, 0)], to: [hexCell(2, 0)], areaEffects: { "cloud-1": cloud } });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("walk-in / walk-out — the SAME query, only the target's cell differs, both directions asserted", () => {
    // A one-shot status stamp passes the walk-OUT case by accident (it never expires just
    // because you moved) — that's exactly how the original bug hid, so both directions are
    // asserted here, not just the walk-in half.
    const cloud = smokeCloud("cloud-1");
    const base = { terrain: emptyTerrain(), from: [hexCell(6, 0)], areaEffects: { "cloud-1": cloud } };
    // Walk IN: the unit at (2,0), distance 2 from the cloud's origin — inside the radius-2 cloud.
    expect(terrainVisibility({ ...base, to: [hexCell(2, 0)] })).toEqual({ visible: true, cover: "soft" });
    // Walk OUT: the SAME unit one cell further out, at (3,0), distance 3 — outside the cloud.
    expect(terrainVisibility({ ...base, to: [hexCell(3, 0)] })).toEqual({ visible: true, cover: "none" });
  });

  test("an OBJECT combatant standing inside the cloud gains cover too — zero enumeration code (D4)", () => {
    // The object carries NO objectProfile of its own (mirrors the "cosmetic prop
    // contributes nothing" fixture above), so any cover this query reports can only have
    // come from the area — never from `objectContributions`. This needs no kind-specific
    // handling: `terrainVisibility`'s floor doesn't know or care whether the
    // `to` cell belongs to a character or an object combatant.
    const prop = wallObject("crate", hexCell(1, 0), undefined);
    const cloud = smokeCloud("cloud-1");
    const r = terrainVisibility({
      terrain: emptyTerrain(),
      from: [hexCell(6, 0)],
      to: [hexCell(1, 0)],
      combatants: { crate: prop },
      areaEffects: { "cloud-1": cloud },
    });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("excludeCoverFrom never suppresses AREA cover — areas have no combatant identity to exclude", () => {
    // A hard-cover object standing inside the cloud, targeted directly (excludeCoverFrom
    // set to its own id, exactly like the self-target fix would apply to an attack on
    // it). Its OWN hard-cover contribution is correctly excluded (would read "none" from
    // the object alone, per the self-target suite above) — but the area's soft cover must still
    // come through, because `areaContributions` doesn't take `excludeCoverFrom` at all and
    // ORs its cells in independently. If this ever regresses to "none", the exclusion
    // mechanism leaked into the area fold — a real defect, not a benign no-op.
    const wall = wallObject("wall", hexCell(1, 0), { cover: "hard" });
    const cloud = smokeCloud("cloud-1");
    const r = terrainVisibility({
      terrain: emptyTerrain(),
      from: [hexCell(6, 0)],
      to: [hexCell(1, 0)],
      combatants: { wall },
      excludeCoverFrom: "wall",
      areaEffects: { "cloud-1": cloud },
    });
    expect(r).toEqual({ visible: true, cover: "soft" });
  });

  test("two overlapping clouds: removing one leaves the OTHER's cover intact on the shared cell — the case that disqualified the terrain route (D1)", () => {
    // cloudA centered (0,0) r=2 covers up to q=2 on the r=0 axis; cloudB centered (4,0) r=2
    // covers q=2..6 — they overlap exactly at (2,0). (0,0) is covered ONLY by cloudA;
    // (2,0) is covered by BOTH; (4,0) is covered ONLY by cloudB.
    const cloudA = smokeCloud("cloud-A", { origin: hexCell(0, 0) });
    const cloudB = smokeCloud("cloud-B", { origin: hexCell(4, 0) });

    // Build a REAL encounter and exercise the actual area_add/area_remove steps through
    // the reducer, not just a hand-assembled areaEffects map — proving the step layer and the
    // cover layer compose correctly together.
    let s = emptyEncounter("enc", "Overlap", "2d-hex");
    s = unwrap(applyEncounter(s, {
      type: "apply_resolved",
      actorId: ACTOR,
      steps: [{ op: "area_add", area: cloudA }, { op: "area_add", area: cloudB }],
    } as EncounterCommand)).state;

    const both = (to: Cell) => terrainVisibility({ terrain: emptyTerrain(), from: [hexCell(-6, 0)], to: [to], areaEffects: s.areaEffects });
    expect(both(hexCell(0, 0))).toEqual({ visible: true, cover: "soft" }); // cloudA only
    expect(both(hexCell(2, 0))).toEqual({ visible: true, cover: "soft" }); // both
    expect(both(hexCell(4, 0))).toEqual({ visible: true, cover: "soft" }); // cloudB only

    // Disperse cloudA (area_remove) — cloudB's record is never touched.
    s = unwrap(applyEncounter(s, {
      type: "apply_resolved",
      actorId: ACTOR,
      steps: [{ op: "area_remove", area: cloudA }],
    } as EncounterCommand)).state;
    expect(s.areaEffects).toEqual({ "cloud-B": cloudB });

    const afterRemoveA = (to: Cell) => terrainVisibility({ terrain: emptyTerrain(), from: [hexCell(-6, 0)], to: [to], areaEffects: s.areaEffects });
    // cloudA's own cell is no longer covered...
    expect(afterRemoveA(hexCell(0, 0))).toEqual({ visible: true, cover: "none" });
    // ...but the shared cell and cloudB's own cell are UNTOUCHED — the case that
    // disqualified the terrain route (a replace-semantics restore would have corrupted
    // one of these; shape-as-truth, materialized on demand, re-derives both fresh).
    expect(afterRemoveA(hexCell(2, 0))).toEqual({ visible: true, cover: "soft" });
    expect(afterRemoveA(hexCell(4, 0))).toEqual({ visible: true, cover: "soft" });
  });
});

// ── set_edge command + reducer ────────────────────────────────────────────────

describe("set_edge command", () => {
  test("sets an edge's flags, canonical-keyed, event encounter-wide", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const fwd = unwrap(applyEncounter(s, {
      type: "set_edge",
      actorId: ACTOR,
      a: hexCell(0, 0),
      b: hexCell(1, 0),
      edge: { blocksMovement: true, blocksSight: true },
    }));
    expect(edgeBlocksMovement(fwd.state.edges, hexCell(1, 0), hexCell(0, 0))).toBe(true);
    expect(fwd.events).toEqual([{ type: "encounter_changed", combatantId: null }]);
  });

  test("rejects non-adjacent cells (an edge is a shared boundary)", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    expectRejected(
      applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(3, 0), edge: { blocksMovement: true } }),
    );
  });

  test("inverse restores prior flags (round-trip on a fresh edge → cleared)", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    expectRoundTrip(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: { blocksMovement: true } });
  });

  test("round-trip overwriting an existing edge restores it exactly", () => {
    let s = emptyEncounter("e", "n", "2d-hex");
    s = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: { blocksSight: true } })).state;
    expectRoundTrip(s, { type: "set_edge", actorId: ACTOR, a: hexCell(1, 0), b: hexCell(0, 0), edge: { blocksMovement: true } });
  });
});

// ── move_token through an edge wall (the two-arg seam) ────────────────────────

describe("move_token respects edge walls (zero-core-change two-arg seam)", () => {
  test("an edge wall blocks the direct step but a detour still reaches", () => {
    let s = placeAt(withCombatants({ ...mech("m1"), base: { ...mech("m1").base, speed: 1 } }), "m1", ORIGIN);
    s = activate(s, "m1");
    s = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: { blocksMovement: true } })).state;
    // Speed-1: the walled east neighbour (1,0) is unreachable...
    expectRejected(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0) }),
    );
    // ...but an open neighbour is fine.
    const ok = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(0, 1) }));
    expect(ok.state.combatants["m1"]!.pos).toEqual(hexCell(0, 1));
  });

  test("with budget to detour, the walled cell is reachable the long way", () => {
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN); // speed 4
    s = activate(s, "m1");
    s = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: { blocksMovement: true } })).state;
    const ok = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0) }));
    expect(ok.state.combatants["m1"]!.pos).toEqual(hexCell(1, 0));
  });
});

// ── apply_terrain_map command (whole-map replace; terrain-editor preset load) ──────

describe("apply_terrain_map command", () => {
  test("replaces terrain + edges + mapRadius wholesale", () => {
    let s = withCombatants(mech("m1"));
    // Seed a prior map so the replace is observable.
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell({ blocksMovement: true }) })).state;
    const fwd = unwrap(applyEncounter(s, {
      type: "apply_terrain_map",
      actorId: ACTOR,
      terrain: { [hexKey(hexCell(1, 0))]: customTerrainCell({ moveCost: 2 }), [hexKey(hexCell(2, 0))]: customTerrainCell({ blocksSight: true }) },
      edges: { [`${hexKey(hexCell(0, 0))}|${hexKey(hexCell(0, 1))}`]: { blocksMovement: true } },
      mapRadius: 5,
    }));
    // The prior solid cell at ORIGIN is gone (replace, not merge).
    expect(blocksMovement(fwd.state.terrain, ORIGIN)).toBe(false);
    expect(moveCost(fwd.state.terrain, hexCell(1, 0))).toBe(2);
    expect(blocksSight(fwd.state.terrain, hexCell(2, 0))).toBe(true);
    expect(edgeBlocksMovement(fwd.state.edges, hexCell(0, 0), hexCell(0, 1))).toBe(true);
    expect(fwd.state.mapRadius).toBe(5);
    // Combatants/turn/order untouched — a preset is the terrain layer only.
    expect(fwd.state.combatants["m1"]).toEqual(s.combatants["m1"]!);
    expect(fwd.state.order).toEqual(s.order);
  });

  test("inverse restores the whole prior map in one step", () => {
    let s = withCombatants(mech("m1"));
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: hexCell(3, 0), terrain: customTerrainCell({ cover: "hard" }) })).state;
    s = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: { blocksSight: true } })).state;
    expectRoundTrip(s, {
      type: "apply_terrain_map",
      actorId: ACTOR,
      terrain: { [hexKey(hexCell(1, 1))]: customTerrainCell({ blocksMovement: true }) },
      edges: {},
      mapRadius: 3,
    });
  });

  test("an empty map clears the field (and round-trips)", () => {
    let s = withCombatants(mech("m1"));
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell({ blocksMovement: true }) })).state;
    const cleared = unwrap(applyEncounter(s, {
      type: "apply_terrain_map",
      actorId: ACTOR,
      terrain: {},
      edges: {},
      mapRadius: 8,
    }));
    expect(cleared.state.terrain).toEqual({});
    expect(cleared.state.edges).toEqual({});
    expectRoundTrip(s, { type: "apply_terrain_map", actorId: ACTOR, terrain: {}, edges: {}, mapRadius: 8 });
  });

  test("incoming flags are sparsified through the same normalizer as set_terrain", () => {
    const s = withCombatants(mech("m1"));
    const fwd = unwrap(applyEncounter(s, {
      type: "apply_terrain_map",
      actorId: ACTOR,
      // A no-op cell (cover:none) and a default moveCost should be dropped.
      terrain: { [hexKey(ORIGIN)]: customTerrainCell({ cover: "none", moveCost: 1 }) },
      edges: {},
      mapRadius: 8,
    }));
    expect(fwd.state.terrain).toEqual({});
  });

  test("rejects a negative mapRadius", () => {
    const s = withCombatants(mech("m1"));
    expectRejected(
      applyEncounter(s, { type: "apply_terrain_map", actorId: ACTOR, terrain: {}, edges: {}, mapRadius: -1 }),
    );
  });

  test("a dangerous cell + its hazard type survive a preset save/load round-trip", () => {
    const s = withCombatants(mech("m1"));
    const fwd = unwrap(applyEncounter(s, {
      type: "apply_terrain_map",
      actorId: ACTOR,
      terrain: {
        [hexKey(hexCell(1, 0))]: customTerrainCell({ dangerous: true }), // kinetic default
        [hexKey(hexCell(2, 0))]: customTerrainCell({ dangerous: true, hazard: "explosive" }),
      },
      edges: {},
      mapRadius: 5,
    }));
    expect(cellDangerous(fwd.state.terrain, hexCell(1, 0))).toBe(true);
    expect(cellHazard(fwd.state.terrain, hexCell(1, 0))).toBe("kinetic");
    expect(cellDangerous(fwd.state.terrain, hexCell(2, 0))).toBe(true);
    expect(cellHazard(fwd.state.terrain, hexCell(2, 0))).toBe("explosive");
    // Undo restores the field (round-trip, `expectRoundTrip`'s discipline inline here since the
    // fixture already carries the forward apply).
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s);
  });
});

// ── blocksFlight round-trip ──────────────────────────────────────────────────
//
// RED-FIRST PIN: `normalizeFlags`/`normalizeEdgeFlags` are allowlist sparsifiers
// (they build an `out: TerrainProperties`/`EdgeTerrain` field-by-field) — an unwired flag
// is silently DROPPED by `setCellTerrain`/`setEdgeTerrain`, and `apply_terrain_map`
// folds through those SAME functions per-entry, so it inherits the drop too. This
// block pins `blocksFlight` survives all three write paths. It was written and run
// red, before the flag existed on `TerrainProperties`/`EdgeTerrain`. The literal
// terrain/edge objects are built as untyped consts (not
// inline-annotated literals) so they compile identically before and after the field
// is added to the types (no excess-property-check noise either way).
describe("blocksFlight survives every write path (red-first sparsifier pin)", () => {
  test("set_terrain: a cell's blocksFlight survives the round trip", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const flags = { blocksMovement: true, blocksFlight: true };
    const fwd = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell(flags) }));
    expect(propertiesAtKey(fwd.state.terrain, hexKey(ORIGIN))?.blocksFlight).toBe(true);
  });

  test("set_edge: an edge's blocksFlight survives the round trip", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const flags = { blocksMovement: true, blocksFlight: true };
    const fwd = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: flags }));
    const key = `${hexKey(hexCell(0, 0))}|${hexKey(hexCell(1, 0))}`;
    // Canonical edge key order isn't asserted here (covered elsewhere) — read via
    // whichever of the two orderings the map actually used.
    const stored = fwd.state.edges[key] ?? fwd.state.edges[`${hexKey(hexCell(1, 0))}|${hexKey(hexCell(0, 0))}`];
    expect(stored?.blocksFlight).toBe(true);
  });

  test("apply_terrain_map: blocksFlight on a cell AND an edge survives the whole-map replace", () => {
    const s = withCombatants(mech("m1"));
    const cellFlags = { blocksMovement: true, blocksFlight: true };
    const edgeFlags = { blocksMovement: true, blocksFlight: true };
    const fwd = unwrap(applyEncounter(s, {
      type: "apply_terrain_map",
      actorId: ACTOR,
      terrain: { [hexKey(hexCell(1, 0))]: customTerrainCell(cellFlags) },
      edges: { [`${hexKey(hexCell(0, 0))}|${hexKey(hexCell(0, 1))}`]: edgeFlags },
      mapRadius: 5,
    }));
    expect(propertiesAtKey(fwd.state.terrain, hexKey(hexCell(1, 0)))?.blocksFlight).toBe(true);
    const edgeKeyStr = `${hexKey(hexCell(0, 0))}|${hexKey(hexCell(0, 1))}`;
    const storedEdge = fwd.state.edges[edgeKeyStr] ?? fwd.state.edges[`${hexKey(hexCell(0, 1))}|${hexKey(hexCell(0, 0))}`];
    expect(storedEdge?.blocksFlight).toBe(true);
  });

  test("D1 coupling: a flight-only cell (no blocksMovement) drops blocksFlight — no 2D physical reading", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const flags = { blocksFlight: true }; // no blocksMovement
    const fwd = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: ORIGIN, terrain: customTerrainCell(flags) }));
    // The whole cell normalizes to `{}` and is removed from the sparse map.
    expect(fwd.state.terrain[hexKey(ORIGIN)]).toBeUndefined();
  });

  test("D1 coupling: a flight-only edge (no blocksMovement) drops blocksFlight", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const flags = { blocksFlight: true }; // no blocksMovement
    const fwd = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: flags }));
    expect(fwd.state.edges).toEqual({});
  });
});

// ── EdgeTerrain.cover round-trip ─────────────────────────────────────────────
//
// RED-FIRST PIN, same discipline as the `blocksFlight` block above: `normalizeEdgeFlags`
// is an allowlist sparsifier, so an unwired `cover` field is silently DROPPED by
// `setEdgeTerrain`, and `apply_terrain_map` folds through the same function per-entry.
// It was written and run red, before `cover` existed on `EdgeTerrain`. Unlike
// `blocksFlight`, `cover` is DELIBERATELY NOT coupled to `blocksMovement` (RAW p.66: a
// fence you can shoot over AND step over is still cover) — the "NOT coupled" test below
// is the direct contrast with the `blocksFlight` coupling tests just above: the identical
// shape (a flag with no `blocksMovement`) survives here where it was dropped there.
describe("EdgeTerrain.cover survives every write path (red-first sparsifier pin, NOT coupled to blocksMovement)", () => {
  test("set_edge: an edge's cover survives the round trip, with no blocksMovement at all", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const flags = { cover: "soft" as const }; // no blocksMovement — orthogonal, unlike blocksFlight
    const fwd = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: flags }));
    const key = `${hexKey(hexCell(0, 0))}|${hexKey(hexCell(1, 0))}`;
    const stored = fwd.state.edges[key] ?? fwd.state.edges[`${hexKey(hexCell(1, 0))}|${hexKey(hexCell(0, 0))}`];
    expect(stored?.cover).toBe("soft");
  });

  test("apply_terrain_map: an edge's cover survives the whole-map replace, with no blocksMovement", () => {
    const s = withCombatants(mech("m1"));
    const edgeFlags = { cover: "hard" as const };
    const fwd = unwrap(applyEncounter(s, {
      type: "apply_terrain_map",
      actorId: ACTOR,
      terrain: {},
      edges: { [`${hexKey(hexCell(0, 0))}|${hexKey(hexCell(0, 1))}`]: edgeFlags },
      mapRadius: 5,
    }));
    const edgeKeyStr = `${hexKey(hexCell(0, 0))}|${hexKey(hexCell(0, 1))}`;
    const storedEdge = fwd.state.edges[edgeKeyStr] ?? fwd.state.edges[`${hexKey(hexCell(0, 1))}|${hexKey(hexCell(0, 0))}`];
    expect(storedEdge?.cover).toBe("hard");
  });

  test("cover:'none' normalizes away, same as the cell layer", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const flags = { cover: "none" as const };
    const fwd = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: flags }));
    expect(fwd.state.edges).toEqual({});
  });

  test("NOT coupled to blocksMovement (contrast with D1's blocksFlight coupling above): a cover-only edge is NOT dropped", () => {
    const s = emptyEncounter("e", "n", "2d-hex");
    const flags = { cover: "soft" as const }; // no blocksMovement, unlike the D1 blocksFlight coupling
    const fwd = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: flags }));
    expect(fwd.state.edges).not.toEqual({});
  });
});
