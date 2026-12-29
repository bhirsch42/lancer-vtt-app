/**
 * **The map raster renderer** — turns a square battlefield into a picture an agent can look
 * at. `./png` encodes what this draws; `lvtt encounter render` and `terrain generate --png`
 * are the two surfaces that call it.
 *
 * ## Why a picture, when `terrain show` already prints the board
 *
 * The ASCII preview answers *how much* — 22% difficult, 8% hard cover — and it is genuinely
 * the right tool for that. What it cannot answer is *what shape*, and shape is most of what
 * matters about a battlefield: whether an outcrop chain fences a corner off, whether a
 * landing zone's clutter actually reaches its far edge, whether two size-4 rigs' lanes line
 * up or overlap by a row. Those are one-glance questions in an image and paragraph-long
 * inference problems in a character grid.
 *
 * ## What it draws, and the one rule about layering
 *
 * Terrain fill → difficult stipple → hazard marks → zone tint → grid → edge walls → units →
 * zone borders → rulers/legend. The ordering is the whole design: **every layer above
 * terrain is drawn so it cannot hide the layer below it.** A unit is a translucent blend
 * plus an outline, not an opaque box, so you can still see the ground it is standing on; a
 * zone is a tint plus a border, not a wash; difficult terrain is a stipple over the cover
 * colour rather than a colour of its own, because a cell is routinely both. A renderer that
 * painted these opaquely would answer "where are the units" while destroying the answer to
 * "what are they standing in", and at that point the picture is lying by omission.
 *
 * ## Coordinates
 *
 * Rulers run along the top and left edges every 5 cells, and the grid draws a heavier line
 * on the same interval, so a cell can be read off the image without counting from a corner.
 * This is the single feature that makes the output *actionable* rather than merely pretty —
 * an observation about a picture is worth nothing to a CLI driver unless it comes with the
 * coordinates to act on.
 *
 * ## Square grids only
 *
 * `2d-square` is the grid every one of these surfaces targets (mapgen emits square boards;
 * sitrep zone rects are a square concept — see `clearance.ts`). A hex encounter renders its
 * terrain on a square lattice, which would be a quiet lie, so {@link renderMapImage}'s
 * callers gate on grid mode instead and this module simply never sees one.
 *
 * @module
 */
import {
  cellProperties,
  edgeMapKey,
  squareCell,
  terrainPropertyEntries,
  worldFor,
  type TerrainProperties,
  type EdgeMap,
  type EdgeTerrain,
  type TerrainMap,
} from "@lancer-vtt/domain";
import { createRaster, fillRect, setPixel, type Raster, type Rgb } from "./png";
import { drawText, drawTextCentered, textWidth, GLYPH_H } from "./pixelFont";

/** The board palette — an outdoor, natural set (the mapgen defaults were tuned against it). */
const COLOR = {
  page: [26, 26, 30],
  ink: [236, 234, 226],
  dim: [150, 146, 134],
  open: [226, 220, 202],
  soft: [108, 152, 90],
  hard: [140, 140, 148],
  solid: [58, 56, 60],
  /** Difficult-terrain stipple over open ground (a darker earth tone). */
  difficultOnLight: [138, 104, 48],
  /** Difficult-terrain stipple over a cover fill, which is already dark. */
  difficultOnDark: [242, 240, 230],
  dangerous: [196, 72, 48],
  smoke: [186, 190, 200],
  gridMinor: [154, 149, 132],
  gridMajor: [92, 90, 80],
  wall: [40, 38, 36],
  wallCover: [176, 132, 70],
  pc: [78, 152, 214],
  npc: [206, 84, 70],
  neutral: [178, 160, 92],
  destroyed: [110, 104, 100],
  zone: [92, 206, 200],
} as const satisfies Record<string, Rgb>;

/** Which side a unit reads as — drives its outline colour only. */
export type UnitSide = "pc" | "npc" | "neutral";

/** A placed unit to draw: its anchor, its Lancer Size, and a short label. */
export type MapImageUnit = {
  /** Anchor cell x (footprint is derived from `size` exactly as the engine derives it). */
  x: number;
  y: number;
  /** Lancer Size — the footprint's shape and anchor convention follow from it. */
  size: number;
  /** Up to ~4 characters; longer labels are truncated to fit a Size-1 footprint. */
  label: string;
  side: UnitSide;
  destroyed?: boolean;
};

