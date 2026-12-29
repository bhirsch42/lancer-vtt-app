/**
 * Procedural terrain generation — the "roll me a battlefield" authoring primitive.
 *
 * The terrain layer ({@link ./terrain}) was authorable only one cell at a time
 * (`set_terrain`, the paint tool) or wholesale from a saved preset
 * (`apply_terrain_map`). Neither helps a GM who wants *a whole 40×40 outdoor map,
 * now*. This module is the missing third authoring mode: it produces a
 * {@link TerrainMap} from a seed and a handful of knobs, which the caller then
 * ships through the SAME `apply_terrain_map` command a preset load uses. There is
 * no new state, no new command, and no new persistence — generation is a *pure
 * function that lands on the existing spine*.
 *
 * **Pure and seeded, so a map is reproducible.** Every random draw comes from a
 * seed string hashed into a deterministic PRNG — same seed + same options ⇒ byte-
 * identical `TerrainMap`. That's what lets a generated map be a *shareable
 * artifact* (the GM sends a seed, not a megabyte of JSON), and what makes the
 * generator testable at all: the tests below pin real coverage and connectivity
 * numbers, not statistical hand-waves.
 *
 * ## The noise, and why it's scaled the way it is
 *
 * Terrain comes from **fractal Perlin noise** (fBm — a few octaves of Perlin at
 * doubling frequency), which is what makes the output read as *terrain* rather than
 * as static: neighbouring cells are correlated, so features arrive as coherent
 * groves and outcrops instead of per-cell coin flips.
 *
 * The one parameter that matters most is `scale` — **cells per noise unit**, i.e.
 * roughly how many cells across a feature is. It is set against the *game's*
 * measures, not aesthetics: a Lancer mech moves ~4–8 spaces a turn and most guns
 * reach 5–15. Features of ~8–12 cells therefore mean a mech spends about a turn
 * crossing one grove and can't see across two — terrain you have to *maneuver
 * around*. Much smaller (≲5) and the map degrades into speckle that costs movement
 * without shaping it; much larger (≳16) and a 40×40 board is two big blobs and a
 * lot of nothing. The defaults ({@link DEFAULT_MAPGEN}) sit in that window.
 *
 * ## Layers are thresholds on shared fields, so the map is *coherent*
 *
 * Three noise fields carry semantic meaning, and every terrain layer is a threshold
 * on one of them:
 *
 *  - **`rock`** — high ⇒ a rock outcrop. Its very top ({@link MapgenOptions.solid})
 *    is *impassable rock* (the "rock outcrop" tile); the shelf around that
 *    ({@link MapgenOptions.hard}) is **hard cover** ("boulders"). Because both cut the same field, the impassable core always
 *    sits *inside* its own cover shelf, which is what a real outcrop looks like.
 *  - **`veg`** — high ⇒ thicket, i.e. **soft cover**.
 *  - **`marsh`** — its own field, so *some* rough ground is independent of cover.
 *
 * **Difficult terrain is deliberately not a fourth independent field.** It is a
 * threshold on the rank-normalized *maximum* of all three, so difficult ground
 * lands as scree skirting the outcrops, undergrowth skirting the thickets, and bog
 * out in the open — correlated with the cover layers the way real terrain is,
 * rather than sprinkled across them at random. Rank-normalizing first
 * ({@link rankNormalize}) is what makes that max fair: raw fBm values are not
 * uniformly distributed, so combining them raw would let whichever field happened
 * to run hot dominate the result.
 *
 * ## Coverage is set by quantile, never by a raw noise value
 *
 * Every knob is a **target fraction of the board**, and the cut is taken at that
 * quantile of the actual field ({@link quantileThreshold}). Thresholding a raw
 * noise value instead would make coverage lurch between seeds (one seed's "> 0.4"
 * is 5% of the board, another's is 25%) — which would make the knobs meaningless
 * and the tests unpinnable. Ask for 8% hard cover and you get 8% on every seed.
 *
 * **Square grids only, for now.** The generator walks a `width × height` rectangle
 * and emits `"x,y"` cell keys, matching the `2d-square` grid mode
 * (`DEFAULT_GRID_MODE`) that {@link ../world squareWorldFor} bounds. The noise and
 * threshold machinery is grid-agnostic — a hex generator would reuse all of it and
 * change only the cell enumeration — but nothing here is hex-aware today, so
 * {@link generateTerrain} rejects a non-square grid mode rather than silently
 * emitting keys the encounter's world can't parse.
 */

