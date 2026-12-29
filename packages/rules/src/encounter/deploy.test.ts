/**
 * Deploy placement legality tests — {@link checkDeployPlacement} (the adjacent-free-cell gate
 * shared by `deploy_drone`/`deploy_mine`, mirroring `pilotBridge.test.ts`'s
 * `checkDismountLegality` coverage) and {@link checkMineAdjacency} (the mine-only "not adjacent to
 * another mine" rule).
 *
 * Also {@link legalDirectedDeployCells} (the shared legal-cell enumeration the browser wash and
 * {@link checkDirectedDeployPlacement} both read) and its lookahead filter. Covers both grids: hex
 * (6-neighbour) and square (8-neighbour) — a hardcoded-offset bug would only show on one.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, hexCell, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { checkDeployPlacement, checkDirectedDeployPlacement, checkMineAdjacency, legalDirectedDeployCells } from "./deploy";
import { spawnMine } from "./spawn";
import { unwrap } from "@lancer-vtt/shared";

function combatant(args: { id: string; pos: Combatant["pos"]; size?: number }): Combatant {
  const { id, pos, size = 1 } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size},
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function mine(id: string, pos: Combatant["pos"]): Combatant {
  const spawned = unwrap(spawnMine({ combatantId: id, name: id, burstRadius: 1, damage: 5, damageType: "kinetic" }));
  return { ...spawned, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  const combatants = Object.fromEntries(cs.map((c) => [c.id, c]));
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

function squareArena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "SquareArena", "2d-square");
  const combatants = Object.fromEntries(cs.map((c) => [c.id, c]));
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

/**
 * Canonical geometry key for a cell — `legalDirectedDeployCells` returns the untagged
 * `Space<P>` coordinate (`{q,r,s}`/`{x,y}`, no `grid` tag: geometry cells are tag-free at
 * runtime, see `world.ts`'s `asWorldCell` doc), so comparisons here key on the numeric
 * fields only, not the tagged-`Cell` shape the test's own hand-derived literals carry.
 */
function cellKey(c: Cell): string {
  return "q" in c ? `${c.q},${c.r},${c.s}` : `${c.x},${c.y}`;
}

/** Order-independent cell-set comparison. */
function cellKeys(cells: Cell[]): string[] {
  return cells.map(cellKey).sort();
}

const ORIGIN = hexCell(0, 0, 0);
const ADJACENT = hexCell(1, 0, -1); // distance 1 from ORIGIN
const ADJACENT_2 = hexCell(0, 1, -1); // a different distance-1 cell from ORIGIN
const FAR = hexCell(3, 0, -3); // distance 3

describe("checkDeployPlacement", () => {
  test("rejects an unknown deployer", () => {
    const v = checkDeployPlacement({ state: arena(combatant({ id: "d", pos: ORIGIN })), deployerId: "ghost", at: ADJACENT, size: 0.5 });
    expect(v.ok).toBe(false);
  });

  test("rejects an unplaced deployer", () => {
    const v = checkDeployPlacement({ state: arena(combatant({ id: "d", pos: null })), deployerId: "d", at: ADJACENT, size: 0.5 });
    expect(v.ok).toBe(false);
  });

  test("rejects a non-adjacent target cell", () => {
    const v = checkDeployPlacement({ state: arena(combatant({ id: "d", pos: ORIGIN })), deployerId: "d", at: FAR, size: 0.5 });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("adjacent");
  });

  test("accepts an adjacent free cell", () => {
    const v = checkDeployPlacement({ state: arena(combatant({ id: "d", pos: ORIGIN })), deployerId: "d", at: ADJACENT, size: 0.5 });
    expect(v.ok).toBe(true);
  });

  test("rejects an adjacent cell already occupied by another combatant", () => {
    const s = arena(combatant({ id: "d", pos: ORIGIN }), combatant({ id: "blocker", pos: ADJACENT }));
    const v = checkDeployPlacement({ state: s, deployerId: "d", at: ADJACENT, size: 0.5 });
    expect(v.ok).toBe(false);
  });

  test("a Size-1 mine footprint at an adjacent free cell is legal", () => {
    const v = checkDeployPlacement({ state: arena(combatant({ id: "d", pos: ORIGIN })), deployerId: "d", at: ADJACENT, size: 1 });
    expect(v.ok).toBe(true);
  });
});

