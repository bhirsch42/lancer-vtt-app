/**
 * Entry test — `ms_stable_structure`: "You gain +1 Accuracy on saves to avoid PRONE or KNOCKBACK."
 * Two cause-scoped save boons (`saveScope: { cause: "prone" | "knockback" }`).
 *
 * Follows the `tg_inaccurate`/`tg_heat_self` shape (`TESTING.md`), with `interpret.test.ts`'s
 * `saveScope.cause` block for the cause-threading setup:
 *
 *   1. **Load the shipped entry** through `loadEntry`, which schema-gates it.
 *   2. **Setup — a REAL system-equipped fixture.** A mech carrying `ms_stable_structure` in its
 *      frozen `base.equippedSystems`, so the system-modifier gather picks the entry up with no
 *      extra wiring.
 *   3. **Fixed intent, scripted dice.** Fires `force_save` (`interpretEffect`) directly, with a DC
 *      just above the baseline total, so the scoped +1 Accuracy is the margin between fail and
 *      pass.
 *   4. **End-state assertions first.** The resolved `save` step's `accuracy`/`total`/`result` show
 *      the boon landing on a matching-cause save and NOT on an unrelated-cause or uncaused save.
 *
 * The cause strings ("prone" / "knockback") are the ones a forcing clause must author on its own
 * `force_save.cause`; the producer proof at the bottom fires a real one.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type SaveStep, type StatusAddStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { EffectAtom, EffectContext, OverlayEntry, Resolved } from "@lancer-vtt/rules";
import { diceInputSource, interpretEffect, parseOverlayEntry, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** A mech carrying `ms_stable_structure` in its frozen equipped-systems loadout (`save` 10, mirrors `interpret.test.ts`'s own fixture). */
function mechWithStableStructure(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      // The save ROLL bonus is the HASE axis the atom names (`decisions/0163`); a fixture that
      // wants "adds 10 to its saves" has to say it on the axes, not on the deleted flat `save`.
      hull: 10, agility: 10, systems: 10, engineering: 10,
      attackBonus: 2,
      allegiance: "pc",
      equippedSystems: [{ id: "ms_stable_structure", instanceId: "system:0", name: "Stable Structure" }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    // Four axes at 10 rather than the deleted flat `save: 10` — a save's bonus is the axis the
    // atom names (`decisions/0163`). Matches `mechWithStableStructure` above so the control and
    // the positive differ ONLY in the equipped system.
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, hull: 10, agility: 10, systems: 10, engineering: 10, attackBonus: 2, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

type CtxArgs = { state: EncounterState; target: string; dice: number[]; overlay: Record<string, OverlayEntry> };
function ctx(args: CtxArgs): EffectContext {
  const { state, target, dice, overlay } = args;
  return { state, actors: { self: "A", target, attacker: "A" }, dice: scriptedDiceSource(dice), overlay };
}

describe("ms_stable_structure — +1 Accuracy on saves caused by Prone or Knockback, scoped by force_save.cause", () => {
  const shipped = loadEntry("ms_stable_structure");
  const overlay = { ...SEED_OVERLAY, ms_stable_structure: shipped };

  test("the shipped entry schema-validates as two saveScope.cause-scoped modifier clauses", () => {
    expect(shipped).toEqual({
      id: "ms_stable_structure",
      effects: [
        { kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { cause: "prone" } } },
        { kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { cause: "knockback" } } },
      ],
    });
  });

  test("a PRONE-caused save gets the +1 Accuracy, flipping a would-be fail into a pass", () => {
    const b = mechWithStableStructure("B");
    // save 10, DC 15, d20=4 → baseline (no boon) total 14 < 15 fails. The scoped +1 Accuracy
    // draws one d6 (kept as-is); scripted [4, 1] → accuracy +1 → total 4+10+1=15 >= 15 passes.
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "prone", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), target: "B", dice: [4, 1], overlay }));
    // The boon names its own system on the recorded step,
    // so a player reads "Stable Structure +1" instead of a bare, unattributable +1.
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "ms_stable_structure", carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("a KNOCKBACK-caused save ALSO gets it (the second scoped modifier clause)", () => {
    const b = mechWithStableStructure("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "knockback", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), target: "B", dice: [4, 1], overlay }));
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "ms_stable_structure", carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("control: an UNRELATED-cause save (e.g. Shock) does NOT get the boon — the same would-be fail stays a fail", () => {
    const b = mechWithStableStructure("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "shock", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), target: "B", dice: [4], overlay }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("control: an UNCAUSED save (cause omitted, the common case) does NOT get the boon either", () => {
    const b = mechWithStableStructure("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), target: "B", dice: [4], overlay }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("control: a PRONE-caused save with NO Stable Structure equipped gets no boon", () => {
    const b = mech("B"); // no equippedSystems at all
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "prone", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), target: "B", dice: [4], overlay }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });
});

/**
 * PRODUCER PROOF.
 *
 * Everything above this point tests the CONSUMER (`scopeSaveModifiers`) with a HAND-BUILT
 * `ForceSaveAtom` carrying `cause` directly: it proves the scoping math, not that any shipped
 * content produces a caused save. This describe block fires the REAL
 * `mw_power_knuckles`/`mw_concussion_missiles` entries (the former authors `cause: "prone"`; the
 * latter is an uncaused save) through the real `resolve()` attack pipeline, against a hand-built
 * `equippedSystems` fixture in the shape `spawnMech`'s freeze produces. The value under test is a
 * plain authored field read off `base.equippedSystems`, so no engine-tier spawn half is needed.
 *
 * Three arms:
 *   (a) the +1 lands — a REAL mw_power_knuckles crit force-saves a REAL Stable-Structure-equipped
 *       mech, flipping a would-be fail into a pass.
 *   (b) it does NOT land for an unrelated save (a cause mismatch) — the SAME Stable-Structure-
 *       equipped mech takes a REAL mw_concussion_missiles hit (an uncaused Hull save, never
 *       authored a `cause`) and gets nothing.
 *   (c) a mech WITHOUT the system gets nothing — the SAME mw_power_knuckles crit against an
 *       otherwise-identical mech with no `equippedSystems` stays a fail, and Prone lands.
 */
describe("ms_stable_structure — PRODUCER PROOF, real carriers (mw_power_knuckles / mw_concussion_missiles) through resolve()", () => {
  const stableStructure = loadEntry("ms_stable_structure");
  const powerKnuckles = loadEntry("mw_power_knuckles");
  const concussionMissiles = loadEntry("mw_concussion_missiles");
  const overlay: Record<string, OverlayEntry> = {
    ...SEED_OVERLAY,
    ms_stable_structure: stableStructure,
    mw_power_knuckles: powerKnuckles,
    mw_concussion_missiles: concussionMissiles,
  };

  const POWER_KNUCKLES: WeaponProfile = {
    id: "mw_power_knuckles",
    name: "Power Knuckles",
    damage: { count: 1, sides: 3, bonus: 1, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
  };
  const CONCUSSION_MISSILES: WeaponProfile = {
    id: "mw_concussion_missiles",
    name: "Concussion Missiles",
    damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
  };

  function attacker(id: string, weapon: WeaponProfile): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, weapons: [weapon] },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }

  function target(id: string, withStableStructure: boolean): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: {
        allegiance: "npc",
        maxHp: 10,
        maxHeat: 6,
        armor: 0,
        evasion: 8,
        edef: 8,
        speed: 4,
        size: 1,
        attackBonus: 2,
        ...(withStableStructure ? { equippedSystems: [{ id: "ms_stable_structure", instanceId: "system:0", name: "Stable Structure" }] } : {}),
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }

  function arenaOf(...cs: Combatant[]): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    return s;
  }

  function resolved(r: ReturnType<typeof resolve>): Resolved {
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    return r;
  }

  test("(a) mw_power_knuckles' newly-authored cause:\"prone\" makes the +1 land through a REAL resolve() — a would-be fail flips to a pass, and Prone does NOT land", () => {
    const a = attacker("A", POWER_KNUCKLES);
    const b = target("B", true);
    const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_power_knuckles", accuracy: 0 };
    // to-hit d20=20 -> crit. crit damage pool draws 2,3 (keep 3) +1 = 4 (irrelevant to the save).
    // save d20=12: baseline (no boon) 12+0=12 < DC 13 (attacker's saveTarget) -> would fail.
    // The producer's authored cause:"prone" matches Stable Structure's cause:"prone" clause ->
    // +1 Accuracy (accuracy d6=1) -> 12+0+1=13 >= 13 -> PASSES, so on_fail (Prone) never runs.
    const r = resolved(
      resolve({ state: arenaOf(a, b), intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 2, 3, 12, 1])), actorId: "authority", effects: { overlay } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", d20: 12, accuracy: 1, total: 13, result: "pass" });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    // The fielded case end-to-end: the same REAL producer
    // pairing that proves the boon lands also proves the recorded step says WHOSE boon it was.
    // `accuracy: 1` above is the rolled d6 MAGNITUDE; the contribution's `value: 1` is the
    // accuracy/difficulty COUNT that produced it — the two are different units that happen to
    // coincide at a single +1 source, so don't read this as one number asserted twice.
    expect(save?.accuracyContributions).toEqual([{ name: "ms_stable_structure", carrier: "B", value: 1 }]);
  });

  test("(b) a REAL uncaused save (mw_concussion_missiles, no authored cause) on the SAME Stable-Structure-equipped mech gets NOTHING — a cause mismatch, not a blanket boon", () => {
    const a = attacker("A", CONCUSSION_MISSILES);
    const b = target("B", true);
    const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_concussion_missiles", accuracy: 0 };
    // to-hit d20=10 -> hit (not crit). damage d6=3 (irrelevant). save d20=12: mw_concussion_missiles
    // authors NO cause, so BOTH of Stable Structure's cause-scoped clauses are stripped (cause
    // mismatch: "prone"/"knockback" !== undefined) -> NO accuracy draw -> 12+0=12 < 13 -> fail,
    // same as if the mech carried no boon at all.
    const r = resolved(
      resolve({ state: arenaOf(a, b), intent: ATTACK, input: diceInputSource(scriptedDiceSource([10, 3, 12])), actorId: "authority", effects: { overlay } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", d20: 12, accuracy: 0, total: 12, result: "fail" });
    // The attribution half of the same negative: a modifier
    // `scopeSaveModifiers` stripped never reaches the fold, so it produces NO entry — and the
    // field is OMITTED entirely rather than recorded as `[]`, which is what keeps an unaffected
    // save's step byte-identical to a pre-attribution one.
    expect(save?.accuracyContributions).toBeUndefined();
  });

  test("(c) the SAME mw_power_knuckles crit against a mech WITHOUT Stable Structure gets NOTHING — stays a fail, Prone lands", () => {
    const a = attacker("A", POWER_KNUCKLES);
    const b = target("B", false);
    const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_power_knuckles", accuracy: 0 };
    // Identical dice to arm (a) minus the accuracy draw (acc=0 here, so rollD20 draws no extra d6).
    const r = resolved(
      resolve({ state: arenaOf(a, b), intent: ATTACK, input: diceInputSource(scriptedDiceSource([20, 2, 3, 12])), actorId: "authority", effects: { overlay } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", d20: 12, accuracy: 0, total: 12, result: "fail" });
    const add = r.steps.find((s): s is StatusAddStep => s.op === "status_add");
    expect(add).toMatchObject({ status: "Prone", target: "B" });
  });
});
