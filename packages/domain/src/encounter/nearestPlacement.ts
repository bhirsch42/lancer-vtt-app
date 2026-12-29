/**
 * **Nearest-valid placement** — the anchor closest to a requested cell where a footprint fits
 * (projects/placetoken-nearest-valid). `lvtt encounter place --nearest` resolves its cell here,
 * so five tokens dropped on one tile land as a cluster instead of four rejections.
 *
 * An expanding-ring BFS over `world.neighbors` from the requested anchor. Each candidate's whole
 * footprint is tested with {@link placementFitter} (the shared boolean arm); obstacles only fail
 * that test, never prune the enumeration, so a valid cell behind a wall is still found.
 *
 * - **Nearest is the range engine's distance.** Square `distance` is Chebyshev and hex is cube
 *   length, and BFS hop count over `neighbors` equals `distance` on both grids, so ring `d` is
 *   exactly the cells at `world.distance === d`.
 * - **Ties break by BFS insertion order**, which is `DIRECTIONS` order (a fixed literal array
 *   per grid). Deterministic: the same script seeds the same cluster. The unit test pins it.
 * - **Bounded, and it fails rather than falls back.** No fit within `within` rings returns
 *   null; the caller reports it. (`ejectionCellFor` in `@lancer-vtt/rules` is the radius-1 cousin
 *   that deliberately falls back instead, because an automated consequence can't reject.)
 */

import { placementFitter, type PlacementFitArgs } from "./placementFit";
import { encounterGridMode, gridExtent, tagCell, type Cell, type EncounterState } from "./types";
import { worldFor } from "./world";

/** Named arguments for {@link nearestPlacement}. */
export type NearestPlacementArgs = PlacementFitArgs & {
  /** The requested anchor. */
  anchor: Cell;
  /** Search radius in grid distance; clamped to the map's longest side. */
  within: number;
};

/** A found anchor and its grid distance from the requested one (0 when the request itself fits). */
export type NearestPlacement = { anchor: Cell; distance: number };

/** The default `within`: radius 3 covers 48 cells on a square grid. */
export const NEAREST_PLACEMENT_DEFAULT_WITHIN = 3;

/** The nearest anchor within `within` where a `size` footprint fits for `mover`, or null. */
export function nearestPlacement(state: EncounterState, args: NearestPlacementArgs): NearestPlacement | null {
  const world = worldFor(state);
  const fits = placementFitter(state, args);
  const { width, height } = gridExtent(state);
  const within = Math.min(Math.max(0, Math.floor(args.within)), Math.max(width, height));
  const mode = encounterGridMode(state);
  const seen = new Set([world.key(args.anchor)]);
  let ring: Cell[] = [args.anchor];
  for (let distance = 0; distance <= within; distance++) {
    const hit = ring.find(fits);
    if (hit) return { anchor: tagCell(mode, hit), distance };
    const next: Cell[] = [];
    for (const cell of ring) {
      for (const n of world.neighbors(cell)) {
        const k = world.key(n);
        if (seen.has(k)) continue;
        seen.add(k);
        next.push(n);
      }
    }
    ring = next;
  }
  return null;
}
