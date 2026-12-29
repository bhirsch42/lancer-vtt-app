/**
 * The mid-move engagement STOP, wired through `movementContext`'s `stopsAt` (see
 * `movement.ts`'s `engagersAt`/`engagementStopsAt`) and the `move_token` reducer's
 * pool-zero.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { squareKey } from "@lancer-vtt/space";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { squareCell } from "./types";
import type { Combatant, EncounterState, SquareCell } from "./types";
import { engagersAt, reachableForCombatant } from "./movement";

const ACTOR = "actor-1";

/** A square-grid mech fixture (PC side) at the given Speed/Size (unplaced). */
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

/** A square-grid NPC fixture (hostile to `mech`/`pilot` — `sideOf` differs). */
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

/** An object fixture (destructible-objects) — folds to the "npc" side via `sideOf`, but is NOT a character. */
function object(id: string, size = 1): Combatant {
  return {
    id,
    kind: "object",
    name: id,
    base: { maxHp: 10 * size, armor: 0, evasion: 5, edef: 0, speed: 0, size, maxStructure: undefined, maxStress: undefined, allegiance: "npc" },
    current: { hp: 10 * size, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/**
 * A drone fixture — SIZE 1/2, a CHARACTER (unlike `object` above) so it DOES reach
 * `engagersAt`'s loop.
 * `controllerSlotId` defaults `null` (GM/NPC-owned, `sideOf` → `"npc"`, hostile to
 * a PC `mech`); pass one to flip it `"pc"`.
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
      // `capabilities-over-kinds` 2.4: mirrors `spawnDrone` — allegiance is computed
      // from the SAME `controllerSlotId` set below, not a flat per-kind constant.
      allegiance: controllerSlotId != null ? "pc" : "npc",
    },
    current: { hp: 5, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId,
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

/** A real PLAY move — `move_token` — the tactical, budget-metered tier under test. */
function moveTo(state: EncounterState, id: string, cell: SquareCell): EncounterState {
  return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
}

/** Activate a (PC-side) unit — the only state in which a real PLAY `move_token` is legal. */
function activate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

/** The acting unit's per-turn move budget; throws if idle (tests only read it mid-turn). */
function moveBudget(s: EncounterState): number {
  const turn = s.activation.turn;
  if (turn.phase !== "acting") throw new Error("expected an acting turn");
  return turn.budget.move;
}

describe("engagersAt (the movement stop's Size-gated engager set — positions-only)", () => {
  test("an equal-Size hostile footprint-adjacent to the candidate anchor is an engager", () => {
    let s = withCombatants(mech("m1", 4), npc("e1", 4));
    s = placeAt(s, "e1", squareCell(6, 5));
    const ids = engagersAt(s, s.combatants.m1!, squareCell(5, 5));
    expect([...ids]).toEqual(["e1"]);
  });

  test("a strictly-SMALLER hostile is never an engager, even footprint-adjacent (the stop's Size gate)", () => {
    // m1 (size 2) anchored at (5,5) covers (5,5)-(6,6) (even-Size: min-corner anchor); tiny
    // (size 1, strictly smaller) at (7,5) is footprint-adjacent to (6,5) — but never appears
    // in the set: the stop is equal-or-greater only.
    let s = withCombatants(mech("m1", 4, 2), npc("tiny", 4, 1));
    s = placeAt(s, "tiny", squareCell(7, 5));
    const ids = engagersAt(s, s.combatants.m1!, squareCell(5, 5));
    expect(ids.size).toBe(0);
  });

  test("a bigger hostile footprint-adjacent to a smaller mover IS an engager (equal-or-greater)", () => {
    // big (size 2) anchored at (6,4) covers (6,4)-(7,5); m1 (size 1) at (5,5) is adjacent
    // to (6,4)/(6,5) — the mirror of the previous test, with the Size asymmetry reversed.
    let s = withCombatants(mech("m1", 4, 1), npc("big", 4, 2));
    s = placeAt(s, "big", squareCell(6, 4));
    const ids = engagersAt(s, s.combatants.m1!, squareCell(5, 5));
    expect([...ids]).toEqual(["big"]);
  });

  test("a same-side unit is never an engager, regardless of adjacency/Size", () => {
    let s = withCombatants(mech("m1", 4), mech("ally", 4));
    s = placeAt(s, "ally", squareCell(6, 5));
    expect(engagersAt(s, s.combatants.m1!, squareCell(5, 5)).size).toBe(0);
  });

  test("an object is never an engager, even hostile-side and equal-or-greater Size — engagement is character-only (destructible-objects × movement-engagement, decisions/0059)", () => {
    // A live SIZE-2 wall footprint-adjacent to m1's candidate anchor: hostile side (`sideOf` folds
    // an object to "npc") and Size ≥ mover, so it passes every engagersAt gate EXCEPT the new
    // character-kind one. Objects block by occupancy, never by engagement — a mech may move
    // freely ALONGSIDE a wall (it just can't move THROUGH it). The mirror of the "bigger hostile
    // IS an engager" test above, differing only in the occupant's kind.
    let s = withCombatants(mech("m1", 4), object("wall", 2));
    s = placeAt(s, "wall", squareCell(6, 4));
    expect(engagersAt(s, s.combatants.m1!, squareCell(5, 5)).size).toBe(0);
  });

  // A drone IS a character
  // (`isCharacterKind` includes it) — it DOES reach this loop and CAN be a
  // mid-move engager, unlike `object` above. Size-gated exactly like any other
  // character occupant.
  test("a hostile, equal-Size (0.5) drone footprint-adjacent to the candidate anchor IS an engager (D4 — drone reaches the engagersAt loop)", () => {
    // m1 (pc side, size 0.5) vs d1 (default controllerSlotId null ⇒ npc side, size 0.5) — hostile, equal Size.
    let s = withCombatants(mech("m1", 4, 0.5), drone("d1"));
    s = placeAt(s, "d1", squareCell(6, 5));
    const ids = engagersAt(s, s.combatants.m1!, squareCell(5, 5));
    expect([...ids]).toEqual(["d1"]);
  });

  test("a hostile drone is never an engager against a strictly-larger (Size 1+) mover — the Size gate still filters it (mechs/NPCs unaffected)", () => {
    let s = withCombatants(mech("m1", 4, 1), drone("d1"));
    s = placeAt(s, "d1", squareCell(6, 5));
    expect(engagersAt(s, s.combatants.m1!, squareCell(5, 5)).size).toBe(0);
  });

  test("a same-side drone is never an engager, regardless of adjacency (an ally never engages)", () => {
    let s = withCombatants(mech("m1", 4, 0.5), drone("d1", "slot-1")); // controllerSlotId set ⇒ sideOf "pc", same as m1
    s = placeAt(s, "d1", squareCell(6, 5));
    expect(engagersAt(s, s.combatants.m1!, squareCell(5, 5)).size).toBe(0);
  });

  test("positions-only: never reads the (possibly stale) Engaged status, only current geometry", () => {
    // e1 carries a stale Engaged status (as `place_token`/`forced_move` can leave behind —
    // this project's Gotchas) but sits far from the hypothetical anchor — engagersAt must
    // return empty regardless of what the status claims.
    let s = withCombatants(mech("m1", 4), npc("e1", 4));
    s = placeAt(s, "e1", squareCell(12, 12));
    s = {
      ...s,
      combatants: {
        ...s.combatants,
        e1: { ...s.combatants.e1!, statuses: [{ name: "Engaged", expiry: { kind: "until_removed" } }] },
      },
    };
    expect(engagersAt(s, s.combatants.m1!, squareCell(5, 5)).size).toBe(0);
  });
});

describe("move_token — the engagement mid-move stop (movement-engagement Phase 2)", () => {
  test("approaching an equal-Size hostile's ring stops movement immediately and zeroes the move budget, even with budget to spare", () => {
    let s = withCombatants(mech("m1", 6), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget = 6
    s = moveTo(s, "m1", squareCell(4, 5)); // cost 4, newly engages e1 — a stop
    expect(s.combatants.m1!.pos).toEqual(squareCell(4, 5));
    expect(moveBudget(s)).toBe(0); // zeroed, not 6 - 4 = 2

    // Budget is fully exhausted, so ANY further move is a hard reject — and the reject
    // stays fog-of-war-safe: it says "stopped by engagement", never names the hostile.
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 6) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).not.toContain("e1");
  });

  test("the overlay agrees: the ring is reachable/terminal, but nothing past it is — even within budget that would otherwise reach it", () => {
    let s = withCombatants(mech("m1", 6), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget = 6
    const reach = reachableForCombatant(s, s.combatants.m1!);
    expect(reach).not.toBeNull();
    const arrival = (cell: SquareCell) => reach!.get(squareKey(cell));
    expect(arrival(squareCell(0, 5))?.cost).toBe(0); // origin
    expect(arrival(squareCell(4, 5))?.cost).toBe(4); // the near-side ring cell — reachable, terminal
    expect(arrival(squareCell(5, 5))).toBeUndefined(); // e1's own cell — blocked (equal-Size hostile)
    // (6,5) is exactly Chebyshev distance 6 from (0,5) — reachable by raw distance alone at
    // this budget — but every route into it must first cross e1's ring, and a ring cell is
    // terminal (never expanded past). Genuinely unreachable, not merely "too far."
    expect(arrival(squareCell(6, 5))).toBeUndefined();
  });

  test("Boost after a stop grants a fresh budget that can move again, and re-entering a NEW hostile's ring stops again", () => {
    let s = withCombatants(mech("m1", 4), npc("e1", 4), npc("e2", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(3, 5));
    s = placeAt(s, "e2", squareCell(2, 8));
    s = activate(s, "m1"); // budget = 4
    s = moveTo(s, "m1", squareCell(2, 5)); // cost 2, newly engages e1 — a stop
    expect(moveBudget(s)).toBe(0); // zeroed, not 4 - 2 = 2

    s = unwrap(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "m1" })).state;
    expect(moveBudget(s)).toBe(4); // a fresh Speed's worth

    s = moveTo(s, "m1", squareCell(2, 7)); // cost 2, drops e1 but newly engages e2 — a fresh stop
    expect(s.combatants.m1!.pos).toEqual(squareCell(2, 7));
    expect(moveBudget(s)).toBe(0); // zeroed again, not 4 - 2 = 2
  });

  test("circling an already-engaged hostile does not stop, and charges only the ordinary cost", () => {
    let s = withCombatants(mech("m1", 4), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(3, 5));
    s = activate(s, "m1"); // budget = 4
    s = moveTo(s, "m1", squareCell(2, 5)); // cost 2, a stop (newly engages e1)
    expect(moveBudget(s)).toBe(0);

    s = unwrap(applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "m1" })).state;
    expect(moveBudget(s)).toBe(4);

    // (2,5) -> (2,4): still adjacent to e1 (no NEW engager) — free to circle, ordinary charge.
    s = moveTo(s, "m1", squareCell(2, 4));
    expect(s.combatants.m1!.pos).toEqual(squareCell(2, 4));
    expect(moveBudget(s)).toBe(3); // 4 - 1, NOT zeroed
  });

  test("sliding from hostile A's ring into A+B adjacency stops (per-NEW-hostile)", () => {
    let s = withCombatants(mech("m1", 4), npc("e1", 4), npc("e2", 4));
    s = placeAt(s, "m1", squareCell(4, 5)); // already footprint-adjacent to e1 — deployed engaged
    s = placeAt(s, "e1", squareCell(5, 5));
    s = placeAt(s, "e2", squareCell(7, 5));
    s = activate(s, "m1"); // budget = 4 (activation grants a fresh Speed regardless of prior placement)
    // (4,5) -> (6,6): cost 2 (via the diagonal (5,6)). (5,6) stays adjacent to e1 only (no
    // new engager, not a stop); the FINAL step into (6,6) is adjacent to BOTH e1 and e2 —
    // e2 is new relative to (5,6)'s engager set — a stop.
    s = moveTo(s, "m1", squareCell(6, 6));
    expect(s.combatants.m1!.pos).toEqual(squareCell(6, 6));
    expect(moveBudget(s)).toBe(0); // zeroed, not 4 - 2 = 2
  });

  test("a strictly-smaller hostile never stops the mover, even when the path travels directly through its cell", () => {
    // tiny (size 0.5) sits ON the direct line — travelable (movement-pass-through's
    // smaller-hostile "noStop" tier) but not itself an engager (the stop's Size gate).
    let s = withCombatants(mech("m1", 8), npc("tiny", 4, 0.5));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "tiny", squareCell(4, 5));
    s = activate(s, "m1"); // budget = 8
    s = moveTo(s, "m1", squareCell(6, 5)); // cost 6, passing directly through tiny's cell
    expect(s.combatants.m1!.pos).toEqual(squareCell(6, 5));
    expect(moveBudget(s)).toBe(2); // 8 - 6, NOT zeroed — no stop was ever triggered
  });

  // A drone DOES reach the mid-move
  // engagersAt STOP loop (unlike an object) — a hostile, equal-Size mover approaching
  // a drone's ring stops and zeroes budget exactly like approaching a hostile pilot/NPC.
  test("approaching a hostile, equal-Size (0.5) drone's ring stops movement and zeroes the move budget", () => {
    let s = withCombatants(mech("m1", 6, 0.5), drone("e1")); // e1: default controllerSlotId null ⇒ npc side, hostile to m1
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget = 6
    s = moveTo(s, "m1", squareCell(4, 5)); // cost 4, newly engages the drone — a stop
    expect(s.combatants.m1!.pos).toEqual(squareCell(4, 5));
    expect(moveBudget(s)).toBe(0); // zeroed, not 6 - 4 = 2 — pilot-symmetric with the ordinary hostile case above
  });

  test("undo of a stopping move restores BOTH position and the pre-stop budget (decisions/0061)", () => {
    let s = withCombatants(mech("m1", 6), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1");
    const before = s;
    const fwd = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(4, 5) }));
    expect(moveBudget(fwd.state)).toBe(0);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(before);
    expect(moveBudget(back.state)).toBe(6); // the pre-stop budget, fully restored
  });
});

