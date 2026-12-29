/**
 * RAW p.62: "Flying characters that take structure damage or stress must succeed on an AGILITY
 * save or begin falling." `tables.ts`'s `withFlightFallSave`, off both cascades, with the SHIPPED
 * Ace 1 entry for the +1 Accuracy while flying.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, emptyEncounter, invertSteps, type Combatant, type EncounterState, type ResolvedStep, type SaveStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { parseOverlayEntry, SEED_OVERLAY, type OverlayEntry } from "./effects";
import { selfCheckContext } from "./selfCheck";
import { FLIGHT_FALL_SAVE_DC, resolveDamageCascade, resolveHeatCascade } from "./tables";

function shipped(file: string): OverlayEntry {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", file), "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped ${file} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const ACE_1 = shipped("t_ace-1.json");
const OVERLAY = { ...SEED_OVERLAY, [ACE_1.id]: ACE_1 };

function flier(opts: { flying?: boolean; ace?: boolean; hp?: number; heat?: number; structure?: number } = {}): Combatant {
  return {
    id: "F",
    kind: "mech",
    name: "Beakman",
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      agility: 0,
      engineering: 0,
      hull: 0,
      saveTarget: 10,
      destructionOutcome: "wreck",
      ...(opts.ace ? { pilotEffectIds: [ACE_1.id] } : {}),
    },
    current: { hp: opts.hp ?? 10, heat: opts.heat ?? 0, structure: opts.structure ?? 4, stress: 4 },
    statuses: opts.flying === false ? [] : [{ name: "Flying", expiry: { kind: "until_removed" }, source: "F" }],
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("enc", "A"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

/** 10 damage on a 10-HP mech: one structure point, its table die (5, Glancing Blow), then whatever else `dice` scripts. */
function structureHit(c: Combatant, dice: number[]) {
  const state = arena(c);
  const r = resolveDamageCascade({ target: c, amount: 10, dice: scriptedDiceSource([5, ...dice]), turnOrdinal: 0, selfCheck: selfCheckContext(state, OVERLAY) });
  return { state, r, after: applyResolved(state, r.steps) };
}

const flying = (s: EncounterState) => s.combatants.F!.statuses.some((x) => x.name === "Flying");
const agilitySaves = (steps: readonly ResolvedStep[]) => steps.filter((s): s is SaveStep => s.op === "save" && s.against === "agility");

describe("a flier that takes structure damage or stress saves AGILITY or falls (Core p.62)", () => {
  test("structure damage, save passes (10 vs DC 10): still Flying, the save recorded", () => {
    const { r, after } = structureHit(flier(), [10]);
    expect(agilitySaves(r.steps)).toEqual([expect.objectContaining({ actor: "F", d20: 10, total: 10, dc: FLIGHT_FALL_SAVE_DC, result: "pass" })]);
    expect(flying(after)).toBe(true);
  });

  test("structure damage, save fails (9): Flying comes off in the same resolution, and undo puts it back", () => {
    const { state, r, after } = structureHit(flier(), [9]);
    expect(agilitySaves(r.steps).map((s) => s.result)).toEqual(["fail"]);
    expect(flying(after)).toBe(false);
    expect(applyResolved(after, invertSteps(r.steps)).combatants.F!.statuses).toEqual(state.combatants.F!.statuses);
  });

  test("Ace 1 folds +1 Accuracy into the save: the same 9 passes on an accuracy die of 3", () => {
    const { r, after } = structureHit(flier({ ace: true }), [9, 3]);
    expect(agilitySaves(r.steps)).toEqual([expect.objectContaining({ d20: 9, accuracy: 3, total: 12, result: "pass" })]);
    expect(flying(after)).toBe(true);
  });

  test("stress from overheating makes the same save: a fail lands the flier", () => {
    const c = flier({ heat: 6 });
    const state = arena(c);
    const r = resolveHeatCascade({ target: c, amount: 1, dice: scriptedDiceSource([5, 4]), turnOrdinal: 0, selfCheck: selfCheckContext(state, OVERLAY) });
    expect(agilitySaves(r.steps).map((s) => s.result)).toEqual(["fail"]);
    expect(flying(applyResolved(state, r.steps))).toBe(false);
  });

  test("a Direct Hit that Stuns grounds the flier with no save (it can't move)", () => {
    const { r, after } = (() => {
      const c = flier();
      const state = arena(c);
      const res = resolveDamageCascade({ target: c, amount: 10, dice: scriptedDiceSource([1]), turnOrdinal: 0, selfCheck: selfCheckContext(state, OVERLAY) });
      return { r: res, after: applyResolved(state, res.steps) };
    })();
    expect(agilitySaves(r.steps)).toEqual([]);
    expect(after.combatants.F!.statuses.map((s) => s.name)).toEqual(["Stunned"]);
  });

  test("no save for HP-only damage, for a mech on the ground, or for a destroyed flier", () => {
    const c = flier();
    const hpOnly = resolveDamageCascade({ target: c, amount: 3, dice: scriptedDiceSource([]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(c), OVERLAY) });
    expect(agilitySaves(hpOnly.steps)).toEqual([]);
    expect(agilitySaves(structureHit(flier({ flying: false }), []).r.steps)).toEqual([]);
    const last = flier({ structure: 1 });
    const destroyed = resolveDamageCascade({ target: last, amount: 10, dice: scriptedDiceSource([5, 5, 5, 5]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(last), OVERLAY) });
    expect(destroyed.destroyed).toBe(true);
    expect(agilitySaves(destroyed.steps)).toEqual([]);
  });
});
