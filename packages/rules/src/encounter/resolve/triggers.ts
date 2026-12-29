/**
 * The trigger-bus fire points the ROOM drives rather than an attack: a just-removed status's
 * own handlers, the four turn/round lifecycle points, an action having been taken, and a
 * completed move.
 */

import type { ApplyResolvedCommand, Cell, DamageType, EarmarkVerb, EncounterState, ResolvedStep } from "@lancer-vtt/domain";
import { worldFor } from "@lancer-vtt/domain";
import type { AuraMoment, ForcedAttackRequest, LoadedOverlay, RoundEvent, TurnEvent } from "../effects";
import { capUseSteps, reactionLedger, settledReactions } from "../events/gameEvents";
import { scratchOf } from "../events/loop";
import {
  SEED_OVERLAY,
  combatantEffectIds,
  fireTrigger,
  gatherAreaHandlers,
  gatherAuraHandlers,
  gatherHandlersAt,
  gatherHandlersForLostStatus,
  gatherPilotHandlers,
  gatherStatusHandlers,
  gatherSystemHandlers,
  promptingChoices,
  recordedChoices,
  staticHandlers,
} from "../effects";
import { liveAuraOf } from "../aura";
import type { InputSource, Resolved } from "./types";
import type { InterceptSink } from "../nonAttackIntercept";

// ── on_status_lost handlers — seam 1a (`decisions/0055`, `reactive-defenses-content` P1) ──

/** One status the duration bus just removed — the name (+ its `source`, unused here but carried for symmetry with `StatusRemoveStep`). */
export type LostStatus = { name: string; source?: string };

/**
 * Fire the `on_status_lost` handlers a JUST-REMOVED status's own overlay entry declares
 * (`decisions/0055` seam 1, `reactive-defenses-content` P1, decision 6) — Stay of
 * Execution's "then STUNNED" clause is the first real consumer. Gathered by DIRECT id
 * lookup ({@link gatherHandlersForLostStatus}), not a scan of `combatantId`'s *current*
 * statuses (the lost status is already gone from there by design — see decision 6's
 * ordering below).
 *
 * **Call this AFTER the `status_remove` step(s) have committed** (`state` must be the
 * POST-removal state) — a cleanup listener lands the removal, THEN
 * `referee/durationCleanup.ts` calls this with the post-removal state and the removed names. This ordering is what lets
 * Stay of Execution's own damage/status immunity be GONE by the time its `on_status_lost`
 * → Stunned handler fires (the facet can't block its own follow-up add).
 *
 * Fires via the SAME `fireTrigger`/`interpretEffect` path every other trigger point uses
 * (D8 generation order, D9 condition-gating) — `"on_status_lost"` graduates out of the
 * INERT bucket by being added to {@link FIRED_TRIGGER_POINTS} in this same change.
 * Returns `null` when nothing fired (no lost status carries a matching handler) — the
 * common case, so the room skips applying/broadcasting a no-op resolution.
 *
 * **Out of `gatherHandlersAt`'s scope by construction** (Phase 2.2, `effects-gather-
 * generalization`) — `gatherHandlersAt` composes a *combatant's* registry-vector walk
 * (status/pilot/system all keyed on `carrierId`); this fires off a single NAMED status's
 * overlay entry directly, with no combatant walk at all (the lost status is already gone
 * from `combatantId`'s live `statuses`, per the doc above) — there's no vector to compose.
 */
export type ResolveStatusLostHandlersArgs = {
  state: EncounterState;
  combatantId: string;
  lost: readonly LostStatus[];
  /** Why they went (`event-engine-lifecycle` D5): `expired` for a cleanup listener's removal. Authored lost clauses match on it. */
  reason: "expired" | "removed";
  input: InputSource;
  overlay?: LoadedOverlay;
  actorId?: string;
};

export function resolveStatusLostHandlers(args: ResolveStatusLostHandlersArgs): Resolved | null {
  const { state, combatantId, lost, reason, input, overlay = SEED_OVERLAY, actorId = "authority" } = args;
  if (lost.length === 0) return null;
  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  // LL0 DSL Primitives III, P2.5, gap-1 (widened): mirrors `resolveSingleTarget`'s own
  // `consumedResourceCaps` accumulator — `on_status_lost` is a real `fireTrigger` call site
  // (`FIRED_TRIGGER_POINTS`) and `fireTrigger` computes `consumedCaps` for it exactly like
  // on_hit/on_crit/on_miss, but this function used to drop it on the floor the same way
  // `fireAttackDeclared` did, discovered while pinning every fired point against the gap-1
  // regression class. See `firedTriggerPoints.pin.test.ts`'s "every fired point folds
  // consumedCaps" describe block for the empirical proof.
  const consumedResourceCaps: { carrier: string; key: string }[] = [];
  for (const { name, source } of lost) {
    const handlers = gatherHandlersForLostStatus(combatantId, name, overlay);
    if (handlers.length === 0) continue;
    const fired = fireTrigger("status", staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
      state,
      primaryTarget: combatantId,
      dice: input.dice,
      overlay,
      event: { family: "status", change: "lost", status: name, reason, ...(source !== undefined ? { source } : {}) },
    });
    steps.push(...fired.steps);
    warnings.push(...fired.warnings);
    consumedResourceCaps.push(...fired.consumedCaps);
  }
  if (steps.length === 0) return null;
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps,
    kind: "status_lost_handler",
  };
  const resourceCapConsumeSteps = capUseSteps(consumedResourceCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps,
    warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
  };
}

// ── lifecycle trigger handlers — Phase A (`ll0-dsl-primitives-2`, `decisions/0085`) ──

