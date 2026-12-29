import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import {
  DEFAULT_MAPGEN,
  generateTerrain,
  hashSeed,
  noiseField,
  quantileThreshold,
  rankNormalize,
  renderTerrainAscii,
  type MapgenOptions,
  type MapgenRegion,
} from "./mapgen";
import type { EncounterState } from "./types";
import type { TileTypeId } from "./tiles";
import { propertiesAtKey, terrainPropertyEntries, type TerrainMap } from "./terrain";

/** Every generated cell's resolved properties (through its tile, `decisions/0185`). */
const props = (terrain: Parameters<typeof terrainPropertyEntries>[0]) => terrainPropertyEntries(terrain).map(([, p]) => p);

const opts = (over: Partial<MapgenOptions> = {}): MapgenOptions => ({
  width: 40,
  height: 40,
  seed: "test-seed",
  ...DEFAULT_MAPGEN,
  ...over,
});

const gen = (over: Partial<MapgenOptions> = {}) => {
  const r = generateTerrain(opts(over));
  if (!r.ok) throw new Error(`unexpected generation failure: ${r.error}`);
  return r.value;
};

describe("mapgen — determinism", () => {
  test("same seed + options ⇒ byte-identical map (a seed is a shareable artifact)", () => {
    const a = gen();
    const b = gen();
    expect(JSON.stringify(a.terrain)).toBe(JSON.stringify(b.terrain));
    expect(a.stats).toEqual(b.stats);
  });

  test("a different seed ⇒ a different map", () => {
    expect(JSON.stringify(gen().terrain)).not.toBe(JSON.stringify(gen({ seed: "other" }).terrain));
  });

  test("hashSeed is stable and distinguishes near-identical strings", () => {
    expect(hashSeed("ridgeline")).toBe(hashSeed("ridgeline"));
    expect(hashSeed("ridgeline")).not.toBe(hashSeed("ridgelinf"));
  });
});

describe("mapgen — coverage lands on the requested fractions", () => {
  // The whole point of thresholding by quantile rather than by raw noise value: the
  // knobs mean what they say on EVERY seed. Tolerance is a couple of cells for
  // integer rounding, not a statistical fudge factor.
  for (const seed of ["alpha", "bravo", "charlie", "delta"]) {
    test(`seed "${seed}" hits its targets within rounding`, () => {
      const { stats } = gen({ seed });
      const cells = 40 * 40;
      expect(stats.hard / cells).toBeCloseTo(DEFAULT_MAPGEN.hard, 2);
      expect(stats.soft / cells).toBeCloseTo(DEFAULT_MAPGEN.soft, 1);
      expect(stats.solid / cells).toBeCloseTo(DEFAULT_MAPGEN.solid, 2);
      // `difficult` is the requested fraction MINUS the solid cells it overlaps
      // (a boulder is never also difficult), so it lands just under the target.
      expect(stats.difficult / cells).toBeLessThanOrEqual(DEFAULT_MAPGEN.difficult);
      expect(stats.difficult / cells).toBeGreaterThan(DEFAULT_MAPGEN.difficult - 0.05);
    });
  }

  test("a zero fraction produces none of that layer", () => {
    const { stats } = gen({ solid: 0, hard: 0 });
    expect(stats.solid).toBe(0);
    expect(stats.hard).toBe(0);
    expect(stats.soft).toBeGreaterThan(0);
  });

  test("difficultCost is what a difficult cell charges", () => {
    const { terrain } = gen({ difficultCost: 3 });
    const costs = new Set(
      props(terrain).map((f) => f.moveCost).filter((c): c is number => c !== undefined),
    );
    expect(costs).toEqual(new Set([3]));
  });
});

describe("mapgen — the map is playable", () => {
  // A generated board that fragments into disconnected pockets is broken: a unit
  // could spawn somewhere it can never leave. At the default solid fraction the
  // board must stay one connected region.
  for (const seed of ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]) {
    test(`seed "${seed}" leaves the board fully traversable`, () => {
      const { stats } = gen({ seed });
      expect(stats.openRegions).toBe(1);
      expect(stats.largestOpenRegion).toBe(stats.openCells);
      expect(stats.openCells).toBe(1600 - stats.solid);
    });
  }

  test("every solid cell also blocks sight and is not also difficult", () => {
    const { terrain } = gen();
    const solids = props(terrain).filter((f) => f.blocksMovement);
    expect(solids.length).toBeGreaterThan(0);
    for (const f of solids) {
      expect(f.blocksSight).toBe(true);
      // A boulder can't be entered at any cost, so a moveCost on it would be dead data.
      expect(f.moveCost).toBeUndefined();
      // Deliberately flyable — a boulder is not an indoor floor-to-ceiling wall.
      expect(f.blocksFlight).toBeUndefined();
    }
  });

  test("soft cover never blocks sight or movement (Lancer soft cover obscures, it doesn't wall)", () => {
    const { terrain } = gen();
    const softs = props(terrain).filter((f) => f.cover === "soft");
    expect(softs.length).toBeGreaterThan(0);
    for (const f of softs) {
      expect(f.blocksMovement).toBeUndefined();
      expect(f.blocksSight).toBeUndefined();
    }
  });
});

