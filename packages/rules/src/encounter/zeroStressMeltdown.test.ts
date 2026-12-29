/**
 * BC-072 (`event-engine-cascades` 1.3, R5): a mech that reaches 0 Stress starts a reactor
 * meltdown at the end of its next turn, whatever row its overheating check landed on. Core p.81:
 * "[rules text omitted] turn."
 *
 * The countdown is `min(existing, 1)`: one turn, so the start-of-turn tick takes it to 0 and the
 * end of that turn detonates it (`meltdown.ts`). A streamlined 1-Stress NPC is the exception: it
 * becomes Exposed and makes no overheating check (Core p.281), and nothing melts down.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, applyResolved, emptyEncounter, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../dice";
import { MELTDOWN_RESOURCE, resolveHeatCascade } from "./tables";
import { meltdownDue, resolveMeltdownTick } from "./meltdown";

function mech(cur: Partial<Combatant["current"]> = {}, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "M",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, destructionOutcome: "wreck", allegiance: "pc", ...over },
    current: { hp: 20, heat: 6, structure: 4, stress: 1, ...cur },
    statuses: [],
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("enc", "A"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

const countdownSets = (steps: readonly ResolvedStep[]) => steps.filter((s) => s.op === "resource_set" && s.key === MELTDOWN_RESOURCE);

describe("BC-072 reaching 0 Stress starts a reactor meltdown at the end of the next turn (R5, Core p.81)", () => {
  test("the last Stress point on a good roll (6,6,6,6: Emergency Shunt) still starts a 1-turn countdown", () => {
    const m = mech();
    const r = resolveHeatCascade({ target: m, amount: 1, dice: scriptedDiceSource([6, 6, 6, 6]), turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "table_check")).toMatchObject({ row: "Emergency Shunt" });
    expect(countdownSets(r.steps)).toEqual([{ op: "resource_set", target: "M", key: MELTDOWN_RESOURCE, val: 1, prev: 0 }]);
    const after = applyResolved(arena(m), r.steps);
    expect(after.combatants.M!.current.stress).toBe(0);
    expect(after.combatants.M!.current.resources?.[MELTDOWN_RESOURCE]).toBe(1);
    // The next turn's start ticks it to 0, so that turn's end detonates.
    const ticked = applyResolved(after, resolveMeltdownTick(after, "M")!.steps);
    expect(meltdownDue(ticked, "M")).toBe(true);
  });

  test("a longer countdown already running is cut to 1", () => {
    const m = mech({ resources: { [MELTDOWN_RESOURCE]: 3 } });
    const r = resolveHeatCascade({ target: m, amount: 1, dice: scriptedDiceSource([6, 6, 6, 6]), turnOrdinal: 0 });
    expect(countdownSets(r.steps)).toEqual([{ op: "resource_set", target: "M", key: MELTDOWN_RESOURCE, val: 1, prev: 3 }]);
    expect(applyResolved(arena(m), r.steps).combatants.M!.current.resources?.[MELTDOWN_RESOURCE]).toBe(1);
  });

  test("a row that already set 1 (Irreversible Meltdown) is not set twice", () => {
    const m = mech();
    const r = resolveHeatCascade({ target: m, amount: 1, dice: scriptedDiceSource([1, 1, 6, 6]), turnOrdinal: 0 });
    expect(r.steps.find((s) => s.op === "table_check")).toMatchObject({ row: "Irreversible Meltdown" });
    expect(countdownSets(r.steps)).toHaveLength(1);
    expect(countdownSets(r.steps)[0]).toMatchObject({ val: 1 });
  });

  test("a mech with Stress left keeps no countdown on a good roll", () => {
    const m = mech({ stress: 2 });
    const r = resolveHeatCascade({ target: m, amount: 1, dice: scriptedDiceSource([6, 6, 6]), turnOrdinal: 0 });
    expect(countdownSets(r.steps)).toEqual([]);
  });

  test("a streamlined 1-Stress NPC becomes Exposed and starts no countdown (Core p.281)", () => {
    const n: Combatant = { ...mech({}, { maxStress: 1, allegiance: "npc" }), kind: "npc" };
    const r = resolveHeatCascade({ target: n, amount: 1, dice: scriptedDiceSource([]), turnOrdinal: 0 });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Exposed")).toBe(true);
    expect(countdownSets(r.steps)).toEqual([]);
  });
});
