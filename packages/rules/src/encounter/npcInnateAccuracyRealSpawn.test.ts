/**
 * Innate weapon Accuracy/Difficulty (`npc-features-fielded-roster` Phase 3.2, RAW Core p.281) —
 * proven at the `to_hit` seam a driven attack actually resolves through. `WeaponProfile.accuracy`
 * folds into `drawToHit`'s net accuracy alongside every other source (`toHit.ts`), is recorded
 * both in the `statusAccuracy.weapon` bucket and as its own `accuracyContributions` entry (the
 * same per-source list `accuracyContributionsRealSpawn.test.ts` proves for status/tag sources),
 * and draws its own accuracy d6 pool through the SAME `rollD20`/`roll` machinery every other
 * accuracy source does — never a separately-tallied number.
 *
 * The weapon profiles here are hand-built with the EXACT shape `freezeNpcWeapon` produces off the
 * real v3 fixture (`weaponProfile.test.ts`'s "innate weapon Accuracy" describe block proves that
 * freeze in isolation) — this file's job is the DOWNSTREAM seam, not re-proving the freeze.
 */
import { describe, expect, test } from "bun:test";
import { hexCell, applyEncounter, emptyEncounter, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig } from "./resolve";

const GM = "gm";
const EFFECTS: EffectsConfig = {};

const AMR: WeaponProfile = {
  id: "npcf_anti_materiel_rifle_sniper",
  name: "Anti-Materiel Rifle",
  damage: { count: 0, sides: 0, bonus: 10, type: "kinetic" },
  ap: true,
  overkill: false,
  reliable: 0,
  attackBonus: 2,
  accuracy: 2,
  instanceId: "npc:0",
};

const BOMBARD_CANNON: WeaponProfile = {
  id: "npcf_bombard_cannon_bombard",
  name: "Bombard Cannon",
  damage: { count: 0, sides: 0, bonus: 5, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  attackBonus: 2,
  accuracy: -1,
  instanceId: "npc:0",
};

const MECH_RIFLE: WeaponProfile = {
  id: "mw_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  instanceId: "0:0",
};

function npcAttacker(id: string, weapons: WeaponProfile[], pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    tier: 1,
    base: {
      maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, saveTarget: 8,
      maxStructure: 1, maxStress: 1, noCrits: true, allegiance: "npc", weapons,
    },
    current: { hp: 10, heat: 0, structure: 1, stress: 1 },
    statuses: [],
    pos,
  };
}

function mechAttacker(id: string, weapons: WeaponProfile[], pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", weapons },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function target(id: string, pos: Combatant["pos"], evasion = 5): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function fire(state: EncounterState, dice: number[]): ToHitStep {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: EFFECTS });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step in resolved steps");
  return step;
}

describe("innate weapon Accuracy — the AMR's +2 folds into net accuracy and is recorded", () => {
  test("statusAccuracy.weapon + a dedicated accuracyContributions entry, and draws EXACTLY its own 2 d6 accuracy pool", () => {
    const state = arena(npcAttacker("A", [AMR], hexCell(0, 0)), target("B", hexCell(0, 1), 5));
    // Exactly 3 scripted draws: the base d20, then the 2-die accuracy pool (the AMR's own +2 —
    // nothing else contributes here). Any more or fewer accuracy draws than 2 would either
    // under-run (throw "exhausted") or leave the total wrong — see the assertions below.
    const step = fire(state, [10, 3, 5]);
    expect(step.statusAccuracy?.weapon).toBe(2);
    expect(step.accuracyContributions).toContainEqual({ name: "npcf_anti_materiel_rifle_sniper", carrier: "A", side: "attacker", value: 2 });
    // Net accuracy pool kept the higher of the two scripted d6 (3, 5) → +5.
    expect(step.accuracy).toBe(5);
    expect(step.total).toBe(10 + 2 + 5); // d20 + attackBonus(2) + accuracyMod(5)
    expect(step.result).toBe("hit"); // 17 >= evasion 5, < 20 (no crit)
  });

  test("a THIRD scripted draw exactly satisfies the pool — an under-scripted (2-value) source throws, proving 2 draws are genuinely consumed, not 0 or 1", () => {
    const state = arena(npcAttacker("A", [AMR], hexCell(0, 0)), target("B", hexCell(0, 1), 5));
    expect(() => fire(state, [10, 3])).toThrow(/exhausted/);
  });
});

describe("innate weapon Difficulty — the Bombard Cannon's -1 nets negative accuracy", () => {
  test("statusAccuracy.weapon is negative, and the single extra d6 is SUBTRACTED (Difficulty, not Accuracy)", () => {
    const state = arena(npcAttacker("A", [BOMBARD_CANNON], hexCell(0, 0)), target("B", hexCell(0, 1), 1));
    // 1 extra d6 for |−1| = 1; the drawn value is negated (RAW Difficulty).
    const step = fire(state, [15, 4]);
    expect(step.statusAccuracy?.weapon).toBe(-1);
    expect(step.accuracyContributions).toContainEqual({ name: "npcf_bombard_cannon_bombard", carrier: "A", side: "attacker", value: -1 });
    expect(step.accuracy).toBe(-4);
    expect(step.total).toBe(15 + 2 - 4); // d20 + attackBonus(2) - accuracyMod(4)
  });
});

describe("a mech weapon carries no innate accuracy — untouched (control)", () => {
  test("statusAccuracy.weapon is omitted, and no accuracy die is drawn at all when nothing else contributes", () => {
    const state = arena(mechAttacker("A", [MECH_RIFLE], hexCell(0, 0)), target("B", hexCell(0, 1), 5));
    // No accuracy sources at all: exactly ONE draw (the base d20), then the 1d6 damage die on
    // a hit. A weapon-accuracy regression here would demand extra unscripted d6 draws and throw.
    const r = resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
      input: diceInputSource(scriptedDiceSource([10, 4])),
      actorId: "authority",
      effects: EFFECTS,
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
    if (!step) throw new Error("no to_hit step");
    expect(step.statusAccuracy?.weapon).toBeUndefined();
    expect(step.accuracy).toBe(0);
    expect(step.accuracyContributions).toBeUndefined();
  });
});
