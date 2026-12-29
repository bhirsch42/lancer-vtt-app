import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { squareKey } from "@lancer-vtt/space";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { DOWN_AND_OUT_STATUS, IGNORE_DIFFICULT_TERRAIN_STATUS, IMMOBILIZED_STATUS, PROWLING_STATUS, RIDDEN_STATUS, RIDING_STATUS, SHUT_DOWN_STATUS, SLOWED_STATUS, gridExtent, squareCell } from "./types";
import type { Combatant, EncounterState, SquareCell } from "./types";
import {
  classifyOccupant,
  FEINTING_STATUS,
  feintedBy,
  TRIPPING_STATUS,
  movePathAnchors,
  movePathCells,
  movementContext,
  placements,
  reachableCells,
  reachableForCombatant,
  voluntaryMoveBar,
} from "./movement";
import { squareWorldFor, worldFor } from "./world";
import { customTerrainCell } from "./terrain";

const ACTOR = "actor-1";

/** A square-grid mech fixture at the given Speed/Size (unplaced; `pos` set per test). */
function mech(id: string, speed: number, size = 1): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * An object combatant fixture — unplaced; `pos` set per test. Authors
 * `objectProfile: { blocksMovement: true }` by default (a Wall/Boulder shape) so it is a
 * genuine blocker for the tests below: a live object does NOT block occupancy
 * unconditionally, only one that authors the flag does. Pass `profile: {}` (or any profile
 * without `blocksMovement: true`) for the passable-object tests.
 */
function object(id: string, size = 1, profile: Combatant["base"]["objectProfile"] = { blocksMovement: true }): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: { maxHp: 10 * size, armor: 0, evasion: 5, edef: 0, speed: 0, size, maxStructure: undefined, maxStress: undefined, objectProfile: profile, allegiance: "npc" },
    current: { hp: 10 * size, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A door object combatant fixture — authored SHUT; unplaced; `pos` set per test. */
function door(id: string, size = 1): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: {
      maxHp: 10 * size, armor: 2,
      evasion: 5,
      edef: 0,
      speed: 0,
      size,
      maxStructure: undefined,
      maxStress: undefined,
      objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard", door: true },
      allegiance: "npc",
    },
    current: { hp: 10 * size, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * An NPC fixture (hostile to `mech`/`pilot` — `sideOf` differs) at the given
 * Speed/Size — the mover-relative classification's "hostile character" tier.
 */
function npc(id: string, speed: number, size = 1): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed, size, allegiance: "npc" },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * A drone fixture — SIZE 1/2, a CHARACTER, and an `isCharacterKind` member,
 * so it's pass-through occupancy (tier 4 same-side / tier 5 strictly-smaller-hostile),
 * never an unconditional blocker like `object`. `controllerSlotId` defaults `null`
 * (GM/NPC-owned, `sideOf` → `"npc"`); pass one for a PC-owned (allied) drone.
 */
function drone(id: string, controllerSlotId: string | null = null): Combatant {
  return {
    id,
    kind: "drone",
    name: id,
    base: {
      maxHp: 5,
      armor: 0,
      evasion: 10,
      edef: 8,
      speed: 0,
      size: 0.5,
      maxStructure: undefined,
      maxStress: undefined,
      // Mirrors `spawnDrone` — computed from the SAME `controllerSlotId` set below,
      // not a flat per-kind constant.
      allegiance: controllerSlotId != null ? "pc" : "npc",
    },
    current: { hp: 5, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId,
  };
}

/**
 * A pilot-kind (unmounted human) fixture — PC side (`sideOf`), the RAW "mechs can
 * always move through spaces occupied by unmounted humans" tier: transparent to
 * any non-pilot mover regardless of side/Size ({@link classifyOccupant}).
 */
function pilot(id: string, speed: number, size = 1): Combatant {
  return {
    id,
    kind: "pilot",
    name: id,
    base: { maxHp: 6, armor: 0, evasion: 8, edef: 8, speed, size, allegiance: "pc" },
    current: { hp: 6, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * A non-character (object-kind) obstacle fixture — unconditionally solid regardless of the
 * mover's side or Size. The genuinely-blocking occupant for tests about geometry rather than
 * about the mover-relative tiers: a `mech(...)` blocker would be a transparent ALLY of a mech
 * mover. Authors `objectProfile: { blocksMovement: true }` so it stays a genuine blocker — a
 * live object does not block occupancy unconditionally, only one that authors the flag does.
 */
function obstacle(id: string, size = 1): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 0, edef: 0, speed: 0, size, objectProfile: { blocksMovement: true }, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A square encounter (so the reachable keys are the `"x,y"` form the overlay paints). */
function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-square");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  }
  return s;
}

/**
 * Make a (PC-side) unit the one mid-turn — the ONLY state in which a real PLAY `move_token`
 * is legal (a unit moves during its own activation; `mayPlayMove`). The movement overlays
 * (`reachableForCombatant`/`movePathCells`) mirror that wall, so a unit must be activating
 * before it paints a range or previews a path.
 */
function activate(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

describe("reachableForCombatant", () => {
  test("an unplaced combatant has no movement range (nothing to reach from)", () => {
    const s = withCombatants(mech("m1", 4));
    expect(reachableForCombatant(s, s.combatants.m1!)).toBeNull();
  });

  test("a Speed-0 combatant has no movement range", () => {
    let s = withCombatants(mech("m1", 0));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) })).state;
    expect(reachableForCombatant(s, s.combatants.m1!)).toBeNull();
  });

  test("every reachable anchor is exactly the set of cells move_token would accept", () => {
    let s = withCombatants(mech("m1", 3));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(8, 8) })).state;
    s = activate(s, "m1");
    const reach = reachableForCombatant(s, s.combatants.m1!);
    expect(reach).not.toBeNull();
    const keys = new Set(reach!.keys());
    // The origin is always reachable (cost 0); a cell at Chebyshev distance == Speed is in;
    // one past Speed is out.
    expect(keys.has(squareKey(squareCell(8, 8)))).toBe(true); // origin
    expect(keys.has(squareKey(squareCell(11, 8)))).toBe(true); // distance 3 == speed
    expect(keys.has(squareKey(squareCell(12, 8)))).toBe(false); // distance 4 > speed

    // The overlay can never disagree with the wall: a key is present iff move_token accepts it.
    const accepts = (x: number, y: number) =>
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(x, y) }).ok;
    for (let x = 4; x <= 12; x++) {
      for (let y = 4; y <= 12; y++) {
        expect(keys.has(squareKey(squareCell(x, y)))).toBe(accepts(x, y));
      }
    }
  });

  test("another token's cell is excluded from the range (occupancy blocks it)", () => {
    let s = withCombatants(mech("m1", 4), mech("m2", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(8, 8) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m2", to: squareCell(10, 8) })).state;
    s = activate(s, "m1");
    const keys = new Set(reachableForCombatant(s, s.combatants.m1!)!.keys());
    expect(keys.has(squareKey(squareCell(10, 8)))).toBe(false); // occupied by m2
    expect(keys.has(squareKey(squareCell(9, 8)))).toBe(true); // free, in budget
  });
});

describe("reachableCells (the footprint-union overlay)", () => {
  const has = (cells: Set<string>, x: number, y: number) => cells.has(squareKey(squareCell(x, y)));

  test("for a Size-1 unit it equals the bare reachable-anchor set", () => {
    let s = withCombatants(mech("m1", 3, 1));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(8, 8) })).state;
    s = activate(s, "m1");
    const anchors = new Set(reachableForCombatant(s, s.combatants.m1!)!.keys());
    const cells = reachableCells(s, s.combatants.m1!)!;
    expect(cells).toEqual(anchors); // footprint of a Size-1 anchor is just that one cell
  });

  test("for a Size-2 unit it is the union of every reachable anchor's 2×2 footprint", () => {
    // Size 2 is even → the anchor is the min-corner of the 2×2 block. With Speed 2 from anchor (8,8)
    // on an obstacle-free board, the reachable ANCHORS are min-corners at Chebyshev ≤ 2: x,y ∈ [6,10].
    // The cells the body can COVER are each such anchor's footprint → x,y ∈ [6,11].
    let s = withCombatants(mech("big", 2, 2));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "big", to: squareCell(8, 8) })).state;
    s = activate(s, "big");
    const big = s.combatants.big!;
    const cells = reachableCells(s, big)!;
    const anchors = new Set(reachableForCombatant(s, big)!.keys());

    // Independently compute the expected union via the spatial port's footprint, and assert equality.
    const world = squareWorldFor(s);
    const expected = new Set<string>();
    for (const key of anchors) {
      for (const c of world.footprint(world.parse(key), 2).cells()) expected.add(world.key(c));
    }
    expect(cells).toEqual(expected);

    // The crux of the Size > 1 fix: the far corner (11,11) is COVERED (by the reachable anchor
    // (10,10)'s footprint) even though (11,11) is NOT itself a reachable anchor — so the old
    // bare-anchor overlay would wrongly omit it. The footprint overlay includes it.
    expect(anchors.has(squareKey(squareCell(11, 11)))).toBe(false); // not an anchor (Chebyshev 3 > 2)
    expect(has(cells, 11, 11)).toBe(true); // but the chassis can cover it
    expect(has(cells, 6, 6)).toBe(true); // the opposite corner, covered by anchor (6,6)
    expect(has(cells, 5, 8)).toBe(false); // one past the min anchor's footprint — out of reach
    expect(has(cells, 12, 8)).toBe(false); // one past the max anchor's footprint — out of reach

    // The unit's own footprint (its current body) is always covered.
    for (const [x, y] of [[8, 8], [9, 8], [8, 9], [9, 9]] as const) expect(has(cells, x, y)).toBe(true);
  });
});

