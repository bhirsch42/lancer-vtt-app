/**
 * Unit coverage for the terrain legend's contents (`terrain-tile-art` 5.3: tiles, then walls,
 * objects and clouds).
 *
 * **The absences are the subject.** `legendFor` and `legendTilesFor` are exported for exactly the
 * reason `mapImageLegend` is (`cli/src/mapImage.ts`): a presence-driven legend's most valuable
 * property is the one a screenshot cannot check — that a tile or wall the board is NOT drawing is
 * genuinely missing from the key. A legend tested only for what it contains would pass just as
 * happily while listing the whole catalogue every time.
 */
import { describe, expect, test } from "bun:test";
import type { AreaEffect, TerrainProperties, Combatant, EdgeTerrain, EncounterState } from "@lancer-vtt/domain";
import { customTerrainCell, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { LEGEND_CLASS_IDS, legendFor, legendTilesFor, type LegendClassId } from "./terrainLegend";
import { AREA_EFFECT_STYLE, EDGE_VISUALS } from "./terrainPalette";
import { SCENERY_TOKEN_LOOK } from "./combatCells";

/** A board with whatever layers the case needs; everything omitted stays genuinely empty. */
function board(layers: {
  terrain?: Record<string, TerrainProperties>;
  edges?: Record<string, EdgeTerrain>;
  combatants?: Combatant[];
  areaEffects?: Record<string, AreaEffect>;
}): EncounterState {
  const s = emptyEncounter("enc", "Legend", "2d-square");
  return {
    ...s,
    // Each fixture cell is a custom cell carrying the flags under test (`decisions/0185`).
    terrain: Object.fromEntries(Object.entries(layers.terrain ?? {}).map(([k, f]) => [k, customTerrainCell(f)])),
    edges: layers.edges ?? {},
    combatants: Object.fromEntries((layers.combatants ?? []).map((c) => [c.id, c])),
    order: (layers.combatants ?? []).map((c) => c.id),
    areaEffects: layers.areaEffects ?? {},
  };
}

/** A placed object/deployable — the third obstacle carrier, drawn as the neutral slate diamond. */
function object(id: string, placed: boolean): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    pos: placed ? squareCell(1, 1) : null,
    base: {
      maxHp: 20,
      armor: 0,
      evasion: 5,
      edef: 0,
      speed: 0,
      size: 1,
      objectProfile: { cover: "hard", blocksMovement: true },
      allegiance: "npc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A drone — scenery-ish, but a CHARACTER, so it wears a unit's hexagon and is not an object row. */
function drone(id: string): Combatant {
  return {
    id,
    kind: "drone",
    name: id,
    pos: squareCell(3, 3),
    base: { maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, allegiance: "pc" },
    current: { hp: 5, heat: 0 },
    statuses: [],
  };
}

const CLOUD: AreaEffect = {
  id: "area-1",
  origin: squareCell(4, 4),
  shape: "disk",
  size: 2,
  grants: "soft_cover",
  source: "thrower",
  expiry: { kind: "turn", edge: "end", who: "source" },
  appliedTurn: 1,
};

const ids = (state: EncounterState): LegendClassId[] => legendFor(state).map((i) => i.id);

const ALL_WALLS: Record<string, EdgeTerrain> = {
  "0,0|1,0": { blocksMovement: true, blocksSight: true },
  "0,1|1,1": { blocksMovement: true },
  "0,2|1,2": { blocksMovement: true, cover: "soft" },
  "0,3|1,3": { blocksMovement: true, cover: "hard" },
};

describe("the non-tile rows", () => {
  test("LEGEND_CLASS_IDS is the four wall classes, the object and the cloud", () => {
    expect(LEGEND_CLASS_IDS).toEqual([...EDGE_VISUALS.map((v) => `wall-${v}` as const), "object", "area"]);
  });

  test("a board with everything earns every row, in order", () => {
    const state = board({ edges: ALL_WALLS, combatants: [object("crate", true)], areaEffects: { "area-1": CLOUD } });
    expect(ids(state)).toEqual([...LEGEND_CLASS_IDS]);
  });

  test("a board with terrain but no walls, objects or clouds earns no non-tile row", () => {
    expect(ids(board({ terrain: { "0,0": { cover: "hard" }, "1,0": { blocksMovement: true } } }))).toEqual([]);
  });

  test("only the wall classes drawn earn rows, and a cover-only edge draws nothing", () => {
    expect(ids(board({ edges: { "0,0|1,0": { blocksMovement: true, cover: "soft" }, "0,1|1,1": { cover: "hard" } } }))).toEqual(["wall-low-soft"]);
  });

  test("an unplaced object and a drone earn no object row", () => {
    expect(ids(board({ combatants: [object("crate", false), drone("d1")] }))).toEqual([]);
    expect(ids(board({ combatants: [object("crate", true)] }))).toEqual(["object"]);
  });

  test("each row carries its sample: the wall class, the scenery look, the cloud style", () => {
    const rows = legendFor(board({ edges: ALL_WALLS, combatants: [object("crate", true)], areaEffects: { "area-1": CLOUD } }));
    for (const visual of EDGE_VISUALS) expect(rows.find((i) => i.id === `wall-${visual}`)?.swatch).toEqual({ carrier: "edge", visual });
    const obj = rows.find((i) => i.id === "object");
    if (obj?.swatch.carrier !== "object") throw new Error("expected an object swatch");
    expect(obj.swatch.look).toBe(SCENERY_TOKEN_LOOK);
    const area = rows.find((i) => i.id === "area");
    if (area?.swatch.carrier !== "area") throw new Error("expected an area swatch");
    expect(area.swatch.style).toBe(AREA_EFFECT_STYLE);
  });
});

describe("the tiles on this map", () => {
  test("lists only the tiles present, in catalogue order, with chips, counts and the cell to paint; custom sets last", () => {
    const state: EncounterState = {
      ...board({}),
      terrain: {
        "0,0": { tile: "mud" },
        "1,0": { tile: "thick-brush" },
        "2,0": { tile: "thick-brush" },
        "3,0": customTerrainCell({ cover: "hard" }),
      },
    };
    const rows = legendTilesFor(state);
    expect(rows.map((r) => [r.id, r.name, r.chips, r.count])).toEqual([
      ["thick-brush", "Thick brush", ["difficult", "soft cover"], 2],
      ["mud", "Mud", ["difficult"], 1],
      ["custom", "Custom terrain", ["hard cover"], 1],
    ]);
    expect(rows[0]!.cell).toEqual({ tile: "thick-brush" });
    expect(rows[2]!.cell).toEqual(customTerrainCell({ cover: "hard" }));
  });

  test("one custom row per property set, most cells first, and equal sets merge", () => {
    const state = board({
      terrain: {
        "0,0": { cover: "soft" },
        "1,0": { moveCost: 2 },
        "2,0": { moveCost: 2 },
        "5,0": { moveCost: 2 },
        "3,0": { blocksSight: true, cover: "soft" },
        "4,0": { cover: "soft", blocksSight: true },
      },
    });
    const rows = legendTilesFor(state);
    expect(rows.map((r) => [r.chips, r.count])).toEqual([
      [["difficult"], 3],
      [["blocks sight", "soft cover"], 2],
      [["soft cover"], 1],
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

  test("an unpainted board lists no tiles", () => {
    expect(legendTilesFor(board({}))).toEqual([]);
  });
});
