/**
 * BC-078 (`event-engine-cascades` 2.0): a Meltdown row that sets the reactor countdown over one
 * already running records the countdown it replaced, so undoing it restores that countdown rather
 * than leaving 0, which `meltdownDue` reads as "detonate at the end of this turn".
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, applyResolved, emptyEncounter, invertSteps, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../dice";
import { MELTDOWN_RESOURCE, resolveHeatCascade } from "./tables";
import { meltdownDue, selfDestructSteps } from "./meltdown";

const mech: Combatant = {
  id: "M",
  kind: "mech",
  name: "M",
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, destructionOutcome: "wreck", allegiance: "pc" },
  current: { hp: 20, heat: 6, structure: 4, stress: 2 },
  statuses: [],
};

function armed(turns: number): EncounterState {
  const s = unwrap(applyEncounter(emptyEncounter("enc", "A"), { type: "add_combatant", actorId: "gm", combatant: mech })).state;
  return applyResolved(s, selfDestructSteps(s, "M", turns));
}

describe("BC-078 undoing a Meltdown row restores the countdown it replaced", () => {
  test("a Self-Destruct countdown of 2, then a Meltdown row at 1 Stress left (sets 1), then undo: the countdown is 2 and not due", () => {
    const before = armed(2);
    const r = resolveHeatCascade({ target: before.combatants.M!, amount: 1, dice: scriptedDiceSource([1, 5, 5]), turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "table_check")).toMatchObject({ row: "Meltdown", track: 1 });
    const after = applyResolved(before, r.steps);
    expect(after.combatants.M!.current.resources?.[MELTDOWN_RESOURCE]).toBe(1);
    const undone = applyResolved(after, invertSteps(r.steps));
    expect(undone.combatants.M!.current.resources?.[MELTDOWN_RESOURCE]).toBe(2);
    expect(meltdownDue(undone, "M")).toBe(false);
  });

  test("with no countdown running, the row's undo leaves none due", () => {
    const s = unwrap(applyEncounter(emptyEncounter("enc", "A"), { type: "add_combatant", actorId: "gm", combatant: mech })).state;
    const r = resolveHeatCascade({ target: mech, amount: 1, dice: scriptedDiceSource([1, 5, 5]), turnOrdinal: 0 });
    const undone = applyResolved(applyResolved(s, r.steps), invertSteps(r.steps));
    expect(undone.combatants.M!.current.resources?.[MELTDOWN_RESOURCE] ?? 0).toBe(0);
  });
});