import { err, ok, type Result } from "@lancer-vtt/shared";
import { squareCell } from "./types";
import { customTerrainCell, propertiesAtKey, setCellTerrain, type TerrainCell, type TerrainMap, type TerrainProperties } from "./terrain";
import { type TileTypeId, tileType } from "./tiles";
import { worldFor } from "./world";

// ── seeded randomness ────────────────────────────────────────────────────────

/**
 * FNV-1a over the seed string → a 32-bit PRNG seed. Any string is a legal seed
 * (`"ridgeline-3"`, a campaign name, a date), which is what makes a map shareable
 * as a word rather than a number.
 */
export function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32 — a small, fast, well-distributed 32-bit PRNG. Deterministic per seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Perlin noise ─────────────────────────────────────────────────────────────

/** Perlin's permutation table, shuffled by the seeded PRNG and doubled to 512 to avoid index wrapping. */
function permutation(seed: number): Uint8Array {
  const rnd = mulberry32(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  // Fisher-Yates, drawing from the seeded PRNG.
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = p[i]!;
    p[i] = p[j]!;
    p[j] = t;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]!;
  return perm;
}

/** Perlin's quintic ease curve — C² continuous, so no visible lattice creases. */
const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number): number => a + t * (b - a);

/** Dot with one of 8 evenly-spaced unit gradients — the standard 2D reduction of Perlin's 12 3D ones. */
function grad2(hash: number, x: number, y: number): number {
  switch (hash & 7) {
    case 0: return x;
    case 1: return -x;
    case 2: return y;
    case 3: return -y;
    case 4: return (x + y) * Math.SQRT1_2;
    case 5: return (-x + y) * Math.SQRT1_2;
    case 6: return (x - y) * Math.SQRT1_2;
    default: return (-x - y) * Math.SQRT1_2;
  }
}

/** Improved-Perlin noise at `(x, y)`, in roughly `[-1, 1]`. */
export function perlin2(perm: Uint8Array, x: number, y: number): number {
  const xi = Math.floor(x) & 255;
  const yi = Math.floor(y) & 255;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const u = fade(xf);
  const v = fade(yf);
  const aa = perm[perm[xi]! + yi]!;
  const ab = perm[perm[xi]! + yi + 1]!;
  const ba = perm[perm[xi + 1]! + yi]!;
  const bb = perm[perm[xi + 1]! + yi + 1]!;
  return lerp(
    lerp(grad2(aa, xf, yf), grad2(ba, xf - 1, yf), u),
    lerp(grad2(ab, xf, yf - 1), grad2(bb, xf - 1, yf - 1), u),
    v,
  );
}

/** Named arguments for {@link fbm}. */
export type FbmArgs = {
  perm: Uint8Array;
  x: number;
  y: number;
  octaves: number;
  persistence: number;
};

/**
 * Fractal Brownian motion — `octaves` layers of Perlin at doubling frequency, each
 * contributing `persistence×` the previous one's amplitude. The big first octave
 * gives the map its landmasses; the quieter later ones roughen the coastlines so a
 * grove edge isn't a smooth curve. Normalized by total amplitude, so the result
 * keeps Perlin's `[-1, 1]`-ish range regardless of octave count.
 */
export function fbm(args: FbmArgs): number {
  const { perm, x, y, octaves, persistence } = args;
  let total = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    total += perlin2(perm, x * freq, y * freq) * amp;
    norm += amp;
    amp *= persistence;
    freq *= 2;
  }
  return norm === 0 ? 0 : total / norm;
}

// ── scalar fields ────────────────────────────────────────────────────────────

/** A `width × height` scalar field in row-major order — one noise sample per cell. */
export type Field = {
  width: number;
  height: number;
  /** Row-major samples: `v[y * width + x]`. */
  v: Float64Array;
};

/** Named arguments for {@link noiseField}. */
export type NoiseFieldArgs = {
  width: number;
  height: number;
  seed: string;
  /** Cells per noise unit — roughly the width of a feature. See the module doc. */
  scale: number;
  octaves: number;
  persistence: number;
};

