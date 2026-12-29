/**
 * The per-turn and per-round counter resets the room applies as unconditional engine
 * bookkeeping — never gated on any authored content existing, since the facts they reset
 * (first-attack-this-turn, a granted allowance, a cost earmark, a 1/round cap) must read
 * correctly with zero pack content bound to any trigger point.
 */

import type { ApplyResolvedCommand, EncounterState, ResourceDeltaStep } from "@lancer-vtt/domain";
import {
  ATTACK_ORDINAL_RESOURCE,
  FREE_ACTION_USE_PREFIX,
  GRANTED_ACTION_ALLOWANCE_PREFIX,
  RESOURCE_CAP_PREFIX,
  sceneCapPrefix,
  ownTurnCapPrefix,
  turnCapPrefix,
  type ResourceCapCadence,
  TRAMPLE_SWEEP_RESOURCE,
  attacksDeclaredThisTurn,
} from "@lancer-vtt/domain";
import type { Resolved } from "./types";

// ── attack-ordinal reset — Phase D (`ll0-dsl-primitives-2`, `decisions/0085`) ──────

/**
 * Reset the per-turn **attack-ordinal** counter (`ATTACK_ORDINAL_RESOURCE`) for the ONE
 * combatant whose turn is starting — the native attack-family `match.firstAttackThisTurn`
 * fact's reset half. Rides the SAME `turn_start` choke point {@link resolveLifecycleTrigger}
 * fires authored content from (`encounterRoom.ts`'s `applyActivation`, called right beside
 * it), but is UNCONDITIONAL on any authored content existing: this is engine bookkeeping
 * (like the ordinal's own increment in {@link fireAttackDeclared}), not a gathered handler's
 * consequence — `firstAttackThisTurn` must read correctly even with zero pack content bound
 * to any trigger point.
 *
 * Emits a `resource_delta` step equal to `-current` (the carrier's own count) rather than a
 * `resource_set` to 0 — `resource_delta`'s floor-at-0 clamp (`applyResolved.ts`) makes this exact,
 * and its inverse (`+current`) round-trips undo without `resource_set`'s `prevAbsent` bookkeeping.
 *
 * Returns `null` when the ordinal is already 0 (the overwhelming common case — a combatant that
 * declared no attacks since its last reset, including every combatant's very first turn), so the
 * room skips applying/broadcasting a no-op resolution every single turn, mirroring
 * {@link resolveLifecycleTrigger}'s own no-op skip. Also `null` for a since-removed carrier
 * (defensive, mirrors `resolveLifecycleTrigger`'s own stale-carrier guard).
 *
 * Because this reset rides the fired `turn_start` point and the increment rides the fired
 * `on_attack_declared` point (both real, ordered log entries), the reset+increment sequence
 * reproduces identically on `room.replay()` — replay fires the same points in the same order, so
 * there is no separate turn-tracking state machine to keep in sync.
 */
export type ResolveAttackOrdinalResetArgs = {
  state: EncounterState;
  carrierId: string;
  actorId?: string;
};

export function resolveAttackOrdinalReset(args: ResolveAttackOrdinalResetArgs): Resolved | null {
  const { state, carrierId, actorId = "authority" } = args;
  const c = state.combatants[carrierId];
  if (!c) return null; // a carrier destroyed/removed earlier in the same hook chain — skip, never crash.
  const current = attacksDeclaredThisTurn(c.current.resources);
  if (current === 0) return null; // nothing to reset — the common case.
  const step: ResourceDeltaStep = {
    op: "resource_delta",
    target: carrierId,
    key: ATTACK_ORDINAL_RESOURCE,
    delta: -current,
  };
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps: [step],
    kind: "attack_ordinal_reset",
  };
  return { kind: "resolved", command, steps: [step], warnings: [] };
}

// ── trample-sweep reset — `npc-features-fielded-roster` Phase 5.1 ────────────────

/**
 * Reset the per-turn **Trample-sweep-spent** counter ({@link TRAMPLE_SWEEP_RESOURCE}) for the
 * ONE combatant whose turn is starting — RAW's "1/turn dealing … damage" reset half. Rides the
 * SAME `turn_start` choke point {@link resolveAttackOrdinalReset} resets at
 * (`referee/refereeCommand.ts`'s `driveActivation`, called right beside it), same UNCONDITIONAL
 * engine-bookkeeping posture: this must read correctly even for a combatant that never carries
 * Trampling, and even with zero pack content bound to `"trample"` at all.
 *
 * **Deliberately TURN-scoped, not the generic {@link RESOURCE_CAP_PREFIX} `"1/round"`
 * convention** — see {@link TRAMPLE_SWEEP_RESOURCE}'s own doc for why: an Elite's
 * `extraActivations` (this roster's own boss, the Prince, `npct_elite`) gives a carrier
 * multiple turns in one round, and each of those turns owes its own trample sweep.
 *
 * Emits a `resource_delta` step equal to `-current` (mirrors {@link resolveAttackOrdinalReset}'s
 * exact-clamp / clean-inverse rationale). Returns `null` when the counter is already 0 (the
 * overwhelming common case — every combatant that isn't Trampling, plus a Trampling mover on
 * its very first turn), so the room skips applying/broadcasting a no-op resolution every turn.
 * Also `null` for a since-removed carrier (defensive, mirrors {@link resolveAttackOrdinalReset}'s
 * own stale-carrier guard).
 */