/** A sitrep zone to outline, plus (optionally) which of its cells still read as obstructed. */
export type MapImageZone = {
  id: string;
  rects: readonly { x: number; y: number; w: number; h: number }[];
  /**
   * The zone's still-obstructed cells, if the caller computed them (`sitrepClearance`). When
   * present, every *other* cell of the zone is marked with a progress pip — so a glance at
   * the image says how much ground is left and, more usefully, **where** it is.
   */
  obstructedCells?: readonly { x: number; y: number }[];
};

/** Everything {@link renderMapImage} needs. Plain data — no `EncounterState` dependency. */
export type MapImageSpec = {
  /** Board extent in cells. */
  width: number;
  height: number;
  terrain: TerrainMap;
  edges?: EdgeMap;
  zones?: readonly MapImageZone[];
  units?: readonly MapImageUnit[];
  /** Pixels per cell. Default 18 — legible at 100% without making a 44-wide board huge. */
  cellSize?: number;
  /** A caption drawn above the board (the seed, the encounter id — whatever names this map). */
  title?: string;
  /** A second, smaller caption under the title (stats, clearance, a round number). */
  subtitle?: string;
};

/** Blend `over` onto `base` at `alpha` (0–1). Integer result, so it can go straight to a pixel. */
function blend(base: Rgb, over: Rgb, alpha: number): Rgb {
  return [
    Math.round(base[0] + (over[0] - base[0]) * alpha),
    Math.round(base[1] + (over[1] - base[1]) * alpha),
    Math.round(base[2] + (over[2] - base[2]) * alpha),
  ];
}

/** The fill colour for a cell's terrain, before any overlay. */
function terrainFill(t: TerrainProperties | undefined): Rgb {
  if (t?.blocksMovement === true) return COLOR.solid;
  if (t?.cover === "hard") return COLOR.hard;
  if (t?.cover === "soft") return COLOR.soft;
  return COLOR.open;
}

/** Whether a cell is difficult terrain (the stipple layer). */
const isDifficult = (t: TerrainProperties | undefined): boolean => typeof t?.moveCost === "number" && t.moveCost > 1;

/** A wall's colour: solid walls read near-black, cover-only walls (a fence) read as timber. */
function edgeColor(e: EdgeTerrain): Rgb {
  if (e.blocksMovement === true) return COLOR.wall;
  if (e.cover !== undefined && e.cover !== "none") return COLOR.wallCover;
  return COLOR.smoke;
}

/** One legend entry: a swatch colour and its caption. */
export type LegendItem = { color: Rgb; label: string };

/**
 * The legend, built from **what this map actually contains** rather than from a fixed list.
 * A static legend teaches the reader to skim past it; one that only ever names present
 * features stays worth reading, and its absences are themselves informative (no "impassable"
 * row ⇒ there is no impassable terrain on this board).
 *
 * Exported because the legend is part of what the renderer *says*, not merely how it looks —
 * a caller that wants to caption the image in text, and the tests that check absences are
 * genuinely absent, both need to read it without decoding pixels.
 */
export function mapImageLegend(spec: MapImageSpec): LegendItem[] {
  const items: LegendItem[] = [{ color: COLOR.open, label: "open" }];
  const values = terrainPropertyEntries(spec.terrain).map(([, t]) => t);
  const any = (pred: (t: TerrainProperties) => boolean) => values.some(pred);
  if (any((t) => t.cover === "soft")) items.push({ color: COLOR.soft, label: "soft cover" });
  if (any((t) => t.cover === "hard")) items.push({ color: COLOR.hard, label: "hard cover" });
  if (any((t) => t.blocksMovement === true)) items.push({ color: COLOR.solid, label: "impassable" });
  if (any(isDifficult)) items.push({ color: COLOR.difficultOnLight, label: "difficult" });
  if (any((t) => t.dangerous === true)) items.push({ color: COLOR.dangerous, label: "hazard" });
  if (any((t) => t.blocksSight === true && t.blocksMovement !== true)) items.push({ color: COLOR.smoke, label: "blocks sight" });
  if (Object.keys(spec.edges ?? {}).length > 0) items.push({ color: COLOR.wall, label: "wall" });
  if ((spec.zones?.length ?? 0) > 0) items.push({ color: COLOR.zone, label: "objective zone" });
  for (const side of ["pc", "npc", "neutral"] as const) {
    if (spec.units?.some((u) => u.side === side)) items.push({ color: COLOR[side], label: side === "pc" ? "player" : side === "npc" ? "hostile" : "neutral" });
  }
  return items;
}

