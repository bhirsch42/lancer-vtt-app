/**
 * The two fall triggers. "Falling" is collapsed in 2D to losing the `Flying` status outright (no
 * altitude, no AP damage).
 *
 * Trigger 1 (`reducer.ts`'s `end_turn` case): a `Flying` unit that spent NONE of its move budget
 * this turn (`spentMove(budget) === 0`, the **spend counter**) lands at that instant — RAW p.104,
 * a flier that doesn't move on its turn falls.
 *
 * This header used to restate that trigger as `budget.move === base.speed` — the *remaining*
 * budget being untouched — as if it were the contract. It was not: that read was a live defect
 * (`projects/action-ordering-audit.md` rot-check §5), because Boost ADDS `base.speed` to
 * `budget.move`, so a Boost-only turn made the equality false and kept a never-moved flier
 * aloft. The spend counter separates a GRANT from a SPEND, which is the whole point of it, and
 * the paired opposite below is what keeps that honest: **Boost-then-no-movement GROUNDS**
 * beside **any real movement stays ALOFT**. Only the first would pass against a predicate
 * hardcoded to `true`. `stand_up` (records the whole zeroed pool) and `teleport_token` (records
 * a flat 1) are pinned too — both keep their pre-spend-counter behavior of NOT grounding, and
 * pinning them is what stops a later change to the counter reintroducing a grounding regression.
 *
 * Trigger 2 (`handlers/statuses.ts`'s `apply_status` handler): landing Immobilized/Stunned (or any can't-move
 * status — the SAME bar {@link voluntaryMoveBar} enforces for movement legality) on a `Flying`
 * combatant ALSO grounds it, as a co-effect of the SAME command, atomically.
 *
 * Trigger 2's OTHER application channel — an authored effect's `add_status` atom
 * (`packages/rules/src/encounter/effects/interpret.ts`) — is proven separately in that package's
 * `interpret.test.ts`; this file stays domain-only.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { squareCell } from "./types";
import type { Combatant, EncounterState, SquareCell, StatusInstance } from "./types";
import { FLYING_STATUS } from "./movement";

const ACTOR = "actor-1";

/** The Flying status instance a fixture carries — mirrors `flight.test.ts`'s helper. */
function flying(expiry: StatusInstance["expiry"] = { kind: "until_removed" }): StatusInstance {
  return { name: FLYING_STATUS, expiry };
}

/** A square-grid, Size-1 mech fixture (PC side) at the given Speed, optionally carrying statuses. */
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

/** Activate a (PC-side) unit — the only state in which a real PLAY `move_token`/`end_turn` is legal. */
function activate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

/** A real PLAY move — `move_token` — returning the raw `Result` (callers narrow `.ok`). */
function moveTo(state: EncounterState, id: string, cell: SquareCell) {
  return applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell });
}

/** `end_turn` — returning the raw `Result` (callers narrow `.ok`). */
function endTurn(state: EncounterState, id: string) {
  return applyEncounter(state, { type: "end_turn", actorId: ACTOR, combatantId: id });
}

/** Boost — the one action that self-enforces inside the reducer. Grants move, never spends it. */
function boost(state: EncounterState, id: string) {
  return applyEncounter(state, { type: "boost", actorId: ACTOR, combatantId: id });
}

/** `stand_up` — legal only for an acting, Prone, unmoved unit; zeroes the whole move pool. */
function standUp(state: EncounterState, id: string) {
  return applyEncounter(state, { type: "stand_up", actorId: ACTOR, combatantId: id });
}

/** `teleport_token` — a flat 1 space off the pool no matter how far it travels (RAW p.63). */
function teleportTo(state: EncounterState, id: string, cell: SquareCell) {
  return applyEncounter(state, { type: "teleport_token", actorId: ACTOR, combatantId: id, to: cell });
}

/** The manual/GM `apply_status` command — returning the raw `Result` (max-params-3: bundled). */
function applyStatus(args: { state: EncounterState; id: string; status: string; expiry?: StatusInstance["expiry"] }) {
  const { state, id, status, expiry } = args;
  return applyEncounter(state, { type: "apply_status", actorId: ACTOR, combatantId: id, status, ...(expiry !== undefined ? { expiry } : {}) });
}

function statusesOf(s: EncounterState, id: string): string[] {
  return s.combatants[id]!.statuses.map((st) => st.name);
}

