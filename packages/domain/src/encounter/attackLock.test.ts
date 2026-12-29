/**
 * The **mid-attack lock** reducer commands — `open_attack` / `close_attack` flip the synced lock
 * inside the `acting` arm of `Turn`, tagged with the action that opened it (Barrage, Skirmish, …).
 * A standard `move_token` by the lock-holder is DELIBERATELY allowed while the lock is open — a
 * move is not an action; RAW Core Ordnance p.105 "can still act and move normally after attacking"
 * — so the Ordnance sequence `barrage → fire Ordnance opener → move → fire secondary` is legal.
 * Boost, by contrast, stays BLOCKED mid-lock: it's a Quick action, not a move, and self-enforces in
 * this reducer, so its lock wall lives here beside `prepare`'s. These are the pure reducer-tier
 * walls (the room is the legality wall in front of them); here we prove the state transitions, the
 * lossless inverses (round-trip undo/redo), that the standard move rides through mid-lock, and that
 * Boost does not — all in isolation.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter } from "./reducer";
import { emptyEncounter } from "./migrate";
import { squareCell, activeAttack } from "./types";
import type { Combatant, EncounterState } from "./types";

const ACTOR = "gm";

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A square encounter with `m1` placed and mid-turn (the only state the lock can exist in). */
function actingState(): EncounterState {
  let s = emptyEncounter("enc", "Test", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: mech("m1") })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: ACTOR, combatantId: "m1", to: squareCell(5, 5) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ACTOR, combatantId: "m1" })).state;
  return s;
}

describe("open_attack / close_attack (the mid-attack lock)", () => {
  test("open_attack records the weapon into a fresh lock on the acting actor", () => {
    const s = actingState();
    expect(activeAttack(s.activation)).toBe(null);
    const r = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" }));
    expect(activeAttack(r.state.activation)).toEqual({ action: "barrage", weapons: ["w1"] });
  });

  test("open_attack APPENDS to an existing lock (forward-compatible multi-shot recording)", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w2" })).state;
    expect(activeAttack(s.activation)).toEqual({ action: "barrage", weapons: ["w1", "w2"] });
  });

  test("open_attack stamps a Skirmish-tagged lock too (the shared slot, `barrage-aux-rider` Phase 2)", () => {
    const s = actingState();
    const r = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "skirmish", weapon: "w1" }));
    expect(activeAttack(r.state.activation)).toEqual({ action: "skirmish", weapons: ["w1"] });
  });

  test("close_attack clears the lock", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" })).state;
    s = unwrap(applyEncounter(s, { type: "close_attack", actorId: ACTOR, combatantId: "m1" })).state;
    expect(activeAttack(s.activation)).toBe(null);
  });

  test("open_attack's inverse round-trips (undo clears the lock again)", () => {
    const s = actingState();
    const r = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" }));
    const back = unwrap(applyEncounter(r.state, r.inverse));
    expect(activeAttack(back.state.activation)).toBe(null);
  });

  test("close_attack's inverse restores the lock with its recorded weapons", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" })).state;
    const r = unwrap(applyEncounter(s, { type: "close_attack", actorId: ACTOR, combatantId: "m1" }));
    const back = unwrap(applyEncounter(r.state, r.inverse));
    expect(activeAttack(back.state.activation)).toEqual({ action: "barrage", weapons: ["w1"] });
  });

  test("open/close on an IDLE turn is a no-op (the lock is unrepresentable when nobody acts)", () => {
    let s = emptyEncounter("enc", "Test", "2d-square");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: mech("m1") })).state;
    const r = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" }));
    expect(activeAttack(r.state.activation)).toBe(null); // idle → no lock
  });
});

describe("move_token is allowed mid-attack (the standard move rides through an open lock)", () => {
  test("the acting actor CAN make a standard move while its attack lock is open, and the lock survives", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" })).state;
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.state.combatants["m1"]!.pos).toEqual(squareCell(6, 5)); // moved
      expect(activeAttack(r.value.state.activation)).toEqual({ action: "barrage", weapons: ["w1"] }); // lock intact through the move
    }
  });

  test("the standard move is likewise legal after close_attack (unchanged)", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" })).state;
    s = unwrap(applyEncounter(s, { type: "close_attack", actorId: ACTOR, combatantId: "m1" })).state;
    const r = applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: "m1", to: squareCell(6, 5) });
    expect(r.ok).toBe(true);
  });
});

describe("boost is hard-rejected mid-attack (a Quick action, unlike the standard move)", () => {
  test("the acting actor CANNOT Boost while its attack lock is open — even with a FULL action budget", () => {
    let s = actingState();
    // open_attack records the lock WITHOUT spending the action budget, so the mech still holds a
    // full Quick action here — proving the reject is the lock, not the budget wall below it.
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" })).state;
    const r = applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "m1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(String(r.error)).toContain("mid-attack");
  });

  test("after close_attack the same Boost is allowed again (the gate lifts with the lock)", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "w1" })).state;
    s = unwrap(applyEncounter(s, { type: "close_attack", actorId: ACTOR, combatantId: "m1" })).state;
    const r = applyEncounter(s, { type: "boost", actorId: ACTOR, combatantId: "m1" });
    expect(r.ok).toBe(true);
  });
});

describe("open_attack mounts / convert_barrage_to_skirmish (decisions/0049, 2026-09-24 amendment)", () => {
  test("open_attack stores the committed mounts and keeps them across appends", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "0:0", mounts: ["mount:0", "mount:1"] })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "1:0" })).state;
    expect(activeAttack(s.activation)).toEqual({ action: "barrage", weapons: ["0:0", "1:0"], mounts: ["mount:0", "mount:1"] });
  });

  test("convert re-prices Full → Quick, moves the ledger use barrage → skirmish, and drops the lock", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2, actionId: "barrage" })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "0:0", mounts: ["mount:0", "mount:1"] })).state;
    const r = unwrap(applyEncounter(s, { type: "convert_barrage_to_skirmish", actorId: ACTOR, combatantId: "m1" }));
    const turn = r.state.activation.turn;
    if (turn.phase !== "acting") throw new Error("expected acting");
    expect(turn.budget.actions).toBe(1);
    expect(turn.budget.spent).toEqual({ actions: 1, move: 0 });
    expect(turn.budget.actionUses).toEqual({ skirmish: 1 });
    expect(activeAttack(r.state.activation)).toBe(null);
  });

  test("convert's inverse restores the Full spend, the barrage ledger entry, and the open lock", () => {
    let s = actingState();
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: ACTOR, points: 2, actionId: "barrage" })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: ACTOR, combatantId: "m1", action: "barrage", weapon: "0:0", mounts: ["mount:0", "mount:1"] })).state;
    const r = unwrap(applyEncounter(s, { type: "convert_barrage_to_skirmish", actorId: ACTOR, combatantId: "m1" }));
    const back = unwrap(applyEncounter(r.state, r.inverse));
    expect(back.state.activation).toEqual(s.activation);
  });
});
