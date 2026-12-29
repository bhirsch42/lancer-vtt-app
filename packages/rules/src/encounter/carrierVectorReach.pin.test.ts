/**
 * The **anti-false-clear pin** — this project's teeth. Every OTHER file in the registry-derived
 * gather work proves those gathers are behavior-IDENTICAL to the hand-rolled ones (same steps,
 * same order). This file proves something different and load-bearing on its own: that for every
 * point in `TESTED_POINTS` below, EVERY carrier vector reachable at that point (per the real
 * fire-site audit — some points genuinely can't reach every vector, see the per-point comments
 * below) ACTUALLY fires a real clause through the real production fire path. Not `gatherXHandlers`
 * finding the handler in isolation — the WHOLE path: `resolve()`/`resolveLifecycleTrigger()`/
 * `resolveActionTakenTrigger()`/`resolveMoveTrigger()`/`resolveStatusLostHandlers()`/
 * `interpretEffect` (the `forced_save_declared` path), through to a landed step.
 *
 * **Why this matters more than the behavior-identical entry tests**: this codebase has repeatedly
 * shipped a false clear where a gather VECTOR existed and even had passing unit tests, but no
 * FIRE SITE actually composed it for a given point — `ms_type_i_flight_system`'s `turn_end`
 * clause (no system gather existed at all), the `pg_` pilot-gear reachability gap, the `jericho`
 * activation-merge gap, the `stay_of_execution` status-enumeration gap. Reachability is
 * `vocabulary × carrier-vector × fire-site`, and a NEW vector should cost one registry entry, not
 * N new fire-site threadings; THIS file is what makes "N new fire-site threadings" a
 * COMPILE-TIME-ADJACENT failure (a red test) instead of a silent gap discovered three projects
 * later. Corrupt it once (drop a vector from `gatherHandlersAt`/a fire site) and every case that
 * vector covers goes red — see this file's own closing describe block for the corrupt-run proof.
 *
 * **Carrier fixtures are hand-built `Combatant`s with the vector's REAL field set directly**
 * (`base.pilotEffectIds`/`base.equippedSystems`/`statuses`) — NOT `spawnMech`'d through the
 * compendium. This is NOT the `pilotEffectIds`-injection false-clear shape
 * (`entryReachability.ts`'s own doc): that anti-pattern is a SYSTEM/WEAPON id shoved into the
 * WRONG field (`pilotEffectIds`) to fake reachability. Here every id is set into the CORRECT field
 * for its own vector — a pilot-effect id into `pilotEffectIds`, a system id into
 * `equippedSystems`, a status name into `statuses` — exactly the shipped convention
 * `resolve.consumeCapEveryFiredPoint.test.ts` already uses for this same `FIRED_TRIGGER_POINTS`
 * set (its own `mech(id, { pilotEffectIds: [...] })` fixtures). `spawnMech`+compendium is how
 * PRODUCTION populates these fields; a hand-built fixture with the field set directly is the
 * standard, sanctioned way a unit-level pin proves the GATHER+FIRE mechanism without re-deriving
 * compendium/authoring correctness (a separate concern entirely).
 *
 * **Two vocabularies, don't conflate them.** The per-point names below (`on_hit`, `on_miss`,
 * `turn_start`, …) are the AUTHORING/schema trigger keys a pack author writes
 * (`effects/schema.ts`) and are what `TESTED_POINTS` enumerates. {@link FIRED_TRIGGER_POINTS}
 * is a different, coarser thing: **trigger FAMILIES**
 * (`attack`/`status`/`start_turn`/`end_turn`/`start_round`/`end_round`/`save`/`action`/`move`/…), not points — several points collapse
 * onto one family (`on_attack_declared`/`on_hit`/`on_crit`/`on_miss` all → `"attack"`). The
 * reconciliation test below compares the DEDUPED family set the tested points map to against
 * `FIRED_TRIGGER_POINTS`; it is not a point-for-point comparison, and this header's per-point
 * audit is finer-grained than the family list on purpose.
 *
 * **Per-point vector reach — audited against the real fire sites, not assumed:**
 *   - `on_attack_declared` (attacker): status, pilot, system — {@link fireAttackDeclared}.
 *   - `on_hit`/`on_crit` (attacker): pilot, system — NO status gather exists at either point
 *     (grep `resolve/attackTriggerFires.ts`: no `gatherStatusHandlers` call is ever filtered to
 *     `on_hit`/`on_crit` for the attacker side; a status-borne on-hit rider is a genuine,
 *     documented non-goal — see `fireHitTriggers`' own doc).
 *   - `on_miss`: status (TARGET only — attacker has no status gather here), pilot (BOTH sides),
 *     system (BOTH sides).
 *   - `on_status_lost`: status only, by DIRECT NAME LOOKUP ({@link gatherHandlersForLostStatus})
 *     — structurally not a combatant-vector walk at all, so pilot/system can never reach here
 *     (see that function's own doc + `resolve/triggers.ts`'s note on this fire site).
 *   - `turn_start`/`turn_end`/`round_start`/`round_end`, `on_action_taken`, `on_move`: status,
 *     pilot, system — all three, via {@link gatherHandlersAt} (the lifecycle points and
 *     on_action_taken) or the hand-composed-but-canonical-order gather ({@link resolveMoveTrigger}).
 *   - `on_damage_taken` (the damaged combatant): status, pilot, system — {@link
 *     resolveDamageTrigger}, the non-attack notification site only (`decisions/0175`).
 *   - `forced_save_declared`: status, pilot, system — {@link fireForcedSaveDeclared}
 *     (`effects/interpret.ts`), also re-pointed at `gatherHandlersAt`.
 *
 * **Two ADDITIONAL fire-site checks, below the `TESTED_POINTS` sweep**: the attack outcome's
 * offers (`outcomeReplacements` / `outcomeReactions`) are a separate gather mechanism entirely, outside both
 * `fireTrigger` and `gatherReaction` (`REGISTRY_CONSUMED_TRIGGER_POINTS`'s `"attack"` entry) —
 * Turret Attack (the SYSTEM vector, hit-side, `compileTurretOffers`) and Valiant Aid (the STATUS
 * vector, miss-side, `compileValiantAidOffers`). Neither joins `TESTED_POINTS` (this is not one of
 * the canonical families).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack, RequestDismount } from "@lancer-vtt/shared";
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
import { NeedsDecisionSignal } from "./effects/interpret";
import { TO_HIT_ACCEPT_OPTION, type ToHitReactionContext } from "./toHitReactionRegistry";
import { consultOutcome, consultReactions } from "./outcomeListeners.testing";
import { refereeSharedGateAction } from "./referee/refereeSharedGateAction";
import { observeTrackChanges } from "./referee/trackObserver";

const GM = "gm";
const MARKER_STATUS = "Fired Marker";
const FIRE_MARKER: EffectAtom = { op: "add_status", status: MARKER_STATUS, target: "self" };

function mech(
  id: string,
  over: Partial<Combatant["base"]> = {},
  opts: { statuses?: Combatant["statuses"] } = {},
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: opts.statuses ?? [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** Whether the marker `status_add` step landed on `carrierId` — the fire-through proof every case checks. */
function fired(steps: readonly ResolvedStep[], carrierId: string): boolean {
  return steps.some((s) => s.op === "status_add" && (s as { status?: string; target?: string }).status === MARKER_STATUS && (s as { target?: string }).target === carrierId);
}