describe("mapgen — output is sparse and reducer-clean", () => {
  test("open ground is absent from the map, not stored as a default entry", () => {
    const { terrain, stats } = gen();
    // Only cells carrying a real flag are stored, so the map is much smaller than the board.
    expect(Object.keys(terrain).length).toBeLessThan(stats.cells);
    for (const flags of Object.values(terrain)) {
      expect(Object.keys(flags).length).toBeGreaterThan(0);
    }
  });

  test("keys are square cell keys the square world parses", () => {
    for (const key of Object.keys(gen({ width: 8, height: 8 }).terrain)) {
      expect(key).toMatch(/^\d+,\d+$/);
      const [x, y] = key.split(",").map(Number);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(8);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(8);
    }
  });

  test("round-trips through apply_terrain_map unchanged (sparse-stable)", () => {
    const { terrain } = gen({ width: 20, height: 20 });
    const base: EncounterState = {
      ...emptyEncounter("enc-1", "gen"),
      gridMode: "2d-square",
      gridWidth: 20,
      gridHeight: 20,
    };
    const res = unwrap(
      applyEncounter(base, {
        type: "apply_terrain_map",
        actorId: "gm",
        terrain,
        edges: {},
        mapRadius: base.mapRadius,
      }),
    );
    // The reducer re-normalizes through the same sparsifier the generator used, so a
    // generated map must survive the trip byte-identical — no dropped flags, no
    // resurrected defaults.
    expect(res.state.terrain).toEqual(terrain);
  });
});

describe("mapgen — option validation is a Result, not a throw", () => {
  const cases: Array<[string, Partial<MapgenOptions>]> = [
    ["zero width", { width: 0 }],
    ["fractional height", { height: 10.5 }],
    ["negative fraction", { soft: -0.1 }],
    ["fraction >= 1", { difficult: 1 }],
    ["solid above hard", { solid: 0.3, hard: 0.1 }],
    ["difficultCost below 1", { difficultCost: 0 }],
    ["zero scale", { rockScale: 0 }],
    ["zero octaves", { octaves: 0 }],
  ];
  for (const [label, over] of cases) {
    test(`rejects ${label}`, () => {
      const r = generateTerrain(opts(over));
      expect(r.ok).toBe(false);
    });
  }

  test("a 1×1 board is legal (degenerate but not an error)", () => {
    expect(generateTerrain(opts({ width: 1, height: 1 })).ok).toBe(true);
  });
});