/**
 * The four room-driven lifecycle points Phase A wires (as opposed to `on_attack_declared`, fired
 * inside `resolve` itself — see {@link fireAttackDeclared}). Internal, never authored: the
 * authored families spell the same moments the other way round (`start_turn`, not
 * `turn_start`). {@link lifecycleEventFor} is the one map between the two.
 */
export type LifecycleTriggerPoint = "turn_start" | "turn_end" | "round_start" | "round_end";

/**
 * Fire a lifecycle {@link LifecycleTriggerPoint} (`turn_start`/`turn_end`/`round_start`/`round_end`)
 * for one or more **carriers** (`ll0-dsl-primitives-2` Phase A, `decisions/0085`) — the room's
 * generalized sibling of {@link resolveStatusLostHandlers}, for the four points the room's own
 * turn/round-advance hooks drive rather than an attack. `turn_start`/`turn_end` fire for the
 * ONE activating/ending unit (`carriers` is a singleton); `round_start`/`round_end` fire for
 * EVERY combatant in the encounter (a round boundary isn't carrier-specific), so the caller passes every id.
 *
 * **Each carrier is both `self` and the natural `target`** (the Phase-A gotcha, `triggerBus.ts`
 * `FireContext` doc) — no `attacker` is threaded (there is no attacker at a lifecycle point,
 * matching {@link resolveStatusLostHandlers}'s own shape). Gathers the carrier's status-borne
 * handlers ({@link gatherStatusHandlers}, already point-agnostic) AND pilot-effect-borne
 * handlers ({@link gatherPilotHandlers}) — the two authoring vectors realistic lifecycle content
 * rides (a status with a "your turn starts" clause, a talent/core-bonus with a per-round reset)
 * — mirroring `on_attack_declared`'s same two-source gather (see {@link fireAttackDeclared}),
 * minus the weapon-borne source (no weapon is "in play" at a lifecycle moment).
 *
 * Returns `null` when nothing fired (the overwhelming common case today — the content
 * inventory found zero pack/seed content bound to these points yet), so the room skips
 * applying/broadcasting a no-op resolution, exactly like {@link resolveStatusLostHandlers}.
 */
export type ResolveLifecycleTriggerArgs = {
  state: EncounterState;
  point: LifecycleTriggerPoint;
  /** The carrier(s) to fire for — a singleton for turn_start/turn_end, every combatant id for round_start/round_end. */
  carriers: readonly string[];
  input: InputSource;
  overlay?: LoadedOverlay;
  actorId?: string;
  /** Recorded prompt answers for a clause's `choose`/`choose_from_area` (Panopticon's free Lock On at turn end). */
  choices?: Record<string, string>;
  /** Interactive mode: an unanswered prompt throws `NeedsDecisionSignal` instead of taking the first option. */
  interactive?: boolean;
};

/**
 * The typed event payload for a lifecycle fire, and the ONE map from the internal
 * {@link LifecycleTriggerPoint} to the authored family name. **Word-order trap:** the point is
 * `turn_start`, the family is `start_turn` (the developer's authored phrasing); the point enum
 * is internal plumbing and never authored. Don't add a second point-to-family lookup beside
 * this one.
 */
function lifecycleEventFor(point: LifecycleTriggerPoint): TurnEvent | RoundEvent {
  switch (point) {
    case "turn_start":
      return { family: "start_turn" };
    case "turn_end":
      return { family: "end_turn" };
    case "round_start":
      return { family: "start_round" };
    case "round_end":
      return { family: "end_round" };
  }
}

export function resolveLifecycleTrigger(args: ResolveLifecycleTriggerArgs): Resolved | null {
  const { state, point, carriers, input, overlay = SEED_OVERLAY, actorId = "authority", choices, interactive } = args;
  const choiceSource = interactive ? promptingChoices(choices) : recordedChoices(choices);
  const steps: ResolvedStep[] = [];
  const warnings: string[] = [];
  // LL0 DSL Primitives III, P2.5, gap-1 (widened) — see `resolveStatusLostHandlers`'s matching
  // comment; the four lifecycle points had the SAME `consumedCaps`-dropping gap.
  const consumedResourceCaps: { carrier: string; key: string }[] = [];
  for (const carrierId of carriers) {
    const c = state.combatants[carrierId];
    if (!c) continue; // a carrier destroyed/removed earlier in the same hook chain — skip, never crash.
    // Phase 2.2 (`effects-gather-generalization`): re-pointed at the composed
    // `gatherHandlersAt` — this loop's per-carrier order was already status → pilot → system,
    // matching `CARRIER_VECTORS`' canonical order (verified against the pre-registry code
    // above; see `gatherHandlersAt`'s own doc for the ms_type_i history this system slice fixed).
    // `trigger-event-families` Phase 2 A2: `point` (`turn_start`/`turn_end`/`round_start`/
    // `round_end`) is no longer itself a valid `fireTrigger` argument — compute the event ONCE
    // (`lifecycleEventFor`) and read its `.family` for BOTH the gather and the fire, so the two
    // stay in lockstep by construction (never two separate point→family lookups that could drift).
    const event = lifecycleEventFor(point);
    const handlers = gatherHandlersAt({ state: scratchOf(input.loop, state), carrierId, overlay, family: event.family });
    if (handlers.length === 0) continue;
    const fired = fireTrigger(event.family, staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
      state,
      primaryTarget: carrierId,
      dice: input.dice,
      overlay,
      event,
      ...(choiceSource !== undefined ? { choices: choiceSource } : {}),
    });
    steps.push(...fired.steps);
    warnings.push(...fired.warnings);
    consumedResourceCaps.push(...fired.consumedCaps);
  }
  // Drops `warnings` too: an advisory-only turn-edge clause never reaches the table. No shipped
  // clause is advisory-only (Regenerator and Winged both emit steps).
  if (steps.length === 0) return null;
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps,
    kind: "lifecycle_trigger",
  };
  const resourceCapConsumeSteps = capUseSteps(consumedResourceCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps,
    warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
  };
}

