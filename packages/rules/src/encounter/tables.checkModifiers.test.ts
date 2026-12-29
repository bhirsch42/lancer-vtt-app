/**
 * The structure/stress tables' HULL and ENGINEERING checks fold the checker's own carrier-self
 * save/check modifiers (`rv2-structure-table-check-mods`). Impaired is "+1 Difficulty on all
 * attacks, saves, and skill checks" (Core p.77), so it reaches Direct Hit's HULL check and
 * Meltdown's ENGINEERING check alike; Stunned auto-fails HULL checks (Core p.78); a Bolster boon
 * rides the check and is spent. The goblin-scoped half (Fragile reaches HULL, not ENGINEERING) is
 * pinned beside the entry in `packs/core-rulebook/entries/frames/goblin-fragile.test.ts`.
 *
 * Dice: the d6 table pool first, then the check's d20, then one d6 per point of net
 * accuracy/difficulty. A d20 of 10 against the default save target 10 passes flat, so a
 * difficulty die of 6 is what flips it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, OVERCHARGE_COUNT_RESOURCE, type Combatant, type EncounterState, type SaveStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveOverheating, resolveStructureDamage, resolveDamageCascade } from "./tables";
import { resolveOvercharge } from "./overcharge";
import { refereeGmDamage } from "./referee/refereeGmDamage";
import type { RefereePlanEntry } from "./referee/types";
import { SEED_OVERLAY } from "./effects";
import { selfCheckContext } from "./selfCheck";

function mech(id: string, statuses: Combatant["statuses"] = [], cur: Partial<Combatant["current"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, weapons: [] },
    current: { hp: 10, heat: 0, structure: 2, stress: 2, resources: {}, ...cur },
    statuses,
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

const saveOf = (steps: readonly { op: string }[]): SaveStep => steps.find((s): s is SaveStep => s.op === "save")!;
const impaired: Combatant["statuses"] = [{ name: "Impaired", expiry: { kind: "until_removed" } }];

/** Every resolved step a referee plan applies, in order. */
const planSteps = (entries: readonly RefereePlanEntry[]) => entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));

describe("Direct Hit's HULL check folds the checker's modifiers", () => {
  test("Impaired rolls the HULL check at +1 Difficulty and the 6 flips a pass to destroyed", () => {
    const c = mech("A", impaired);
    const r = resolveStructureDamage({ combatant: c, marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 5, 10, 6]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(c), undefined) });
    const save = saveOf(r.steps);
    expect(save.against).toBe("hull");
    expect(save.accuracy).toBe(-6);
    expect(save.result).toBe("fail");
    expect(r.destroyed).toBe(true);
  });

  test("an unmodified mech with the same dice passes (the control)", () => {
    const c = mech("A");
    const r = resolveStructureDamage({ combatant: c, marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 5, 10]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(c), undefined) });
    expect(saveOf(r.steps).accuracy).toBe(0);
    expect(saveOf(r.steps).result).toBe("pass");
    expect(r.destroyed).toBe(false);
  });

  test("Stunned auto-fails the HULL check without drawing a d20", () => {
    const c = mech("A", [{ name: "Stunned", expiry: { kind: "until_removed" } }]);
    const r = resolveStructureDamage({ combatant: c, marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 5]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(c), undefined) });
    expect(saveOf(r.steps).autoFailed).toBe(true);
    expect(r.destroyed).toBe(true);
  });

  test("Bolster's +2 rides the HULL check and is consumed", () => {
    const c = mech("A", [{ name: "Bolster", expiry: { kind: "until_removed" } }]);
    const r = resolveStructureDamage({ combatant: c, marked: 2, remainingStructure: 2, dice: scriptedDiceSource([1, 5, 8, 1, 2]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(c), undefined) });
    expect(saveOf(r.steps).accuracy).toBe(2);
    expect(saveOf(r.steps).result).toBe("pass");
    expect(r.steps).toContainEqual(expect.objectContaining({ op: "status_remove", target: "A", status: "Bolster" }));
  });

  test("the damage cascade threads the context down to the row's check", () => {
    const c = mech("A", impaired, { hp: 1, structure: 3 });
    const r = resolveDamageCascade({ target: c, amount: 1, dice: scriptedDiceSource([1, 5, 10, 6]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(c), undefined) });
    expect(saveOf(r.steps).accuracy).toBe(-6);
    expect(r.destroyed).toBe(true);
  });

  test("the production damage path (GM damage → routeFinalDamage) reaches the check: an Impaired mech at 1 HP / 3 Structure is destroyed", () => {
    // 1 kinetic at 1 HP → 1 Structure marked (3 → 2) → Direct Hit row at 2 remaining → HULL check.
    const c = mech("A", impaired, { hp: 1, structure: 3 });
    const plan = refereeGmDamage(arena(c), { type: "request_gm_damage", target: "A", amount: 1, damageType: "kinetic" }, { actorId: "gm", dice: scriptedDiceSource([1, 5, 10, 6]), overlay: SEED_OVERLAY });
    if (plan.rejection || plan.needsDecision) throw new Error("expected an applied plan");
    const save = saveOf(planSteps(plan.entries));
    expect(save.against).toBe("hull");
    expect(save.accuracy).toBe(-6);
    expect(save.result).toBe("fail");
    expect(planSteps(plan.entries)).toContainEqual(expect.objectContaining({ op: "destroy", target: "A" }));
  });
});

describe("Meltdown's ENGINEERING check folds the checker's modifiers", () => {
  test("Impaired rolls the ENGINEERING check at +1 Difficulty", () => {
    const c = mech("A", impaired);
    const r = resolveOverheating({ combatant: c, marked: 2, remainingStress: 2, dice: scriptedDiceSource([1, 5, 10, 6, 3]), turnOrdinal: 0, selfCheck: selfCheckContext(arena(c), undefined) });
    const save = saveOf(r.steps);
    expect(save.against).toBe("engineering");
    expect(save.accuracy).toBe(-6);
    expect(save.result).toBe("fail");
  });

  test("the production Overcharge path reaches the check (Impaired flips a pass to a meltdown countdown)", () => {
    // Heat at cap, step 0 Overcharge → 1 heat → 1 stress (3 → 2, marked 2) → Meltdown row → ENGINEERING check.
    const c = mech("A", impaired, { heat: 6, stress: 3, resources: { [OVERCHARGE_COUNT_RESOURCE]: 0 } });
    const r = resolveOvercharge({ state: arena(c), intent: { type: "request_overcharge", actor: "A" }, dice: scriptedDiceSource([1, 5, 10, 6, 3]) });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const save = saveOf(r.steps);
    expect(save.accuracy).toBe(-6);
    expect(save.result).toBe("fail");
  });

  test("the production heat path (GM heat → routeFinalDamage's heat branch) reaches the check", () => {
    // Heat at cap, 1 heat → 1 stress (3 → 2, marked 2) → Meltdown row → ENGINEERING check.
    const c = mech("A", impaired, { heat: 6, stress: 3 });
    const plan = refereeGmDamage(arena(c), { type: "request_gm_damage", target: "A", amount: 1, damageType: "heat" }, { actorId: "gm", dice: scriptedDiceSource([1, 5, 10, 6, 3]), overlay: SEED_OVERLAY });
    if (plan.rejection || plan.needsDecision) throw new Error("expected an applied plan");
    const save = saveOf(planSteps(plan.entries));
    expect(save.against).toBe("engineering");
    expect(save.accuracy).toBe(-6);
    expect(save.result).toBe("fail");
  });
});
