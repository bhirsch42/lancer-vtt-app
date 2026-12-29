import { describe, expect, test } from "bun:test";
import { featureIdNamed, featuresRevealedBy, isRevealedFeature, reactionSpendsIn, withFeatureReveals } from "./featureReveal";
import { emptyEncounter } from "./migrate";
import type { DamageStep, ResolvedStep, ToHitStep } from "./steps";
import type { Combatant, EncounterState } from "./types";
import type { EncounterCommand } from "./commands";
import type { FeaturesRevealedStep } from "./steps";

const RIFLE = "npcf_heavy_assault_rifle_assault";
const KNIFE = "npcf_combat_knife_assault";
const HUNKER = "npcf_hunker_down_assault";
const SMOKE = "npcf_smoke_assault";

function weapon(id: string, name: string) {
  return { id, name, damage: { count: 0, sides: 6, bonus: 6, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0 };
}

function assault(id: string, extra: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "npc",
    name: "Assault",
    base: {
      maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2,
      allegiance: "npc",
      weapons: [{ ...weapon(RIFLE, "Heavy Assault Rifle"), profiles: [weapon(`${RIFLE}_burst`, "Heavy Assault Rifle (Burst)")] }, weapon(KNIFE, "Combat Knife")],
      equippedSystems: [{ id: SMOKE, instanceId: "system:0", name: "Smoke Grenade" }],
      npcFeatures: [
        { id: HUNKER, name: "Hunker Down", type: "Reaction" },
        { id: SMOKE, name: "Smoke Grenade", type: "System", instanceId: "system:0" },
      ],
      npcFeatureEffectIds: [HUNKER],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    ...extra,
  };
}

function pc(id: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [weapon("mw_rifle", "Heavy Assault Rifle")] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function state(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena");
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])) };
}

const toHit = (attacker: string, target: string, contributions: ToHitStep["accuracyContributions"] = []): ToHitStep => ({
  op: "to_hit", attacker, target, d20: 12, accuracy: 0, statusAccuracy: { intent: 0, attacker: 0, target: 0, weapon: 0 },
  accuracyContributions: contributions, bonus: 2, total: 14, vs: "evasion", defense: 8, result: "hit",
});
const damage = (target: string, source: DamageStep["source"]): DamageStep => ({
  op: "damage", dtype: "kinetic", dice: [], bonus: 6, preMitigation: 6, ap: false, armor: 0, resisted: false, final: 6, crit: false, target, source,
});

describe("featureIdNamed — a recorded name back to the feature id it names", () => {
  const c = assault("a1");
  test("a weapon by id, display name, or an alternate profile's id or name", () => {
    for (const n of [RIFLE, "Heavy Assault Rifle", `${RIFLE}_burst`, "Heavy Assault Rifle (Burst)"]) expect(featureIdNamed(c, n)).toBe(RIFLE);
  });
  test("a system or display feature by id or name, an effect id as itself", () => {
    expect(featureIdNamed(c, "Smoke Grenade")).toBe(SMOKE);
    expect(featureIdNamed(c, "Hunker Down")).toBe(HUNKER);
    expect(featureIdNamed(c, HUNKER)).toBe(HUNKER);
  });
  test("a name the unit does not carry is undefined (a core reaction key, another unit's weapon)", () => {
    expect(featureIdNamed(c, "brace")).toBeUndefined();
    expect(featureIdNamed(c, "mw_rifle")).toBeUndefined();
  });
});

