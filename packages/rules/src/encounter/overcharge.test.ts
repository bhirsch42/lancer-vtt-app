/**
 * Overcharge resolution + legality tests — `resolveOvercharge` turns a
 * `request_overcharge` into ONE `apply_resolved` (`kind: "overcharge"`) that takes the escalating
 * self-heat at the actor's current step (1 → 1d3 → 1d6 → 1d6+4), runs it through the heat /
 * Overheating cascade, and advances the step; `checkOverchargeLegality` is the room's pre-resolve
 * wall (mech-only / on-turn / once-per-turn). These cover the engine claims:
 *   - **escalation** — step 0 takes exactly 1; steps 1–3 take heat in the d3 / d6 / d6+4 BANDS
 *     (asserted as ranges, never an exact rolled total — the dice are real in play);
 *   - the escalation **counter advances** by one each Overcharge (`resource_delta +1`), and is
 *     **reset** by re-seeding the resource to 0 (the full-repair / re-deploy semantics);
 *   - an Overcharge crossing **Heat Cap** drives the **Overheating** cascade (stress + table_check);
 *   - the whole resolution is **invertible** as one unit (apply then the reversed inverse round-trips);
 *   - **legality** — NPCs are blocked, off-turn is blocked, a second Overcharge the same turn is blocked.
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyEncounter,
  applyResolved,
  invertSteps,
  OVERCHARGE_COUNT_RESOURCE,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { RequestOvercharge } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource, type DiceSource } from "../dice";
import { resolveOvercharge, overchargeHeatForStep, overchargeStep } from "./overcharge";
import { checkOverchargeLegality } from "./economy";
import type { Resolved } from "./resolve";

type MechArgs = {
  id?: string;
  kind?: Combatant["kind"];
  cur?: Partial<Combatant["current"]>;
  maxHeat?: number;
};
function mech(args: MechArgs = {}): Combatant {
  const { id = "A", kind = "mech", cur = {}, maxHeat = 6 } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 20, maxHeat, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, weapons: [],
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: {}, ...cur },
    statuses: [],
  };
}

/** An encounter with `c` deployed; if `active`, that unit is activated (its turn started → acting). */
function arena(c: Combatant, active = false): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  if (active) s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: c.id })).state;
  return s;
}

const intent = (actor = "A"): RequestOvercharge => ({ type: "request_overcharge", actor });

/** Sum the positive heat applied by a resolution's steps (the self-heat before any cascade clear). */
function heatApplied(steps: { op: string }[]): number {
  let h = 0;
  for (const s of steps as { op: string; delta?: number }[]) {
    if (s.op === "heat_delta" && (s.delta ?? 0) > 0) h += s.delta!;
  }
  return h;
}

describe("overchargeHeatForStep — the escalation ladder (1 → 1d3 → 1d6 → 1d6+4)", () => {
  test("step 0 is exactly 1 (no die drawn)", () => {
    // A source that throws if drawn — proves step 0 takes the FIXED 1.
    const noDice: DiceSource = { roll() { throw new Error("step 0 must not draw a die"); } };
    expect(overchargeHeatForStep(0, noDice)).toBe(1);
  });

  test("step 1 draws 1d3 — heat in [1,3]", () => {
    for (const face of [1, 2, 3]) {
      expect(overchargeHeatForStep(1, scriptedDiceSource([face]))).toBeGreaterThanOrEqual(1);
      expect(overchargeHeatForStep(1, scriptedDiceSource([face]))).toBeLessThanOrEqual(3);
    }
  });

  test("step 2 draws 1d6 — heat in [1,6]", () => {
    for (const face of [1, 6]) {
      const h = overchargeHeatForStep(2, scriptedDiceSource([face]));
      expect(h).toBeGreaterThanOrEqual(1);
      expect(h).toBeLessThanOrEqual(6);
    }
  });

  test("step 3+ draws 1d6+4 — heat in [5,10], every time thereafter", () => {
    for (const step of [3, 4, 7]) {
      for (const face of [1, 6]) {
        const h = overchargeHeatForStep(step, scriptedDiceSource([face]));
        expect(h).toBeGreaterThanOrEqual(5);
        expect(h).toBeLessThanOrEqual(10);
      }
    }
  });
});

