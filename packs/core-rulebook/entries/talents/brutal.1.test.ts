/**
 * Entry test — `t_brutal:1` (Brutal rank 1, "Predator").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_brutal.ranks[0]): "When you roll a 20 on a
 * die for any attack (sometimes called a 'natural 20') and critical hit, you deal the maximum
 * possible damage and bonus damage." Mechanized as a `maximize` replacement on the damage roll
 * (`event-engine-to-hit` 2.3), matched on the outcome that causes it: `natural20` and `crit`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type DamageStep, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_brutal:1";

const WEAPON: WeaponProfile = {
  id: "mw_test_brutal",
  name: "Test Rifle",
  damage: { count: 3, sides: 6, bonus: 1, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, opts: { evasion?: number; weapons?: WeaponProfile[]; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: opts.evasion ?? 5,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const damageStep = (steps: readonly { op: string }[]): DamageStep => steps.find((s) => s.op === "damage") as DamageStep;

describe("t_brutal:1 — Predator's natural-20-crit maximized damage", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a single maximize replacement on the damage roll, matched on a natural-20 crit", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [{ kind: "replacement", name: "Predator", on: "roll", roll: "damage", match: { family: "attack", natural20: true, crit: true }, instead: { op: "maximize" } }],
    });
  });

  test("a natural 20 that crits maximizes every damage die (3d6 -> [6,6,6]) — the weapon's flat .bonus still applies on top", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", { weapons: [WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { evasion: 5 }));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
    // d20=20 -> total 20 >= 5 evasion, hit; total >= 20 -> crit. maximize short-circuits the draw.
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20])), actorId: "atk", effects: { overlay } }));
    const dmg = damageStep(r.steps);
    expect(dmg.dice).toEqual([6, 6, 6]);
    expect(dmg.preMitigation).toBe(19); // 6+6+6+bonus(1)
  });

  test("control: a crit that is NOT a natural 20 (total >= 20 via attackBonus) does NOT maximize — the ordinary crit roll applies", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", { weapons: [WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { evasion: 0 }));
    state.combatants.A!.base.attackBonus = 2;
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
    // d20=19 (not natural 20) + attackBonus 2 -> total 21 >= 20 -> crit, but not maximized.
    // Crit doubles the pool (3*2=6 draws), keeping the highest 3 — scripted: [19, then 6 draws].
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([19, 1, 2, 3, 4, 5, 6])), actorId: "atk", effects: { overlay } }),
    );
    const dmg = damageStep(r.steps);
    expect(dmg.dice).not.toEqual([6, 6, 6]);
    expect(dmg.dice.slice().sort()).toEqual([4, 5, 6]);
  });

  test("control: a natural 20 that hits but does NOT crit does not maximize (the AND-critical-hit half of RAW's gate holds structurally)", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", { weapons: [WEAPON], pilotEffectIds: [ENTITY_ID] }), mech("B", { evasion: 30 }));
    // d20=20 -> total 20, well under evasion 30 -> a MISS, not a hit at all; no damage step.
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20])), actorId: "atk", effects: { overlay } }));
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
  });

  test("control: without the entity in the overlay, an ordinary natural-20 crit rolls normally, not maximized (honest degrade)", () => {
    const state = arena(mech("A", { weapons: [WEAPON] }), mech("B", { evasion: 5 }));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20, 1, 2, 3, 4, 5, 6])), actorId: "atk", effects: { overlay: SEED_OVERLAY } }),
    );
    const dmg = damageStep(r.steps);
    expect(dmg.dice).not.toEqual([6, 6, 6]);
  });
});
