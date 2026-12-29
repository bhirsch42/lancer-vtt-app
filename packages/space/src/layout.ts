/**
 * Hex ↔ screen-space layout — the pure bridge from grid coordinates to pixels
 * and back. Still render-free: this knows nothing about Three.js or React, it
 * just maps a {@link Hex} to a 2D point (and the reverse). The R3F scene lifts
 * that 2D point onto a plane (`x → x`, `y → z`, elevation → `y`); `pixelToHex`
 * turns a raycast hit back into a hex for picking/selection.
 *
 * Canonical model: Red Blob Games' layout matrices
 * (https://www.redblobgames.com/grids/hexagons/implementation.html).
 */

import { type Hex, round } from "./coord";

export type Point = {
  readonly x: number;
  readonly y: number;
}

/**
 * The forward/backward transform for a hex orientation. `f*` map hex→pixel,
 * `b*` map pixel→hex, `startAngle` (in 1/6 turns) orients the corners.
 */
export type Orientation = {
  readonly f0: number;
  readonly f1: number;
  readonly f2: number;
  readonly f3: number;
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly b3: number;
  readonly startAngle: number;
}

const SQRT3 = Math.sqrt(3);

/** Pointy-top hexes (rows offset horizontally). */
export const POINTY: Orientation = {
  f0: SQRT3,
  f1: SQRT3 / 2,
  f2: 0,
  f3: 3 / 2,
  b0: SQRT3 / 3,
  b1: -1 / 3,
  b2: 0,
  b3: 2 / 3,
  startAngle: 0.5,
};

/** Flat-top hexes (columns offset vertically). */
export const FLAT: Orientation = {
  f0: 3 / 2,
  f1: 0,
  f2: SQRT3 / 2,
  f3: SQRT3,
  b0: 2 / 3,
  b1: 0,
  b2: -1 / 3,
  b3: SQRT3 / 3,
  startAngle: 0,
};

/**
 * A placed grid: an {@link Orientation}, the hex `size` (radius in pixels along
 * each axis — equal `x`/`y` for regular hexes), and the pixel `origin` of hex
 * `(0,0)`.
 */
export type Layout = {
  readonly orientation: Orientation;
  readonly size: Point;
  readonly origin: Point;
}

/** Build a layout; `size` may be a scalar (regular hex) or a `Point`. */
export function layout(orientation: Orientation, size: number | Point, origin: Point = { x: 0, y: 0 }): Layout {
  const s = typeof size === "number" ? { x: size, y: size } : size;
  return { orientation, size: s, origin };
}

/** Center pixel of `h` under `layout`. */
export function hexToPixel(l: Layout, h: Hex): Point {
  const m = l.orientation;
  const x = (m.f0 * h.q + m.f1 * h.r) * l.size.x + l.origin.x;
  const y = (m.f2 * h.q + m.f3 * h.r) * l.size.y + l.origin.y;
  return { x, y };
}

/**
 * The hex containing pixel `p`. Inverts {@link hexToPixel} to fractional cube
 * coords then {@link round}s to the nearest hex — the function picking/selection
 * runs on a raycast hit.
 */
export function pixelToHex(l: Layout, p: Point): Hex {
  const m = l.orientation;
  const px = (p.x - l.origin.x) / l.size.x;
  const py = (p.y - l.origin.y) / l.size.y;
  const q = m.b0 * px + m.b1 * py;
  const r = m.b2 * px + m.b3 * py;
  return round(q, r, -q - r);
}

/** Offset from a hex center to its `i`-th corner (0..5). */
export function cornerOffset(l: Layout, i: number): Point {
  const angle = (2 * Math.PI * (l.orientation.startAngle + i)) / 6;
  return { x: l.size.x * Math.cos(angle), y: l.size.y * Math.sin(angle) };
}

/** The six corner points of `h`, in order — the polygon outline for rendering. */
export function corners(l: Layout, h: Hex): Point[] {
  const center = hexToPixel(l, h);
  const out: Point[] = [];
  for (let i = 0; i < 6; i++) {
    const o = cornerOffset(l, i);
    out.push({ x: center.x + o.x, y: center.y + o.y });
  }
  return out;
}