export type ResolveTrampleSweepResetArgs = {
  state: EncounterState;
  carrierId: string;
  actorId?: string;
};

export function resolveTrampleSweepReset(args: ResolveTrampleSweepResetArgs): Resolved | null {
  const { state, carrierId, actorId = "authority" } = args;
  const c = state.combatants[carrierId];
  if (!c) return null;
  const current = c.current.resources?.[TRAMPLE_SWEEP_RESOURCE] ?? 0;
  if (current === 0) return null; // nothing to reset — the common case.
  const step: ResourceDeltaStep = {
    op: "resource_delta",
    target: carrierId,
    key: TRAMPLE_SWEEP_RESOURCE,
    delta: -current,
  };
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps: [step],
    kind: "trample_sweep_reset",
  };
  return { kind: "resolved", command, steps: [step], warnings: [] };
}

// ── granted-action-allowance reset — `LL0 DSL Primitives III`, P3 ────────────────

/**
 * Reset `carrierId`'s per-turn **granted-action-allowance** bonuses (`GRANTED_ACTION_ALLOWANCE_PREFIX`-
 * namespaced, `@lancer-vtt/domain`) — a `grant_action_allowance` DSL atom's reset half. Rides the
 * SAME fired `turn_start` choke point {@link resolveAttackOrdinalReset} resets at (`encounterRoom.ts`'s
 * `applyActivation`, called right beside it), same UNCONDITIONAL engine-bookkeeping posture (never
 * gated on authored content existing).
 *
 * **Unlike `resolveAttackOrdinalReset`'s one known key**, an unbounded number of DISTINCT action
 * ids can each carry their own bonus (a talent granting a bonus Skirmish, another granting a bonus
 * Barrage), so — mirroring {@link resolveResourceCapReset}'s exact shape, one level down (a single
 * carrier instead of a carrier list, since a grant is scoped to the ONE combatant whose own turn is
 * starting, not a round-wide sweep) — this SCANS `carrierId`'s `current.resources` for every
 * `GRANTED_ACTION_ALLOWANCE_PREFIX`-namespaced key rather than zeroing one hardcoded key.
 *
 * Emits one `resource_delta` step per key found, each equal to `-current` (the exact-clamp / clean-
 * inverse rationale both sibling resets share). Returns `null` when nothing needed resetting (the
 * overwhelming common case — no grant landed on this combatant since its last reset), so the room
 * skips applying/broadcasting a no-op resolution every turn.
 */
export type ResolveGrantedActionAllowanceResetArgs = {
  state: EncounterState;
  carrierId: string;
  actorId?: string;
};

export function resolveGrantedActionAllowanceReset(args: ResolveGrantedActionAllowanceResetArgs): Resolved | null {
  const { state, carrierId, actorId = "authority" } = args;
  const c = state.combatants[carrierId];
  if (!c) return null; // a carrier destroyed/removed earlier in the same hook chain — skip, never crash.
  const resources = c.current.resources;
  if (!resources) return null;
  const steps: ResourceDeltaStep[] = [];
  for (const [key, current] of Object.entries(resources)) {
    if (!key.startsWith(GRANTED_ACTION_ALLOWANCE_PREFIX)) continue;
    if (!current) continue; // already 0 — shouldn't occur (resource_delta floors+deletes at 0), defensive.
    steps.push({ op: "resource_delta", target: carrierId, key, delta: -current });
  }
  if (steps.length === 0) return null; // nothing to reset — the common case.
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps,
    kind: "granted_action_allowance_reset",
  };
  return { kind: "resolved", command, steps, warnings: [] };
}

// ── free-action-use (cost earmark) reset — `authored-action-overrides` Phase 1.1 ──────

/**
 * Sweep every held **cost earmark** (`grant_free_action_use`, `decisions/0119`) off `carrierId`
 * at the start of its own turn — an unused free Boost does not carry forward into a later turn.
 *
 * A verbatim structural mirror of {@link resolveGrantedActionAllowanceReset} one namespace over:
 * an unbounded number of distinct verbs can each carry their own earmark, so this SCANS for every
 * `FREE_ACTION_USE_PREFIX`-namespaced key rather than zeroing one hardcoded key, emits one
 * `resource_delta` of `-current` per key found (the exact-clamp / clean-inverse rationale every
 * sibling reset shares), and returns `null` when nothing needed resetting so the room skips
 * applying and broadcasting a no-op every turn.
 *
 * **This is a SEPARATE sweep rather than a widening of the allowance one**, because the two
 * namespaces mean different things (a bonus USE vs. a zero COST — see `FREE_ACTION_USE_PREFIX`)
 * and a carrier may hold both at once. Folding them into one prefix scan would make the reset
 * correct today and wrong the moment the deferred non-zero-cost dimension lands, which needs the
 * cost key to carry its target cost.
 */
