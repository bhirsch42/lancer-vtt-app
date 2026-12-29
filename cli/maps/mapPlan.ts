/**
 * A **map plan**: one authored map as data — extent, ground, every painted cell, every catalogue
 * asset, the sitrep zones — built by a small seeded program (`cli/maps/<map>.map.ts`) and applied
 * to any server by `cli/maps/apply-map.ts`. Same discipline as the `*.setup.sh` maps (one
 * definition, every consumer): the screenshot run and the live staging apply the same plan.
 *
 * Hand placement plus seeded noise, rather than `terrain generate`: these maps have a shape (a
 * crevasse, a cliff) that quantile-cut noise cannot draw, and the noise here only roughens edges
 * and scatters undergrowth. A plan is deterministic: the same code gives the same map.
 */
import type { EncounterGround, MapAssetId, TileTypeId } from "@lancer-vtt/domain";
import { MAP_ASSETS, isTileTypeId } from "@lancer-vtt/domain";

export type AssetPlacement = {
  /** The combatant id (stable, so a re-stage is recognisable). */
  id: string;
  assetId: MapAssetId;
  /** The anchor: the centre cell of an odd Size, the min corner of an even one (`square.ts` footprint). */
  at: [number, number];
  sections?: number;
  axis?: "h" | "v";
};

/** A named, purely visual room (the board's glowing floor + label), in cell rects `[x, y, w, h]`. */
export type RoomPlan = { id: string; name: string; rects: [number, number, number, number][] };

export type ZonePlan = { id: string; rect: [number, number, number, number]; kind: string };

export type MapPlan = {
  /** Encounter id and scene preset name. */
  id: string;
  width: number;
  height: number;
  ground: EncounterGround;
  terrain: Record<string, { tile: TileTypeId }>;
  assets: AssetPlacement[];
  /** Labelled floor areas (a lift, a drop point). No mechanics. */
  rooms?: RoomPlan[];
  /** Omitted: no sitrep, the encounter stays a deathmatch. */
  sitrep?: { type: string; roundLimit?: number; zones: ZonePlan[] };
};

/** mulberry32: a small seeded PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1 at feature size `scale` cells. */
export function noise([x, y]: [number, number], { scale, seed }: { scale: number; seed: number }): number {
  const fx = x / scale;
  const fy = y / scale;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const sx = fx - x0;
  const sy = fy - y0;
  const s = (t: number) => t * t * (3 - 2 * t);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const top = lerp(hash(x0, y0, seed), hash(x0 + 1, y0, seed), s(sx));
  const bot = lerp(hash(x0, y0 + 1, seed), hash(x0 + 1, y0 + 1, seed), s(sx));
  return lerp(top, bot, s(sy));
}

/** The cells a catalogue asset covers at `at` (`square.ts` footprint; a trunk's sections in a row). */
export function assetCells(p: AssetPlacement): [number, number][] {
  const size = MAP_ASSETS[p.assetId].size;
  if (p.sections) return Array.from({ length: p.sections }, (_, k) => (p.axis === "v" ? [p.at[0], p.at[1] + k] : [p.at[0] + k, p.at[1]]));
  const out: [number, number][] = [];
  const lo = size % 2 === 1 ? -(size - 1) / 2 : 0;
  for (let dx = 0; dx < size; dx++) for (let dy = 0; dy < size; dy++) out.push([p.at[0] + lo + dx, p.at[1] + lo + dy]);
  return out;
}

/** Tiles nothing may stand on. An asset is never placed over one. */
const IMPASSABLE: ReadonlySet<string> = new Set(["rock-wall", "rock-outcrop", "giant-trunk", "bulkhead", "chasm"]);

/** The builder the map programs draw with. Later paint replaces earlier; assets claim their cells. */
export class MapBuilder {
  readonly terrain = new Map<string, TileTypeId>();
  readonly assets: AssetPlacement[] = [];
  private readonly claimed = new Set<string>();

  constructor(
    readonly width: number,
    readonly height: number,
  ) {}

  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  get(x: number, y: number): TileTypeId | undefined {
    return this.terrain.get(`${x},${y}`);
  }

  /** Paint `tile` at a cell; `open-ground` clears it. A claimed cell (under an asset) is left alone. */
  set(x: number, y: number, tile: TileTypeId): void {
    if (!this.inside(x, y) || this.claimed.has(`${x},${y}`)) return;
    if (tile === "open-ground") this.terrain.delete(`${x},${y}`);
    else this.terrain.set(`${x},${y}`, tile);
  }

  /** Paint only where the cell is open ground. */
  setIfOpen(x: number, y: number, tile: TileTypeId): void {
    if (this.get(x, y) === undefined) this.set(x, y, tile);
  }

  rect([x0, y0, w, h]: [number, number, number, number], tile: TileTypeId): void {
    for (let x = x0; x < x0 + w; x++) for (let y = y0; y < y0 + h; y++) this.set(x, y, tile);
  }

  /** A rough-edged blob: cells within `r` of the centre, the edge pushed in and out by noise. */
  blob({ at: [cx, cy], r, tile, seed, rough = 0.45, onlyOpen = true }: { at: [number, number]; r: number; tile: TileTypeId; seed: number; rough?: number; onlyOpen?: boolean }): void {
    for (let x = Math.floor(cx - r - 2); x <= cx + r + 2; x++)
      for (let y = Math.floor(cy - r - 2); y <= cy + r + 2; y++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= r * (1 - rough / 2 + rough * noise([x, y], { scale: 2.2, seed: seed }))) (onlyOpen ? this.setIfOpen : this.set).call(this, x, y, tile);
      }
  }

  /** Whether `p` fits: in bounds, on passable ground, and clear of every other asset (with `gap` cells around). */
  fits(p: AssetPlacement, gap = 0): boolean {
    for (const [x, y] of assetCells(p)) {
      if (!this.inside(x, y)) return false;
      const t = this.get(x, y);
      if (t !== undefined && IMPASSABLE.has(t)) return false;
      for (let dx = -gap; dx <= gap; dx++) for (let dy = -gap; dy <= gap; dy++) if (this.claimed.has(`${x + dx},${y + dy}`)) return false;
    }
    return true;
  }

  /** Place an asset, clearing the terrain under it (the asset is the obstacle there). Throws if it doesn't fit. */
  place(p: AssetPlacement): void {
    if (!this.fits(p)) throw new Error(`asset ${p.id} (${p.assetId}) does not fit at ${p.at.join(",")}`);
    for (const [x, y] of assetCells(p)) {
      this.terrain.delete(`${x},${y}`);
      this.claimed.add(`${x},${y}`);
    }
    this.assets.push(p);
  }

  /** Place if it fits (with `gap`), else skip. Returns whether it was placed. */
  tryPlace(p: AssetPlacement, gap = 0): boolean {
    if (!this.fits(p, gap)) return false;
    this.place(p);
    return true;
  }

  plan(meta: Omit<MapPlan, "width" | "height" | "terrain" | "assets">): MapPlan {
    const terrain: MapPlan["terrain"] = {};
    for (const [k, tile] of [...this.terrain].sort(([a], [b]) => a.localeCompare(b))) {
      if (!isTileTypeId(tile)) throw new Error(`unknown tile ${tile} at ${k}`);
      terrain[k] = { tile };
    }
    return { ...meta, width: this.width, height: this.height, terrain, assets: this.assets };
  }
}
