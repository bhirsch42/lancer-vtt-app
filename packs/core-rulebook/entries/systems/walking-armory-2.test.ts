/**
 * Entry test — `ms_walking_armory_2` (Ammo Case II, Limited 6, the rank-2 Walking Armory talent
 * item): "1/turn, when you attack with a Main ranged weapon, you may expend charges to apply one of
 * the following effects to your attack at the listed cost." THUMPER, SHOCK and MAG cost 1 charge;
 * HELLFIRE, JAGER and SABOT cost 2.
 *
 * The entry authors no clauses: the ammo effects ride the talent entries, and the charges are this
 * system's Limited 6 pool, frozen at spawn and spent by the talent's pick. A rank-2 pilot carries
 * both talent ranks and only this Case (exclusive-replace), in `base.equippedSystems` with its pool
 * (`ammoCase`). The tests pin that the pick spends from THIS Case, 1 or 2 charges by round, and that
 * the entry adds nothing to the resolution.
 */
import { describe, expect, test } from "bun:test";
import type { DamageStep, WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { ammoCase, arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_walking_armory_2";
const RANK1_ID = "t_walking_armory:1";
const RANK2_ID = "t_walking_armory:2";
const AMMO = "walking_armory:ammo";
const OPTIN = "optIn:walking_armory_expend";

const MAIN_RANGED_WEAPON: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  mount: "Main",
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A rank-2 Walking Armory pilot's mech: both talent ranks, and Ammo Case II with its pool unless `withCase` is false. */
function rank2Mech(withCase: boolean) {
  return combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, RANK2_ID], ...(withCase ? ammoCase(ENTITY_ID) : {}) });
}

function fire(args: { withCase: boolean; choices: Record<string, string>; effects: EffectsConfig }): Resolved {
  const state = arena(rank2Mech(args.withCase), combatant("B", { allegiance: "npc" }));
  return resolvedOrThrow(
    resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MAIN_RANGED_WEAPON.id, accuracy: 0, choices: args.choices } as RequestAttack,
      input: diceInputSource(scriptedDiceSource([15, 3, 15])), // to-hit d20, damage d6, spare d20 for JAGER's Hull save
      actorId: "atk",
      effects: args.effects,
    }),
  );
}

const damageStep = (r: Resolved): DamageStep => r.steps.find((s) => s.op === "damage") as DamageStep;
const spent = (r: Resolved) => r.steps.filter((s) => s.op === "affordance_use_set");

describe("ms_walking_armory_2 — Ammo Case II's charges are this system's pool, spent by the talent's ammo pick", () => {
  const shipped = loadEntry(ENTITY_ID);
  const TALENTS = { ...SEED_OVERLAY, [RANK1_ID]: loadEntry(RANK1_ID), [RANK2_ID]: loadEntry(RANK2_ID) };
  const WITH_ENTRY: EffectsConfig = { overlay: { ...TALENTS, [ENTITY_ID]: shipped } };
  const WITHOUT_ENTRY: EffectsConfig = { overlay: TALENTS };

  test("shape pin: no clauses — nothing re-authored here, so nothing double-gathers", () => {
    expect(shipped).toEqual({ id: ENTITY_ID, effects: [] });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems (ACCEPTED)", () => {
    const real = arena(rank2Mech(true), combatant("B", { allegiance: "npc" }));
    expect(verifyEntryCarrier({ state: real, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("SABOT spends 2 charges from this Case, and the talent's Kinetic override lands", () => {
    const r = fire({ withCase: true, choices: { [AMMO]: "sabot", [OPTIN]: "true" }, effects: WITH_ENTRY });
    expect(damageStep(r).dtype).toBe("kinetic");
    expect(spent(r)).toEqual([{ op: "affordance_use_set", target: "A", key: ENTITY_ID, uses: 2 }]);
  });

  test("THUMPER spends 1 charge from this Case, and the talent's Explosive override lands", () => {
    const r = fire({ withCase: true, choices: { [AMMO]: "thumper", [OPTIN]: "true" }, effects: WITH_ENTRY });
    expect(damageStep(r).dtype).toBe("explosive");
    expect(spent(r)).toEqual([{ op: "affordance_use_set", target: "A", key: ENTITY_ID, uses: 1 }]);
  });

  test("CONTROL (entry absent from the overlay): the step list is identical to the with-entry run", () => {
    const choices = { [AMMO]: "jager", [OPTIN]: "true" };
    expect(fire({ withCase: true, choices, effects: WITH_ENTRY }).steps).toEqual(fire({ withCase: true, choices, effects: WITHOUT_ENTRY }).steps);
  });

  test("NEGATIVE (no Case carried): no round is offered and nothing is spent", () => {
    const r = fire({ withCase: false, choices: { [AMMO]: "thumper", [OPTIN]: "true" }, effects: WITH_ENTRY });
    expect(damageStep(r).dtype).toBe("kinetic");
    expect(spent(r)).toEqual([]);
  });
});
