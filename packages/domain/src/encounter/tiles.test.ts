/**
 * The terrain tile catalogue (`decisions/0185`): the catalogue pin, the reducer's tile wall, and
 * the key mechanics paths read THROUGH a painted tile — cover, difficult cost, and the tile being
 * the source of a cell's mechanics. The dangerous-terrain path is `@lancer-vtt/rules`'
 * `terrainTiles.test.ts` (the hazard check is rules code).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import {
  cellCover,
  cellProperties,
  customTerrainCell,
  moveCost,
  normalizeTerrainProperties,
  terrainVisibility,
  type TerrainCell,
  type TerrainProperties,
} from "./terrain";
import { TERRAIN_TILES, TILE_TYPE_IDS, tileProperties, terrainCellProblem, type TileType } from "./tiles";
import { squareCell, type Combatant, type EncounterState } from "./types";
import { worldFor } from "./world";
import { EncounterHistory } from "./history";

const GM = "gm";

function paint(state: EncounterState, at: [number, number], terrain: TerrainCell): EncounterState {
  return unwrap(applyEncounter(state, { type: "set_terrain", actorId: GM, cell: squareCell(at[0], at[1]), terrain })).state;
}

function board(): EncounterState {
  return emptyEncounter("e", "Tiles", "2d-square");
}

describe("the catalogue", () => {
  test("every tile's properties survive normalization unchanged — no tile carries dead data", () => {
    // This also enforces the `blocksFlight`-only-with-`blocksMovement` coupling: a tile carrying
    // flight-blocking without movement-blocking would lose it here.
    for (const id of TILE_TYPE_IDS) {
      const { properties } = TERRAIN_TILES[id] as TileType;
      expect({ id, properties: normalizeTerrainProperties(properties) }).toEqual({ id, properties });
    }
  });

  test("open ground is the one tile with no properties; every other tile carries at least one", () => {
    for (const id of TILE_TYPE_IDS) {
      const n = Object.keys((TERRAIN_TILES[id] as TileType).properties).length;
      if (id === "open-ground") expect(n).toBe(0);
      else expect({ id, n: n > 0 }).toEqual({ id, n: true });
    }
  });

  test("the solid tiles that replaced pre-v20 solid cells keep their hard cover (ruling 5, parked)", () => {
    // Mapgen's solid core (rock-outcrop) and prod landing-zone's solid cells (giant-trunk) were
    // stored as { blocksMovement, blocksSight, cover: "hard" } before v20, and `visibility`'s
    // hard-cover adjacency gate DOES read that cover on a sight-blocking neighbour. Dropping it
    // changed cover results, so the tiles keep it until the parked question is ruled.
    for (const id of ["rock-outcrop", "giant-trunk"] as const) {
      expect({ id, properties: TERRAIN_TILES[id].properties as TerrainProperties }).toEqual({
        id,
        properties: { blocksMovement: true, blocksSight: true, cover: "hard" },
      });
    }
  });

  test("a stored cell is checked: flag-shaped, unknown and malformed-custom cells are named", () => {
    expect(terrainCellProblem({ tile: "boulders" })).toBeNull();
    expect(terrainCellProblem({ tile: "custom", properties: { moveCost: 2 } })).toBeNull();
    expect(terrainCellProblem({ blocksMovement: true })).toContain("flag-format");
    expect(terrainCellProblem({ tile: "lava-lake" })).toContain('unknown tile "lava-lake"');
    expect(terrainCellProblem({ tile: "custom" })).toContain("no properties");
  });
});

describe("set_terrain carries a tile", () => {
  test("a catalogue tile is stored as its bare id, and resolves to the catalogue's properties", () => {
    const s = paint(board(), [2, 2], { tile: "thick-brush" });
    expect(s.terrain["2,2"]).toEqual({ tile: "thick-brush" });
    expect(cellProperties(worldFor(s), s.terrain, squareCell(2, 2))).toEqual({ moveCost: 2, cover: "soft" });
  });

  test("an unknown tile id is rejected with a Result error, and state is untouched", () => {
    const s = board();
    const r = applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(1, 1), terrain: { tile: "lava-lake" } as never });
    if (r.ok) throw new Error("expected an unknown tile to be rejected");
    expect(String(r.error)).toContain('unknown tile "lava-lake"');
  });

  test("a flag-shaped cell (a pre-v20 client) is rejected, not stored", () => {
    const r = applyEncounter(board(), { type: "set_terrain", actorId: GM, cell: squareCell(1, 1), terrain: { blocksMovement: true } as never });
    if (r.ok) throw new Error("expected a flag-shaped cell to be rejected");
    expect(String(r.error)).toContain("flag-format");
  });

  test("a custom cell is normalized; one that normalizes to nothing clears the cell", () => {
    let s = paint(board(), [1, 1], customTerrainCell({ moveCost: 1, cover: "soft", hazard: "burn" }));
    expect(s.terrain["1,1"]).toEqual({ tile: "custom", properties: { cover: "soft" } });
    s = paint(s, [1, 1], customTerrainCell({ moveCost: 1, cover: "none" }));
    expect(s.terrain["1,1"]).toBeUndefined();
  });

  test("painting open ground clears the cell, and the inverse restores the prior tile", () => {
    const s = paint(board(), [3, 3], { tile: "lava-field" });
    const r = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: squareCell(3, 3), terrain: { tile: "open-ground" } }));
    expect(r.state.terrain["3,3"]).toBeUndefined();
    expect(r.inverse).toEqual({ type: "set_terrain", actorId: GM, cell: squareCell(3, 3), terrain: { tile: "lava-field" } });
    expect(unwrap(applyEncounter(r.state, r.inverse)).state.terrain).toEqual(s.terrain);
  });

  test("apply_terrain_map rejects a map carrying an unknown or flag-shaped cell, naming it", () => {
    for (const [terrain, needle] of [
      [{ "0,0": { tile: "scree" }, "4,1": { tile: "lava-lake" } }, "terrain cell 4,1"],
      [{ "2,2": { cover: "hard" } }, "terrain cell 2,2"],
    ] as const) {
      const r = applyEncounter(board(), { type: "apply_terrain_map", actorId: GM, terrain: terrain as never, edges: {}, mapRadius: 4 });
      if (r.ok) throw new Error("expected the map to be rejected");
      expect(String(r.error)).toContain(needle);
    }
  });
});

describe("the key mechanics paths read through the tile", () => {
  test("cover: a boulders cell between attacker and target gives HARD cover", () => {
    // Attacker (0,0), boulders at (3,0), target at (4,0), adjacent to the boulders (Core p.65).
    const s = paint(board(), [3, 0], { tile: "boulders" });
    const view = terrainVisibility({ space: worldFor(s), terrain: s.terrain, from: [squareCell(0, 0)], to: [squareCell(4, 0)] });
    expect(view).toEqual({ visible: true, cover: "hard" });
  });

  test("cover: a solid tile next to the target upgrades distant hard cover to HARD, as the pre-v20 solid cell did", () => {
    // Attacker (0,0), boulders (3,0), target (6,0), a solid tile at (6,1). The target is not
    // adjacent to the boulders, but the adjacency gate reads the solid neighbour's hard cover.
    // Before v20 that neighbour was stored as flags with cover "hard"; the tile must match it.
    for (const tile of ["rock-outcrop", "giant-trunk"] as const) {
      const view = (neighbour: TerrainCell) => {
        const s = paint(paint(board(), [3, 0], { tile: "boulders" }), [6, 1], neighbour);
        return terrainVisibility({ space: worldFor(s), terrain: s.terrain, from: [squareCell(0, 0)], to: [squareCell(6, 0)] });
      };
      const preV20 = view(customTerrainCell({ blocksMovement: true, blocksSight: true, cover: "hard" }));
      expect(preV20).toEqual({ visible: true, cover: "hard" });
      expect({ tile, view: view({ tile }) }).toEqual({ tile, view: preV20 });
    }
  });

  test("difficult: entering a thick-brush cell costs 2 of the mover's budget", () => {
    let s = board();
    const m1: Combatant = {
      id: "m1",
      kind: "mech",
      name: "m1",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 10, size: 1, allegiance: "pc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: m1 })).state;
    s = paint(s, [5, 5], { tile: "thick-brush" });
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: "m1", to: squareCell(4, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "m1" })).state;
    const moved = unwrap(applyEncounter(s, { type: "move_token", actorId: GM, combatantId: "m1", to: squareCell(5, 5) })).state;
    const turn = moved.activation.turn;
    expect(turn.phase === "acting" && turn.budget.move).toBe(8); // 10 - 2
  });
});

describe("the tile is the source (decisions/0185)", () => {
  const boulders = TERRAIN_TILES.boulders as TileType;
  const original = boulders.properties;
  afterEach(() => {
    boulders.properties = original;
  });

  test("changing a catalogue entry changes a painted cell's mechanics; a custom cell with the old properties does not follow", () => {
    let s = paint(board(), [3, 0], { tile: "boulders" });
    s = paint(s, [6, 0], customTerrainCell({ cover: "hard" }));
    const space = worldFor(s);
    expect(cellCover(space, s.terrain, squareCell(3, 0))).toBe("hard");
    expect(moveCost(space, s.terrain, squareCell(3, 0))).toBe(1);

    boulders.properties = { moveCost: 3 };

    // The painted boulders cell now reads the edited catalogue entry, with no repaint.
    expect(tileProperties(s.terrain["3,0"]!)).toEqual({ moveCost: 3 });
    expect(cellCover(space, s.terrain, squareCell(3, 0))).toBe("none");
    expect(moveCost(space, s.terrain, squareCell(3, 0))).toBe(3);
    // The custom cell is its own source.
    expect(cellCover(space, s.terrain, squareCell(6, 0))).toBe("hard");
  });
});

describe("the forward log across the v20 wall", () => {
  // `migrate.ts` (the v20 note) relies on this: the persisted `encounters/<id>.log` never carries a
  // terrain payload, so an old log holds nothing in the flag format and a converted encounter keeps
  // its log unchanged. If a terrain command ever starts logging its payload, this goes red and the
  // wall's log story has to be revisited.
  test("set_terrain and apply_terrain_map log a payload-free manual breadcrumb", () => {
    const h = new EncounterHistory({ state: board() });
    h.applyCommand({ type: "set_terrain", actorId: GM, cell: squareCell(1, 1), terrain: { tile: "boulders" } }, GM);
    h.applyCommand({ type: "apply_terrain_map", actorId: GM, terrain: { "2,2": { tile: "scree" } }, edges: {}, mapRadius: 4 }, GM);
    expect(h.resolvedLog()).toEqual([
      { tier: "manual", actorId: GM, kind: "set_terrain", steps: [] },
      { tier: "manual", actorId: GM, kind: "apply_terrain_map", steps: [] },
    ]);
  });
});
