/**
 * Entry test — `t_executioner:2` (Executioner rank [rules text omitted]
 *  a critical hit with a Heavy or Superheavy melee weapon, you deal 3 Kinetic
 * damage to all characters and objects of your choice within Threat, other than the one you just
 * attacked."
 *
 * With the REAL carrier (the talent in `base.pilotEffectIds`, the vector `verifyEntryCarrier`
 * checks): the first Heavy/Superheavy melee CRIT of a round deals 3 Kinetic to every hostile
 * character within the critting weapon's Threat except the target just attacked, spares allies,
 * and spends the 1/round cap once; the objects half reaches the GM as an advisory. The wrong
 * carriers each fail: a hostile beyond Threat, an ally inside it, the attacked target itself, a
 * non-crit hit, a Main-mount crit, a ranged crit, a miss, a second crit in the round, and the
 * entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, resourceCapKey, type Cell, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type EffectsConfig, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_executioner:2";
const CAP_KEY = resourceCapKey(ENTITY_ID);
const GM = "gm";
/** The advisory's stable prefix — the test matches on this, never on the full sentence. */
const ADVISORY_PREFIX = "WIDE ARC CLEAVE";

const HEAVY_BLADE: WeaponProfile = { id: "mw_heavy_blade", name: "Heavy Blade", type: "Melee", mount: "Heavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
const SUPERHEAVY_DRILL: WeaponProfile = { id: "mw_superheavy_drill", name: "Superheavy Drill", type: "Melee", mount: "Superheavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
const MAIN_BLADE: WeaponProfile = { id: "mw_main_blade", name: "Main Blade", type: "Melee", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
const HEAVY_RIFLE: WeaponProfile = { id: "mw_heavy_rifle", name: "Heavy Rifle", type: "Rifle", mount: "Heavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

/** The talent carrier — carries Executioner 2 WHERE A TALENT REALLY LIVES: `base.pilotEffectIds`. */
function attacker(id: string, weapons: WeaponProfile[], opts: { resources?: Record<string, number>; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, pilotEffectIds: opts.pilotEffectIds ?? [ENTITY_ID] },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
    pos: sq(0, 0),
  };
}

function target(id: string, pos: Cell, over: Partial<Combatant["base"]> = {}): Combatant {
  return { id, kind: "mech", name: id, base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], ...over }, current: { hp: 20, heat: 0 }, statuses: [], pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: Resolved | { kind: string }): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r as Resolved;
}

const toHitOf = (r: Resolved): ToHitStep => r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
const advisoriesOf = (r: Resolved): string[] => r.warnings.filter((w) => w.startsWith(ADVISORY_PREFIX));

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon, accuracy: 0, ...over });

