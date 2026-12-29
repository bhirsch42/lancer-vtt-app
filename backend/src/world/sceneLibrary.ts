/**
 * Scene library — the pure glue between an encounter's terrain layer and the
 * world-folder preset store. Two small, side-effect-free functions sit at the heart
 * of the save→load→switch round-trip:
 *
 *   - {@link sceneFromState} captures the *terrain layer only* of a live encounter
 *     (cell terrain + edge walls + map radius) as a named {@link ScenePreset} — the
 *     reusable thing a GM saves. It deliberately drops combatants/turn/order, which
 *     is exactly what lets one preset load into any encounter.
 *   - {@link applyTerrainMapFromScene} builds the single undoable
 *     `apply_terrain_map` command that loads a preset into the active encounter
 *     (the command-first spine — the inverse captures the prior whole map, so a
 *     load undoes in one step).
 *
 * Persistence itself is the {@link WorldStore} (`writeScene`/`readScene`/…); these
 * functions never touch disk, so the round-trip is provable against the in-memory
 * store + the reducer with no I/O.
 */
import { gridExtent, terrainMapProblem, type ApplyTerrainMapCommand, type EncounterBatchCommand, type EncounterState } from "@lancer-vtt/domain";
import type { ScenePreset } from "./store";

/**
 * Capture the terrain layer of `state` as a named preset — cell terrain + edge
 * walls + map radius, nothing else. Clones the maps so the preset can't alias the
 * live encounter state.
 */
export function sceneFromState(name: string, state: EncounterState): ScenePreset {
  // Capture the *effective* extent (through `gridExtent`, not the raw optional fields)
  // so a board that predates explicit dimensions still saves the size it actually
  // renders at, rather than saving `undefined` and losing its shape on reload.
  const { width, height } = gridExtent(state);
  return {
    name,
    terrain: { ...state.terrain },
    edges: { ...state.edges },
    mapRadius: state.mapRadius,
    gridWidth: width,
    gridHeight: height,
  };
}

/**
 * Why a stored scene's terrain cannot be served, or `null` when every cell is a valid tile
 * reference. **The scene half of the v20 wall** (`decisions/0185`): a scene saved before v20
 * stores flag-format cells, which would load as open ground, and there is no converter by ruling.
 * The reducer would reject such a map at `apply_terrain_map` anyway; refusing at the store read
 * names the scene and the fix instead of failing later with a bare cell error.
 */
export function sceneTerrainProblem(scene: { name: string; terrain: unknown }): string | null {
  const problem = terrainMapProblem(scene.terrain);
  if (problem === null) return null;
  return (
    `scene "${scene.name}" cannot be loaded: its ${problem}. Since encounter schema v20 a terrain cell stores a ` +
    "tile reference and flag-format scenes are refused, with no migration by design (decisions/0185). Re-create " +
    `the map and save it again, or convert scenes/${scene.name}.json to tiles by hand (scripts/landing-zone-tile-swap.ts at code 0d71b197 shows how)`
  );
}

/**
 * Build the `apply_terrain_map` command that loads `scene` into the active
 * encounter as one undoable step. The reducer re-normalizes each layer through the
 * same sparsifiers a live edit uses, so a hand-edited preset loads sparse-stable.
 */
export function applyTerrainMapFromScene(
  actorId: string,
  scene: ScenePreset,
): ApplyTerrainMapCommand | EncounterBatchCommand {
  const apply: ApplyTerrainMapCommand = {
    type: "apply_terrain_map",
    actorId,
    terrain: scene.terrain,
    edges: scene.edges,
    mapRadius: scene.mapRadius,
  };
  // A preset that knows its own square extent restores it alongside its terrain, as
  // ONE batch — so the board's size and its contents move together and undo together.
  // Splitting them would let an undo strand a 40×40 terrain layer on a 20×20 board.
  // A preset without dimensions (pre-field, or hex-authored) is the bare command it
  // always was, leaving the target encounter's extent untouched.
  if (scene.gridWidth === undefined || scene.gridHeight === undefined) return apply;
  return {
    type: "batch",
    commands: [
      { type: "resize_grid", actorId, width: scene.gridWidth, height: scene.gridHeight },
      apply,
    ],
  };
}
