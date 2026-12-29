/**
 * The **spatial answerer** helpers — the forced-move push geometry and landing search
 * over `@lancer-vtt/space`. (The old map pre-answer for recorded spatial facts and its tests were deleted
 * with the `spatial` predicate op; positional conditions are the live-geometry
 * `adjacent_to`/`range_to` ops, tested where they're evaluated.)
 *
 * Proves: `pushDestination` walks the hex line away, stopping at the map edge / a blocker,
 *     on the same mover-relative, footprint-aware occupancy predicate `move_token`
 *     enforces — a push threads through an ally/smaller hostile but never lands on one,
 *     and stops outright at an equal-or-greater hostile.
 */

import { describe, expect, test } from "bun:test";
import {
  hexCell,
  squareCell,
  emptyEncounter,
  setCellTerrain,
  FLYING_STATUS,
  TERRAFORMING_STATUS,
  type Cell,
  type Combatant,
  type CombatantKind,
  type EncounterState,
  type StatusInstance,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { hexSpace, squareKey, type Space } from "@lancer-vtt/space";
import { combatantLineOfSight, combatantRange, nearestFreeAnchor, pushDestination, travelDestination, travelReachableCells } from "./spatialAnswerer";

// Hex test terrain authored directly: bind setCellTerrain to hexSpace (production
// threads the space via the reducer's worldFor).
const HS = hexSpace as unknown as Space<Cell>;

function combatant(kind: CombatantKind, id: string, args: { pos: Combatant["pos"]; size: number }): Combatant {
  const { pos, size } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size,
      attackBonus: 2,
      weapons: [],
      // `capabilities-over-kinds` 2.4: only `mech`/`npc` are ever passed as `kind`
      // here (no `pilot`/`drone`/`object`/`deployable` call site in this file), so
      // the mech/pilot-vs-everything-else mapping is exact for both, generically.
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

/** A same-side (PC) combatant — `mech`/`pilot` are `sideOf`'s "pc" tier. */
function mech(id: string, pos: Combatant["pos"], size = 1): Combatant {
  return combatant("mech", id, { pos, size });
}

/** A hostile (NPC-side) combatant — anything not `mech`/`pilot` is `sideOf`'s "npc" tier. */
function npc(id: string, pos: Combatant["pos"], size = 1): Combatant {
  return combatant("npc", id, { pos, size });
}

/** A bare arena with two placed combatants (no reducer — the answerer reads state directly). */
function arena(a: Combatant, b: Combatant): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  return { ...s, combatants: { [a.id]: a, [b.id]: b }, order: [a.id, b.id] };
}

/** A three-combatant arena — the pusher/target pair plus a third occupant in the push's path. */
function arena3(a: Combatant, b: Combatant, c: Combatant): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  return { ...s, combatants: { [a.id]: a, [b.id]: b, [c.id]: c }, order: [a.id, b.id, c.id] };
}


describe("combatantRange / combatantLineOfSight — the live-map reads the geometry ops sit on", () => {
  test("range is the footprint distance: 1 when adjacent, 4 across open ground", () => {
    expect(combatantRange(arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(1, 0, -1))), "A", "B")).toBe(1);
    expect(combatantRange(arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(4, 0, -4))), "A", "B")).toBe(4);
  });

  test("an unplaced combatant has no range (null) and no line of sight", () => {
    const s = arena(mech("A", hexCell(0, 0, 0)), mech("B", null));
    expect(combatantRange(s, "A", "B")).toBeNull();
    expect(combatantLineOfSight(s, "A", "B")).toBe(false);
  });

  test("line of sight: true across open ground, false through a sight-blocking cell", () => {
    const open = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(4, 0, -4)));
    expect(combatantLineOfSight(open, "A", "B")).toBe(true);
    const blocked: EncounterState = {
      ...open,
      terrain: setCellTerrain({ space: HS, terrain: open.terrain, cell: hexCell(2, 0, -2), entry: customTerrainCell({ blocksSight: true }) }),
    };
    expect(combatantLineOfSight(blocked, "A", "B")).toBe(false);
  });
});