/** A Threat-2 Heavy melee weapon: a hostile two spaces out is in its Threat, not the Heavy Blade's. */
const HEAVY_SWORD: WeaponProfile = { id: "mw_heavy_sword", name: "Heavy Sword", type: "Melee", mount: "Heavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 2 }], ap: false, overkill: false, reliable: 0 };

function ally(id: string, pos: Cell): Combatant {
  return { ...target(id, pos), base: { ...target(id, pos).base, allegiance: "pc" } };
}

/**
 * The standing fixture: A (the Executioner, at 0,0) attacks B (adjacent, 1,0). C is a hostile
 * inside Threat 1 (0,1), FAR a hostile two spaces out (0,2), and D an ally inside Threat 1 (-1,0).
 */
function fixture(weapon: WeaponProfile, opts: { resources?: Record<string, number>; pilotEffectIds?: string[]; targetOver?: Partial<Combatant["base"]> } = {}): EncounterState {
  return arena(attacker("A", [weapon], opts), target("B", sq(1, 0), opts.targetOver), target("C", sq(0, 1)), target("FAR", sq(0, 2)), ally("D", sq(-1, 0)));
}

/** A natural 20 (+2 attack bonus = 22 ≥ 20 → crit), then the weapon's crit-doubled 1d6 (5, 3). */
const CRIT_DICE = [20, 5, 3];
/** 15 + 2 = 17: a hit, not a crit; one 1d6 damage draw. */
const HIT_DICE = [15, 4];
/** 2 + 2 = 4 against evasion 30: a miss; the damage die still pre-rolls. */
const MISS_DICE = [2, 4];

/** The HP each combatant loses to the resolution's steps, applied the way the referee applies them. */
function hpLoss(state: EncounterState, r: Resolved): Record<string, number> {
  const after = unwrap(applyEncounter(state, { ...r.command, steps: [...r.command.steps, ...(r.resourceCapConsumeSteps ?? [])] })).state;
  return Object.fromEntries(Object.keys(state.combatants).map((id) => [id, state.combatants[id]!.current.hp - after.combatants[id]!.current.hp]));
}

describe("t_executioner:2 — Wide Arc Cleave: the first Heavy/Superheavy melee crit each round deals 3 Kinetic to every other hostile in Threat", () => {
  const shipped = loadEntry(ENTITY_ID);
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } };
  const crit = ({ state, weapon, effects = EFFECTS, over = {} }: { state: EncounterState; weapon: WeaponProfile; effects?: EffectsConfig; over?: Partial<RequestAttack> }) =>
    resolved(resolve({ state, intent: ATTACK(weapon.id, over), input: diceInputSource(scriptedDiceSource(CRIT_DICE)), actorId: "A", effects }));

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it as a talent", () => {
    expect(verifyEntryCarrier({ state: fixture(HEAVY_BLADE), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  test("POSITIVE — a Heavy melee CRIT deals 3 to the hostile in Threat 1 and nothing to the attacked target beyond the weapon, the ally, or the hostile two spaces out", () => {
    const state = fixture(HEAVY_BLADE);
    const r = crit({ state, weapon: HEAVY_BLADE });
    expect(toHitOf(r).result).toBe("crit");
    // B takes only the weapon's crit (max of 5, 3 = 5); C takes the cleave; D (ally) and FAR (beyond Threat 1) take nothing.
    expect(hpLoss(state, r)).toEqual({ A: 0, B: 5, C: 3, FAR: 0, D: 0 });
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
    expect(advisoriesOf(r)).toHaveLength(1);
    expect(advisoriesOf(r)[0]).toContain("OBJECTS");
  });

  test("ARMOR — the cleave is its own source, so the caught hostile's Armor reduces it: C with Armor 1 takes 2", () => {
    const state = arena(attacker("A", [HEAVY_BLADE]), target("B", sq(1, 0)), target("C", sq(0, 1), { armor: 1 }));
    expect(hpLoss(state, crit({ state, weapon: HEAVY_BLADE })).C).toBe(2);
  });

  test("THREAT — the same crit with a Threat-2 weapon reaches the hostile two spaces out", () => {
    const state = fixture(HEAVY_SWORD);
    expect(hpLoss(state, crit({ state, weapon: HEAVY_SWORD }))).toEqual({ A: 0, B: 5, C: 3, FAR: 3, D: 0 });
  });

  test("POSITIVE — a SUPERHEAVY melee crit qualifies too (the mount any-of)", () => {
    const state = fixture(SUPERHEAVY_DRILL);
    expect(hpLoss(state, crit({ state, weapon: SUPERHEAVY_DRILL }))).toEqual({ A: 0, B: 5, C: 3, FAR: 0, D: 0 });
  });

  test("NEGATIVE — a Heavy melee HIT that is NOT a crit: no cleave, no spend", () => {
    const state = fixture(HEAVY_BLADE);
    const r = resolved(resolve({ state, intent: ATTACK(HEAVY_BLADE.id), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "A", effects: EFFECTS }));
    expect(toHitOf(r).result).toBe("hit");
    expect(hpLoss(state, r)).toEqual({ A: 0, B: 4, C: 0, FAR: 0, D: 0 });
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("NEGATIVE — a MAIN-mount melee crit: nothing (RAW: Heavy/Superheavy only)", () => {
    const state = fixture(MAIN_BLADE);
    const r = crit({ state, weapon: MAIN_BLADE });
    expect(toHitOf(r).result).toBe("crit");
    expect(hpLoss(state, r).C).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("NEGATIVE — a Heavy RANGED crit: nothing (RAW: melee only)", () => {
    const state = fixture(HEAVY_RIFLE);
    const r = crit({ state, weapon: HEAVY_RIFLE });
    expect(toHitOf(r).result).toBe("crit");
    expect(hpLoss(state, r).C).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("NEGATIVE — a MISS: nothing", () => {
    const state = fixture(HEAVY_BLADE, { targetOver: { evasion: 30 } });
    const r = resolved(resolve({ state, intent: ATTACK(HEAVY_BLADE.id), input: diceInputSource(scriptedDiceSource(MISS_DICE)), actorId: "A", effects: EFFECTS }));
    expect(toHitOf(r).result).toBe("miss");
    expect(hpLoss(state, r).C).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("1/ROUND — after the first crit's command is folded, a SECOND Heavy-melee crit in the same round (at C) cleaves nobody", () => {
    let state = fixture(HEAVY_BLADE);
    const first = crit({ state, weapon: HEAVY_BLADE });
    // Persist the way the referee does (`refereeIntent.ts`): `resourceCapConsumeSteps` rides beside `first.command`.
    state = unwrap(applyEncounter(state, { ...first.command, steps: [...first.command.steps, ...(first.resourceCapConsumeSteps ?? [])] })).state;
    expect(state.combatants.A!.current.resources?.[CAP_KEY]).toBe(1);
    const second = crit({ state, weapon: HEAVY_BLADE, effects: EFFECTS, over: { target: { kind: "unit", id: "C" } } });
    expect(toHitOf(second).result).toBe("crit");
    expect(hpLoss(state, second)).toEqual({ A: 0, B: 0, C: 5, FAR: 0, D: 0 });
    expect(second.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap resets next round: with the counter back at 0 (mirroring the fired round_start sweep) the cleave fires again", () => {
    const state = fixture(HEAVY_BLADE, { resources: { [CAP_KEY]: 0 } });
    const r = crit({ state, weapon: HEAVY_BLADE });
    expect(hpLoss(state, r).C).toBe(3);
    expect(r.resourceCapConsumeSteps).toHaveLength(1);
  });

  test("CONTROL — the same crit with the entity OUT of the overlay: only the weapon's own damage", () => {
    const state = fixture(HEAVY_BLADE);
    const r = crit({ state, weapon: HEAVY_BLADE, effects: { overlay: { ...SEED_OVERLAY } } });
    expect(hpLoss(state, r)).toEqual({ A: 0, B: 5, C: 0, FAR: 0, D: 0 });
    expect(advisoriesOf(r)).toHaveLength(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});
