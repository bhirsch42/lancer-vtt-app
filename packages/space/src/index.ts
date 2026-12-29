/**
 * @lancer-vtt/space — grid-agnostic geometry for the 3D VTT.
 *
 * A small `Space<P>` interface with the generic, written-once pathfinding on
 * top, plus the hex and square realizations. The rules/encounter layers code
 * against `Space`/`hexSpace` and never against `{q,r,s}`. All render-free and
 * rules-free — pixel/screen layout (`Layout`) is a separate per-grid concern,
 * intentionally NOT part of `Space`.
 *
 * Canonical reference: https://www.redblobgames.com/grids/hexagons/
 */

// The interface + its hex and square realizations.
export type { Space, Region } from "./space";
export { cellRegion } from "./space";
export { hexSpace } from "./hexSpace";
export { squareSpace } from "./squareSpace";

// The per-encounter spatial PORT — `Space<P>` grown with the map's extent
// (`inBounds`) + footprint-to-footprint distance (`regionDistance`).
export type { World, Patterns } from "./world";
export { makeWorld, regionDistance } from "./world";

// Directional hex templates (LINE/CONE — the hex twin of `ray`/`cone`).
// Bound into the hex `World` by `makeWorld`.
export { hexRay, hexCone, hexDirectionToward } from "./hexPattern";

// Generic, grid-agnostic pathfinding (takes a Space).
export type { EnterCost, PathOptions, Reachable } from "./path";
export { aStar, reachable } from "./path";

// Footprint-aware token movement (the `move_token` rule; mirrored as the VTT overlay).
export type { Placement, MovementContext, AnchorPathArgs, AnchorLegPathArgs, FootprintFitsArgs, FootprintEndpointFitsArgs, MovePathCostArgs, MovePathFault } from "./movement";
export { occupancyKeys, footprintFits, footprintEndpointFits, reachableAnchors, canMoveTo, moveCostTo, anchorPathTo, anchorLegPath, movePathCost } from "./movement";

// Line-of-sight (pure, grid-agnostic — closure-fed).
export type { Cover, SightResult, SightOptions, VisibilityOptions, Footprint } from "./los";
export { sight, visibility } from "./los";

// Canonical shared-edge keys — thin walls between adjacent cells.
export { edgeKey, parseEdgeKey } from "./edge";

// The Space<P> conformance kit lives at the "@lancer-vtt/space/contract" sub-path,
// NOT this barrel: it imports `bun:test` at module top, so re-exporting it here
// pulls `bun:test` into the frontend's production bundle (vite externalizes it →
// build fails). A grid impl proves itself with `import { runSpaceContract } from
// "@lancer-vtt/space/contract"` from its test file, where bun:test resolves.

// Hex coordinate primitives (the hex impl's building blocks; also used directly).
export type { Hex } from "./coord";
export {
  hex,
  axial,
  hexKey,
  parseHexKey,
  equals,
  add,
  subtract,
  scale,
  DIRECTIONS,
  direction,
  neighbor,
  neighbors,
  length,
  distance,
  round,
  line,
} from "./coord";

export { range, ring, spiral, within, footprint } from "./range";

// Square coordinate primitives (the square impl's building blocks). The four
// `Space`-method names collide with the hex exports above, so the colliding ones
// are re-exported `square`-prefixed; consumers usually reach them via `squareSpace`.
export type { Square } from "./square";
export {
  square,
  squareKey,
  parseSquareKey,
  chebyshevDisk,
  aimVector,
  ray,
  cone,
  DIRECTIONS as SQUARE_DIRECTIONS,
  equals as squareEquals,
  distance as squareDistance,
  neighbors as squareNeighbors,
  line as squareLine,
  footprint as squareFootprint,
} from "./square";

// Hex pixel/screen layout — per-grid render concern, off the `Space` interface.
export type { Point, Orientation, Layout } from "./layout";
export { POINTY, FLAT, layout, hexToPixel, pixelToHex, cornerOffset, corners } from "./layout";
