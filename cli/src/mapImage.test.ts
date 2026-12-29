/**
 * Map renderer tests (`./mapImage`).
 *
 * These are **pixel** assertions, deliberately. A renderer is the one kind of code where the
 * usual "assert the return value" instinct has nothing to grab: it returns a byte array, and
 * every interesting bug in it (a footprint anchored at the wrong corner, a zone tint painted
 * over the terrain it was supposed to sit on top of, an edge wall drawn on the neighbouring
 * boundary) produces a perfectly well-formed array of the right length. So the tests probe
 * specific cells through {@link mapImageLayout} — the same arithmetic the renderer uses to
 * place them — and check what colour actually landed there.
 *
 * The one thing they deliberately do NOT assert is aesthetics. Whether the palette is
 * pleasant is a judgement for the developer looking at a PNG; whether a Size-4 rig's box
 * covers `x..x+3` is a fact, and facts are what belongs here.
 */
import { describe, expect, test } from "bun:test";
import type { TerrainMap } from "@lancer-vtt/domain";
import { mapImageLayout, mapImageLegend, renderMapImage, type MapImageSpec } from "./mapImage";
import type { Raster, Rgb } from "./png";
import { customTerrainCell } from "@lancer-vtt/domain";

const OPEN: Rgb = [226, 220, 202];
const SOFT: Rgb = [108, 152, 90];
const HARD: Rgb = [140, 140, 148];
const SOLID: Rgb = [58, 56, 60];
const ZONE: Rgb = [92, 206, 200];
const PC: Rgb = [78, 152, 214];
const NPC: Rgb = [206, 84, 70];

const pixel = (raster: Raster, x: number, y: number): Rgb => {
  const i = (y * raster.width + x) * 3;
  return [raster.pixels[i]!, raster.pixels[i + 1]!, raster.pixels[i + 2]!];
};

/** The colour at the centre of cell `(x, y)` — clear of grid lines and borders. */
function cellColor(spec: MapImageSpec, raster: Raster, at: { x: number; y: number }): Rgb {
  const { originX, originY, cell } = mapImageLayout(spec);
  const mid = Math.floor(cell / 2);
  return pixel(raster, originX + at.x * cell + mid, originY + at.y * cell + mid);
}

/** Whether `color` appears anywhere inside cell `at`. */
function cellContains(args: { spec: MapImageSpec; raster: Raster; at: { x: number; y: number }; color: Rgb }): boolean {
  const { spec, raster, at, color } = args;
  const { originX, originY, cell } = mapImageLayout(spec);
  for (let dy = 0; dy < cell; dy++) {
    for (let dx = 0; dx < cell; dx++) {
      const p = pixel(raster, originX + at.x * cell + dx, originY + at.y * cell + dy);
      if (p[0] === color[0] && p[1] === color[1] && p[2] === color[2]) return true;
    }
  }
  return false;
}

const base = (terrain: TerrainMap, extra: Partial<MapImageSpec> = {}): MapImageSpec => ({
  width: 12,
  height: 10,
  terrain,
  cellSize: 16,
  ...extra,
});

describe("terrain fill — each flag lands on the cell that carries it", () => {
  const spec = base({
    "1,1": customTerrainCell({ cover: "soft" }),
    "2,1": customTerrainCell({ cover: "hard" }),
    "3,1": customTerrainCell({ blocksMovement: true }),
  });
  const raster = renderMapImage(spec);

  test("cover grades and impassable ground each get their own fill", () => {
    expect(cellColor(spec, raster, { x: 1, y: 1 })).toEqual(SOFT);
    expect(cellColor(spec, raster, { x: 2, y: 1 })).toEqual(HARD);
    expect(cellColor(spec, raster, { x: 3, y: 1 })).toEqual(SOLID);
  });

  test("an unlisted cell is open ground — the terrain map is sparse, and absence is not rubble", () => {
    expect(cellColor(spec, raster, { x: 6, y: 6 })).toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 0, y: 0 })).toEqual(OPEN);
  });

  test("terrain lands on the cell it names, not a neighbour (an off-by-one would pass a fill-only check)", () => {
    expect(cellColor(spec, raster, { x: 0, y: 1 })).toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 4, y: 1 })).toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 1, y: 0 })).toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 1, y: 2 })).toEqual(OPEN);
  });
});