/**
 * The `TriggerPoint` → `{on, match}` mapping this file's own `markerEntry` needs, kept as a small
 * local table (this file constructs NATIVE-shape clauses directly). Every marker clause is
 * UNCONDITIONAL (no `condition`), so the `match` alone must exactly gate it to its own real fire
 * moment, or a vector could falsely "reach" a fire site it wouldn't actually reach in production
 * (the exact false-clear class this pin exists to catch).
 */
function pointOnAndMatch(point: string): { on: string; match?: Record<string, unknown> } {
  switch (point) {
    case "round_start":
      return { on: "start_round" };
    case "round_end":
      return { on: "end_round" };
    case "turn_start":
      return { on: "start_turn" };
    case "turn_end":
      return { on: "end_turn" };
    case "on_attack_declared":
      return { on: "attack", match: { family: "attack", phase: "declared" } };
    case "on_hit":
      return { on: "attack", match: { family: "attack", hit: true } };
    case "on_crit":
      return { on: "attack", match: { family: "attack", crit: true } };
    case "on_miss":
      return { on: "attack", match: { family: "attack", hit: false } };
    case "on_status_lost":
      return { on: "status", match: { family: "status", change: "lost" } };
    case "forced_save_declared":
      return { on: "save", match: { family: "save", phase: "declared" } };
    case "on_move":
      return { on: "move" };
    case "on_trample":
      return { on: "trample" };
    case "on_damage_taken":
      return { on: "damage" };
    case "on_action_taken":
      return { on: "action" };
    case "on_aura":
      return { on: "aura", match: { family: "aura", moment: "turn_start" } };
    case "on_stress_taken":
      return { on: "track_damage", match: { family: "track_damage", track: "stress" } };
    case "on_heat_cleared":
      return { on: "heat", match: { family: "heat", cleared: true } };
    default:
      throw new Error(`pointOnAndMatch: unhandled point "${point}"`);
  }
}

