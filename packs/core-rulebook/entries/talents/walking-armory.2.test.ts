/**
 * Entry test — `t_walking_armory:2` (Walking Armory rank 2, Expanded Portfolio): "Upgrade your
 * Ammo Case, gaining new ammunition types, each of which costs two charges rather than one.
 * HELLFIRE (2 charges): The attack deals Energy damage and deals any bonus damage as Burn.
 * JAGER (2 charges): The attack gains KNOCKBACK 2, deals Explosive damage, and one character
 * hit by the attack — your choice — must succeed on a HULL save or be knocked PRONE. SABOT
 * (2 charges): The attack gains AP and deals Kinetic damage."
 *
 * **Composition:** rank 2 adds rounds to rank 1's Ammo Case. Its HELLFIRE/JAGER/SABOT options
 * sit on `t_walking_armory:1`'s one `walking_armory:ammo` choose, under rank 1's opt-in and cap,
 * offered only when the carrier holds this entry; this entry carries only those rounds'
 * consequences. Every fixture here is a real rank-2 carrier (both ranks in `pilotEffectIds`). The
 * one-effect-per-attack golden is `walking-armory.shared-case.test.ts`.
 *
 * **Per-ammo mechanization:** SABOT/JAGER/HELLFIRE's `overrideDamageType` all read via the
 * SAME attacker-side fold `t_walking_armory:1`'s three ammo types already proved reachable
 * (`resolve.ts`'s `atkMods.overrideDamageType`). JAGER's on-hit `forced_move{dist:2}` +
 * `force_save{stat:"hull", on_fail:[Prone]}` mirror rank-1's THUMPER knockback rider and the
 * seed `mw_concussion_missiles` pattern respectively — both proven mechanisms. SABOT's AP is the
 * attacker-side `armorPiercing` facet (the damage step reports `ap: true` and the target's Armor
 * stops nothing); HELLFIRE's "any bonus damage as Burn" is `bonusDamageType`, proven against a
 * test-local bonus-damage rider: Burn under HELLFIRE, its own Kinetic under JAGER.
 *
 * **Opt-in:** rank 1's `walking_armory_expend` gates the shared pick; this entry has no gate of
 * its own, since its clauses read a ledger only that pick writes.
 */
import { describe, expect, test } from "bun:test";
import type { DamageStep, ForcedMoveStep, SaveStep, WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type OverlayEntry, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, ammoCase } from "../_helpers/test-helpers";

const ENTITY_ID = "t_walking_armory:2";
const RANK1_ID = "t_walking_armory:1";
const AMMO_PROMPT = "walking_armory:ammo";
const OPTIN_KEY = "optIn:walking_armory_expend";

/** A MAIN-mounted ranged weapon (the RAW gate this talent needs: "a MAIN ranged weapon"). */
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

const damageStep = (steps: readonly { op: string }[]): DamageStep => steps.find((s) => s.op === "damage") as DamageStep;