/** Sample an fBm field over the whole board. */
export function noiseField(args: NoiseFieldArgs): Field {
  const { width, height, seed, scale, octaves, persistence } = args;
  const perm = permutation(hashSeed(seed));
  const v = new Float64Array(width * height);
  // Perlin is exactly 0 at every integer lattice point, so sampling straight from
  // (0,0) would pin a zero — and thus a guaranteed sub-threshold cell — to the map's
  // corner on every seed. The half-unit offset moves the window off the lattice.
  const offset = 0.5;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      v[y * width + x] = fbm({
        perm,
        x: x / scale + offset,
        y: y / scale + offset,
        octaves,
        persistence,
      });
    }
  }
  return { width, height, v };
}

/**
 * Rank-normalize a field to a uniform `[0, 1]` percentile per cell. This is what
 * lets independent fields be *combined* on equal footing: raw fBm values are not
 * uniformly distributed (they cluster near 0), so a raw `max` across fields would
 * be dominated by whichever field happened to run hot on this seed rather than by
 * the semantics the caller intended.
 */
export function rankNormalize(field: Field): Field {
  const n = field.v.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => field.v[a]! - field.v[b]!);
  const out = new Float64Array(n);
  for (let rank = 0; rank < n; rank++) out[order[rank]!] = n === 1 ? 1 : rank / (n - 1);
  return { width: field.width, height: field.height, v: out };
}

/**
 * The field value at which exactly `fraction` of the cells in `indices` lie at or
 * above — i.e. the cut that yields the requested *coverage* over that population.
 * Thresholding on a quantile rather than on a raw noise value is what makes the
 * knobs mean what they say across seeds (see the module doc).
 *
 * The `indices` population is what makes {@link MapgenRegion} work: a region's
 * knobs are cut against **the region's own cells**, so "40% hard cover" inside a
 * 34×8 landing zone means 40% of that zone rather than 40% of the board landing
 * wherever the noise happens to run hot.
 */
export function quantileThresholdAt(args: { field: Field; indices: ArrayLike<number>; fraction: number }): number {
  const { field, indices, fraction } = args;
  if (fraction <= 0) return Infinity;
  if (fraction >= 1) return -Infinity;
  if (indices.length === 0) return Infinity;
  const sorted = Array.from({ length: indices.length }, (_, i) => field.v[indices[i]!]!).sort((a, b) => b - a);
  const idx = Math.min(Math.floor(fraction * sorted.length), sorted.length - 1);
  return sorted[idx]!;
}

/** {@link quantileThresholdAt} over the whole field — the common case. */
export function quantileThreshold(field: Field, fraction: number): number {
  return quantileThresholdAt({
    field,
    indices: Array.from({ length: field.v.length }, (_, i) => i),
    fraction,
  });
}

/** Per-cell weighted max across rank-normalized fields — the difficulty combine (see module doc). */
function combineMax(fields: Field[], weights: number[]): Field {
  const first = fields[0]!;
  const out = new Float64Array(first.v.length);
  for (let i = 0; i < out.length; i++) {
    let m = -Infinity;
    for (let k = 0; k < fields.length; k++) m = Math.max(m, fields[k]!.v[i]! * weights[k]!);
    out[i] = m;
  }
  return { width: first.width, height: first.height, v: out };
}

// ── generation ───────────────────────────────────────────────────────────────

/**
 * A rectangle of the board with **its own coverage knobs** — the seam that turns a
 * uniform wilderness generator into a map *author's* tool.
 *
 * A battlefield worth fighting over is rarely uniform: an outdoor board wants broken
 * woodland everywhere and a specific, denser thing somewhere — an overgrown landing
 * strip to be graded flat, a rubble-choked courtyard, a minefield of scrub. Without
 * regions the only ways to get that are to hand-paint hundreds of cells or to
 * generate twice and splice, and both put the map's *shape* somewhere other than the
 * one artifact that defines it.
 *
 * Each region's fractions are cut against **the region's own cells**
 * ({@link quantileThresholdAt}), so its knobs mean exactly what they say inside it
 * regardless of what the surrounding board is doing. Omitted knobs inherit the
 * board-level value, so a region can change one thing without restating the rest.
 *
 * **A region is a knob override, not a second noise field.** It reads the same
 * rock/vegetation/marsh fields as the rest of the board, so its features flow
 * continuously into their surroundings — a dense thicket band doesn't stop at a
 * suspiciously straight rectangle edge, it thickens across one. That continuity is
 * the reason to override thresholds rather than to splice in a separately-generated
 * patch.
 *
 * **Regions may overlap; the last one listed wins** for a contested cell. A cell
 * belongs to exactly one region, so per-region coverage stays exact and the counts
 * in {@link MapgenStats} always sum.
 */
