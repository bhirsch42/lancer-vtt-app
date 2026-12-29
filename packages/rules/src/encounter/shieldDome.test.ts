/**
 * The shield dome (`AreaEffect.grants: "outside_attack_difficulty"`, `ll1-granted-reactions` 7.1):
 * the ENCLAVE-Pattern Support Shield's "any ranged or melee attacks made against characters within
 * the affected area from outside the dome receive +1 Difficulty". Read live, like cover, by the
 * attack modifier fold, so the resolve and the forecast agree; the `in_area` predicate reads the
 * same membership. The entry's own golden is `enclave-pattern-support-shield.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  areaContributions,
  emptyEncounter,
  outsideAttackDifficultyAreas,
  squareCell,
  worldFor,
  type AreaEffect,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { forecastAttack } from "./attackForecast";
import { evaluatePredicate, type Predicate } from "./effects";
import { predicateContextFrom } from "./effects/interpret";
import { SHIELD_DOME } from "./resolve/attackModifiers";
import { diceInputSource, resolve, type Resolved } from "./resolve";

const GM = "gm";

const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }],
};

const BLADE: WeaponProfile = { ...RIFLE, id: "w_blade", name: "Blade", range: [{ kind: "threat", val: 1 }] };

function placed(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE, BLADE], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A Burst-3 dome at (5,0) sourced by S, or a smoke cloud with `grants: "soft_cover"`. */
function area(grants: AreaEffect["grants"], over: Partial<AreaEffect> = {}): AreaEffect {
  return { id: `S:area:${grants}`, origin: squareCell(5, 0), shape: "disk", size: 3, grants, source: "S", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 1, ...over };
}

/** S sits off the firing line; A and B as given; then the areas. */
function scene(a: Cell, b: Cell, areas: AreaEffect[] = [area("outside_attack_difficulty")]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [placed("S", squareCell(5, 3)), placed("A", a), placed("B", b)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  const steps = areas.map((x) => ({ op: "area_add" as const, area: x }));
  return steps.length === 0 ? s : unwrap(applyEncounter(s, { type: "apply_resolved", actorId: GM, steps })).state;
}

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon, accuracy: 0, ...over });

