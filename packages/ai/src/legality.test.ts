/**
 * `checkAttackLegal`/`checkMoveLegal` proofs. The bar: every generated macro-move passes the
 * same `checkX` predicates the room gates on, and known-illegal fixtures are never generated.
 * These tests exercise the legality ladder
 * directly against known-legal and known-illegal fixtures, cross-checked against the SAME
 * `@lancer-vtt/rules` predicates the room itself calls (never re-implemented).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { checkAttackLegal, checkMoveLegal } from "./legality";

const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", ...over },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function activate(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

describe("checkAttackLegal — a plain in-range attack on the acting unit's turn is legal", () => {
  test("ok", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    state = activate(state, "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(true);
  });
});

describe("checkAttackLegal — known-illegal fixtures are rejected, matching the room's own ladder", () => {
  test("out of turn (not this combatant's activation)", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), mech("C", {}, squareCell(0, 1)), npc("B", {}, squareCell(3, 0)));
    state = activate(state, "C"); // C is acting, not A
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });

  test("out of weapon range", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(20, 0)));
    state = activate(state, "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });

  test("unknown weapon key on a loadout", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    state = activate(state, "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "nonexistent-weapon", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });

  test("a Hidden target can't be directly targeted", () => {
    let state = arena(
      mech("A", { weapons: [RIFLE] }, squareCell(0, 0)),
      { ...npc("B", {}, squareCell(3, 0)), statuses: [{ name: "Hidden", expiry: { kind: "until_removed" } as const }] },
    );
    state = activate(state, "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });

  test("Stunned bars the attacker from acting at all", () => {
    let state = arena(
      { ...mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), statuses: [{ name: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" } as const }] },
      npc("B", {}, squareCell(3, 0)),
    );
    state = activate(state, "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });

  test("Ram against a larger target is rejected (checkRamSize)", () => {
    let state = arena(mech("A", { size: 1 }, squareCell(0, 0)), npc("B", { size: 2 }, squareCell(1, 0)));
    state = activate(state, "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "act_ram", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });

  test("a reaction attack is out of v1 scope — rejected, never silently accepted", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    state = activate(state, "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0, reaction: true };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });

  test("over the action-point budget (no actions left this turn)", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    state = activate(state, "A");
    const turn = state.activation.turn;
    if (turn.phase !== "acting") throw new Error("expected acting");
    state = { ...state, activation: { ...state.activation, turn: { ...turn, budget: { ...turn.budget, actions: 0 } } } };
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 };
    expect(checkAttackLegal(state, intent).ok).toBe(false);
  });
});

describe("checkMoveLegal — matches move_token's own wall", () => {
  test("a reachable cell within Speed is legal", () => {
    let state = arena(mech("A", {}, squareCell(0, 0)));
    state = activate(state, "A");
    expect(checkMoveLegal(state, "A", squareCell(2, 0)).ok).toBe(true);
    expect(applyEncounter(state, { type: "move_token", actorId: GM, combatantId: "A", to: squareCell(2, 0) }).ok).toBe(true);
  });

  test("a cell beyond Speed is illegal, matching move_token's own reject", () => {
    let state = arena(mech("A", { speed: 4 }, squareCell(0, 0)));
    state = activate(state, "A");
    expect(checkMoveLegal(state, "A", squareCell(20, 0)).ok).toBe(false);
    expect(applyEncounter(state, { type: "move_token", actorId: GM, combatantId: "A", to: squareCell(20, 0) }).ok).toBe(false);
  });

  test("moving on a unit that isn't the acting combatant is illegal", () => {
    let state = arena(mech("A", {}, squareCell(0, 0)), mech("C", {}, squareCell(5, 5)));
    state = activate(state, "C");
    expect(checkMoveLegal(state, "A", squareCell(1, 0)).ok).toBe(false);
  });
});

import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData } from "@lancer-vtt/domain";
import { spawnMech } from "@lancer-vtt/rules";

describe("checkAttackLegal — the Leviathan's Spin-Up profile can't Skirmish, its Standard can (Core p.134)", () => {
  test("the intent's profile reaches the Superheavy gate", () => {
    const pilot: PilotData = {
      id: "pilot-A", callsign: "A", name: "A", level: 3,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {}, talents: {}, licenses: [{ id: "mf_drake", rank: 3 }], coreBonuses: [], gear: [], printedMechs: {},
      mechs: [{ id: "m1", name: "A", frameId: "mf_drake", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Superheavy", slots: [{ weaponId: "mw_leviathan_heavy_assault_cannon" }] }] }] }],
      owner: null,
    };
    const drake = { ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot, mechIdx: 0, compendium: loadCoreCompendium() })), pos: squareCell(0, 0) };
    const state = activate(arena(drake, npc("B", {}, squareCell(3, 0))), "A");
    const shot = (profile: string): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "0:0", profile, accuracy: 0 });

    const spin = checkAttackLegal(state, shot("mw_leviathan_heavy_assault_cannon__spin_up_mode"));
    expect(spin.ok).toBe(false);
    if (!spin.ok) expect(spin.error).toContain("only be fired as part of a Barrage");
    expect(checkAttackLegal(state, shot("mw_leviathan_heavy_assault_cannon__standard")).ok).toBe(true);
  });
});
