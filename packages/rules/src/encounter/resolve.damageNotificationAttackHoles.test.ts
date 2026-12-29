/**
 * The two attack hits that reach damage without `gatherReaction` — a RELIABLE weapon's floor
 * damage on a miss, and Sniper's Mark's structure substitution — fire the target's `on:"damage"`
 * clauses exactly as an ordinary hit does (`projects/damage-family-attack-path-holes.md`).
 *
 * Both arms run the target's AUTOMATIC clauses pre-mitigation (`gatherDamageNotification`, so an
 * immunity-nullified hit still clears Personal Shield) and its SETTLED `match.dealt` clauses after
 * routing (`gatherSettledDamageOutcome`, so Aggression's latch reads what was really taken). They
 * compile NO reaction offers: Brace and Return Fire both trigger on a hit, and a Reliable miss is
 * not one. The envelope is the hit arm's: sequenced combat only.
 *
 * The clauses here are test-authored and ride one status so each assertion isolates the engine
 * seam; the shipped content that motivated this (Aggression, Covering Fire's watcher, Stealth
 * Hardsuit, Spined Monstrosity) is proven through its own entry tests.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type StatusAddStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";
import { diceInputSource, resolve, type EffectsConfig, type Resolved } from "./resolve";

const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Reliable Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 2,
};
const BLADE: WeaponProfile = { ...RIFLE, id: "w_blade", name: "Reliable Blade", range: [{ kind: "threat", val: 1 }] };

/** A test-authored status carrying one clause of each kind this project wires. */
const PROBE: OverlayEntry = {
  id: "Probe",
  effects: [
    { kind: "triggered", on: "damage", effect: [{ op: "add_status", status: "Pinged", target: "self" }] },
    { kind: "triggered", on: "damage", match: { family: "damage", ranged: false }, effect: [{ op: "add_status", status: "Melee Pinged", target: "self" }] },
    { kind: "triggered", on: "damage", match: { family: "damage", dealt: true }, effect: [{ op: "forced_attack", weapon: "w_rifle", attacker: "self", target: "attacker" }] },
  ],
};
/** Personal Shield's shape: immune to damage, and the shield drops when damage arrives anyway. */
const SHIELD: OverlayEntry = {
  id: "Shield",
  effects: [
    { kind: "modifier", mod: { immunity: [{ kind: "damage" }] } },
    { kind: "triggered", on: "damage", effect: [{ op: "remove_status", status: "Shield", target: "self" }] },
  ],
};
/** Sniper's Mark's facet, unconditional here. */
const MARK: OverlayEntry = { id: "Mark", effects: [{ kind: "modifier", mod: { substituteStructureDamage: true } }] };

const EFFECTS = (interactive = false): EffectsConfig => ({ overlay: { ...SEED_OVERLAY, Probe: PROBE, Shield: SHIELD, Mark: MARK }, interactive });

function status(name: string): Combatant["statuses"][number] {
  return { name, expiry: { kind: "until_removed" } };
}

function mech(id: string, opts: { pos: number; evasion?: number; armor?: number; statuses?: string[] }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: id === "A" ? "pc" : "npc", maxHp: 20, maxHeat: 6, armor: opts.armor ?? 0, evasion: opts.evasion ?? 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE, BLADE], maxStructure: 4 },
    current: { hp: 20, heat: 0, structure: 4 },
    statuses: (opts.statuses ?? []).map(status),
    pos: squareCell(opts.pos, 0),
  };
}

function arena(target: Combatant, opts: { turn?: boolean } = {}): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of [mech("A", { pos: 0 }), target]) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  if (opts.turn === false) return state;
  return unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

