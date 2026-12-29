/**
 * The flight HEADING LOCK: the acting turn's optional `heading` field,
 * `flightHeadingAllows`'s grid-agnostic geometry (`world.translate` + `world.linePattern` — the
 * square `ray`/hex `hexRay` seam), and the `move_token`/`boost` reducer wiring
 * (set-on-first-flight-segment / enforce-on-subsequent / clear-on-Boost / round-trips through the
 * EXISTING move/boost inverses with no new plumbing).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { squareCell, hexCell } from "./types";
import type { Combatant, EncounterState, SquareCell, StatusInstance } from "./types";
import { FLYING_STATUS, flightHeadingAllows } from "./movement";
import { worldFor } from "./world";

const ACTOR = "actor-1";

/** The Flying status instance a fixture carries — mirrors `flight.test.ts`'s helper. */
function flying(): StatusInstance {
  return { name: FLYING_STATUS, expiry: { kind: "until_removed" } };
}

/** A square-grid, Size-1 mech fixture (PC side) at the given Speed, optionally Flying. */
function mech(id: string, speed: number, statuses: StatusInstance[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses,
    pos: null,
  };
}

function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-square");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  }
  return s;
}

/** Force-apply placement (out-of-turn, no budget/reach check) — `place_token`. */
function placeAt(state: EncounterState, id: string, cell: SquareCell): EncounterState {
  return unwrap(applyEncounter(state, { type: "place_token", actorId: ACTOR, combatantId: id, to: cell })).state;
}

/** Activate a (PC-side) unit — the only state in which a real PLAY `move_token` is legal. */
function activate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

/** A real PLAY move — `move_token` — returning the raw `Result` (callers narrow `.ok`). */
function moveTo(state: EncounterState, id: string, cell: SquareCell) {
  return applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell });
}

/** Boost — returning the raw `Result`. */
function boost(state: EncounterState, id: string) {
  return applyEncounter(state, { type: "boost", actorId: ACTOR, combatantId: id });
}

/** The acting turn's locked heading, or `undefined` if none — throws if idle. */
function heading(s: EncounterState) {
  const turn = s.activation.turn;
  if (turn.phase !== "acting") throw new Error("expected an acting turn");
  return turn.heading;
}

describe("flightHeadingAllows — grid-agnostic geometry (world.translate + world.linePattern)", () => {
  test("square: a dest colinear with the locked direction, re-projected from a DIFFERENT origin, is allowed", () => {
    const world = worldFor(emptyEncounter("e", "t", "2d-square"));
    const h = { origin: squareCell(0, 0), dest: squareCell(1, 0) }; // East
    // The heading was locked starting at (0,0); this checks a segment starting elsewhere
    // entirely (3,3) — `translate` must re-anchor the SAME direction there.
    expect(flightHeadingAllows({ world, heading: h, from: squareCell(3, 3), to: squareCell(6, 3) })).toBe(true);
  });

  test("square: an off-line dest is rejected", () => {
    const world = worldFor(emptyEncounter("e", "t", "2d-square"));
    const h = { origin: squareCell(0, 0), dest: squareCell(1, 0) }; // East
    expect(flightHeadingAllows({ world, heading: h, from: squareCell(3, 3), to: squareCell(3, 6) })).toBe(false); // North, not East
  });

  test("square: a diagonal heading re-projects correctly in both the on-line and off-line directions", () => {
    const world = worldFor(emptyEncounter("e", "t", "2d-square"));
    const h = { origin: squareCell(0, 0), dest: squareCell(2, 2) }; // South-East diagonal
    expect(flightHeadingAllows({ world, heading: h, from: squareCell(5, 5), to: squareCell(8, 8) })).toBe(true);
    expect(flightHeadingAllows({ world, heading: h, from: squareCell(5, 5), to: squareCell(8, 5) })).toBe(false);
  });

  test("square: a no-op (zero-distance) segment is trivially on-heading", () => {
    const world = worldFor(emptyEncounter("e", "t", "2d-square"));
    const h = { origin: squareCell(0, 0), dest: squareCell(1, 0) };
    expect(flightHeadingAllows({ world, heading: h, from: squareCell(5, 5), to: squareCell(5, 5) })).toBe(true);
  });

  test("hex: the SAME composition (translate + linePattern) works over hex coordinates — the pinned grid-agnostic seam", () => {
    const world = worldFor(emptyEncounter("e", "t", "2d-hex"));
    const h = { origin: hexCell(0, 0), dest: hexCell(2, 0) };
    expect(flightHeadingAllows({ world, heading: h, from: hexCell(5, -2), to: hexCell(7, -2) })).toBe(true);
    expect(flightHeadingAllows({ world, heading: h, from: hexCell(5, -2), to: hexCell(5, 0) })).toBe(false);
  });
});

