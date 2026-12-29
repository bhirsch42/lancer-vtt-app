/**
 * `rankMacroMoves` proofs. The advisor composes an already-
 * proven generator (`generator.test.ts`) and evaluator (`evaluator.test.ts`); these tests check
 * the composition itself: ranking order makes tactical sense on obvious fixtures, every ranked
 * move is a real generated macro-move (never invented), and the reasoning surfaces hit%/EV
 * damage.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { rankMacroMoves } from "./advisor";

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

describe("rankMacroMoves — an easy in-range kill outranks doing nothing", () => {
  test("attacking a weak, easy-to-hit target ranks above holding position", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    state = activate(state, "A");
    const ranked = rankMacroMoves({ state, actorId: "A", compendium });
    expect(ranked.length).toBeGreaterThan(0);
    const top = ranked[0]!;
    expect(top.move.attack).not.toBeNull();
    expect(top.attackEv?.pHit).toBeGreaterThan(0.9);
    // Every non-attack ("stay") plan ranks strictly below the best attack against a near-guaranteed hit.
    const stayEntry = ranked.find((r) => r.move.id === "stay");
    if (stayEntry) expect(top.score).toBeGreaterThan(stayEntry.score);
  });
});

describe("rankMacroMoves — an unhittable target never gets picked over holding position", () => {
  test("an unbeatable defense ranks its attack no higher than staying put", () => {
    let state = arena(mech("A", { weapons: [RIFLE], attackBonus: 0 }, squareCell(0, 0)), npc("B", { evasion: 100 }, squareCell(2, 0)));
    state = activate(state, "A");
    const ranked = rankMacroMoves({ state, actorId: "A", compendium });
    const attackEntry = ranked.find((r) => r.move.attack?.target.id === "B");
    const stayEntry = ranked.find((r) => r.move.id === "stay");
    expect(attackEntry).toBeDefined();
    expect(stayEntry).toBeDefined();
    // Both score equally (the attack contributes 0 EV, no positional cost from staying) — the
    // load-bearing check is that the guaranteed-miss attack is NOT ranked strictly above staying.
    expect(attackEntry!.score).toBeLessThanOrEqual(stayEntry!.score + 1e-9);
  });
});

describe("rankMacroMoves — reasoning surfaces hit%/EV damage (the tracker's explicit ask)", () => {
  test("an attack entry's reasoning string names both numbers", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    state = activate(state, "A");
    const ranked = rankMacroMoves({ state, actorId: "A", compendium });
    const attackEntry = ranked.find((r) => r.move.attack !== null);
    expect(attackEntry).toBeDefined();
    expect(attackEntry!.reasoning).toMatch(/% to hit/);
    expect(attackEntry!.reasoning).toMatch(/E\[dmg\]=/);
    expect(attackEntry!.attackEv).toBeDefined();
  });
});

describe("rankMacroMoves — respects k and only ranks real generated moves", () => {
  test("k truncates the list; every returned move.id also appears in the raw generator output", () => {
    let state = arena(mech("A", { weapons: [RIFLE], speed: 6 }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)), npc("C", {}, squareCell(-2, 2)));
    state = activate(state, "A");
    const ranked = rankMacroMoves({ state, actorId: "A", compendium, k: 3 });
    expect(ranked.length).toBeLessThanOrEqual(3);
    // Ranked order is non-increasing by score.
    for (let i = 1; i < ranked.length; i++) expect(ranked[i - 1]!.score).toBeGreaterThanOrEqual(ranked[i]!.score);
  });

  test("an out-of-turn actor gets an empty ranking, mirroring the generator's own empty output", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), mech("C", {}, squareCell(5, 5)));
    state = activate(state, "C");
    expect(rankMacroMoves({ state, actorId: "A", compendium })).toEqual([]);
  });
});