describe("checkMineAdjacency", () => {
  test("accepts a cell not adjacent to any placed mine", () => {
    const s = arena(mine("mine1", FAR));
    expect(checkMineAdjacency(s, ORIGIN).ok).toBe(true);
  });

  test("rejects a cell adjacent to an existing mine", () => {
    const s = arena(mine("mine1", ORIGIN));
    const v = checkMineAdjacency(s, ADJACENT);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("mine");
  });

  test("rejects the mine's own cell too (distance 0)", () => {
    const s = arena(mine("mine1", ORIGIN));
    expect(checkMineAdjacency(s, ORIGIN).ok).toBe(false);
  });

  test("ignores a non-mine combatant at the target cell's neighbor", () => {
    const s = arena(combatant({ id: "notAMine", pos: ORIGIN }));
    expect(checkMineAdjacency(s, ADJACENT).ok).toBe(true);
  });

  test("a cell adjacent to a DIFFERENT mine (not the same one) still rejects", () => {
    const s = arena(mine("mine1", ORIGIN), mine("mine2", hexCell(3, 0, -3)));
    expect(checkMineAdjacency(s, ADJACENT).ok).toBe(false); // adjacent to mine1
    expect(checkMineAdjacency(s, ADJACENT_2).ok).toBe(false); // also adjacent to mine1
  });
});

// ── legalDirectedDeployCells / checkDirectedDeployPlacement ──────────────────────────────────

// A THIRD hex cell adjacent to ORIGIN but NOT adjacent to ADJACENT — hand-derived from the
// hex direction vectors (`packages/space/src/coord.ts` DIRECTIONS, counter-clockwise from
// "east"): ADJACENT = D0 = (1,0,-1). D0's own two hex-neighbours that are ALSO adjacent to
// ORIGIN are D1=(1,-1,0) and D5=(0,1,-1) (the cells flanking D0 in the ring around ORIGIN) —
// so D2/D3/D4 are adjacent to ORIGIN but NOT adjacent to ADJACENT. Pick D2.
const ADJACENT_NOT_TO_FIRST = hexCell(0, -1, 1); // D2 — distance 1 from ORIGIN, distance 2 from ADJACENT

