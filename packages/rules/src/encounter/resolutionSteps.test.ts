/**
 * `stepsCombatantIds`'s `damage` arm (`resolution-narration` 1.2) — a `damage` step's
 * optional `target` was a "future combatant-id-carrying step variant forces a deliberate
 * decision here" case the function's own header calls out. This pins that decision: a
 * `damage` step with a `target` contributes it (so fog-of-war/feed-suppression strips it
 * exactly like the paired `hp_delta`, including the immune no-`hp_delta` case), a `damage`
 * step with no `target` (a pre-1.2 record, or an unstamped emission site) contributes
 * nothing, and `source.carrier` is never returned — mirroring `to_hit`'s own
 * `accuracyContributions[].carrier` exclusion.
 *
 * The `intercept` arm (`resolution-narration` 3.3) is the next step variant to land on that same
 * decision, and it is pinned in the second block below: it names the combatant whose structure loss
 * was offered up, and its `source.id` (a compendium item id) must never be mistaken for one.
 */
import { describe, expect, test } from "bun:test";
import type { DamageStep, InterceptStep } from "@lancer-vtt/domain";
import { stepsCombatantIds } from "./resolutionSteps";

function damageStep(over: Partial<DamageStep> = {}): DamageStep {
  return {
    op: "damage",
    dtype: "kinetic",
    dice: [],
    bonus: 3,
    preMitigation: 3,
    ap: false,
    armor: 0,
    resisted: false,
    final: 3,
    crit: false,
    ...over,
  };
}

describe("stepsCombatantIds — the `damage` step's optional target", () => {
  test("a damage step WITH a target contributes it", () => {
    expect(stepsCombatantIds([damageStep({ target: "B" })])).toEqual(["B"]);
  });

  test("a damage step with NO target (pre-1.2, or an unstamped emission site) contributes nothing", () => {
    expect(stepsCombatantIds([damageStep()])).toEqual([]);
  });

  test("an immune damage step with a target but no paired hp_delta still contributes the target — the leak this decision closes", () => {
    expect(stepsCombatantIds([damageStep({ target: "B", immune: true })])).toEqual(["B"]);
  });

  test("source.carrier is NEVER returned, even when present — mirrors to_hit's own accuracyContributions[].carrier exclusion", () => {
    const step = damageStep({ target: "B", source: { kind: "rider", name: "t_bonded:1", carrier: "C" } });
    expect(stepsCombatantIds([step])).toEqual(["B"]); // "C" (the carrier) is absent.
  });

  test("a weapon damage step's source.id/name never leak into the combatant-id set", () => {
    const step = damageStep({ target: "B", source: { kind: "weapon", name: "Rifle", id: "w1" } });
    expect(stepsCombatantIds([step])).toEqual(["B"]);
  });
});

/**
 * The `intercept` arm. A record-only step that nonetheless NAMES a combatant, so it has to reach
 * fog-of-war/feed-suppression the same way `damage` and `hp_delta` do — it sits between the
 * `structure_delta` that marked the point and the `hp_delta` that restored the HP, and all three
 * are about the same hidden unit. Omitting it here would leak that unit's id through a resolution
 * whose every other step was stripped.
 */
describe("stepsCombatantIds — the `intercept` step", () => {
  function interceptStep(over: Partial<InterceptStep> = {}): InterceptStep {
    return {
      op: "intercept",
      target: "B",
      source: { name: "Custom Paint Job", id: "ms_custom_paint_job" },
      sides: 6,
      threshold: 6,
      roll: 6,
      ignored: true,
      ...over,
    };
  }

  test("a fired interception contributes the combatant that was offered it", () => {
    expect(stepsCombatantIds([interceptStep()])).toEqual(["B"]);
  });

  test("a DECLINED interception contributes it too — the leak does not depend on the offer firing", () => {
    const declined: InterceptStep = { ...interceptStep(), ignored: false, declined: true };
    delete (declined as { roll?: number }).roll;
    expect(stepsCombatantIds([declined])).toEqual(["B"]);
  });

  test("the source's compendium item id never leaks into the combatant-id set", () => {
    expect(stepsCombatantIds([interceptStep()])).not.toContain("ms_custom_paint_job");
  });
});
