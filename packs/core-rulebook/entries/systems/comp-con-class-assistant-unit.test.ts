/**
 * Entry test — `ms_comp_con_class_assistant_unit` (COMP/CON-Class Assistant Unit).
 *
 * **The entry has no clauses.** Both mechanical facts (cascade immunity and Engage COMP/CON
 * reachability) live one layer down, like `tg_ai`/`tg_no_cascade`. So this test pins the ENGINE
 * behavior against a real carrier with the real id and its real tags (`tg_ai`, `tg_no_cascade`),
 * never a `pilotEffectIds` injection.
 *
 * `hasActiveCascadeSource` (`tables.ts`) exempts the system from cascade because it carries
 * `tg_no_cascade` alongside `tg_ai` (RAW: "Comp/con units are not true NHPs and thus cannot enter
 * cascade"). The same tag pair is what `hasCompConSystem`/`checkEngageCompConLegality`
 * (`economy.ts`) gate `request_engage_compcon` on.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { checkEngageCompConLegality, hasCompConSystem, resolveOverheating, scriptedDiceSource } from "@lancer-vtt/rules";

const COMP_CON_SYSTEM = {
  id: "ms_comp_con_class_assistant_unit",
  instanceId: "system:0",
  name: "COMP/CON-Class Assistant Unit",
  tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }],
};

function mech(over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "M",
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      destructionOutcome: "wreck",
      allegiance: "pc",
      weapons: [],
      ...over,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const cascadeChecks = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "ai_cascade_check") as unknown as { op: "ai_cascade_check"; target: string; d20: number; cascaded: boolean }[];
const statusAdds = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "status_add").map((s) => (s as unknown as { status: string }).status);

describe("ms_comp_con_class_assistant_unit — a real carrier is cascade-IMMUNE and Engage-COMP/CON-reachable", () => {
  test("cascade-IMMUNE: carrying the real COMP/CON-class system, forced toward a natural 1, never cascades", () => {
    const m = mech({ equippedSystems: [COMP_CON_SYSTEM] });
    // Only the table's own d6 is scripted — a cascade roll firing here would exhaust the
    // scripted dice source and fail the test, not just the assertion.
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).not.toContain("Cascading");
  });

  test("Engage-COMP/CON REACHABLE: hasCompConSystem is true and checkEngageCompConLegality accepts", () => {
    const m = mech({ equippedSystems: [COMP_CON_SYSTEM] });
    expect(hasCompConSystem(m.base)).toBe(true);
    const v = checkEngageCompConLegality(arena(m), { type: "request_engage_compcon", actor: "M" });
    expect(v.ok).toBe(true);
  });

  test("control: without the system equipped at all, neither fact holds", () => {
    const m = mech();
    expect(hasCompConSystem(m.base)).toBe(false);
    const v = checkEngageCompConLegality(arena(m), { type: "request_engage_compcon", actor: "M" });
    expect(v.ok).toBe(false);
  });
});