export type MapgenRegion = {
  /** A name for this region, used in {@link MapgenStats.regions} and in errors. */
  id: string;
  /** The rect, in cells. Must lie inside the board — an off-board rect is a typo, not a crop. */
  rect: { x: number; y: number; w: number; h: number };
  /** Fraction of **this region's** cells that is difficult terrain. Inherits the board value if absent. */
  difficult?: number;
  /** Fraction of this region's cells granting soft cover. */
  soft?: number;
  /** Fraction granting hard cover (includes the `solid` core). */
  hard?: number;
  /** Fraction that is impassable — set `0` for a region guaranteed to have no blocking terrain. */
  solid?: number;
  /** The `moveCost` this region's difficult cells charge. */
  difficultCost?: number;
};

/** Tuning knobs for {@link generateTerrain}. Every fraction is a share of the whole board. */
export type MapgenOptions = {
  width: number;
  height: number;
  /** Any string — same seed + same options ⇒ identical map. */
  seed: string;
  /** Fraction of the board that is **difficult terrain** (`moveCost`). */
  difficult: number;
  /** Fraction that grants **soft cover** (thicket). */
  soft: number;
  /** Fraction that grants **hard cover** (rock shelf) — *includes* the `solid` core below. */
  hard: number;
  /**
   * Fraction that is **impassable rock** (the "rock outcrop" tile) — solid to movement
   * and to sight. Nested inside `hard` (same field), so the impassable core always sits
   * within its own cover shelf, and {@link MapgenStats.hard} counts it. Set to `0` for a map
   * with no blocking terrain at all.
   */
  solid: number;
  /** The `moveCost` a difficult cell charges. Lancer's difficult terrain is 2. */
  difficultCost: number;
  /** Cells per noise unit for each field — feature width. See the module doc. */
  rockScale: number;
  vegScale: number;
  marshScale: number;
  /** fBm shape: more octaves ⇒ rougher edges; higher persistence ⇒ rougher still. */
  octaves: number;
  persistence: number;
  /** Rects with their own coverage knobs. Absent/empty ⇒ a uniform board. */
  regions?: readonly MapgenRegion[];
  /**
   * Which catalogue tile each generated class paints, overriding {@link MAPGEN_DEFAULT_TILES} class
   * by class (`terrain-tile-art` ruling 9: a hangar paints bulkheads and cargo, not rock and
   * brush). A tile must have its class's mechanics ({@link mapgenTileProblem}), so the override
   * changes the art, never the balance a config's knobs were tuned for.
   */
  tiles?: Partial<Record<MapgenClass, TileTypeId>>;
};

/** A generated cell's class: what its layers make it, before it is named as a tile. */
export type MapgenClass = "solid" | "hard" | "hard-difficult" | "soft" | "soft-difficult" | "difficult";

/** The tile each class paints unless {@link MapgenOptions.tiles} says otherwise. */
export const MAPGEN_DEFAULT_TILES: Record<MapgenClass, TileTypeId> = {
  solid: "rock-outcrop",
  hard: "boulders",
  "hard-difficult": "wreckage",
  soft: "scrub",
  "soft-difficult": "thick-brush",
  difficult: "scree",
};

/**
 * The mechanics a class's tile must have. `blocksFlight` is free (a hangar's walls reach the
 * ceiling), and so is a solid tile's cover: an impassable cell's own cover is parked
 * (`tiles.ts`' module doc), and rock outcrop carries it where bulkhead does not.
 */
const CLASS_MECHANICS: Record<MapgenClass, Pick<TerrainProperties, "blocksMovement" | "blocksSight" | "cover" | "moveCost" | "dangerous">> = {
  solid: { blocksMovement: true, blocksSight: true },
  hard: { cover: "hard" },
  "hard-difficult": { cover: "hard", moveCost: 2 },
  soft: { cover: "soft" },
  "soft-difficult": { cover: "soft", moveCost: 2 },
  difficult: { moveCost: 2 },
};

/** Why `tile` can't paint `cls`, or `null` when it can. */
export function mapgenTileProblem(cls: MapgenClass, tile: string): string | null {
  const entry = tileType(tile);
  if (!entry) return `unknown tile "${tile}"`;
  const want = CLASS_MECHANICS[cls];
  const keys = ["blocksMovement", "blocksSight", "moveCost", "dangerous", ...(cls === "solid" ? [] : (["cover"] as const))] as const;
  for (const key of keys) {
    if (entry.properties[key] !== want[key]) return `tile "${tile}" does not have ${cls} mechanics (${key}: ${JSON.stringify(entry.properties[key])}, want ${JSON.stringify(want[key])})`;
  }
  return null;
}