// ── action-taken trigger — Phase P3 (`LL0 DSL Primitives V`, `decisions/0087`) ────

/**
 * Fire `on_action_taken` for the ONE combatant `carrierId` that just took action `actionId`
 * (`LL0 DSL Primitives V`, P3, `decisions/0087` — reversing `decisions/0085`'s exclusion of
 * `action_taken_trigger`). Mirrors {@link resolveLifecycleTrigger} exactly (same three gather
 * vectors — status/pilot/system-borne handlers — same fire/apply shape), narrowed to a
 * SINGLE carrier and a single fixed point, since (unlike a lifecycle boundary) an action is
 * always taken by exactly one combatant.
 *
 * **Caller contract (the seam `decisions/0085` declined to build):** the reducer is pure and
 * cannot call the effect-interpreting bus, so this is called from the ROOM (`backend/src/
 * encounterRoom.ts`'s `fireActionTaken`) AFTER the action-economy command that spent/granted
 * the action has already committed — `carrierId`/`actionId` are read off the COMMITTED
 * command, never derived inside a reducer case. The room wires this beside the scattered
 * chokepoints `decisions/0085`'s rot-check found: `boost`, `grant_overcharge`, `prepare`'s
 * readied-action stamp, and the generic `spend_action.actionId` bump (`packages/domain/src/
 * encounter/reducer.ts`) — see `fireActionTaken`'s own doc for exactly which of those this
 * engine session wires and which are a documented, deliberate scope boundary.
 *
 * **Replay-safe by the same argument every OTHER fired point here is**: this function is a
 * PURE, deterministic derivation from `(state, carrierId, actionId)` — the caller passes the
 * SAME `actionId` on replay as it did live (both reads come off the SAME committed command,
 * which replay re-applies in the SAME order), so the fired steps reproduce identically. There
 * is no separate action-taken tracking state to drift out of sync.
 *
 * Returns `null` when nothing fired (no carrier handler bound to `on_action_taken` — the
 * overwhelming common case today, zero pack content authored against it yet), so the room
 * skips applying/broadcasting a no-op resolution, exactly like {@link resolveLifecycleTrigger}.
 */
export type ResolveActionTakenTriggerArgs = {
  state: EncounterState;
  /** The combatant that just took the action. */
  carrierId: string;
  /** The taken action's catalog id (`"boost"`, `"overcharge"`, `"ram"`, …) — the SAME id `spend_action.actionId`/`actionIdForIntent` use. */
  actionId: string;
  /** The pre-collapse RAW verb, when the action is one (`ActionEvent.verb`): a Lock On is `actionId: "quick_tech"`, `verb: "lock_on"`. */
  verb?: EarmarkVerb;
  input: InputSource;
  overlay?: LoadedOverlay;
  actorId?: string;
  /**
   * Recorded `requiresOptIn` checkbox answers for this fire (`optional-effect-prompts` Phase 4
   * Slice 1) — the raw `"optIn:" + name → "true"` map, same shape as `RequestAttack.choices`.
   * Converted to a `ChoiceSource` via `recordedChoices` below (never `promptingChoices` — this
   * path must not introduce a new halt, `decisions/0094`). Absent/empty declines every
   * `requiresOptIn` clause here (D5's fail-closed default), unchanged from before this field existed.
   */
  choices?: Record<string, string>;
  /**
   * The combatant a fired clause's `"target"` actor-ref resolves to, **defaulting to
   * `carrierId`** (`fielded-black-thumb-authoring` Phase 1.1) — every pre-existing caller omits
   * it and is therefore bit-for-bit unchanged.
   *
   * **Why an override exists at all.** `fireTrigger` binds `target: fire.primaryTarget ??
   * h.source` — at a non-attack family the carrier IS the target, the designed binding
   * `decisions/0116` §2 calibrates. That holds for every action a combatant takes *to itself*
   * (`boost`, `overcharge`, `prepare`). It does **not** hold for **Dismount**, the one action
   * whose whole effect is to MINT A SECOND COMBATANT: Black Thumb rank 1's "when you DISMOUNT,
   * your pilot gains a personal shield" is carried by the **mech** (`base.pilotEffectIds`, so
   * the mech is `self`/`carrierId`) but must land on the **just-spawned on-foot pilot**. Without
   * this field the clause's `add_status{target:"target"}` lands on the dismounting mech instead.
   *
   * Deliberately NOT a widening of `carrierId`: the gather vector, the handler ordering and the
   * `self` binding all still key on the carrier — only the `"target"` ref moves. See
   * `refereeSharedGateAction`'s dismount arm for the sole caller that passes it.
   */
  primaryTarget?: string;
};

export function resolveActionTakenTrigger(args: ResolveActionTakenTriggerArgs): Resolved | null {
  const { state, carrierId, actionId, verb, input, overlay = SEED_OVERLAY, actorId = "authority", choices, primaryTarget } = args;
  const c = state.combatants[carrierId];
  if (!c) return null; // a since-removed carrier (defensive, mirrors resolveLifecycleTrigger's own guard).
  // Phase 2.2 (`effects-gather-generalization`): re-pointed at `gatherHandlersAt` — same
  // status → pilot → system order as the pre-registry three-call gather it replaces.
  const handlers = gatherHandlersAt({ state: scratchOf(input.loop, state), carrierId, overlay, family: "action" });
  if (handlers.length === 0) return null;
  const fired = fireTrigger("action", staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
    state,
    // Defaults to the carrier — see {@link ResolveActionTakenTriggerArgs.primaryTarget} for the
    // one action (Dismount) whose fired clause must land on a DIFFERENT combatant than its carrier.
    primaryTarget: primaryTarget ?? carrierId,
    dice: input.dice,
    overlay,
    event: { family: "action", actionId, ...(verb !== undefined ? { verb } : {}) },
    choices: recordedChoices(choices),
  });
  if (fired.steps.length === 0) return null;
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps: fired.steps,
    kind: "action_taken_trigger",
  };
  const resourceCapConsumeSteps = capUseSteps(fired.consumedCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps: fired.steps,
    warnings: fired.warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
  };
}