export type ResolveFreeActionUseResetArgs = {
  state: EncounterState;
  carrierId: string;
  actorId?: string;
};

export function resolveFreeActionUseReset(args: ResolveFreeActionUseResetArgs): Resolved | null {
  const { state, carrierId, actorId = "authority" } = args;
  const c = state.combatants[carrierId];
  if (!c) return null; // a carrier destroyed/removed earlier in the same hook chain — skip, never crash.
  const resources = c.current.resources;
  if (!resources) return null;
  const steps: ResourceDeltaStep[] = [];
  for (const [key, current] of Object.entries(resources)) {
    if (!key.startsWith(FREE_ACTION_USE_PREFIX)) continue;
    if (!current) continue; // already 0 — shouldn't occur (resource_delta floors+deletes at 0), defensive.
    steps.push({ op: "resource_delta", target: carrierId, key, delta: -current });
  }
  if (steps.length === 0) return null; // nothing to reset — the common case.
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps,
    kind: "free_action_use_reset",
  };
  return { kind: "resolved", command, steps, warnings: [] };
}

// ── resource-cap reset — Phase E (`ll0-dsl-primitives-2`, `decisions/0085`) ───────────

/**
 * Reset EVERY `modifier_consume_resource_on_apply` counter (`RESOURCE_CAP_PREFIX`-namespaced,
 * `@lancer-vtt/domain`) for each of `carriers` — the shared "1/round" cap's reset half
 * (vanguard/centimane/tactician/hunter). Rides the SAME fired `round_start` choke point
 * {@link resolveLifecycleTrigger} fires authored content from (`encounterRoom.ts`'s
 * `applyEndRound`, called right beside it), but is UNCONDITIONAL on any authored content
 * existing — mirrors {@link resolveAttackOrdinalReset}'s own posture: this is engine
 * bookkeeping (a capped clause must read correctly even with zero pack content bound to any
 * trigger point), not a gathered handler's consequence.
 *
 * **Unlike `resolveAttackOrdinalReset`'s one known key**, an unbounded number of DISTINCT
 * capped clauses can coexist on one combatant (two different capped talents), so this
 * SCANS each carrier's `current.resources` for every `RESOURCE_CAP_PREFIX`-namespaced key
 * rather than zeroing one hardcoded key — the namespace-prefix convention `ResourceCap`'s
 * own doc describes.
 *
 * Emits one `resource_delta` step per (carrier, key) pair found, each equal to `-current`
 * (mirrors `resolveAttackOrdinalReset`'s exact-clamp / clean-inverse rationale). Returns
 * `null` when nothing needed resetting across every carrier (the overwhelming common case —
 * no combatant spent a capped clause since the last reset), so the room skips
 * applying/broadcasting a no-op resolution every round.
 *
 * Because this reset rides the fired `round_start` point and each consume rides the fired
 * point its clause fires at (`on_hit`/`on_crit`/… via `fireTrigger`, or the modifier fold
 * inside an attack resolution), the reset+consume sequence reproduces identically on
 * `room.replay()` — replay fires the same points in the same order, so there is no separate
 * cadence-tracking state machine to keep in sync.
 */
export type ResolveResourceCapResetArgs = {
  state: EncounterState;
  carriers: readonly string[];
  actorId?: string;
  /**
   * `"own_turn"` sweeps only the `"own_turn"`-cadence counters (`ownTurnCapPrefix()`), for the one
   * carrier whose turn is starting — `refereeCommand.ts`'s `driveActivation` runs it beside the
   * attack-ordinal reset. `"turn"` sweeps only the `"turn"`-cadence counters, for every carrier, at
   * each turn start. Absent sweeps every capped counter but the `"scene"` ones, the `round_start`
   * reset. `"scene"` counters have no sweep: they last the encounter.
   */
  per?: ResourceCapCadence;
};

export function resolveResourceCapReset(args: ResolveResourceCapResetArgs): Resolved | null {
  const { state, carriers, actorId = "authority", per } = args;
  if (per === "scene") return null;
  const prefix = per === "own_turn" ? ownTurnCapPrefix() : per === "turn" ? turnCapPrefix() : RESOURCE_CAP_PREFIX;
  const scenePrefix = sceneCapPrefix();
  const steps: ResourceDeltaStep[] = [];
  for (const carrierId of carriers) {
    const c = state.combatants[carrierId];
    if (!c) continue; // a carrier destroyed/removed earlier in the same hook chain — skip, never crash.
    const resources = c.current.resources;
    if (!resources) continue;
    for (const [key, current] of Object.entries(resources)) {
      if (!key.startsWith(prefix) || key.startsWith(scenePrefix)) continue;
      if (!current) continue; // already 0 — shouldn't occur (resource_delta floors+deletes at 0), defensive.
      steps.push({ op: "resource_delta", target: carrierId, key, delta: -current });
    }
  }
  if (steps.length === 0) return null; // nothing to reset — the common case.
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps,
    kind: "resource_cap_reset",
  };
  return { kind: "resolved", command, steps, warnings: [] };
}
