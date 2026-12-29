/**
 * `pickActivation` proofs — the activation-pick argmax:
 * of the still-activatable units on a side, pick whichever one's own best plan
 * (`rankMacroMoves`'s top-1 score) is highest, skipping anyone who can't legally activate.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { pickActivation } from "./activationPick";

const GM = "gm";
const compendium = loadCoreCompendium();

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
    base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos,
  };
}

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function activate(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

function endTurn(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "end_turn", actorId: GM, combatantId: id })).state;
}

describe("pickActivation — argmax over per-unit best plans", () => {
  test("picks the PC whose best plan (an easy guaranteed kill) beats the other's (an unhittable target)", () => {
    // A has a near-guaranteed kill available (foe1's evasion is deeply negative); B's only
    // target (foe2) is unhittable, so B's best plan is no better than holding position.
    const state = arena(
      mech("A", { weapons: [RIFLE] }, squareCell(0, 0)),
      mech("B", { weapons: [RIFLE], attackBonus: 0 }, squareCell(20, 20)),
      npc("foe1", { evasion: -10 }, squareCell(2, 0)),
      npc("foe2", { evasion: 100 }, squareCell(20, 22)),
    );

    const picked = pickActivation({ state, side: "pc", compendium });
    expect(picked).toBe("A");
  });

  test("skips a unit that has already activated this round, picking the remaining candidate", () => {
    let state = arena(
      mech("A", { weapons: [RIFLE] }, squareCell(0, 0)),
      mech("B", { weapons: [RIFLE] }, squareCell(4, 0)),
      npc("foe", { evasion: -10 }, squareCell(2, 0)),
    );
    // A activates and ends its turn — no longer a candidate this round.
    state = activate(state, "A");
    state = endTurn(state, "A");

    const picked = pickActivation({ state, side: "pc", compendium });
    expect(picked).toBe("B");
  });

  test("skips a destroyed unit even though it hasn't formally acted", () => {
    let state = arena(
      mech("A", { weapons: [RIFLE] }, squareCell(0, 0)),
      mech("B", { weapons: [RIFLE] }, squareCell(4, 0)),
      npc("foe", { evasion: -10 }, squareCell(2, 0)),
    );
    state = unwrap(applyEncounter(state, { type: "apply_status", actorId: GM, combatantId: "A", status: "Destroyed" })).state;

    const picked = pickActivation({ state, side: "pc", compendium });
    expect(picked).toBe("B");
  });

  test("returns null when the side has no able un-acted units left", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("foe", {}, squareCell(2, 0)));
    state = activate(state, "A");
    state = endTurn(state, "A");

    const picked = pickActivation({ state, side: "pc", compendium });
    expect(picked).toBeNull();
  });

  test("never considers a candidate on the other side", () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("foe", { evasion: -10 }, squareCell(2, 0)));
    const picked = pickActivation({ state, side: "npc", compendium });
    expect(picked).toBe("foe");
  });
});
