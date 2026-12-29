/**
 * The GENERALITY pin for `consumeResourceOnApply` caps. {@link fireAttackDeclared} called
 * `fireTrigger` but returned only `{ steps, warnings }`, silently discarding `fired.consumedCaps`
 * — UNLIKE the on_hit/on_crit/on_miss fire sites, which all fold `consumedCaps` into
 * {@link Resolved.resourceCapConsumeSteps} (the field a room driver actually persists through). A
 * `consumeResourceOnApply` cap authored on an `on_attack_declared` clause was schema-valid but
 * PERMANENTLY DECORATIVE: the gate-check worked within one `resolve()` call, but the consume-write
 * never landed, so a capped clause would re-fire on EVERY qualifying attack instead of respecting
 * its cap.
 *
 * This file proves the fix generalizes past that one call site: for **every** point in
 * {@link FIRED_TRIGGER_POINTS}, a `consumeResourceOnApply`-capped triggered clause consumes for
 * real — its spend reaches the `resourceCapConsumeSteps` field (or, for `forced_save_declared`,
 * which has no `Resolved` of its own, the step list where it fires), and re-firing the SAME point
 * against a state where that spend already landed is refused.
 *
 * **The `TESTED_POINTS` reconciliation test is the forward-looking half of this pin**: it
 * fails the moment a FUTURE new fire point is added to `FIRED_TRIGGER_POINTS` without a matching
 * case here — the same "declared-but-unaccounted-for" methodology `firedTriggerPoints.pin.test.ts`
 * already uses for the points themselves, applied one layer deeper (to what happens to a capped
 * clause's `consumedCaps` once fired), so a new call site can't quietly re-introduce this exact
 * bug class.
 *
 * **Wider than the one directed fix**: `resolveStatusLostHandlers` (`on_status_lost`) and
 * `resolveLifecycleTrigger` (`turn_start`/`turn_end`/`round_start`/`round_end`) had the IDENTICAL
 * gap — `fireTrigger`'s `consumedCaps` was silently dropped there too (never folded into their own
 * returned `Resolved.resourceCapConsumeSteps`, and the room's
 * `fireStatusLostHandlers`/`fireLifecycleTrigger` never folded it into the committed command
 * either) — so they carry the same three-line fold; see those functions' own
 * comments. `forced_save_declared` was exempt, with an advisory, until `event-engine-costs` 1.4
 * (BC-028; see below).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, emptyEncounter, hexCell, resourceCapKey, type Cell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import {
  resolve,
  diceInputSource,
  resolveStatusLostHandlers,
  resolveLifecycleTrigger,
  resolveActionTakenTrigger,
  resolveMoveTrigger,
  resolveTrampleTrigger,
  resolveDamageTrigger,
  resolveAuraTrigger,
  FIRED_TRIGGER_POINTS,
  type EffectsConfig,
  type Resolved,
} from "./resolve";
import { SEED_OVERLAY, interpretEffect, type EffectAtom, type EffectContext, type OverlayEntry } from "./effects";
import { observeTrackChanges } from "./referee/trackObserver";
import { createEventLoop } from "./events/loop";

const GM = "gm";

function mech(
  id: string,
  over: Partial<Combatant["base"]> = {},
  opts: { weapons?: WeaponProfile[]; resources?: Record<string, number>; statuses?: Combatant["statuses"] } = {},
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: opts.weapons ?? [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: opts.statuses ?? [],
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

const firedBolster = (steps: readonly { op: string }[]) => steps.some((s) => s.op === "status_add" && (s as { status?: string }).status === "Bolster");

// ── the forward-looking reconciliation: every FIRED_TRIGGER_POINTS entry has a case below ──

const TESTED_POINTS: readonly string[] = [
  "on_attack_declared",
  "on_hit",
  "on_crit",
  "on_miss",
  "on_status_lost",
  "turn_start",
  "turn_end",
  "round_start",
  "round_end",
  "forced_save_declared",
  "on_action_taken",
  "on_move",
  "on_trample",
  "on_damage_taken",
  "on_aura",
  "on_stress_taken",
  "on_heat_cleared",
];

// `FIRED_TRIGGER_POINTS` is keyed by FAMILIES, not by POINTS — several TESTED_POINTS
// collapse onto the SAME family (on_attack_declared/on_hit/on_crit/on_miss → attack; each
// lifecycle point is its own family, word order flipped), so the reconciliation compares the
// DEDUPED family set each tested point maps to, not the raw list.
const POINT_FAMILY: Record<string, string> = {
  on_attack_declared: "attack",
  on_hit: "attack",
  on_crit: "attack",
  on_miss: "attack",
  on_status_lost: "status",
  turn_start: "start_turn",
  turn_end: "end_turn",
  round_start: "start_round",
  round_end: "end_round",
  forced_save_declared: "save",
  on_action_taken: "action",
  on_move: "move",
  on_trample: "trample",
  on_damage_taken: "damage",
  on_aura: "aura",
  on_stress_taken: "track_damage",
  on_heat_cleared: "heat",
};

test("TESTED_POINTS' families cover FIRED_TRIGGER_POINTS exactly — a future new fire point/family fails here until it gets a case", () => {
  const testedFamilies = [...new Set(TESTED_POINTS.map((p) => POINT_FAMILY[p]))];
  expect([...testedFamilies].sort()).toEqual([...FIRED_TRIGGER_POINTS].sort());
});

// ── on_attack_declared ─────────────────────────────────────────────────────────────

describe("on_attack_declared — consumeResourceOnApply actually consumes (gap-1)", () => {
  const CAP_KEY = "test_cap_declared";
  const WEAPON: WeaponProfile = { id: "mw_test_cap_declared", name: "Test Declared Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ENTRY: OverlayEntry = {
    id: WEAPON.id,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };

  test("first declared attack: the clause fires AND its cap spend lands in resourceCapConsumeSteps", () => {
    // Evasion 100 guarantees a miss — on_attack_declared fires regardless of hit/miss (before
    // the to-hit roll), so a miss keeps the fixture to a single scripted d20 draw.
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 100 }));
    const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([10])), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(true);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND declared attack against a state where the first spend already landed is refused — the cap enforces ACROSS attacks", () => {
    const capped = arena(mech("A", {}, { weapons: [WEAPON], resources: { [resourceCapKey(CAP_KEY)]: 1 } }), mech("B", { evasion: 100 }));
    const r = resolved(resolve({ state: capped, intent: ATTACK, input: diceInputSource(scriptedDiceSource([10])), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});

// ── on_hit / on_crit / on_miss (the sites the declared-phase fold mirrors) ─────────

describe("on_hit — consumeResourceOnApply actually consumes", () => {
  const CAP_KEY = "test_cap_hit";
  const WEAPON: WeaponProfile = { id: "mw_test_cap_hit", name: "Test Hit Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ENTRY: OverlayEntry = {
    id: WEAPON.id,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  // d20=15 + attackBonus 2 = 17 >= evasion 5 → hit, and 17 < 20 → not a crit.
  const HIT_DICE = [15, 4];

  test("a hit fires the clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 5 }));
    const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(true);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND hit against an already-spent state is refused", () => {
    const capped = arena(mech("A", {}, { weapons: [WEAPON], resources: { [resourceCapKey(CAP_KEY)]: 1 } }), mech("B", { evasion: 5 }));
    const r = resolved(resolve({ state: capped, intent: ATTACK, input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});

describe("on_crit — consumeResourceOnApply actually consumes", () => {
  const CAP_KEY = "test_cap_crit";
  const WEAPON: WeaponProfile = { id: "mw_test_cap_crit", name: "Test Crit Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ENTRY: OverlayEntry = {
    id: WEAPON.id,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", crit: true }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  // d20=20 + attackBonus 2 = 22 >= evasion 5 and >= 20 → crit; a crit doubles the 1-die damage
  // pool (2 draws, keep highest 1).
  const CRIT_DICE = [20, 3, 5];

  test("a crit fires the clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 5 }));
    const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource(CRIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(true);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND crit against an already-spent state is refused", () => {
    const capped = arena(mech("A", {}, { weapons: [WEAPON], resources: { [resourceCapKey(CAP_KEY)]: 1 } }), mech("B", { evasion: 5 }));
    const r = resolved(resolve({ state: capped, intent: ATTACK, input: diceInputSource(scriptedDiceSource(CRIT_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});

describe("on_miss — consumeResourceOnApply actually consumes", () => {
  const CAP_KEY = "test_cap_miss";
  const WEAPON: WeaponProfile = { id: "mw_test_cap_miss", name: "Test Miss Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ENTRY: OverlayEntry = {
    id: WEAPON.id,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: false }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  const MISS_DICE = [1]; // d20=1 + attackBonus 2 = 3 < evasion 100 → miss, no damage draw.

  test("a miss fires the clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A", {}, { weapons: [WEAPON] }), mech("B", { evasion: 100 }));
    const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource(MISS_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(true);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND miss against an already-spent state is refused", () => {
    const capped = arena(mech("A", {}, { weapons: [WEAPON], resources: { [resourceCapKey(CAP_KEY)]: 1 } }), mech("B", { evasion: 100 }));
    const r = resolved(resolve({ state: capped, intent: ATTACK, input: diceInputSource(scriptedDiceSource(MISS_DICE)), actorId: "atk", effects: EFFECTS }));
    expect(firedBolster(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});

// ── the area fan-out: ONE spend per (carrier, key) per attack ──────────────────────

/**
 * `decisions/0173`. Every case above fires at a SINGLE target, so none of them can see what an
 * area attack does with a cap. {@link resolveAreaAttack} calls `resolveSingleTarget` once per
 * caught target and — until `area-attack-resource-cap-consume` Phase 1 — kept only
 * `command.steps` and `warnings`, dropping each sub-resolution's `resourceCapConsumeSteps` on the
 * floor. The gate was read and never written, so a printed 1/round rider re-fired at full budget
 * on every Blast, every round, forever.
 *
 * The fix collects them and **collapses to at most one entry per (`target`, `key`) across the
 * whole fan-out**: RAW frames a frequency as uses of the ability (Core p.59, "1/round"), and the
 * gate is a single pre-`resolve()` read shared by every caught target — one read that authorises
 * the fan-out must produce one write. The dedupe is scoped to the fan-out ONLY (`decisions/0173`
 * D2); `resolve()`'s declared-phase fold and the single-target spine are untouched.
 */
