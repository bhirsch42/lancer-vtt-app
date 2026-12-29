/**
 * `nearestPlacement` — projects/placetoken-nearest-valid. The domain is the one boundary that can
 * see search ORDER (a CLI test sees only the cell that came out), so the tie-break pin (D4), the
 * radius bound, the null return and the size-parity trap (D7) are pinned here.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { emptyEncounter } from "./migrate";
import { NEAREST_PLACEMENT_DEFAULT_WITHIN, nearestPlacement } from "./nearestPlacement";
import { placementFits } from "./placementFit";
import { applyEncounter } from "./reducer";
import { hexCell, squareCell, type Cell, type Combatant, type EncounterState } from "./types";
import { worldFor } from "./world";
import { customTerrainCell } from "./terrain";

const ACTOR = "gm";

function unit(id: string, size = 1): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function apply(s: EncounterState, cmd: Parameters<typeof applyEncounter>[1]): EncounterState {
  return unwrap(applyEncounter(s, cmd)).state;
}

function square(width = 10, height = 10): EncounterState {
  return apply(emptyEncounter("enc-1", "Nearest", "2d-square"), { type: "resize_grid", actorId: ACTOR, width, height });
}

function add(s: EncounterState, c: Combatant, at?: Cell): EncounterState {
  s = apply(s, { type: "add_combatant", actorId: ACTOR, combatant: c });
  return at ? apply(s, { type: "place_token", actorId: ACTOR, combatantId: c.id, to: at }) : s;
}

function solid(s: EncounterState, cells: Cell[]): EncounterState {
  for (const cell of cells) s = apply(s, { type: "set_terrain", actorId: ACTOR, cell, terrain: customTerrainCell({ blocksMovement: true }) });
  return s;
}

/** Place `ids` one after another, each `--nearest` the same requested cell; return the landing keys. */
function cluster(s: EncounterState, ids: string[], opts: { at: Cell; size?: number }): string[] {
  const { at, size = 1 } = opts;
  const world = worldFor(s);
  const out: string[] = [];
  for (const id of ids) {
    s = add(s, unit(id, size));
    const hit = nearestPlacement(s, { mover: id, size, anchor: at, within: NEAREST_PLACEMENT_DEFAULT_WITHIN });
    if (!hit) throw new Error(`no fit for ${id}`);
    s = apply(s, { type: "place_token", actorId: ACTOR, combatantId: id, to: hit.anchor });
    out.push(world.key(hit.anchor));
  }
  return out;
}

const key = (s: EncounterState, c: Cell | undefined) => (c ? worldFor(s).key(c) : null);

describe("nearestPlacement — square, Size 1", () => {
  test("a requested cell that fits is returned as-is at distance 0", () => {
    const s = add(square(), unit("a"));
    const hit = nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(4, 4), within: 3 });
    expect(hit).toEqual({ anchor: squareCell(4, 4), distance: 0 });
  });

  // D4: the tie-break is BFS insertion order = square DIRECTIONS order (E, SE, S, SW, W, …).
  // A reordering of DIRECTIONS reshapes every cluster; this is the test that goes red.
  test("five tokens placed on one tile cluster in DIRECTIONS order (the tie-break pin)", () => {
    expect(cluster(square(), ["a", "b", "c", "d", "e"], { at: squareCell(4, 4) })).toEqual(["4,4", "5,4", "5,5", "4,5", "3,5"]);
  });

  test("the returned anchor is grid-tagged, so it round-trips as a place_token target", () => {
    const s = add(add(square(), unit("a"), squareCell(4, 4)), unit("b"));
    expect(nearestPlacement(s, { mover: "b", size: 1, anchor: squareCell(4, 4), within: 3 })?.anchor).toEqual(squareCell(5, 4));
  });

  test("the mover never blocks itself: re-requesting its own cell is distance 0", () => {
    const s = add(square(), unit("a"), squareCell(4, 4));
    expect(nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(4, 4), within: 3 })?.distance).toBe(0);
  });

  test("walls fail candidates but never stop enumeration: ring 1 all solid lands on ring 2", () => {
    const ring1 = [3, 4, 5].flatMap((x) => [3, 4, 5].map((y) => squareCell(x, y)));
    const s = add(solid(square(), ring1), unit("a"));
    const hit = nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(4, 4), within: 3 });
    // First ring-2 cell in BFS order: expanded from ring 1's first cell (5,4), direction E.
    expect(hit).toEqual({ anchor: squareCell(6, 4), distance: 2 });
  });

  test("no fit within the radius returns null (the caller fails loudly)", () => {
    const ring1 = [3, 4, 5].flatMap((x) => [3, 4, 5].map((y) => squareCell(x, y)));
    const s = add(solid(square(), ring1), unit("a"));
    expect(nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(4, 4), within: 1 })).toBeNull();
    expect(nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(4, 4), within: 0 })).toBeNull();
    // The bound is inclusive: `within: 2` searches ring 2.
    expect(nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(4, 4), within: 2 })?.distance).toBe(2);
  });

  test("an off-map request finds the nearest on-map cell", () => {
    const s = add(square(), unit("a"));
    expect(nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(-1, -1), within: 3 })).toEqual({ anchor: squareCell(0, 0), distance: 1 });
  });

  test("a huge radius is clamped to the map, so a full board returns null rather than searching forever", () => {
    const all = [0, 1, 2].flatMap((x) => [0, 1, 2].map((y) => squareCell(x, y)));
    const s = add(solid(square(3, 3), all), unit("a"));
    expect(nearestPlacement(s, { mover: "a", size: 1, anchor: squareCell(1, 1), within: 1e9 })).toBeNull();
  });
});

