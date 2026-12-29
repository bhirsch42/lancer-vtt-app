/**
 * Entry test — `tg_ai` (AI, Core p.71).
 *
 * **This tag ships no overlay clauses** — its cascade-risk mechanization lives one layer
 * down, in `packages/rules/src/encounter/tables.ts`'s `rollCascadeCheck` (ridden inside
 * `resolveOverheating`/`resolveStructureDamage` themselves), mirroring `tg_indestructible`'s own
 * "engine-native, no overlay footprint" entry test shape (`packs/core-rulebook/entries/tags/
 * tags/indestructible.test.ts`) — a marker tag whose whole mechanical weight is a gate
 * inside the engine's own resolvers, not an authored `OverlayEntry`. So this entry test pins the
 * actual ENGINE behavior the RAW prose describes, spawning the carrier as a REAL equipped
 * `FrozenSystem` (never a `pilotEffectIds` fixture injection — a fixture-injected clear would be
 * a FALSE clear per this project's reachability discipline).
 *
 * Mechanism traced (`ai-cascade-subsystem` P1): `hasActiveCascadeSource(base)` reads the frozen
 * `tg_ai`/`tg_no_cascade` tag refs off `base.equippedSystems` at check time (re-derived, never a
 * spawn-frozen flag — R3) — a mech carrying ≥1 system tagged `tg_ai` and NOT `tg_no_cascade` is
 * an active cascade source and rolls 1d20 on every structure-damage/overheating check; on a
 * natural 1 the NHP cascades, landing the `Cascading` status (marker-only, R7) alongside a
 * record-only `ai_cascade_check` witness. `tg_no_cascade` (the HIDDEN TAG, verified against its
 * compendium text: "Prohibits an AI system from being recognized as a valid target for
 * Cascading") exempts a system at the SAME per-system grain — a comp/con-class assistant unit
 * (compendium text: "Comp/con units are not true NHPs
 * and thus cannot enter cascade") self-exempts by carrying both tags. The exhaustive engine-layer
 * proof lives in `tables.test.ts`'s "ai-cascade-subsystem P1 — cascade check rides Overheating/
 * Structure Damage" describe block — this colocated entry test re-proves the two RAW-load-bearing
 * shapes (a real NHP cascading + a No-Cascade/comp-con exemption) through the SAME public
 * `resolveOverheating`/`resolveStructureDamage` entry points, transcribed independently.
 */
import { describe, expect, test } from "bun:test";
import type { Combatant } from "@lancer-vtt/domain";
import { resolveOverheating, resolveStructureDamage, scriptedDiceSource } from "@lancer-vtt/rules";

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

describe("tg_ai — engine-native cascade check (RAW Core p.71, no overlay footprint)", () => {
  test("a mech carrying a real (non-exempt) AI system rolls 1d20 on an Overheating check; a natural 1 cascades", () => {
    const m = mech({
      equippedSystems: [{ id: "sys_custom_nhp", instanceId: "system:0", name: "Custom NHP", tags: [{ id: "tg_ai" }] }],
    });
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([/*table d6*/ 5, /*cascade d20*/ 1]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 1, cascaded: true }]);
    expect(statusAdds(r.steps)).toContain("Cascading");
  });

  test("the SAME carrier rolls on a Structure Damage check too — the tag is check-kind-agnostic", () => {
    const m = mech({
      equippedSystems: [{ id: "sys_custom_nhp", instanceId: "system:0", name: "Custom NHP", tags: [{ id: "tg_ai" }] }],
    });
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([/*table d6*/ 6, /*cascade d20*/ 1]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([{ op: "ai_cascade_check", target: "M", d20: 1, cascaded: true }]);
    expect(statusAdds(r.steps)).toContain("Cascading");
  });

  test("No-Cascade variant: a system carrying BOTH tg_ai and tg_no_cascade (a comp/con-class assistant unit) never rolls, even forced toward a natural 1", () => {
    const m = mech({
      equippedSystems: [
        {
          id: "ms_comp_con_class_assistant_unit",
          instanceId: "system:0",
          name: "COMP/CON-Class Assistant Unit",
          tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }],
        },
      ],
    });
    // Only the table's own d6 is scripted — the scripted source throws on any extra draw, so a
    // cascade roll firing here would fail this test by exhausting the dice, not just by assertion.
    const r = resolveOverheating({ combatant: m, marked: 1, remainingStress: 3, dice: scriptedDiceSource([5]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).not.toContain("Cascading");
  });

  test("control: a mech with no equipped systems at all makes no cascade check", () => {
    const m = mech();
    const r = resolveStructureDamage({ combatant: m, marked: 1, remainingStructure: 3, dice: scriptedDiceSource([6]) , turnOrdinal: 0 });
    expect(cascadeChecks(r.steps)).toEqual([]);
  });
});
