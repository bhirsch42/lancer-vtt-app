/**
 * Resolve-integration tests for the three attack-resolution
 * primitives that need the FULL `resolve` path (not a bare `interpretEffect`/`evaluatePredicate`
 * unit): `natural_20` (a post-roll predicate fact), `maximize_damage_roll` (a post-roll
 * attacker-side modifier fold), and `override_attack_damage_type` (a pre-roll attacker-side
 * modifier fold). Mirrors `resolveEffects.test.ts`/`resolve.onMiss.test.ts`'s fixture shape.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile, type DamageStep } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const damageStep = (steps: readonly { op: string }[]): DamageStep => steps.find((s) => s.op === "damage") as DamageStep;

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

// ── `maximize_damage_roll` (t_brutal:1: "…you deal the maximum possible damage") ──

describe("maximize — a damage-roll replacement gated on a natural-20 crit maximizes the damage roll", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_brutal", name: "Test Rifle", damage: { count: 3, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const BRUTAL_STATUS: OverlayEntry = {
    id: "Test Brutal",
    effects: [{ kind: "replacement", name: "Test Predator", on: "roll", roll: "damage", match: { family: "attack", natural20: true, crit: true }, instead: { op: "maximize" } }],
  };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [BRUTAL_STATUS.id]: BRUTAL_STATUS } };

  test("a natural 20 that crits maximizes every damage die (3d6 → [6,6,6], final 18)", () => {
    const a = mech("A", {}, [WEAPON]);
    a.statuses = [{ name: BRUTAL_STATUS.id, expiry: { kind: "until_removed" } }];
    const s = arena(a, mech("B", { evasion: 5, armor: 0 }));
    // d20=20 → total 22 >= 5 evasion, hit; total >= 20 → crit. No damage dice drawn from the
    // scripted source at all — `maximize` short-circuits `rollInstanceDice` before any `dice.roll`.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([20])), actorId: "atk", effects: EFFECTS }));
    const dmg = damageStep(r.steps);
    expect(dmg.dice).toEqual([6, 6, 6]);
    expect(dmg.preMitigation).toBe(18);
    expect(dmg.final).toBe(18);
  });

  test("a crit that is NOT a natural 20 (total >= 20 via attackBonus) does NOT maximize — the ordinary roll applies", () => {
    const a = mech("A", {}, [WEAPON]);
    a.statuses = [{ name: BRUTAL_STATUS.id, expiry: { kind: "until_removed" } }];
    const s = arena(a, mech("B", { evasion: 5, armor: 0 }));
    // d20=19 (NOT natural 20) → total 21 >= 5, hit; total >= 20 → still a crit. Crit doubles the
    // pool (3*2=6 draws), keeping the highest 3 — scripted dice: [19, then 6 damage draws].
    const r = resolved(
      resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([19, 1, 2, 3, 4, 5, 6])), actorId: "atk", effects: EFFECTS }),
    );
    const dmg = damageStep(r.steps);
    // The ordinary crit path (keep-highest-3 of a 6-draw pool) — NOT [6,6,6].
    expect(dmg.dice).not.toEqual([6, 6, 6]);
    expect(dmg.dice.sort()).toEqual([4, 5, 6]);
  });

  test("no Brutal status carried at all — an ordinary natural-20 crit rolls normally, not maximized", () => {
    const s = arena(mech("A", {}, [WEAPON]), mech("B", { evasion: 5, armor: 0 }));
    const r = resolved(
      resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([20, 1, 2, 3, 4, 5, 6])), actorId: "atk", effects: EFFECTS }),
    );
    const dmg = damageStep(r.steps);
    expect(dmg.dice).not.toEqual([6, 6, 6]);
  });
});

// ── `override_attack_damage_type` (t_walking_armory:1's ammo rounds) ──────────────

describe("override_attack_damage_type — an attacker-side modifier overrides the resolved damage type outright", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_armory", name: "Test Cannon", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0 };
  const MAG_STATUS: OverlayEntry = {
    id: "Test MAG Round",
    effects: [{ kind: "modifier", mod: { overrideDamageType: "kinetic" } }],
  };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [MAG_STATUS.id]: MAG_STATUS } };

  test("overrides the weapon's own frozen damage type (explosive → kinetic)", () => {
    const a = mech("A", {}, [WEAPON]);
    a.statuses = [{ name: MAG_STATUS.id, expiry: { kind: "until_removed" } }];
    const s = arena(a, mech("B", { evasion: 0 }));
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS }));
    expect(damageStep(r.steps).dtype).toBe("kinetic");
  });

  test("without the override, the weapon's own frozen type applies unchanged (control)", () => {
    const s = arena(mech("A", {}, [WEAPON]), mech("B", { evasion: 0 }));
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS }));
    expect(damageStep(r.steps).dtype).toBe("explosive");
  });

  test("overrides a `variable`-type weapon's own choose-prompt outright — no needs_decision round-trip", () => {
    const variableWeapon: WeaponProfile = { id: "mw_test_variable_armory", name: "Test Variable", damage: { count: 1, sides: 6, bonus: 0, type: "variable" }, ap: false, overkill: false, reliable: 0 };
    const a = mech("A", {}, [variableWeapon]);
    a.statuses = [{ name: MAG_STATUS.id, expiry: { kind: "until_removed" } }];
    const s = arena(a, mech("B", { evasion: 0 }));
    const r = resolve({
      state: s,
      intent: ATTACK(variableWeapon.id),
      input: diceInputSource(scriptedDiceSource([15, 3])),
      actorId: "atk",
      effects: { ...EFFECTS, interactive: true },
    });
    expect(r.kind).toBe("resolved"); // NOT "needs_decision" — the override preempts the variable-type prompt.
    expect(damageStep(resolved(r).steps).dtype).toBe("kinetic");
  });
});

// ── `natural20` reaching a `triggered` clause's own `match` (via the attack-family event) ──

describe("natural20 match field reaches an on_hit triggered clause", () => {
  const WEAPON_ENTRY: OverlayEntry = {
    id: "mw_test_nat20_trigger",
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true, natural20: true }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const WEAPON: WeaponProfile = { id: WEAPON_ENTRY.id, name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [WEAPON_ENTRY.id]: WEAPON_ENTRY } };

  test("fires when the to-hit roll is a natural 20", () => {
    const s = arena(mech("A", {}, [WEAPON]), mech("B", { evasion: 5 }));
    // d20=20 with attackBonus 2 → total 22, both a hit AND a crit — a crit doubles the 1d6
    // damage pool (keep-highest-1 of 2 draws), so two damage dice must be scripted.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([20, 3, 4])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((x) => x.op === "status_add")).toBe(true);
  });

  test("does NOT fire on an ordinary (non-natural-20) hit", () => {
    const s = arena(mech("A", {}, [WEAPON]), mech("B", { evasion: 0 }));
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
  });
});