describe("movePathCells (the drag move-path preview)", () => {
  const has = (cells: Set<string>, x: number, y: number) => cells.has(squareKey(squareCell(x, y)));

  /** Place a unit and activate it — the only state in which it previews a (real PLAY) path. */
  function placed(c: Combatant, at: SquareCell): EncounterState {
    let s = withCombatants(c);
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: c.id, to: at })).state;
    return activate(s, c.id);
  }

  test("an unplaced or Speed-0 combatant previews no path", () => {
    const unplaced = withCombatants(mech("m1", 4));
    expect(movePathCells(unplaced, unplaced.combatants.m1!, squareCell(2, 2))).toBeNull();
    const still = placed(mech("m1", 0), squareCell(5, 5));
    expect(movePathCells(still, still.combatants.m1!, squareCell(6, 5))).toBeNull();
  });

  test("a destination out of Speed range previews no path (nothing would commit)", () => {
    const s = placed(mech("m1", 3), squareCell(8, 8));
    // Chebyshev 4 > Speed 3 — the same drop move_token rejects, so there is no trail to show.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(12, 8) }).ok).toBe(false);
    expect(movePathCells(s, s.combatants.m1!, squareCell(12, 8))).toBeNull();
  });

  test("an in-range straight drag highlights the cells along the route (origin and dest included)", () => {
    const s = placed(mech("m1", 4), squareCell(8, 8));
    const cells = movePathCells(s, s.combatants.m1!, squareCell(11, 8))!;
    expect(cells).not.toBeNull();
    // The cheapest path on an open board is the straight run — every cell from origin to dest.
    for (const x of [8, 9, 10, 11]) expect(has(cells, x, 8)).toBe(true);
    expect(cells.size).toBe(4);
  });

  test("a zero-distance drag (drop on the origin) previews just the unit's own footprint", () => {
    const s = placed(mech("big", 4, 2), squareCell(8, 8));
    const cells = movePathCells(s, s.combatants.big!, squareCell(8, 8))!;
    // No movement — the swept set is the 2×2 body it already occupies.
    expect(cells).toEqual(new Set([[8, 8], [9, 8], [8, 9], [9, 9]].map(([x, y]) => squareKey(squareCell(x!, y!)))));
  });

  test("the path routes around a blocking token, and every previewed cell is itself reachable", () => {
    // m1 at (8,8) Speed 6; a wall of obstacles straight ahead forces the path to detour.
    // `obstacle` (object-kind) is unconditionally solid regardless of mover Size/side —
    // a genuine blocker, unlike an allied `mech` (pass-through).
    let s = withCombatants(mech("m1", 6), obstacle("b1"), obstacle("b2"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(8, 8) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "b1", to: squareCell(9, 8) })).state;
    s = activate(s, "m1");
    const cells = movePathCells(s, s.combatants.m1!, squareCell(10, 8))!;
    expect(cells).not.toBeNull();
    expect(has(cells, 9, 8)).toBe(false); // the blocker's cell is never on the route
    // The preview can't disagree with the wall: every highlighted cell is a legal anchor to stand on.
    const reach = new Set(reachableForCombatant(s, s.combatants.m1!)!.keys());
    for (const key of cells) expect(reach.has(key)).toBe(true);
  });

  test("prefers a straight orthogonal run over an equal-cost diagonal zag", () => {
    const s = placed(mech("m1", 6), squareCell(8, 8));
    const anchors = movePathAnchors(s, s.combatants.m1!, squareCell(11, 8))!;
    // Pure east: a diagonal zag (e.g. via (9,9)) would tie on cost (diagonals are 1 step) but the
    // orthogonal-preferring tiebreak keeps the trail on row 8 — no gratuitous detour.
    expect(anchors.map((a) => squareKey(a as SquareCell))).toEqual(
      [8, 9, 10, 11].map((x) => squareKey(squareCell(x, 8))),
    );
  });

  test("still takes the diagonal when it is genuinely the shortest route", () => {
    const s = placed(mech("m1", 6), squareCell(8, 8));
    const anchors = movePathAnchors(s, s.combatants.m1!, squareCell(11, 11))!;
    // (11,11) is 3 diagonal steps; the orthogonal alternative costs 6 — the tiebreak never
    // overrides a real cost difference, so the pure diagonal (4 anchors) wins.
    expect(anchors).toHaveLength(4);
    expect(anchors.map((a) => squareKey(a as SquareCell))).toEqual(
      [[8, 8], [9, 9], [10, 10], [11, 11]].map(([x, y]) => squareKey(squareCell(x!, y!))),
    );
  });

  // On a player's client a masked hostile's `base.speed` is stripped to `undefined`
  // (`projection.ts`'s `MaskedCombatant`), so the Director's move planner (`CombatApp.tsx`'s
  // `planMove`/`animateMoveBudget`) can't stuff the real Speed into `turn.budget.move` when
  // tracing that unit's ALREADY-ACCEPTED move — it substitutes a generous `width + height`
  // fallback instead. This pins the domain half: `movePathAnchors` traces the WHOLE path under
  // the fallback budget even though the mover's own declared Speed is far too small to cover
  // it — mirroring exactly what `planMove` does by overwriting `turn.budget.move` first.
  test("a generous width+height fallback budget traces a full path an unknown-Speed mover's real Speed could never cover", () => {
    const s = placed(mech("m1", 2), squareCell(0, 0));
    const extent = gridExtent(s);
    const fallbackBudget = extent.width + extent.height; // the `animateMoveBudget` idiom
    const dest = squareCell(extent.width - 1, 0); // far past the real Speed-2 reach
    const turn = s.activation.turn;
    if (turn.phase !== "acting") throw new Error("expected m1 to be mid-activation (activate() above)");
    const planState = {
      ...s,
      activation: { ...s.activation, turn: { ...turn, budget: { ...turn.budget, move: fallbackBudget } } },
    };
    // Without the fallback, the real (small) Speed can't reach the destination — the same
    // move_token the server "already accepted" for a masked hostile would be rejected if
    // re-validated against the viewer's own tiny budget substitution.
    expect(movePathAnchors(s, s.combatants.m1!, dest)).toBeNull();
    // With the fallback budget standing in for the unknown real Speed, the whole path traces.
    const anchors = movePathAnchors(planState, planState.combatants.m1!, dest);
    expect(anchors).not.toBeNull();
    expect(anchors![0]).toEqual(squareCell(0, 0));
    expect(anchors![anchors!.length - 1]).toEqual(dest);
  });
});

describe("no-corner-squeeze through the reducer (decisions/0032)", () => {
  // The reported layout: a 2×2 mech (m1) anchored at (4,4), with two 1×1 obstacles flanking
  // the diagonal gap off its lower-right corner — m2 at (6,4), m3 at (4,6). (5,5) is the
  // diagonal squeeze that would slip m1's body past both. `obstacle` (object-kind,
  // unconditionally solid) keeps this a genuine geometric squeeze test; an allied `mech`
  // flanker would be pass-through (noStop), which doesn't obstruct a diagonal step at all
  // (see the "allies never gate the no-corner-squeeze rule" coverage below).
  function squeezeState(): EncounterState {
    let s = withCombatants(mech("m1", 6, 2), obstacle("m2"), obstacle("m3"));
    for (const [id, x, y] of [["m1", 4, 4], ["m2", 6, 4], ["m3", 4, 6]] as const) {
      s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: id, to: squareCell(x, y) })).state;
    }
    // m1 is the unit every squeeze test moves/inspects — it must be the one mid-turn for a real
    // PLAY move_token (and its overlay) to be legal at all; the squeeze is then a *footprint* reject.
    return activate(s, "m1");
  }

  test("move_token rejects the Size-2 diagonal squeeze between two flanking units", () => {
    const s = squeezeState();
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) });
    expect(r.ok).toBe(false); // the server wall refuses the squeeze
  });

  test("the movement-range overlay agrees with the wall (excludes the squeeze cell)", () => {
    const s = squeezeState();
    // (5,5) is an anchor m1 cannot reach, and (being its own footprint corner) is not painted
    // as a *reachable* cell beyond m1's current body either. The overlay can't disagree with the wall.
    const anchors = new Set(reachableForCombatant(s, s.combatants.m1!)!.keys());
    expect(anchors.has(squareKey(squareCell(5, 5)))).toBe(false);
  });

  test("removing one flanker lets the Size-2 mech round the now-single corner", () => {
    let s = squeezeState();
    s = unwrap(applyEncounter(s, { type: "remove_combatant", actorId: ACTOR, combatantId: "m3" })).state;
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) });
    expect(r.ok).toBe(true); // one corner is roundable; only the two-blocker squeeze is illegal
  });
});

describe("the overlay mirrors the REMAINING move budget (raw-movement-enforcement)", () => {
  /** Place + activate a PC mech so its move budget is tracked at its Speed. */
  function activatedAt(speed: number, at: SquareCell): EncounterState {
    let s = withCombatants(mech("p1", speed));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: at })).state;
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
  }

  test("after a partial move within its activation, the range shrinks to the remaining budget — and never disagrees with the wall", () => {
    let s = activatedAt(5, squareCell(8, 8)); // budget 5
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(11, 8) })).state; // spend 3
    expect(s.activation.turn.phase === "acting" && s.activation.turn.budget.move).toBe(2);
    const keys = new Set(reachableForCombatant(s, s.combatants.p1!)!.keys());
    // From the new cell (11,8) the reach is the REMAINING 2, not the full Speed 5.
    expect(keys.has(squareKey(squareCell(13, 8)))).toBe(true); // distance 2 == remaining
    expect(keys.has(squareKey(squareCell(14, 8)))).toBe(false); // distance 3 > remaining (in full Speed it would be in)
    // A key is present iff move_token accepts it — the affordance can't drift from the wall.
    const accepts = (x: number, y: number) =>
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(x, y) }).ok;
    for (let x = 9; x <= 14; x++) {
      for (let y = 6; y <= 10; y++) {
        expect(keys.has(squareKey(squareCell(x, y)))).toBe(accepts(x, y));
      }
    }
  });

  test("a unit that has exhausted its move budget shows no range (reach is null)", () => {
    let s = activatedAt(3, squareCell(8, 8)); // budget 3
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(11, 8) })).state; // spend all 3
    expect(s.activation.turn.phase === "acting" && s.activation.turn.budget.move).toBe(0);
    expect(reachableForCombatant(s, s.combatants.p1!)).toBeNull();
  });
});