describe("pushDestination — the forced-move geometry (Knockback)", () => {
  test("pushes the target N spaces directly away from the source along the hex line", () => {
    const s = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(1, 0, -1)));
    // B is one step east of A; a 2-space push lands it at q=3.
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 2 })).toEqual(hexCell(3, 0, -3));
  });

  test("rig-stop-in-occupied: a pushed Terraforming rig still may not LAND on an occupant — only its own move_token opts in, and no bulldoze follows a push", () => {
    const terraforming: StatusInstance = { name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } };
    const s = arena3(mech("A", hexCell(0, 0, 0)), { ...mech("B", hexCell(1, 0, -1)), statuses: [terraforming] }, mech("C", hexCell(3, 0, -3)));
    // B passes over q=2, cannot end on C at q=3 (noStop), so the 2-space push backs off to q=2.
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 2 })).toEqual(hexCell(2, 0, -2));
  });

  test("stops at the map bound (can't be pushed off the map)", () => {
    const s0 = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(7, 0, -7)));
    const s = { ...s0, mapRadius: 8 };
    // B at distance 7 from origin; a 4-space push hits the radius-8 bound at q=8.
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 4 })).toEqual(hexCell(8, 0, -8));
  });

  test("stops before a solid-terrain blocker (can't be pushed into a wall)", () => {
    const s0 = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(1, 0, -1)));
    const s = { ...s0, terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(3, 0, -3), entry: customTerrainCell({ blocksMovement: true }) }) };
    // Push 4 toward a wall at q=3: walks q=2, then the next cell q=3 is solid → stops at q=2.
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 4 })).toEqual(hexCell(2, 0, -2));
  });

  // ── pushDestination inherits the `blocksFlight` full-height gate for free — it builds
  // ── its own `movementContext(world, state, targetId)`, which binds `mover` to the
  // ── PUSHED unit, so its own Flying status (not the pusher's) governs whether an
  // ── ordinary wall is passable. ──────────────────────────────────────────────────

  test("a Flying target still stops before a FULL-HEIGHT wall (blocksFlight — D1's new gate)", () => {
    const flying: StatusInstance = { name: FLYING_STATUS, expiry: { kind: "until_removed" } };
    const s0 = arena({ ...mech("A", hexCell(0, 0, 0)) }, { ...mech("B", hexCell(1, 0, -1)), statuses: [flying] });
    const s = {
      ...s0,
      terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(3, 0, -3), entry: customTerrainCell({ blocksMovement: true, blocksFlight: true }) }),
    };
    // Identical geometry to the non-flying wall test above — but B is Flying now, and
    // the wall is full-height. If flight silently exempted this cell (as it does an
    // ORDINARY wall, next test), B would push straight through to q=4/5. It doesn't.
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 4 })).toEqual(hexCell(2, 0, -2));
  });

  test("contrast: the identical push clears an ORDINARY (non-full-height) wall once the target is Flying", () => {
    const flying: StatusInstance = { name: FLYING_STATUS, expiry: { kind: "until_removed" } };
    const s0 = arena({ ...mech("A", hexCell(0, 0, 0)) }, { ...mech("B", hexCell(1, 0, -1)), statuses: [flying] });
    const s = {
      ...s0,
      terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(3, 0, -3), entry: customTerrainCell({ blocksMovement: true }) }),
    };
    // Same push, same wall cell — but no `blocksFlight`, so the Flying target passes
    // over it and lands the full distance.
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 4 })).toEqual(hexCell(5, 0, -5));
  });

  // ── pushDestination on the same mover-relative, footprint-aware occupancy
  // ── predicate move_token/the overlay enforce ────────────────────────────────────

  test("threads THROUGH an ally's cell mid-push and lands beyond it (allies never stop the ray)", () => {
    // A pushes B east; an ally (same side, mech) sits directly in the path at q=2.
    const s = arena3(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(1, 0, -1)), mech("Ally", hexCell(2, 0, -2)));
    // A 2-space push walks q1 → q2 (the ally's cell, traversable) → q3 (clear) — the ally
    // never obstructs travel, but the push can't END on its cell, so it continues past.
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 2 })).toEqual(hexCell(3, 0, -3));
  });

  test("backs off BEFORE an ally's cell when the ray runs out of distance mid-ally (never lands on it)", () => {
    const s = arena3(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(1, 0, -1)), mech("Ally", hexCell(2, 0, -2)));
    // A 1-space push only reaches the ally's cell (q=2) — illegal to end on, so the push
    // backs all the way off to the original cell (zero net displacement), never q=2.
    const dest = pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 1 });
    expect(dest).toEqual(hexCell(1, 0, -1));
    expect(dest).not.toEqual(hexCell(2, 0, -2));
  });

  test("stops OUTRIGHT at an equal-Size hostile — never lands on it, unlike an ally", () => {
    // A pushes B east; a hostile (NPC-side) of the SAME Size sits at q=3, one cell beyond
    // an otherwise-clear intermediate cell at q=2.
    const s = arena3(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(1, 0, -1)), npc("Foe", hexCell(3, 0, -3)));
    // A 4-space push: q1 → q2 (clear, legal) → q3 is the equal-Size hostile, which
    // obstructs travel exactly like solid terrain → the ray stops at q2, never reaching q3.
    const dest = pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 4 });
    expect(dest).toEqual(hexCell(2, 0, -2));
    expect(dest).not.toEqual(hexCell(3, 0, -3));
  });

  test("unplaced target / source → null (no away-direction; honest no-op)", () => {
    const s = arena(mech("A", null), mech("B", hexCell(1, 0, -1)));
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 2 })).toBeNull();
  });

  test("co-located combatants → null (no away-direction)", () => {
    const s = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(0, 0, 0)));
    expect(pushDestination({ state: s, targetId: "B", awayFromId: "A", dist: 2 })).toBeNull();
  });
});