describe("end_turn — fall-trigger 1 (a Flying unit that moved NOTHING this turn grounds)", () => {
  test("a Flying unit that ends its turn WITHOUT moving loses Flying", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    expect(statusesOf(s, "m1")).toContain("Flying");
    const r = unwrap(endTurn(s, "m1"));
    expect(statusesOf(r.state, "m1")).not.toContain("Flying");
  });

  test("a Flying unit that DID move (even one space) does NOT fall at end_turn", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(moveTo(s, "m1", squareCell(1, 0))).state;
    const r = unwrap(endTurn(s, "m1"));
    expect(statusesOf(r.state, "m1")).toContain("Flying");
  });

  // ── The Phase 2.1 pair. These two are ONE assertion in two halves: a predicate hardcoded
  // to `true` passes the first and fails the second, and the pre-fix `budget.move ===
  // base.speed` read does the reverse. Neither alone proves anything.
  test("a Flying unit that BOOSTS and then never moves GROUNDS (the Phase 2.1 fix)", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(boost(s, "m1")).state;
    // Boost GRANTS move — the pool is now DOUBLE the base speed, which is exactly why the
    // old `budget.move === base.speed` read said "moved" and wrongly kept this unit aloft.
    const turn = s.activation.turn;
    expect(turn.phase === "acting" && turn.budget.move).toBe(12);
    const r = unwrap(endTurn(s, "m1"));
    expect(statusesOf(r.state, "m1")).not.toContain("Flying");
  });

  test("a Flying unit that BOOSTS and then DOES move stays aloft (the paired opposite)", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(boost(s, "m1")).state;
    s = unwrap(moveTo(s, "m1", squareCell(1, 0))).state;
    const r = unwrap(endTurn(s, "m1"));
    expect(statusesOf(r.state, "m1")).toContain("Flying");
  });

  // ── Pinned so a later change to the spend counter can't silently reintroduce a grounding
  // regression at either of the two non-`move_token` move-spend sites. Both record a spend,
  // so both keep their pre-spend-counter behavior of NOT grounding.
  test("a Flying unit that STANDS UP does not fall — standing spends the whole standard move", () => {
    let s = withCombatants(mech("m1", 6, [flying(), { name: "Prone", expiry: { kind: "until_removed" } }]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(standUp(s, "m1")).state;
    const turn = s.activation.turn;
    expect(turn.phase === "acting" && turn.budget.move).toBe(0);
    const r = unwrap(endTurn(s, "m1"));
    expect(statusesOf(r.state, "m1")).toContain("Flying");
  });

  test("a Flying unit that TELEPORTS does not fall — a teleport spends a flat 1 space", () => {
    const m = mech("m1", 6, [flying()]);
    let s = withCombatants({ ...m, base: { ...m.base, teleport: { range: 5 } } });
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    s = unwrap(teleportTo(s, "m1", squareCell(4, 0))).state;
    const turn = s.activation.turn;
    expect(turn.phase === "acting" && turn.budget.move).toBe(5);
    const r = unwrap(endTurn(s, "m1"));
    expect(statusesOf(r.state, "m1")).toContain("Flying");
  });

  test("a non-Flying unit ending its turn without moving is unaffected (regression control)", () => {
    let s = withCombatants(mech("m1", 6));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    const r = unwrap(endTurn(s, "m1"));
    expect(statusesOf(r.state, "m1")).toEqual([]);
  });

  test("UNDO of the grounding end_turn restores Flying AND the prior activation; REDO re-grounds", () => {
    let s = withCombatants(mech("m1", 6, [flying({ kind: "turn", edge: "end", who: "target" })]));
    s = placeAt(s, "m1", squareCell(0, 0));
    s = activate(s, "m1");
    const fwd = unwrap(endTurn(s, "m1"));
    expect(statusesOf(fwd.state, "m1")).not.toContain("Flying");
    expect(fwd.state.activation.turn.phase).toBe("idle");
    const undone = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(statusesOf(undone.state, "m1")).toContain("Flying");
    // Byte-identical restore: the exact instance (expiry) came back, not a fresh default.
    expect(undone.state.combatants.m1!.statuses.find((st) => st.name === "Flying")).toEqual(
      flying({ kind: "turn", edge: "end", who: "target" }),
    );
    expect(undone.state.activation.turn.phase).toBe("acting");
    const redone = unwrap(applyEncounter(undone.state, undone.inverse));
    expect(statusesOf(redone.state, "m1")).not.toContain("Flying");
    expect(redone.state.activation.turn.phase).toBe("idle");
  });
});

describe("apply_status — fall-trigger 2 (landing a can't-move status on a Flying combatant grounds it)", () => {
  test("apply_status Immobilized onto a Flying combatant ALSO removes Flying", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    const r = unwrap(applyStatus({ state: s, id: "m1", status: "Immobilized" }));
    expect(statusesOf(r.state, "m1")).toEqual(expect.arrayContaining(["Immobilized"]));
    expect(statusesOf(r.state, "m1")).not.toContain("Flying");
  });

  test("apply_status Stunned onto a Flying combatant ALSO removes Flying", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    const r = unwrap(applyStatus({ state: s, id: "m1", status: "Stunned" }));
    expect(statusesOf(r.state, "m1")).toEqual(expect.arrayContaining(["Stunned"]));
    expect(statusesOf(r.state, "m1")).not.toContain("Flying");
  });

  test("apply_status onto a NON-Flying combatant is unaffected (regression control)", () => {
    let s = withCombatants(mech("m1", 6));
    const r = unwrap(applyStatus({ state: s, id: "m1", status: "Immobilized" }));
    expect(statusesOf(r.state, "m1")).toEqual(["Immobilized"]);
  });

  test("a status that does NOT bar voluntary movement (e.g. Impaired) never grounds a Flying combatant", () => {
    let s = withCombatants(mech("m1", 6, [flying()]));
    const r = unwrap(applyStatus({ state: s, id: "m1", status: "Impaired" }));
    expect(statusesOf(r.state, "m1")).toEqual(expect.arrayContaining(["Impaired", "Flying"]));
  });

  test("UNDO of the grounding apply_status restores Flying (with its original expiry) AND removes the newly-added status; REDO re-grounds", () => {
    let s = withCombatants(mech("m1", 6, [flying({ kind: "turn", edge: "end", who: "target" })]));
    const fwd = unwrap(applyStatus({ state: s, id: "m1", status: "Stunned" }));
    expect(statusesOf(fwd.state, "m1")).toEqual(expect.arrayContaining(["Stunned"]));
    expect(statusesOf(fwd.state, "m1")).not.toContain("Flying");
    const undone = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(statusesOf(undone.state, "m1")).not.toContain("Stunned");
    expect(undone.state.combatants.m1!.statuses.find((st) => st.name === "Flying")).toEqual(
      flying({ kind: "turn", edge: "end", who: "target" }),
    );
    const redone = unwrap(applyEncounter(undone.state, undone.inverse));
    expect(statusesOf(redone.state, "m1")).toEqual(expect.arrayContaining(["Stunned"]));
    expect(statusesOf(redone.state, "m1")).not.toContain("Flying");
  });
});