describe("mapgen — noise primitives", () => {
  test("quantileThreshold cuts at the requested share", () => {
    const f = noiseField({ width: 20, height: 20, seed: "q", scale: 6, octaves: 3, persistence: 0.5 });
    const t = quantileThreshold(f, 0.25);
    const above = Array.from(f.v).filter((v) => v >= t).length;
    expect(above / f.v.length).toBeCloseTo(0.25, 1);
  });

  test("quantileThreshold's degenerate fractions select none / all", () => {
    const f = noiseField({ width: 8, height: 8, seed: "q", scale: 4, octaves: 2, persistence: 0.5 });
    expect(Array.from(f.v).filter((v) => v >= quantileThreshold(f, 0)).length).toBe(0);
    expect(Array.from(f.v).filter((v) => v >= quantileThreshold(f, 1)).length).toBe(f.v.length);
  });

  test("rankNormalize yields a uniform [0,1] spread preserving order", () => {
    const f = noiseField({ width: 10, height: 10, seed: "r", scale: 5, octaves: 3, persistence: 0.5 });
    const n = rankNormalize(f);
    expect(Math.min(...n.v)).toBe(0);
    expect(Math.max(...n.v)).toBe(1);
    // Order is preserved: the field's argmax is still the normalized argmax.
    const argmax = Array.from(f.v.keys()).reduce((a, b) => (f.v[a]! >= f.v[b]! ? a : b));
    expect(n.v[argmax]).toBe(1);
  });

  test("noise is spatially correlated — neighbours differ far less than random cells", () => {
    // This is what separates terrain from static, so it's worth pinning.
    const f = noiseField({ width: 40, height: 40, seed: "c", scale: 8, octaves: 3, persistence: 0.5 });
    let neighbourDelta = 0;
    let pairs = 0;
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 39; x++) {
        neighbourDelta += Math.abs(f.v[y * 40 + x]! - f.v[y * 40 + x + 1]!);
        pairs++;
      }
    }
    const meanNeighbour = neighbourDelta / pairs;
    // Compare against pairs 20 cells apart — far beyond the scale-8 feature width, so
    // they are effectively decorrelated. (Comparing against an arithmetic-stride
    // "random" pairing does NOT work: a fixed stride over a fixed-width grid is itself
    // a structured sample and lands much closer to the neighbour figure.)
    let farDelta = 0;
    let farPairs = 0;
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x + 20 < 40; x++) {
        farDelta += Math.abs(f.v[y * 40 + x]! - f.v[y * 40 + x + 20]!);
        farPairs++;
      }
    }
    // Measured ratio at these settings is ~2.7×. The bar is 2× — comfortably clear of
    // the measurement, but far above the ~1× that uncorrelated static would give.
    // (It is not higher because the later fBm octaves deliberately roughen neighbours.)
    expect(meanNeighbour * 2).toBeLessThan(farDelta / farPairs);
  });

  test("no zero pinned to the origin corner (the lattice offset works)", () => {
    // Perlin is exactly 0 at integer lattice points; sampling from (0,0) unoffset
    // would pin a zero to cell (0,0) on every seed.
    for (const seed of ["a", "b", "c"]) {
      const f = noiseField({ width: 8, height: 8, seed, scale: 4, octaves: 1, persistence: 0.5 });
      expect(f.v[0]).not.toBe(0);
    }
  });
});

