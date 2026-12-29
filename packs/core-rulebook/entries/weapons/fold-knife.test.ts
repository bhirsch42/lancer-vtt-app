/**
 * Entry test — `mw_fold_knife`, [rules text omitted]
 * the attack resolves."
 *
 * A Fold Knife crit asks the attacker for a space on the board, offering free spaces within 2 past
 * the target and its own space to stay; the answer teleports it there. The wrong carriers ask
 * nothing: a Fold Knife hit that is not a crit, another melee weapon's crit, and the same crit
 * with the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, teleportPromptId, type EffectsConfig } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_fold_knife";
const FOLD_KNIFE: WeaponProfile = { id: ENTITY_ID, name: "Fold Knife", type: "Melee", mount: "Auxiliary", damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
const KNIFE: WeaponProfile = { ...FOLD_KNIFE, id: "mw_combat_knife", name: "Knife" };
const CRIT = [20, 2, 3];
const HIT = [15, 2];

/** A (both knives) at (0,0) against B (evasion 5) at (1,0); C blocks (0,1). */
function fixture(): EncounterState {
  return arena(
    combatant("A", { pos: squareCell(0, 0), weapons: [FOLD_KNIFE, KNIFE], attackBonus: 2 }),
    combatant("B", { allegiance: "npc", pos: squareCell(1, 0), evasion: 5 }),
    combatant("C", { allegiance: "npc", pos: squareCell(0, 1), evasion: 5 }),
  );
}

describe("mw_fold_knife — a crit lets the attacker teleport 2", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
  const attack = (args: { weapon: string; dice: number[]; choices?: Record<string, string>; effects?: EffectsConfig }) =>
    resolve({
      state: fixture(),
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: args.weapon, accuracy: 0, ...(args.choices ? { choices: args.choices } : {}) },
      input: diceInputSource(scriptedDiceSource(args.dice)),
      actorId: "A",
      effects: args.effects ?? { overlay, interactive: true },
    });

  test("a Fold Knife crit asks A for a cell: free spaces within 2 (past B and C), and its own space to stay", () => {
    const r = attack({ weapon: ENTITY_ID, dice: CRIT });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.promptId).toBe(teleportPromptId("A"));
    expect(r.answerKind).toBe("cell");
    const ids = r.options.map((o) => o.id);
    expect(ids[0]).toBe("0,0");
    expect(ids).toContain("2,0");
    expect(ids).toContain("0,2");
    expect(ids).not.toContain("1,0");
    expect(ids).not.toContain("3,0");
  });

  test("the answer teleports A there after the hit lands", () => {
    const state = fixture();
    const r = resolvedOrThrow(attack({ weapon: ENTITY_ID, dice: CRIT, choices: { [teleportPromptId("A")]: "2,0" } }));
    expect(toHitStepOf(r).result).toBe("crit");
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.A!.pos).toEqual(squareCell(2, 0));
    expect(after.combatants.B!.current.hp).toBeLessThan(state.combatants.B!.current.hp);
  });

  test("picking its own space stays put", () => {
    const state = fixture();
    const r = resolvedOrThrow(attack({ weapon: ENTITY_ID, dice: CRIT, choices: { [teleportPromptId("A")]: "0,0" } }));
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.A!.pos).toEqual(squareCell(0, 0));
  });

  test("a Fold Knife hit that is not a crit asks nothing", () => {
    const r = resolvedOrThrow(attack({ weapon: ENTITY_ID, dice: HIT }));
    expect(toHitStepOf(r).result).toBe("hit");
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("another melee weapon's crit asks nothing", () => {
    const r = resolvedOrThrow(attack({ weapon: "mw_combat_knife", dice: CRIT }));
    expect(toHitStepOf(r).result).toBe("crit");
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("CONTROL — the same Fold Knife crit with the entity out of the overlay asks nothing", () => {
    const r = resolvedOrThrow(attack({ weapon: ENTITY_ID, dice: CRIT, effects: { overlay: { ...SEED_OVERLAY }, interactive: true } }));
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(false);
  });
});