describe("legalDirectedDeployCells / checkDirectedDeployPlacement — hex (2d-hex, 6-neighbour)", () => {
  describe("the three RAW violations, rejected independently", () => {
    test("an occupied cell is rejected regardless of adjacency", () => {
      const s = arena(combatant({ id: "d", pos: ORIGIN }), combatant({ id: "blocker", pos: ADJACENT }));
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [ADJACENT], size: 1 });
      expect(v.ok).toBe(false);
    });

    test("a cell not adjacent to the deployer is rejected regardless of occupancy", () => {
      const s = arena(combatant({ id: "d", pos: ORIGIN }));
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [FAR], size: 1 });
      expect(v.ok).toBe(false);
    });

    test("a second cell adjacent to the deployer but NOT adjacent to the first pick is rejected", () => {
      const s = arena(combatant({ id: "d", pos: ORIGIN }));
      // Both cells are individually free and adjacent to the deployer — isolating the
      // pairwise "adjacent to each other" violation from the other two constraints.
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [ADJACENT, ADJACENT_NOT_TO_FIRST], size: 1 });
      expect(v.ok).toBe(false);
    });

    test("two mutually-adjacent free cells, both adjacent to the deployer, are accepted", () => {
      const s = arena(combatant({ id: "d", pos: ORIGIN }));
      // D0 and D5 are ring-adjacent (hand-derived above).
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [ADJACENT, hexCell(0, 1, -1)], size: 1 });
      expect(v.ok).toBe(true);
    });
  });

  test("hand-derived pick-1 enumeration (no picks yet, 1-pick deploy — no lookahead): all 6 hex neighbours, free board", () => {
    const s = arena(combatant({ id: "d", pos: ORIGIN }));
    const got = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 0 });
    // Hand-derived directly from the DIRECTIONS table, NOT via world.neighbors.
    const expected = [
      hexCell(1, 0, -1),
      hexCell(1, -1, 0),
      hexCell(0, -1, 1),
      hexCell(-1, 0, 1),
      hexCell(-1, 1, 0),
      hexCell(0, 1, -1),
    ];
    expect(cellKeys(got)).toEqual(cellKeys(expected));
  });

  test("hand-derived pick-2 enumeration (pick 1 = D0): exactly the two ring-neighbours shared with the deployer", () => {
    const s = arena(combatant({ id: "d", pos: ORIGIN }));
    const got = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [hexCell(1, 0, -1)], remaining: 0 });
    // D1=(1,-1,0) and D5=(0,1,-1) are the only two of D0's hex-neighbours that are ALSO
    // adjacent to ORIGIN — hand-derived from the DIRECTIONS table (D0+D2==D1, D0+D4==D5).
    const expected = [hexCell(1, -1, 0), hexCell(0, 1, -1)];
    expect(cellKeys(got)).toEqual(cellKeys(expected));
  });

  test("mutual consistency: every pick-1 cell (2-pick deploy) passes the wall paired with a real continuation; omitted cells fail", () => {
    const s = arena(combatant({ id: "d", pos: ORIGIN }));
    const pick1 = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 1 });
    expect(pick1.length).toBeGreaterThan(0);
    for (const c of pick1) {
      const continuation = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [c], remaining: 0 });
      expect(continuation.length).toBeGreaterThan(0); // the D6 filter's own guarantee
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [c, continuation[0]!], size: 1 });
      expect(v.ok).toBe(true);
    }
    // Sampled omitted cells: FAR (not adjacent at all) and an occupied adjacent cell.
    const blocked = arena(combatant({ id: "d", pos: ORIGIN }), combatant({ id: "blocker", pos: ADJACENT }));
    expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [FAR, ADJACENT], size: 1 }).ok).toBe(false);
    expect(checkDirectedDeployPlacement({ state: blocked, deployerId: "d", cells: [ADJACENT, ADJACENT_NOT_TO_FIRST], size: 1 }).ok).toBe(false);
  });

  test("mutual consistency: every pick-2 cell passes the wall; a sampled omitted (non-mutually-adjacent) cell fails", () => {
    const s = arena(combatant({ id: "d", pos: ORIGIN }));
    const placed = [ADJACENT];
    const pick2 = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed, remaining: 0 });
    expect(pick2.length).toBeGreaterThan(0);
    for (const c of pick2) {
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [...placed, c], size: 1 });
      expect(v.ok).toBe(true);
    }
    // Omitted: adjacent to the deployer but not to the first pick.
    const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [...placed, ADJACENT_NOT_TO_FIRST], size: 1 });
    expect(v.ok).toBe(false);
  });
});

