/**
 * Entry test — `goblin_fragile` (Goblin trait Fragile): "The Goblin receives +1 difficulty on Hull
 * checks and saves."
 *
 * Pins the structure/stress tables' reach (`rv2-structure-table-check-mods`): Direct Hit's HULL
 * check rolls at +1 Difficulty for a Goblin, and the `saveScope.stat: "hull"` scope withholds it
 * from Meltdown's ENGINEERING check.
 *
 * Dice: the d6 table pool, the check's d20, then one d6 per point of difficulty. A d20 of 10
 * against the default save target 10 passes flat.
 */
import { describe, expect, test } from "bun:test";
import type { Combatant, SaveStep } from "@lancer-vtt/domain";
import { loadOverlay, refereeGmDamage, resolveOverheating, resolveStructureDamage, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const overlay = { ...SEED_OVERLAY, ...loadOverlay([loadEntry("goblin_fragile")]) };

function goblin(): Combatant {
  const c = combatant("G");
  return { ...c, base: { ...c.base, frameEffectIds: ["goblin_fragile"] } };
}

const saveOf = (steps: readonly { op: string }[]): SaveStep => steps.find((s): s is SaveStep => s.op === "save")!;

describe("goblin_fragile on the structure/stress table checks", () => {
  test("Direct Hit's HULL check rolls at +1 Difficulty", () => {
    const g = goblin();
    const r = resolveStructureDamage({ combatant: g, marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 5, 10, 6]), turnOrdinal: 0, selfCheck: { state: arena(g), overlay, spent: new Set() } });
    const save = saveOf(r.steps);
    expect(save.against).toBe("hull");
    expect(save.accuracy).toBe(-6);
    expect(save.result).toBe("fail");
    expect(r.destroyed).toBe(true);
  });

  test("the production damage path (GM damage) threads the overlay: a Goblin at 1 HP / 3 Structure is destroyed by the Direct Hit", () => {
    const base = goblin();
    const g = { ...base, base: { ...base.base, maxStructure: 4, maxStress: 4 }, current: { ...base.current, hp: 1, structure: 3 } };
    const plan = refereeGmDamage(arena(g), { type: "request_gm_damage", target: "G", amount: 1, damageType: "kinetic" }, { actorId: "gm", dice: scriptedDiceSource([1, 5, 10, 6]), overlay });
    if (plan.rejection || plan.needsDecision) throw new Error("expected an applied plan");
    const steps = plan.entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));
    const save = saveOf(steps);
    expect(save.against).toBe("hull");
    expect(save.accuracy).toBe(-6);
    expect(save.result).toBe("fail");
    expect(steps).toContainEqual(expect.objectContaining({ op: "destroy", target: "G" }));
  });

  test("Meltdown's ENGINEERING check does not take Fragile", () => {
    const g = goblin();
    const r = resolveOverheating({ combatant: g, marked: 2, remainingStress: 2, dice: scriptedDiceSource([1, 5, 10]), turnOrdinal: 0, selfCheck: { state: arena(g), overlay, spent: new Set() } });
    const save = saveOf(r.steps);
    expect(save.against).toBe("engineering");
    expect(save.accuracy).toBe(0);
    expect(save.result).toBe("pass");
  });
});
