/**
 * `teleport_token` reducer + `teleportTargets` selector (RAW Core p.63 TELEPORTATION) — the third
 * movement peer to `move_token`/`place_token`. Mirrors `reducer.test.ts`'s `move_token` describe
 * block's harness/conventions exactly (hex grid,
 * `withCombatants`/`expectRoundTrip`/`expectRejected`/`actingBudget`).
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { hexCell, IMMOBILIZED_STATUS } from "./types";
import type { Cell, Combatant, EncounterState } from "./types";
import { teleportTargets } from "./movement";
import type { EncounterCommand } from "./commands";

const ACTOR = "actor-1";

function actingBudget(s: EncounterState) {
  if (s.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return s.activation.turn.budget;
}

function expectRejected<V>(r: ReturnType<typeof applyEncounter>) {
  expect(r.ok).toBe(false);
  return r;
}

/** A mech fixture, optionally carrying the frozen teleport capability. */
function mech(id: string, opts: { range?: number; speed?: number } = {}): Combatant {
  const { range, speed = 4 } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed, size: 1, allegiance: "pc",
      ...(range !== undefined ? { teleport: { range } } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function withCombatants(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-hex");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  }
  return s;
}

function placeAt(state: EncounterState, id: string, cell: Cell): EncounterState {
  return unwrap(applyEncounter(state, { type: "move_token", actorId: ACTOR, combatantId: id, to: cell })).state;
}

function activate(state: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: ACTOR, combatantId: id })).state;
}

function expectRoundTrip(state: EncounterState, command: EncounterCommand): EncounterState {
  const fwd = unwrap(applyEncounter(state, command));
  const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
  expect(back.state).toEqual(state);
  return fwd.state;
}

const ORIGIN: Cell = hexCell(0, 0);

describe("teleport_token", () => {
  test("teleports to a free in-range cell, charging exactly a flat 1 space regardless of distance", () => {
    let s = placeAt(withCombatants(mech("m1", { range: 5 })), "m1", ORIGIN);
    s = activate(s, "m1"); // budget 4
    const dest = hexCell(4, 0); // distance 4, well within range 5 but > 1
    const fwd = unwrap(applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: dest }));
    expect(fwd.state.combatants["m1"]!.pos).toEqual(dest);
    // Flat 1, not the distance travelled (4).
    expect(actingBudget(fwd.state).move).toBe(3);
  });

  test("undo/redo round-trips both position and the spent budget", () => {
    let s = placeAt(withCombatants(mech("m1", { range: 5 })), "m1", ORIGIN);
    s = activate(s, "m1");
    const dest = hexCell(4, 0);
    expectRoundTrip(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: dest });
    // Explicit forward/undo/redo chain.
    const fwd = unwrap(applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: dest }));
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state.combatants["m1"]!.pos).toEqual(ORIGIN);
    expect(actingBudget(back.state).move).toBe(4);
    const redo = unwrap(applyEncounter(back.state, back.inverse));
    expect(redo.state.combatants["m1"]!.pos).toEqual(dest);
    expect(actingBudget(redo.state).move).toBe(3);
  });

  test("rejects a combatant with no teleport capability at all", () => {
    let s = placeAt(withCombatants(mech("m1")), "m1", ORIGIN); // no `teleport` field
    s = activate(s, "m1");
    expectRejected(
      applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0) }),
    );
  });

  test("rejects an out-of-range destination", () => {
    let s = placeAt(withCombatants(mech("m1", { range: 2 })), "m1", ORIGIN);
    s = activate(s, "m1");
    expectRejected(
      applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: hexCell(3, 0) }),
    );
  });

  test("rejects an occupied destination", () => {
    let s = withCombatants(mech("m1", { range: 5 }), mech("m2"));
    s = placeAt(s, "m1", ORIGIN);
    s = placeAt(s, "m2", hexCell(3, 0));
    s = activate(s, "m1");
    expectRejected(
      applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: hexCell(3, 0) }),
    );
  });

  test("rejects an Immobilized teleporter (RAW p.63: still counts as movement)", () => {
    let s = placeAt(withCombatants(mech("m1", { range: 5 })), "m1", ORIGIN);
    s = activate(s, "m1");
    s = unwrap(
      applyEncounter(s, { type: "apply_status", actorId: ACTOR, combatantId: "m1", status: IMMOBILIZED_STATUS }),
    ).state;
    expectRejected(
      applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: hexCell(2, 0) }),
    );
  });

  test("rejects an unplaced combatant (teleport moves an already-deployed unit)", () => {
    const s = withCombatants(mech("m1", { range: 5 }));
    expectRejected(
      applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: ORIGIN }),
    );
  });

  test("rejects a teleport while it isn't the combatant's turn", () => {
    let s = withCombatants(mech("m1", { range: 5 }), mech("m2", { range: 5 }));
    s = placeAt(s, "m1", ORIGIN);
    s = placeAt(s, "m2", hexCell(6, 0));
    s = activate(s, "m2"); // m1 is not acting
    expectRejected(
      applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0) }),
    );
  });

  test("rejects when the acting unit's move budget is already spent", () => {
    let s = placeAt(withCombatants(mech("m1", { range: 5, speed: 1 })), "m1", ORIGIN);
    s = activate(s, "m1"); // budget 1
    s = unwrap(
      applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: hexCell(1, 0) }),
    ).state; // spends the whole budget (1)
    expect(actingBudget(s).move).toBe(0);
    expectRejected(
      applyEncounter(s, { type: "teleport_token", actorId: ACTOR, combatantId: "m1", to: hexCell(5, 0) }),
    );
  });
});

describe("teleportTargets", () => {
  test("returns free in-range cells and excludes out-of-range ones", () => {
    let s = withCombatants(mech("m1", { range: 2 }));
    s = placeAt(s, "m1", ORIGIN);
    const targets = teleportTargets(s, s.combatants["m1"]!)!;
    expect(targets.has("2,0")).toBe(true); // distance 2 — within range
    expect(targets.has("3,0")).toBe(false); // distance 3 — out of range 2
  });

  test("excludes an occupied cell from the target set", () => {
    let s = withCombatants(mech("m1", { range: 3 }), mech("m2"));
    s = placeAt(s, "m1", ORIGIN);
    const blockedCell = hexCell(1, 0);
    s = placeAt(s, "m2", blockedCell);
    const targets = teleportTargets(s, s.combatants["m1"]!)!;
    // (1,0) is within range 3 but occupied by m2 — must not appear.
    const occupiedKey = [...targets].find((k) => k === "1,0");
    expect(occupiedKey).toBeUndefined();
    // A free in-range cell (e.g. (2,0)) IS present.
    expect(targets.has("2,0")).toBe(true);
    // An out-of-range cell (distance 4 > range 3) is absent.
    expect(targets.has("4,0")).toBe(false);
  });

  test("returns null for an unplaced combatant or one with no teleport capability", () => {
    const s = withCombatants(mech("m1", { range: 3 }), mech("m2"));
    expect(teleportTargets(s, s.combatants["m1"]!)).toBeNull(); // unplaced
    const placed = placeAt(withCombatants(mech("m2")), "m2", ORIGIN);
    expect(teleportTargets(placed, placed.combatants["m2"]!)).toBeNull(); // no capability
  });
});