describe("mapgen — ascii preview", () => {
  test("renders one glyph per cell, in a width×height block", () => {
    const { terrain } = gen({ width: 12, height: 5 });
    const lines = renderTerrainAscii({ terrain, width: 12, height: 5 }).split("\n");
    expect(lines.length).toBe(5);
    for (const line of lines) expect(line.length).toBe(12);
  });

  test("every glyph is one of the documented legend characters", () => {
    const { terrain } = gen({ width: 30, height: 30 });
    const art = renderTerrainAscii({ terrain, width: 30, height: 30 }).replace(/\n/g, "");
    expect(art).toMatch(/^[#HhSs,.]+$/);
  });
});

describe("mapgen — regions carry their own coverage knobs", () => {
  /** A 40×40 board with a 20×8 region whose knobs differ sharply from the surround. */
  const withRegion = (over: Partial<MapgenRegion> = {}) =>
    gen({
      regions: [{ id: "lz", rect: { x: 10, y: 16, w: 20, h: 8 }, soft: 0.5, hard: 0.3, solid: 0, difficult: 0, ...over }],
    });

  // A cell's mechanics, resolved through its tile (`decisions/0185`).
  const cellIn = (terrain: TerrainMap, x: number, y: number) => propertiesAtKey(terrain, `${x},${y}`);

  test("a region's fractions are realized over the REGION's cells, not the board's", () => {
    // The whole point of thresholding per region: 30% hard cover inside a 160-cell zone must
    // mean ~30% of *those* cells. Cut against the board instead, the zone would get however
    // many cells the noise happened to run hot on — anywhere from none to all of them.
    const { stats } = withRegion();
    const lz = stats.regions?.find((r) => r.id === "lz");
    expect(lz).toBeDefined();
    expect(lz!.cells).toBe(160);
    // Stated in CELLS with a rounding tolerance, not as a ratio with a decimal precision: a
    // quantile cut over a 160-cell population can only land on whole cells, so the realized
    // fraction is quantized to ~0.6% steps and a tight ratio tolerance would be testing the
    // arithmetic of `toBeCloseTo` rather than the generator.
    expect(Math.abs(lz!.hard - 0.3 * lz!.cells)).toBeLessThanOrEqual(2);
    // `soft` lands under its own 0.5 because hard cover outranks it cell-for-cell (the same
    // pre-existing ordering the board-level coverage test allows for) — but it must still be
    // far above the 18% the surrounding board is running, or the override did nothing.
    expect(lz!.soft / lz!.cells).toBeGreaterThan(0.3);
  });

  test("`solid: 0` in a region means NO impassable cell inside it, whatever the board does", () => {
    // This is a load-bearing guarantee for an authored objective zone rather than a nicety: a
    // size-4 unit's destination footprint must fit, and one impassable cell inside a landing
    // zone is enough to make a 4×4 endpoint illegal.
    const { terrain, stats } = withRegion();
    expect(stats.regions![0]!.solid).toBe(0);
    for (let y = 16; y < 24; y++) {
      for (let x = 10; x < 30; x++) {
        expect(cellIn(terrain, x, y)?.blocksMovement).toBeUndefined();
      }
    }
    // ...and the discriminating half: the surrounding board still has impassable terrain, so
    // the assertion above is about the region and not about a generator that stopped emitting
    // boulders altogether.
    expect(stats.solid).toBeGreaterThan(0);
  });

  test("`difficult: 0` in a region means no moveCost inside it", () => {
    const { terrain, stats } = withRegion();
    expect(stats.regions![0]!.difficult).toBe(0);
    for (let y = 16; y < 24; y++) {
      for (let x = 10; x < 30; x++) {
        expect(cellIn(terrain, x, y)?.moveCost).toBeUndefined();
      }
    }
    expect(stats.difficult).toBeGreaterThan(0);
  });

  test("cells outside the region are untouched by its knobs", () => {
    // A region must not leak. Compared against the same seed with no region at all, every cell
    // outside the rect has to be byte-identical — if region thresholds were computed over the
    // board minus nothing, or applied by a bounds check that was off by one, this reddens.
    const plain = gen();
    const { terrain } = withRegion();
    const inRect = (x: number, y: number) => x >= 10 && x < 30 && y >= 16 && y < 24;
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        if (inRect(x, y)) continue;
        expect(cellIn(terrain, x, y)).toEqual(cellIn(plain.terrain, x, y));
      }
    }
  });

  test("omitted knobs inherit the board's, so a region can change one thing", () => {
    const { stats } = gen({ regions: [{ id: "patch", rect: { x: 0, y: 0, w: 10, h: 10 }, soft: 0.6 }] });
    const patch = stats.regions![0]!;
    expect(patch.soft / patch.cells).toBeGreaterThan(0.4);
    // `hard` was not given, so it inherits DEFAULT_MAPGEN's 0.08 — but cut over the region's
    // own 100 cells, which is what makes an inherited knob still mean 8% *here*.
    expect(Math.abs(patch.hard - DEFAULT_MAPGEN.hard * patch.cells)).toBeLessThanOrEqual(2);
  });

  test("the layer counts partition the region's cells", () => {
    const { stats } = withRegion({ solid: 0.05, difficult: 0.2, hard: 0.2, soft: 0.2 });
    const r = stats.regions![0]!;
    expect(r.cells).toBe(160);
    // Cover grades are exclusive (hard wins), so the three cover buckets can never exceed the
    // region — a cell counted under two owners, or under two grades, breaks this.
    expect(r.hard + r.soft).toBeLessThanOrEqual(r.cells);
    // The solid core is nested inside the hard shelf by construction, so it can never exceed it.
    expect(r.solid).toBeLessThanOrEqual(r.hard);
    expect(r.solid).toBeGreaterThan(0);
    // `open` (no flags at all) plus everything flagged must account for the whole region.
    expect(r.open).toBeLessThanOrEqual(r.cells - r.hard - r.soft);
  });

  test("overlapping regions: the LAST one listed owns the contested cells", () => {
    const { stats } = gen({
      regions: [
        { id: "first", rect: { x: 0, y: 0, w: 10, h: 10 }, soft: 0.5 },
        { id: "second", rect: { x: 5, y: 0, w: 10, h: 10 }, soft: 0.5 },
      ],
    });
    const [first, second] = stats.regions!;
    // `second` takes the 5×10 overlap whole, leaving `first` with 50 cells and `second` 100.
    expect(first!.cells).toBe(50);
    expect(second!.cells).toBe(100);
    expect(first!.cells + second!.cells).toBe(150);
  });

  test("the traversability flood reads the region-aware solid cut", () => {
    // `openCells` must count the cells that are actually impassable after regions applied. A
    // flood still using a board-wide threshold would report a region with `solid: 0` as
    // containing boulders (or miss the ones a `solid`-heavy region added).
    const { stats } = withRegion();
    expect(stats.openCells).toBe(stats.cells - stats.solid);
  });

  test("no regions ⇒ no `regions` stats block, and a byte-identical map", () => {
    // Back-compat in the strictest form available: adding the feature must not perturb a map
    // that does not use it, or every seed anyone has kept would silently mean something else.
    expect(gen().stats.regions).toBeUndefined();
    expect(gen({ regions: [] }).stats.regions).toBeUndefined();
    expect(JSON.stringify(gen({ regions: [] }).terrain)).toBe(JSON.stringify(gen().terrain));
  });
});