// ── move trigger — `reaction-interrupt-window` Phase 2 ────────────────────────────

/**
 * Fire the `"move"` family for the ONE combatant `carrierId` that just cleared the movement
 * checkpoint. Mirrors {@link resolveActionTakenTrigger} exactly (same three gather vectors, same
 * fire/apply shape), narrowed to a single carrier, since a declared move has exactly one mover.
 *
 * **Caller contract:** the reducer is pure and cannot call the effect-interpreting bus, so this
 * is called from the ROOM's `fireMoveTrigger`, at the same pre-move checkpoint the built-in
 * Overwatch offer gathers at — a SIBLING to that offer, never nested inside it. The ordering
 * matters: the Overwatch gather can halt and resume across several `applyMoveIntent` re-entries
 * for one logical move, and this fire must run exactly once, so it runs only after that gather
 * has fully cleared.
 *
 * **Replay-safe** for the same reason `resolveActionTakenTrigger` is: a pure derivation from
 * `(state, carrierId)`, where the caller derives `carrierId` from the same committed
 * `request_move` intent replay re-applies in the same order.
 *
 * **`distance` is the spaces the route walks** (`declaredMove.spaces`, `landing-zone-full-automation`
 * Q6), so a mover that detours round a corner has moved every space it walked; spaces, not
 * movement cost (`decisions/0195` point 4). A caller with no route falls back to the straight
 * `world.distance(from, to)`. `declaredMove.path` is the matching mid-path fact:
 * the committed anchor sequence from `movePathAnchors` against the pre-move state, the same A*
 * over the same movement context the `move_token` reducer walks for its own engagement-stop
 * test. Both are optional — a caller with no declared move or no legal path in scope omits them,
 * and a handler's `match: { family: "move", distance: {...} }` then reads as no match.
 *
 * Returns `null` when nothing fired, so the room skips applying and broadcasting a no-op.
 */
export type ResolveMoveTriggerArgs = {
  state: EncounterState;
  /** The combatant that just moved (the checkpoint's mover). */
  carrierId: string;
  input: InputSource;
  overlay?: LoadedOverlay;
  actorId?: string;
  /**
   * The checkpoint's declared move (`reaction-interrupt-window` Phase 4) — `from`/`to`
   * cells, used ONLY to compute the move-family event's `distance`. Omitted by a
   * caller with no declared move in scope (defensive/legacy call sites); the fired
   * handler's `match: { family: "move", distance: {...} }` then reads as no match,
   * mirroring every other resolution-scoped fact's absent-means-false convention.
   */
  declaredMove?: {
    from: Cell;
    to: Cell;
    /**
     * The committed anchor path (`from` first, `to` last) from `movePathAnchors` against the
     * PRE-move state (`terraformer-encounter` Phase 2.2) — threaded straight onto the
     * move-family event's `path`. Omitted when the caller has no legal path in scope.
     */
    path?: readonly Cell[];
    /**
     * The spaces the route walks (`landing-zone-full-automation` Q6: a move's distance is its
     * whole path, never the straight from-to line; for a Covering Fire split, the whole movement's).
     * Absent only when there is no route, and then `distance` is the straight-line measure.
     */
    spaces?: number;
    /** `false` for a walk someone else caused (Puppet System), so a "voluntarily move" clause skips it. Absent → voluntary. */
    voluntary?: false;
  };
};

export function resolveMoveTrigger(args: ResolveMoveTriggerArgs): Resolved | null {
  const { state, carrierId, input, overlay = SEED_OVERLAY, actorId = "authority", declaredMove } = args;
  const c = state.combatants[carrierId];
  if (!c) return null; // a since-removed carrier (defensive, mirrors resolveActionTakenTrigger's own guard).
  // Order-boundary (Phase 2.2, `effects-gather-generalization`): NOT `gatherHandlersAt` — this
  // site's per-carrier order (status → pilot → system) IS canonical, but it needs an extra
  // `optional !== true` exclusion applied to the STATUS slice only (see below); `gatherHandlersAt`
  // composes all three vectors into one merged list with no per-vector filter hook, so applying
  // that exclusion after composing would ALSO drop a hypothetical optional pilot/system on_move
  // handler that today still auto-fires — a real (if currently unobserved) behavior change. Stays
  // hand-composed rather than widening the exclusion's scope to force the fit.
  const handlers = [
    // `third-party-reaction-offer` Phase 2: exclude `optional: true` on_move clauses from this
    // AUTOMATIC fire — mirrors `reactionRegistry.ts`'s identical on_damage_taken automatic/
    // optional split. An optional on_move clause is a REACTION OFFER to a third party
    // (`checkpointRegistry.ts`'s authored move-checkpoint offer compiler gathers it instead, off
    // the SAME `gatherStatusHandlers` call, filtered the other way), never an unconditional
    // trigger-bus consequence — so it must not ALSO auto-fire here just because it shares the
    // `on_move` trigger point with the non-optional self-clear clause (`Covering Fire Mark`'s
    // shipped "moved more than 1 space" auto-clear).
    ...gatherStatusHandlers(scratchOf(input.loop, state), carrierId, overlay).filter((h) => h.effect.on === "move" && h.effect.optional !== true),
    ...gatherPilotHandlers({
      carrierId,
      pilotEffectIds: combatantEffectIds(c),
      overlay,
      family: "move",
    }),
    ...gatherSystemHandlers({ state, carrierId, overlay, family: "move" }),
    // A bystander clause is a watcher's reaction to SOMEONE ELSE's move (`../observedMove.ts`),
    // never its own carrier's.
  ].filter((h) => h.effect.bystander !== true);
  if (handlers.length === 0) return null;
  const fired = fireTrigger("move", staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
    state,
    primaryTarget: carrierId,
    dice: input.dice,
    overlay,
    ...(declaredMove !== undefined
      ? {
          event: {
            family: "move" as const,
            distance: declaredMove.spaces ?? worldFor(state).distance(declaredMove.from, declaredMove.to),
            from: declaredMove.from,
            to: declaredMove.to,
            voluntary: declaredMove.voluntary ?? true,
            ...(declaredMove.path !== undefined ? { path: declaredMove.path } : {}),
          },
        }
      : {}),
  });
  if (fired.steps.length === 0) return null;
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps: fired.steps,
    kind: "move_trigger",
  };
  const resourceCapConsumeSteps = capUseSteps(fired.consumedCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps: fired.steps,
    warnings: fired.warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
  };
}