describe("nearestFreeAnchor — RAW's \"nearest free space\" (rig-stop-in-occupied)", () => {
  const sq = squareCell;
  /** A 10x10 square arena holding `cs`, no reducer. */
  function square(...cs: Combatant[]): EncounterState {
    const s = emptyEncounter("enc", "Arena", "2d-square");
    return { ...s, gridWidth: 10, gridHeight: 10, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
  }

  test("a legal current anchor answers itself", () => {
    expect(nearestFreeAnchor({ state: square(mech("T", sq(4, 4))), targetId: "T" })).toEqual(sq(4, 4));
  });

  test("the avoided cells and every occupant are ruled out, ally or hostile; the nearest remaining cell wins", () => {
    // T at (4,4) must leave (4,4)-(5,5) (avoid). The rest of its distance-1 ring is held by an ally
    // at (3,3) and hostiles.
    const avoid = new Set([sq(4, 4), sq(5, 4), sq(4, 5), sq(5, 5)].map(squareKey));
    const ring = [sq(3, 3), sq(4, 3), sq(5, 3), sq(3, 4), sq(3, 5)];
    const others = ring.map((c, i) => (i === 0 ? mech(`o${i}`, c) : npc(`o${i}`, c)));
    const s = square(mech("T", sq(4, 4)), ...others);
    // Distance 1 from (4,4) outside the avoid set and the ring: none. Distance 2: many; with no
    // `awayFrom` the lowest key wins, "2,2".
    expect(nearestFreeAnchor({ state: s, targetId: "T", avoidKeys: avoid })).toEqual(sq(2, 2));
  });

  test("ties go to the footprint farther from each `awayFrom` set in turn, then the lowest key", () => {
    const avoid = new Set([squareKey(sq(4, 4))]);
    const s = square(mech("T", sq(4, 4)));
    // Eight distance-1 candidates (square distance is Chebyshev). Away from the top and left edges
    // of the ring, (5,5) is the only one at distance 2.
    const topLeft = [sq(3, 3), sq(4, 3), sq(5, 3), sq(3, 4), sq(3, 5)];
    expect(nearestFreeAnchor({ state: s, targetId: "T", avoidKeys: avoid, awayFrom: [topLeft] })).toEqual(sq(5, 5));
    // Away from (4,3): (3,5), (4,5), (5,5) tie at 2, and key order alone would pick (3,5). A second
    // set at (3,5) breaks the tie toward (5,5).
    expect(nearestFreeAnchor({ state: s, targetId: "T", avoidKeys: avoid, awayFrom: [[sq(4, 3)], [sq(3, 5)]] })).toEqual(sq(5, 5));
    // No `awayFrom`: lowest `world.key` string, "3,3".
    expect(nearestFreeAnchor({ state: s, targetId: "T", avoidKeys: avoid })).toEqual(sq(3, 3));
  });

  test("the footprint must fit whole: a Size-2 unit passes over a gap a Size-1 unit would take", () => {
    // Both start at (0,0) and must leave (0..1, 0..1). Hostiles at (3,0), (3,1), (0,3), (1,3),
    // (2,3) spoil every distance-2 anchor for a 2x2 footprint, but not every distance-2 cell.
    const avoid = new Set([sq(0, 0), sq(1, 0), sq(0, 1), sq(1, 1)].map(squareKey));
    const blockers = [sq(3, 0), sq(3, 1), sq(0, 3), sq(1, 3), sq(2, 3)].map((c, i) => npc(`w${i}`, c));
    expect(nearestFreeAnchor({ state: square(mech("T", sq(0, 0), 1), ...blockers), targetId: "T", avoidKeys: avoid })).toEqual(sq(0, 2));
    expect(nearestFreeAnchor({ state: square(mech("T", sq(0, 0), 2), ...blockers), targetId: "T", avoidKeys: avoid })).toEqual(sq(3, 2));
  });

  test("null when nothing fits, and when the unit is unplaced", () => {
    const s0 = emptyEncounter("enc", "Arena", "2d-square");
    const tiny = { ...s0, gridWidth: 2, gridHeight: 1, combatants: { T: mech("T", sq(0, 0)), U: npc("U", sq(1, 0)) }, order: ["T", "U"] };
    expect(nearestFreeAnchor({ state: tiny, targetId: "T", avoidKeys: new Set([squareKey(sq(0, 0))]) })).toBeNull();
    expect(nearestFreeAnchor({ state: square(mech("T", undefined)), targetId: "T" })).toBeNull();
  });
});

describe("travelDestination — D1's `upToCell` ray-projection clamp (granted-movement-allowances)", () => {
  // A's mover heading is toward B (0..5,0,-5) — the ray is exactly the 5 cells
  // (1,0,-1)…(5,0,-5). `dist:5` is the authored ceiling throughout.
  function rayArena(): EncounterState {
    return arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(5, 0, -5)));
  }

  test("an EXACT on-ray answer caps the walk at that cell's ray index", () => {
    const s = rayArena();
    const upToCell = hexCell(3, 0, -3); // the 3rd ray cell (index 2)
    const dest = travelDestination({ state: s, moverId: "A", dist: 5, towardCell: hexCell(5, 0, -5), upToCell });
    expect(dest).toEqual(upToCell);
  });

  test("an OFF-ray answer clamps to the NEAREST ray cell — never rejected, never the raw off-ray cell itself", () => {
    const s = rayArena();
    // (2,1,-3) is a hex neighbour straddling ray cells index 1 (2,0,-2) and index 2 (3,0,-3) —
    // distance 1 to both. The clamp keeps the FIRST (nearer-to-mover) tie, a deliberate,
    // deterministic tie-break (`bestDistance` only updates on a STRICTLY smaller distance).
    const upToCell = hexCell(2, 1, -3);
    const dest = travelDestination({ state: s, moverId: "A", dist: 5, towardCell: hexCell(5, 0, -5), upToCell });
    expect(dest).toEqual(hexCell(2, 0, -2)); // ray index 1 — NOT upToCell itself, and NOT an error
  });

  test("an answer past the authored dist never grants MORE than the authored ceiling — Math.min still governs", () => {
    const s = rayArena();
    const upToCell = hexCell(5, 0, -5); // the full 5th ray cell
    const dest = travelDestination({ state: s, moverId: "A", dist: 2, towardCell: hexCell(5, 0, -5), upToCell });
    expect(dest).toEqual(hexCell(2, 0, -2)); // capped at authored dist:2, not the answered magnitude
  });

  test("omitted upToCell is byte-identical to pre-D1 behavior — maxSteps = min(dist, rayCells.length) only", () => {
    const s = rayArena();
    const dest = travelDestination({ state: s, moverId: "A", dist: 3, towardCell: hexCell(5, 0, -5) });
    expect(dest).toEqual(hexCell(3, 0, -3));
  });
});