describe("mapgen — region option validation is a Result, not a throw", () => {
  const bad = (regions: MapgenRegion[]): string => {
    const r = generateTerrain(opts({ regions }));
    if (r.ok) throw new Error("expected a rejection");
    return r.error;
  };

  test("a rect that runs off the board is refused, not silently cropped", () => {
    // Cropping would hand back a region whose coverage was computed over cells the author
    // never named — a quiet wrong answer where a loud one costs nothing.
    expect(bad([{ id: "off", rect: { x: 35, y: 0, w: 10, h: 5 } }])).toContain("does not fit inside");
    expect(bad([{ id: "neg", rect: { x: -1, y: 0, w: 5, h: 5 } }])).toContain("does not fit inside");
  });

  test("a degenerate or non-integer rect is refused", () => {
    expect(bad([{ id: "flat", rect: { x: 0, y: 0, w: 0, h: 5 } }])).toContain("at least 1x1");
    expect(bad([{ id: "frac", rect: { x: 0.5, y: 0, w: 5, h: 5 } }])).toContain("must be an integer");
  });

  test("a region's fractions are bounded, and solid must nest inside hard", () => {
    expect(bad([{ id: "r", rect: { x: 0, y: 0, w: 5, h: 5 }, soft: 1.5 }])).toContain("must be a number in [0, 1)");
    expect(bad([{ id: "r", rect: { x: 0, y: 0, w: 5, h: 5 }, solid: 0.4, hard: 0.1 }])).toContain("must be <=");
  });

  test("the region's INHERITED values are validated too, not just the ones it states", () => {
    // A region that sets only `hard` still has an effective `solid` (the board's). Validating
    // only the stated keys would let `hard: 0.01` past with an inherited `solid: 0.025`, and
    // the map would carry impassable cells outside any cover shelf.
    const r = generateTerrain(opts({ regions: [{ id: "r", rect: { x: 0, y: 0, w: 5, h: 5 }, hard: 0.01 }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('region "r"');
  });
});

describe("mapgen — tile overrides (terrain-tile-art ruling 9)", () => {
  const SHIP = { solid: "bulkhead", hard: "cargo-stacks", soft: "crates", "soft-difficult": "cable-snarl", difficult: "loose-debris" } as const;

  test("an override renames a class's tile on exactly the same cells, and leaves the others alone", () => {
    const land = gen({ seed: "alpha" }).terrain;
    const ship = gen({ seed: "alpha", tiles: SHIP }).terrain;
    expect(Object.keys(ship).sort()).toEqual(Object.keys(land).sort());
    const rename: Record<string, TileTypeId> = { "rock-outcrop": "bulkhead", boulders: "cargo-stacks", scrub: "crates", "thick-brush": "cable-snarl", scree: "loose-debris", wreckage: "wreckage" };
    for (const [k, cell] of Object.entries(land)) expect(ship[k]).toEqual({ tile: rename[cell.tile]! } as TerrainMap[string]);
    expect(Object.values(ship).some((c) => c.tile === "cargo-stacks")).toBe(true);
  });

  test("a tile without its class's mechanics, or an unknown tile, is rejected", () => {
    const soft = generateTerrain(opts({ tiles: { soft: "lava-field" } }));
    expect(soft.ok).toBe(false);
    if (!soft.ok) expect(soft.error).toContain("tiles.soft");
    expect(generateTerrain(opts({ tiles: { hard: "nope" as never } })).ok).toBe(false);
    // A solid tile's cover is free: bulkhead carries none, rock outcrop carries hard.
    expect(generateTerrain(opts({ tiles: { solid: "bulkhead" } })).ok).toBe(true);
    expect(generateTerrain(opts({ tiles: { solid: "chasm" } })).ok).toBe(false);
  });
});