/** Draw a rectangle outline `thickness` pixels thick (used for units, zones, legend swatches). */
function strokeRect(
  raster: Raster,
  args: { rect: { x: number; y: number; w: number; h: number }; color: Rgb; thickness?: number },
): void {
  const { rect, color, thickness = 1 } = args;
  for (let t = 0; t < thickness; t++) {
    fillRect(raster, { x: rect.x + t, y: rect.y + t, w: rect.w - 2 * t, h: 1 }, color);
    fillRect(raster, { x: rect.x + t, y: rect.y + rect.h - 1 - t, w: rect.w - 2 * t, h: 1 }, color);
    fillRect(raster, { x: rect.x + t, y: rect.y + t, w: 1, h: rect.h - 2 * t }, color);
    fillRect(raster, { x: rect.x + rect.w - 1 - t, y: rect.y + t, w: 1, h: rect.h - 2 * t }, color);
  }
}

/**
 * Where the board sits inside the rendered image. Exported because *reading* a pixel back
 * needs the same arithmetic that wrote it — the tests probe specific cells, and a caller that
 * wants to annotate the output has nowhere else to get the mapping from. Deriving it twice
 * would be the classic pair of implementations that agree until one of them changes.
 */
export type MapImageLayout = {
  /** Image extent in pixels. */
  imageWidth: number;
  imageHeight: number;
  /** Pixel of the board's top-left corner (cell `0,0`). */
  originX: number;
  originY: number;
  /** Resolved pixels per cell (the spec's `cellSize`, floored and floored-at-4). */
  cell: number;
};

/** The pixel geometry {@link renderMapImage} will use for `spec`. */
export function mapImageLayout(spec: MapImageSpec): MapImageLayout {
  const cell = Math.max(4, Math.floor(spec.cellSize ?? 18));
  const pad = 8;
  const rulerW = textWidth("00") + 6;
  const rulerH = GLYPH_H + 4;
  const titleH = spec.title === undefined ? 0 : GLYPH_H * 2 + 6;
  const subtitleH = spec.subtitle === undefined ? 0 : GLYPH_H + 6;
  // Legend items wrap onto as many rows as the board width affords.
  const boardW = spec.width * cell;
  const perRow = Math.max(1, Math.floor((boardW + rulerW) / LEGEND_ITEM_W));
  const legendRows = Math.ceil(mapImageLegend(spec).length / perRow);
  const legendH = legendRows * (GLYPH_H + 6) + 4;
  const originX = pad + rulerW;
  const originY = pad + titleH + subtitleH + rulerH;
  return {
    imageWidth: originX + boardW + pad,
    imageHeight: originY + spec.height * cell + legendH + pad,
    originX,
    originY,
    cell,
  };
}

/** Horizontal pitch of one legend entry, in pixels. */
const LEGEND_ITEM_W = 96;

/**
 * Render `spec` to an RGB raster. Pure — no I/O, no clock, no randomness; the same spec
 * always produces byte-identical pixels, which is what lets the tests assert on them.
 */