describe("legalDirectedDeployCells / checkDirectedDeployPlacement — square (2d-square, 8-neighbour)", () => {
  const CASTER = squareCell(5, 5);
  const EAST = squareCell(6, 5); // distance 1 from CASTER
  const WEST = squareCell(4, 5); // distance 1 from CASTER, distance 2 from EAST
  const SQ_FAR = squareCell(9, 5); // distance 4 from CASTER

  describe("the three RAW violations, rejected independently", () => {
    test("an occupied cell is rejected regardless of adjacency", () => {
      const s = squareArena(combatant({ id: "d", pos: CASTER }), combatant({ id: "blocker", pos: EAST }));
      expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [EAST], size: 1 }).ok).toBe(false);
    });

    test("a cell not adjacent to the deployer is rejected regardless of occupancy", () => {
      const s = squareArena(combatant({ id: "d", pos: CASTER }));
      expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [SQ_FAR], size: 1 }).ok).toBe(false);
    });

    test("a second cell adjacent to the deployer but NOT adjacent to the first pick is rejected", () => {
      const s = squareArena(combatant({ id: "d", pos: CASTER }));
      expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [EAST, WEST], size: 1 }).ok).toBe(false);
    });

    test("two mutually-adjacent free cells (a diagonal pair), both adjacent to the deployer, are accepted", () => {
      const s = squareArena(combatant({ id: "d", pos: CASTER }));
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [EAST, squareCell(6, 6)], size: 1 });
      expect(v.ok).toBe(true);
    });
  });

  test("hand-derived pick-1 enumeration (no picks yet, no lookahead): all 8 square neighbours, free board", () => {
    const s = squareArena(combatant({ id: "d", pos: CASTER }));
    const got = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 0 });
    // Hand-derived directly from the DIRECTIONS table (`packages/space/src/square.ts:59-68`),
    // NOT via world.neighbors.
    const expected = [
      squareCell(6, 5),
      squareCell(6, 6),
      squareCell(5, 6),
      squareCell(4, 6),
      squareCell(4, 5),
      squareCell(4, 4),
      squareCell(5, 4),
      squareCell(6, 4),
    ];
    expect(cellKeys(got)).toEqual(cellKeys(expected));
  });

  test("hand-derived pick-2 enumeration (pick 1 = EAST): the 4 cells shared between EAST's and the deployer's neighbour sets", () => {
    const s = squareArena(combatant({ id: "d", pos: CASTER }));
    const got = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [EAST], remaining: 0 });
    // EAST=(6,5)'s 8 neighbours are (7,5)(7,6)(6,6)(5,6)(5,5=deployer)(5,4)(6,4)(7,4); the
    // deployer's neighbours are the 8 listed in the pick-1 test above. Intersecting (and
    // dropping the deployer's own cell) leaves exactly these four.
    const expected = [squareCell(6, 6), squareCell(5, 6), squareCell(5, 4), squareCell(6, 4)];
    expect(cellKeys(got)).toEqual(cellKeys(expected));
  });

  test("mutual consistency: every pick-1 cell (2-pick deploy) passes the wall paired with a real continuation; omitted cells fail", () => {
    const s = squareArena(combatant({ id: "d", pos: CASTER }));
    const pick1 = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 1 });
    expect(pick1.length).toBeGreaterThan(0);
    for (const c of pick1) {
      const continuation = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [c], remaining: 0 });
      expect(continuation.length).toBeGreaterThan(0);
      const v = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [c, continuation[0]!], size: 1 });
      expect(v.ok).toBe(true);
    }
    expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [SQ_FAR, EAST], size: 1 }).ok).toBe(false);
    expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [EAST, WEST], size: 1 }).ok).toBe(false);
  });

  test("mutual consistency: every pick-2 cell passes the wall; a sampled omitted (non-mutually-adjacent) cell fails", () => {
    const s = squareArena(combatant({ id: "d", pos: CASTER }));
    const placed = [EAST];
    const pick2 = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed, remaining: 0 });
    expect(pick2.length).toBeGreaterThan(0);
    for (const c of pick2) {
      expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [...placed, c], size: 1 }).ok).toBe(true);
    }
    expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [...placed, WEST], size: 1 }).ok).toBe(false);
  });
});

