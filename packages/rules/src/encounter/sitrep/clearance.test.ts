/**
 * Zone clearance — the terrain/edge/object read behind the homebrew `clear` sitrep, on small
 * fixture boards. Pure, no server, no dice.
 *
 * The fixtures write `state.terrain`/`state.edges` directly rather than driving
 * `set_terrain`/`apply_terrain_map` through the reducer: these are pure *read* tests,
 * and going through the commands would couple them to the authoring path's own
 * sparsification rules — which is exactly the coupling `terrainObstructs` refuses to
 * assume (it reads flags, not "is there an entry"). One test below pins that
 * refusal by planting an all-default entry the sparsifier would never emit.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  applyEncounter,
  edgeMapKey,
  emptyEncounter,
  squareCell,
  worldFor,
  type Cell,
  type Combatant,
  type EncounterState,
  type SitrepConfig,
  type SitrepZone,
  customTerrainCell,
  type TerrainProperties,
} from "@lancer-vtt/domain";
import { sitrepClearance, zoneClearance } from "./clearance";

type UnitArgs = {
  id: string;
  kind?: Combatant["kind"];
  allegiance?: "pc" | "npc";
  pos: Cell | null;
  size?: number;
  /** Present ⇒ the combatant `contributesToTerrain` (an obstruction, not a body). */
  object?: boolean;
  hp?: number;
};
function unit(args: UnitArgs): Combatant {
  const { id, kind = "mech", allegiance = kind === "mech" || kind === "pilot" ? "pc" : "npc", pos, size = 1, object = false, hp = 10 } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance,
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size, attackBonus: 0,
      ...(object ? { objectProfile: { blocksMovement: true, cover: "hard" as const } } : {}),
    },
    current: { hp, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(cs: Combatant[] = []): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** A 3x3 landing zone at the origin — 9 cells. */
const LZ: SitrepZone = { id: "lz", kind: "clear", rects: [{ x: 0, y: 0, w: 3, h: 3 }] };

/** Plant cell terrain at `(x,y)` using the encounter's own key function. */
function withTerrain(s: EncounterState, at: [number, number], flags: TerrainProperties): EncounterState {
  return { ...s, terrain: { ...s.terrain, [worldFor(s).key(squareCell(at[0], at[1]))]: customTerrainCell(flags) } };
}

/** Plant edge terrain on the shared edge between two cells. */
function withEdge(
  s: EncounterState,
  between: [[number, number], [number, number]],
  flags: EncounterState["edges"][string],
): EncounterState {
  const [a, b] = between;
  const key = edgeMapKey(worldFor(s), squareCell(a[0], a[1]), squareCell(b[0], b[1]));
  return { ...s, edges: { ...s.edges, [key]: flags } };
}

describe("zoneClearance — cell terrain", () => {
  test("a featureless board reads fully clear", () => {
    expect(zoneClearance(arena(), LZ)).toEqual({ zoneId: "lz", total: 9, clear: 9, obstructed: 0, obstructedCells: [] });
  });

  test("overlapping rects count a cell once", () => {
    const zone: SitrepZone = {
      id: "lz",
      kind: "clear",
      rects: [{ x: 0, y: 0, w: 3, h: 3 }, { x: 1, y: 1, w: 3, h: 3 }],
    };
    // 3x3 ∪ 3x3 offset by (1,1) = 9 + 9 − 4 overlapping = 14 distinct cells.
    expect(zoneClearance(arena(), zone).total).toBe(14);
  });

  test("each obstructing flag family blocks a cell on its own", () => {
    const cases: TerrainProperties[] = [
      { blocksMovement: true },
      { blocksMovement: true, blocksFlight: true },
      { blocksSight: true },
      { dangerous: true },
      { cover: "soft" },
      { cover: "hard" },
      { moveCost: 2 },
    ];
    for (const flags of cases) {
      const s = withTerrain(arena(), [1, 1], flags);
      expect(zoneClearance(s, LZ)).toEqual({ zoneId: "lz", total: 9, clear: 8, obstructed: 1, obstructedCells: [{ x: 1, y: 1 }] });
    }
  });

  test("a benign terrain entry is NOT an obstruction — flags are read, not entry presence", () => {
    // `cover: "none"` / `moveCost: 1` are the "no-op" values the sparsifier strips; an
    // unsparsified entry carrying only these is still flat, open ground.
    for (const flags of [{}, { cover: "none" as const }, { moveCost: 1 }] satisfies TerrainProperties[]) {
      const s = withTerrain(arena(), [1, 1], flags);
      expect(zoneClearance(s, LZ).obstructed).toBe(0);
    }
  });

  test("a catalogue tile obstructs by the catalogue's properties; open ground does not", () => {
    const plant = (tile: string) => ({ ...arena(), terrain: { "1,1": { tile } } }) as EncounterState;
    for (const tile of ["dead-growth", "trees", "thick-brush", "mud", "scrub", "deadfall", "giant-trunk", "tangled-roots"]) {
      expect(zoneClearance(plant(tile), LZ).obstructedCells).toEqual([{ x: 1, y: 1 }]);
    }
    expect(zoneClearance(plant("open-ground"), LZ).obstructed).toBe(0);
  });

  test("terrain outside the zone is ignored", () => {
    const s = withTerrain(arena(), [5, 5], { blocksMovement: true });
    expect(zoneClearance(s, LZ).obstructed).toBe(0);
  });
});

describe("zoneClearance — edges", () => {
  test("an INTERIOR wall obstructs BOTH cells it stands between", () => {
    const s = withEdge(arena(), [[0, 0], [1, 0]], { blocksMovement: true });
    expect(zoneClearance(s, LZ)).toEqual({ zoneId: "lz", total: 9, clear: 7, obstructed: 2, obstructedCells: [{ x: 0, y: 0 }, { x: 1, y: 0 }] });
  });

  test("a low wall / fence (cover only, movement-passable) still obstructs", () => {
    const s = withEdge(arena(), [[1, 1], [1, 2]], { cover: "soft" });
    expect(zoneClearance(s, LZ).obstructed).toBe(2);
  });

  test("a PERIMETER wall is deliberately NOT read — a walled-in zone stays clearable", () => {
    // (2,1) is the zone's last column; (3,1) is outside it. A wall on that boundary is
    // the map's edge, not something the rig can be asked to bulldoze away.
    const s = withEdge(arena(), [[2, 1], [3, 1]], { blocksMovement: true });
    expect(zoneClearance(s, LZ)).toEqual({ zoneId: "lz", total: 9, clear: 9, obstructed: 0, obstructedCells: [] });
  });

  test("a benign edge entry is not an obstruction", () => {
    const s = withEdge(arena(), [[0, 0], [1, 0]], { cover: "none" });
    expect(zoneClearance(s, LZ).obstructed).toBe(0);
  });
});

describe("zoneClearance — standing objects", () => {
  test("a live profiled object obstructs every cell of its footprint", () => {
    const boulder = unit({ id: "o1", kind: "object", pos: squareCell(1, 1), size: 2, object: true });
    // Size 2 anchored at (1,1) covers (1,1),(2,1),(1,2),(2,2) — all four inside the LZ.
    expect(zoneClearance(arena([boulder]), LZ)).toEqual({
      zoneId: "lz", total: 9, clear: 5, obstructed: 4,
      obstructedCells: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }],
    });
  });

  test("a DESTROYED object stops obstructing immediately", () => {
    const dead = unit({ id: "o1", kind: "object", pos: squareCell(1, 1), object: true, hp: 0 });
    expect(zoneClearance(arena([dead]), LZ).obstructed).toBe(0);
  });

  test("an object marked Destroyed by status (HP still positive) stops obstructing", () => {
    const base = unit({ id: "o1", kind: "object", pos: squareCell(1, 1), object: true });
    const wrecked: Combatant = { ...base, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] };
    expect(zoneClearance(arena([wrecked]), LZ).obstructed).toBe(0);
  });

  test("CHARACTERS never obstruct — ruling 6's endless waves must not make the zone unclearable", () => {
    const hostiles = [
      unit({ id: "n1", kind: "npc", pos: squareCell(0, 0) }),
      unit({ id: "n2", kind: "npc", pos: squareCell(1, 1) }),
      unit({ id: "m1", kind: "mech", pos: squareCell(2, 2) }),
    ];
    expect(zoneClearance(arena(hostiles), LZ)).toEqual({ zoneId: "lz", total: 9, clear: 9, obstructed: 0, obstructedCells: [] });
  });

  test("an unprofiled `object`-kind combatant does not obstruct (capability, not kind)", () => {
    const inert = unit({ id: "o1", kind: "object", pos: squareCell(1, 1), object: false });
    expect(zoneClearance(arena([inert]), LZ).obstructed).toBe(0);
  });

  test("an unplaced object does not obstruct", () => {
    const shelved = unit({ id: "o1", kind: "object", pos: null, object: true });
    expect(zoneClearance(arena([shelved]), LZ).obstructed).toBe(0);
  });
});