/** A synthetic overlay entry: `entryId` carries one `triggered` clause at `point`, emitting {@link FIRE_MARKER}. */
function markerEntry(entryId: string, point: string): OverlayEntry {
  const { on, match } = pointOnAndMatch(point);
  return {
    id: entryId,
    effects: [{ kind: "triggered", on, ...(match !== undefined ? { match } : {}), effect: [FIRE_MARKER] } as OverlayEntry["effects"][number]],
  };
}

/**
 * The `on_trample`-only variant of {@link markerEntry}: emits the marker onto `target`, not
 * `self` — `on_trample` is the one point in this file where `self` (the carrier/mover) and
 * `target` (the crossed character) are genuinely DISTINCT combatants, so `FIRE_MARKER`'s
 * `target: "self"` would land on the wrong actor and falsely read as unreached.
 */
function markerEntryOnTarget(entryId: string): OverlayEntry {
  return {
    id: entryId,
    effects: [{ kind: "triggered", on: "trample", effect: [{ op: "add_status", status: MARKER_STATUS, target: "target" }] }],
  };
}

/** Attach `entryId` to `c` via the vector's OWN real carrier field — status/pilot/system, never a cross-vector hack. */
function withVector(c: Combatant, vector: "status" | "pilot" | "system", entryId: string): Combatant {
  if (vector === "status") return { ...c, statuses: [...c.statuses, { name: entryId, expiry: { kind: "until_removed" } }] };
  if (vector === "pilot") return { ...c, base: { ...c.base, pilotEffectIds: [...(c.base.pilotEffectIds ?? []), entryId] } };
  return { ...c, base: { ...c.base, equippedSystems: [...(c.base.equippedSystems ?? []), { id: entryId, instanceId: `system:${entryId}`, name: entryId }] } };
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

// ── the forward-looking reconciliation — mirrors resolve.consumeCapEveryFiredPoint.test.ts's
// own TESTED_POINTS pattern: a FUTURE new fire point fails here until it gets a case below. ──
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
// collapse onto the SAME family (on_attack_declared/on_hit/on_crit/on_miss → attack;
// each lifecycle point is its own family, word order flipped), so the reconciliation compares the
// DEDUPED family set each tested point maps to, not the raw point list itself.
test("TESTED_POINTS' families cover FIRED_TRIGGER_POINTS exactly — a future new fire point/family fails here until it gets a case", () => {
  const testedFamilies = [...new Set(TESTED_POINTS.map((p) => pointOnAndMatch(p).on))];
  expect([...testedFamilies].sort()).toEqual([...FIRED_TRIGGER_POINTS].sort());
});

// ── turn_start / turn_end / round_start / round_end — resolveLifecycleTrigger, all 3 vectors ──

function lifecyclePointCase(point: "turn_start" | "turn_end" | "round_start" | "round_end"): void {
  describe(`${point} — every registry vector reaches resolveLifecycleTrigger`, () => {
    for (const vector of ["status", "pilot", "system"] as const) {
      test(`${vector}-borne clause fires`, () => {
        const entryId = `entry_${point}_${vector}`;
        const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, point) };
        const c = withVector(mech("A"), vector, entryId);
        const s = arena(c);
        const r = resolveLifecycleTrigger({ state: s, point, carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
        expect(r).not.toBeNull();
        expect(fired(r!.steps, "A")).toBe(true);
      });
    }
  });
}
lifecyclePointCase("turn_start");
lifecyclePointCase("turn_end");
lifecyclePointCase("round_start");
lifecyclePointCase("round_end");

// ── on_stress_taken / on_heat_cleared — the referee's track observer, all 3 vectors ───────

for (const [point, to] of [["on_stress_taken", { stress: 3 }], ["on_heat_cleared", { heat: 0 }]] as const) {
  describe(`${point} — every registry vector reaches the track observer (ll1-features 8.3)`, () => {
    for (const vector of ["status", "pilot", "system"] as const) {
      test(`${vector}-borne clause fires`, () => {
        const entryId = `entry_${point}_${vector}`;
        const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, point) };
        const c = withVector(mech("A", { maxStress: 4 }), vector, entryId);
        const before = arena({ ...c, current: { ...c.current, stress: 4, heat: 3 } });
        const after = { ...before, combatants: { A: { ...before.combatants.A!, current: { ...before.combatants.A!.current, ...to } } } };
        const plan = observeTrackChanges({ before, plan: { entries: [], finalState: after }, ctx: { actorId: GM, dice: scriptedDiceSource([]), overlay } });
        expect(plan.finalState.combatants.A!.statuses.some((st) => st.name === MARKER_STATUS)).toBe(true);
      });
    }
  });
}