describe("an area attack spends its consumeResourceOnApply cap ONCE across the whole fan-out (decisions/0173)", () => {
  const CAP_KEY = "test_cap_area";
  /** Blast 2 — the template catches BOTH B and C, each resolved by its own `resolveSingleTarget`. */
  const BLAST: WeaponProfile = {
    id: "mw_test_cap_blast",
    name: "Test Cap Mortar",
    damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
  };
  const effectsAtMax = (max: number): EffectsConfig => ({
    overlay: {
      ...SEED_OVERLAY,
      [BLAST.id]: {
        id: BLAST.id,
        // Bolster lands on each caught target, so both fires leave a witness: a status already held
        // is not added twice in one action (BC-031).
        effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, consumeResourceOnApply: { key: CAP_KEY, max }, effect: [{ op: "add_status", status: "Bolster", target: "target" }] }],
      },
    },
  });

  /** A placed combatant — this file's own `mech` builds an unplaced one, and an area template needs cells. */
  function placed(id: string, pos: Cell, opts: { weapons?: WeaponProfile[]; resources?: Record<string, number> } = {}): Combatant {
    return { ...mech(id, {}, opts), pos };
  }
  function hexArena(...cs: Combatant[]): EncounterState {
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    return s;
  }
  /** A far-off attacker, two characters on opposite sides of the aim point, blast centered between them. */
  const fanOut = () => hexArena(placed("A", hexCell(6, -6, 0), { weapons: [BLAST] }), placed("B", hexCell(1, 0, -1)), placed("C", hexCell(-1, 0, 1)));
  const BLAST_AT_CENTER: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "cell", cell: hexCell(0, 0, 0) as never }, weapon: BLAST.id, accuracy: 0 };
  // shared pool 1d6=[3] + crit extension [3], rolled ONCE upfront; then one d20 per caught target
  // (10 + attackBonus 2 = 12 >= evasion 8 → both hit, and 12 < 20 → neither crits).
  const FAN_DICE = [3, 3, 10, 10];

  const capSteps = (r: Resolved) => r.resourceCapConsumeSteps ?? [];

  test("a Blast catching TWO characters with a max:1 capped on-hit clause returns exactly ONE cap step", () => {
    const r = resolved(resolve({ state: fanOut(), intent: BLAST_AT_CENTER, input: diceInputSource(scriptedDiceSource(FAN_DICE)), actorId: "atk", effects: effectsAtMax(1) }));
    // Positive control: the fan-out really did catch two characters and fire on both — without
    // this, an area attack that quietly caught nobody would satisfy "exactly one cap step" by
    // returning none at all, and the assertion below would be hollow.
    expect(r.steps.filter((s) => s.op === "to_hit").map((s) => (s as { target?: string }).target).sort()).toEqual(["B", "C"]);
    expect(r.steps.filter((s) => s.op === "status_add" && (s as { status?: string }).status === "Bolster")).toHaveLength(2);
    expect(capSteps(r)).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  /**
   * **This case exists because it is the ONLY thing in the repo that tests the once-per-attack
   * ruling at all.** At `max: 1` — which is every `consumeResourceOnApply` authored in `packs/`
   * today — the two candidate readings are behaviourally identical: one spend or N spends, the
   * counter is >= max either way and the gate shuts the same. So the `max: 1` case above pins
   * "the spend lands", NOT "the spend lands once". Raise the cap and the readings separate: a
   * per-caught-target implementation returns TWO steps here (and a single Blast catching three
   * characters would drain a 3/round rider in one activation). Do not delete this as redundant
   * with the case above — deleting it leaves `decisions/0173` unpinned.
   */
  test("at max:2 the same fan-out still returns ONE step, not one per caught target (the dedupe, decisions/0173 D1)", () => {
    const r = resolved(resolve({ state: fanOut(), intent: BLAST_AT_CENTER, input: diceInputSource(scriptedDiceSource(FAN_DICE)), actorId: "atk", effects: effectsAtMax(2) }));
    expect(r.steps.filter((s) => s.op === "status_add" && (s as { status?: string }).status === "Bolster")).toHaveLength(2); // both targets DID fire the clause
    expect(capSteps(r)).toHaveLength(1);
    expect(capSteps(r)).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a fan-out against an already-spent counter fires on NOBODY and spends nothing — the gate is one shared pre-call read", () => {
    const s = hexArena(placed("A", hexCell(6, -6, 0), { weapons: [BLAST], resources: { [resourceCapKey(CAP_KEY)]: 1 } }), placed("B", hexCell(1, 0, -1)), placed("C", hexCell(-1, 0, 1)));
    const r = resolved(resolve({ state: s, intent: BLAST_AT_CENTER, input: diceInputSource(scriptedDiceSource(FAN_DICE)), actorId: "atk", effects: effectsAtMax(1) }));
    expect(r.steps.filter((s2) => s2.op === "to_hit")).toHaveLength(2); // the attack still happened
    expect(firedBolster(r.steps)).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});

// ── on_status_lost + the four lifecycle points ─────────────────────────────────────

describe("on_status_lost — consumeResourceOnApply actually consumes (widened alongside gap-1)", () => {
  const CAP_KEY = "test_cap_status_lost";
  const ENTRY: OverlayEntry = {
    id: "Test Cap Lost Status",
    effects: [{ kind: "triggered", on: "status", match: { family: "status", change: "lost" }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };

  test("a lost status fires its on_status_lost clause AND the cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A"));
    const r = resolveStatusLostHandlers({ reason: "expired", state: s, combatantId: "A", lost: [{ name: ENTRY.id }], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).not.toBeNull();
    expect(firedBolster(r!.steps)).toBe(true);
    expect(r!.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND on_status_lost fire against an already-spent state is refused (returns null — nothing fired at all)", () => {
    const capped = arena(mech("A", {}, { resources: { [resourceCapKey(CAP_KEY)]: 1 } }));
    const r = resolveStatusLostHandlers({ reason: "expired", state: capped, combatantId: "A", lost: [{ name: ENTRY.id }], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).toBeNull();
  });
});

// `resolveLifecycleTrigger` fires `event.family`
// (`start_turn`/`end_turn`/`start_round`/`end_round`), derived from `point` by `lifecycleEventFor`
// (`resolve/triggers.ts`) — mirror that same point→family mapping here so each synthetic clause
// actually matches its own fire.
function lifecycleOnAndMatch(point: "turn_start" | "turn_end" | "round_start" | "round_end"): { on: "start_turn" | "end_turn" | "start_round" | "end_round" } {
  switch (point) {
    case "turn_start":
      return { on: "start_turn" };
    case "turn_end":
      return { on: "end_turn" };
    case "round_start":
      return { on: "start_round" };
    case "round_end":
      return { on: "end_round" };
  }
}

function lifecyclePointCase(point: "turn_start" | "turn_end" | "round_start" | "round_end"): void {
  describe(`${point} — consumeResourceOnApply actually consumes (widened alongside gap-1)`, () => {
    const CAP_KEY = `test_cap_${point}`;
    const ENTRY: OverlayEntry = {
      id: `Test Cap ${point} Status`,
      effects: [{ kind: "triggered", ...lifecycleOnAndMatch(point), consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
    };
    const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
    // Unlike on_status_lost's by-name lookup, `resolveLifecycleTrigger` gathers off the
    // carrier's CURRENT statuses — the carrier must actually carry this status.
    const carrierStatuses = [{ name: ENTRY.id, expiry: { kind: "until_removed" } as const }];

    test(`fires the ${point} clause AND its cap spend lands in resourceCapConsumeSteps`, () => {
      const s = arena(mech("A", {}, { statuses: carrierStatuses }));
      const r = resolveLifecycleTrigger({ state: s, point, carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
      expect(r).not.toBeNull();
      expect(firedBolster(r!.steps)).toBe(true);
      expect(r!.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
    });

    test(`a SECOND ${point} fire against an already-spent state is refused (returns null)`, () => {
      const capped = arena(mech("A", {}, { statuses: carrierStatuses, resources: { [resourceCapKey(CAP_KEY)]: 1 } }));
      const r = resolveLifecycleTrigger({ state: capped, point, carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
      expect(r).toBeNull();
    });
  });
}

lifecyclePointCase("turn_start");
lifecyclePointCase("turn_end");
lifecyclePointCase("round_start");
lifecyclePointCase("round_end");

// ── on_action_taken ───────────────────────────────────────────────────────────────

describe("on_action_taken — consumeResourceOnApply actually consumes (LL0 DSL Primitives V, P3, decisions/0087)", () => {
  const CAP_KEY = "test_cap_action_taken";
  const ENTRY: OverlayEntry = {
    id: "Test Cap Action Taken Status",
    effects: [{ kind: "triggered", on: "action", consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
  // Mirrors the lifecycle-point cases above: `resolveActionTakenTrigger` gathers off the
  // carrier's CURRENT statuses (+ pilot/system handlers), so the carrier must actually carry it.
  const carrierStatuses = [{ name: ENTRY.id, expiry: { kind: "until_removed" } as const }];

  test("fires the on_action_taken clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A", {}, { statuses: carrierStatuses }));
    const r = resolveActionTakenTrigger({ state: s, carrierId: "A", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).not.toBeNull();
    expect(firedBolster(r!.steps)).toBe(true);
    expect(r!.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND on_action_taken fire against an already-spent state is refused (returns null)", () => {
    const capped = arena(mech("A", {}, { statuses: carrierStatuses, resources: { [resourceCapKey(CAP_KEY)]: 1 } }));
    const r = resolveActionTakenTrigger({ state: capped, carrierId: "A", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).toBeNull();
  });
});

// ── on_move ────────────────────────────────────────────────────────────────────────

describe("on_move — consumeResourceOnApply actually consumes (reaction-interrupt-window Phase 2)", () => {
  const CAP_KEY = "test_cap_move";
  const ENTRY: OverlayEntry = {
    id: "Test Cap Move Status",
    effects: [{ kind: "triggered", on: "move", consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
  // Mirrors on_action_taken's cases: `resolveMoveTrigger` gathers off the carrier's CURRENT
  // statuses (+ pilot/system handlers), so the carrier must actually carry it.
  const carrierStatuses = [{ name: ENTRY.id, expiry: { kind: "until_removed" } as const }];

  test("fires the on_move clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A", {}, { statuses: carrierStatuses }));
    const r = resolveMoveTrigger({ state: s, carrierId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).not.toBeNull();
    expect(firedBolster(r!.steps)).toBe(true);
    expect(r!.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND on_move fire against an already-spent state is refused (returns null)", () => {
    const capped = arena(mech("A", {}, { statuses: carrierStatuses, resources: { [resourceCapKey(CAP_KEY)]: 1 } }));
    const r = resolveMoveTrigger({ state: capped, carrierId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).toBeNull();
  });
});

describe("on_trample — consumeResourceOnApply actually consumes (npc-features-fielded-roster Phase 5.1)", () => {
  const CAP_KEY = "test_cap_trample";
  const ENTRY: OverlayEntry = {
    id: "Test Cap Trample Status",
    effects: [{ kind: "triggered", on: "trample", consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
  // Mirrors on_move's cases: `resolveTrampleTrigger` gathers off the MOVER's (`self`) current
  // statuses (+ pilot/system handlers) — the cap is carried on the mover regardless of which
  // character was crossed.
  const carrierStatuses = [{ name: ENTRY.id, expiry: { kind: "until_removed" } as const }];

  test("fires the on_trample clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A", {}, { statuses: carrierStatuses }), mech("B"));
    const r = resolveTrampleTrigger({ state: s, moverId: "A", crossedId: "B", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).not.toBeNull();
    expect(firedBolster(r!.steps)).toBe(true);
    expect(r!.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND on_trample fire against an already-spent state is refused (returns null)", () => {
    const capped = arena(mech("A", {}, { statuses: carrierStatuses, resources: { [resourceCapKey(CAP_KEY)]: 1 } }), mech("B"));
    const r = resolveTrampleTrigger({ state: capped, moverId: "A", crossedId: "B", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).toBeNull();
  });
});

describe("on_aura — consumeResourceOnApply actually consumes (ll1-drones 4.1)", () => {
  const CAP_KEY = "test_cap_aura";
  const ENTRY: OverlayEntry = {
    id: "test_aura_system",
    effects: [{ kind: "triggered", on: "aura", match: { family: "aura", moment: "turn_start" }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
  // The clause rides the deploying entry (the drone's `deployedFrom`), so the cap is carried on the deployer.
  const drone: Combatant = { ...mech("D"), kind: "drone", pos: hexCell(0, 0), auraProfile: { radius: 2 }, deployedFrom: { combatantId: "A", entryId: ENTRY.id } };
  const fire = (s: EncounterState) => resolveAuraTrigger({ state: s, droneId: "D", targetId: "B", moment: "turn_start", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });

  test("fires the on_aura clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const r = fire(arena({ ...mech("A"), pos: hexCell(5, 5) }, { ...mech("B"), pos: hexCell(1, 0) }, drone));
    expect(r).not.toBeNull();
    expect(firedBolster(r!.steps)).toBe(true);
    expect(r!.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND on_aura fire against an already-spent state is refused (returns null)", () => {
    const r = fire(arena({ ...mech("A", {}, { resources: { [resourceCapKey(CAP_KEY)]: 1 } }), pos: hexCell(5, 5) }, { ...mech("B"), pos: hexCell(1, 0) }, drone));
    expect(r).toBeNull();
  });
});

describe("on_stress_taken / on_heat_cleared (the referee's track observer, ll1-features 8.3) — consumeResourceOnApply actually consumes", () => {
  const CAP_KEY = "test_cap_track";
  const ENTRY: OverlayEntry = {
    id: "Test Cap Track Status",
    effects: [
      { kind: "triggered", on: "track_damage", match: { family: "track_damage", track: "stress" }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] },
      { kind: "triggered", on: "heat", match: { family: "heat", cleared: true }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] },
    ],
  };
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
  const carrierStatuses = [{ name: ENTRY.id, expiry: { kind: "until_removed" } as const }];
  /** The observer over a plan that took A from `from` to `to` (stress 4 → 3, or heat 3 → 0). */
  const observed = (args: { capped?: boolean; to: Partial<Combatant["current"]> }) => {
    const a = mech("A", { maxStress: 4 }, { statuses: carrierStatuses, ...(args.capped ? { resources: { [resourceCapKey(CAP_KEY)]: 1 } } : {}) });
    const before = arena({ ...a, current: { ...a.current, stress: 4, heat: 3 } });
    const after = { ...before, combatants: { A: { ...before.combatants.A!, current: { ...before.combatants.A!.current, ...args.to } } } };
    return observeTrackChanges({ before, plan: { entries: [], finalState: after }, ctx: { actorId: GM, dice: scriptedDiceSource([]), overlay } }).finalState.combatants.A!;
  };

  for (const [point, to] of [["on_stress_taken", { stress: 3 }], ["on_heat_cleared", { heat: 0 }]] as const) {
    test(`${point} fires its clause AND spends its cap`, () => {
      const a = observed({ to });
      expect(a.statuses.map((s) => s.name)).toContain("Bolster");
      expect(a.current.resources?.[resourceCapKey(CAP_KEY)]).toBe(1);
    });

    test(`a ${point} fire against an already-spent state is refused`, () => {
      expect(observed({ capped: true, to }).statuses.map((s) => s.name)).not.toContain("Bolster");
    });
  }
});

describe("on_damage_taken (the non-attack bus site) — consumeResourceOnApply actually consumes (decisions/0175)", () => {
  const CAP_KEY = "test_cap_damage";
  const ENTRY: OverlayEntry = {
    id: "Test Cap Damage Status",
    effects: [{ kind: "triggered", on: "damage", consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
  const carrierStatuses = [{ name: ENTRY.id, expiry: { kind: "until_removed" } as const }];

  test("fires the on_damage_taken clause AND its cap spend lands in resourceCapConsumeSteps", () => {
    const s = arena(mech("A", {}, { statuses: carrierStatuses }));
    const r = resolveDamageTrigger({ state: s, damagedId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).not.toBeNull();
    expect(firedBolster(r!.steps)).toBe(true);
    expect(r!.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 }]);
  });

  test("a SECOND on_damage_taken fire against an already-spent state is refused (returns null)", () => {
    const capped = arena(mech("A", {}, { statuses: carrierStatuses, resources: { [resourceCapKey(CAP_KEY)]: 1 } }));
    const r = resolveDamageTrigger({ state: capped, damagedId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).toBeNull();
  });
});

// ── forced_save_declared — settled where it fires (BC-028) ───────────────────────
//
// `fireForcedSaveDeclared` fires from deep inside `interpretForceSave`, reachable from every
// `interpretEffect` call site transitively (on-hit, on-attack-declared, an action, a reaction
// offer, a lifecycle point), so it has no single `Resolved` to fold `consumedCaps` into. Until
// `event-engine-costs` 1.4 it surfaced the use as an advisory and spent nothing, so the clause
// fired on every forced save. Now the use settles through the loop where it fires
// (`capUseSteps`): a `resource_delta +1` after the fired steps, landed on the action's scratch.
describe("forced_save_declared — a capped clause's use is spent (BC-028)", () => {
  const CAP_KEY = "test_cap_forced_save";
  const ENTRY: OverlayEntry = {
    id: "fx_test_cap_forced_save_declared",
    effects: [{ kind: "triggered", on: "save", match: { family: "save", phase: "declared" }, consumeResourceOnApply: { key: CAP_KEY, max: 1 }, effect: [{ op: "add_resource", key: "test_fired", delta: 1 }] }],
  };
  // Each fire leaves its own step, so a second fire is visible whatever the first changed.
  const fires = (steps: readonly ResolvedStep[]) => steps.filter((st) => st.op === "resource_delta" && st.key === "test_fired").length;
  const overlay = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
  const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [] };
  const SPEND: ResolvedStep = { op: "resource_delta", target: "A", key: resourceCapKey(CAP_KEY), delta: 1 };
  const ctxOver = (state: EncounterState, dice: number[]): EffectContext => ({ state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource(dice), overlay });
  const fresh = () => arena(mech("A", { pilotEffectIds: [ENTRY.id] }), mech("B"));

  test("it fires and records the spend, with no advisory", () => {
    const r = interpretEffect([atom], ctxOver(fresh(), [15]));
    expect(fires(r.steps)).toBe(1);
    expect(r.steps).toContainEqual(SPEND);
    expect(r.warnings.some((w) => w.includes("resource-cap consumption"))).toBe(false);
  });

  test("a spent cap refuses the fire", () => {
    const capped = arena(mech("A", { pilotEffectIds: [ENTRY.id] }, { resources: { [resourceCapKey(CAP_KEY)]: 1 } }), mech("B"));
    const r = interpretEffect([atom], ctxOver(capped, [15]));
    expect(fires(r.steps)).toBe(0);
    expect(r.steps).not.toContainEqual(SPEND);
  });

  test("two forced saves in one round: the second, on the state the first left, does not fire", () => {
    const r1 = interpretEffect([atom], ctxOver(fresh(), [15]));
    const r2 = interpretEffect([atom], ctxOver(applyResolved(fresh(), r1.steps), [15]));
    expect(fires(r1.steps)).toBe(1);
    expect(fires(r2.steps)).toBe(0);
  });

  test("two forced saves in one action: the second reads the first's spend off the scratch", () => {
    const loop = createEventLoop({ dice: scriptedDiceSource([15, 15]) });
    const r = interpretEffect([atom, atom], { ...ctxOver(fresh(), []), dice: loop.dice, loop });
    expect(fires(r.steps)).toBe(1);
    expect(r.steps.filter((st) => st.op === "resource_delta" && st.key === SPEND.key)).toEqual([SPEND]);
  });
});