describe("the overlay engages only for the unit whose turn it is (the activation wall, mirrored)", () => {
  /** Two placed PC mechs; returns the encounter before any activation. */
  function placedPair(): EncounterState {
    let s = withCombatants(mech("p1", 4), mech("p2", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(4, 4) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p2", to: squareCell(10, 10) })).state;
    return s;
  }

  test("with nobody mid-turn, NEITHER unit paints a range (no PLAY movement until a unit activates)", () => {
    const s = placedPair();
    expect(s.activation.turn.phase).toBe("idle");
    // A unit moves only during its OWN activation; before the first activate_unit the board is
    // frozen for PLAY moves (out-of-turn repositioning is EDIT `place_token`, not `move_token`).
    expect(reachableForCombatant(s, s.combatants.p1!)).toBeNull();
    expect(reachableForCombatant(s, s.combatants.p2!)).toBeNull();
  });

  test("once p1 is mid-turn, only p1 paints a range; the non-active p2 shows none and previews no path", () => {
    let s = placedPair();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
    // The active unit still has its overlay + a previewable drag path.
    expect(reachableForCombatant(s, s.combatants.p1!)).not.toBeNull();
    expect(movePathAnchors(s, s.combatants.p1!, squareCell(6, 4))).not.toBeNull();
    // The non-active unit's overlay AND drag preview vanish — the UI never invites the
    // move the reducer would reject (same `mayPlayMove` wall, surfaced as an affordance).
    expect(reachableForCombatant(s, s.combatants.p2!)).toBeNull();
    expect(reachableCells(s, s.combatants.p2!)).toBeNull();
    expect(movePathAnchors(s, s.combatants.p2!, squareCell(11, 10))).toBeNull();
    expect(movePathCells(s, s.combatants.p2!, squareCell(11, 10))).toBeNull();
  });
});

describe("object occupancy + the destroyed-object gate (destructible-objects Phase 1.4, decisions/0057)", () => {
  test("a live object AUTHORED to block movement (blocksMovement: true) blocks occupancy — same as any other placed combatant", () => {
    // A live object does NOT block unconditionally — `object()`'s default profile explicitly
    // authors `blocksMovement: true` (a Wall/Boulder shape), which is what makes this pass.
    // See the "passable objects" describe block below for the opposite case.
    let s = withCombatants(mech("m1", 4), object("wall"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "wall", to: squareCell(5, 5) })).state;
    const blocked = placements(s).some((p) => p.id === "wall");
    expect(blocked).toBe(true);
    // move_token/place_token both read the SAME `placements()`-derived blocked set —
    // a mech may not be placed onto the wall's cell while it's alive.
    const r = applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) });
    expect(r.ok).toBe(false);
  });

  test("a DESTROYED object stops blocking movement — the one explicit occupancy gate this project adds", () => {
    let s = withCombatants(mech("m1", 4), object("wall"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "wall", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "wall", status: "Destroyed" })).state;
    // Occupancy is otherwise automatic and would never stop on its own — the destroyed
    // object must be explicitly excluded from `placements()`, or it blocks forever.
    expect(placements(s).some((p) => p.id === "wall")).toBe(false);
    const r = applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) });
    expect(r.ok).toBe(true);
  });

  test("a DESTROYED object no longer path-blocks the GAMEPLAY move_token either — the destroyed-gate lives in movementContext's classifyOccupant path too, not just placements()", () => {
    // The mover-present occupancy path routes through `classifyOccupant` directly, bypassing
    // `placements()` — where an object is an
    // unconditional `"blocked"`. So the destroyed-gate must be duplicated in that branch or a
    // `move_token` would still be blocked by a wall the force-path `place_token` already lets
    // you stand on. This exercises the gameplay path the `place_token` tests above don't.
    let s = withCombatants(mech("m1", 6), object("wall"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "wall", to: squareCell(6, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    // Alive: the mech may not MOVE onto the wall's cell (classifyOccupant → "blocked").
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) }).ok).toBe(false);
    // Destroyed: the same gameplay move onto its former cell now succeeds.
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "wall", status: "Destroyed" })).state;
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) }).ok).toBe(true);
  });

  test("a DESTROYED mech/npc is UNCHANGED by this project — it still occupies its cell (out of scope here)", () => {
    let s = withCombatants(mech("m1", 4), mech("m2", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m2", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "m2", status: "Destroyed" })).state;
    // A destroyed CHARACTER's occupancy is untouched by the object gate — that's
    // wreck-conversion territory.
    expect(placements(s).some((p) => p.id === "m2")).toBe(true);
  });
});

describe("open-door occupancy (doors Phase 1, decisions/0067 — decisions 1/4/7)", () => {
  test("inert-Open containment (decision 4): a raw \"Open\" status on a NON-door object changes NOTHING — it still blocks", () => {
    let s = withCombatants(mech("m1", 4), object("wall"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "wall", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "wall", status: "Open" })).state;
    expect(placements(s).some((p) => p.id === "wall")).toBe(true);
    expect(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) }).ok).toBe(false);
  });

  test("an OPEN door exits occupancy entirely — placements() skips it, and a unit may be place_token'd INTO its cell (decision 1)", () => {
    let s = withCombatants(mech("m1", 4), door("blast-door"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "blast-door", to: squareCell(5, 5) })).state;
    // Shut: blocks, exactly like a wall.
    expect(placements(s).some((p) => p.id === "blast-door")).toBe(true);
    expect(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) }).ok).toBe(false);
    // Opened: exits occupancy — a unit may stand in the doorway.
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "blast-door", status: "Open" })).state;
    expect(placements(s).some((p) => p.id === "blast-door")).toBe(false);
    expect(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) }).ok).toBe(true);
  });

  test("an OPEN door no longer path-blocks the GAMEPLAY move_token either — same twin-gate discipline as Destroyed", () => {
    let s = withCombatants(mech("m1", 6), door("blast-door"));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "blast-door", to: squareCell(6, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    // Shut: the mech may not MOVE through the doorway.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) }).ok).toBe(false);
    // Opened: the same gameplay move now succeeds — the unit can walk through AND stand in it.
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "blast-door", status: "Open" })).state;
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) }).ok).toBe(true);
  });

  test("Destroyed × Open compose; destruction supersedes — both orders end identically passable (decision 7)", () => {
    // Order A: destroy, then open.
    let sA = withCombatants(door("d"));
    sA = unwrap(applyEncounter(sA, { type: "place_token", actorId: ACTOR, combatantId: "d", to: squareCell(5, 5) })).state;
    sA = unwrap(applyEncounter(sA, { type: "apply_status", actorId: ACTOR, combatantId: "d", status: "Destroyed" })).state;
    sA = unwrap(applyEncounter(sA, { type: "apply_status", actorId: ACTOR, combatantId: "d", status: "Open" })).state;
    expect(placements(sA).some((p) => p.id === "d")).toBe(false);

    // Order B: open, then destroy.
    let sB = withCombatants(door("d"));
    sB = unwrap(applyEncounter(sB, { type: "place_token", actorId: ACTOR, combatantId: "d", to: squareCell(5, 5) })).state;
    sB = unwrap(applyEncounter(sB, { type: "apply_status", actorId: ACTOR, combatantId: "d", status: "Open" })).state;
    sB = unwrap(applyEncounter(sB, { type: "apply_status", actorId: ACTOR, combatantId: "d", status: "Destroyed" })).state;
    expect(placements(sB).some((p) => p.id === "d")).toBe(false);
  });
});

/**
 * Passable objects + the movement seam. Two engine behaviors: (a) `objectProfile.moveCost`
 * folds into the movement closure as `max(terrainCost, objectCost)`; (b) a live
 * object/deployable that doesn't author `blocksMovement: true` exits occupancy
 * classification entirely — neither `blocked` nor `noStop` — so a mech can both
 * travel THROUGH and legally END ON its footprint (RAW: difficult terrain is
 * end-able), on both the mover-present (`movementContext`) and no-mover-fallback
 * (`placements()`) paths.
 */