describe("zoneClearance — degenerate geometry", () => {
  test("a zone with no rects reports total 0, never a vacuous 'all clear'", () => {
    expect(zoneClearance(arena(), { id: "lz", kind: "clear", rects: [] })).toEqual({
      zoneId: "lz", total: 0, clear: 0, obstructed: 0, obstructedCells: [],
    });
  });

  test("a hex encounter reports total 0 rather than throwing", () => {
    const hex = emptyEncounter("e", "e", "2d-hex");
    expect(zoneClearance(hex, LZ)).toEqual({ zoneId: "lz", total: 0, clear: 0, obstructed: 0, obstructedCells: [] });
  });
});

describe("sitrepClearance", () => {
  const sitrep = (zones: SitrepZone[]): SitrepConfig => ({ type: "clear", zones, roundLimit: 99 });

  test("sums every clear-kind zone", () => {
    const zones: SitrepZone[] = [
      { id: "a", kind: "clear", rects: [{ x: 0, y: 0, w: 2, h: 2 }] },
      { id: "b", kind: "clear", rects: [{ x: 10, y: 10, w: 3, h: 1 }] },
    ];
    const s = withTerrain(arena(), [0, 0], { blocksMovement: true });
    const c = sitrepClearance(s, sitrep(zones));
    expect(c).toEqual({
      total: 7,
      clear: 6,
      obstructed: 1,
      zones: [
        { zoneId: "a", total: 4, clear: 3, obstructed: 1, obstructedCells: [{ x: 0, y: 0 }] },
        { zoneId: "b", total: 3, clear: 3, obstructed: 0, obstructedCells: [] },
      ],
    });
  });

  test("ignores zones of every other kind", () => {
    const zones: SitrepZone[] = [
      { id: "cz", kind: "control", rects: [{ x: 0, y: 0, w: 5, h: 5 }] },
      { id: "lz", kind: "clear", rects: [{ x: 0, y: 0, w: 2, h: 1 }] },
    ];
    expect(sitrepClearance(arena(), sitrep(zones)).total).toBe(2);
  });

  test("no clear-kind zone at all ⇒ total 0", () => {
    const zones: SitrepZone[] = [{ id: "cz", kind: "control", rects: [{ x: 0, y: 0, w: 5, h: 5 }] }];
    expect(sitrepClearance(arena(), sitrep(zones))).toEqual({ total: 0, clear: 0, obstructed: 0, zones: [] });
  });
});