/**
 * The defaults, tuned by rendering candidate maps and reading them as battlefields
 * (see the module doc for the reasoning behind the scales). A balanced outdoor
 * board: broken woodland with rock outcrops, roughly a quarter difficult going,
 * and enough sight-blocking mass that long-range weapons can't dominate an
 * unmaneuvered firing line.
 */
export const DEFAULT_MAPGEN: Omit<MapgenOptions, "width" | "height" | "seed"> = {
  difficult: 0.25,
  soft: 0.18,
  hard: 0.08,
  solid: 0.025,
  difficultCost: 2,
  rockScale: 8,
  vegScale: 11,
  marshScale: 13,
  octaves: 3,
  persistence: 0.5,
};

/** What {@link generateTerrain} produced, alongside the map itself. */
export type MapgenResult = {
  terrain: TerrainMap;
  /** Realized cell counts — what the map actually has, not what was asked for. */
  stats: MapgenStats;
};

/** Realized counts for a generated map. `difficult` excludes solid cells (they're unenterable at any cost). */
export type MapgenStats = {
  cells: number;
  difficult: number;
  soft: number;
  hard: number;
  solid: number;
  /** Cells in the largest 4-connected open region, and how many disjoint regions exist. */
  largestOpenRegion: number;
  openRegions: number;
  /** Total non-solid cells — `largestOpenRegion === openCells` means the board is fully traversable. */
  openCells: number;
  /**
   * Realized counts **per {@link MapgenRegion}**, in the order the regions were given.
   * Present only when regions were requested. This is what lets a caller assert that an
   * authored region came out the way it was specified — "the landing zone has no impassable
   * cells and no difficult going" is a claim about a *region*, and the board-wide numbers
   * cannot express it.
   */
  regions?: MapgenRegionStats[];
};

/** Realized counts for one {@link MapgenRegion}. */
export type MapgenRegionStats = {
  id: string;
  /** Cells this region actually owns (its rect, minus any cells a later region took). */
  cells: number;
  difficult: number;
  soft: number;
  hard: number;
  solid: number;
  /** Cells carrying no terrain flags at all — bare open ground inside the region. */
  open: number;
};

/** The bounds a single fraction knob must satisfy. */
function checkFraction(name: string, v: number): string | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v >= 1) {
    return `${name} must be a number in [0, 1) (got ${v})`;
  }
  return undefined;
}

/**
 * Generate a terrain map. Pure and total — the only failures are *option* errors
 * (a nonsensical size or fraction), which come back as a `Result` rather than a
 * throw, since a driver handing over bad flags is an expected rejection.
 *
 * The returned map is built through {@link setCellTerrain}, the same sparsifier
 * `set_terrain` and `apply_terrain_map` use, so it is sparse-stable by construction:
 * open ground is absent rather than stored as a default-valued entry, and the map
 * round-trips through the reducer unchanged.
 */