describe("move_token reducer — the heading lock end to end (decisions/0079)", () => {
  test("a fresh activation carries no heading", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    expect(heading(s)).toBeUndefined();
  });

  test("the FIRST flight segment establishes a heading from its own origin/dest", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    const r = unwrap(moveTo(s, "m1", squareCell(2, 0)));
    expect(heading(r.state)).toEqual({ origin: squareCell(0, 0), dest: squareCell(2, 0) });
  });

  test("a SUBSEQUENT flight segment OFF the locked heading's line is rejected", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(moveTo(s, "m1", squareCell(2, 0))).state; // East heading locked
    const rejected = moveTo(s, "m1", squareCell(2, 2)); // North — off the line
    expect(rejected.ok).toBe(false);
  });

  test("a SUBSEQUENT flight segment ON the locked heading's line still succeeds, heading unchanged", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(moveTo(s, "m1", squareCell(2, 0))).state;
    const before = heading(s);
    s = unwrap(moveTo(s, "m1", squareCell(4, 0))).state; // continues East
    expect(s.combatants.m1!.pos).toEqual(squareCell(4, 0));
    expect(heading(s)).toEqual(before); // NOT re-established — set once, left alone
  });

  test("regression control: a non-Flying mover's second segment is unconstrained (no heading ever set)", () => {
    let s = withCombatants(mech("m1", 6));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(moveTo(s, "m1", squareCell(2, 0))).state;
    expect(heading(s)).toBeUndefined();
    const r = moveTo(s, "m1", squareCell(2, 2)); // North — would be off-heading for a flyer
    expect(r.ok).toBe(true);
  });

  test("BOOST clears the locked heading", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(moveTo(s, "m1", squareCell(2, 0))).state;
    expect(heading(s)).toBeDefined();
    s = unwrap(boost(s, "m1")).state;
    expect(heading(s)).toBeUndefined();
  });

  test("after Boost, a DIFFERENT direction establishes a fresh heading, itself enforced in turn", () => {
    let s = withCombatants(mech("m1", 8, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(moveTo(s, "m1", squareCell(2, 0))).state; // East heading
    s = unwrap(boost(s, "m1")).state; // cleared
    s = unwrap(moveTo(s, "m1", squareCell(2, 2))).state; // North — rejected before Boost, legal now
    expect(heading(s)).toEqual({ origin: squareCell(2, 0), dest: squareCell(2, 2) });
    const rejected = moveTo(s, "m1", squareCell(4, 2)); // East again — off the NEW North heading
    expect(rejected.ok).toBe(false);
  });

  test("UNDO of the heading-establishing move clears the heading; REDO re-establishes it — no new inverse plumbing", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    const fwd = unwrap(moveTo(s, "m1", squareCell(2, 0)));
    expect(heading(fwd.state)).toEqual({ origin: squareCell(0, 0), dest: squareCell(2, 0) });
    const undone = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(heading(undone.state)).toBeUndefined();
    expect(undone.state.combatants.m1!.pos).toEqual(squareCell(0, 0));
    const redone = unwrap(applyEncounter(undone.state, undone.inverse));
    expect(heading(redone.state)).toEqual({ origin: squareCell(0, 0), dest: squareCell(2, 0) });
    expect(redone.state.combatants.m1!.pos).toEqual(squareCell(2, 0));
  });

  test("UNDO of a BOOST restores the PRIOR locked heading (not merely clears it), and it is genuinely re-enforced", () => {
    let s = withCombatants(mech("m1", 8, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    const seg1 = unwrap(moveTo(s, "m1", squareCell(2, 0))); // East heading
    const eastHeading = heading(seg1.state);
    const bst = unwrap(boost(seg1.state, "m1"));
    expect(heading(bst.state)).toBeUndefined();
    const seg2 = unwrap(moveTo(bst.state, "m1", squareCell(2, 2))); // North heading, post-Boost
    expect(heading(seg2.state)).toEqual({ origin: squareCell(2, 0), dest: squareCell(2, 2) });

    // Undo segment 2, then undo the Boost — LIFO, mirroring a real undo stack.
    const afterUndoSeg2 = unwrap(applyEncounter(seg2.state, seg2.inverse));
    expect(heading(afterUndoSeg2.state)).toBeUndefined(); // back to the post-Boost, pre-seg2 state
    const afterUndoBoost = unwrap(applyEncounter(afterUndoSeg2.state, bst.inverse));
    expect(heading(afterUndoBoost.state)).toEqual(eastHeading); // the ORIGINAL heading, restored

    // And the restored heading is genuinely ENFORCED, not just present as data: the North
    // direction that was legal post-Boost is rejected again, while the original East
    // direction (still on-line from the mover's now-restored position (2,0)) still succeeds.
    const rejectedNorth = moveTo(afterUndoBoost.state, "m1", squareCell(2, 2));
    expect(rejectedNorth.ok).toBe(false);
    const acceptedEast = moveTo(afterUndoBoost.state, "m1", squareCell(4, 0));
    expect(acceptedEast.ok).toBe(true);
  });
});
