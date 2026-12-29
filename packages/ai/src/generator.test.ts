/**
 * `generateMacroMoves` proofs. The bar: every generated macro-move passes the same `checkX`
 * predicates the room gates on, and known-illegal fixtures are never generated. Every generated
 * move is round-tripped back through
 * `checkAttackLegal`/`checkMoveLegal` (the same ladder `backend/src/encounterRoom.ts` runs) and
 * — for the move leg — through the real `move_token` reducer, to prove "executable verbatim."
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { checkAttackLegal, checkBarrageLegal, checkMoveLegal } from "./legality";
import { generateMacroMoves } from "./generator";

const GM = "gm";
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], coreActionIds: [], ...over },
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
    base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", coreActionIds: [], ...over },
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

describe("generateMacroMoves — legality round-trip", () => {
  test("every generated move is confirmed legal by checkMoveLegal/checkAttackLegal", () => {
    let state = arena(mech("A", { weapons: [RIFLE], speed: 4 }, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)), npc("C", {}, squareCell(-3, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.length).toBeGreaterThan(0);

    for (const move of moves) {
      if (move.moved) {
        expect(checkMoveLegal(state, "A", move.destination).ok).toBe(true);
        // The exact intent is a real move_token the reducer accepts verbatim.
        const applied = applyEncounter(state, { type: "move_token", actorId: GM, combatantId: "A", to: move.destination });
        expect(applied.ok).toBe(true);
      }
      if (move.attack) {
        // Re-check against a state where the actor has actually arrived (mirrors the generator's
        // own hypothetical-position check) — proves the emitted RequestAttack is genuinely legal
        // post-move, not just legal from the ORIGINAL position.
        const arrived = move.moved
          ? unwrap(applyEncounter(state, { type: "move_token", actorId: GM, combatantId: "A", to: move.destination })).state
          : state;
        const intent = move.attack.intent;
        expect((intent.type === "request_barrage" ? checkBarrageLegal(arrived, intent) : checkAttackLegal(arrived, intent)).ok).toBe(true);
      }
    }
  });

  test("at least one attack macro-move is generated when a target is in range", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.some((m) => m.attack !== null)).toBe(true);
  });

  test("a move-only 'stay' plan is always offered", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.some((m) => m.id === "stay" && m.attack === null)).toBe(true);
  });

  test("every emitted RequestMove carries the actor's own id and a WireCell destination", () => {
    let state = arena(mech("A", { speed: 4 }, squareCell(0, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    for (const m of moves) {
      if (m.moveIntent) {
        expect(m.moveIntent.combatantId).toBe("A");
        expect(m.moveIntent.type).toBe("request_move");
      }
    }
  });
});

describe("generateMacroMoves — known-illegal fixtures are never generated", () => {
  test("out of turn — the acting combatant isn't A", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), mech("C", {}, squareCell(5, 5)), npc("B", {}, squareCell(3, 0)));
    state = activate(state, "C");
    expect(generateMacroMoves({ state, actorId: "A", compendium })).toEqual([]);
  });

  test("an unplaced combatant generates nothing", () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, null));
    expect(generateMacroMoves({ state, actorId: "A", compendium })).toEqual([]);
  });

  test("a nonexistent actor id generates nothing", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)));
    expect(generateMacroMoves({ state, actorId: "ghost", compendium })).toEqual([]);
  });

  test("Stunned bars every macro-move (the generator never offers an attack a Stunned unit can't legally take)", () => {
    let state = arena(
      { ...mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), statuses: [{ name: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" } as const }] },
      npc("B", {}, squareCell(2, 0)),
    );
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.every((m) => m.attack === null)).toBe(true);
  });

  test("no target out of range or the attack leg is simply absent, never an illegal attack", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(50, 50)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.every((m) => m.attack === null)).toBe(true);
  });

  test("a target the same side as the actor is never offered", () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), mech("Ally", {}, squareCell(2, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.every((m) => m.attack === null || m.attack.target.id !== "Ally")).toBe(true);
  });
});

describe("generateMacroMoves — Ram against a larger target never appears (checkRamSize wired through)", () => {
  test("no act_ram attack move against an oversized target", () => {
    let state = arena(mech("A", { size: 1, coreActionIds: ["mech:ram"] }, squareCell(0, 0)), npc("B", { size: 2 }, squareCell(1, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.every((m) => m.attack === null || m.attack.weapon !== "act_ram")).toBe(true);
  });

  test("act_ram IS offered against a same-size adjacent target", () => {
    let state = arena(mech("A", { size: 1, coreActionIds: ["mech:ram"] }, squareCell(0, 0)), npc("B", { size: 1 }, squareCell(1, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium });
    expect(moves.some((m) => m.attack?.weapon === "act_ram")).toBe(true);
  });
});

describe("generateMacroMoves — a Trampler plans its route (`landing-zone-full-automation` Q2)", () => {
  const wall = (x: number, y: number): Combatant => ({
    id: `wall-${x}-${y}`,
    kind: "object",
    name: "Wall",
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: { blocksMovement: true }, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(x, y),
  });
  const key = (c: Cell) => `${(c as { x: number }).x},${(c as { y: number }).y}`;
  // A one-wide corridor along the map's top edge (row 0), walled on row 1: an ally behind the
  // Trampler at (3,0), a hostile ahead at (6,0).
  const corridor = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((x) => wall(x, 1));
  function trampler(): EncounterState {
    const a = { ...mech("A", { speed: 4 }, squareCell(4, 0)), statuses: [{ name: "Trampling", expiry: { kind: "until_removed" as const } }] };
    return activate(arena(a, mech("ally", {}, squareCell(3, 0)), npc("foe", {}, squareCell(6, 0)), ...corridor), "A");
  }

  test("past the hostile, the move carries the path through him and executes verbatim", () => {
    const state = trampler();
    const past = generateMacroMoves({ state, actorId: "A", compendium }).find((m) => m.moved && key(m.destination) === "7,0");
    expect(past?.moveIntent?.path?.map((c) => key(c as Cell))).toEqual(["4,0", "5,0", "6,0", "7,0"]);
    expect(past?.moveCost).toBe(3);
    const applied = applyEncounter(state, { type: "move_token", actorId: GM, combatantId: "A", to: past!.destination, path: past!.moveIntent!.path as Cell[] });
    expect(applied.ok).toBe(true);
  });

  test("nothing is planned past the ally: every route there crosses him", () => {
    const moves = generateMacroMoves({ state: trampler(), actorId: "A", compendium });
    expect(moves.some((m) => m.moved && (m.destination as { x: number }).x < 3)).toBe(false);
  });
});