describe("resolveOvercharge — heat at the current step + counter advance", () => {
  test("a fresh mech (no resource) Overcharges at step 0 → takes exactly 1 heat", () => {
    const s = arena(mech());
    const r = unwrap2(resolveOvercharge({ state: s, intent: intent(), dice: scriptedDiceSource([]) }));
    expect(heatApplied(r.steps)).toBe(1);
  });

  test("each step takes heat in its band, and the escalation counter advances by one", () => {
    // Drive four successive Overcharges off the SAME mech, advancing its counter each time, and
    // assert the heat band per step (never an exact rolled total at the d3/d6/d6+4 steps). A tall
    // heat cap so steps 1–4 never overflow into a cascade (heat bands tested in isolation).
    let c = mech({ maxHeat: 99 });
    const bands: [number, number][] = [[1, 1], [1, 3], [1, 6], [5, 10]];
    for (let step = 0; step < 4; step++) {
      const s = arena({ ...c, current: { ...c.current, heat: 0 } });
      // Script the band-top valid face for this step (a d3 max at step 1, a d6 max at 2–3); step 0
      // draws nothing. scriptedDiceSource ignores `sides`, so the face must be valid for the die.
      const dice = scriptedDiceSource(step === 0 ? [] : [step === 1 ? 3 : 6]);
      const r = unwrap2(resolveOvercharge({ state: s, intent: intent(), dice }));
      const [lo, hi] = bands[step]!;
      const h = heatApplied(r.steps);
      expect(h).toBeGreaterThanOrEqual(lo);
      expect(h).toBeLessThanOrEqual(hi);
      // The counter advances by one (a recorded resource_delta +1 on overcharge_count).
      const advance = r.steps.find((x) => x.op === "resource_delta") as { key: string; delta: number } | undefined;
      expect(advance).toBeDefined();
      expect(advance!.key).toBe(OVERCHARGE_COUNT_RESOURCE);
      expect(advance!.delta).toBe(1);
      // Fold the steps onto the mech so the next loop Overcharges at the advanced step.
      c = applyResolved(s, r.steps).combatants[c.id]!;
      expect(overchargeStep(c)).toBe(step + 1);
    }
  });

  test("RESET: re-seeding the counter to 0 (full-repair / re-deploy) returns to step 0 → 1 heat", () => {
    // A mech that has already Overcharged thrice (counter 3) is "full repaired" — its counter reset
    // to 0 — and its next Overcharge takes 1 again (the escalation ladder restarts).
    const used = mech({ cur: { resources: { [OVERCHARGE_COUNT_RESOURCE]: 3 } } });
    expect(overchargeStep(used)).toBe(3);
    const reset: Combatant = { ...used, current: { ...used.current, resources: { [OVERCHARGE_COUNT_RESOURCE]: 0 } } };
    const s = arena(reset);
    const r = unwrap2(resolveOvercharge({ state: s, intent: intent(), dice: scriptedDiceSource([]) }));
    expect(heatApplied(r.steps)).toBe(1);
  });

  test("symmetric undo: applying then the inverted steps round-trips heat AND the counter", () => {
    const before = arena(mech({ cur: { resources: { [OVERCHARGE_COUNT_RESOURCE]: 1 } } }));
    const r = unwrap2(resolveOvercharge({ state: before, intent: intent(), dice: scriptedDiceSource([2]) }));
    const applied = applyResolved(before, r.steps);
    expect(overchargeStep(applied.combatants.A!)).toBe(2);
    expect(applied.combatants.A!.current.heat).toBeGreaterThan(before.combatants.A!.current.heat ?? 0);
    // Invert: heat back to 0, counter back to 1.
    const undone = applyResolved(applied, invertSteps(r.steps));
    expect(undone.combatants.A!.current.heat).toBe(before.combatants.A!.current.heat);
    expect(overchargeStep(undone.combatants.A!)).toBe(1);
  });

  test("unknown combatant throws ResolveError", () => {
    const s = arena(mech());
    expect(() => resolveOvercharge({ state: s, intent: intent("ghost"), dice: scriptedDiceSource([]) })).toThrow();
  });
});

describe("resolveOvercharge — crossing Heat Cap drives the A3 Overheating cascade", () => {
  test("an Overcharge that pushes heat over the cap takes stress + draws the Overheating table", () => {
    // Heat at the cap (6/6), step 3 (1d6+4 → ≥5 heat) → guaranteed to exceed the cap → A3 cascade.
    const hot = mech({ cur: { heat: 6, resources: { [OVERCHARGE_COUNT_RESOURCE]: 3 } } });
    const s = arena(hot);
    // Script: the 1d6+4 heat die (6 → 10 heat), then the overheating table d6 pool (high → Emergency Shunt).
    const r = unwrap2(resolveOvercharge({ state: s, intent: intent(), dice: scriptedDiceSource([6, 5, 5, 5]) }));
    expect(r.steps.some((x) => x.op === "stress_delta")).toBe(true);
    expect(r.steps.some((x) => x.op === "table_check")).toBe(true);
  });
});

describe("checkOverchargeLegality — the gameplay-tier walls", () => {
  test("a mech on its own turn may Overcharge", () => {
    const s = arena(mech(), true);
    expect(checkOverchargeLegality(s, intent()).ok).toBe(true);
  });

  test("an NPC cannot Overcharge (mech-only — NPC catalog never surfaces it)", () => {
    const s = arena(mech({ kind: "npc" }), false);
    const v = checkOverchargeLegality(s, intent());
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("only mechs can Overcharge");
  });

  test("off-turn (no one acting) is rejected", () => {
    const s = arena(mech(), false); // deployed but not activated → turn is idle
    const v = checkOverchargeLegality(s, intent());
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("own turn");
  });

  test("a second Overcharge the same turn is rejected (once per turn)", () => {
    let s = arena(mech(), true);
    // Fold the grant (the +1 Quick action + the once-per-turn flag) the room applies on Overcharge.
    s = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: "gm", combatantId: "A" })).state;
    const v = checkOverchargeLegality(s, intent());
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already Overcharged this turn");
  });
});

/** Narrow a `ResolveResult` to its `Resolved` arm (resolveOvercharge never prompts). */
function unwrap2(r: ReturnType<typeof resolveOvercharge>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}