describe("travelDestination — D2's per-walk `as: \"flying\"` (granted-movement-allowances) — a Lunge that actually flies", () => {
  test("`as: \"flying\"` clears an ORDINARY wall the identical ground walk cannot — same board, same dist, no FLYING_STATUS on the mover either way", () => {
    const s0 = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(9, 0, -9)));
    const s: EncounterState = {
      ...s0,
      terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(2, 0, -2), entry: customTerrainCell({ blocksMovement: true }) }),
    };
    expect(s.combatants.A!.statuses).toEqual([]); // no Flying status anywhere in this state
    const towardCell = hexCell(4, 0, -4);

    // GROUND: the ordinary wall at q=2 stops the walk dead — same discipline `pushDestination`'s
    // own wall test already pins.
    const ground = travelDestination({ state: s, moverId: "A", dist: 4, towardCell });
    expect(ground).toEqual(hexCell(1, 0, -1));

    // FLYING: the identical board, the identical authored distance — but THIS walk carries
    // `as: "flying"`. It clears the same wall and reaches the full authored distance, without
    // ever stamping a status on A (a per-walk argument, not a stamped Flying).
    const flying = travelDestination({ state: s, moverId: "A", dist: 4, towardCell, as: "flying" });
    expect(flying).toEqual(towardCell);
    expect(s.combatants.A!.statuses).toEqual([]); // still untouched — travelDestination never mutates state
  });

  test("regression: a Flying-STATUS mover (no `as` argument) still flies — the status-based path is untouched by D2", () => {
    const flyingStatus: StatusInstance = { name: FLYING_STATUS, expiry: { kind: "until_removed" } };
    const s0 = arena({ ...mech("A", hexCell(0, 0, 0)), statuses: [flyingStatus] }, mech("B", hexCell(9, 0, -9)));
    const s: EncounterState = {
      ...s0,
      terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(2, 0, -2), entry: customTerrainCell({ blocksMovement: true }) }),
    };
    const towardCell = hexCell(4, 0, -4);
    const dest = travelDestination({ state: s, moverId: "A", dist: 4, towardCell });
    expect(dest).toEqual(towardCell); // status alone (no `as`) already clears the wall, unchanged pre-D2 behavior
  });
});