// ── trample trigger — `npc-features-fielded-roster` Phase 5.1 ──────────────────────────

/**
 * Fire the `"trample"` family for the ONE character `crossedId` a Trampling mover's committed
 * path crossed — `self` = `moverId` (the CARRIER of the Trample clause, `h.source`), `target` =
 * `crossedId` (`fire.primaryTarget`, per `triggerBus.ts`'s `ctx.actors` binding). This is the
 * `"attack"`-shaped binding, not `"move"`'s carrier-aliased one: `self` and `target` are
 * genuinely distinct combatants.
 *
 * **Caller contract, mirroring {@link resolveMoveTrigger}'s own**: called from `referee/
 * moveFollowups.ts`'s `trampleInto`, ONCE PER crossed character, after the committed
 * `move_token`/sweep has been derived — never from the pure reducer. The once-per-TURN cap on
 * the SWEEP as a whole (RAW "1/turn") is NOT this function's job: `trampleInto` checks {@link
 * import("@lancer-vtt/domain").hasSweptTrampleThisTurn} once, before calling this for any
 * crossed character, and marks the sweep spent once for the whole batch — see that function's
 * own doc for why a per-call `consumeResourceOnApply` cap on the authored clause itself cannot
 * express "hit every crossed character once, but only in the FIRST qualifying sweep this turn."
 *
 * Gathers off `moverId`'s own three carrier vectors (status/pilot/system), mirroring {@link
 * resolveMoveTrigger}'s exact composition — `npcFeatureEffectIds` (Trample's real carrier field,
 * a Trait) rides the SAME pooled `gatherPilotHandlers` call `talent`/`core_bonus`/`pilot_gear`
 * ids do, via `combatantEffectIds`. Returns `null` when the mover carries no `trample` clause at
 * all (Phase 5.1 ships no content — Phase 5.2 authors `npcf_trample_cataphract`'s clause) or the
 * crossed character has since been removed, so the room skips applying/broadcasting a no-op.
 */
export type ResolveTrampleTriggerArgs = {
  state: EncounterState;
  /** The Trampling mover — the clause's carrier (`self`). */
  moverId: string;
  /** The character whose occupied cell the mover's committed path crossed (`target`). */
  crossedId: string;
  input: InputSource;
  overlay?: LoadedOverlay;
  actorId?: string;
  /** Recorded answers: the crossed character's Bondmate may Intercede the hit (`nonAttackIntercept.ts`). Never a `fireTrigger` choice source. */
  intercedeAnswers?: Record<string, string>;
  /** An unanswered Intercede offer halts (`NeedsDecisionSignal`) rather than declining. */
  interactive?: boolean;
};

export function resolveTrampleTrigger(args: ResolveTrampleTriggerArgs): Resolved | null {
  const { state, moverId, crossedId, input, overlay = SEED_OVERLAY, actorId = "authority", intercedeAnswers, interactive } = args;
  const c = state.combatants[moverId];
  if (!c) return null; // a since-removed mover (defensive, mirrors resolveMoveTrigger's own guard).
  if (state.combatants[crossedId] === undefined) return null; // the crossed character vanished earlier in the same sweep (defensive).
  // Same hand-composed three-vector gather resolveMoveTrigger uses, same `optional !== true`
  // status exclusion (an optional on-trample clause, if one is ever authored, is a reaction
  // offer for a checkpoint to gather, never an unconditional trigger-bus consequence).
  const handlers = [
    ...gatherStatusHandlers(scratchOf(input.loop, state), moverId, overlay).filter((h) => h.effect.on === "trample" && h.effect.optional !== true),
    ...gatherPilotHandlers({
      carrierId: moverId,
      pilotEffectIds: combatantEffectIds(c),
      overlay,
      family: "trample",
    }),
    ...gatherSystemHandlers({ state, carrierId: moverId, overlay, family: "trample" }),
  ];
  if (handlers.length === 0) return null;
  const intercede: InterceptSink = { answers: intercedeAnswers, interactive, ledger: reactionLedger(input.loop) };
  const fired = fireTrigger("trample", staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
    state,
    primaryTarget: crossedId,
    dice: input.dice,
    overlay,
    intercede,
  });
  if (fired.steps.length === 0) return null;
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps: fired.steps,
    kind: "trample_trigger",
  };
  const resourceCapConsumeSteps = capUseSteps(fired.consumedCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps: fired.steps,
    warnings: fired.warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
    ...settledReactions(intercede.ledger),
  };
}