describe("difficult terrain is a stipple, so a cell can be difficult AND cover at once", () => {
  const spec = base({
    "1,1": customTerrainCell({ moveCost: 2 }),
    "3,3": customTerrainCell({ cover: "soft", moveCost: 2 }),
    "5,5": customTerrainCell({ cover: "soft" }),
  });
  const raster = renderMapImage(spec);

  test("difficult-only ground keeps the open fill and gains dots", () => {
    expect(cellColor(spec, raster, { x: 1, y: 1 })).toEqual(OPEN);
    expect(cellContains({ spec: spec, raster: raster, at: { x: 1, y: 1 }, color: [138, 104, 48] })).toBe(true);
  });

  test("difficult-AND-soft-cover keeps the cover fill and still shows the stipple", () => {
    // The whole point of the stipple: this cell has to report both facts. A renderer that gave
    // difficult terrain its own fill colour would silently lose one of them, and which one it
    // lost would depend on an arbitrary ordering.
    expect(cellColor(spec, raster, { x: 3, y: 3 })).toEqual(SOFT);
    expect(cellContains({ spec: spec, raster: raster, at: { x: 3, y: 3 }, color: [242, 240, 230] })).toBe(true);
  });

  test("plain soft cover has no stipple — the marker discriminates", () => {
    expect(cellContains({ spec: spec, raster: raster, at: { x: 5, y: 5 }, color: [242, 240, 230] })).toBe(false);
    expect(cellContains({ spec: spec, raster: raster, at: { x: 5, y: 5 }, color: [138, 104, 48] })).toBe(false);
  });
});

describe("unit footprints follow the engine's own anchor conventions", () => {
  test("an even Size anchors at its min corner (Size 4 at (2,2) covers 2..5)", () => {
    const spec = base({}, { units: [{ x: 2, y: 2, size: 4, label: "RIG", side: "pc" }] });
    const raster = renderMapImage(spec);
    const { originX, originY, cell } = mapImageLayout(spec);
    // The outline is stroked on the bounding box, so it is present at the box's corners...
    expect(pixel(raster, originX + 2 * cell, originY + 2 * cell)).toEqual(PC);
    expect(pixel(raster, originX + 6 * cell, originY + 6 * cell)).toEqual(PC);
    // ...and the interior is tinted toward the side colour, while the cell outside is not.
    expect(cellColor(spec, raster, { x: 4, y: 4 })).not.toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 6, y: 6 })).toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 1, y: 2 })).toEqual(OPEN);
  });

  test("an odd Size is centred on its anchor (Size 3 at (5,5) covers 4..6)", () => {
    // The two conventions differ by a whole cell in each direction; a renderer that assumed
    // min-corner for both would draw a Size-3 unit one cell down and right of where it stands.
    const spec = base({}, { units: [{ x: 5, y: 5, size: 3, label: "N", side: "npc" }] });
    const raster = renderMapImage(spec);
    const { originX, originY, cell } = mapImageLayout(spec);
    expect(pixel(raster, originX + 4 * cell, originY + 4 * cell)).toEqual(NPC);
    expect(cellColor(spec, raster, { x: 4, y: 4 })).not.toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 7, y: 7 })).toEqual(OPEN);
  });

  test("a unit does not hide the ground it stands on", () => {
    // Two Size-1 units on different terrain must not render identically — if the unit wash
    // were opaque, the picture would answer "where is it" while destroying "what is it in".
    // Probed off-centre on purpose: the centre of a token is its label glyph, which is the
    // same ink colour on every unit and would make this comparison pass for an opaque wash.
    const at = (spec: MapImageSpec): Rgb => {
      const { originX, originY, cell } = mapImageLayout(spec);
      return pixel(renderMapImage(spec), originX + 3 * cell + 3, originY + 3 * cell + 3);
    };
    const unit = { x: 3, y: 3, size: 1, label: "A", side: "pc" } as const;
    expect(at(base({}, { units: [unit] }))).not.toEqual(at(base({ "3,3": customTerrainCell({ cover: "hard" }) }, { units: [unit] })));
  });
});