describe("mech-destruction Phase 1: passable objects + moveCost (D7/D8, decisions/0064)", () => {
  test("a live object WITHOUT blocksMovement:true is excluded from placements() (the no-mover fallback path)", () => {
    let s = withCombatants(object("smoke", 1, { cover: "soft" }));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "smoke", to: squareCell(5, 5) })).state;
    expect(placements(s).some((p) => p.id === "smoke")).toBe(false);
  });

  test("a mech may be PLACED onto a passable object's cell (place_token, force-apply path)", () => {
    let s = withCombatants(mech("m1", 4), object("smoke", 1, { cover: "soft" }));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "smoke", to: squareCell(5, 5) })).state;
    const r = applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) });
    expect(r.ok).toBe(true);
  });

  test("a mech may MOVE onto AND END on a passable object's cell (move_token, gameplay path) — footprintEndpointFits agrees with placement", () => {
    let s = withCombatants(mech("m1", 4), object("smoke", 1, { cover: "soft" }));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "smoke", to: squareCell(6, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    // Smoke is walk-through-and-endable, honoring its own authored `blocksMovement`-less profile.
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) });
    expect(r.ok).toBe(true);
  });

  test("wall/boulder (blocksMovement: true) still block placement AND movement — unchanged by D8", () => {
    let s = withCombatants(mech("m1", 4), object("wall", 1, { blocksMovement: true, blocksSight: true, cover: "hard" }));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "wall", to: squareCell(5, 5) })).state;
    expect(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) }).ok).toBe(false);
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) }).ok).toBe(false);
  });

  test("a DESTROYED passable object costs nothing — the moveCost fold reads only live objects", () => {
    // A single ADJACENT step directly onto the wreck's own cell (5,5)→(6,5) — deliberately
    // one step, not a multi-step route, so there's no diagonal detour around the object to
    // muddy the assertion (a square grid's diagonals cost the same as orthogonal steps).
    // Speed 2: alive, entering the wreck's cell costs 3 > budget 2 — out of reach.
    let s = withCombatants(mech("m1", 2), object("wreck", 1, { blocksMovement: false, moveCost: 3 }));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "wreck", to: squareCell(6, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) }).ok).toBe(false);
    // Destroyed: the wreck's cost vanishes — the same move now costs the ordinary 1,
    // well within budget 2.
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "wreck", status: "Destroyed" })).state;
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) }).ok).toBe(true);
  });

  test("moveCost folds as max(terrainCost, objectCost) — the higher of the two always governs", () => {
    // Terrain cost 3 at (5,5), object cost 2 on the SAME cell ⇒ max = 3 (terrain wins).
    let s = withCombatants(mech("m1", 10), object("wreckLow", 1, { blocksMovement: false, moveCost: 2 }));
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(5, 5), terrain: customTerrainCell({ moveCost: 3 }) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "wreckLow", to: squareCell(5, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    let r = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) }));
    const turn1 = r.state.activation.turn;
    expect(turn1.phase === "acting" && turn1.budget.move).toBe(7); // budget 10 - cost 3 (terrain wins over object's 2)

    // Terrain cost 1 (open ground), object cost 4 on the SAME cell ⇒ max = 4 (object wins).
    let s2 = withCombatants(mech("m1", 10), object("wreckHigh", 1, { blocksMovement: false, moveCost: 4 }));
    s2 = unwrap(applyEncounter(s2, { type: "place_token", actorId: ACTOR, combatantId: "wreckHigh", to: squareCell(5, 5) })).state;
    s2 = unwrap(applyEncounter(s2, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 5) })).state;
    s2 = unwrap(applyEncounter(s2, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    const r2 = unwrap(applyEncounter(s2, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) }));
    const turn2 = r2.state.activation.turn;
    expect(turn2.phase === "acting" && turn2.budget.move).toBe(6); // budget 10 - cost 4 (object wins over terrain's implicit 1)
  });
});

/**
 * The mover-relative occupancy classification (`classifyOccupant`,
 * `packages/domain/src/encounter/movement.ts`) — RAW Core p.62 OBSTRUCTION.
 * `movementContext` is the ONLY place these tiers are composed; the
 * reducer (`move_token`/`place_token`) and the overlay/preview helpers above all
 * read the same seam, so these tests exercise both through the reducer and the
 * overlay reads directly.
 */
describe("movement-pass-through: mover-relative occupancy classification (RAW Core p.62 OBSTRUCTION)", () => {
  const has = (cells: Set<string>, x: number, y: number) => cells.has(squareKey(squareCell(x, y)));

  /** Place a combatant via `place_token` (first placement, budget-exempt) and activate it. */
  function placedAndActive(s: EncounterState, id: string, at: SquareCell): EncounterState {
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: id, to: at })).state;
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
  }

  test("an ally in a corridor is transparent to travel — the mover threads through to a clear cell beyond, charged the TRUE path cost", () => {
    let s = withCombatants(mech("m1", 4), mech("a1", 0));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "a1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    // (10,8) is Chebyshev distance 2 straight through the ally's cell (9,8) — RAW charges
    // the TRUE path distance, not "company" for threading past an ally.
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(10, 8) });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.value.state.combatants["m1"]!.pos).toEqual(squareCell(10, 8));
    const turn = r.value.state.activation.turn;
    expect(turn.phase === "acting" && turn.budget.move).toBe(2); // budget 4 - cost 2
  });

  test("a mover cannot END a movement on an ally's cell, even though it may pass through it", () => {
    let s = withCombatants(mech("m1", 4), mech("a1", 0));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "a1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(9, 8) });
    expect(r.ok).toBe(false);
  });

  test("a strictly-smaller hostile character is transparent to travel, but the mover still can't end overlapping its footprint", () => {
    // m1 is a Size-2 mech (anchor min-corner, covers a 2×2 block); h1 is a Size-1 hostile
    // NPC directly in its path. Size-1 < Size-2 ⇒ noStop (RAW: pass through a smaller hostile).
    let s = withCombatants(mech("m1", 6, 2), npc("h1", 0, 1));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "h1", to: squareCell(7, 4) })).state;
    s = placedAndActive(s, "m1", squareCell(4, 4));
    // Anchor (6,4)'s 2×2 footprint is {(6,4),(7,4),(6,5),(7,5)} — it overlaps h1's cell (7,4)
    // mid-path, legally (transparent), but (8,4)'s footprint {(8,4),(9,4),(8,5),(9,5)} is clear.
    const beyond = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(8, 4) });
    expect(beyond.ok).toBe(true);
    if (beyond.ok) {
      expect(beyond.value.state.combatants["m1"]!.pos).toEqual(squareCell(8, 4));
      const turn = beyond.value.state.activation.turn;
      expect(turn.phase === "acting" && turn.budget.move).toBe(2); // budget 6 - cost 4
    }
    // Can't END with the footprint still overlapping h1's cell.
    const overlapping = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 4) });
    expect(overlapping.ok).toBe(false);
  });

  test("an equal-or-greater-Size hostile character path-blocks like a solid obstacle (forces a detour)", () => {
    let s = withCombatants(mech("m1", 6), npc("h1", 4, 1)); // both Size 1
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "h1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    // A direct move onto the hostile's cell is rejected (it's `blocked`, not `noStop`).
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(9, 8) }).ok).toBe(false);
    // The path to a cell beyond it must detour — the hostile's cell is never on the route,
    // and every previewed cell is itself a reachable (legal) anchor, exactly like an inert obstacle.
    const cells = movePathCells(s, s.combatants.m1!, squareCell(10, 8))!;
    expect(cells).not.toBeNull();
    expect(has(cells, 9, 8)).toBe(false);
    const reach = new Set(reachableForCombatant(s, s.combatants.m1!)!.keys());
    for (const key of cells) expect(reach.has(key)).toBe(true);
  });

  test("no legal route exists when equal-Size hostiles fully box the mover in", () => {
    let s = withCombatants(
      mech("m1", 4),
      npc("h1", 0, 1),
      npc("h2", 0, 1),
      npc("h3", 0, 1),
      npc("h4", 0, 1),
      npc("h5", 0, 1),
      npc("h6", 0, 1),
      npc("h7", 0, 1),
      npc("h8", 0, 1),
    );
    const ring: [string, number, number][] = [
      ["h1", 7, 7], ["h2", 8, 7], ["h3", 9, 7],
      ["h4", 7, 8], ["h5", 9, 8],
      ["h6", 7, 9], ["h7", 8, 9], ["h8", 9, 9],
    ];
    for (const [id, x, y] of ring) {
      s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: id, to: squareCell(x, y) })).state;
    }
    s = placedAndActive(s, "m1", squareCell(8, 8));
    // Every neighbour is an equal-Size hostile (`blocked`) — no route out at all.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(10, 8) }).ok).toBe(false);
    expect(reachableForCombatant(s, s.combatants.m1!)!.size).toBe(1); // only its own cell (cost 0)
  });

  test("a Size-2 mover sweeps THROUGH a Size-1 ally's footprint mid-path, but can't end overlapping it", () => {
    let s = withCombatants(mech("m1", 6, 2), mech("a1", 0, 1));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "a1", to: squareCell(7, 4) })).state;
    s = placedAndActive(s, "m1", squareCell(4, 4));
    const beyond = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(8, 4) });
    expect(beyond.ok).toBe(true); // threads through a1's footprint mid-path (ally ⇒ noStop)
    const overlapping = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 4) });
    expect(overlapping.ok).toBe(false); // can't END overlapping the ally's cell (7,4)
  });

  // A drone is a pass-through-ally/strictly-smaller-hostile occupant (`isCharacterKind`
  // includes it) — a mech threads
  // through it mid-path (Size 1 mover, Size 0.5 drone ⇒ strictly-smaller-hostile
  // "noStop" tier), but can't END its move overlapping the drone's cell.
  test("a strictly-smaller hostile drone is transparent to travel, but the mover still can't end overlapping its cell", () => {
    let s = withCombatants(mech("m1", 4), drone("d1")); // d1: default null ⇒ npc side, hostile to m1
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(10, 8) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.state.combatants["m1"]!.pos).toEqual(squareCell(10, 8));
    // Can't END on the drone's own cell.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(9, 8) }).ok).toBe(false);
  });

  test("an ALLIED drone is likewise transparent to travel (same-side tier), and still not a legal end cell", () => {
    let s = withCombatants(mech("m1", 4), drone("d1", "slot-1")); // controllerSlotId set ⇒ sideOf "pc", same side as m1
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "d1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(10, 8) }).ok).toBe(true);
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(9, 8) }).ok).toBe(false);
  });

  test("a pilot-kind occupant is transparent to any non-pilot mover, even a hostile equal-Size one (RAW: unmounted humans)", () => {
    // m1 (npc kind) and h1 (pilot kind) have differing sides (sideOf npc = "npc", sideOf pilot =
    // "pc") and equal Size — the ordinary hostile rule would block, but the pilot clause overrides.
    let s = withCombatants(npc("m1", 4, 1), pilot("h1", 0, 1));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "h1", to: squareCell(9, 8) })).state;
    // m1 is NPC-side — the fresh encounter opens on the PC side, so flip whose
    // turn it is before activate_unit will accept an NPC-side combatant.
    s = { ...s, activation: { ...s.activation, activeSide: "npc" } };
    s = placedAndActive(s, "m1", squareCell(8, 8));
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(10, 8) }).ok).toBe(true);
    // Still can't END on the pilot's cell — transparent to travel, not to stopping.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(9, 8) }).ok).toBe(false);
  });

  test("undo of a move through transparent occupancy round-trips exactly — no new step shapes", () => {
    let s = withCombatants(mech("m1", 4), mech("a1", 0));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "a1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    const before = s;
    const fwd = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(10, 8) }));
    expect(fwd.inverse.type).toBe("restore_pos"); // the existing inverse shape — nothing new
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(before);
  });

  test("the overlay paints cells beyond an ally, and never the ally's own cell as a stop", () => {
    let s = withCombatants(mech("m1", 4), mech("a1", 0));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "a1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    const keys = new Set(reachableForCombatant(s, s.combatants.m1!)!.keys());
    expect(keys.has(squareKey(squareCell(9, 8)))).toBe(false); // ally's cell never a legal stop
    expect(keys.has(squareKey(squareCell(10, 8)))).toBe(true); // beyond it, within budget 4
  });

  test("the drag preview sweeps through an ally's cell mid-path, even though it's never a legal drop", () => {
    let s = withCombatants(mech("m1", 4), mech("a1", 0));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "a1", to: squareCell(9, 8) })).state;
    s = placedAndActive(s, "m1", squareCell(8, 8));
    const cells = movePathCells(s, s.combatants.m1!, squareCell(10, 8))!;
    expect(cells).not.toBeNull();
    expect(has(cells, 9, 8)).toBe(true); // swept mid-path — contrast with the equal-Size-hostile detour test above
    const anchors = new Set(reachableForCombatant(s, s.combatants.m1!)!.keys());
    expect(anchors.has(squareKey(squareCell(9, 8)))).toBe(false); // yet never a legal stop
  });

  test("allies no longer gate the no-corner-squeeze rule (movement-pass-through widens decisions/0032)", () => {
    // The same layout as the no-corner-squeeze suite, but the flanking units are ALLIES (not
    // the unconditionally-solid `obstacle` used there) — allies never obstruct, including for
    // the corner-squeeze geometry, so the Size-2 diagonal squeeze legally succeeds.
    let s = withCombatants(mech("m1", 6, 2), mech("m2", 4, 1), mech("m3", 4, 1));
    for (const [id, x, y] of [["m1", 4, 4], ["m2", 6, 4], ["m3", 4, 6]] as const) {
      s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: id, to: squareCell(x, y) })).state;
    }
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) });
    expect(r.ok).toBe(true);
  });
});