// ── damage notification — `damage-outside-the-reaction-window` Phase 1, `decisions/0175` ──

/**
 * Fire the `"damage"` family for ONE combatant a NON-ATTACK resolution just damaged — the
 * notification site RAW's "if you take any damage" clauses need (Stealth Hardsuit's dispersal,
 * Personal Shield's self-clear, Aggression's latch). `self` = `target` = `damagedId`; no
 * `attacker` is bound.
 *
 * **Caller contract.** Called from the referee tier (`referee/refereeIntent.ts`'s
 * `fireDamageTakenInto`), once per id the emitter reported in {@link Resolved.damaged}, AFTER the
 * emitter's command commits — so `state` is post-damage — and before destruction consequences
 * convert a killed combatant to a wreck. **Never called for attack damage**: the attack path
 * fires the same clauses through `reactionRegistry.ts`'s `compileAutomaticOutcome`, before
 * mitigation, so it can see an immunity-nullified hit. The two site sets are disjoint by
 * construction, which is what keeps any clause from firing twice for one damage instance.
 *
 * **Why emitter-reported rather than scanned from `hp_delta` steps**, unlike `stepsLandDestroy`/
 * `stepsMovePosition`: damage does not always emit its step. Immunity, full Overshield
 * absorption and a 0-final hit are real damage events with no `hp_delta`. See `decisions/0175`.
 *
 * **The gather** is the same hand-composed three-vector walk {@link resolveTrampleTrigger} uses,
 * with the whole list filtered `optional !== true && protector !== true`: an optional clause is a
 * reaction offer (Leadership Die, Rebound) and a protector clause belongs to the protector-gather
 * direction (Bondmate), neither of which a notification site may fire. The one remaining
 * interception carrier, Argonaut Shield's automatic `split_pending_damage`, does reach this fire —
 * and is inert by the existing mechanism: outside `ctx.pendingDamageWindow` a pending-damage atom
 * is an advisory no-op (`effects/lint.ts` rule 6 says so at authoring time).
 *
 * **No `attacker`, on two independent grounds.** Mechanically, `fireTrigger` leaves an unbound
 * `attacker` `undefined`, which the predicate evaluator reads as `false`. And it is the RAW answer:
 * Covering Fire Watcher's `has_status { who: "attacker", source: "carrier" }` must read false on a burn
 * tick, because burn is not the marked attacker's doing — so the mark does not clear.
 *
 * **The event carries no `ranged` fact** (`DamageEvent`'s own doc), so a `match: { ranged: … }`
 * clause — Rebound, Spined — never fires here, in either polarity.
 *
 * **It carries `dealt`** when the caller passes it: `true` when the emitter's post-mitigation
 * amount (`DamageReport.final`) is above 0. A settled-damage clause (`match.dealt`, Aggression)
 * fires here on it, once, in the same pass as the plain `on:"damage"` clauses. A fired
 * `forced_attack` queues onto the returned `forcedAttacks`, and the referee resolves it
 * (`fireDamageTakenInto`).
 *
 * **The site audit** (the `stepsLandDestroy`/`stepsMovePosition` form, `resolutionSteps.ts`):
 * every `resolveDamageCascade` call site (`tables.ts`), plus the one `routeFinalDamage` entry
 * that is not an attack, walked to ask "who fires `on:"damage"` for this damage?". Measured
 * 2026-09-24. **A new damage path belongs on this list, as wired or as excluded with its
 * reason** — nothing enforces that, which is why the list exists.
 *   - **Attack path — fired by `reactionRegistry.ts`'s `compileAutomaticOutcome`, never here.**
 *     `resolve/damage.ts`'s `routeFinalDamage` → `resolveDamageCascade`, reached from
 *     `resolve/damageApply.ts`'s hit instances after `gatherReaction`, and from its two arms that
 *     open no reaction window through `gatherDamageNotification`: the Sniper's Mark structure
 *     substitution (`resolveDamageCascade` with `substituteStructurePoint`) and the Reliable floor
 *     on a miss (`routeFinalDamage`). Reaching this function from any of them would double-fire.
 *   - **Wired here, through `referee/refereeIntent.ts`'s `fireDamageTakenInto`, the emitter's
 *     `damaged` report in hand:**
 *     - `resolve/burn.ts` `resolveBurnTick` (fail leg) — `refereeCommand.ts` `tickBurnInto`.
 *     - `resolve/dangerousTerrain.ts` `resolveDangerousTerrainCheck` (fail leg) —
 *       `referee/moveFollowups.ts` `tickDangerousTerrainInto`, both its post-move and its
 *       end-of-turn caller.
 *     - `meltdown.ts` `resolveMeltdownBlast` (every blast target; never the vaporized melter) —
 *       `refereeCommand.ts` `detonateMeltdownInto`.
 *     - `mine.ts` `resolveMineDetonation` (every burst hit), at all three reaches: the proximity
 *       trigger (`moveFollowups.ts` `triggerMinesInto`), Detonate Mine and a botched Disarm Mine
 *       (`resolveMineDisarm` forwards the burst's report; both `referee/refereeDeployAction.ts`).
 *     - `bulldoze.ts` `bulldozeSweep` (every run-over target) — `moveFollowups.ts` `bulldozeInto`.
 *     - {@link resolveTrampleTrigger} (each crossed character's hit) — `moveFollowups.ts`
 *       `trampleInto`, on both a `move_token` and an activation's own move. Its damage is an
 *       authored `damage` atom (the excluded site below), so the report is read off the atom's
 *       `damage` witness at the referee (`damageWitnessReports`), after the hit commits — outside
 *       the handler, so nothing re-enters. The inside-interpret project supersedes that read.
 *     - {@link resolveAuraTrigger} (a drone field's tick, Hive's 1 AP) — `auraFollowups.ts`
 *       `fireAuraInto`, at every aura moment. Read off the witness the same way as Trample.
 *     - `referee/refereeIdentityAction.ts`, Jockey Menu's Damage option (the carrier).
 *     - `referee/refereeGmDamage.ts` — enters at `routeFinalDamage`, not the cascade, and is not
 *       an attack, so it is wired here. Heat adjudications are not damage and fire nothing.
 *   - **Audited and excluded:**
 *     - `effects/interpret.ts`'s `damage` atom, and `tables.ts`'s `heatAsEnergyDamage` (a
 *       no-heat-track target's heat re-typed as energy damage). Both run inside an effect
 *       handler or a heat cascade that can itself sit inside a fired handler, so firing here
 *       would re-enter the family. Owned by `projects/damage-family-inside-interpret-effect.md`.
 *       (Jockey Menu's Shred and a GM heat adjudication reach `heatAsEnergyDamage` on a
 *       Biological target; they inherit this exclusion.)
 *   - **The manual tier** (`set_hp`, a hand-minted `apply_resolved`) fires nothing, on
 *     `stepsLandDestroy`'s ruling: the trigger is scoped to resolutions.
 *
 * Returns `null` when the combatant is gone, carries no qualifying clause, or nothing fired.
 */