function toHit(state: EncounterState, intent: RequestAttack, dice: number[]): ToHitStep {
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)) });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const step = (r as Resolved).steps.find((x): x is ToHitStep => x.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

const DOME_TERM = { name: SHIELD_DOME, carrier: "S", side: "target" as const, value: -1 };

describe("shield dome: +1 Difficulty to a ranged or melee attack on a target inside, from outside", () => {
  test("outside attacker, target inside: one Difficulty d6, recorded target-side and carried by the dome's source; it is not cover", () => {
    // A(0,0) is 5 from the dome's centre, B(6,0) is 1. d20 12 − d6 5 = 7 < Evasion 8: the dome alone flips the hit.
    const step = toHit(scene(squareCell(0, 0), squareCell(6, 0)), ATTACK("w_rifle"), [12, 5]);
    expect(step.statusAccuracy?.target).toBe(-1);
    expect(step.accuracyContributions).toEqual([DOME_TERM]);
    expect(step.cover).toBeUndefined();
    expect(step.result).toBe("miss");
  });

  test("the same shot with no dome hits, with no Difficulty drawn", () => {
    const step = toHit(scene(squareCell(0, 0), squareCell(6, 0), []), ATTACK("w_rifle"), [12, 4]);
    expect(step.statusAccuracy?.target).toBe(0);
    expect(step.accuracyContributions).toBeUndefined();
    expect(step.result).toBe("hit");
  });

  test("an attacker inside the dome gets no Difficulty, and neither does one only partly inside", () => {
    expect(toHit(scene(squareCell(3, 0), squareCell(6, 0)), ATTACK("w_rifle"), [12, 4]).accuracyContributions).toBeUndefined();
    // A Size-2 attacker anchored at (1,0) covers x 1..2; x 2 is 3 from the centre, so it is partly inside.
    let s = scene(squareCell(1, 0), squareCell(6, 0));
    s = { ...s, combatants: { ...s.combatants, A: { ...s.combatants.A!, base: { ...s.combatants.A!.base, size: 2 } } } };
    expect(toHit(s, ATTACK("w_rifle"), [12, 4]).accuracyContributions).toBeUndefined();
  });

  test("a target outside the dome gets no Difficulty", () => {
    expect(toHit(scene(squareCell(0, 0), squareCell(9, 0)), ATTACK("w_rifle"), [12, 4]).accuracyContributions).toBeUndefined();
  });

  test("a melee attack from outside takes it; a tech attack does not", () => {
    // A(9,0) is 4 from the centre, B(8,0) is 3: adjacent, across the dome's edge.
    expect(toHit(scene(squareCell(9, 0), squareCell(8, 0)), ATTACK("w_blade"), [12, 5]).accuracyContributions).toEqual([DOME_TERM]);
    expect(toHit(scene(squareCell(0, 0), squareCell(6, 0)), ATTACK("w_rifle", { tech: true }), [12, 4]).accuracyContributions).toBeUndefined();
  });

  test("a smoke cloud gives cover and no dome term; a dome gives no cover cells", () => {
    const smoke = toHit(scene(squareCell(0, 0), squareCell(6, 0), [area("soft_cover")]), ATTACK("w_rifle"), [12, 5]);
    expect(smoke.cover).toBe("soft");
    expect(smoke.accuracyContributions).toBeUndefined();
    const s = scene(squareCell(0, 0), squareCell(6, 0));
    expect(areaContributions(worldFor(s), s.areaEffects ?? {}).softCoverCells.size).toBe(0);
  });

  test("two domes holding the target each add +1 Difficulty", () => {
    const second = area("outside_attack_difficulty", { id: "T:area:6,0", origin: squareCell(6, 0), size: 1, source: "T" });
    const step = toHit(scene(squareCell(0, 0), squareCell(6, 0), [area("outside_attack_difficulty"), second]), ATTACK("w_rifle"), [12, 5, 1]);
    expect(step.statusAccuracy?.target).toBe(-2);
  });

  test("the forecast carries the same term", () => {
    const f = forecastAttack(scene(squareCell(0, 0), squareCell(6, 0)), { attackerId: "A", targetId: "B", weapon: "w_rifle" });
    if ("illegal" in f) throw new Error(f.illegal);
    expect(f.contributions).toContainEqual({ ...DOME_TERM, kind: "modifier" });
    expect(f.net).toBe(-1);
  });

  test("outsideAttackDifficultyAreas is per area: target held, attacker not", () => {
    const s = scene(squareCell(0, 0), squareCell(6, 0));
    const world = worldFor(s);
    const fp = (c: Cell) => [c];
    expect(outsideAttackDifficultyAreas(world, s.areaEffects ?? {}, { attacker: fp(squareCell(0, 0)), target: fp(squareCell(6, 0)) })).toHaveLength(1);
    expect(outsideAttackDifficultyAreas(world, s.areaEffects ?? {}, { attacker: fp(squareCell(4, 0)), target: fp(squareCell(6, 0)) })).toHaveLength(0);
  });
});

describe("in_area: who is inside an area the source made", () => {
  const evaluate = (pred: Predicate, state: EncounterState) =>
    evaluatePredicate(pred, predicateContextFrom({ state, actors: { self: "S", target: "B" }, dice: scriptedDiceSource([]) }));

  test("reads the source, the grant and the live footprint", () => {
    const inside = scene(squareCell(0, 0), squareCell(6, 0));
    expect(evaluate({ op: "in_area", who: "target", source: "self" }, inside)).toBe(true);
    expect(evaluate({ op: "in_area", who: "target", source: "self", grants: "outside_attack_difficulty" }, inside)).toBe(true);
    expect(evaluate({ op: "in_area", who: "target", source: "self", grants: "soft_cover" }, inside)).toBe(false);
    // Another carrier's dome is not hers.
    expect(evaluate({ op: "in_area", who: "target", source: "self" }, scene(squareCell(0, 0), squareCell(6, 0), [area("outside_attack_difficulty", { source: "A" })]))).toBe(false);
    // B steps out.
    expect(evaluate({ op: "in_area", who: "target", source: "self" }, scene(squareCell(0, 0), squareCell(9, 0)))).toBe(false);
    // No area at all.
    expect(evaluate({ op: "in_area", who: "target", source: "self" }, scene(squareCell(0, 0), squareCell(6, 0), []))).toBe(false);
  });
});