describe("classifyOccupant's co-location exemption widened to a marker FAMILY (`allied-mech-riding` Phase 1, `decisions/0080`) — a hand-built `Riding`/`Ridden` pair, mirroring the `Jockeying`/`Jockeyed` tier-3 exemption above without touching a single existing test in this file", () => {
  test("a Riding rider and its Ridden carrier are mutually `noStop`, in EITHER direction — even hostile-sided, proving the tier-3 partner exemption itself fires (not merely tier-4's same-side rule or tier-2's pilot-transparency)", () => {
    // Deliberately HOSTILE sides + a carrier equal-or-greater Size than the rider, so
    // WITHOUT the marker-family exemption this pair would classify `"blocked"` in the
    // rider→carrier direction (ordinary hostile-Size rule) — the same proof shape
    // Jockey's own tier-3 doc comment uses. (Real allied riding is same-side; this fixture
    // is deliberately off-spec to isolate the mechanism — legality is enforced elsewhere,
    // not by this predicate.)
    const rider: Combatant = { ...pilot("rider", 4, 0.5), pos: squareCell(3, 0), statuses: [{ name: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "carrier" }] };
    const carrier: Combatant = { ...npc("carrier", 4, 1), pos: squareCell(3, 0), statuses: [{ name: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "rider" }] };
    // rider→carrier: occupant (carrier) isn't pilot-kind, and sides mismatch, so only the
    // widened tier-3 partner check can produce `noStop` here.
    expect(classifyOccupant(rider, carrier)).toBe("noStop");
    // carrier→rider: occupant (rider) IS pilot-kind, so tier-2's pilot-transparency
    // rule already independently guarantees `noStop` here too (the same
    // shape Jockey's carrier→rider direction has) — asserted for symmetry/completeness.
    expect(classifyOccupant(carrier, rider)).toBe("noStop");
  });

  test("an UNPAIRED hostile mech and pilot of the same shape fall back to the ordinary hostile-Size rule — the exemption is scoped to the EXACT partner pointer, not a blanket pass for any Riding/Ridden-shaped statuses", () => {
    const rider: Combatant = { ...pilot("rider", 4, 0.5), pos: squareCell(3, 0), statuses: [] };
    const carrier: Combatant = { ...npc("carrier", 4, 1), pos: squareCell(3, 0), statuses: [] };
    // rider→carrier without any marker: hostile, carrier Size 1 not < rider Size 0.5 ⇒ blocked.
    expect(classifyOccupant(rider, carrier)).toBe("blocked");
  });

  test("a Riding/Ridden pair whose `partner` points at a THIRD party (not each other) is NOT exempted — the check is the exact pointed-at partner, never \"any co-location marker present\"", () => {
    const rider: Combatant = { ...pilot("rider", 4, 0.5), pos: squareCell(3, 0), statuses: [{ name: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "someone-else" }] };
    const carrier: Combatant = { ...npc("carrier", 4, 1), pos: squareCell(3, 0), statuses: [{ name: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "someone-else-too" }] };
    expect(classifyOccupant(rider, carrier)).toBe("blocked");
  });
});

describe("Blademaster's Feint and Trip (`t_duelist:2`)", () => {
  const marked = (c: Combatant, name: string, partner: string): Combatant => ({ ...c, statuses: [{ name, expiry: { kind: "until_removed" }, partner }] });

  test("Trip makes only the partnered character's space pass-through", () => {
    const mover = marked(mech("m1", 4, 1), TRIPPING_STATUS, "h1");
    expect(classifyOccupant(mech("m1", 4, 1), npc("h1", 4, 1))).toBe("blocked");
    expect(classifyOccupant(mover, npc("h1", 4, 1))).toBe("noStop");
    expect(classifyOccupant(mover, npc("h2", 4, 1))).toBe("blocked");
  });

  test("a Feinting mover has no engagement stop, and its Feint names only its partner", () => {
    const hostile: Combatant = { ...npc("h1", 4, 1), pos: squareCell(3, 3) };
    const at = (m: Combatant): Combatant => ({ ...m, pos: squareCell(0, 0) });
    const plain = withCombatants(at(mech("m1", 4)), hostile);
    const feinting = withCombatants(at(marked(mech("m1", 4), FEINTING_STATUS, "h1")), hostile);
    expect(movementContext(worldFor(plain), plain, "m1").stopsAt).toBeDefined();
    expect(movementContext(worldFor(feinting), feinting, "m1").stopsAt).toBeUndefined();
    expect(feintedBy(feinting.combatants["m1"]!, "h1")).toBe(true);
    expect(feintedBy(feinting.combatants["m1"]!, "h2")).toBe(false);
  });
});

describe("classifyOccupant — Prowling mover passes through ENEMY spaces (`ll0-dsl-primitives-7`, Infiltrator's Prowl)", () => {
  const prowl = (c: Combatant): Combatant => ({ ...c, statuses: [{ name: PROWLING_STATUS, expiry: { kind: "until_removed" } }] });

  test("an equal-Size hostile that would BLOCK an ordinary mover becomes noStop for a Prowling mover", () => {
    const mover = prowl(mech("m1", 4, 1));
    const hostile = npc("h1", 4, 1); // same side as an NPC → hostile to a pc mech, equal Size ⇒ ordinarily blocked
    expect(classifyOccupant(mech("m1", 4, 1), hostile)).toBe("blocked"); // control: without Prowling, blocked
    expect(classifyOccupant(mover, hostile)).toBe("noStop"); // Prowling ⇒ pass through
  });

  test("a LARGER hostile (Size 2 vs mover Size 1) — ordinarily blocked — is also pass-through for a Prowling mover", () => {
    const mover = prowl(mech("m1", 4, 1));
    const bigHostile = npc("h1", 4, 2);
    expect(classifyOccupant(mech("m1", 4, 1), bigHostile)).toBe("blocked");
    expect(classifyOccupant(mover, bigHostile)).toBe("noStop");
  });

  test("Prowling is scoped to ENEMY spaces — it does NOT change a same-side occupant (already noStop, never mis-flipped to blocked)", () => {
    const mover = prowl(mech("m1", 4, 1));
    const ally = mech("a1", 4, 1); // same side (both pc mechs)
    expect(classifyOccupant(mover, ally)).toBe("noStop");
  });

  /**
   * An object is an obstruction for EVERYONE, and Prowling is not
   * an exception to that. RAW grants passage through "enemy **spaces**" (Core p.99) — a statement
   * about hostile *characters*; objects are obstructions (Core pp.62-63) and RAW prints no
   * object carve-out, so the `!isCharacterKind` clause is checked AHEAD of the Prowling one.
   *
   * Reversing that order makes the outcome depend on whether the mover and the
   * object happen to disagree on side — so this is asserted from BOTH sides, because a
   * one-sided test passes under the reversed ordering too. Every case pairs the object against a
   * live hostile CHARACTER control at the same call, so a green result can't come from Prowling
   * having silently stopped working altogether.
   */
  const prowlObjectCases: Array<[label: string, moverSide: "pc" | "npc", objectSide: "pc" | "npc"]> = [
    ["a PC Prowler vs GM scenery (a wall)", "pc", "npc"],
    ["an NPC Prowler vs a PC-deployed cover section", "npc", "pc"],
    ["a PC Prowler vs their OWN deployed cover", "pc", "pc"],
    ["an NPC Prowler vs an NPC-deployed cover", "npc", "npc"],
  ];

  for (const [label, moverSide, objectSide] of prowlObjectCases) {
    test(`an object BLOCKS a Prowling mover — ${label}`, () => {
      const mover = prowl(moverSide === "pc" ? mech("m1", 4, 1) : npc("m1", 4, 1));
      const wall = object("w1");
      const sided: Combatant = { ...wall, base: { ...wall.base, allegiance: objectSide } };
      // The control: a hostile CHARACTER at the same call still passes through, so a "blocked"
      // verdict below is the object clause firing, not Prowling having stopped working.
      const hostileCharacter = moverSide === "pc" ? npc("h1", 4, 1) : mech("h1", 4, 1);
      expect(classifyOccupant(mover, hostileCharacter)).toBe("noStop");
      expect(classifyOccupant(mover, sided)).toBe("blocked");
    });
  }
});