export type ResolveDamageTriggerArgs = {
  state: EncounterState;
  /** The combatant the emitter damaged — the clause's carrier (`self`) and `target`. */
  damagedId: string;
  input: InputSource;
  overlay?: LoadedOverlay;
  actorId?: string;
  /** Did the damage survive mitigation (the emitter's `final` above 0)? Unset, a `match.dealt` clause cannot fire. */
  dealt?: boolean;
  /** The damage's type (the emitter's {@link import("./types").DamageReport.dtype}), for a `match.dtype` clause. */
  dtype?: DamageType;
  /** Recorded answers: a fired `damage` atom's target's Bondmate may Intercede (`nonAttackIntercept.ts`). Never a `fireTrigger` choice source. */
  intercedeAnswers?: Record<string, string>;
  /** An unanswered Intercede offer halts (`NeedsDecisionSignal`) rather than declining. */
  interactive?: boolean;
};

export function resolveDamageTrigger(args: ResolveDamageTriggerArgs): Resolved | null {
  const { state, damagedId, input, overlay = SEED_OVERLAY, actorId = "authority", dealt, dtype, intercedeAnswers, interactive } = args;
  const c = state.combatants[damagedId];
  if (!c) return null;
  const handlers = [
    ...gatherStatusHandlers(scratchOf(input.loop, state), damagedId, overlay).filter((h) => h.effect.on === "damage"),
    ...gatherPilotHandlers({
      carrierId: damagedId,
      pilotEffectIds: combatantEffectIds(c),
      overlay,
      family: "damage",
    }),
    ...gatherSystemHandlers({ state, carrierId: damagedId, overlay, family: "damage" }),
  ].filter((h) => h.effect.optional !== true && h.effect.protector !== true);
  if (handlers.length === 0) return null;
  const forcedAttacks: ForcedAttackRequest[] = [];
  const intercede: InterceptSink = { answers: intercedeAnswers, interactive, ledger: reactionLedger(input.loop) };
  const fired = fireTrigger("damage", staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
    state,
    primaryTarget: damagedId,
    dice: input.dice,
    overlay,
    event: { family: "damage", ...(dealt !== undefined ? { dealt } : {}), ...(dtype !== undefined ? { dtypes: [dtype] } : {}) },
    forcedAttacks,
    intercede,
  });
  if (fired.steps.length === 0 && forcedAttacks.length === 0) return null;
  const command: ApplyResolvedCommand = {
    type: "apply_resolved",
    actorId,
    steps: fired.steps,
    kind: "damage_trigger",
  };
  const resourceCapConsumeSteps = capUseSteps(fired.consumedCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps: fired.steps,
    warnings: fired.warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
    ...(forcedAttacks.length > 0 ? { forcedAttacks } : {}),
    ...settledReactions(intercede.ledger),
  };
}

// ── drone auras — `ll1-drones` D4, `decisions/0201` ──────────────────────────────────────

/** The round-valued resource on a character that caps a field's `enter` moment, keyed by the deploying entry: once per round per entry id. */
export function auraEnterCapKey(entryId: string): string {
  return `aura_enter:${entryId}`;
}

export type ResolveAuraTriggerArgs = {
  state: EncounterState;
  /** The drone whose field acts. Its `deployedFrom` names the deployer (`self`) and the entry whose `on:"aura"` clauses fire. */
  droneId: string;
  /** The character in the field — the clause's `target`. */
  targetId: string;
  moment: AuraMoment;
  input: InputSource;
  overlay?: LoadedOverlay;
  actorId?: string;
  /** Recorded prompt answers (the end-of-turn chain's), also read for the target's Bondmate Intercede (`nonAttackIntercept.ts`). */
  choices?: Record<string, string>;
  /** Interactive mode: an unanswered prompt throws `NeedsDecisionSignal` instead of taking the first option. */
  interactive?: boolean;
};