describe("Disengaged suppresses the stop (movement-engagement Phase 3, resolved decision 5.i)", () => {
  /** `mech()` with the Disengaged status pre-stamped (`request_disengage` lands it in real play —
   * these tests only care about the movement-seam READ, so the status is set directly). */
  function disengagedMech(id: string, speed: number, size = 1): Combatant {
    return { ...mech(id, speed, size), statuses: [{ name: "Disengaged", expiry: { kind: "turn", edge: "end", who: "target" }, source: id }] };
  }

  test("a Disengaged mover glides straight through a NEW-engager's ring with no stop and no pool-zero", () => {
    let s = withCombatants(disengagedMech("m1", 6), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget = 6
    // (0,5) -> (4,5): cost 4, passes directly INTO e1's ring (distance 1) — a stop for an
    // ordinary mover (proven above), but not this one.
    s = moveTo(s, "m1", squareCell(4, 5));
    expect(s.combatants.m1!.pos).toEqual(squareCell(4, 5));
    expect(moveBudget(s)).toBe(2); // 6 - 4, an ORDINARY charge — NOT zeroed
  });

  test("overlay agreement: reachableForCombatant shows FULL reach past the ring for a Disengaged mover", () => {
    let s = withCombatants(disengagedMech("m1", 6), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget = 6
    const reach = reachableForCombatant(s, s.combatants.m1!);
    expect(reach).not.toBeNull();
    const arrival = (cell: SquareCell) => reach!.get(squareKey(cell));
    expect(arrival(squareCell(4, 5))?.cost).toBe(4); // the near-side ring cell — no longer terminal
    // (6,5) is Chebyshev distance 6 — beyond the ring, unreachable for an ordinary mover (proven
    // above) but plainly reachable here: the overlay and the reducer read the SAME seam, so
    // neither can promise/reject something the other disagrees with.
    expect(arrival(squareCell(6, 5))?.cost).toBe(6);
    // e1's own occupied cell stays off-limits regardless (occupancy blocking is orthogonal to
    // Disengage — Disengage suppresses the engagement STOP, not the pass-through/occupancy rule).
    expect(arrival(squareCell(5, 5))).toBeUndefined();
  });

  test("a Disengaged mover can still re-approach a hostile it already broke from, with no re-stop", () => {
    let s = withCombatants(disengagedMech("m1", 8), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(4, 5)); // already footprint-adjacent to e1 — deployed engaged
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget = 8
    s = moveTo(s, "m1", squareCell(0, 5)); // away — cost 4, ordinary (never stops on leaving)
    expect(moveBudget(s)).toBe(4);
    s = moveTo(s, "m1", squareCell(4, 5)); // back into the SAME ring — would be a fresh stop otherwise
    expect(s.combatants.m1!.pos).toEqual(squareCell(4, 5));
    expect(moveBudget(s)).toBe(0); // 4 - 4, ordinary — NOT zeroed
  });
});

describe("Trampling suppresses the stop too (`npc-features-fielded-roster` Phase 5.1, RAW 'ignores engagement') — the same mechanism Disengaged uses", () => {
  /** `mech()` with the Trampling status pre-stamped. */
  function tramplingMech(id: string, speed: number, size = 1): Combatant {
    return { ...mech(id, speed, size), statuses: [{ name: "Trampling", expiry: { kind: "until_removed" } }] };
  }

  test("a Trampling mover glides straight through a NEW-engager's ring with no stop and no pool-zero — mirrors the Disengaged case above", () => {
    let s = withCombatants(tramplingMech("m1", 6), npc("e1", 4));
    s = placeAt(s, "m1", squareCell(0, 5));
    s = placeAt(s, "e1", squareCell(5, 5));
    s = activate(s, "m1"); // budget = 6
    // (0,5) -> (4,5): cost 4, passes directly INTO e1's ring (distance 1) — a stop for an
    // ordinary mover (proven at the top of this file), but not this one.
    s = moveTo(s, "m1", squareCell(4, 5));
    expect(s.combatants.m1!.pos).toEqual(squareCell(4, 5));
    expect(moveBudget(s)).toBe(2); // 6 - 4, an ORDINARY charge — NOT zeroed
  });
});