// ── on_action_taken — resolveActionTakenTrigger, all 3 vectors ────────────────────────────

describe("on_action_taken — every registry vector reaches resolveActionTakenTrigger", () => {
  for (const vector of ["status", "pilot", "system"] as const) {
    test(`${vector}-borne clause fires`, () => {
      const entryId = `entry_on_action_taken_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, "on_action_taken") };
      const c = withVector(mech("A"), vector, entryId);
      const s = arena(c);
      const r = resolveActionTakenTrigger({ state: s, carrierId: "A", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
      expect(r).not.toBeNull();
      expect(fired(r!.steps, "A")).toBe(true);
    });
  }
});

// ── on_move — resolveMoveTrigger, all 3 vectors (status must not be `optional`, which our
// marker clause isn't — the automatic non-optional on_move gather this fire site keeps) ──────

describe("on_move — every registry vector reaches resolveMoveTrigger", () => {
  for (const vector of ["status", "pilot", "system"] as const) {
    test(`${vector}-borne clause fires`, () => {
      const entryId = `entry_on_move_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, "on_move") };
      const c = withVector(mech("A"), vector, entryId);
      const s = arena(c);
      const r = resolveMoveTrigger({ state: s, carrierId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
      expect(r).not.toBeNull();
      expect(fired(r!.steps, "A")).toBe(true);
    });
  }
});

// ── on_trample — resolveTrampleTrigger, all 3 vectors on the MOVER, target bound to a DISTINCT
// crossed character (unlike on_move's carrier-aliased self=target — `npc-features-fielded-roster`
// Phase 5.1). The marker lands on "B" (the crossed character), never on "A" (the mover/carrier). ──

describe("on_trample — every registry vector reaches resolveTrampleTrigger", () => {
  for (const vector of ["status", "pilot", "system"] as const) {
    test(`${vector}-borne clause fires`, () => {
      const entryId = `entry_on_trample_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: markerEntryOnTarget(entryId) };
      const mover = withVector(mech("A"), vector, entryId);
      const s = arena(mover, mech("B"));
      const r = resolveTrampleTrigger({ state: s, moverId: "A", crossedId: "B", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
      expect(r).not.toBeNull();
      expect(fired(r!.steps, "B")).toBe(true);
    });
  }
});

// ── on_damage_taken — resolveDamageTrigger (the NON-attack notification site, `decisions/0175`),
// all 3 vectors on the damaged combatant. The attack-side gather (`compileAutomaticOutcome`) is a
// different site with a different reach (status + pilot) and is not what this case drives. ──────

describe("on_damage_taken — every registry vector reaches resolveDamageTrigger", () => {
  for (const vector of ["status", "pilot", "system"] as const) {
    test(`${vector}-borne clause fires`, () => {
      const entryId = `entry_on_damage_taken_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, "on_damage_taken") };
      const c = withVector(mech("A"), vector, entryId);
      const s = arena(c);
      const r = resolveDamageTrigger({ state: s, damagedId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
      expect(r).not.toBeNull();
      expect(fired(r!.steps, "A")).toBe(true);
    });
  }
});

// ── on_aura — resolveAuraTrigger, the SYSTEM vector only: the clause rides the entry that deployed
// the drone (`deployedFrom.entryId`), gathered by id, never a walk of the deployer's statuses or
// pilot effects. Target is the character in the field ("B"), distinct from the deployer ("A"). ──