function attack(state: EncounterState, opts: { weapon?: string; dice: number[]; interactive?: boolean }): Resolved {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: opts.weapon ?? "w_rifle", accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(opts.dice)), actorId: "authority", effects: EFFECTS(opts.interactive) });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}${"promptId" in r ? ` (${r.promptId})` : ""}`);
  return r;
}

const added = (r: Resolved, name: string) => r.steps.some((s): s is StatusAddStep => s.op === "status_add" && s.status === name && s.target === "B");
const removed = (r: Resolved, name: string) => r.steps.some((s) => s.op === "status_remove" && s.target === "B" && (s as { status: string }).status === name);

/** A miss: evasion 30 against a d20 of 5. The Reliable floor draws no damage die. */
const MISS = { evasion: 30 };

describe("Reliable floor damage on a miss fires the target's on:\"damage\" clauses", () => {
  test("the automatic clause fires, and the settled dealt:true clause queues its forced attack when the floor gets through", () => {
    const r = attack(arena(mech("B", { pos: 5, ...MISS, statuses: ["Probe"] })), { dice: [5] });
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ target: "B", final: 2 });
    expect(added(r, "Pinged")).toBe(true);
    expect(r.forcedAttacks).toEqual([{ attacker: "B", target: "A", weapon: "w_rifle", feature: { name: "Probe", carrier: "B" } }]);
  });

  test("Armor absorbing the whole floor still fires the automatic clause, but the settled clause reads dealt:false and queues nothing", () => {
    const r = attack(arena(mech("B", { pos: 5, ...MISS, armor: 2, statuses: ["Probe"] })), { dice: [5] });
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ target: "B", final: 0 });
    expect(added(r, "Pinged")).toBe(true);
    expect(r.forcedAttacks).toBeUndefined();
  });

  test("an immune target (Personal Shield's shape) still loses the shield: the automatic pass runs before mitigation", () => {
    const r = attack(arena(mech("B", { pos: 5, ...MISS, statuses: ["Shield", "Probe"] })), { dice: [5] });
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ target: "B", immune: true });
    expect(removed(r, "Shield")).toBe(true);
    expect(r.forcedAttacks).toBeUndefined();
  });

  test("the ranged fact is threaded: a melee Reliable miss fires a ranged:false clause, a ranged one does not", () => {
    const melee = attack(arena(mech("B", { pos: 1, ...MISS, statuses: ["Probe"] })), { weapon: "w_blade", dice: [5] });
    expect(melee.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(added(melee, "Melee Pinged")).toBe(true);
    const ranged = attack(arena(mech("B", { pos: 5, ...MISS, statuses: ["Probe"] })), { dice: [5] });
    expect(added(ranged, "Melee Pinged")).toBe(false);
  });

  test("interactive, no reaction offer opens on a miss: no Brace prompt halts the resolution and no reaction is spent", () => {
    const r = attack(arena(mech("B", { pos: 5, ...MISS, statuses: ["Probe"] })), { dice: [5], interactive: true });
    expect(added(r, "Pinged")).toBe(true);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("the envelope is the hit arm's: outside a turn the floor still lands and nothing fires", () => {
    const r = attack(arena(mech("B", { pos: 5, ...MISS, statuses: ["Probe"] }), { turn: false }), { dice: [5] });
    expect(r.steps.find((s) => s.op === "damage")).toMatchObject({ target: "B", final: 2 });
    expect(added(r, "Pinged")).toBe(false);
    expect(r.forcedAttacks).toBeUndefined();
  });
});

describe("Sniper's Mark structure substitution fires the target's on:\"damage\" clauses", () => {
  test("the automatic clause fires, and the settled clause reads dealt:true off the structure point", () => {
    // evasion 8, d20 of 15: a hit. The substitution draws no damage die; the 6 is the structure check.
    const r = attack(arena(mech("B", { pos: 5, statuses: ["Mark", "Probe"] })), { dice: [15, 6] });
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
    expect(r.steps.find((s) => s.op === "structure_delta")).toMatchObject({ target: "B", delta: -1 });
    expect(added(r, "Pinged")).toBe(true);
    expect(r.forcedAttacks).toEqual([{ attacker: "B", target: "A", weapon: "w_rifle", feature: { name: "Probe", carrier: "B" } }]);
  });

  test("the envelope is the hit arm's: outside a turn the structure point lands and nothing fires", () => {
    const r = attack(arena(mech("B", { pos: 5, statuses: ["Mark", "Probe"] }), { turn: false }), { dice: [15, 6] });
    expect(r.steps.find((s) => s.op === "structure_delta")).toMatchObject({ target: "B", delta: -1 });
    expect(added(r, "Pinged")).toBe(false);
    expect(r.forcedAttacks).toBeUndefined();
  });
});
