/**
 * Terrain-preset (scene) library tests.
 *
 * Two layers:
 *  - **WorldStore scene round-trip** (both impls): write a preset, read it back
 *    identical; an absent `scenes/` dir lists `[]` (the absence-UX path); a bad
 *    name is rejected; delete removes it.
 *  - **The save→load→switch round-trip through the rules layer**: capture a built
 *    encounter's terrain layer as a preset (`sceneFromState`), persist it, start a
 *    FRESH encounter, load the preset back via the single undoable `apply_terrain_map`
 *    command (`applyTerrainMapFromScene` + `applyEncounter`), and assert the terrain
 *    reappears — then "switch" to a second preset and back, all undoable in one step.
 *    This is the command-first spine the UI later drives, proven with no UI.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { customTerrainCell, applyEncounter, emptyEncounter, gridExtent, type Cell, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { InMemoryWorldStore } from "./memoryStore";
import { FsWorldStore } from "./fsStore";
import { sceneFromState, applyTerrainMapFromScene } from "./sceneLibrary";
import type { ScenePreset, WorldStore } from "./store";

const ACTOR = "gm";

/** Tagged hex cell literal (the backend has no @lancer-vtt/space dep — inline the shape). */
const cell = (q: number, r: number): Cell => ({ grid: "hex", q, r, s: -q - r });

/** Build an encounter with some terrain + a wall + a non-default radius painted on. */
function builtMap(id = "src"): EncounterState {
  let s = emptyEncounter(id, "Built", "2d-hex");
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: cell(1, 0), terrain: customTerrainCell({ blocksMovement: true }) })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: cell(2, 0), terrain: customTerrainCell({ moveCost: 2 }) })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: cell(3, 0), terrain: customTerrainCell({ blocksSight: true }) })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: cell(0, 1), terrain: customTerrainCell({ cover: "hard" }) })).state;
  s = unwrap(applyEncounter(s, { type: "set_edge", actorId: ACTOR, a: cell(0, 0), b: cell(1, 0), edge: { blocksMovement: true } })).state;
  s = unwrap(applyEncounter(s, { type: "apply_terrain_map", actorId: ACTOR, terrain: s.terrain, edges: s.edges, mapRadius: 6 })).state;
  return s;
}

describe("WorldStore — scene preset round-trip (both impls)", () => {
  const impls: Array<[string, () => Promise<{ store: WorldStore; cleanup: () => Promise<void> }>]> = [
    ["InMemoryWorldStore", async () => ({ store: new InMemoryWorldStore(), cleanup: async () => {} })],
    [
      "FsWorldStore",
      async () => {
        const dir = await mkdtemp(join(tmpdir(), "lvtt-scenes-"));
        return { store: new FsWorldStore(dir), cleanup: () => rm(dir, { recursive: true, force: true }) };
      },
    ],
  ];

  for (const [name, make] of impls) {
    test(`${name}: an absent scenes/ dir lists [] (absence-UX)`, async () => {
      const { store, cleanup } = await make();
      try {
        expect(await store.listScenes()).toEqual([]);
        expect(await store.readScene("nope")).toBeNull();
      } finally {
        await cleanup();
      }
    });

    test(`${name}: write → read round-trips a preset identically`, async () => {
      const { store, cleanup } = await make();
      try {
        const preset: ScenePreset = {
          name: "ridge",
          terrain: { ["1,0"]: customTerrainCell({ blocksMovement: true }), ["2,0"]: customTerrainCell({ moveCost: 2 }) },
          edges: { "0,0|1,0": { blocksSight: true } },
          mapRadius: 5,
        };
        await store.writeScene(preset);
        expect(await store.listScenes()).toEqual(["ridge"]);
        expect(await store.readScene("ridge")).toEqual(preset);
      } finally {
        await cleanup();
      }
    });

    test(`${name}: delete removes a preset (and reports missing)`, async () => {
      const { store, cleanup } = await make();
      try {
        await store.writeScene({ name: "a", terrain: {}, edges: {}, mapRadius: 8 });
        expect(await store.deleteScene("a")).toBe(true);
        expect(await store.listScenes()).toEqual([]);
        expect(await store.deleteScene("a")).toBe(false);
      } finally {
        await cleanup();
      }
    });

    test(`${name}: a malformed scene name is rejected (no path traversal)`, async () => {
      const { store, cleanup } = await make();
      try {
        await expect(store.writeScene({ name: "../escape", terrain: {}, edges: {}, mapRadius: 8 })).rejects.toThrow();
        await expect(store.readScene("a/b")).rejects.toThrow();
      } finally {
        await cleanup();
      }
    });
  }
});

