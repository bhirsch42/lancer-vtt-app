/**
 * Entry test — `ms_walking_armory_3` (Ammo Case III — the talent-integrated system Walking Armory
 * rank 3 grants; GMS, 0 SP, Limited 6, 1/turn): "1/turn, when you attack with a Main ranged
 * weapon, you may expend charges to apply one of the following effects to your attack at the
 * listed cost. If you perform a critical hit using ammunition from your Ammo Case, you don't
 * expend any charges. If your attack has more than one target, this effect only applies to the
 * first attack roll you make."
 *
 * The six ammo effects ship on the talent entries, gathered off `pilotEffectIds`; the charges are
 * this system's Limited 6 pool. The talent's pick raises the round's cost as an `expend_charges`
 * event that settles at the end of the attack (`decisions/0211`). This entry carries only
 * Efficiency: one replacement clause that prevents the spend when the declaration's first attack
 * roll crits, recorded as a `cost_waived` step. A rank-3 pilot carries exactly this one Case
 * (`talentIntegratedGear.ts`'s exclusive-replace), so every positive fixture carries it in
 * `base.equippedSystems` with its frozen pool (`ammoCase`).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolvedStep, emptyEncounter, hexCell, invertSteps, type Cell, type Combatant, type DamageStep, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, forecastAttack, parseOverlayEntry, previewAttackDeclaredChoice, viewAttackForecast, attackForecastRows, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { ammoCase, arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_walking_armory_3";
const TALENT_R1 = "t_walking_armory:1";
const TALENT_R2 = "t_walking_armory:2";
const AMMO_PROMPT = "walking_armory:ammo";
const OPTIN = "optIn:walking_armory_expend";

/** A MAIN-mounted ranged weapon (the RAW gate the talent clauses need: "a MAIN ranged weapon"). */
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

/** The rank-3 Walking Armory carrier — the system WHERE IT REALLY LIVES (`equippedSystems`), the talents where THEY live. */
function rank3Carrier(id: string, over: { equipped?: boolean; used?: number; weapon?: WeaponProfile; pos?: Cell } = {}): Combatant {
  return combatant(id, {
    weapons: [over.weapon ?? MAIN_RANGED_WEAPON],
    pilotEffectIds: [TALENT_R1, TALENT_R2],
    ...(over.equipped === false ? {} : ammoCase(ENTITY_ID)),
    ...(over.used !== undefined ? { affordanceState: { [ENTITY_ID]: { uses: over.used } } } : {}),
    ...(over.pos !== undefined ? { pos: over.pos } : {}),
  });
}

/** A target the helper's +2 attack bonus hits on 15 (17 ≥ 8), crits on 20 (22 ≥ 20), misses on 2 (4 < 8). */
const target = (id: string, pos?: Cell) => combatant(id, { allegiance: "npc", evasion: 8, ...(pos !== undefined ? { pos } : {}) });
const pick = (ammo: string) => ({ [AMMO_PROMPT]: ammo, [OPTIN]: "true" });

function attack(state: EncounterState, args: { choices: Record<string, string>; dice: number[]; effects: EffectsConfig }): Resolved {
  const { choices, dice, effects } = args;
  return resolvedOrThrow(
    resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MAIN_RANGED_WEAPON.id, accuracy: 0, choices } as RequestAttack,
      input: diceInputSource(scriptedDiceSource(dice)),
      actorId: "atk",
      effects,
    }),
  );
}

const damageStep = (r: Resolved): DamageStep => r.steps.find((s): s is DamageStep => s.op === "damage") as DamageStep;
const spent = (r: Resolved) => r.steps.filter((x) => x.op === "affordance_use_set");
const waived = (r: Resolved) => r.steps.filter((x) => x.op === "cost_waived");
const fold = (s: EncounterState, steps: readonly ResolvedStep[]) => steps.reduce(applyResolvedStep, s);

