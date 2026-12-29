/**
 * Unit tests for {@link dragRecomputer} — the pure
 * `(state, event) → steps` half of the drag. These pin the recomputer's geometry
 * (mirror → clamp → adjacency-restore → honest end) in isolation (no room, no
 * sockets); `backend/src/encounterRoom.test.ts` exercises the full applyMove chain
 * + undo/redo end-to-end.
 */
import { describe, expect, test } from "bun:test";
import {
  applyResolved,
  emptyEncounter,
  hasStatus,
  setCellTerrain,
  squareCell,
  IMMOBILIZED_STATUS,
  type Cell,
  type Combatant,
  type EncounterState,
  type ResolvedStep,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { squareSpace, type Space } from "@lancer-vtt/space";
import { dragRecomputer } from "./dragRecompute";
import { grappleDominanceSyncRecomputer, grappleRecomputer } from "./spatialRecompute";
import { GRAPPLED_STATUS, GRAPPLE_DOMINANCE_STATUS } from "./grapple";

// Bind squareSpace to author terrain directly (production threads the space via
// the reducer's worldFor) — the same pattern spatialAnswerer.test.ts uses for hex.
const SS = squareSpace as unknown as Space<Cell>;

/** A placed combatant on the square grid, optionally carrying grapple-related markers. */
function unit(args: {
  id: string;
  size?: number;
  x: number;
  y: number;
  /** A `Grappled` marker partner-stamped at `grappledWith`. */
  grappledWith?: string;
  /** A `Grapple Dominance` marker partner-stamped at `dominantOver` (a same-Size contest win). */
  dominantOver?: string;
  /** A partner-provenance `Immobilized` marker stamped at `immobilizedBy`. */
  immobilizedBy?: string;
  stunned?: boolean;
}): Combatant {
  const { id, size = 1, x, y, grappledWith, dominantOver, immobilizedBy, stunned = false } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size},
    current: { hp: 10, heat: 0 },
    statuses: [
      ...(grappledWith !== undefined ? [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" } as const, partner: grappledWith }] : []),
      ...(dominantOver !== undefined ? [{ name: GRAPPLE_DOMINANCE_STATUS, expiry: { kind: "until_removed" } as const, partner: dominantOver }] : []),
      ...(immobilizedBy !== undefined ? [{ name: IMMOBILIZED_STATUS, expiry: { kind: "until_removed" } as const, partner: immobilizedBy }] : []),
      ...(stunned ? [{ name: "Stunned", expiry: { kind: "until_removed" } as const }] : []),
    ],
    pos: squareCell(x, y),
  };
}

/** A 2d-square encounter seeded with the given combatants. */
function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  const combatants: Record<string, Combatant> = {};
  for (const c of cs) combatants[c.id] = c;
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

/** Stamp a solid (`blocksMovement`) wall onto `(x, y)`. */
function withWall(state: EncounterState, x: number, y: number): EncounterState {
  return { ...state, terrain: setCellTerrain({ space: SS, terrain: state.terrain, cell: squareCell(x, y), entry: customTerrainCell({ blocksMovement: true }) }) };
}

describe("dragRecomputer — the grapple drag (grapple-drag-movement Phase 3, decisions/0068)", () => {
  test("open-ground drag mirrors exactly — the from→to offset is preserved", () => {
    // atk (Size 2, dominant by raw Size — strictly larger, no contest needed) moves
    // from (0,0) to (5,0). def (Size 1) sits at (2,0), footprint-adjacent to atk's
    // PRE-move block ((0,0)-(1,1)) at distance 1.
    const atk = unit({ id: "atk", size: 2, x: 5, y: 0, grappledWith: "def" });
    const def = unit({ id: "def", size: 1, x: 2, y: 0, grappledWith: "atk" });
    const state = arena(atk, def);
    const steps = dragRecomputer.recompute({ state, moved: "atk", from: squareCell(0, 0) });
    // The mirror is exact: def is displaced by the SAME (+5,0) vector atk just moved.
    expect(steps).toEqual([
      { op: "forced_move", target: "def", from: squareCell(2, 0), to: squareCell(7, 0), distance: 5 },
    ]);
  });

  test("the barred-but-dragged pin: an Immobilized (or Stunned) draggee still moves — forced_move bypasses voluntaryMoveBar (RAW p.78)", () => {
    // Identical geometry to the open-ground case, but def is ALSO Immobilized (the
    // grapple's own stamp) and Stunned. The drag recomputer never checks
    // voluntaryMoveBar — it emits `forced_move`, which folds `pos` directly and
    // never enters `move_token`, so the barred combatant still gets dragged.
    const atk = unit({ id: "atk", size: 2, x: 5, y: 0, grappledWith: "def" });
    const def = unit({ id: "def", size: 1, x: 2, y: 0, grappledWith: "atk", immobilizedBy: "atk", stunned: true });
    expect(hasStatus(def.statuses, IMMOBILIZED_STATUS)).toBe(true);
    expect(hasStatus(def.statuses, "Stunned")).toBe(true);
    const state = arena(atk, def);
    const steps = dragRecomputer.recompute({ state, moved: "atk", from: squareCell(0, 0) });
    expect(steps).toEqual([
      { op: "forced_move", target: "def", from: squareCell(2, 0), to: squareCell(7, 0), distance: 5 },
    ]);
  });

  test("clamp backs off at a wall — lands on the last legal cell before the blocker", () => {
    // atk moves (0,5) -> (3,5). def sits at (0,4), adjacent to atk's pre-move cell.
    // The mirror-ideal is (3,4) — walled. The walk backs off to (2,4), which happens
    // to already be footprint-adjacent to atk's NEW cell (3,5): no restore needed.
    const atk = unit({ id: "atk", x: 3, y: 5, grappledWith: "def", dominantOver: "def" });
    const def = unit({ id: "def", x: 0, y: 4, grappledWith: "atk" });
    const state = withWall(arena(atk, def), 3, 4);
    const steps = dragRecomputer.recompute({ state, moved: "atk", from: squareCell(0, 5) });
    expect(steps).toEqual([
      { op: "forced_move", target: "def", from: squareCell(0, 4), to: squareCell(2, 4), distance: 2 },
    ]);
  });

  test("the determinism pin: adjacency-restore picks the SAME cell across replays (min-distance + world.key tie-break)", () => {
    // atk moves (8,8) -> (8,13). def at (8,7). The mirror-ideal (8,12) is walled, so
    // the clamped walk backs off to (8,11) — two cells short of atk's new footprint
    // (distance 2, not adjacent). The adjacency-restore fallback then searches the
    // ring around atk's new cell (8,13): (8,12) is excluded (walled), leaving a
    // FOUR-WAY tie at distance 1 from the ideal — (7,12)/(9,12)/(7,13)/(9,13) — broken
    // by ascending `world.key` ("7,12" sorts first).
    const atk = unit({ id: "atk", x: 8, y: 13, grappledWith: "def", dominantOver: "def" });
    const def = unit({ id: "def", x: 8, y: 7, grappledWith: "atk" });
    const state = withWall(arena(atk, def), 8, 12);
    const ctx = { state, moved: "atk", from: squareCell(8, 8) };
    const expected: ResolvedStep[] = [
      { op: "forced_move", target: "def", from: squareCell(8, 7), to: squareCell(7, 12), distance: 5 },
    ];
    expect(dragRecomputer.recompute(ctx)).toEqual(expected);
    // Re-running (simulating replay) picks the identical cell — no hidden nondeterminism.
    expect(dragRecomputer.recompute(ctx)).toEqual(expected);
  });

  test("a walled pocket leaves the draggee behind — dragRecomputer emits NO step, and (chained) grappleRecomputer honestly ends the grapple while grappleDominanceSyncRecomputer clears the orphaned markers in the SAME pass", () => {
    // atk (the dominant party, via a same-Size contest win) moves from (5,5) — where
    // def (Size 1) sat adjacent at (6,5) — into a corner (0,0) fully walled on every
    // in-bounds ring cell ((1,0),(0,1),(1,1)). No adjacency-restoring cell exists.
    const atk = unit({ id: "atk", x: 0, y: 0, grappledWith: "def", dominantOver: "def" });
    const def = unit({ id: "def", x: 6, y: 5, grappledWith: "atk", immobilizedBy: "atk" });
    let state = arena(atk, def);
    for (const [x, y] of [[1, 0], [0, 1], [1, 1]] as const) state = withWall(state, x, y);

    const dragSteps = dragRecomputer.recompute({ state, moved: "atk", from: squareCell(5, 5) });
    expect(dragSteps).toEqual([]); // walled pocket — no step, def stays at (6,5).
    expect(state.combatants["def"]!.pos).toEqual(squareCell(6, 5));

    // Chain forward exactly as `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` does in the room: apply drag's
    // (empty) output, then run grappleRecomputer against the now-broken adjacency.
    state = applyResolved(state, dragSteps);
    const grappleSteps = grappleRecomputer.recompute({ state, moved: "atk" });
    expect(grappleSteps).toMatchObject([
      { op: "status_remove", target: "atk", status: GRAPPLED_STATUS },
      { op: "status_remove", target: "def", status: GRAPPLED_STATUS },
    ]);
    state = applyResolved(state, grappleSteps);

    // grappleDominanceSyncRecomputer (last of the three in this pass) clears the now-
    // orphaned Grapple Dominance (atk) and partner-provenance Immobilized (def).
    const syncSteps = grappleDominanceSyncRecomputer.recompute({ state, moved: "atk" });
    expect(syncSteps).toMatchObject([
      { op: "status_remove", target: "atk", status: GRAPPLE_DOMINANCE_STATUS },
      { op: "status_remove", target: "def", status: IMMOBILIZED_STATUS },
    ]);
  });

  test("a non-dominant mover drags nobody (the SMALLER party's move never mirrors the larger partner)", () => {
    const atk = unit({ id: "atk", size: 1, x: 5, y: 0, grappledWith: "def" }); // moved, but smaller.
    const def = unit({ id: "def", size: 2, x: 2, y: 0, grappledWith: "atk" }); // larger — the dominant party.
    const state = arena(atk, def);
    expect(dragRecomputer.recompute({ state, moved: "atk", from: squareCell(0, 0) })).toEqual([]);
  });

  test("a same-Size pair with no contest winner drags nobody (RAW: no drag until the tiebreak resolves)", () => {
    const atk = unit({ id: "atk", size: 1, x: 5, y: 0, grappledWith: "def" });
    const def = unit({ id: "def", size: 1, x: 2, y: 0, grappledWith: "atk" }); // same Size, no Dominance marker either way.
    const state = arena(atk, def);
    expect(dragRecomputer.recompute({ state, moved: "atk", from: squareCell(0, 0) })).toEqual([]);
  });

  test("no `from` (place_token/forced_move never set it) → no step, the inherited staleness gap", () => {
    const atk = unit({ id: "atk", size: 2, x: 5, y: 0, grappledWith: "def" });
    const def = unit({ id: "def", size: 1, x: 2, y: 0, grappledWith: "atk" });
    const state = arena(atk, def);
    expect(dragRecomputer.recompute({ state, moved: "atk" })).toEqual([]);
  });

  test("no Grappled partner ⇒ no step", () => {
    const atk = unit({ id: "atk", size: 2, x: 5, y: 0 });
    const state = arena(atk);
    expect(dragRecomputer.recompute({ state, moved: "atk", from: squareCell(0, 0) })).toEqual([]);
  });

  test("the mover's own move that doesn't actually displace it (from === to) ⇒ no step", () => {
    const atk = unit({ id: "atk", size: 2, x: 0, y: 0, grappledWith: "def" });
    const def = unit({ id: "def", size: 1, x: 2, y: 0, grappledWith: "atk" });
    const state = arena(atk, def);
    expect(dragRecomputer.recompute({ state, moved: "atk", from: squareCell(0, 0) })).toEqual([]);
  });

  test("dragRecomputer has the stable id 'drag'", () => {
    expect(dragRecomputer.id).toBe("drag");
  });
});

describe("dragRecomputer — the partner follows through its grappler (grapple-move-feel Defect 3)", () => {
  /** `unit`, but on the npc side: a hostile partner, for which the mover is a solid obstacle. */
  const hostile = (args: Parameters<typeof unit>[0]): Combatant => {
    const c = unit(args);
    return { ...c, base: { ...c.base, allegiance: "npc" } };
  };

  test("a mover that passed over its hostile partner drags it to the mirrored cell beyond", () => {
    // atk (Size 2) moved (4,6) -> (7,6), over def at (6,6). The mirror-ideal is (9,6); the straight
    // walk from (6,6) crosses atk's new footprint (7..8), which must not stop the partner.
    const atk = unit({ id: "atk", size: 2, x: 7, y: 6, grappledWith: "def" });
    const def = hostile({ id: "def", size: 1, x: 6, y: 6, grappledWith: "atk", immobilizedBy: "atk" });
    const steps = dragRecomputer.recompute({ state: arena(atk, def), moved: "atk", from: squareCell(4, 6) });
    expect(steps).toEqual([{ op: "forced_move", target: "def", from: squareCell(6, 6), to: squareCell(9, 6), distance: 3 }]);
  });

  test("a one-step push: the mover now overlaps its partner, which mirrors one cell on", () => {
    const atk = unit({ id: "atk", size: 2, x: 5, y: 4, grappledWith: "def" });
    const def = hostile({ id: "def", size: 1, x: 6, y: 4, grappledWith: "atk", immobilizedBy: "atk" });
    const steps = dragRecomputer.recompute({ state: arena(atk, def), moved: "atk", from: squareCell(4, 4) });
    expect(steps).toEqual([{ op: "forced_move", target: "def", from: squareCell(6, 4), to: squareCell(7, 4), distance: 1 }]);
  });
});