describe("on_aura — the deploying entry reaches resolveAuraTrigger", () => {
  function fireAura(entryId: string): Resolved | null {
    const overlay = { ...SEED_OVERLAY, [entryId]: { id: entryId, effects: [{ kind: "triggered", on: "aura", match: { family: "aura", moment: "turn_start" }, effect: [{ op: "add_status", status: MARKER_STATUS, target: "target" }] }] } as OverlayEntry };
    const drone: Combatant = { ...mech("D"), kind: "drone", pos: squareCell(1, 0), auraProfile: { radius: 2 }, deployedFrom: { combatantId: "A", entryId, itemKey: `system:${entryId}` } };
    const s = arena(withVector({ ...mech("A"), pos: squareCell(9, 9) }, "system", entryId), { ...mech("B"), pos: squareCell(2, 0) }, drone);
    return resolveAuraTrigger({ state: s, droneId: "D", targetId: "B", moment: "turn_start", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
  }

  test("system-borne clause fires on the character in the field", () => {
    const r = fireAura("entry_on_aura_system");
    expect(r).not.toBeNull();
    expect(fired(r!.steps, "B")).toBe(true);
  });
});

// ── on_status_lost — resolveStatusLostHandlers, status ONLY (direct-name lookup, structurally
// not a combatant-vector walk — pilot/system have no path here at all, by design) ────────────

describe("on_status_lost — the reachable vector (status, by direct name lookup) fires resolveStatusLostHandlers", () => {
  test("status-borne clause fires (lookup by name — the combatant needn't even carry the status live)", () => {
    const entryId = "entry_on_status_lost_status";
    const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, "on_status_lost") };
    const s = arena(mech("A"));
    const r = resolveStatusLostHandlers({ reason: "expired", state: s, combatantId: "A", lost: [{ name: entryId }], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    expect(r).not.toBeNull();
    expect(fired(r!.steps, "A")).toBe(true);
  });
});

// ── forced_save_declared — interpretEffect's force_save path, all 3 vectors on the compelling
// actor (`fireForcedSaveDeclared`, re-pointed at gatherHandlersAt in Phase 2.2) ───────────────

describe("forced_save_declared — every registry vector reaches fireForcedSaveDeclared", () => {
  const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [] };
  for (const vector of ["status", "pilot", "system"] as const) {
    test(`${vector}-borne clause fires`, () => {
      const entryId = `entry_forced_save_declared_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, "forced_save_declared") };
      const a = withVector(mech("A"), vector, entryId);
      const s = arena(a, mech("B"));
      const ctx: EffectContext = { state: s, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([15]), overlay };
      const r = interpretEffect([atom], ctx);
      expect(fired(r.steps, "A")).toBe(true);
    });
  }
});

// ── on_attack_declared — resolve(), all 3 vectors on the attacker (fireAttackDeclared, still
// hand-composed — weapon → pilot → status → system — but every vector must still fire) ────────

describe("on_attack_declared — every registry vector reaches fireAttackDeclared (via resolve())", () => {
  const WEAPON: WeaponProfile = { id: "mw_pin_declared", name: "Pin Declared Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  for (const vector of ["status", "pilot", "system"] as const) {
    test(`${vector}-borne clause fires`, () => {
      const entryId = `entry_on_attack_declared_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, "on_attack_declared") };
      const a = withVector(mech("A", { weapons: [WEAPON] }), vector, entryId);
      const s = arena(a, mech("B", { evasion: 100 })); // guarantee a miss — on_attack_declared fires before the roll.
      const effects: EffectsConfig = { overlay };
      const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource([10])), actorId: "atk", effects }));
      expect(fired(r.steps, "A")).toBe(true);
    });
  }
});

// ── on_hit / on_crit — resolve(), pilot + system only on the attacker (NO status gather exists
// at either point — a genuine, documented non-goal) ──────────────────────────────────────────

function hitOrCritCase(point: "on_hit" | "on_crit"): void {
  const WEAPON: WeaponProfile = { id: `mw_pin_${point}`, name: `Pin ${point} Rifle`, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  // d20=15 + attackBonus 2 = 17 >= evasion 5 → hit, not a crit. d20=20 + attackBonus 2 = 22 → crit.
  const DICE = point === "on_hit" ? [15, 4] : [20, 3, 5];
  describe(`${point} — pilot + system reach the attacker fire site (via resolve())`, () => {
    for (const vector of ["pilot", "system"] as const) {
      test(`${vector}-borne clause fires`, () => {
        const entryId = `entry_${point}_${vector}`;
        const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, point) };
        const a = withVector(mech("A", { weapons: [WEAPON] }), vector, entryId);
        const s = arena(a, mech("B", { evasion: 5 }));
        const effects: EffectsConfig = { overlay };
        const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource(DICE)), actorId: "atk", effects }));
        expect(fired(r.steps, "A")).toBe(true);
      });
    }
  });
}
hitOrCritCase("on_hit");
hitOrCritCase("on_crit");