// ── mine-adjacency wall in the shared enumeration ──────────────────────────────────────────
//
// The load-bearing claim: `legalDirectedDeployCells`'s `mine` flag is the ONE derivation the
// (future) browser wash and `checkDirectedDeployPlacement`'s gate-membership check both read, so
// they can never independently disagree about which cells a mine may land on. These tests prove
// TWO things independently: (1) the mine-aware enumeration itself, against a hand-derived
// expected set (never against a second call to the derivation under test); (2) that a
// mine-adjacent cell REJECTED by the composite gate (`checkDirectedDeployPlacement` +
// `checkMineAdjacency`, exactly what `encounterRoom.ts`'s room gate rings) is the SAME cell the
// enumeration excludes, and a cell the enumeration includes is one the composite gate accepts —
// with an explicit "without the flag this would diverge" cross-check proving the assertion can
// actually fail (non-tautology).
describe("legalDirectedDeployCells — mine-adjacency wall (deployable-mine-affordances D6)", () => {
  // A mine two cells east of ORIGIN along the D0 direction. Hand-derived (hex cube-coordinate
  // Chebyshev distance, `max(|dq|,|dr|,|ds|)`) against each of ORIGIN's 6 neighbours: only D0
  // (=ADJACENT) sits at distance 1 from this mine — D1/D5 are distance 2, D2/D3/D4 distance 3.
  // So this isolates a SINGLE excluded neighbour, making the expected set unambiguous.
  const MINE_CELL = hexCell(2, 0, -2);

  test("hand-derived: the mine-aware set is exactly ORIGIN's 6 neighbours minus the one adjacent to the mine", () => {
    const s = arena(combatant({ id: "d", pos: ORIGIN }), mine("mine1", MINE_CELL));
    const got = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 0, mine: true });
    const expected = [
      hexCell(1, -1, 0), // D1
      hexCell(0, -1, 1), // D2
      hexCell(-1, 0, 1), // D3
      hexCell(-1, 1, 0), // D4
      hexCell(0, 1, -1), // D5
      // D0 (ADJACENT) deliberately excluded — it's the one within distance 1 of MINE_CELL.
    ];
    expect(cellKeys(got)).toEqual(cellKeys(expected));

    // The divergence this wall exists to prevent: WITHOUT `mine: true`, the SAME state's generic
    // (Jericho-shape) enumeration still offers D0 — a wash painted off that call would lie.
    const withoutFlag = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 0 });
    expect(cellKeys(withoutFlag)).toContain(cellKey(ADJACENT));
  });

  test("gate/enumeration agreement: a cell the composite gate rejects is absent from the mine-aware set, and vice versa", () => {
    const s = arena(combatant({ id: "d", pos: ORIGIN }), mine("mine1", MINE_CELL));
    const legal = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 0, mine: true });
    const legalKeys = new Set(cellKeys(legal));

    // The composite gate a mine deploy actually runs at the room (`encounterRoom.ts`): the
    // generic wall PLUS the explicit mine-only wall, exactly as they're rung there — never a
    // single call to `legalDirectedDeployCells` itself, so this is a genuinely independent path.
    function mineGateAccepts(at: Cell): boolean {
      const placement = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [at], size: 1 });
      if (!placement.ok) return false;
      return checkMineAdjacency(s, at).ok;
    }

    // ADJACENT (D0) is excluded from the enumeration — the gate must reject it too.
    expect(legalKeys.has(cellKey(ADJACENT))).toBe(false);
    expect(mineGateAccepts(ADJACENT)).toBe(false);

    // D1 is included in the enumeration — the gate must accept it too.
    const d1 = hexCell(1, -1, 0);
    expect(legalKeys.has(cellKey(d1))).toBe(true);
    expect(mineGateAccepts(d1)).toBe(true);

    // Non-tautology anchor: the generic-only gate (no mine-adjacency check at all) ACCEPTS
    // ADJACENT — proving the mine-only wall, not the generic one, is what's rejecting it above,
    // and that this assertion can fail if the wiring regresses.
    const genericOnly = checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [ADJACENT], size: 1 });
    expect(genericOnly.ok).toBe(true);
  });
});

describe("legalDirectedDeployCells — D6 lookahead filter", () => {
  test("hex: a cell whose only shared-with-deployer neighbours are both blocked is excluded as pick 1 (remaining=1), but IS offered when it's the only pick (remaining=0)", () => {
    // ORIGIN's D0 neighbour's only two ring-adjacent-to-ORIGIN cells are D1 and D5 (hand-
    // derived above). Block BOTH so D0 itself stays free but has zero legal continuation.
    const s = arena(
      combatant({ id: "d", pos: ORIGIN }),
      combatant({ id: "blockD1", pos: hexCell(1, -1, 0) }),
      combatant({ id: "blockD5", pos: hexCell(0, 1, -1) }),
    );
    const d0 = hexCell(1, 0, -1);

    const withLookahead = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 1 });
    expect(cellKeys(withLookahead)).not.toContain(cellKey(d0));

    const withoutLookahead = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 0 });
    expect(cellKeys(withoutLookahead)).toContain(cellKey(d0));
  });

  test("square: a cell whose entire shared-with-deployer neighbourhood is blocked is excluded as pick 1 (remaining=1), but IS offered when it's the only pick (remaining=0)", () => {
    const caster = squareCell(5, 5);
    const east = squareCell(6, 5);
    // EAST's 4 cells shared with the deployer's own neighbour set (hand-derived above):
    // (6,6),(5,6),(5,4),(6,4). Block all four; EAST itself stays free.
    const s = squareArena(
      combatant({ id: "d", pos: caster }),
      combatant({ id: "b1", pos: squareCell(6, 6) }),
      combatant({ id: "b2", pos: squareCell(5, 6) }),
      combatant({ id: "b3", pos: squareCell(5, 4) }),
      combatant({ id: "b4", pos: squareCell(6, 4) }),
    );

    const withLookahead = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 1 });
    expect(cellKeys(withLookahead)).not.toContain(cellKey(east));

    const withoutLookahead = legalDirectedDeployCells({ state: s, deployerId: "d", size: 1, placed: [], remaining: 0 });
    expect(cellKeys(withoutLookahead)).toContain(cellKey(east));
  });
});

