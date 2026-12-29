/**
 * `pilot_modifier_save_check_gather` — no save/check resolution path gathered
 * `pilotEffectIds`-borne (talent/core-bonus) modifiers at all: `saves.ts`'s `save_ends` re-save and
 * `contest.ts`'s opposed check called only `seedModifiers` (status-borne); the force-save
 * carrier-self fold (`interpret.ts`'s `interpretForceSaveRoll`) added `seedSystemModifiers`
 * (system-borne) but never `seedPilotModifiers`. Systemic — no talent had ever granted a
 * save/check boon.
 *
 * This file proves a talent-borne (`pilotEffectIds`-carried, the field a real talent rank lives in
 * — `t_ace:1`'s own carrier) `saveCheckBonus` is non-zero at each of the three call sites
 * `resolveSaveEnds`/`resolveContest`/`interpretForceSaveRoll` fold through.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveSaveEnds } from "./saves";
import { resolveContest } from "./contest";
import { interpretEffect, SEED_OVERLAY, type EffectAtom, type OverlayEntry } from "./effects";

const ACTOR = "gm";

// A synthetic talent-rank overlay entry — "Agility checks and saves at +1 Accuracy," the SAME
// shape `t_ace:1`'s real save/check clause needs (this file proves the ENGINE gather, not pack
// content — no pack entry is read).
const TALENT_SAVE_CHECK_BOON: OverlayEntry = {
  id: "t_test_pilot_talent:1",
  effects: [{ kind: "modifier", mod: { saveCheckBonus: 1 } }],
};
const OVERLAY = { ...SEED_OVERLAY, [TALENT_SAVE_CHECK_BOON.id]: TALENT_SAVE_CHECK_BOON };

/** A combatant carrying the talent via `base.pilotEffectIds` — WHERE A TALENT REALLY LIVES (never a status hack). */
function mechWithTalent(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      // Four axes at 10 rather than the deleted flat `save: 10` — a save's roll bonus is the
      // HASE axis the atom names (`decisions/0163`).
      hull: 10,
      agility: 10,
      systems: 10,
      engineering: 10,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      pilotEffectIds: [TALENT_SAVE_CHECK_BOON.id],
      ...over,
    },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

// ── site 1: interpretForceSaveRoll (interpret.ts) ──────────────────────────────────

describe("pilot_modifier_save_check_gather — site 1: interpretForceSaveRoll (force_save)", () => {
  test("a talent-borne saveCheckBonus is now non-zero — flips a would-be fail to a pass", () => {
    const b = mechWithTalent("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect(
      [atom],
      { state: arena(mechWithTalent("A"), b), actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([4, 1]), overlay: OVERLAY },
    );
    // save 10, DC 15, d20=4 -> baseline (no boon) 14 < 15 fails; +1 Accuracy (drawn from the
    // second scripted die) -> total 15 >= 15 passes. Proves the talent's boon reached the roll.
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 1,
        // The talent names itself on the recorded step.
        accuracyContributions: [{ name: TALENT_SAVE_CHECK_BOON.id, carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("without the talent (bare pilotEffectIds), the same roll stays a fail — the control", () => {
    const b = mechWithTalent("B", { pilotEffectIds: [] });
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect(
      [atom],
      { state: arena(mechWithTalent("A"), b), actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([4]), overlay: OVERLAY },
    );
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });
});

// ── site 2: resolveSaveEnds (saves.ts) ─────────────────────────────────────────────

describe("pilot_modifier_save_check_gather — site 2: resolveSaveEnds (save_ends re-save)", () => {
  test("a talent-borne saveCheckBonus is now non-zero on the turn-start re-save", () => {
    const b = mechWithTalent("B");
    // A NEUTRAL status name (not a real SEED_OVERLAY entry like "Impaired", which carries its
    // OWN real -1 saveCheckBonus and would confound this test) — resolveSaveEnds only cares
    // about `expiry === "save_ends"`, never whether the name matches an overlay entry.
    b.statuses = [{ name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    const state = arena(b);
    // save 10, dc 10 (SAVE_ENDS_DC): d20=4 -> baseline 14 >= 10 already passes, so use a LOW
    // roll where the boon is the difference: d20=1 -> baseline 11 >= 10 still passes at +0 too
    // (the floor DC is generous) — assert on the RECORDED accuracy instead, which is the direct
    // proof the fold ran, independent of the DC arithmetic.
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1, 1]), overlay: OVERLAY })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((s) => s.op === "save") as { accuracy: number } | undefined;
    expect(save?.accuracy).toBe(1);
  });

  test("without the talent, the re-save's accuracy stays 0 — the control", () => {
    const b = mechWithTalent("B", { pilotEffectIds: [] });
    // A NEUTRAL status name (not a real SEED_OVERLAY entry like "Impaired", which carries its
    // OWN real -1 saveCheckBonus and would confound this test) — resolveSaveEnds only cares
    // about `expiry === "save_ends"`, never whether the name matches an overlay entry.
    b.statuses = [{ name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    const state = arena(b);
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1]) })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((s) => s.op === "save") as { accuracy: number } | undefined;
    expect(save?.accuracy).toBe(0);
  });
});

// ── site 3: resolveContest (contest.ts) ────────────────────────────────────────────

describe("pilot_modifier_save_check_gather — site 3: resolveContest (opposed check)", () => {
  test("a talent-borne saveCheckBonus is now non-zero on the challenger's roll", () => {
    const a = mechWithTalent("A");
    const b = mechWithTalent("B", { pilotEffectIds: [] });
    const state = arena(a, b);
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([10, 1, 5]), // A: d20=10, +1 accuracy die -> 11; B: d20=5 -> 5
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(1);
    expect(outcome.step.defenderRoll.accuracy).toBe(0);
    expect(outcome.step.challengerRoll.total).toBe(11);
  });
});