describe("objective zones", () => {
  const zoneSpec = base({}, {
    // Both the obstructed and the cleared probe cells below are INTERIOR to the rect. A cell on
    // the zone boundary carries the 2px zone border inside its own pixel area, so "does this
    // cell contain the zone colour" would answer yes there for a reason that has nothing to do
    // with clearance — the check would stop discriminating without ever going red.
    zones: [{ id: "lz", rects: [{ x: 4, y: 2, w: 5, h: 4 }], obstructedCells: [{ x: 5, y: 3 }, { x: 6, y: 3 }] }],
  });
  const raster = renderMapImage(zoneSpec);

  test("the rect is outlined in the zone colour", () => {
    const { originX, originY, cell } = mapImageLayout(zoneSpec);
    expect(pixel(raster, originX + 4 * cell, originY + 2 * cell)).toEqual(ZONE);
    expect(pixel(raster, originX + 9 * cell, originY + 6 * cell)).toEqual(ZONE);
  });

  test("a cleared cell gets a progress pip and an obstructed one does not", () => {
    // This is the assertion that makes the zone overlay worth rendering at all: the picture has
    // to say WHERE the remaining work is, not just that a zone exists. Both cells below are
    // inside the zone and both are bare open ground, so nothing but the clearance read
    // distinguishes them.
    expect(cellContains({ spec: zoneSpec, raster: raster, at: { x: 6, y: 4 }, color: ZONE })).toBe(true);
    expect(cellContains({ spec: zoneSpec, raster: raster, at: { x: 5, y: 3 }, color: ZONE })).toBe(false);
  });

  test("with no clearance supplied, no cell is claimed as cleared", () => {
    // A zone whose clearance the caller didn't compute must not render as 100% pipped — that
    // would read as "this objective is finished" on the strength of missing data.
    const unknown = base({}, { zones: [{ id: "lz", rects: [{ x: 4, y: 2, w: 5, h: 4 }] }] });
    expect(cellContains({ spec: unknown, raster: renderMapImage(unknown), at: { x: 6, y: 4 }, color: ZONE })).toBe(false);
  });

  test("the tint stays over the zone and off the cell next to it", () => {
    expect(cellColor(zoneSpec, raster, { x: 6, y: 4 })).not.toEqual(OPEN);
    expect(cellColor(zoneSpec, raster, { x: 3, y: 4 })).toEqual(OPEN);
    expect(cellColor(zoneSpec, raster, { x: 9, y: 4 })).toEqual(OPEN);
  });
});

describe("edge walls sit on the boundary they name", () => {
  test("an east wall paints the shared boundary, leaving both cells' interiors alone", () => {
    const spec = base({}, { edges: { "2,2|3,2": { blocksMovement: true } } });
    const raster = renderMapImage(spec);
    const { originX, originY, cell } = mapImageLayout(spec);
    expect(pixel(raster, originX + 3 * cell, originY + 2 * cell + Math.floor(cell / 2))).toEqual([40, 38, 36]);
    expect(cellColor(spec, raster, { x: 2, y: 2 })).toEqual(OPEN);
    expect(cellColor(spec, raster, { x: 3, y: 2 })).toEqual(OPEN);
  });

  test("a cover-only wall (a fence) renders differently from a solid one", () => {
    const spec = base({}, { edges: { "2,2|3,2": { cover: "soft" } } });
    const raster = renderMapImage(spec);
    const { originX, originY, cell } = mapImageLayout(spec);
    expect(pixel(raster, originX + 3 * cell, originY + 2 * cell + Math.floor(cell / 2))).toEqual([176, 132, 70]);
  });
});

describe("the legend names only what the map contains", () => {
  test("an empty board lists open ground and nothing else", () => {
    expect(mapImageLegend(base({})).map((i) => i.label)).toEqual(["open"]);
  });

  test("features appear as they are introduced, and absent ones stay absent", () => {
    const labels = mapImageLegend(base({ "1,1": customTerrainCell({ cover: "soft" }), "2,2": customTerrainCell({ moveCost: 2 }) })).map((i) => i.label);
    expect(labels).toContain("soft cover");
    expect(labels).toContain("difficult");
    // The discriminating half: a fixed legend would list these too, and the reader would go
    // looking on the board for terrain that isn't there.
    expect(labels).not.toContain("hard cover");
    expect(labels).not.toContain("impassable");
    expect(labels).not.toContain("hostile");
  });

  test("units contribute only the sides actually present", () => {
    const labels = mapImageLegend(base({}, { units: [{ x: 1, y: 1, size: 1, label: "A", side: "pc" }] })).map((i) => i.label);
    expect(labels).toContain("player");
    expect(labels).not.toContain("hostile");
  });
});

describe("layout", () => {
  test("mapImageLayout describes the raster the renderer actually produces", () => {
    // The two must agree by construction — the tests above probe pixels through this mapping,
    // so a drift between them would quietly invalidate every assertion in this file.
    const spec = base({ "1,1": customTerrainCell({ cover: "hard" }) }, { title: "t", subtitle: "s" });
    const layout = mapImageLayout(spec);
    const raster = renderMapImage(spec);
    expect(raster.width).toBe(layout.imageWidth);
    expect(raster.height).toBe(layout.imageHeight);
  });

  test("cellSize scales the board and is floored at a legible minimum", () => {
    expect(mapImageLayout(base({}, { cellSize: 32 })).cell).toBe(32);
    expect(mapImageLayout(base({}, { cellSize: 1 })).cell).toBe(4);
    const small = mapImageLayout(base({}, { cellSize: 8 }));
    const large = mapImageLayout(base({}, { cellSize: 24 }));
    expect(large.imageWidth - small.imageWidth).toBe(12 * (24 - 8));
  });
});