// D7: an ODD size anchors on the footprint's centre, an EVEN size on its min-corner. The same
// request and the same blocker give different landings and distances for Size 2 vs Size 3.
describe("nearestPlacement — footprint parity (D7)", () => {
  const board = () => add(square(), unit("blocker"), squareCell(4, 4));

  test("Size 2 (min-corner anchor) lands one ring out, east", () => {
    const s = add(board(), unit("big", 2));
    const hit = nearestPlacement(s, { mover: "big", size: 2, anchor: squareCell(4, 4), within: 3 });
    expect(hit).toEqual({ anchor: squareCell(5, 4), distance: 1 });
  });

  test("Size 3 (centre anchor) needs two rings: every ring-1 anchor's 3x3 still covers the blocker", () => {
    const s = add(board(), unit("big", 3));
    const hit = nearestPlacement(s, { mover: "big", size: 3, anchor: squareCell(4, 4), within: 3 });
    expect(hit).toEqual({ anchor: squareCell(6, 4), distance: 2 });
  });

  test("a blocker SE of the request: Size 1 stays put, Size 2's min-corner footprint reaches it", () => {
    const base = add(square(), unit("blocker"), squareCell(5, 5));
    const small = add(base, unit("small"));
    expect(nearestPlacement(small, { mover: "small", size: 1, anchor: squareCell(4, 4), within: 3 })?.distance).toBe(0);
    const big = add(base, unit("big", 2));
    expect(nearestPlacement(big, { mover: "big", size: 2, anchor: squareCell(4, 4), within: 3 })).toEqual({ anchor: squareCell(3, 5), distance: 1 });
  });

  test("Size 2 units cluster without overlapping", () => {
    expect(cluster(square(), ["a", "b", "c"], { at: squareCell(4, 4), size: 2 })).toEqual(["4,4", "6,4", "6,6"]);
  });
});

describe("nearestPlacement — hex", () => {
  test("four tokens on one hex cluster in hex DIRECTIONS order", () => {
    const s = emptyEncounter("enc-h", "Nearest hex", "2d-hex");
    const keys = cluster(s, ["a", "b", "c", "d"], { at: hexCell(0, 0) });
    const w = worldFor(s);
    expect(keys).toEqual([hexCell(0, 0), hexCell(1, 0), hexCell(1, -1), hexCell(0, -1)].map((c) => w.key(c)));
  });
});

// The oracle: brute force over every anchor on the map. The search must return a fitting anchor
// at `world.distance` from the request, and no anchor strictly nearer may fit — on both grids,
// every core size, from a cluttered board.
describe("nearestPlacement — agrees with world.distance (D3)", () => {
  const boards: Array<[string, () => EncounterState, Cell[]]> = [
    ["square", () => square(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((x) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((y) => squareCell(x, y)))],
    ["hex", () => emptyEncounter("enc-h", "hex", "2d-hex"), (() => {
      const out: Cell[] = [];
      for (let q = -8; q <= 8; q++) for (let r = -8; r <= 8; r++) out.push(hexCell(q, r));
      return out;
    })()],
  ];
  for (const [name, make, cells] of boards) {
    for (const size of [1, 2, 3]) {
      test(`${name}, Size ${size}`, () => {
        const origin = name === "square" ? squareCell(4, 4) : hexCell(0, 0);
        let s = make();
        s = add(s, unit("p", 1), name === "square" ? squareCell(4, 4) : hexCell(0, 0));
        s = add(s, unit("q", 2), name === "square" ? squareCell(6, 3) : hexCell(2, -1));
        s = solid(s, name === "square" ? [squareCell(3, 5), squareCell(2, 4)] : [hexCell(-1, 1), hexCell(-2, 0)]);
        s = add(s, unit("m", size));
        const w = worldFor(s);
        const hit = nearestPlacement(s, { mover: "m", size, anchor: origin, within: 5 });
        expect(hit).not.toBeNull();
        expect(placementFits(s, { mover: "m", size, anchor: hit!.anchor })).toBe(true);
        expect(hit!.distance).toBe(w.distance(origin, hit!.anchor));
        const nearer = cells.filter((c) => w.distance(origin, c) < hit!.distance && placementFits(s, { mover: "m", size, anchor: c }));
        expect(nearer.map((c) => key(s, c))).toEqual([]);
      });
    }
  }
});
