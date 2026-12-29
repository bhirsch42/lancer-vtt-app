/**
 * **The client applies this reducer to a PROJECTED state** — the seam this file exists to guard.
 *
 * `remoteController.dispatch` (`frontend/src/lib/remoteController.ts`) runs `history.applyCommand`
 * — the real, authoritative reducer — against whatever state the client holds, optimistically, and
 * only then sends the command to the server. A reducer path that throws on a player's view doesn't
 * merely mis-predict: it throws **inside the click handler, before the send**, so the command
 * silently never reaches the server at all.
 *
 * Masking is display-only: `projectEncounterFor` redacts no fields, so `playerWire` below returns
 * the exact same reference as its input `EncounterState`. These tests prove `end_turn` applies and
 * `perUnitState` renders correctly on the state a player's client actually holds.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { emptyEncounter } from "./migrate";
import { applyEncounter } from "./reducer";
import { projectEncounterFor } from "./projection";
import { isAble, perUnitState, roundComplete } from "./activation";
import type { Combatant, EncounterState } from "./types";

const GM = "gm";
const PLAYER = "p-1";
const MECH = "m1";
const HOSTILE = "h1";

/** The player's own mech — never projected for its controller, so its `current` is always real. */
function playerMech(): Combatant {
  return {
    id: MECH,
    kind: "mech",
    name: "Recon One",
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      attackBonus: 2, weapons: [], allegiance: "pc",
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: { grid: "square", x: 1, y: 1 },
    controllerSlotId: PLAYER,
  };
}

/**
 * A GM-owned hostile with `disclosure` **deliberately never set**. That absence is the fixture:
 * `disclosureOf` falls back to `"class"`, so the projection masks it — which is what makes this an
 * ordinary fight rather than an exotic one.
 */
function undisclosedHostile(): Combatant {
  return {
    id: HOSTILE,
    kind: "npc",
    name: "Assassin",
    base: {
      maxHp: 15, armor: 0, evasion: 10, edef: 8, speed: 4, size: 1,
      attackBonus: 3, weapons: [], allegiance: "npc",
    },
    current: { hp: 15 },
    statuses: [],
    pos: { grid: "square", x: 5, y: 1 },
    controllerSlotId: null,
  };
}

/** The board mid-fight: the player's mech is activated, one un-acted undisclosed hostile remains. */
function midTurn(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [playerMech(), undisclosedHostile()]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: PLAYER, combatantId: MECH })).state;
}

/**
 * The player's wire, as the encounter room genuinely broadcasts it — then upcast back to
 * `EncounterState`, which is exactly what the client's controller does at runtime.
 */
function playerWire(state: EncounterState): EncounterState {
  return projectEncounterFor(state, PLAYER, "player") as unknown as EncounterState;
}

describe("end_turn applies on a player's projected wire (the reported bug)", () => {
  test("the player's optimistic end_turn does not throw and ends the turn", () => {
    const wire = playerWire(midTurn());
    // A throw here (rather than a returned rejection) happens before the send, so the command
    // would never reach the server at all.
    const result = applyEncounter(wire, { type: "end_turn", actorId: PLAYER, combatantId: MECH });
    expect(result.ok).toBe(true);
    const after = unwrap(result).state.activation;
    expect(after.turn.phase).toBe("idle");
    expect(after.activated).toContain(MECH);
    // The cross-round alternation: the masked hostile is still ABLE, so the round does not
    // end and the next side is the hostiles. Asserting the SIDE (not just "didn't throw") is what
    // proves the unknown-HP unit was counted as able rather than silently dropped from the pool.
    expect(after.activeSide).toBe("npc");
  });

  test("the player's optimistic prediction matches what the server authoritatively computes", () => {
    const authoritative = unwrap(applyEncounter(midTurn(), { type: "end_turn", actorId: PLAYER, combatantId: MECH })).state;
    const predicted = unwrap(applyEncounter(playerWire(midTurn()), { type: "end_turn", actorId: PLAYER, combatantId: MECH })).state;
    // Only the activation half can be compared — `combatants` legitimately differs (that IS the
    // redaction). If these ever diverge the client's optimistic view desyncs from the broadcast.
    expect(predicted.activation).toEqual(authoritative.activation);
  });

  test("the resulting post-end_turn wire renders: perUnitState puts the masked hostile READY", () => {
    const wire = unwrap(applyEncounter(playerWire(midTurn()), { type: "end_turn", actorId: PLAYER, combatantId: MECH })).state;
    // `perUnitState` is what COMBAT.app's turn panel and both inspectors' ACTIVATE gates bind to.
    // Its `"ready"` branch is the OTHER caller of `isAble`, reached only once nobody is mid-turn —
    // i.e. the state this very command produces, so a fault here also breaks the reload.
    const states = perUnitState(wire);
    expect(states[MECH]).toBe("activated");
    expect(states[HOSTILE]).toBe("ready");
  });
});

describe("isAble — unknown HP is ABLE, but visible facts still gate", () => {
  test("a masked hostile with unknown HP is able (a mask conceals HP, not activation state)", () => {
    const wire = playerWire(midTurn());
    expect(isAble(wire.combatants[HOSTILE]!)).toBe(true);
    expect(roundComplete(unwrap(applyEncounter(wire, { type: "end_turn", actorId: PLAYER, combatantId: MECH })).state)).toBe(false);
  });

  test("Destroyed gates activation on the state a player's client actually holds, regardless of disclosure", () => {
    let s = midTurn();
    s = unwrap(applyEncounter(s, {
      type: "apply_status", actorId: GM, combatantId: HOSTILE,
      status: "Destroyed",
    })).state;
    const wire = playerWire(s);
    expect(isAble(wire.combatants[HOSTILE]!)).toBe(false);
    // And the consequence that matters: with no able hostile left, ending the player's turn
    // completes the round instead of passing to a unit that can't act.
    expect(roundComplete(unwrap(applyEncounter(wire, { type: "end_turn", actorId: PLAYER, combatantId: MECH })).state)).toBe(true);
  });

  test("a REAL combatant is unaffected — hp 0 is still not able, hp > 0 still is", () => {
    const s = midTurn();
    expect(isAble(s.combatants[HOSTILE]!)).toBe(true);
    const dead: Combatant = { ...s.combatants[HOSTILE]!, current: { ...s.combatants[HOSTILE]!.current, hp: 0 } };
    expect(isAble(dead)).toBe(false);
  });
});