describe("featuresRevealedBy (decisions/0207)", () => {
  test("a class-tier Assault's shot reveals the weapon it fired, through about and the damage source", () => {
    const s = state(assault("a1"), pc("p1"));
    const steps: ResolvedStep[] = [toHit("a1", "p1"), damage("p1", { kind: "weapon", name: "Heavy Assault Rifle", id: RIFLE }), { op: "hp_delta", target: "p1", delta: -6 }];
    expect(featuresRevealedBy({ steps, about: { actor: "a1", action: "skirmish", weapon: { name: "Heavy Assault Rifle", id: RIFLE } } }, s)).toEqual([
      { op: "features_revealed", target: "a1", ids: [RIFLE], prev: undefined },
    ]);
  });

  test("an alternate profile reveals its parent weapon", () => {
    const s = state(assault("a1"), pc("p1"));
    const steps = [toHit("a1", "p1"), damage("p1", { kind: "weapon", name: "Heavy Assault Rifle (Burst)", id: `${RIFLE}_burst` })];
    expect(featuresRevealedBy({ steps }, s)[0]?.ids).toEqual([RIFLE]);
  });

  test("a PC's identically named weapon reveals nothing: the carrier is the PC", () => {
    const s = state(assault("a1"), pc("p1"));
    const steps = [toHit("p1", "a1"), damage("a1", { kind: "weapon", name: "Heavy Assault Rifle", id: "mw_rifle" })];
    expect(featuresRevealedBy({ steps, about: { actor: "p1", weapon: { name: "Heavy Assault Rifle", id: "mw_rifle" } } }, s)).toEqual([]);
  });

  test("a reaction spend reveals the reactor's feature, whether keyed by id or by display name", () => {
    const s = state(assault("a1"), assault("a2"), pc("p1"));
    const out = featuresRevealedBy({ steps: [toHit("p1", "a1")], spends: [{ combatantId: "a1", name: HUNKER }, { combatantId: "a2", name: "Hunker Down" }, { combatantId: "a1", name: "brace" }] }, s);
    expect(out).toEqual([
      { op: "features_revealed", target: "a1", ids: [HUNKER], prev: undefined },
      { op: "features_revealed", target: "a2", ids: [HUNKER], prev: undefined },
    ]);
  });

  test("an activated system, a carried contribution, and a discharge key each reveal for their own carrier", () => {
    const s = state(assault("a1"), assault("a2"), pc("p1"));
    const steps: ResolvedStep[] = [
      toHit("p1", "a1", [{ name: KNIFE, carrier: "a2", side: "target", value: 1 }]),
      { op: "discharge_set", target: "a1", key: `${SMOKE}:0`, discharged: true },
    ];
    const out = featuresRevealedBy({ steps, about: { actor: "a1", action: `${SMOKE}:0`, item: { name: "Smoke Grenade", id: SMOKE } } }, s);
    expect(out).toEqual([
      { op: "features_revealed", target: "a1", ids: [SMOKE], prev: undefined },
      { op: "features_revealed", target: "a2", ids: [KNIFE], prev: undefined },
    ]);
  });

  test("a replacement that waived a cost reveals its feature for its own carrier (resolution-events 2.5)", () => {
    const s = state(assault("a1"), pc("p1"));
    const steps: ResolvedStep[] = [toHit("a1", "p1"), { op: "cost_waived", target: "a1", key: SMOKE, amount: 1, by: { carrier: "a1", id: SMOKE, name: "Efficiency" } }];
    expect(featuresRevealedBy({ steps }, s)).toEqual([{ op: "features_revealed", target: "a1", ids: [SMOKE], prev: undefined }]);
  });

  test("an already-revealed feature adds nothing; a new one appends to the prior set", () => {
    const s = state(assault("a1", { revealedFeatureIds: [RIFLE] }), pc("p1"));
    const shot = [toHit("a1", "p1"), damage("p1", { kind: "weapon", name: "Heavy Assault Rifle", id: RIFLE })];
    expect(featuresRevealedBy({ steps: shot }, s)).toEqual([]);
    const stab = [toHit("a1", "p1"), damage("p1", { kind: "weapon", name: "Combat Knife", id: KNIFE })];
    expect(featuresRevealedBy({ steps: stab }, s)).toEqual([{ op: "features_revealed", target: "a1", ids: [RIFLE, KNIFE], prev: [RIFLE] }]);
  });

  test("a loadout- or full-disclosed NPC earns no step: everything already shows", () => {
    const s = state(assault("a1", { disclosure: "loadout" }), assault("a2", { disclosure: "full" }), pc("p1"));
    const steps = [toHit("a1", "p1"), damage("p1", { kind: "weapon", name: "Heavy Assault Rifle", id: RIFLE }), toHit("a2", "p1"), damage("p1", { kind: "weapon", name: "Combat Knife", id: KNIFE })];
    expect(featuresRevealedBy({ steps }, s)).toEqual([]);
  });

  test("an unattributed resistance reveals nothing (D4)", () => {
    const s = state(assault("a1"), pc("p1"));
    const steps = [toHit("p1", "a1"), { ...damage("a1", { kind: "weapon", name: "Heavy Assault Rifle", id: "mw_rifle" }), resisted: true }];
    expect(featuresRevealedBy({ steps }, s)).toEqual([]);
  });
});

describe("isRevealedFeature and reactionSpendsIn", () => {
  test("isRevealedFeature answers per feature, matching by any recorded name", () => {
    const c = assault("a1", { revealedFeatureIds: [RIFLE] });
    expect(isRevealedFeature(c, undefined, "Heavy Assault Rifle (Burst)")).toBe(true);
    expect(isRevealedFeature(c, KNIFE, "Combat Knife")).toBe(false);
    expect(isRevealedFeature(assault("a2"), RIFLE)).toBe(false);
  });

  test("reactionSpendsIn finds spends inside nested batches", () => {
    expect(reactionSpendsIn({ type: "batch", commands: [
      { type: "apply_resolved", actorId: "gm", steps: [] },
      { type: "batch", commands: [{ type: "spend_reaction", actorId: "gm", combatantId: "a1", name: HUNKER }] },
    ] })).toEqual([{ combatantId: "a1", name: HUNKER }]);
  });
});

describe("withFeatureReveals — the fold onto the resolution's own command", () => {
  const s = state(assault("a1"), pc("p1"));
  const steps: ResolvedStep[] = [toHit("a1", "p1"), damage("p1", { kind: "weapon", name: "Heavy Assault Rifle", id: RIFLE })];
  const resolution = { steps, about: { actor: "a1", weapon: { name: "Heavy Assault Rifle", id: RIFLE } } };
  const reveal: FeaturesRevealedStep = { op: "features_revealed", target: "a1", ids: [RIFLE], prev: undefined };

  test("appends to the first apply_resolved leaf inside a batch, leaving its siblings alone", () => {
    const spend: EncounterCommand = { type: "spend_action", actorId: "gm", points: 1 };
    const command: EncounterCommand = { type: "batch", commands: [{ type: "apply_resolved", actorId: "gm", steps }, spend] };
    const out = withFeatureReveals({ command, resolution, state: s, actorId: "gm" });
    expect(out).toEqual({ type: "batch", commands: [{ type: "apply_resolved", actorId: "gm", steps: [...steps, reveal] }, spend] });
  });

  test("a command with no apply_resolved leaf gets its own reveal leaf; nothing new returns the command itself", () => {
    const bare: EncounterCommand = { type: "spend_reaction", actorId: "gm", combatantId: "a1" };
    expect(withFeatureReveals({ command: bare, resolution, state: s, actorId: "gm" })).toEqual({
      type: "batch",
      commands: [bare, { type: "apply_resolved", actorId: "gm", steps: [reveal], kind: "features_revealed" }],
    });
    const already = state(assault("a1", { revealedFeatureIds: [RIFLE] }), pc("p1"));
    expect(withFeatureReveals({ command: bare, resolution, state: already, actorId: "gm" })).toBe(bare);
  });
});