describe("scene library — save → load → switch round-trip (rules layer)", () => {
  test("a built map saves, then loads into a FRESH encounter and reappears", async () => {
    const store = new InMemoryWorldStore();
    const src = builtMap();
    // SAVE: capture the terrain layer only.
    const preset = sceneFromState("arena", src);
    await store.writeScene(preset);
    expect(preset.terrain).toEqual(src.terrain);
    expect(preset.edges).toEqual(src.edges);
    expect(preset.mapRadius).toBe(6);

    // LOAD into a brand-new, featureless encounter (with combatants present, untouched).
    let fresh = emptyEncounter("fresh", "Fresh", "2d-hex");
    fresh = unwrap(applyEncounter(fresh, {
      type: "add_combatant",
      actorId: ACTOR,
      combatant: {
        id: "m1",
        kind: "mech",
        name: "Mech",
        base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
        current: { hp: 10, heat: 0 },
        statuses: [],
        pos: null,
      },
    })).state;
    const stored = await store.readScene("arena");
    expect(stored).not.toBeNull();
    const loaded = unwrap(applyEncounter(fresh, applyTerrainMapFromScene(ACTOR, stored!)));
    // Terrain layer reappears exactly...
    expect(loaded.state.terrain).toEqual(src.terrain);
    expect(loaded.state.edges).toEqual(src.edges);
    expect(loaded.state.mapRadius).toBe(6);
    // ...combatants untouched (a preset carries none).
    expect(loaded.state.combatants["m1"]).toEqual(fresh.combatants["m1"]!);
    // The load is ONE undoable step back to the featureless field.
    const undone = unwrap(applyEncounter(loaded.state, loaded.inverse));
    expect(undone.state.terrain).toEqual({});
    expect(undone.state.edges).toEqual({});
    expect(undone.state.mapRadius).toBe(fresh.mapRadius);
  });

  test("switching between two presets is one undoable load each", async () => {
    const store = new InMemoryWorldStore();
    await store.writeScene(sceneFromState("alpha", builtMap("a")));
    // A different map: just one difficult cell + a smaller radius.
    let bSrc = emptyEncounter("b", "B", "2d-hex");
    bSrc = unwrap(applyEncounter(bSrc, { type: "set_terrain", actorId: ACTOR, cell: cell(0, 2), terrain: customTerrainCell({ moveCost: 3 }) })).state;
    bSrc = unwrap(applyEncounter(bSrc, { type: "apply_terrain_map", actorId: ACTOR, terrain: bSrc.terrain, edges: bSrc.edges, mapRadius: 4 })).state;
    await store.writeScene(sceneFromState("beta", bSrc));

    let enc = emptyEncounter("live", "Live", "2d-hex");
    const alpha = (await store.readScene("alpha"))!;
    const beta = (await store.readScene("beta"))!;

    // Load alpha, then switch to beta — each replaces the whole map.
    const afterAlpha = unwrap(applyEncounter(enc, applyTerrainMapFromScene(ACTOR, alpha)));
    expect(afterAlpha.state.mapRadius).toBe(6);
    const afterBeta = unwrap(applyEncounter(afterAlpha.state, applyTerrainMapFromScene(ACTOR, beta)));
    expect(afterBeta.state.mapRadius).toBe(4);
    expect(afterBeta.state.terrain).toEqual(bSrc.terrain);
    const backToAlpha = unwrap(applyEncounter(afterBeta.state, afterBeta.inverse));
    expect(backToAlpha.state).toEqual(afterAlpha.state);
  });
});

