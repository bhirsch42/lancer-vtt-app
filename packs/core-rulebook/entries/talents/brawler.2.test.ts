/**
 * Entry test — `t_brawler:2` ([rules text omitted]+2
 * Kinetic damage."
 *
 * Read off the talent's own weapon-scoped `bonuses` rows at spawn into the mech's own Improvised
 * Attack profile (`base.improvisedAttack`): a real Everest with rank 2 hits for 2d6+2 and knocks the
 * target 2 away; with rank 1 only it deals the built-in 1d6 and pushes nothing.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant } from "../_helpers/test-helpers";
import { spawnEverest } from "../_helpers/spawn-mech";

function swing(brawler: Combatant, dice: number[]): EncounterState {
  const state = arena({ ...brawler, pos: squareCell(0, 0) }, combatant("T", { allegiance: "npc", pos: squareCell(1, 0), evasion: 5 }));
  const r = resolve({ state, intent: { type: "request_attack", attacker: "B", target: { kind: "unit", id: "T" }, weapon: "act_improvised_attack", accuracy: 0 }, input: diceInputSource(scriptedDiceSource(dice)), actorId: "B", effects: { overlay: SEED_OVERLAY } });
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(state, r.command)).state;
}

describe("t_brawler:2 — Improvised Attacks deal 2d6+2 and Knockback 2", () => {
  test("rank 2 freezes its Improvised Attack rewrite", () => {
    const b = spawnEverest({ id: "B", talents: { t_brawler: 2 } });
    expect(b.base.improvisedAttack).toEqual({ damage: { count: 2, sides: 6, bonus: 2, type: "kinetic" }, tags: [{ id: "tg_knockback", val: 2 }] });
  });

  test("a rank 2 Improvised Attack hits for 2d6+2 (3+4+2) and knocks the target 2 away", () => {
    const s = swing(spawnEverest({ id: "B", talents: { t_brawler: 2 } }), [15, 3, 4]);
    expect(20 - s.combatants.T!.current.hp).toBe(9);
    expect(s.combatants.T!.pos).toEqual(squareCell(3, 0));
  });

  test("rank 1 only: the built-in 1d6, no push", () => {
    const b = spawnEverest({ id: "B", talents: { t_brawler: 1 } });
    expect(b.base.improvisedAttack).toBeUndefined();
    const s = swing(b, [15, 3]);
    expect(20 - s.combatants.T!.current.hp).toBe(3);
    expect(s.combatants.T!.pos).toEqual(squareCell(1, 0));
  });
});