// ── legalSensorsDeployCells — the DRONE tag's "free, valid space within Sensors and line of sight" (ll1-drones D1) ──

describe("legalSensorsDeployCells — placement: \"sensors\" (ll1-drones 2.1)", () => {
  // Centered on (8,8) so every probe within 5 stays on the default board.
  const at = (dx: number, dy: number) => squareCell(8 + dx, 8 + dy);
  const DEPLOYER = at(0, 0);
  const sensored = (sensors: number): Combatant => {
    const c = combatant({ id: "d", pos: DEPLOYER });
    return { ...c, base: { ...c.base, sensors } };
  };
  /** A three-cell sight-blocking wall at x = 2, spanning y = -1..1. */
  const wall = (): Combatant[] =>
    [-1, 0, 1].map((y) => ({
      ...combatant({ id: `wall${y}`, pos: at(2, y) }),
      kind: "object" as const,
      base: { ...combatant({ id: "w", pos: null }).base, allegiance: "npc" as const, objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" as const } },
    }));
  const sensorsArgs = (state: EncounterState) => ({ state, deployerId: "d", size: 0.5, placed: [] as Cell[], remaining: 0, placement: "sensors" as const });
  const check = (state: EncounterState, at: Cell) => checkDirectedDeployPlacement({ state, deployerId: "d", cells: [at], size: 0.5, placement: "sensors" });

  test("a free cell in Sensors and line of sight is legal, well past adjacency", () => {
    const s = squareArena(sensored(5));
    expect(check(s, at(4, 0)).ok).toBe(true);
    // The adjacency wall would refuse it — the sensors branch is what admits it.
    expect(checkDirectedDeployPlacement({ state: s, deployerId: "d", cells: [at(4, 0)], size: 0.5 }).ok).toBe(false);
  });

  test("a cell outside Sensors is rejected", () => {
    const s = squareArena(sensored(5));
    expect(check(s, at(5, 0)).ok).toBe(true);
    const v = check(s, at(6, 0));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("within Sensors");
  });

  test("a cell behind a sight-blocking wall is rejected; the same distance in the open is legal", () => {
    const s = squareArena(sensored(5), ...wall());
    expect(check(s, at(4, 0)).ok).toBe(false);
    expect(check(s, at(-4, 0)).ok).toBe(true);
  });

  test("an occupied cell is rejected", () => {
    const s = squareArena(sensored(5), combatant({ id: "blocker", pos: at(3, 0) }));
    expect(check(s, at(3, 0)).ok).toBe(false);
  });

  test("the deployer's own cell is never offered", () => {
    const s = squareArena(sensored(5));
    expect(cellKeys(legalDirectedDeployCells(sensorsArgs(s)))).not.toContain(cellKey(DEPLOYER));
  });

  test("a deployer with no Sensors has nowhere to deploy", () => {
    const s = squareArena(combatant({ id: "d", pos: DEPLOYER }));
    expect(legalDirectedDeployCells(sensorsArgs(s))).toEqual([]);
  });

  test("the wash equals the wall: every offered cell passes the check, every refused cell in range fails it", () => {
    const s = squareArena(sensored(3), ...wall(), combatant({ id: "blocker", pos: at(-2, 0) }));
    const offered = new Set(cellKeys(legalDirectedDeployCells(sensorsArgs(s))));
    expect(offered.size).toBeGreaterThan(0);
    let refused = 0;
    for (let x = -5; x <= 5; x++) {
      for (let y = -5; y <= 5; y++) {
        const at = squareCell(x, y);
        const ok = check(s, at).ok;
        expect(ok).toBe(offered.has(cellKey(at)));
        if (!ok) refused++;
      }
    }
    expect(refused).toBeGreaterThan(0);
  });
});
