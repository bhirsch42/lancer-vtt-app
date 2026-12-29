/**
 * Entry test — `mw_magnetic_cannon`, [rules text omitted]
 *  a Hull save or be pulled 1d3+1 spaces toward you, or as close as possible."
 *
 * A real Line attack from the weapon: a hit character that fails its Hull save is pulled toward
 * the attacker by the rolled distance (both roll branches driven), or stops adjacent when the gap
 * is shorter. Once the attack hits anyone, a character in the Line that it MISSED saves too
 * (`ll1-readiness` 2.3). The wrong carriers each leave the target where it stands: a passed save, a
 * miss on everyone, another Line weapon's hit, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Cell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_magnetic_cannon";
const CANNON: WeaponProfile = { id: ENTITY_ID, name: "Magnetic Cannon", type: "Cannon", mount: "Main", damage: { count: 1, sides: 3, bonus: 1, type: "energy" }, range: [{ kind: "line", val: 8 }], ap: false, overkill: false, reliable: 0 };
const OTHER_LINE: WeaponProfile = { ...CANNON, id: "mw_other_line", name: "Other Line" };

/** A at (5,5) fires down the column at B, four spaces off at (5,9). */
function fixture(): EncounterState {
  return arena(combatant("A", { pos: squareCell(5, 5), weapons: [CANNON, OTHER_LINE], attackBonus: 2 }), combatant("B", { allegiance: "npc", pos: squareCell(5, 9), evasion: 5, maxHp: 30 }));
}

describe("mw_magnetic_cannon — a hit pulls a character that fails its Hull save 1d3+1 toward the attacker", () => {
  const shipped = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };
  const fire = (weapon: string, dice: number[], effects: EffectsConfig = EFFECTS): { r: Resolved; at: Cell | null } => {
    const state = fixture();
    const r = resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon, accuracy: 0 }, input: diceInputSource(scriptedDiceSource(dice)), actorId: "A", effects }));
    return { r, at: unwrap(applyEncounter(state, r.command)).state.combatants.B!.pos ?? null };
  };

  // Dice order: the Line's shared damage pool (base, crit extension), B's d20, B's Hull save d20,
  // then the pull's d3 and (on 1-2) d2.
  test("a failed save with a d3 of 1 and a d2 of 1 pulls 2: from (5,9) to (5,7)", () => {
    const { r, at } = fire(ENTITY_ID, [2, 2, 15, 5, 1, 1]);
    expect(r.steps.find((st) => st.op === "save")).toMatchObject({ actor: "B", against: "hull", result: "fail" });
    expect(at).toEqual(squareCell(5, 7));
  });

  test("a d3 of 1 and a d2 of 2 pulls 3: to (5,6), adjacent to A", () => {
    expect(fire(ENTITY_ID, [2, 2, 15, 5, 1, 2]).at).toEqual(squareCell(5, 6));
  });

  test("a d3 of 3 pulls 4, but the gap is 3: B stops adjacent at (5,6), never on A", () => {
    expect(fire(ENTITY_ID, [2, 2, 15, 5, 3]).at).toEqual(squareCell(5, 6));
  });

  test("a passed save leaves B where it stands", () => {
    expect(fire(ENTITY_ID, [2, 2, 15, 15]).at).toEqual(squareCell(5, 9));
  });

  test("a miss on everyone makes no save and pulls nothing", () => {
    const { r, at } = fire(ENTITY_ID, [2, 2, 1]);
    expect(r.steps.some((st) => st.op === "save")).toBe(false);
    expect(at).toEqual(squareCell(5, 9));
  });

  test("a character in the Line the attack MISSED still saves once it hit someone: C (missed) fails and is pulled too", () => {
    // B at (5,9) is hit; C at (5,7) stands in the same Line and is missed. Dice: the shared pool
    // (2, 2), B's d20 15 (hit), C's d20 1 (miss), then B's save 5 (fail) with d3 1 and d2 1 (pull 2),
    // then C's save 5 (fail) with d3 1 and d2 1 (pull 2, stopped adjacent at (5,6)).
    const state = arena(
      combatant("A", { pos: squareCell(5, 5), weapons: [CANNON], attackBonus: 2 }),
      combatant("B", { allegiance: "npc", pos: squareCell(5, 9), evasion: 5, maxHp: 30 }),
      combatant("C", { allegiance: "npc", pos: squareCell(5, 7), evasion: 5, maxHp: 30 }),
    );
    const r = resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: ENTITY_ID, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([2, 2, 15, 1, 5, 1, 1, 5, 1, 1])), actorId: "A", effects: EFFECTS }));
    expect(r.steps.filter((st) => st.op === "to_hit").map((st) => st.op === "to_hit" && [st.target, st.result])).toEqual([
      ["B", "hit"],
      ["C", "miss"],
    ]);
    expect(r.steps.filter((st) => st.op === "save").map((st) => st.op === "save" && [st.actor, st.result])).toEqual([
      ["B", "fail"],
      ["C", "fail"],
    ]);
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.C!.pos).toEqual(squareCell(5, 6));
  });

  test("another Line weapon's hit pulls nothing", () => {
    const { r, at } = fire("mw_other_line", [2, 2, 15]);
    expect(r.steps.some((st) => st.op === "save")).toBe(false);
    expect(at).toEqual(squareCell(5, 9));
  });

  test("CONTROL — the same hit with the entity out of the overlay pulls nothing", () => {
    expect(fire(ENTITY_ID, [2, 2, 15], { overlay: { ...SEED_OVERLAY } }).at).toEqual(squareCell(5, 9));
  });
});