export function generateTerrain(opts: MapgenOptions): Result<MapgenResult, string> {
  const { width, height, seed } = opts;
  const tiles: Record<MapgenClass, TileTypeId> = { ...MAPGEN_DEFAULT_TILES, ...opts.tiles };
  for (const [cls, tile] of Object.entries(tiles) as [MapgenClass, TileTypeId][]) {
    const problem = mapgenTileProblem(cls, tile);
    if (problem) return err(`tiles.${cls}: ${problem}`);
  }
  for (const [name, v] of [["width", width], ["height", height]] as const) {
    if (!Number.isInteger(v) || v < 1) return err(`${name} must be a positive integer (got ${v})`);
  }
  for (const [name, v] of [
    ["difficult", opts.difficult],
    ["soft", opts.soft],
    ["hard", opts.hard],
    ["solid", opts.solid],
  ] as const) {
    const problem = checkFraction(name, v);
    if (problem) return err(problem);
  }
  if (opts.solid > opts.hard) {
    // The solid core is a nested band of the SAME field as the hard shelf, so a
    // solid fraction above the hard one would carve impassable cells that aren't
    // inside any cover — the caller almost certainly meant something else.
    return err(`solid (${opts.solid}) must be <= hard (${opts.hard}) — the solid core is nested inside the hard-cover shelf`);
  }
  if (!Number.isFinite(opts.difficultCost) || opts.difficultCost < 1) {
    return err(`difficultCost must be a number >= 1 (got ${opts.difficultCost})`);
  }
  for (const [name, v] of [
    ["rockScale", opts.rockScale],
    ["vegScale", opts.vegScale],
    ["marshScale", opts.marshScale],
  ] as const) {
    if (!Number.isFinite(v) || v <= 0) return err(`${name} must be a positive number (got ${v})`);
  }
  if (!Number.isInteger(opts.octaves) || opts.octaves < 1) {
    return err(`octaves must be a positive integer (got ${opts.octaves})`);
  }

  // Region knobs are validated on their *effective* values (after inheriting the board's), so
  // a region that sets only `hard` still gets its inherited `solid` checked against it.
  const regions = opts.regions ?? [];
  const effective = regions.map((r) => ({
    id: r.id,
    rect: r.rect,
    difficult: r.difficult ?? opts.difficult,
    soft: r.soft ?? opts.soft,
    hard: r.hard ?? opts.hard,
    solid: r.solid ?? opts.solid,
    difficultCost: r.difficultCost ?? opts.difficultCost,
  }));
  for (const r of effective) {
    const { x, y, w, h } = r.rect;
    for (const [name, v] of [["x", x], ["y", y], ["w", w], ["h", h]] as const) {
      if (!Number.isInteger(v)) return err(`region "${r.id}": rect.${name} must be an integer (got ${v})`);
    }
    if (w < 1 || h < 1) return err(`region "${r.id}": rect must be at least 1x1 (got ${w}x${h})`);
    // Refused rather than cropped: a rect that runs off the board is a typo in a map config,
    // and silently clipping it would hand back a region whose coverage numbers are computed
    // over cells the author did not mean to name.
    if (x < 0 || y < 0 || x + w > width || y + h > height) {
      return err(`region "${r.id}": rect ${w}x${h} at (${x},${y}) does not fit inside the ${width}x${height} board`);
    }
    for (const [name, v] of [["difficult", r.difficult], ["soft", r.soft], ["hard", r.hard], ["solid", r.solid]] as const) {
      const problem = checkFraction(`region "${r.id}" ${name}`, v);
      if (problem) return err(problem);
    }
    if (r.solid > r.hard) {
      return err(`region "${r.id}": solid (${r.solid}) must be <= hard (${r.hard}) — the solid core is nested inside the hard-cover shelf`);
    }
    if (!Number.isFinite(r.difficultCost) || r.difficultCost < 1) {
      return err(`region "${r.id}": difficultCost must be a number >= 1 (got ${r.difficultCost})`);
    }
  }

  const field = (name: string, scale: number): Field =>
    noiseField({ width, height, seed: `${seed}:${name}`, scale, octaves: opts.octaves, persistence: opts.persistence });

  const rock = field("rock", opts.rockScale);
  const veg = field("veg", opts.vegScale);
  const marsh = field("marsh", opts.marshScale);

  // Difficulty rides the same rock/veg fields (scree skirting the outcrops,
  // undergrowth skirting the thickets) plus its own marsh field, so rough going is
  // correlated with cover the way real ground is. Near-equal weights keep marsh
  // competitive with the other two — otherwise every difficult cell would be a halo
  // on a grove and none of it would be open bog.
  const difficulty = combineMax(
    [rankNormalize(veg), rankNormalize(rock), rankNormalize(marsh)],
    [1, 0.95, 1],
  );

  // ── who owns each cell ──────────────────────────────────────────────────────────────
  // `-1` is the board itself. Regions are stamped in order so a later one wins a contested
  // cell (documented on `MapgenRegion`), which keeps every cell owned exactly once — and
  // therefore keeps each owner's realized coverage exactly on target.
  const ownerOf = new Int32Array(width * height).fill(-1);
  for (let r = 0; r < effective.length; r++) {
    const { x, y, w, h } = effective[r]!.rect;
    for (let cy = y; cy < y + h; cy++) {
      for (let cx = x; cx < x + w; cx++) ownerOf[cy * width + cx] = r;
    }
  }

  /** One owner's cut points, computed over exactly the cells that owner holds. */
  type Cuts = { hardT: number; solidT: number; softT: number; difficultT: number; difficultCost: number };
  const cutsFor = (indices: number[], knobs: { hard: number; solid: number; soft: number; difficult: number; difficultCost: number }): Cuts => ({
    hardT: quantileThresholdAt({ field: rock, indices, fraction: knobs.hard }),
    solidT: quantileThresholdAt({ field: rock, indices, fraction: knobs.solid }),
    softT: quantileThresholdAt({ field: veg, indices, fraction: knobs.soft }),
    difficultT: quantileThresholdAt({ field: difficulty, indices, fraction: knobs.difficult }),
    difficultCost: knobs.difficultCost,
  });

  const indicesByOwner: number[][] = Array.from({ length: effective.length + 1 }, () => []);
  for (let i = 0; i < ownerOf.length; i++) indicesByOwner[ownerOf[i]! + 1]!.push(i);
  // Index 0 holds the BOARD's cuts, and they are deliberately taken over **every** cell, not
  // over the board-minus-regions remainder. Two reasons, and the second is the load-bearing
  // one: the board-level knobs keep meaning "a fraction of the whole board" exactly as they
  // are documented, and — more importantly — **adding a region cannot perturb a single cell
  // outside it**. Cut against the remainder instead, dropping a landing zone into the middle
  // of a map would shift every threshold slightly and silently redraw the whole surrounding
  // wilderness, so a seed would stop meaning what it meant. A region is a local override.
  const cuts: Cuts[] = [
    cutsFor(Array.from({ length: width * height }, (_, i) => i), opts),
    ...effective.map((r, i) => cutsFor(indicesByOwner[i + 1]!, r)),
  ];

  // A world bound purely to key cells — `setCellTerrain` keys through `space.key`,
  // and this is the space whose `"x,y"` keys a `2d-square` encounter parses. Sized to
  // the map being generated, not to any live encounter (hence the `WorldSpec`).
  const space = worldFor({ gridMode: "2d-square", gridWidth: width, gridHeight: height, mapRadius: 0 });

  let terrain: TerrainMap = {};
  const stats: MapgenStats = {
    cells: width * height,
    difficult: 0, soft: 0, hard: 0, solid: 0,
    largestOpenRegion: 0, openRegions: 0, openCells: 0,
  };

  const regionStats: MapgenRegionStats[] = effective.map((r) => ({
    id: r.id, cells: 0, difficult: 0, soft: 0, hard: 0, solid: 0, open: 0,
  }));
  // The per-cell solid test, kept as one closure so the traversability flood below reads the
  // same region-aware thresholds the terrain was built from rather than a global cut.
  const isSolidAt = (x: number, y: number): boolean => {
    const i = y * width + x;
    return rock.v[i]! >= cuts[ownerOf[i]! + 1]!.solidT;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const owner = ownerOf[i]!;
      const { hardT, solidT, softT, difficultT, difficultCost } = cuts[owner + 1]!;
      const solid = rock.v[i]! >= solidT;
      const cover: TerrainProperties["cover"] =
        rock.v[i]! >= hardT ? "hard" : veg.v[i]! >= softT ? "soft" : "none";
      // A solid boulder is never *also* difficult: it can't be entered at any cost,
      // so a `moveCost` on it would be dead data that only confuses a reader.
      const difficult = !solid && difficulty.v[i]! >= difficultT;

      if (solid) stats.solid++;
      if (cover === "hard") stats.hard++;
      if (cover === "soft") stats.soft++;
      if (difficult) stats.difficult++;

      const rs = owner >= 0 ? regionStats[owner] : undefined;
      if (rs !== undefined) {
        rs.cells++;
        if (solid) rs.solid++;
        if (cover === "hard") rs.hard++;
        if (cover === "soft") rs.soft++;
        if (difficult) rs.difficult++;
        if (!solid && cover === "none" && !difficult) rs.open++;
      }

      const entry = mapgenTile({ solid, cover, difficult, difficultCost, tiles });
      if (entry !== undefined) {
        terrain = setCellTerrain({ space, terrain, cell: squareCell(x, y), entry });
      }
    }
  }
  if (effective.length > 0) stats.regions = regionStats;

  const reach = openRegions({ width, height, isSolid: isSolidAt });
  stats.openCells = reach.openCells;
  stats.largestOpenRegion = reach.largest;
  stats.openRegions = reach.regions;

  return ok({ terrain, stats });
}

