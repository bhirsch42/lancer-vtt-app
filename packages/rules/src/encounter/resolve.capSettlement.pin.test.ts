/**
 * **Three shape-dependent cap quirks, retired** (`resolution-events` 1.2 pinned them as they were,
 * `decisions/0211` §5; `event-engine-costs` Phase 2 fixed them). Settlement is one rule now: every
 * cap use settles in raise order, one per (carrier, key) per declaration, whatever path the
 * resolution took.
 *
 *   1. A single-target attack collapses a shared key once, as an area fan-out does (BC-024).
 *   2. The declared fire's cap uses settle first, as they are raised (BC-025).
 *   3. Invisible's pre-roll miss coin spends the caps the S3 modifier fold counted (BC-026).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hexCell, resourceCapKey, type Cell, type ResourceDeltaStep, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type EffectEntry, type OverlayEntry } from "./effects";

function mech(id: string, opts: { weapons?: WeaponProfile[]; evasion?: number; statuses?: string[]; pos?: Cell } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: opts.evasion ?? 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: opts.weapons ?? [], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: (opts.statuses ?? []).map((name) => ({ name, expiry: { kind: "until_removed" } as const })),
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

function arena(cs: Combatant[], grid?: "2d-hex"): EncounterState {
  let s = grid ? emptyEncounter("enc", "Arena", grid) : emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const capStep = (key: string): ResourceDeltaStep => ({ op: "resource_delta", target: "A", key: resourceCapKey(key), delta: 1 });
const effectsFor = (entry: OverlayEntry): EffectsConfig => ({ overlay: { ...SEED_OVERLAY, [entry.id]: entry } });
const bolsterOnHit = (key: string, witness: { status: string; target: "self" | "target" } = { status: "Bolster", target: "self" }): EffectEntry => ({
  kind: "triggered",
  on: "attack",
  match: { family: "attack", hit: true },
  consumeResourceOnApply: { key, max: 9 },
  effect: [{ op: "add_status", status: witness.status, target: witness.target }],
});

describe("quirk 1 (BC-024): every shape spends a shared key once per declaration", () => {
  const KEY = "pin_two_clauses";
  const RIFLE: WeaponProfile = { id: "mw_pin_rifle", name: "Pin Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const BLAST: WeaponProfile = { ...RIFLE, id: "mw_pin_blast", name: "Pin Mortar", range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }] };

  test("single target: two capped clauses on one key spend once", () => {
    const entry: OverlayEntry = { id: RIFLE.id, effects: [bolsterOnHit(KEY, { status: "Pin One", target: "target" }), bolsterOnHit(KEY, { status: "Pin Two", target: "target" })] };
    const s = arena([mech("A", { weapons: [RIFLE] }), mech("B", { evasion: 5 })]);
    const attack: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0 };
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "atk", effects: effectsFor(entry) }));
    // Positive control: both clauses fired.
    expect(r.steps.filter((st) => st.op === "status_add")).toHaveLength(2);
    expect(r.resourceCapConsumeSteps).toEqual([capStep(KEY)]);
  });

  test("area: the same two clauses, caught twice, spend once", () => {
    // Each clause marks the caught target with its own status, so every one of the four fires leaves
    // a witness: a status already held is not added twice in one action (BC-031).
    const entry: OverlayEntry = { id: BLAST.id, effects: [bolsterOnHit(KEY, { status: "Pin One", target: "target" }), bolsterOnHit(KEY, { status: "Pin Two", target: "target" })] };
    const s = arena([mech("A", { weapons: [BLAST], pos: hexCell(6, -6, 0) }), mech("B", { pos: hexCell(1, 0, -1) }), mech("C", { pos: hexCell(-1, 0, 1) })], "2d-hex");
    const attack: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "cell", cell: hexCell(0, 0, 0) as never }, weapon: BLAST.id, accuracy: 0 };
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource([3, 3, 10, 10])), actorId: "atk", effects: effectsFor(entry) }));
    // Positive control: four clause fires (two clauses × two caught targets) really happened.
    expect(r.steps.filter((st) => st.op === "status_add")).toHaveLength(4);
    expect(r.resourceCapConsumeSteps).toEqual([capStep(KEY)]);
  });
});

describe("quirk 2 (BC-025): declared-phase cap uses settle first, in raise order", () => {
  const RIFLE: WeaponProfile = { id: "mw_pin_order", name: "Pin Order Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const entry: OverlayEntry = {
    id: RIFLE.id,
    effects: [
      { kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, consumeResourceOnApply: { key: "pin_declared", max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] },
      bolsterOnHit("pin_on_hit"),
    ],
  };

  test("the declared clause fires first, and its cap step comes first", () => {
    const s = arena([mech("A", { weapons: [RIFLE] }), mech("B", { evasion: 5 })]);
    const attack: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0 };
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "atk", effects: effectsFor(entry) }));
    expect(r.resourceCapConsumeSteps).toEqual([capStep("pin_declared"), capStep("pin_on_hit")]);
  });
});

describe("quirk 3 (BC-026): Invisible's miss coin spends the caps the modifier fold consumed", () => {
  const KEY = "pin_invisible";
  const RIFLE: WeaponProfile = { id: "mw_pin_invisible", name: "Pin Invisible Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  // A status-borne capped modifier: the attacker-side S3 fold gathers statuses.
  const entry: OverlayEntry = { id: "Pin Capped Status", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: KEY, max: 1 } } }] };
  const attack: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0 };
  const state = () => arena([mech("A", { weapons: [RIFLE], statuses: [entry.id] }), mech("B", { statuses: ["Invisible"] })]);

  test("control: the coin's proceed face spends the cap", () => {
    // coin 2 (proceed), d20 10, accuracy d6 1, damage 4.
    const r = resolved(resolve({ state: state(), intent: attack, input: diceInputSource(scriptedDiceSource([2, 10, 1, 4])), actorId: "atk", effects: effectsFor(entry) }));
    expect(r.resourceCapConsumeSteps).toEqual([capStep(KEY)]);
  });

  test("the miss face spends the cap too: the attack was made, and missed outright", () => {
    const r = resolved(resolve({ state: state(), intent: attack, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effectsFor(entry) }));
    expect(r.steps.map((st) => st.op)).toEqual(["miss_chance"]);
    expect(r.resourceCapConsumeSteps).toEqual([capStep(KEY)]);
  });
});