describe("scene library — a square preset carries its own extent", () => {
  /** A 40×24 square board with a couple of painted cells. */
  const squareMap = (): EncounterState => {
    let s = emptyEncounter("sq", "Square", "2d-square");
    s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: ACTOR, width: 40, height: 24 })).state;
    const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: sq(39, 23), terrain: customTerrainCell({ cover: "hard" }) })).state;
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: sq(0, 0), terrain: customTerrainCell({ moveCost: 2 }) })).state;
    return s;
  };

  test("saving captures the square extent, not just the hex radius", () => {
    const preset = sceneFromState("field", squareMap());
    expect(preset.gridWidth).toBe(40);
    expect(preset.gridHeight).toBe(24);
  });

  test("loading restores the extent, so far-corner terrain lands on-board", () => {
    const src = squareMap();
    const preset = sceneFromState("field", src);
    // A fresh square encounter at a DIFFERENT (default) extent — without the preset
    // carrying its own dimensions, the (39,23) cell would land off-board.
    const fresh = emptyEncounter("fresh", "Fresh", "2d-square");
    expect(gridExtent(fresh).width).not.toBe(40);

    const loaded = unwrap(applyEncounter(fresh, applyTerrainMapFromScene(ACTOR, preset)));
    expect(gridExtent(loaded.state)).toEqual({ width: 40, height: 24 });
    expect(loaded.state.terrain).toEqual(src.terrain);
  });

  test("the extent and the terrain undo together, in one step", () => {
    const fresh = emptyEncounter("fresh", "Fresh", "2d-square");
    const before = gridExtent(fresh);
    const loaded = unwrap(applyEncounter(fresh, applyTerrainMapFromScene(ACTOR, sceneFromState("field", squareMap()))));
    const undone = unwrap(applyEncounter(loaded.state, loaded.inverse));
    // Undo must not strand a 40×24 terrain layer on the original board.
    expect(gridExtent(undone.state)).toEqual(before);
    expect(undone.state.terrain).toEqual({});
  });

  test("a preset with no dimensions loads exactly as it always did (back-compat)", () => {
    // Exactly the shape every preset saved before the extent field existed.
    const legacy: ScenePreset = { name: "old", terrain: {}, edges: {}, mapRadius: 6 };
    const cmd = applyTerrainMapFromScene(ACTOR, legacy);
    // No resize is smuggled in — it stays the bare command it always was.
    expect(cmd.type).toBe("apply_terrain_map");

    const fresh = emptyEncounter("fresh", "Fresh", "2d-square");
    const loaded = unwrap(applyEncounter(fresh, cmd));
    // No EXPLICIT extent is written — that's the back-compat contract.
    expect(loaded.state.gridWidth).toBeUndefined();
    expect(loaded.state.gridHeight).toBeUndefined();
    // The *effective* extent still moves with `mapRadius`, because a board carrying no
    // explicit dimensions derives them from the radius (`gridExtent`'s `2·r+1`
    // fallback) and `apply_terrain_map` does set the radius. That coupling predates
    // this field and is deliberately left alone — pinned here so the back-compat path
    // is documented as "unchanged", not mistaken for "extent-preserving".
    expect(gridExtent(loaded.state)).toEqual({ width: 13, height: 13 });
  });
});

describe("scene library — tiles round-trip through a scene (terrain-tile-types Phase 2.3)", () => {
  test("catalogue tiles and custom cells save, persist to disk, and load back as the same tile references", async () => {
    let s = emptyEncounter("tiled", "Tiled", "2d-hex");
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: cell(1, 0), terrain: { tile: "thick-brush" } })).state;
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: cell(2, 0), terrain: { tile: "lava-field" } })).state;
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: cell(0, 1), terrain: customTerrainCell({ moveCost: 3 }) })).state;
    const expected = { "1,0": { tile: "thick-brush" }, "2,0": { tile: "lava-field" }, "0,1": { tile: "custom", properties: { moveCost: 3 } } };
    expect(s.terrain).toEqual(expected as EncounterState["terrain"]);

    const dir = await mkdtemp(join(tmpdir(), "lvtt-scene-tiles-"));
    try {
      const store = new FsWorldStore(dir);
      await store.writeScene(sceneFromState("tiled", s));
      const loaded = (await store.readScene("tiled"))!;
      expect(loaded.terrain).toEqual(expected as EncounterState["terrain"]);

      const fresh = emptyEncounter("dst", "Fresh", "2d-hex");
      const applied = unwrap(applyEncounter(fresh, applyTerrainMapFromScene(ACTOR, loaded)));
      expect(applied.state.terrain).toEqual(expected as EncounterState["terrain"]);
      // One undo takes the whole load back.
      expect(unwrap(applyEncounter(applied.state, applied.inverse)).state.terrain).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