/** Named arguments for {@link mapgenTile}. */
type MapgenTileArgs = {
  solid: boolean;
  cover: TerrainProperties["cover"];
  difficult: boolean;
  difficultCost: number;
  tiles: Record<MapgenClass, TileTypeId>;
};

/**
 * The tile a generated cell gets from its layers, or `undefined` for open ground.
 *
 * Each class's tile is {@link MAPGEN_DEFAULT_TILES}' unless {@link MapgenOptions.tiles} overrides it:
 *
 * - solid rock (the top of the `rock` field): **rock outcrop** — impassable and sight-blocking,
 *   but flyable (a boulder is not an indoor floor-to-ceiling wall). It carries hard cover, as the
 *   pre-v20 solid core did (see `tiles.ts`'s module doc).
 * - hard cover: **boulders**; with difficult ground, **wreckage**.
 * - soft cover: **scrub**; with difficult ground, **thick brush**.
 * - difficult ground alone: **scree**.
 *
 * Every catalogue tile's difficult cost is 2, so a map generated with another `difficultCost`
 * paints its difficult cells as custom cells carrying the exact properties instead.
 */
function mapgenTile(args: MapgenTileArgs): TerrainCell | undefined {
  const { solid, cover, difficult, difficultCost, tiles } = args;
  if (solid) return { tile: tiles.solid };
  if (difficult && difficultCost !== 2) {
    return customTerrainCell({ moveCost: difficultCost, ...(cover !== "none" ? { cover } : {}) });
  }
  let cls: MapgenClass | undefined;
  if (cover === "hard") cls = difficult ? "hard-difficult" : "hard";
  else if (cover === "soft") cls = difficult ? "soft-difficult" : "soft";
  else if (difficult) cls = "difficult";
  return cls === undefined ? undefined : { tile: tiles[cls] };
}