describe("travelReachableCells — the paintable magnitude-pick set (granted-movement-allowances Phase 3.3)", () => {
  test("returns exactly the first `dist` ray cells, nearest-first, on an open board", () => {
    const s = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(5, 0, -5)));
    const cells = travelReachableCells({ state: s, moverId: "A", dist: 3, towardCell: hexCell(5, 0, -5) });
    expect(cells).toEqual([hexCell(1, 0, -1), hexCell(2, 0, -2), hexCell(3, 0, -3)]);
  });

  test("capped by the ray length when the anchor is CLOSER than dist — never invents cells past the anchor", () => {
    // The anchor an EMPTY cell 2 away (not a placed combatant's own occupied cell — an ally's
    // cell is `noStop`, unlandable, which would confound this specifically-about-`rayCells.
    // length` case with the occupancy case the wall test below already covers on purpose).
    const s = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(9, 0, -9)));
    const cells = travelReachableCells({ state: s, moverId: "A", dist: 5, towardCell: hexCell(2, 0, -2) });
    expect(cells).toEqual([hexCell(1, 0, -1), hexCell(2, 0, -2)]); // stops at the anchor, not dist:5
  });

  test("a wall stops the GROUND set from growing past it — no magnitude ever lands past the wall", () => {
    const s0 = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(9, 0, -9)));
    const s: EncounterState = {
      ...s0,
      terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(2, 0, -2), entry: customTerrainCell({ blocksMovement: true }) }),
    };
    const cells = travelReachableCells({ state: s, moverId: "A", dist: 4, towardCell: hexCell(4, 0, -4) });
    // Only the ONE cell short of the wall — a naive radius would paint
    // (2,0,-2)/(3,0,-3)/(4,0,-4) too, cells the engine would later clamp away because the
    // wall stops the ground walk dead.
    expect(cells).toEqual([hexCell(1, 0, -1)]);
  });

  test("`as: \"flying\"` recovers cells PAST the SAME wall, without stamping a status — but the wall cell ITSELF stays un-landable (RAW's endpoint-blocked-not-a-stop carve-out, `movement.ts`'s own D2 threading)", () => {
    const s0 = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(9, 0, -9)));
    const s: EncounterState = {
      ...s0,
      terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(2, 0, -2), entry: customTerrainCell({ blocksMovement: true }) }),
    };
    const cells = travelReachableCells({ state: s, moverId: "A", dist: 4, towardCell: hexCell(4, 0, -4), as: "flying" });
    // A flying mover passes THROUGH ordinary solid terrain but still can't END on it (a Flying
    // mover routes plain `blocksMovement` terrain into `noStop`, not fully clear —
    // `movement.ts`'s own doc, "couldn't move through a gap smaller than their mech"). So the
    // wall cell (2,0,-2) itself is MISSING from the reachable set — magnitude:2 backs off to the
    // SAME landing as magnitude:1 (deduped), and magnitude:3/4 land past it. This is real engine
    // fidelity a naive "flying clears everything" radius would get wrong.
    expect(cells).toEqual([hexCell(1, 0, -1), hexCell(3, 0, -3), hexCell(4, 0, -4)]);
    expect(s.combatants.A!.statuses).toEqual([]); // never mutates state, mirrors travelDestination's own proof
  });

  test("dist:0 → empty (no magnitude to offer)", () => {
    const s = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(5, 0, -5)));
    expect(travelReachableCells({ state: s, moverId: "A", dist: 0, towardCell: hexCell(5, 0, -5) })).toEqual([]);
  });

  test("mover already standing on the anchor cell → empty (no travel direction to walk)", () => {
    const s = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(0, 0, 0)));
    expect(travelReachableCells({ state: s, moverId: "A", dist: 3, towardCell: hexCell(0, 0, 0) })).toEqual([]);
  });

  test("mutation control: a fully-blocked FIRST step returns empty, not the mover's own cell — proves the `world.equals(landing, mover.pos)` skip is load-bearing, not decorative", () => {
    const s0 = arena(mech("A", hexCell(0, 0, 0)), mech("B", hexCell(5, 0, -5)));
    const s: EncounterState = {
      ...s0,
      terrain: setCellTerrain({ space: HS, terrain: s0.terrain, cell: hexCell(1, 0, -1), entry: customTerrainCell({ blocksMovement: true }) }),
    };
    // Blocked on the very FIRST candidate — walkAndBackoff returns `start` itself (A's own cell)
    // for every magnitude; travelReachableCells must recognize that as "zero progress" and paint
    // NOTHING, not a phantom dot sitting on the mover's own token.
    expect(travelReachableCells({ state: s, moverId: "A", dist: 3, towardCell: hexCell(5, 0, -5) })).toEqual([]);
  });
});