describe("ms_walking_armory_3 — Efficiency is one replacement clause on the round's cost event", () => {
  const shipped = loadEntry(ENTITY_ID);
  const OVERLAY = { ...SEED_OVERLAY, [TALENT_R1]: loadEntry(TALENT_R1), [TALENT_R2]: loadEntry(TALENT_R2), [ENTITY_ID]: shipped };
  const EFFECTS: EffectsConfig = { overlay: OVERLAY };
  /** The SAME overlay WITHOUT this entry — the control that isolates what the system entry adds. */
  const CONTROL: EffectsConfig = { overlay: { ...SEED_OVERLAY, [TALENT_R1]: loadEntry(TALENT_R1), [TALENT_R2]: loadEntry(TALENT_R2) } };

  test("shape: one schema-valid replacement clause on its own pool; NO ammo mechanism is re-implemented here", () => {
    expect(shipped.effects).toEqual([{ kind: "replacement", name: "Efficiency", on: "expend_charges", match: { own: true, pool: ENTITY_ID, firstAttackRoll: { crit: true } }, instead: { op: "prevent" } }]);
    expect(parseOverlayEntry(shipped).success).toBe(true);
    const text = JSON.stringify(shipped);
    for (const forbidden of ["overrideDamageType", '"choose"', "forced_move", "force_save", "extra_damage", "expend_charges\",\"items", "advisory"]) {
      expect(text).not.toContain(forbidden);
    }
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(rank3Carrier("A"), target("B"));
    expect(verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const state = arena(combatant("A", { pilotEffectIds: [ENTITY_ID] }), target("B"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("THUMPER, non-crit HIT: the round spends 1 charge; nothing is waived; the talent's ammo effect lands exactly once", () => {
    const r = attack(arena(rank3Carrier("A"), target("B")), { choices: pick("thumper"), dice: [15, 3], effects: EFFECTS });
    expect(toHitStepOf(r)).toMatchObject({ result: "hit" });
    expect(spent(r)).toEqual([{ op: "affordance_use_set", target: "A", key: ENTITY_ID, uses: 1 }]);
    expect(waived(r)).toEqual([]);
    expect(damageStep(r).dtype).toBe("explosive");
    expect(r.steps.filter((x) => x.op === "forced_move")).toHaveLength(1);
  });

  test("SABOT, MISS: the round spends 2 charges — only a crit waives", () => {
    const r = attack(arena(rank3Carrier("A", { used: 2 }), target("B")), { choices: pick("sabot"), dice: [2, 3], effects: EFFECTS });
    expect(toHitStepOf(r)).toMatchObject({ result: "miss" });
    expect(spent(r)).toEqual([{ op: "affordance_use_set", target: "A", key: ENTITY_ID, uses: 4, prev: 2 }]);
    expect(waived(r)).toEqual([]);
  });

  test("CRIT (Efficiency): the round spends nothing, and the record names Efficiency", () => {
    const r = attack(arena(rank3Carrier("A", { used: 2 }), target("B")), { choices: pick("sabot"), dice: [20, 3, 4], effects: EFFECTS });
    expect(toHitStepOf(r)).toMatchObject({ result: "crit" });
    expect(spent(r)).toEqual([]);
    expect(waived(r)).toEqual([{ op: "cost_waived", target: "A", key: ENTITY_ID, amount: 2, by: { carrier: "A", id: ENTITY_ID, name: "Efficiency" } }]);
    expect(damageStep(r)).toMatchObject({ dtype: "kinetic", ap: true });
  });

  test("CONTROL — the same crit without this entry pays: the waiver is this entry's clause, nothing else", () => {
    const r = attack(arena(rank3Carrier("A", { used: 2 }), target("B")), { choices: pick("sabot"), dice: [20, 3, 4], effects: CONTROL });
    expect(spent(r)).toEqual([{ op: "affordance_use_set", target: "A", key: ENTITY_ID, uses: 4, prev: 2 }]);
    expect(waived(r)).toEqual([]);
  });

  test("NEGATIVE — opt-in declined: nothing spent or waived, damage stays the weapon's own Kinetic", () => {
    const r = attack(arena(rank3Carrier("A"), target("B")), { choices: { [AMMO_PROMPT]: "thumper" }, dice: [20, 3, 4], effects: EFFECTS });
    expect(spent(r)).toEqual([]);
    expect(waived(r)).toEqual([]);
    expect(damageStep(r).dtype).toBe("kinetic");
  });

  test("NEGATIVE — no Case equipped (talents only): no round is offered, nothing is spent", () => {
    const r = attack(arena(rank3Carrier("A", { equipped: false }), target("B")), { choices: pick("thumper"), dice: [15, 3], effects: EFFECTS });
    expect(damageStep(r).dtype).toBe("kinetic");
    expect(spent(r)).toEqual([]);
  });

  test("an empty Case refuses every round before any die is drawn: the probe offers none, and the attack applies none", () => {
    const state = arena(rank3Carrier("A", { used: 6 }), target("B"));
    expect(previewAttackDeclaredChoice({ state, attackerId: "A", weapon: MAIN_RANGED_WEAPON.id, overlay: OVERLAY })).toBeUndefined();
    // With 1 charge left the probe offers only the 1-charge rounds.
    const oneLeft = previewAttackDeclaredChoice({ state: arena(rank3Carrier("A", { used: 5 }), target("B")), attackerId: "A", weapon: MAIN_RANGED_WEAPON.id, overlay: OVERLAY });
    expect(oneLeft?.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
    // The resolve draws only the attack's own dice: no option ran, so nothing else drew.
    const r = attack(state, { choices: pick("sabot"), dice: [15, 3], effects: EFFECTS });
    expect(spent(r)).toEqual([]);
    expect(waived(r)).toEqual([]);
    expect(damageStep(r)).toMatchObject({ dtype: "kinetic" });
    expect(damageStep(r).ap).not.toBe(true);
  });

  test("replay and undo: the spend folds like any step, and its inverse restores the pool", () => {
    for (const used of [undefined, 4]) {
      const before = arena(rank3Carrier("A", used !== undefined ? { used } : {}), target("B"));
      const r = attack(before, { choices: pick("hellfire"), dice: [15, 3], effects: EFFECTS });
      const after = fold(before, r.command.steps);
      expect(after.combatants.A?.current.affordanceState?.[ENTITY_ID]?.uses).toBe((used ?? 0) + 2);
      expect(fold(after, invertSteps(r.command.steps)).combatants.A).toEqual(before.combatants.A);
    }
    // A waived round folds to an untouched pool.
    const before = arena(rank3Carrier("A", { used: 1 }), target("B"));
    const crit = attack(before, { choices: pick("mag"), dice: [20, 3, 4], effects: EFFECTS });
    expect(fold(before, crit.command.steps).combatants.A?.current.affordanceState).toEqual(before.combatants.A?.current.affordanceState);
  });

  test("halt and re-run: the unanswered pick halts with nothing spent; the answered re-run spends exactly once", () => {
    const state = arena(rank3Carrier("A"), target("B"));
    const intent = (choices: Record<string, string>) => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: MAIN_RANGED_WEAPON.id, accuracy: 0, choices }) as RequestAttack;
    const halted = resolve({ state, intent: intent({ [OPTIN]: "true" }), input: diceInputSource(scriptedDiceSource([])), actorId: "atk", effects: { ...EFFECTS, interactive: true } });
    expect(halted.kind).toBe("needs_decision");
    const r = resolvedOrThrow(resolve({ state, intent: intent(pick("mag")), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: { ...EFFECTS, interactive: true } }));
    expect(spent(r)).toEqual([{ op: "affordance_use_set", target: "A", key: ENTITY_ID, uses: 1 }]);
  });

  test("the forecast shows the round's cost and Efficiency's crit waiver, once the round is picked and opted into", () => {
    const state = arena(rank3Carrier("A"), target("B"));
    const costsFor = (choices: Record<string, string> | undefined, effects: EffectsConfig = EFFECTS) => {
      const f = forecastAttack(state, { attackerId: "A", targetId: "B", weapon: MAIN_RANGED_WEAPON.id, ...(choices !== undefined ? { choices } : {}), overlay: effects.overlay! });
      if ("illegal" in f) throw new Error(f.illegal);
      return f.riders.costs;
    };
    expect(costsFor(pick("sabot"))).toEqual([{ pool: ENTITY_ID, poolName: "Ammo Case", amount: 2, waivedOnCrit: "Efficiency" }]);
    expect(costsFor(pick("mag"), CONTROL)).toEqual([{ pool: ENTITY_ID, poolName: "Ammo Case", amount: 1 }]);
    // Nothing picked, or not opted in: no cost is forecast.
    expect(costsFor({ [OPTIN]: "true" })).toBeUndefined();
    expect(costsFor({ [AMMO_PROMPT]: "sabot" })).toBeUndefined();
    expect(costsFor(undefined)).toBeUndefined();
    // Both surfaces word it through the same row.
    const view = viewAttackForecast({ state, overlay: OVERLAY, attack: { attackerId: "A", targetId: "B", weapon: MAIN_RANGED_WEAPON.id, choices: pick("sabot") }, viewer: { role: "gm", viewerSlot: null } });
    if (!view.ok) throw new Error(view.illegal);
    expect(attackForecastRows(state, view.forecast).riders).toContain("expends 2 charges of Ammo Case, waived on a crit (Efficiency)");
  });

  describe("on a Blast, only the FIRST attack roll of the declaration can waive", () => {
    const BLAST: WeaponProfile = { ...MAIN_RANGED_WEAPON, id: "mw_test_blast", name: "Test Mortar", range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }] };
    function hexArena(...cs: Combatant[]): EncounterState {
      let s = emptyEncounter("enc", "Arena", "2d-hex");
      for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
      return s;
    }
    const blast = (dice: number[]) =>
      resolvedOrThrow(
        resolve({
          state: hexArena(rank3Carrier("A", { weapon: BLAST, pos: hexCell(6, -6, 0) }), target("B", hexCell(1, 0, -1)), target("C", hexCell(-1, 0, 1))),
          intent: { type: "request_attack", attacker: "A", target: { kind: "cell", cell: hexCell(0, 0, 0) as never }, weapon: BLAST.id, accuracy: 0, choices: pick("mag") },
          input: diceInputSource(scriptedDiceSource(dice)),
          actorId: "atk",
          effects: EFFECTS,
        }),
      );
    const outcomes = (r: Resolved) => r.steps.flatMap((s) => (s.op === "to_hit" ? [[s.target, s.result]] : []));

    // The shared damage d6 and its crit extension d6 come first, then one d20 per caught target (B, then C).
    test("first roll crits, second doesn't: nothing is spent", () => {
      const r = blast([3, 3, 20, 10]);
      expect(outcomes(r)).toEqual([["B", "crit"], ["C", "hit"]]);
      expect(spent(r)).toEqual([]);
      expect(waived(r)).toHaveLength(1);
    });

    test("first roll doesn't crit, second does: the round is paid, once", () => {
      const r = blast([3, 3, 10, 20]);
      expect(outcomes(r)).toEqual([["B", "hit"], ["C", "crit"]]);
      expect(spent(r)).toEqual([{ op: "affordance_use_set", target: "A", key: ENTITY_ID, uses: 1 }]);
      expect(waived(r)).toEqual([]);
    });
  });
});
