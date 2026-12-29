/**
 * Entry test — `t_technophile:1` (Technophile rank 1 / Servant Fragment).
 *
 * **This talent rank ships no sidecar overlay entry** — its cascade-risk mechanization lives
 * one layer down, in the engine's own `tables.ts`/`economy.ts`, mirroring `tg_ai`/
 * `ms_comp_con_class_assistant_unit`'s own "engine-native, no overlay footprint" entry test shape.
 * So this entry test pins the actual ENGINE behavior against a REAL spawned carrier — the genuine
 * `ms_technophile_1` system id with its real shipped tags (`tg_ai` only, no `tg_no_cascade`),
 * NEVER a `pilotEffectIds` fixture injection (a fixture-injected clear would be a FALSE clear
 * per this project's reachability discipline).
 *
 * Mechanism traced (`ai-cascade-subsystem` P1/P3, R6): the talent's custom NHP is `tg_ai`-only
 * (upstream: `ms_technophile_1` carries `[tg_ai, tg_unique]`, no `tg_no_cascade`), so
 * `hasActiveCascadeSource` (`tables.ts`) treats it as a genuine, non-exempt cascade source — it
 * rolls the RAW 1d20 cascade check and cascades on a natural 1, exactly like any other real NHP.
 * Because it lacks `tg_no_cascade`, `hasCompConSystem` (`economy.ts`) correctly reports it as
 * NOT Engage-COMP/CON-reachable — 'Engage COMP/CON' is a comp/con-class-only protocol (R6), and
 * a technophile's bespoke NHP is deliberately not one.
 */
import { describe, expect, test } from "bun:test";
import type { Combatant } from "@lancer-vtt/domain";
import { hasCompConSystem, resolveOverheating, scriptedDiceSource } from "@lancer-vtt/rules";

const TECHNOPHILE_SYSTEM = {
  id: "ms_technophile_1",
  instanceId: "system:0",
  name: "Technophile's Custom NHP",
  tags: [{ id: "tg_ai" }],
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

const cascadeChecks = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "ai_cascade_check") as unknown as { op: "ai_cascade_check"; target: string; d20: number; cascaded: boolean }[];
const statusAdds = (steps: readonly { op: string }[]) =>
  steps.filter((s) => s.op === "status_add").map((s) => (s as unknown as { status: string }).status);

describe("t_technophile:1 — the real ms_technophile_1 carrier CASCADES but is NOT Engage-reachable", () => {
  test("CASCADE-reachable: carrying the real technophile NHP system, a forced natural 1 cascades", () => {
    const m = mech({ equippedSystems: [TECHNOPHILE_SYSTEM] });
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5, /* cascade d20 */ 1]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 1, cascaded: true }]);
    expect(statusAdds(r.steps)).toContain("Cascading");
  });

  test("NOT Engage-COMP/CON-reachable: hasCompConSystem is false for a tg_ai-only carrier", () => {
    const m = mech({ equippedSystems: [TECHNOPHILE_SYSTEM] });
    expect(hasCompConSystem(m.base)).toBe(false);
  });
});