/** Named arguments for {@link openRegions}. */
type OpenRegionsArgs = {
  width: number;
  height: number;
  isSolid: (x: number, y: number) => boolean;
};

/**
 * Flood-fill the non-solid cells (4-connectivity) to measure traversability. A
 * generated map that fragments the board into disconnected pockets is a *broken*
 * map — units spawn somewhere they can never leave — so this is reported in
 * {@link MapgenStats} for the caller to gate on, and pinned by the tests.
 */
function openRegions(args: OpenRegionsArgs): { openCells: number; largest: number; regions: number } {
  const { width, height, isSolid } = args;
  const seen = new Uint8Array(width * height);
  let openCells = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (!isSolid(x, y)) openCells++;
  }
  let largest = 0;
  let regions = 0;
  const stack: number[] = [];
  for (let y0 = 0; y0 < height; y0++) {
    for (let x0 = 0; x0 < width; x0++) {
      const start = y0 * width + x0;
      if (seen[start] || isSolid(x0, y0)) continue;
      regions++;
      let size = 0;
      seen[start] = 1;
      stack.push(start);
      while (stack.length > 0) {
        const cur = stack.pop()!;
        size++;
        const cx = cur % width;
        const cy = (cur - cx) / width;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const ni = ny * width + nx;
          if (seen[ni] || isSolid(nx, ny)) continue;
          seen[ni] = 1;
          stack.push(ni);
        }
      }
      if (size > largest) largest = size;
    }
  }
  return { openCells, largest, regions };
}

/**
 * Render a generated map as ASCII, one character per cell — the CLI's preview, and
 * the fastest way for a human to judge whether a seed is worth playing on.
 *
 *   `#` impassable   `H` hard cover   `s` soft cover   `,` difficult   `.` open
 *
 * Cover outranks difficulty in the glyph because a cell's cover is what you read
 * the battlefield's *shape* from; a lowercase glyph means the cell is also
 * difficult, so one grid shows both layers.
 */
export function renderTerrainAscii(args: { terrain: TerrainMap; width: number; height: number }): string {
  const { terrain, width, height } = args;
  const lines: string[] = [];
  for (let y = 0; y < height; y++) {
    let line = "";
    for (let x = 0; x < width; x++) {
      const f = propertiesAtKey(terrain, `${x},${y}`);
      const difficult = typeof f?.moveCost === "number" && f.moveCost > 1;
      if (f?.blocksMovement) line += "#";
      else if (f?.cover === "hard") line += difficult ? "h" : "H";
      else if (f?.cover === "soft") line += difficult ? "s" : "S";
      else line += difficult ? "," : ".";
    }
    lines.push(line);
  }
  return lines.join("\n");
}