// ── the Markerlight rail — deliberately NOT covered here, and why ─────────────────────────────
//
// This file's question is narrow and specific: for a given `TriggerFamily`, does carrier-vector
// X (status/pilot/system) reach fire-site Y through the real production path at all — a
// reachability question, answered with UNCONDITIONAL marker clauses (`markerEntry` never sets
// `match.actionId`, on purpose — an unconditional clause is what proves "the vector reaches the
// site," with nothing else able to explain a miss). The Markerlight rail introduces NEITHER a
// new carrier vector NOR a new fire site: it fires off the SYSTEM vector at the ORDINARY on_hit
// fire site (`resolve()`), and `${point}-system` above (the `hitOrCritCase("on_hit")` case,
// vector `"system"`) already proves that exact vector→fire-site pair reaches a real `resolve()`
// call.
//
// What IS distinctive about that rail — `AttackMatch.actionId` discriminating WHICH of the
// carrier's attacks a system-borne clause fires on (composite-addressed, gated by
// `match.actionId`) — is a MATCH-VALUE question, not a vector-reachability question, and doesn't
// fit this file's model: every fixture here is a bare, unconditional clause with no `actionId`
// field at all. Bolting `actionId` support onto `markerEntry`/`withVector` here would duplicate,
// not extend, coverage that already exists and is already the regression pin for exactly this
// discrimination: `packs/core-rulebook/entries/systems/markerlight.test.ts` (the real
// authored entry, its intent sourced off `enumerateActions`, pinning composite+equipped/
// composite+unequipped/the over-grant negative) and `resolve.systemGrantedTechAttack.test.ts`
// (the engine-level guarded/unguarded pair). Corrupting either composite addressing or
// `gatherHandlers`' no-bare-fallback invariant reddens THOSE files, not this one — verified live
// (a temporary composite→bare fallback on `gatherHandlers` reddened the entry test's
// composite+unequipped and composite+equipped cases exactly as predicted, then was reverted).



// ── on_miss — resolve(), status (target only) + pilot/system (both sides) ─────────────────────