export function renderMapImage(spec: MapImageSpec): Raster {
  const { width, height } = spec;
  const { imageWidth, imageHeight, originX, originY, cell } = mapImageLayout(spec);
  // The board's own world, so cell keys and unit footprints are derived by exactly the code
  // the engine uses rather than by a `${x},${y}` guess that could drift from it.
  const world = worldFor({ gridMode: "2d-square", gridWidth: width, gridHeight: height, mapRadius: 0 });

  const pad = 8;
  const rulerH = GLYPH_H + 4;
  const titleH = spec.title === undefined ? 0 : GLYPH_H * 2 + 6;
  const legend = mapImageLegend(spec);
  const perRow = Math.max(1, Math.floor((width * cell + textWidth("00") + 6) / LEGEND_ITEM_W));
  const raster = createRaster(imageWidth, imageHeight, COLOR.page);

  const cx = (x: number) => originX + x * cell;
  const cy = (y: number) => originY + y * cell;

  // ── captions ────────────────────────────────────────────────────────────────────────
  if (spec.title !== undefined) drawText(raster, { x: pad, y: pad, text: spec.title, color: COLOR.ink, scale: 2 });
  if (spec.subtitle !== undefined) drawText(raster, { x: pad, y: pad + titleH, text: spec.subtitle, color: COLOR.dim });

  // ── terrain fill, difficult stipple, hazards, sight-blockers ────────────────────────
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = cellProperties(world, spec.terrain, squareCell(x, y));
      const fill = terrainFill(t);
      fillRect(raster, { x: cx(x), y: cy(y), w: cell, h: cell }, fill);

      if (isDifficult(t)) {
        // A sparse dot lattice rather than a fill: difficult terrain routinely coexists with
        // cover, and a second fill colour would force one of the two facts to vanish.
        const dot = fill === COLOR.open ? COLOR.difficultOnLight : COLOR.difficultOnDark;
        for (let dy = 2; dy < cell - 1; dy += 4) {
          for (let dx = 2; dx < cell - 1; dx += 4) setPixel(raster, { x: cx(x) + dx, y: cy(y) + dy }, dot);
        }
      }
      if (t?.blocksSight === true && t.blocksMovement !== true) {
        // Sight-blocking-but-passable (smoke): a diagonal hatch, distinct from the dot lattice.
        for (let d = 0; d < cell; d += 3) {
          setPixel(raster, { x: cx(x) + d, y: cy(y) + d }, COLOR.smoke);
          setPixel(raster, { x: cx(x) + d, y: cy(y) + cell - 1 - d }, COLOR.smoke);
        }
      }
      if (t?.dangerous === true) {
        fillRect(raster, { x: cx(x) + 2, y: cy(y) + 2, w: 3, h: 3 }, COLOR.dangerous);
        fillRect(raster, { x: cx(x) + cell - 5, y: cy(y) + cell - 5, w: 3, h: 3 }, COLOR.dangerous);
      }
    }
  }

  // ── zone tint + progress pips ───────────────────────────────────────────────────────
  for (const zone of spec.zones ?? []) {
    const obstructed = new Set((zone.obstructedCells ?? []).map((c) => `${c.x},${c.y}`));
    const knowsClearance = zone.obstructedCells !== undefined;
    for (const rect of zone.rects) {
      for (let y = rect.y; y < rect.y + rect.h; y++) {
        for (let x = rect.x; x < rect.x + rect.w; x++) {
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          // A light tint, not a wash — the ground under the objective still has to be readable.
          for (let py = 0; py < cell; py++) {
            for (let px = 0; px < cell; px++) {
              const i = ((cy(y) + py) * raster.width + cx(x) + px) * 3;
              const base: Rgb = [raster.pixels[i]!, raster.pixels[i + 1]!, raster.pixels[i + 2]!];
              const [r, g, b] = blend(base, COLOR.zone, 0.16);
              raster.pixels[i] = r;
              raster.pixels[i + 1] = g;
              raster.pixels[i + 2] = b;
            }
          }
          if (knowsClearance && !obstructed.has(`${x},${y}`)) {
            // Already flat — a bright centre pip, so progress reads as a spreading pattern.
            fillRect(raster, { x: cx(x) + Math.floor(cell / 2) - 1, y: cy(y) + Math.floor(cell / 2) - 1, w: 3, h: 3 }, COLOR.zone);
          }
        }
      }
    }
  }

  // ── grid ────────────────────────────────────────────────────────────────────────────
  for (let x = 0; x <= width; x++) {
    fillRect(raster, { x: cx(x), y: originY, w: 1, h: height * cell }, x % 5 === 0 ? COLOR.gridMajor : COLOR.gridMinor);
  }
  for (let y = 0; y <= height; y++) {
    fillRect(raster, { x: originX, y: cy(y), w: width * cell, h: 1 }, y % 5 === 0 ? COLOR.gridMajor : COLOR.gridMinor);
  }

  // ── edge walls ──────────────────────────────────────────────────────────────────────
  // Walked as "each cell's east and south boundary" so every edge is visited exactly once;
  // `edgeMapKey` canonicalizes the pair, so the map's own key order never matters.
  const edges = spec.edges ?? {};
  if (Object.keys(edges).length > 0) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const here = squareCell(x, y);
        const east = edges[edgeMapKey(world, here, squareCell(x + 1, y))];
        if (east !== undefined) fillRect(raster, { x: cx(x + 1) - 1, y: cy(y), w: 3, h: cell }, edgeColor(east));
        const south = edges[edgeMapKey(world, here, squareCell(x, y + 1))];
        if (south !== undefined) fillRect(raster, { x: cx(x), y: cy(y + 1) - 1, w: cell, h: 3 }, edgeColor(south));
      }
    }
  }

  // ── units ───────────────────────────────────────────────────────────────────────────
  for (const unit of spec.units ?? []) {
    const outline = unit.destroyed === true ? COLOR.destroyed : COLOR[unit.side];
    const cells = world.footprint(squareCell(unit.x, unit.y), unit.size).cells();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of cells) {
      if (!("x" in c && "y" in c)) continue;
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x);
      maxY = Math.max(maxY, c.y);
      // A translucent wash so the terrain under the unit survives — see the module doc.
      for (let py = 1; py < cell; py++) {
        for (let px = 1; px < cell; px++) {
          const ix = originX + c.x * cell + px;
          const iy = originY + c.y * cell + py;
          if (ix < 0 || iy < 0 || ix >= raster.width || iy >= raster.height) continue;
          const i = (iy * raster.width + ix) * 3;
          const base: Rgb = [raster.pixels[i]!, raster.pixels[i + 1]!, raster.pixels[i + 2]!];
          const [r, g, b] = blend(base, outline, 0.42);
          raster.pixels[i] = r;
          raster.pixels[i + 1] = g;
          raster.pixels[i + 2] = b;
        }
      }
    }
    if (!Number.isFinite(minX)) continue;
    const box = { x: cx(minX), y: cy(minY), w: (maxX - minX + 1) * cell + 1, h: (maxY - minY + 1) * cell + 1 };
    strokeRect(raster, { rect: box, color: outline, thickness: 2 });
    if (unit.destroyed === true) {
      // A destroyed unit still occupies the picture (it is still on the board and, if it is
      // an object, may still obstruct) — the cross says "dead", it does not remove it.
      for (let i = 0; i < Math.min(box.w, box.h); i++) {
        setPixel(raster, { x: box.x + i, y: box.y + i }, COLOR.destroyed);
        setPixel(raster, { x: box.x + box.w - 1 - i, y: box.y + i }, COLOR.destroyed);
      }
    }
    // Labels are drawn at the largest scale the footprint can hold, then truncated — a Size-4
    // rig gets a readable name, a Size-1 token gets initials, and neither overflows.
    const scale = box.w >= 48 ? 2 : 1;
    const maxChars = Math.max(1, Math.floor((box.w - 4) / (6 * scale)));
    const label = unit.label.slice(0, maxChars);
    drawTextCentered(raster, {
      centerX: box.x + box.w / 2,
      y: box.y + Math.floor(box.h / 2) - Math.floor((GLYPH_H * scale) / 2),
      text: label,
      color: COLOR.ink,
      scale,
    });
  }

  // ── zone borders (last, so nothing is drawn over an objective's boundary) ────────────
  for (const zone of spec.zones ?? []) {
    for (const rect of zone.rects) {
      strokeRect(raster, { rect: { x: cx(rect.x), y: cy(rect.y), w: rect.w * cell + 1, h: rect.h * cell + 1 }, color: COLOR.zone, thickness: 2 });
    }
    const first = zone.rects[0];
    if (first !== undefined) {
      drawText(raster, { x: cx(first.x) + 3, y: cy(first.y) + 3, text: zone.id, color: COLOR.zone });
    }
  }

  // ── rulers ──────────────────────────────────────────────────────────────────────────
  for (let x = 0; x < width; x += 5) {
    drawTextCentered(raster, { centerX: cx(x) + cell / 2, y: originY - rulerH + 1, text: String(x), color: COLOR.dim });
  }
  for (let y = 0; y < height; y += 5) {
    const label = String(y);
    drawText(raster, { x: originX - textWidth(label) - 4, y: cy(y) + Math.floor(cell / 2) - 3, text: label, color: COLOR.dim });
  }

  // ── legend ──────────────────────────────────────────────────────────────────────────
  const legendY = originY + height * cell + 6;
  legend.forEach((item, i) => {
    const col = i % perRow;
    const row = Math.floor(i / perRow);
    const lx = pad + col * LEGEND_ITEM_W;
    const ly = legendY + row * (GLYPH_H + 6);
    fillRect(raster, { x: lx, y: ly, w: GLYPH_H, h: GLYPH_H }, item.color);
    strokeRect(raster, { rect: { x: lx, y: ly, w: GLYPH_H, h: GLYPH_H }, color: COLOR.dim });
    drawText(raster, { x: lx + GLYPH_H + 4, y: ly, text: item.label, color: COLOR.dim });
  });

  return raster;
}