describe("t_walking_armory:2 — rank-2 rounds on rank 1's one ammo pick; mechanizes SABOT/JAGER/HELLFIRE's damage-type overrides + JAGER's knockback/save riders", () => {
  const shipped = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [RANK1_ID]: loadEntry(RANK1_ID), [ENTITY_ID]: shipped } };

  test("the shipped entry schema-validates", () => {
    expect(shipped.id).toBe(ENTITY_ID);
    expect(shipped.effects.length).toBeGreaterThan(0);
  });

  test("field-level: no clause carries an opt-in or a choose; rank 1 owns the one pick", () => {
    for (const eff of shipped.effects) {
      expect((eff as { requiresOptIn?: unknown }).requiresOptIn).toBeUndefined();
      expect(JSON.stringify(eff)).not.toContain('"choose"');
    }
  });

  test("session-one-combat-readiness Phase 6.1 (D7): JAGER's Hull save carries the authored cause:\"prone\" — the RAW save is purely 'avoid PRONE' (KNOCKBACK 2 is the unconditional weapon-tag push authored above it, outside the save)", () => {
    const jagerClause = shipped.effects.find(
      (e): e is Extract<typeof e, { kind: "triggered" }> => e.kind === "triggered" && e.match?.family === "attack" && e.match.hit === true,
    );
    const saveAtom = jagerClause?.effect.find((a) => a.op === "force_save");
    expect(saveAtom).toMatchObject({ op: "force_save", stat: "hull", cause: "prone" });
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc" }));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "talent" });
  });

  test("SABOT, WITH the opt-in: Kinetic damage, and the attack is AP — the target's 2 Armor stops nothing", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc", armor: 2 }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "sabot", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    const dmg = damageStep(r.steps);
    expect(dmg.dtype).toBe("kinetic");
    expect(dmg.ap).toBe(true);
    expect(dmg.final).toBe(3);
  });

  test("control: JAGER on the same armored target is not AP — its 2 Armor reduces the hit", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc", armor: 2, save: 20 }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MAIN_RANGED_WEAPON.id, accuracy: 0, choices: { [AMMO_PROMPT]: "jager", [OPTIN_KEY]: "true" } } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3, 20])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).ap).toBe(false);
    expect(damageStep(r.steps).final).toBe(1);
  });

  test("does NOT fire without the opt-in flag — JAGER chosen, MAIN ranged weapon, but NO recorded opt-in: damage stays Kinetic, no Knockback, no Hull save (D5 fail-closed decline)", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc" }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "jager" },
        } as RequestAttack,
        // The third die (a passing hull-save roll) is spare: the gate declines before the save
        // is drawn, so it is never consumed.
        input: diceInputSource(scriptedDiceSource([15, 3, 15])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("kinetic");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
  });

  test("JAGER, WITH the opt-in: overrides damage type to Explosive AND adds a 2-space forced_move rider AND a HULL save (on_fail -> Prone) — all on the SAME hit", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc" }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "jager", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3, 2])), // to-hit, damage die, hull-save d20
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("explosive");
    const push = r.steps.find((s) => s.op === "forced_move") as ForcedMoveStep;
    expect(push).toBeDefined();
    expect(push.distance).toBe(2);
    expect(push.target).toBe("B");
    const save = r.steps.find((s) => s.op === "save") as SaveStep;
    expect(save).toBeDefined();
    expect(save.against).toBe("hull");
    expect(save.actor).toBe("B");
  });

  test("JAGER on a FAILED hull save, WITH the opt-in: adds Prone to the target", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc", save: 0 }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "jager", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3, 1])), // a low hull-save roll -> fail vs dc 10
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    const save = r.steps.find((s) => s.op === "save") as SaveStep;
    expect(save.result).toBe("fail");
    expect(r.steps.some((s) => s.op === "status_add" && (s as { status?: string }).status === "Prone")).toBe(true);
  });

  test("HELLFIRE, WITH the opt-in: overrides damage type to Energy", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc" }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "hellfire", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("energy");
  });

  /** A test-local talent dealing 2 Kinetic BONUS damage on every hit — the bonus damage HELLFIRE re-types. */
  const BONUS_RIDER = { id: "test_bonus_rider", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 2, dtype: "kinetic", bonusDamage: true }] }] } as const;
  const bonusDamageOf = (ammo: string) => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID, BONUS_RIDER.id], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc", save: 20 }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MAIN_RANGED_WEAPON.id, accuracy: 0, choices: { [AMMO_PROMPT]: ammo, [OPTIN_KEY]: "true" } } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3, 20])),
        actorId: "atk",
        effects: { overlay: { ...EFFECTS.overlay, [BONUS_RIDER.id]: BONUS_RIDER as unknown as OverlayEntry } },
      }),
    );
    const bonus = r.steps.filter((s): s is DamageStep => s.op === "damage")[1]!;
    return { bonus, burn: r.steps.find((s) => s.op === "burn_set") };
  };

  test("HELLFIRE deals the attack's bonus damage as Burn: dealt now and marked", () => {
    const { bonus, burn } = bonusDamageOf("hellfire");
    expect(bonus).toMatchObject({ dtype: "burn", final: 2 });
    expect(burn).toEqual({ op: "burn_set", target: "B", burn: 2, prev: 0 });
  });

  test("control: under JAGER the same bonus damage keeps its own Kinetic type and marks no Burn", () => {
    const { bonus, burn } = bonusDamageOf("jager");
    expect(bonus).toMatchObject({ dtype: "kinetic", final: 2 });
    expect(burn).toBeUndefined();
  });

  // ── ⚠️ Every control below MUST pass the opt-in "true" — otherwise the opt-in gate declines
  // FIRST (before the control's own named variable is ever reached). The SABOT-vs-JAGER control
  // is the SHARPEST case: its expected output (Kinetic, no forced_move, no save) is
  // byte-identical to the gate's OWN declined output, so without the opt-in it would keep
  // "passing" even if the ammo correlation itself broke.

  test("control: SABOT chosen instead of JAGER, WITH the opt-in — a DIFFERENT consequence: Kinetic damage, NO forced_move, NO save (isolates the ammo choice, not the opt-in)", () => {
    const state = arena(combatant("A", { weapons: [MAIN_RANGED_WEAPON], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc" }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: MAIN_RANGED_WEAPON.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "sabot", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("kinetic");
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
  });

  test("control: a MELEE weapon (not ranged), WITH the opt-in — never offers the rank-2 ammo choice: no override, the once-per-turn gate never opens (isolates the ranged/mount conjuncts, not the opt-in)", () => {
    const melee: WeaponProfile = { id: "mw_test_sword", name: "Test Sword", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], mount: "Main", ap: false, overkill: false, reliable: 0 };
    const state = arena(combatant("A", { weapons: [melee], pilotEffectIds: [RANK1_ID, ENTITY_ID], ...ammoCase("ms_walking_armory_2") }), combatant("B", { allegiance: "npc" }));
    const r = resolvedOrThrow(
      resolve({
        state,
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          weapon: melee.id,
          accuracy: 0,
          choices: { [AMMO_PROMPT]: "sabot", [OPTIN_KEY]: "true" },
        } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(damageStep(r.steps).dtype).toBe("kinetic");
  });
});