/**
 * `classifyOccupant` — Trampling (`npc-features-fielded-roster` Phase 5.1, the Cataphract's
 * Trample Trait, Core p.297: "ignores engagement; passes through … occupied spaces"). Mirrors
 * the Prowling describe block above's structure but proves the wider, side-blind exemption:
 * Trampling clears a CHARACTER occupant regardless of side (Prowling only clears hostiles).
 */
describe("classifyOccupant — Trampling mover passes through EVERY character occupant, side-blind (`npc-features-fielded-roster` Phase 5.1)", () => {
  const trample = (c: Combatant): Combatant => ({ ...c, statuses: [{ name: "Trampling", expiry: { kind: "until_removed" } }] });

  test("an equal-Size HOSTILE that would BLOCK an ordinary mover becomes noStop for a Trampling mover", () => {
    const mover = trample(mech("m1", 4, 1));
    const hostile = npc("h1", 4, 1); // same Size, opposite side ⇒ ordinarily blocked
    expect(classifyOccupant(mech("m1", 4, 1), hostile)).toBe("blocked"); // control: without Trampling, blocked
    expect(classifyOccupant(mover, hostile)).toBe("noStop");
  });

  test("an ALLIED character — already noStop for an ordinary mover — stays noStop for a Trampling mover (RAW grants no side restriction, unlike Prowling)", () => {
    const mover = trample(mech("m1", 4, 1));
    const ally = mech("a1", 4, 1); // same side
    expect(classifyOccupant(mech("m1", 4, 1), ally)).toBe("noStop"); // control: same-side is already noStop without Trampling
    expect(classifyOccupant(mover, ally)).toBe("noStop");
  });

  test("an object is UNCHANGED — still unconditionally blocked for a Trampling mover, same as an ordinary one (RAW's 'occupied spaces' names characters, not props)", () => {
    const mover = trample(mech("m1", 4, 1));
    const wall = object("w1");
    expect(classifyOccupant(mech("m1", 4, 1), wall)).toBe("blocked");
    expect(classifyOccupant(mover, wall)).toBe("blocked");
  });

  test("no Trampling marker — unchanged verdict: an equal-Size hostile is blocked, exactly like the control above", () => {
    const mover = mech("m1", 4, 1); // no status at all
    const hostile = npc("h1", 4, 1);
    expect(classifyOccupant(mover, hostile)).toBe("blocked");
  });
});

/**
 * The status-driven voluntary-movement bar (`voluntaryMoveBar`, RAW Core pp.77-78).
 * Immobilized / Stunned / Shut Down / Down and Out bar a carrier's OWN-turn `move_token`
 * outright, and the SAME wall (folded into `mayPlayMove`) zeroes the overlay's
 * `reachableForCombatant`/`movePathAnchors` for that carrier. Slowed is deliberately absent
 * from this suite — it only restricts the FORM of a move (no bar), and its "own turn only"
 * clause is vacuously satisfied by the activation wall (see the dedicated regression test
 * below).
 */
describe("voluntaryMoveBar — the status-driven movement gate (status-movement-gates Phase 1, RAW pp.77-78)", () => {
  /** Place + activate a PC mech so a real PLAY move_token is otherwise legal. */
  function activatedAt(speed: number, at: SquareCell): EncounterState {
    let s = withCombatants(mech("p1", speed));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: at })).state;
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p1" })).state;
  }

  function withStatus(s: EncounterState, id: string, status: string): EncounterState {
    return unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: id, status })).state;
  }

  const barredCases: Array<[name: string, status: string]> = [
    ["Immobilized", IMMOBILIZED_STATUS],
    ["Stunned", "Stunned"],
    ["Shut Down (the isStunned composite)", SHUT_DOWN_STATUS],
    ["Down and Out", DOWN_AND_OUT_STATUS],
  ];

  for (const [label, status] of barredCases) {
    test(`${label} bars a real move_token on the carrier's OWN turn, with a reason (not the "not your turn" phrasing)`, () => {
      let s = activatedAt(4, squareCell(8, 8));
      s = withStatus(s, "p1", status);
      const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(9, 8) });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.message).not.toMatch(/turn \(only the active unit moves/); // not the turn-mismatch phrasing
        expect(r.error.message).toContain("p1"); // fog-of-war-safe: names only the mover
        expect(r.error.message).not.toContain("undefined");
      }
    });

    test(`${label} zeroes the overlay for the barred carrier (reachableForCombatant/movePathAnchors mirror the wall)`, () => {
      let s = activatedAt(4, squareCell(8, 8));
      s = withStatus(s, "p1", status);
      expect(reachableForCombatant(s, s.combatants.p1!)).toBeNull();
      expect(movePathAnchors(s, s.combatants.p1!, squareCell(9, 8))).toBeNull();
      expect(voluntaryMoveBar(s.combatants.p1!)).not.toBeNull();
    });
  }

  test("the D&O mirror (the PIN): voluntaryMoveBar's Down-and-Out arm encodes isStunned(actor) || hasStatus(DOWN_AND_OUT_STATUS) — identical to checkActorStatusLegality's can't-act classification", () => {
    // A carrier with ONLY "Down and Out" (no Stunned/Shut Down) is still barred — the
    // raw-name half of the OR, exercised independently of the isStunned() composite.
    let s = activatedAt(4, squareCell(8, 8));
    s = withStatus(s, "p1", DOWN_AND_OUT_STATUS);
    expect(voluntaryMoveBar(s.combatants.p1!)).not.toBeNull();
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(9, 8) }).ok).toBe(false);
  });

  test("GM force-tier place_token still repositions a barred (Immobilized) carrier — untouched by design", () => {
    let s = activatedAt(4, squareCell(8, 8));
    s = withStatus(s, "p1", IMMOBILIZED_STATUS);
    const r = applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(9, 8) });
    expect(r.ok).toBe(true);
  });

  test("Slowed does NOT bar a move_token — it only restricts a move's FORM (no Boost/crawl-cost, out of Phase 1 scope), never bars it outright", () => {
    let s = activatedAt(4, squareCell(8, 8));
    s = withStatus(s, "p1", SLOWED_STATUS);
    expect(voluntaryMoveBar(s.combatants.p1!)).toBeNull();
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(9, 8) }).ok).toBe(true);
  });

  test('Slowed\'s "own turn only" clause is vacuously satisfied (regression pin) — a Slowed carrier that is NOT the acting unit still can\'t move at all, same as any other unit', () => {
    let s = withCombatants(mech("p1", 4), mech("p2", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(4, 4) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p2", to: squareCell(10, 10) })).state;
    s = withStatus(s, "p1", SLOWED_STATUS);
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "p2" })).state; // p2's turn, not p1's
    expect(reachableForCombatant(s, s.combatants.p1!)).toBeNull(); // Slowed AND not its turn — still null
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(5, 4) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/turn \(only the active unit moves/); // the pre-existing activation wall, not the status bar
  });
});

/**
 * The Prone crawl-cost rider on the `moveCost`
 * closure in {@link movementContext} (RAW Core p.77: "PRONE characters ... count as
 * moving in difficult terrain"). One seam feeds both the reducer's `move_token`
 * charge and the overlay's `reachableForCombatant`/`movePathAnchors` reach, so they
 * can never drift apart — every assertion below either reads the closure directly or
 * cross-checks it against the reducer/overlay it feeds.
 */
/** The Ignore Difficult Terrain carve-out on the same `moveCost` closure (Bulwark Mods, Juggernaut 3). */
describe("Ignore Difficult Terrain — the moveCost carve-out", () => {
  function onDifficult(status?: string): EncounterState {
    let s = withCombatants(mech("p1", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(8, 8) })).state;
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(9, 8), terrain: customTerrainCell({ moveCost: 2 }) })).state;
    return status === undefined ? s : unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "p1", status })).state;
  }

  test("a mover carrying it pays 1 on authored difficult terrain; without it, 2", () => {
    expect(movementContext(worldFor(onDifficult(IGNORE_DIFFICULT_TERRAIN_STATUS)), onDifficult(IGNORE_DIFFICULT_TERRAIN_STATUS), "p1").moveCost!(squareCell(9, 8))).toBe(1);
    expect(movementContext(worldFor(onDifficult()), onDifficult(), "p1").moveCost!(squareCell(9, 8))).toBe(2);
  });

  test("two difficult spaces in a row sum to 2 with the status, 4 without", () => {
    const walk = (s0: EncounterState) => {
      const s = unwrap(applyEncounter(s0, { type: "set_terrain", actorId: ACTOR, cell: squareCell(10, 8), terrain: customTerrainCell({ moveCost: 2 }) })).state;
      return movementContext(worldFor(s), s, "p1");
    };
    const withIt = walk(onDifficult(IGNORE_DIFFICULT_TERRAIN_STATUS));
    const without = walk(onDifficult());
    expect(withIt.moveCost!(squareCell(9, 8)) + withIt.moveCost!(squareCell(10, 8))).toBe(2);
    expect(without.moveCost!(squareCell(9, 8)) + without.moveCost!(squareCell(10, 8))).toBe(4);
  });

  test("a Prone mover carrying it still pays the crawl floor of 2", () => {
    const s = unwrap(applyEncounter(onDifficult(IGNORE_DIFFICULT_TERRAIN_STATUS), { type: "apply_status", actorId: ACTOR, combatantId: "p1", status: "Prone" })).state;
    expect(movementContext(worldFor(s), s, "p1").moveCost!(squareCell(9, 8))).toBe(2);
  });
});

