/**
 * Entry test — `tg_no_cascade` (No Cascade, HIDDEN TAG, Core p.71).
 *
 * **This tag ships no sidecar overlay entry** — its exemption mechanization lives one layer
 * down, in `packages/rules/src/encounter/tables.ts`'s `hasActiveCascadeSource`, mirroring
 * `tg_ai`'s own "engine-native, no overlay footprint" entry test shape (`packs/core-rulebook/
 * entries/tags/ai.test.ts`) — a marker tag whose whole mechanical weight is a
 * SUBTRACTIVE gate inside the engine's own cascade-source predicate, not an authored
 * `OverlayEntry`. So this entry test pins the actual ENGINE behavior the RAW hidden tag describes,
 * spawning both carriers as REAL equipped `FrozenSystem`s (never a `pilotEffectIds` fixture
 * injection — a fixture-injected clear would be a FALSE clear per this project's
 * reachability discipline).
 *
 * Mechanism traced (`ai-cascade-subsystem` P1/P3): `hasActiveCascadeSource(base)` requires a
 * system tagged `tg_ai` AND NOT `tg_no_cascade` — a system carrying BOTH never contributes
 * cascade risk, at the same per-system grain the RAW tag names ("Prohibits an AI system from
 * being recognized as a valid target for Cascading"). The SAME tag pair is also the
 * cascade-immunity FACT `hasCompConSystem` (`economy.ts`) gates Engage COMP/CON reachability
 * on — contrasted here purely for the cascade-check half; the comp/con-specific Engage
 * reachability entry test lives at `systems/comp-con-class-assistant-unit.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import type { Combatant } from "@lancer-vtt/domain";
import { resolveOverheating, scriptedDiceSource } from "@lancer-vtt/rules";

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

describe("tg_no_cascade — engine-native cascade-source EXEMPTION (RAW Core p.71, no overlay footprint)", () => {
  test("EXEMPT: a system carrying BOTH tg_ai and tg_no_cascade never rolls the cascade check, even forced toward a natural 1", () => {
    const m = mech({
      equippedSystems: [
        { id: "sys_no_cascade_ai", instanceId: "system:0", name: "Exempt NHP", tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }] },
      ],
    });
    // Only the table's own d6 is scripted — a cascade roll firing here would exhaust the
    // scripted dice source and fail the test, not just the assertion.
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).not.toContain("Cascading");
  });

  test("CONTRAST: the SAME check on a tg_ai-only carrier (no tg_no_cascade) DOES roll and cascades on a natural 1", () => {
    const m = mech({
      equippedSystems: [{ id: "sys_plain_ai", instanceId: "system:0", name: "Genuine NHP", tags: [{ id: "tg_ai" }] }],
    });
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5, /* cascade d20 */ 1]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 1, cascaded: true }]);
    expect(statusAdds(r.steps)).toContain("Cascading");
  });

  test("control: a system carrying tg_no_cascade WITHOUT tg_ai is not a cascade source either way (the tag alone grants nothing)", () => {
    const m = mech({
      equippedSystems: [{ id: "sys_lone_no_cascade", instanceId: "system:0", name: "Non-AI System", tags: [{ id: "tg_no_cascade" }] }],
    });
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
  });
});