describe("on_miss — every reachable side/vector combination reaches resolve()", () => {
  const WEAPON: WeaponProfile = { id: "mw_pin_miss", name: "Pin Miss Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };
  const MISS_DICE = [1]; // d20=1 + attackBonus 2 = 3 < evasion 100 → miss, no damage draw.

  const cases: { side: "attacker" | "target"; vector: "status" | "pilot" | "system" }[] = [
    { side: "target", vector: "status" }, // the ONLY side on_miss ever gathers status off.
    { side: "attacker", vector: "pilot" },
    { side: "target", vector: "pilot" },
    { side: "attacker", vector: "system" },
    { side: "target", vector: "system" },
  ];

  for (const { side, vector } of cases) {
    test(`${side}-side ${vector}-borne clause fires`, () => {
      const entryId = `entry_on_miss_${side}_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: markerEntry(entryId, "on_miss") };
      let a = mech("A", { weapons: [WEAPON] });
      let b = mech("B", { evasion: 100 });
      if (side === "attacker") a = withVector(a, vector, entryId);
      else b = withVector(b, vector, entryId);
      const s = arena(a, b);
      const effects: EffectsConfig = { overlay };
      const r = resolved(resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource(MISS_DICE)), actorId: "atk", effects }));
      expect(fired(r.steps, side === "attacker" ? "A" : "B")).toBe(true);
    });
  }
});

// ── the attack outcome's reactions — outcomeReactions via compileTurretOffers: a gather mechanism
// outside BOTH `fireTrigger` and `gatherReaction` (`REGISTRY_CONSUMED_TRIGGER_POINTS`'s
// `"attack"` entry). Turret Attack is authored on the DEPLOYER's own equipped SYSTEM —
// status/pilot have no route into `compileTurretOffers` today, so this is a one-vector fire
// site, not a three-vector sweep like the lifecycle points above. Called directly (like
// `forced_save_declared`'s `interpretEffect` case above) rather than through the full
// `resolve()` attack-legality maze — this pin's concern is "does the vector reach the gather",
// which `compileTurretOffers` IS the real gather for (production's own call site is
// `outcomeReactions` in `toHitReactionRegistry.ts`, raised from `resolve/attack.ts`, unit-tested via
// `resolve.toHitReaction.test.ts`). ─────────

describe("the attack outcome's reactions — the system vector reaches compileTurretOffers", () => {
  test("a system-borne optional attack-family clause on the DEPLOYER compiles into a live offer and fires on accept", () => {
    const entryId = "entry_to_hit_reaction_system";
    const overlay = {
      ...SEED_OVERLAY,
      [entryId]: {
        id: entryId,
        effects: [
          {
            kind: "triggered" as const,
            on: "attack" as const,
            optional: true,
            name: "pin_reaction",
            match: { family: "attack" as const, hit: true },
            effect: [FIRE_MARKER],
          },
        ],
      },
    };
    const deployer = withVector({ ...mech("D"), pos: squareCell(0, 0) }, "system", entryId);
    const drone: Combatant = {
      id: "T",
      kind: "object",
      name: "T",
      base: { maxHp: 5, maxHeat: 0, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, attackBonus: 0, allegiance: "pc" },
      current: { hp: 5, heat: 0 },
      statuses: [],
      pos: squareCell(1, 0),
      objectGroupId: "D:turret_drones",
    };
    const attacker = { ...mech("A"), pos: squareCell(4, 0) };
    const target = { ...mech("B", { allegiance: "npc" }), pos: squareCell(10, 0) };
    // the outcome's offers open only during "acting" (mirrors `gatherReaction`'s own gate) —
    // the attacker must be the active unit.
    const s = unwrap(applyEncounter(arena(deployer, drone, attacker, target), { type: "activate_unit", actorId: GM, combatantId: "A" })).state;

    const ctx: ToHitReactionContext = {
      state: s,
      attacker: s.combatants["A"]!,
      target: s.combatants["B"]!,
      isHit: true,
      isCrit: false,
      choices: undefined,
      interactive: true,
      dice: scriptedDiceSource([]),
      overlay,
    };
    let caught: NeedsDecisionSignal | undefined;
    try {
      consultOutcome(ctx);
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    expect(caught!.who).toBe("D"); // the deployer — neither attacker nor target.

    const outcome = consultOutcome({ ...ctx, interactive: false, choices: { [caught!.promptId]: TO_HIT_ACCEPT_OPTION } });
    expect(fired(outcome.steps, "D")).toBe(true);
  });
});

// ── Valiant Aid — outcomeReplacements via compileValiantAidOffers: the STATUS vector,
// miss-side, gathered off the marked TARGET's own statuses and routed to `h.carrierSource` (the
// Exemplar who applied the mark) — a genuine THIRD combatant, neither the attacker nor the
// target. **This clause's compiler never calls `interpretEffect` on the clause's own `effect`
// array at all** (see `compileValiantAidOffers`'s own doc: the whole Valiant Aid consequence
// rides `ToHitReactionOutcome.reroll`, a bare signal, not an interpreted atom) — so unlike
// EVERY other fire site in this file, the shared `fired()`/`FIRE_MARKER` convention does not
// apply here (there is no atom to land, by construction, matching the real `t_exemplar:1`
// entry's own `effect: []`). The reach proof instead asserts the two-prompt halt chain
// (Exemplar first, then the ally's own reroll prompt) and the accept-path's real outcome
// shape (`spendReactionBy` + `reroll: true`). ─────────────────────────────────────────────

describe("Valiant Aid — the status vector reaches compileValiantAidOffers", () => {
  test("a status-borne optional attack-family clause on the TARGET, sourced by a third-party EXEMPLAR, compiles into a live two-prompt chain and signals reroll on both accepts", () => {
    const entryId = "entry_valiant_aid_status";
    const overlay = {
      ...SEED_OVERLAY,
      [entryId]: {
        id: entryId,
        effects: [
          {
            kind: "triggered" as const,
            on: "attack" as const,
            optional: true,
            name: "pin_valiant_aid",
            match: { family: "attack" as const, hit: false },
            effect: [], // mirrors the real Exemplar's Mark entry — no atom is ever interpreted on this path.
          },
        ],
      },
    };
    const exemplar = mech("X");
    const attacker = mech("A");
    const target: Combatant = {
      ...mech("B", { allegiance: "npc" }),
      statuses: [{ name: entryId, expiry: { kind: "until_removed" }, source: "X" }], // D5: the status vector's own carrierSource-threading field.
    };
    const s = unwrap(applyEncounter(arena(exemplar, attacker, target), { type: "activate_unit", actorId: GM, combatantId: "A" })).state;

    const ctx: ToHitReactionContext = {
      state: s,
      attacker: s.combatants["A"]!,
      target: s.combatants["B"]!,
      isHit: false, // Valiant Aid triggers on a MISS.
      isCrit: false,
      choices: undefined,
      interactive: true,
      dice: scriptedDiceSource([]),
      overlay,
    };

    let firstCaught: NeedsDecisionSignal | undefined;
    try {
      consultOutcome(ctx);
    } catch (e) {
      firstCaught = e as NeedsDecisionSignal;
    }
    expect(firstCaught).toBeInstanceOf(NeedsDecisionSignal);
    expect(firstCaught!.who).toBe("X"); // the Exemplar — neither the attacker nor the target.

    let secondCaught: NeedsDecisionSignal | undefined;
    try {
      consultOutcome({ ...ctx, choices: { [firstCaught!.promptId]: TO_HIT_ACCEPT_OPTION } });
    } catch (e) {
      secondCaught = e as NeedsDecisionSignal;
    }
    expect(secondCaught).toBeInstanceOf(NeedsDecisionSignal);
    expect(secondCaught!.who).toBe("A"); // the acting attacker — an ordinary same-actor prompt (D7).

    const outcome = consultOutcome({
      ...ctx,
      interactive: false,
      choices: { [firstCaught!.promptId]: TO_HIT_ACCEPT_OPTION, [secondCaught!.promptId]: TO_HIT_ACCEPT_OPTION },
    });
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "X", name: "pin_valiant_aid" }]);
    expect(outcome.reroll).toBe(true);
  });
});

// ── THE DISMOUNT FIRE SITE — `refereeSharedGateAction`, all 3 vectors, targeted at the
// SPAWNED PILOT ─────────────────────────────────────────────────────────────────────────────
//
// `on_action_taken` already had its three-vector case above, but that case drives
// `resolveActionTakenTrigger` DIRECTLY. This block exists because `refereeSharedGateAction`'s
// dismount arm is a SECOND production call site of that function — and a new fire site that no
// pin walks is EXACTLY the false-clear class this file exists to catch (the header's
// `ms_type_i_flight_system` / `pg_` pilot-gear precedents: a gather vector that existed, had
// passing unit tests, and was never composed by any real fire site).
//
// It also pins the one thing no other case here pins: the fired clause's `"target"` ref resolving
// to a combatant that DID NOT EXIST when the action was declared. Every other fire site in this
// file binds `target` to the carrier; Dismount binds it to the pilot the same command just minted.
// So the marker atom here is `target: "target"`, not this file's shared `FIRE_MARKER` (`"self"`),
// which would land on the mech under both the correct binding and a reverted one — green through
// the bug, which is the whole thing the pin must not be.

describe("the DISMOUNT fire site — every registry vector reaches refereeSharedGateAction, landing on the spawned pilot", () => {
  const PILOT_BLOCK = {
    callsign: "Ghost", name: "On-Foot Ghost", size: 0.5, hp: 7, armor: 0, evasion: 10, edef: 10,
    speed: 4, sensorRange: 5, save: 11, attackBonus: 1, weapons: [],
  };
  const TARGET_MARKER: EffectAtom = { op: "add_status", status: MARKER_STATUS, target: "target" };

  function dismountMarkerEntry(entryId: string): OverlayEntry {
    return {
      id: entryId,
      effects: [{ kind: "triggered", on: "action", match: { family: "action", actionId: "act_dismount" }, effect: [TARGET_MARKER] } as OverlayEntry["effects"][number]],
    };
  }

  for (const vector of ["status", "pilot", "system"] as const) {
    test(`${vector}-borne clause fires through the real dismount path onto atk:pilot`, () => {
      const entryId = `entry_dismount_${vector}`;
      const overlay = { ...SEED_OVERLAY, [entryId]: dismountMarkerEntry(entryId) };
      const carrier: Combatant = { ...withVector(mech("atk", { pilotBlock: PILOT_BLOCK }), vector, entryId), pos: squareCell(0, 0) };
      const s = arena(carrier);
      const plan = refereeSharedGateAction(
        s,
        { type: "request_dismount", actor: "atk", at: squareCell(1, 0) } as RequestDismount,
        { actorId: GM, dice: scriptedDiceSource([]), overlay },
      );
      expect(plan.rejection).toBeUndefined();
      const pilot = plan.finalState.combatants["atk:pilot"];
      expect(pilot).toBeDefined();
      expect(pilot!.statuses.some((st) => st.name === MARKER_STATUS)).toBe(true);
      // …and NOT on the carrier: the `primaryTarget` binding, not just "something fired".
      expect(plan.finalState.combatants["atk"]!.statuses.some((st) => st.name === MARKER_STATUS)).toBe(false);
    });
  }

  test("CONTROL: with no clause on any vector the same dismount lands no marker anywhere", () => {
    const carrier: Combatant = { ...mech("atk", { pilotBlock: PILOT_BLOCK }), pos: squareCell(0, 0) };
    const plan = refereeSharedGateAction(
      arena(carrier),
      { type: "request_dismount", actor: "atk", at: squareCell(1, 0) } as RequestDismount,
      { actorId: GM, dice: scriptedDiceSource([]), overlay: SEED_OVERLAY },
    );
    expect(plan.rejection).toBeUndefined();
    expect(Object.values(plan.finalState.combatants).some((c) => c.statuses.some((st) => st.name === MARKER_STATUS))).toBe(false);
  });
});