describe("Prone crawl cost — the moveCost closure wrap (status-movement-gates Phase 2, RAW p.77)", () => {
  function withStatus(s: EncounterState, id: string, status: string): EncounterState {
    return unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: id, status })).state;
  }

  test("a Prone mover pays the difficult-terrain floor (2) on open ground — not a +1 stack on top of terrain's own cost (1)", () => {
    let s = withCombatants(mech("p1", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(8, 8) })).state;
    s = withStatus(s, "p1", "Prone");
    const ctx = movementContext(worldFor(s), s, "p1");
    expect(ctx.moveCost!(squareCell(9, 8))).toBe(2); // max(1, 2) = 2
  });

  test("a Prone mover still pays exactly 2 on AUTHORED difficult terrain (moveCost 2) — max(2, 2), never a stacked 3 or 4", () => {
    let s = withCombatants(mech("p1", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(8, 8) })).state;
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(9, 8), terrain: customTerrainCell({ moveCost: 2 }) })).state;
    s = withStatus(s, "p1", "Prone");
    const ctx = movementContext(worldFor(s), s, "p1");
    expect(ctx.moveCost!(squareCell(9, 8))).toBe(2); // NOT 3 (2+1) or 4 (2*2)
  });

  test("a non-Prone mover pays ordinary terrain cost — the Prone rider does not leak onto other movers or a Prone-free carrier", () => {
    let s = withCombatants(mech("p1", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(8, 8) })).state;
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(9, 8), terrain: customTerrainCell({ moveCost: 2 }) })).state;
    const ctx = movementContext(worldFor(s), s, "p1");
    expect(ctx.moveCost!(squareCell(8, 8))).toBe(1); // open ground, unchanged
    expect(ctx.moveCost!(squareCell(9, 8))).toBe(2); // authored difficult, unchanged — no Prone rider
  });

  test("merely-Slowed (non-Prone) mover pays normal cost — the rider is keyed on Prone specifically, not isSlowed()", () => {
    let s = withCombatants(mech("p1", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(8, 8) })).state;
    s = withStatus(s, "p1", SLOWED_STATUS);
    const ctx = movementContext(worldFor(s), s, "p1");
    expect(ctx.moveCost!(squareCell(9, 8))).toBe(1);
  });

  test("the overlay reach shrinks identically for a Prone mover — the SAME closure feeds reachableForCombatant and the reducer's move_token charge", () => {
    let s = withCombatants(mech("p1", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "p1", to: squareCell(8, 8) })).state;
    s = withStatus(s, "p1", "Prone");
    s = activate(s, "p1");
    // Speed 4, but every cell costs 2 while Prone -> only Chebyshev distance <= 2 is in reach
    // (vs. distance <= 4 for a non-Prone Speed-4 mover, per the earlier reachableForCombatant suite).
    const keys = new Set(reachableForCombatant(s, s.combatants.p1!)!.keys());
    expect(keys.has(squareKey(squareCell(10, 8)))).toBe(true); // distance 2, cost 2*2=4 == budget
    expect(keys.has(squareKey(squareCell(11, 8)))).toBe(false); // distance 3, cost 2*3=6 > budget

    // The reducer's move_token charges the identical cost: the distance-2 destination
    // it just painted as reachable is accepted and exhausts the budget exactly.
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "p1", to: squareCell(10, 8) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const turn = r.value.state.activation.turn;
      if (turn.phase === "acting") expect(turn.budget.move).toBe(0); // 2 cells * cost 2 = 4, all spent
    }
  });
});

/**
 * The Terraforming mover's ENDPOINT exemptions.
 *
 * The traversal half (drives through rock, ignores edge walls) is covered by
 * `@lancer-vtt/rules`' `bulldoze.test.ts`; this suite covers the endpoint half, which
 * traversal tests cannot see. Routing rock into `noStop` instead lets the rig grind THROUGH a
 * boulder but not park within Size 4 of one — on a rubble-strewn map that excludes nearly
 * every anchor it could otherwise reach, while every traversal test stays green.
 *
 * The occupant endpoint is the next describe block: it is exempt only on the rig's own
 * `move_token`, not on every walk as terrain is.
 */
describe("terraformer-encounter: a Terraforming mover's endpoint legality", () => {
  const TERRAFORMING = "Terraforming";
  const has = (keys: Set<string>, x: number, y: number) => keys.has(squareKey(squareCell(x, y)));

  function withStatus(s: EncounterState, id: string, status: string): EncounterState {
    return unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: id, status })).state;
  }

  /** A Speed-6 Size-1 rig at (5,5) with a solid rock outcrop two cells east at (7,5). */
  function rigVsRock(terraforming: boolean): EncounterState {
    let s = withCombatants(mech("rig", 6));
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(7, 5), terrain: customTerrainCell({ blocksMovement: true }) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: squareCell(5, 5) })).state;
    if (terraforming) s = withStatus(s, "rig", TERRAFORMING);
    return activate(s, "rig");
  }

  test("solid terrain is not in `blocked` OR `noStop` for a Terraforming mover — it is not an obstacle in any sense", () => {
    const s = rigVsRock(true);
    const ctx = movementContext(worldFor(s), s, "rig");
    expect(ctx.blocked.has(squareKey(squareCell(7, 5)))).toBe(false);
    expect(ctx.noStop?.has(squareKey(squareCell(7, 5))) ?? false).toBe(false);
  });

  test("the rig may END its move standing where a rock outcrop was — the sweep clears the destination footprint in the same move", () => {
    const s = rigVsRock(true);
    expect(has(new Set(reachableForCombatant(s, s.combatants.rig!)!.keys()), 7, 5)).toBe(true);
    // The reducer agrees with the overlay — one seam, so a paintable cell is an acceptable drop.
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: squareCell(7, 5) }).ok).toBe(true);
  });

  test("the CONTROL: an ordinary mover is still refused that same cell, so the test above is attributable to the status and not to rock being toothless", () => {
    const s = rigVsRock(false);
    const ctx = movementContext(worldFor(s), s, "rig");
    expect(ctx.blocked.has(squareKey(squareCell(7, 5)))).toBe(true);
    expect(has(new Set(reachableForCombatant(s, s.combatants.rig!)!.keys()), 7, 5)).toBe(false);
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: squareCell(7, 5) }).ok).toBe(false);
  });

  test("a full-height (blocksFlight) cell is exempt too — the flyer carve-out is about clearance overhead, which a ground rig demolishing at ground level does not have", () => {
    let s = withCombatants(mech("rig", 6));
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(7, 5), terrain: customTerrainCell({ blocksMovement: true, blocksFlight: true }) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: squareCell(5, 5) })).state;
    s = activate(withStatus(s, "rig", TERRAFORMING), "rig");
    expect(has(new Set(reachableForCombatant(s, s.combatants.rig!)!.keys()), 7, 5)).toBe(true);
  });

  test("difficult terrain still costs the rig full price — ruling: it grinds, it does not float (the exemption is solidity, never cost)", () => {
    let s = withCombatants(mech("rig", 6));
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(6, 5), terrain: customTerrainCell({ moveCost: 3 }) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: squareCell(5, 5) })).state;
    s = activate(withStatus(s, "rig", TERRAFORMING), "rig");
    expect(movementContext(worldFor(s), s, "rig").moveCost!(squareCell(6, 5))).toBe(3);
  });
});

/**
 * rig-stop-in-occupied Phase 1: the rig may END its own `move_token` on a character or object
 * (RAW Core p.62 "unless specified"; the Treads text specifies it). Scoped by `movementContext`'s
 * `bulldozeFollows` opt-in, so the same rig pushed, teleported, `place_token`d or first-placed onto
 * an occupant is still refused (the push half lives in `@lancer-vtt/rules`' `spatialAnswerer.test.ts`).
 * At this tier the occupant is left overlapped, which the first test pins: `move_token` alone does
 * not displace anyone. The referee's bulldoze sweep that follows the move is what moves it clear
 * (`@lancer-vtt/rules` `bulldoze.test.ts`, "ruling 4").
 */