/**
 * Fire one drone's field on one character at one {@link AuraMoment}: the deploying entry's
 * `on:"aura"` clauses ({@link gatherAuraHandlers}), `self` = the deployer, `target` = the
 * character, `site` = the drone's space. The caller (`referee/auraFollowups.ts`) decides who is in
 * the field and applies "does not stack": per entry id, the first drone whose fire returns non-null
 * is the one that applies.
 *
 * At `enter` the fire is capped once per round per entry id ({@link auraEnterCapKey}, the
 * dangerous-terrain shape: the round number it was spent in). The cap is spent only when something
 * fired, so an ally walking into a Hive does not use up a hostile-only clause's round.
 *
 * Its damage is an authored `damage` atom, so the referee reads the damage report off the atom's
 * witness (`damageWitnessReports`), the same as Trample's.
 *
 * Returns `null` when the drone or target is gone, the entry carries no clause for this moment,
 * the cap is spent, or nothing fired.
 */
export function resolveAuraTrigger(args: ResolveAuraTriggerArgs): Resolved | null {
  const { state, droneId, targetId, moment, input, overlay = SEED_OVERLAY, actorId = "authority", choices, interactive } = args;
  const drone = state.combatants[droneId];
  const target = state.combatants[targetId];
  if (liveAuraOf(drone) === undefined || drone?.deployedFrom === undefined || target === undefined) return null;
  const handlers = gatherAuraHandlers({ state, drone, overlay });
  if (handlers.length === 0) return null;
  const capKey = auraEnterCapKey(drone.deployedFrom.entryId);
  const prevRound = target.current.resources?.[capKey] ?? 0;
  if (moment === "enter" && prevRound === state.activation.round) return null;
  const choiceSource = interactive ? promptingChoices(choices) : recordedChoices(choices);
  const intercede: InterceptSink = { answers: choices, interactive, ledger: reactionLedger(input.loop) };
  const fired = fireTrigger("aura", staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
    state,
    primaryTarget: targetId,
    dice: input.dice,
    overlay,
    site: drone.pos ?? undefined,
    event: { family: "aura", moment },
    intercede,
    ...(choiceSource !== undefined ? { choices: choiceSource } : {}),
  });
  if (fired.steps.length === 0) return null;
  const capStep: ResolvedStep[] = moment === "enter" ? [{ op: "resource_set", target: targetId, key: capKey, val: state.activation.round, prev: prevRound }] : [];
  const steps = [...fired.steps, ...capStep];
  const command: ApplyResolvedCommand = { type: "apply_resolved", actorId, steps, kind: "aura_trigger" };
  const resourceCapConsumeSteps = capUseSteps(fired.consumedCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps,
    warnings: fired.warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
    ...settledReactions(intercede.ledger),
  };
}


/** {@link resolveAreaTrigger}'s args: {@link ResolveAuraTriggerArgs} with an area in place of a drone. */
export type ResolveAreaTriggerArgs = Omit<ResolveAuraTriggerArgs, "droneId"> & {
  /** The standing area that acts. Its `entry` names the clauses, its `source` is `self`. */
  areaId: string;
};

/** The round-valued resource capping an area's `enter` moment: once per round per making entry and source (Accelerate's "for the first time in a round", across both its spaces). */
export function areaEnterCapKey(area: { entry?: string; source: string }): string {
  return `area_enter:${area.entry ?? ""}:${area.source}`;
}

/**
 * Fire one standing area on one character at one {@link AuraMoment} (Wandering Nightmare's
 * turn-start save, Accelerate's push): the making entry's `on:"aura"` clauses
 * ({@link gatherAreaHandlers}), `self` = the area's source, `target` = the character, `site` = the
 * area's center, `pair` = a two-space mark's other space, a forced save at the source's save
 * target. The caller (`referee/auraFollowups.ts`) decides who is inside or entered. At `enter` the
 * fire is capped by {@link areaEnterCapKey}, spent only when something fired (the drone-aura
 * shape). Returns `null` when the area or target is gone, the cap is spent, or nothing fired.
 */
export function resolveAreaTrigger(args: ResolveAreaTriggerArgs): Resolved | null {
  const { state, areaId, targetId, moment, input, overlay = SEED_OVERLAY, actorId = "authority", choices, interactive } = args;
  const area = state.areaEffects?.[areaId];
  const target = state.combatants[targetId];
  if (area === undefined || target === undefined) return null;
  const handlers = gatherAreaHandlers({ state, area, overlay });
  if (handlers.length === 0) return null;
  const capKey = areaEnterCapKey(area);
  const prevRound = target.current.resources?.[capKey] ?? 0;
  if (moment === "enter" && prevRound === state.activation.round) return null;
  const choiceSource = interactive ? promptingChoices(choices) : recordedChoices(choices);
  const intercede: InterceptSink = { answers: choices, interactive, ledger: reactionLedger(input.loop) };
  const fired = fireTrigger("aura", staticHandlers(handlers), {
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
    state,
    primaryTarget: targetId,
    dice: input.dice,
    overlay,
    site: area.origin,
    ...(area.pair !== undefined ? { pair: area.pair } : {}),
    defaultSaveDc: state.combatants[area.source]?.base.saveTarget ?? 10,
    event: { family: "aura", moment },
    intercede,
    ...(choiceSource !== undefined ? { choices: choiceSource } : {}),
  });
  if (fired.steps.length === 0) return null;
  const capStep: ResolvedStep[] = moment === "enter" ? [{ op: "resource_set", target: targetId, key: capKey, val: state.activation.round, prev: prevRound }] : [];
  const steps = [...fired.steps, ...capStep];
  const command: ApplyResolvedCommand = { type: "apply_resolved", actorId, steps, kind: "aura_trigger" };
  const resourceCapConsumeSteps = capUseSteps(fired.consumedCaps, input.loop);
  return {
    kind: "resolved",
    command,
    steps,
    warnings: fired.warnings,
    ...(resourceCapConsumeSteps.length > 0 ? { resourceCapConsumeSteps } : {}),
    ...settledReactions(intercede.ledger),
  };
}
