/**
 * Overshield helper tests (RAW Core p.105): the keep-highest
 * grant (`grantOvershieldStep` — "The user only retains the highest value of
 * OVERSHIELD applied — it does not stack") and the absorb (`absorbIntoOvershield`).
 * The resolve-pipeline integration (absorb-before-HP, burn/heat split, undo, the AoE
 * running-value proof that no batch spends a shield twice) lives in `resolve.overshield.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { OVERSHIELD_RESOURCE, type Combatant } from "@lancer-vtt/domain";
import { grantOvershieldStep, absorbIntoOvershield, overshieldValue } from "./overshield";

function unit(id: string, resources?: Record<string, number>): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
  };
}

describe("grantOvershieldStep — keep-highest at emit time (decision 12)", () => {
  test("a first grant onto an absent resource emits resource_set overshield = value, prev 0", () => {
    const step = grantOvershieldStep({ combatant: unit("B"), value: 5 });
    expect(step).toEqual({ op: "resource_set", target: "B", key: OVERSHIELD_RESOURCE, val: 5, prev: 0 });
  });

  test("a LOWER grant onto an existing shield is a no-op (null) — Overshield does not stack", () => {
    const step = grantOvershieldStep({ combatant: unit("B", { [OVERSHIELD_RESOURCE]: 5 }), value: 3 });
    expect(step).toBeNull();
  });

  test("an EQUAL grant is a no-op too (max(5,5) changes nothing)", () => {
    const step = grantOvershieldStep({ combatant: unit("B", { [OVERSHIELD_RESOURCE]: 5 }), value: 5 });
    expect(step).toBeNull();
  });

  test("a HIGHER grant replaces (max(5,7) = 7), prev capturing the old shield for the inverse", () => {
    const step = grantOvershieldStep({ combatant: unit("B", { [OVERSHIELD_RESOURCE]: 5 }), value: 7 });
    expect(step).toEqual({ op: "resource_set", target: "B", key: OVERSHIELD_RESOURCE, val: 7, prev: 5 });
  });

  test("a non-positive grant emits nothing (never writes an overshield:0 residue)", () => {
    expect(grantOvershieldStep({ combatant: unit("B"), value: 0 })).toBeNull();
    expect(grantOvershieldStep({ combatant: unit("B"), value: -2 })).toBeNull();
  });

  test("overshieldValue reads absence as 0 (the common resource convention — never Loading's ?? 1)", () => {
    expect(overshieldValue(unit("B"))).toBe(0);
    expect(overshieldValue(unit("B", { [OVERSHIELD_RESOURCE]: 4 }))).toBe(4);
  });
});

describe("absorbIntoOvershield", () => {
  test("absorbs min(shield, amount) as an effective resource_delta, remainder falls through", () => {
    const b = unit("B", { [OVERSHIELD_RESOURCE]: 5 });
    const r = absorbIntoOvershield({ target: b, amount: 8 });
    expect(r.absorbed).toBe(5);
    expect(r.remaining).toBe(3);
    expect(r.steps).toEqual([{ op: "resource_delta", target: "B", key: OVERSHIELD_RESOURCE, delta: -5 }]);
  });

  test("a fully-absorbed hit leaves remaining 0 and drains only the amount (delta is EFFECTIVE)", () => {
    const b = unit("B", { [OVERSHIELD_RESOURCE]: 5 });
    const r = absorbIntoOvershield({ target: b, amount: 3 });
    expect(r.absorbed).toBe(3);
    expect(r.remaining).toBe(0);
    expect(r.steps[0]!.delta).toBe(-3);
  });

  test("no shield → no steps, the full amount falls through", () => {
    const r = absorbIntoOvershield({ target: unit("B"), amount: 4 });
    expect(r.steps).toEqual([]);
    expect(r.absorbed).toBe(0);
    expect(r.remaining).toBe(4);
  });

  test("zero damage → no steps, nothing drained", () => {
    const b = unit("B", { [OVERSHIELD_RESOURCE]: 5 });
    const r = absorbIntoOvershield({ target: b, amount: 0 });
    expect(r.steps).toEqual([]);
    expect(r.remaining).toBe(0);
  });
});