describe("rig-stop-in-occupied: a Terraforming mover may end its move on an occupant", () => {
  const OCCUPANT = squareCell(7, 5);
  const has = (keys: Set<string>, x: number, y: number) => keys.has(squareKey(squareCell(x, y)));
  function withStatus(s: EncounterState, id: string, status: string): EncounterState {
    return unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: id, status })).state;
  }
  // Ally: same-side mech. Hostile: a Size-1/2 NPC, smaller than the rig so it never ENGAGES it
  // (the equal-Size case is its own test below). Object: a blocking boulder.
  const occupants: [string, () => Combatant][] = [
    ["an ally", () => mech("occ", 4)],
    ["a hostile", () => npc("occ", 4, 0.5)],
    ["an object", () => obstacle("occ")],
  ];
  /** A Speed-6 rig at (5,5), the occupant at (7,5), the rig mid-turn, optionally with `status`. */
  function scene(occ: Combatant, status: string | undefined): EncounterState {
    let s = withCombatants(mech("rig", 6), occ);
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "occ", to: OCCUPANT })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: squareCell(5, 5) })).state;
    if (status) s = withStatus(s, "rig", status);
    return activate(s, "rig");
  }

  for (const [label, make] of occupants) {
    test(`reach, drag path and move_token all accept an endpoint on ${label}; the reducer alone leaves the occupant overlapped`, () => {
      const s = scene(make(), "Terraforming");
      expect(has(new Set(reachableForCombatant(s, s.combatants.rig!)!.keys()), 7, 5)).toBe(true);
      expect(movePathAnchors(s, s.combatants.rig!, OCCUPANT)?.at(-1)).toEqual(OCCUPANT);
      const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: OCCUPANT });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value.state.combatants.rig!.pos).toEqual(OCCUPANT);
        expect(r.value.state.combatants.occ!.pos).toEqual(OCCUPANT);
      }
    });

    test(`the CONTROL: without Terraforming, an endpoint on ${label} is refused`, () => {
      const s = scene(make(), undefined);
      expect(has(new Set(reachableForCombatant(s, s.combatants.rig!)!.keys()), 7, 5)).toBe(false);
      expect(movePathAnchors(s, s.combatants.rig!, OCCUPANT)).toBeNull();
      expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: OCCUPANT }).ok).toBe(false);
    });
  }

  test("an equal-Size hostile still ENGAGES the rig one cell short, so it is an endpoint only when the rig starts adjacent", () => {
    // Engagement (RAW p.62) is untouched: Terraforming grants no Disengaged-style exemption.
    const far = scene(npc("occ", 4, 1), "Terraforming");
    expect(has(new Set(reachableForCombatant(far, far.combatants.rig!)!.keys()), 7, 5)).toBe(false);
    let s = withCombatants(mech("rig", 6), npc("occ", 4, 1));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "occ", to: OCCUPANT })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: squareCell(6, 5) })).state;
    s = activate(withStatus(s, "rig", "Terraforming"), "rig");
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: OCCUPANT }).ok).toBe(true);
  });

  test("the exemption is opt-in: the default context still lists the rig's occupants as `noStop`, and only `bulldozeFollows` drops them", () => {
    const s = scene(mech("occ", 4), "Terraforming");
    const key = squareKey(OCCUPANT);
    expect(movementContext(worldFor(s), s, "rig").noStop?.has(key)).toBe(true);
    expect(movementContext(worldFor(s), s, { exceptId: "rig", bulldozeFollows: true }).noStop?.has(key) ?? false).toBe(false);
    // The opt-in changes nothing for a mover without the status.
    const plain = scene(mech("occ", 4), undefined);
    expect(movementContext(worldFor(plain), plain, { exceptId: "rig", bulldozeFollows: true }).noStop?.has(key)).toBe(true);
  });

  for (const status of ["Flying", "Prowling", "Trampling"]) {
    test(`${status} is unchanged: it passes through a hostile but may not end on it`, () => {
      // A Size-1/2 hostile is traversable for every one of the three (and for Prowling it must be hostile).
      const s = scene(npc("occ", 4, 0.5), status);
      const keys = new Set(reachableForCombatant(s, s.combatants.rig!)!.keys());
      expect(has(keys, 7, 5)).toBe(false);
      expect(has(keys, 8, 5)).toBe(true); // the cell beyond is reachable, so it really was traversed
      expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: OCCUPANT }).ok).toBe(false);
    });
  }

  test("a first placement (deploy) of a Terraforming rig onto an occupant is refused", () => {
    let s = withCombatants(mech("rig", 6), mech("occ", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "occ", to: OCCUPANT })).state;
    s = withStatus(s, "rig", "Terraforming");
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: OCCUPANT }).ok).toBe(false);
  });

  test("place_token of a Terraforming rig onto an occupant is refused", () => {
    const s = scene(mech("occ", 4), "Terraforming");
    expect(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: OCCUPANT }).ok).toBe(false);
  });

  test("a teleport of a Terraforming rig onto an occupant is refused (and to a free cell at the same range is not)", () => {
    const rig = mech("rig", 6);
    let s = withCombatants({ ...rig, base: { ...rig.base, teleport: { range: 5 } } }, mech("occ", 4));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "occ", to: OCCUPANT })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: squareCell(5, 5) })).state;
    s = activate(withStatus(s, "rig", "Terraforming"), "rig");
    expect(applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "rig", to: OCCUPANT }).ok).toBe(false);
    expect(applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "rig", to: squareCell(7, 6) }).ok).toBe(true);
  });
});

/**
 * A Trampling mover's endpoint legality — the CONTROL half of Phase 5.1's demo: "passes through
 * (not stops in) occupied spaces." Mirrors "AN OCCUPANT IS NOT TERRAIN" above (the Terraforming
 * sibling), but against a real CHARACTER occupant rather than an object, since that's Trample's
 * actual RAW scope — Trampling never clears the object gate at all (proven separately in the
 * `classifyOccupant — Trampling mover` describe block above).
 */
describe("npc-features-fielded-roster Phase 5.1: a Trampling mover's endpoint legality — stopping IN an occupied cell is still rejected", () => {
  function withStatus(s: EncounterState, id: string, status: string): EncounterState {
    return unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: id, status })).state;
  }

  test("a Trampling mover passes THROUGH a hostile's cell but may not END its move standing on it — the cell beyond is reachable, proving it really was traversed", () => {
    let s = withCombatants(mech("mover", 6), npc("h1", 4, 1));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "h1", to: squareCell(7, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "mover", to: squareCell(5, 5) })).state;
    s = activate(withStatus(s, "mover", "Trampling"), "mover");

    const ctx = movementContext(worldFor(s), s, "mover");
    expect(ctx.noStop?.has(squareKey(squareCell(7, 5))) ?? false).toBe(true); // pass through, yes
    const keys = new Set(reachableForCombatant(s, s.combatants.mover!)!.keys());
    expect(keys.has(squareKey(squareCell(7, 5)))).toBe(false); // stop on it, no
    expect(keys.has(squareKey(squareCell(8, 5)))).toBe(true); // ...but the cell BEYOND it is reachable, so it really was traversed
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "mover", to: squareCell(7, 5) }).ok).toBe(false);
  });

  test("the CONTROL: without Trampling, the same hostile's cell is `blocked` outright, not merely `noStop` — a direct move onto it is rejected the same as the Trampling case, but for a different reason (solid, not a legal-but-unstoppable endpoint)", () => {
    let s = withCombatants(mech("mover", 6), npc("h1", 4, 1));
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "h1", to: squareCell(7, 5) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "mover", to: squareCell(5, 5) })).state;
    s = activate(s, "mover"); // no Trampling

    const ctx = movementContext(worldFor(s), s, "mover");
    expect(ctx.blocked.has(squareKey(squareCell(7, 5)))).toBe(true); // blocked, not noStop — the mover can't even traverse it, let alone stop on it
    expect(ctx.noStop?.has(squareKey(squareCell(7, 5))) ?? false).toBe(false);
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "mover", to: squareCell(7, 5) }).ok).toBe(false);
  });
});

/**
 * terraformer-clears-assets: a map asset (an object with an `assetId`, `decisions/0193`) is no
 * obstacle at all to the rig's own move. The sweep that follows removes it, so the rig may drive
 * through it, end on it, and pays no difficult cost for it. Every other walk of the rig, and every
 * other mover, still meets it as before.
 */
describe("terraformer-clears-assets: map assets are no obstacle to the rig's own move", () => {
  const AT = squareCell(7, 5);
  const key = squareKey(AT);
  const asAsset = (c: Combatant): Combatant => ({ ...c, assetId: "scale-tree" });
  function scene(occ: Combatant, terraforming: boolean): EncounterState {
    let s = withCombatants(mech("rig", 6), occ);
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: occ.id, to: AT })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "rig", to: squareCell(5, 5) })).state;
    if (terraforming) s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "rig", status: "Terraforming" })).state;
    return activate(s, "rig");
  }
  const tree = () => asAsset(object("tree", 1, { blocksMovement: true, rooted: true }));
  const reeds = () => asAsset(object("reeds", 1, { moveCost: 3, rooted: true }));

  test("under `bulldozeFollows` a rooted blocking asset's cells are neither blocked nor noStop, and move_token may end there", () => {
    const s = scene(tree(), true);
    const ctx = movementContext(worldFor(s), s, { exceptId: "rig", bulldozeFollows: true });
    expect(ctx.blocked.has(key)).toBe(false);
    expect(ctx.noStop?.has(key) ?? false).toBe(false);
    expect(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "rig", to: AT }).ok).toBe(true);
  });

  test("under `bulldozeFollows` a difficult asset charges the rig nothing; without the opt-in it still charges", () => {
    const s = scene(reeds(), true);
    expect(movementContext(worldFor(s), s, { exceptId: "rig", bulldozeFollows: true }).moveCost!(AT)).toBe(1);
    expect(movementContext(worldFor(s), s, "rig").moveCost!(AT)).toBe(3);
  });

  test("the CONTROLS: the rig's other walks keep the asset noStop, a plain rooted object still stops it, and a mover without the status is blocked", () => {
    const s = scene(tree(), true);
    expect(movementContext(worldFor(s), s, "rig").noStop?.has(key)).toBe(true);
    const plain = scene(object("tree", 1, { blocksMovement: true, rooted: true }), true);
    // Not an asset, so the sweep won't remove it and can't shunt it: the rig still may not park on it.
    expect(movementContext(worldFor(plain), plain, { exceptId: "rig", bulldozeFollows: true }).noStop?.has(key)).toBe(true);
    const walker = scene(tree(), false);
    expect(movementContext(worldFor(walker), walker, { exceptId: "rig", bulldozeFollows: true }).blocked.has(key)).toBe(true);
  });
});
