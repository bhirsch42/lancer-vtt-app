/**
 * **`refereeCommand`** — the referee entry point for the room's **raw command/hook path**: the
 * hook chains that hang off the plain commands in {@link RefereeHookedCommand}. All of them compose
 * against a scratch history exactly like `refereeIntent`/`refereeMove` do;
 * `backend/src/encounterRoom.ts` walks the returned plan through its own real history.
 *
 * **`backend/src/refereeForwardLogGolden.test.ts` is the byte-identity anchor** for the
 * turn-lifecycle three (its `activate_unit` turn-start re-save scenario + its `end_turn` burn
 * tick + `turn_ended`'s status-expiry rule scenario) and for `move_token` (the
 * mid-lock scenario, and the engagement scenario's `move_token` → `spatial_engagement`
 * `engagementRecomputer` pin) — a drift on those paths is caught immediately. Boost/Prepare/
 * door-state have **no golden anchor**; the full suite's own coverage of those three is the
 * regression gate instead.
 *
 * **One event loop per call** (`event-engine-lifecycle` D2): {@link adjudicateCommand} makes it
 * (or takes the caller's, for `refereeMove`'s folded Boost) and threads it to every hook.
 *
 * **The lifecycle commands raise events**, each running its ordered core-rule list (D3; the lists
 * below are the order, and `lifecycleOrder.characterization.test.ts` pins them):
 *   - **`activate_unit`** raises `turn_started` ({@link TURN_STARTED_RULES}).
 *   - **`end_turn`** raises `turn_ended` ({@link TURN_ENDED_RULES}).
 *   - **`end_round`** raises `round_ended` then `round_started` ({@link ROUND_ENDED_RULES},
 *     {@link ROUND_STARTED_RULES}).
 * At a turn edge, others' listeners run before the turn-taker's own (Core p.68, D4, `decisions/0212`
 * item 2). Durations are cleanup listeners (D5): each `status_expiry`/`area_expiry` rule ends what the
 * statuses' and areas' listeners match and fires the carrier's `on_status_lost` clauses depth-first
 * (`./durationCleanup.ts`), so no event needs a pre-apply capture of what is about to expire.
 *
 * **The move commands run the one move chain** (`./movement.ts`'s `runMovement`, D10): `move_token`
 * with its `from` and path, hazards on, the move family and the watchers' non-interactive window;
 * `teleport_token`/`place_token` with no `from` and no hazards (the accepted gap). A teleport also
 * snaps a Kraul line.
 *
 * **The other hooks:**
 *   - **`boost`** (RAW p.69 "Hidden is lost if you… Boost"): the reveal-on-Boost sweep
 *     ({@link "../hide".clearHiddenSteps}, its own eager-logged `apply_resolved` under
 *     `kind: "reveal_hidden"`) → `on_action_taken` for the `"boost"` identity, in that order.
 *   - **`prepare`**: a PRE-apply gate (see below) THEN, once the primary `prepare` command
 *     commits, `on_action_taken` for the READIED action's own id (`command.held.readiedActionId`
 *     — RAW's "Prepare counts as taking the [readied] action"). **`stand_up`** fires
 *     `on_action_taken` for `"stand_up"`.
 *   - **`set_door_state`**: for an **OPEN only**, the SAME cover-destroyed Hide sweep the
 *     attack-resolved rules use ({@link "../attackObservers".coverDestroyedObserver}). **Closing
 *     chains nothing** — RAW Hide is an action, never auto-granted just because cover returns.
 *   - **`remove_combatant`**, and **`apply_status`** of `Destroyed` (a GM marking a unit destroyed by
 *     hand): `source_gone` ends every `who:"source"` turn-keyed status and area the gone unit planted
 *     (`durationBus.ts`'s header has the ruling); a removal then re-syncs Engaged.
 *   - **`remove_status`**: nothing of its own; `observeTrackChanges`' plan-end scan raises the loss
 *     for the status ties (D7).
 *   - **`add_combatant`**: plants Bonded's `Bondmate` status for a roster pair.
 *   - **`grant_ruling`** and **`grant_action_allowance`**: PRE-apply gates only.
 *
 * **Destroy/move-capable hooks chain the SAME shared followups every other referee site uses**
 * (never duplicated): `tickBurn`/`detonateMeltdown` chain
 * {@link "./refereeIntent".spawnDestructionConsequences} on a landed destroy directly; the
 * lifecycle trigger fires, the lost clauses and `boost`/`prepare`'s `on_action_taken` chain
 * {@link "./refereeIntent".chainDestroyAndMoveFollowups} (destroy consequences AND the involuntary
 * `moved` rules, since authored content fired through `fireTrigger` can both kill and displace).
 *
 * **The `move_token` PRE-apply `from` capture.** The mover's PRE-move anchor — needed by
 * `dragRecomputer` alone, every other recomputer ignores it — is read off the referee's OWN input
 * `state` (`state.combatants[…].pos`) BEFORE the scratch executor (let alone the primary
 * `move_token` apply) exists, mirroring `refereeMove.ts`'s own identical `from` read. By the time
 * the scratch pass's primary apply commits, the scratch state already holds the NEW position, so
 * capturing `from` any later would silently read the post-move cell instead.
 *
 * **The `prepare` PRE-apply GATE.** Unlike every capture above (which reads a fact off `state` and
 * carries it forward), this is a full legality gate that can REJECT before the primary command
 * ever reaches the scratch executor — the same "bespoke gate ahead of the apply" shape
 * `refereeSelfAction.ts`/`refereeContestAction.ts` use for their own routed-off intents, composed
 * inline here rather than factored into a helper file of its own. Five pure checks, in order,
 * each returning a `` `prepare: ${error}` `` message on failure: (1) {@link
 * "../economy".checkPreparableHold} (v1 scope — attack-shaped, or a Skirmish hold names its
 * weapon), (2) {@link "../statusLegality".checkActorStatusLegality} (the readied verb's own
 * status legality — e.g. Jammed forbids readying Quick Tech), (3)/(4) — only when the held
 * action names a weapon — {@link "../economy".checkOrdnance}/{@link "../economy".checkLoaded}
 * (the Ordnance-window / Loading gates a live release of the same verb would hit), plus, for a
 * Skirmish hold, {@link "../economy".checkSuperheavySkirmish} (a Superheavy weapon fires only in a
 * Barrage, Core p.70, so its Skirmish release would be refused), and (5) —
 * only for a granted-action-shaped hold ({@link "../economy".isGrantedActionHeld}) — {@link
 * "../economy".checkGrantedActionLegality} (the SAME legality a live activation of the granted
 * action would run). The first failing leg short-circuits: `refereeCommand` returns `{entries:
 * [], rejection}` (via `refereeIntent.ts`'s exported `rejected` helper) WITHOUT ever creating the
 * scratch executor — nothing has been touched, so this is the ordinary "plain rejection" shape,
 * not `refereeMove`'s mixed mode. **The rest of `prepare`'s legality (acting actor, Quick-action
 * budget, the once-per-turn ledger, at-most-one-held, no open Barrage) is self-enforced INSIDE
 * the reducer's own `prepare` case** (`@lancer-vtt/domain`) — these five are only the RULES-layer
 * legality the domain reducer cannot reach, since it may not import `@lancer-vtt/rules`.
 *
 * **No mixed entries+rejection mode** (unlike `refereeMove`) — for ANY hooked command. The
 * primary command is the FIRST thing applied to the scratch pass (after `prepare`'s own PRE-apply
 * gate above, which runs even earlier and rejects before a scratch pass exists at all); if the
 * reducer rejects it, nothing has been recorded yet, so a rejection always carries `entries: []`
 * (via `refereeIntent.ts`'s exported `rejected` helper) — every followup hook applies a
 * referee-composed, trusted command (`unwrap`), so a followup-side reducer reject would be a
 * genuine bug, not an expected outcome. This is true for `move_token` too, unlike `refereeMove`'s
 * own mixed mode — the raw command path never fires `on_move` before the primary apply, so there
 * is nothing that could already have committed by the time `move_token` itself might reject.
 *
 * **What stays room-side, in front of this call** (mirrors `refereeMove`/`refereeIntent`'s own
 * lists): the ownership gate (`this.allowed`, `packages/domain/src/permissions.ts`'s
 * gate-on-source doctrine stays in front of the referee), the `activate_unit`-only pre-step (a
 * concealed activator's auto-reveal, `this.revealConcealed`, threaded through its own `revealed
 * instanceof Promise` branch BEFORE this referee is ever called), the `onApplied` feed-line bridge
 * for the PRIMARY command (`commandLabel`; the room calls it itself once the primary entry has
 * really applied — resolutions/followups never reach it), flush/persistence, `broadcastChange`,
 * per-socket projection.
 */
import {
  kraulLineSnapSteps,
  movePathAnchors,
  type ActivateUnitCommand,
  type BoostCommand,
  type StandUpCommand,
  type RemoveStatusCommand,
  type ApplyStatusCommand,
  type EncounterState,
  type EndRoundCommand,
  type EndTurnCommand,
  type MoveTokenCommand,
  type PlaceTokenCommand,
  type GrantActionAllowanceCommand,
  type GrantRulingCommand,
  type PrepareCommand,
  type RemoveCombatantCommand,
  type AddCombatantCommand,
  type SetDoorStateCommand,
  type TeleportTokenCommand,
  type Cell,
  type ResolvedStep,
  type CombatantId,
  type EncounterCommand,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { coverDestroyedObserver } from "../attackObservers";
import {
  checkGrantedActionLegality,
  checkLoaded,
  checkOrdnance,
  checkPreparableHold,
  checkSuperheavySkirmish,
  isActivateActionLegal,
  isGrantedActionHeld,
  resolveAffordance,
} from "../economy";
import { cleanupAreasInto, cleanupStatusesInto, resaveInto, sourceGoneInto } from "./durationCleanup";
import { clearHiddenSteps, revealExposedAtTurnEndSteps } from "../hide";
import { resolveMeltdownBlast, resolveMeltdownTick, meltdownDue } from "../meltdown";
import { resolveMineArmSweep, resolveMineExpiry } from "../mine";
import { reactionSpendCommands } from "../events/gameEvents";
import { resolveRecharge } from "../recharge";
import {
  diceInputSource,
  resolveActionTakenTrigger,
  resolveAttackOrdinalReset,
  resolveBurnTick,
  resolveGrantedActionAllowanceReset,
  resolveFreeActionUseReset,
  namesDestroyedWeapon,
  namesUnknownWeapon,
  resolveLifecycleTrigger,
  resolveResourceCapReset,
  resolveTrampleSweepReset,
  type LifecycleTriggerPoint,
} from "../resolve";
import { stepsLandDestroy } from "../resolutionSteps";
import { checkActorStatusLegality } from "../statusLegality";
import type { DiceSource } from "../../dice";
import type { LoadedOverlay } from "../effects";
import { HARDCODED_ENGINE_STATUS_NAMES, INTRINSIC_STATUS_NAMES } from "../effects";
import { unreachableRulingFacets } from "../effects/rulingCompile";
import { bondmatePlantSteps } from "../effects/predicate";
import { chainDestroyAndMoveFollowups, fireDamageTakenInto, headlessAbout, rejected, resyncEngagementInto, recomputeAfterMoveInto, spawnDestructionConsequences, warningRider, type ResolutionBroadcastRider } from "./refereeIntent";
import { turnEdgeHoldersInto } from "./auraFollowups";
import { tickDangerousTerrainInto } from "./moveFollowups";
import { runMovement } from "./movement";
import { createScratchExecutor, type ScratchExecutor } from "./scratchExecutor";
import type { RefereePlan } from "./types";
import { observeTrackChanges } from "./trackObserver";
import { createEventLoop, type EventLoop, type RoundEdgeEvent, type TurnEdgeEvent } from "../events/loop";

/**
 * The raw commands `refereeCommand` composes — the three turn-lifecycle commands, the movement
 * family, the misc single-hook commands (`boost`/`prepare`/`set_door_state`), and the two
 * GM-gate-only commands (`grant_ruling`/`grant_action_allowance`).
 */
export type RefereeHookedCommand =
  | ActivateUnitCommand
  | EndTurnCommand
  | EndRoundCommand
  | MoveTokenCommand
  | TeleportTokenCommand
  | PlaceTokenCommand
  | BoostCommand
  | PrepareCommand
  | SetDoorStateCommand
  | GrantRulingCommand
  | GrantActionAllowanceCommand
  | RemoveCombatantCommand
  | AddCombatantCommand
  | StandUpCommand
  | RemoveStatusCommand
  | ApplyStatusCommand;

/**
 * `refereeCommand`'s bounded call context — the command-log attribution plus the dice source and
 * loaded overlay every destroy/move/trigger-capable hook here needs. Deliberately its OWN type,
 * not `RefereeCtx & {actorId}` — extend, don't widen the shared ctx: no `checkpointConsumers` (no
 * turn-lifecycle hook gathers a movement checkpoint) and no `compendium` (none of these hooks
 * read it).
 *
 * **`choices`/`interactive` are OPTIONAL, mirroring `MoveFollowupCtx`'s own pair** (Phase 2's
 * precedent) — added in `silent-equipment-autopick` Phase 4 so `driveEndTurn`'s burn tick
 * (`tickBurnInto` → `resolveBurnTick`) and reactor-meltdown detonation (`detonateMeltdownInto` →
 * `resolveMeltdownBlast`) can raise the System Trauma "of your choice" pick (Core p.80) instead of
 * auto-picking. `RefereeCommandCtx` is a structural supertype of `MoveFollowupCtx`, so
 * `driveEndTurn`'s existing `tickDangerousTerrainInto(exec, ctx, ended)` call reads `ctx.choices`/
 * `ctx.interactive` off THIS SAME ctx with no code change — the absorbed end-of-turn
 * dangerous-terrain arm this project's tracker names comes free from that structural fact alone.
 * **The raw command tier (`applyHookedPlan`) supplies neither**, so it stays on the deterministic
 * first-valid leg by construction — only `refereeEndTurn`'s intent path supplies them, exactly
 * like `refereeMove`'s own `RefereeMoveCtx` versus the raw `move_token` command.
 */
export type RefereeCommandCtx = {
  actorId: string;
  dice: DiceSource;
  overlay: LoadedOverlay;
  /** Recorded prompt answers, keyed by prompt id — threaded to every hazard cascade `end_turn`'s chain runs. */
  choices?: Record<string, string>;
  /** Interactive mode — an unrecorded System Trauma pick throws `NeedsDecisionSignal` to round-trip a prompt. */
  interactive?: boolean;
  /** The caller's event loop (`refereeMove`'s, for a folded Boost); absent, {@link adjudicateCommand} makes one over {@link dice}. */
  loop?: EventLoop;
};

// ── activate_unit (start-of-turn) ──────────────────────────────────────────────────────────

/**
 * The broadcast rider a dice-rolled turn-edge tick rides, so it reaches the COMMS feed as a card:
 * a `save_ends` re-save, a burn check, a meltdown blast (`narration-ledger-retirement`, orchestrator
 * ruling 2026-09-25, option B). `actor` is the ticking combatant. The bookkeeping ticks (status
 * expiry, the meltdown countdown, Recharge, mine arming) ride none and stay off the feed.
 */
function tickRider(args: { kind: string; steps: ResolvedStep[]; actorId: string; actor: CombatantId }): ResolutionBroadcastRider {
  const { kind, steps, actorId, actor } = args;
  return { kind: "resolution", resolution: { steps, kind, actorId, about: headlessAbout(actor, kind) }, revealedIds: [] };
}


/** The meltdown countdown TICK (decrement only). */
function tickMeltdownInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, combatantId: string): void {
  if (exec.state.combatants[combatantId] === undefined) return;
  const tick = resolveMeltdownTick(exec.state, combatantId);
  if (tick === null) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps: tick.steps, kind: "meltdown_tick" }, ctx.actorId, undefined));
}

/** NPC start-of-turn Recharge roll. */
function tickRechargeInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, combatantId: string): void {
  if (exec.state.combatants[combatantId] === undefined) return;
  const result = resolveRecharge(exec.state, combatantId, ctx.dice);
  if (result === null) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps: result.steps, kind: "recharge" }, ctx.actorId, undefined));
}

/** The generalized `turn_start`/`turn_end`/`round_start`/`round_end` trigger fire — destroy/move-capable. */
function fireLifecycleTriggerInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, args: { point: LifecycleTriggerPoint; carriers: readonly string[] }): void {
  const { point, carriers } = args;
  if (carriers.length === 0) return;
  const resolved = resolveLifecycleTrigger({
    state: exec.state,
    point,
    carriers,
    input: diceInputSource(ctx.dice, ctx.loop),
    overlay: ctx.overlay,
    actorId: ctx.actorId,
    // Only `end_turn`'s chain can halt (`refereeEndTurn` supplies these); every other caller passes neither.
    ...(ctx.choices !== undefined ? { choices: ctx.choices } : {}),
    ...(ctx.interactive ? { interactive: true } : {}),
  });
  if (resolved === null) return;
  const command =
    resolved.resourceCapConsumeSteps !== undefined && resolved.resourceCapConsumeSteps.length > 0
      ? { ...resolved.command, steps: [...resolved.command.steps, ...resolved.resourceCapConsumeSteps] }
      : resolved.command;
  // A turn/round-edge advisory (Regenerator's "undo the heal in an energy-damage round") rides a
  // resolution rider so it reaches the table, the same convention as the damage-trigger fire.
  unwrap(exec.apply(command, ctx.actorId, warningRider({ kind: "lifecycle_trigger", steps: resolved.command.steps, actorId: ctx.actorId, actor: carriers.length === 1 ? carriers[0] : undefined, warnings: resolved.warnings })));
  chainDestroyAndMoveFollowups(exec, ctx.actorId, resolved.command.steps);
}

/** The `first_attack_this_turn` ordinal reset — unconditional engine bookkeeping. */
function resetAttackOrdinalInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, carrierId: string): void {
  const resolved = resolveAttackOrdinalReset({ state: exec.state, carrierId, actorId: ctx.actorId });
  if (resolved === null) return;
  unwrap(exec.apply(resolved.command, ctx.actorId, undefined));
}

/** The `grant_action_allowance` bonus reset — unconditional engine bookkeeping. */
function resetGrantedActionAllowancesInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, carrierId: string): void {
  const resolved = resolveGrantedActionAllowanceReset({ state: exec.state, carrierId, actorId: ctx.actorId });
  if (resolved === null) return;
  unwrap(exec.apply(resolved.command, ctx.actorId, undefined));
}

/** The Trample-sweep-spent reset (RAW "1/turn") — unconditional engine bookkeeping, TURN-scoped (see `resolveTrampleSweepReset`'s own doc for why not round-scoped). */
function resetTrampleSweepInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, carrierId: string): void {
  const resolved = resolveTrampleSweepReset({ state: exec.state, carrierId, actorId: ctx.actorId });
  if (resolved === null) return;
  unwrap(exec.apply(resolved.command, ctx.actorId, undefined));
}

/**
 * The `grant_free_action_use` cost-earmark reset — unconditional engine bookkeeping, a sibling of
 * the allowance reset directly above rather than part of it: the two namespaces mean different
 * things and a carrier may hold both.
 */
function resetFreeActionUsesInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, carrierId: string): void {
  const resolved = resolveFreeActionUseReset({ state: exec.state, carrierId, actorId: ctx.actorId });
  if (resolved === null) return;
  unwrap(exec.apply(resolved.command, ctx.actorId, undefined));
}

/** The `"own_turn"`-cadence cap reset ("the first … on your turn") — the one carrier whose turn is starting. */
function resetOwnTurnCapsInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, carrierId: string): void {
  const resolved = resolveResourceCapReset({ state: exec.state, carriers: [carrierId], actorId: ctx.actorId, per: "own_turn" });
  if (resolved === null) return;
  unwrap(exec.apply(resolved.command, ctx.actorId, undefined));
}

/** The `"turn"`-cadence cap reset (RAW "1/turn") — every carrier, at every turn start. */
function resetTurnCapsInto(exec: ScratchExecutor, ctx: RefereeCommandCtx): void {
  const resolved = resolveResourceCapReset({ state: exec.state, carriers: Object.keys(exec.state.combatants), actorId: ctx.actorId, per: "turn" });
  if (resolved === null) return;
  unwrap(exec.apply(resolved.command, ctx.actorId, undefined));
}

/** The `modifier_consume_resource_on_apply` 1/round cap reset (every combatant). */
function resetResourceCapsInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, carriers: readonly string[]): void {
  const resolved = resolveResourceCapReset({ state: exec.state, carriers, actorId: ctx.actorId });
  if (resolved === null) return;
  unwrap(exec.apply(resolved.command, ctx.actorId, undefined));
}

// ── end_turn (end-of-turn) ─────────────────────────────────────────────────────────────────

/** The end-of-turn burn tick — destroy-capable, and a damage notification site (`fireDamageTakenInto`). */
function tickBurnInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, combatantId: string): void {
  if (exec.state.combatants[combatantId] === undefined) return;
  const tick = resolveBurnTick({
    state: exec.state,
    combatantId,
    input: diceInputSource(ctx.dice, ctx.loop),
    actorId: ctx.actorId,
    overlay: ctx.overlay,
    choices: ctx.choices,
    interactive: ctx.interactive,
  });
  if (tick === null) return;
  unwrap(exec.apply(tick.command, ctx.actorId, tickRider({ kind: "burn_tick", steps: tick.command.steps, actorId: ctx.actorId, actor: combatantId })));
  fireDamageTakenInto(exec, ctx, tick.damaged);
  if (stepsLandDestroy(tick.command.steps)) spawnDestructionConsequences(exec, ctx.actorId);
}

/** The meltdown DETONATION check — unconditionally destroy-capable (the melting mech's own vaporize always lands), and a damage notification site for every blast target. */
function detonateMeltdownInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, combatantId: string): void {
  if (exec.state.combatants[combatantId] === undefined) return;
  if (!meltdownDue(exec.state, combatantId)) return;
  const blast = resolveMeltdownBlast({
    state: exec.state,
    combatantId,
    dice: ctx.dice,
    choices: ctx.choices,
    interactive: ctx.interactive,
    overlay: ctx.overlay,
    loop: ctx.loop,
  });
  const spends = reactionSpendCommands(ctx.actorId, blast.reactionSpentBy);
  const resolved: EncounterCommand = { type: "apply_resolved", actorId: ctx.actorId, steps: blast.steps, kind: "meltdown_blast" };
  unwrap(exec.apply(spends.length > 0 ? { type: "batch", commands: [resolved, ...spends] } : resolved, ctx.actorId, tickRider({ kind: "meltdown_blast", steps: blast.steps, actorId: ctx.actorId, actor: combatantId })));
  fireDamageTakenInto(exec, ctx, blast.damaged);
  spawnDestructionConsequences(exec, ctx.actorId);
}

/** The mine ARM sweep — dice-free, never destroy-capable. */
function armMinesAtTurnEndInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, ended: string): void {
  if (exec.state.combatants[ended] === undefined) return;
  const arm = resolveMineArmSweep(exec.state, ended);
  if (arm === null) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps: arm.steps, kind: "mine_arm" }, ctx.actorId, undefined));
}

/** The mines `unit` deployed that lapse as its turn starts (`resolveMineExpiry`), removed in one batch. */
function expireMinesAtTurnStartInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, unit: string): void {
  const lapsed = resolveMineExpiry(exec.state, unit);
  if (lapsed.length === 0) return;
  unwrap(exec.apply({ type: "batch", commands: lapsed.map((combatantId) => ({ type: "remove_combatant" as const, actorId: ctx.actorId, combatantId })) }, ctx.actorId, undefined));
}

/**
 * Apply one of `turn_ended`'s pure step rules (expiry, the reveal) as its own entry under `kind`, and
 * chain what its steps destroy or move, as any rule's.
 */
function applyTurnEndStepsInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, args: { kind: string; steps: ResolvedStep[] }): void {
  const { kind, steps } = args;
  if (steps.length === 0) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind }, ctx.actorId, undefined));
  chainDestroyAndMoveFollowups(exec, ctx.actorId, steps);
}

// ── the lifecycle events and their core rules ──────────────────────────────────────────────

/** A {@link RefereeCommandCtx} holding the call's event loop, which {@link adjudicateCommand} always makes. */
type LoopedCtx = RefereeCommandCtx & { loop: EventLoop };

/**
 * What one turn edge's rules share: the scratch pass, the turn-taker and its turn's ordinal, and the
 * statuses that edge's expiry took off, by carrier, for its `on_status_lost` rule. At `turn_ended`
 * `lost` starts as the PRE-apply capture (this file's header).
 */
type TurnEdge = { exec: ScratchExecutor; ctx: LoopedCtx; unit: string; turnOrdinal: number };

/** A round edge's rules share only the scratch pass. */
type RoundEdge = { exec: ScratchExecutor; ctx: LoopedCtx };

/** One rule a lifecycle event runs, named for the pins (`lifecycleOrder.characterization.test.ts`). */
export type CoreRule<E> = { readonly id: string; run(edge: E): void };

/**
 * `turn_started`'s rules, in order (`event-engine-lifecycle` D3): the re-save, the meltdown and
 * Recharge ticks, status and area expiry (each firing its lost clauses depth-first, D11), the
 * turn-start mine lapse, the per-turn resets, then others' auras and areas, the turn-taker's own
 * (D4), and the turn-taker's `turn_start` clauses.
 *
 * **The per-turn resets run BEFORE the turn_start triggers fire, not after.** They clear LAST turn's
 * leftovers, so anything a turn_start trigger plants for THIS turn must land after the broom has
 * passed. Reversing the order silently sweeps away any allowance or earmark a turn_start trigger
 * grants — Everest's Hyperspec Fuel Injector would plant a free Boost that never existed. The attack
 * ordinal reset sits with them: same "clear last turn" category, and a turn_start trigger that
 * declared an attack would want the fresh ordinal. The lost clauses run inside expiry, ahead of the
 * broom (D11, BC-047): Pause Engine Shield's Stun rides its own loss once the shield's immunity is
 * gone, and no reset touches it.
 */
export const TURN_STARTED_RULES: readonly CoreRule<TurnEdge>[] = [
  { id: "save_ends", run: (e) => resaveInto(e.exec, e.ctx, { unit: e.unit, turnOrdinal: e.turnOrdinal, rider: (steps) => tickRider({ kind: "save_ends", steps, actorId: e.ctx.actorId, actor: e.unit }) }) },
  { id: "meltdown_tick", run: (e) => tickMeltdownInto(e.exec, e.ctx, e.unit) },
  { id: "recharge", run: (e) => tickRechargeInto(e.exec, e.ctx, e.unit) },
  { id: "status_expiry", run: (e) => cleanupStatusesInto(e.exec, e.ctx, { kind: "turn_start", combatant: e.unit, turnOrdinal: e.turnOrdinal }) },
  { id: "area_expiry", run: (e) => cleanupAreasInto(e.exec, e.ctx, { kind: "turn_start", combatant: e.unit, turnOrdinal: e.turnOrdinal }) },
  { id: "mine_expiry", run: (e) => expireMinesAtTurnStartInto(e.exec, e.ctx, e.unit) },
  { id: "reset_attack_ordinal", run: (e) => resetAttackOrdinalInto(e.exec, e.ctx, e.unit) },
  { id: "reset_own_turn_caps", run: (e) => resetOwnTurnCapsInto(e.exec, e.ctx, e.unit) },
  { id: "reset_turn_caps", run: (e) => resetTurnCapsInto(e.exec, e.ctx) },
  { id: "reset_granted_action_allowances", run: (e) => resetGrantedActionAllowancesInto(e.exec, e.ctx, e.unit) },
  { id: "reset_free_action_uses", run: (e) => resetFreeActionUsesInto(e.exec, e.ctx, e.unit) },
  { id: "reset_trample_sweep", run: (e) => resetTrampleSweepInto(e.exec, e.ctx, e.unit) },
  // Others' listeners before the turn-taker's own (Core p.68, D4), each tier by source initiative (3.8).
  { id: "others_holding", run: (e) => turnEdgeHoldersInto(e.exec, e.ctx, { moment: "turn_start", unit: e.unit, tier: "others" }) },
  { id: "own_holding", run: (e) => turnEdgeHoldersInto(e.exec, e.ctx, { moment: "turn_start", unit: e.unit, tier: "own" }) },
  { id: "turn_start_clauses", run: (e) => fireLifecycleTriggerInto(e.exec, e.ctx, { point: "turn_start", carriers: [e.unit] }) },
];

/** `turn_ended`'s rules, in order (D3): burn, dangerous terrain, the meltdown, the mine arm sweep, status and area expiry (with their lost clauses), the Hidden re-check, then others' auras and areas, the turn-taker's own (D4), and its `turn_end` clauses. */
export const TURN_ENDED_RULES: readonly CoreRule<TurnEdge>[] = [
  { id: "burn", run: (e) => tickBurnInto(e.exec, e.ctx, e.unit) },
  { id: "dangerous_terrain", run: (e) => tickDangerousTerrainInto(e.exec, e.ctx, e.unit) },
  { id: "meltdown_detonation", run: (e) => detonateMeltdownInto(e.exec, e.ctx, e.unit) },
  { id: "mine_arm", run: (e) => armMinesAtTurnEndInto(e.exec, e.ctx, e.unit) },
  // `end_turn` leaves `turnOrdinal` alone, so the expiries read the ordinal of the turn that ended.
  { id: "status_expiry", run: (e) => cleanupStatusesInto(e.exec, e.ctx, { kind: "turn_end", combatant: e.unit, turnOrdinal: e.turnOrdinal }) },
  { id: "area_expiry", run: (e) => cleanupAreasInto(e.exec, e.ctx, { kind: "turn_end", combatant: e.unit, turnOrdinal: e.turnOrdinal }) },
  // After both expiries: a unit Hidden by an Invisible or a smoke that just ended is re-checked without it (Core p.69).
  { id: "reveal_exposed", run: (e) => applyTurnEndStepsInto(e.exec, e.ctx, { kind: "reveal_hidden", steps: revealExposedAtTurnEndSteps(e.exec.state, e.unit) }) },
  // Others' listeners before the turn-taker's own (Core p.68, D4), each tier by source initiative (3.8).
  { id: "others_holding", run: (e) => turnEdgeHoldersInto(e.exec, e.ctx, { moment: "turn_end", unit: e.unit, tier: "others" }) },
  { id: "own_holding", run: (e) => turnEdgeHoldersInto(e.exec, e.ctx, { moment: "turn_end", unit: e.unit, tier: "own" }) },
  { id: "turn_end_clauses", run: (e) => fireLifecycleTriggerInto(e.exec, e.ctx, { point: "turn_end", carriers: [e.unit] }) },
];

/** Every combatant id, in initiative order (`state.order`), then any combatant absent from it in map order. */
function byInitiative(state: EncounterState): string[] {
  const ordered = state.order.filter((id) => state.combatants[id] !== undefined);
  return [...ordered, ...Object.keys(state.combatants).filter((id) => !ordered.includes(id))];
}

/**
 * `round_ended`'s rules: expiry, then every carrier's `round_end` clauses. Carrier lists are read
 * fresh off the scratch state at each rule, since an earlier one can destroy a combatant. Round edges
 * have no subject, so every carrier fires by initiative (`decisions/0212` item 2).
 */
export const ROUND_ENDED_RULES: readonly CoreRule<RoundEdge>[] = [
  { id: "status_expiry", run: (e) => cleanupStatusesInto(e.exec, e.ctx, { kind: "round_end" }) },
  { id: "area_expiry", run: (e) => cleanupAreasInto(e.exec, e.ctx, { kind: "round_end" }) },
  { id: "round_end_clauses", run: (e) => fireLifecycleTriggerInto(e.exec, e.ctx, { point: "round_end", carriers: byInitiative(e.exec.state) }) },
];

/**
 * `round_started`'s rules: the 1/round cap reset, then every carrier's `round_start` clauses. The
 * reset is a core rule, so it runs first and a use at round start counts in the new round (D12,
 * BC-029).
 */
export const ROUND_STARTED_RULES: readonly CoreRule<RoundEdge>[] = [
  { id: "reset_round_caps", run: (e) => resetResourceCapsInto(e.exec, e.ctx, Object.keys(e.exec.state.combatants)) },
  { id: "round_start_clauses", run: (e) => fireLifecycleTriggerInto(e.exec, e.ctx, { point: "round_start", carriers: byInitiative(e.exec.state) }) },
];

/** Raise `event` into the call's loop and run `rules` as its trigger stage, in order. */
function raiseWithRules<E extends { ctx: LoopedCtx }>(event: TurnEdgeEvent | RoundEdgeEvent, args: { rules: readonly CoreRule<E>[]; edge: E }): void {
  args.edge.ctx.loop.raise(event, { trigger: () => args.rules.forEach((r) => r.run(args.edge)) });
}

/** `activate_unit`: raise `turn_started`. `exec.state` is post-`activate`, so its `turnOrdinal` is already the new turn's. */
function driveActivation(exec: ScratchExecutor, ctx: LoopedCtx, unit: string): void {
  const turnOrdinal = exec.state.activation.turnOrdinal;
  raiseWithRules({ kind: "turn_started", combatant: unit, turnOrdinal }, { rules: TURN_STARTED_RULES, edge: { exec, ctx, unit, turnOrdinal } });
}

/** `end_turn`: raise `turn_ended`. `end_turn` leaves `turnOrdinal` alone, so `turnOrdinal` is the ending turn's. */
function driveEndTurn(exec: ScratchExecutor, ctx: LoopedCtx, args: { ended: string; turnOrdinal: number }): void {
  const { ended, turnOrdinal } = args;
  raiseWithRules({ kind: "turn_ended", combatant: ended, turnOrdinal }, { rules: TURN_ENDED_RULES, edge: { exec, ctx, unit: ended, turnOrdinal } });
}

/** `end_round`: raise `round_ended` for the round that closed, then `round_started` for the next. */
function driveEndRound(exec: ScratchExecutor, ctx: LoopedCtx, endedRound: number): void {
  raiseWithRules({ kind: "round_ended", round: endedRound }, { rules: ROUND_ENDED_RULES, edge: { exec, ctx } });
  raiseWithRules({ kind: "round_started", round: exec.state.activation.round }, { rules: ROUND_STARTED_RULES, edge: { exec, ctx } });
}

// ── move_token / teleport_token / place_token ─────────────────────────────────────────────

/** `move_token`'s move: the one chain (`./movement.ts`'s `runMovement`), the same `refereeMove` runs; see this file's header. */
function driveMoveToken(exec: ScratchExecutor, ctx: LoopedCtx, args: { moved: string; from: Cell | undefined; path: readonly Cell[] | undefined; before: EncounterState }): void {
  const { moved, from, path, before } = args;
  const to = exec.state.combatants[moved]?.pos ?? undefined;
  // One chain (D10): the raw command is the turn-gated, budget-metered move, so it fires the move
  // family too; its watchers' window is non-interactive (an unanswered offer declines).
  const family = from !== undefined && to !== undefined ? { from, to, ...(path !== undefined ? { path, spaces: path.length - 1 } : {}) } : undefined;
  runMovement({
    moved: { exec, ctx, mover: moved, from, path, by: "move_token", ...(family !== undefined ? { family } : {}), hazards: true },
    endsMovement: from !== undefined && path !== undefined && path.length > 1,
    ...(from !== undefined && to !== undefined ? { observed: { before, move: { moverId: moved, from, to, ...(path !== undefined ? { path } : {}) } } } : {}),
  });
}

/**
 * `teleport_token`'s/`place_token`'s move: the one chain (`./movement.ts`'s `runMovement`) with no
 * `from` and no hazards — no dangerous terrain, no mines (D10, the accepted gap).
 */
function driveNoFromMove(exec: ScratchExecutor, ctx: LoopedCtx, args: { moved: string; by: "teleport" | "place" }): void {
  runMovement({ moved: { exec, ctx, mover: args.moved, from: undefined, path: undefined, by: args.by, hazards: false }, endsMovement: false });
}

/**
 * "The line snaps if your target teleports" (`mw_kraul_rifle`): a frame teleport clears the
 * teleporter's `Kraul Impaled` and its attacker's `Kraul Line`. `place_token` is GM placement, not a
 * teleport, so it keeps the line. The `teleport` atom snaps it inside the interpreter.
 */
function snapKraulLineInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, moved: string): void {
  const steps = kraulLineSnapSteps(exec.state, moved);
  if (steps.length > 0) unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind: "kraul_line_snap" }, ctx.actorId, undefined));
}

// ── boost / prepare / set_door_state ──────────────────────────────────────────────────────

/**
 * `on_action_taken` fire for `carrierId` having just taken `actionId` — the same shape as
 * `refereeIntent.ts`'s own (module-local) `fireActionTaken`, built out of its two exported
 * primitives (see this file's header). `boost`'s identity is the bare `"boost"`; `prepare`'s is
 * the READIED action's own id (RAW's "Prepare counts as taking the [readied] action").
 */
function fireActionTakenInto(exec: ScratchExecutor, ctx: RefereeCommandCtx, args: { carrierId: string; actionId: string; choices?: Record<string, string> }): void {
  const { carrierId, actionId, choices } = args;
  const resolved = resolveActionTakenTrigger({
    state: exec.state,
    carrierId,
    actionId,
    input: diceInputSource(ctx.dice, ctx.loop),
    overlay: ctx.overlay,
    actorId: ctx.actorId,
    choices,
  });
  if (resolved === null) return;
  const command =
    resolved.resourceCapConsumeSteps !== undefined && resolved.resourceCapConsumeSteps.length > 0
      ? { ...resolved.command, steps: [...resolved.command.steps, ...resolved.resourceCapConsumeSteps] }
      : resolved.command;
  // The fired clause's advisories ride the entry, like the damage and lifecycle fires.
  unwrap(exec.apply(command, ctx.actorId, warningRider({ kind: "action_taken_trigger", steps: resolved.command.steps, actorId: ctx.actorId, actor: carrierId, warnings: resolved.warnings })));
  chainDestroyAndMoveFollowups(exec, ctx.actorId, resolved.command.steps);
}

/**
 * `boost`'s post-command hook chain, in RAW-sequenced order (RAW p.69): the reveal-on-Boost sweep
 * (its own eager-logged `apply_resolved`, `kind: "reveal_hidden"`, the SAME tag
 * `revealOnAttackObserver` and the turn-end Hidden re-check use) THEN `on_action_taken` for the `"boost"`
 * identity — **reveal rides first**.
 */
function driveBoost(exec: ScratchExecutor, ctx: RefereeCommandCtx, args: { boosted: string; choices?: Record<string, string> }): void {
  const { boosted, choices } = args;
  const steps = clearHiddenSteps(exec.state.combatants[boosted]);
  if (steps.length > 0) {
    unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind: "reveal_hidden" }, ctx.actorId, undefined));
  }
  fireActionTakenInto(exec, ctx, { carrierId: boosted, actionId: "boost", choices });
}

/**
 * The `prepare` PRE-apply gate — see this file's header for the full five-leg doc. Returns a
 * `` `prepare: ${error}` ``-prefixed message on the first failing leg, or `null` once every leg
 * passes. Reads off the referee's OWN input `state` — called BEFORE the scratch executor exists
 * (the same bespoke gate-ahead-of-apply shape `refereeSelfAction`/`refereeContestAction` use, not
 * this file's other PRE-apply CAPTURES, which never reject).
 */
function preparePreApplyGate(state: EncounterState, command: PrepareCommand, overlay: LoadedOverlay): string | null {
  const { combatantId, held } = command;
  // **One parser at the door, for the prepare path** (`decisions/0176` ruling 3): the hold's wire
  // id is resolved to the preparer's ONE frozen affordance record here, once, and that record
  // feeds every leg below that used to index a frozen map by the raw id. `held.readiedActionId`
  // is legitimately bare or composite, exactly like a live `request_activate.action`.
  const resolvedHold = resolveAffordance({ state, actorId: combatantId, wireId: held.readiedActionId, overlay });
  const heldAffordance = resolvedHold.kind === "affordance" ? resolvedHold.affordance : undefined;
  const scopeVerdict = checkPreparableHold(held, { affordance: heldAffordance });
  if (!scopeVerdict.ok) return `prepare: ${scopeVerdict.error}`;
  const statusVerdict = checkActorStatusLegality({
    state,
    actor: combatantId,
    actionId: held.readiedActionId,
    isAttack: held.weapon !== undefined,
    weapon: held.weapon,
  });
  if (!statusVerdict.ok) return `prepare: ${statusVerdict.error}`;
  // A readied Invade (`quick_tech` + `act_invade`) fires no weapon, so the weapon gates skip it.
  if (held.weapon !== undefined && held.readiedActionId !== "quick_tech") {
    const preparer = state.combatants[combatantId];
    if (preparer && namesUnknownWeapon(preparer, held.weapon)) return `prepare: ${preparer.name} has no weapon "${held.weapon}" on its loadout`;
    if (preparer && namesDestroyedWeapon(preparer, held.weapon)) return `prepare: ${preparer.name}'s weapon "${held.weapon}" is destroyed`;
    const ordnanceVerdict = checkOrdnance({ state, attacker: combatantId, weapon: held.weapon });
    if (!ordnanceVerdict.ok) return `prepare: ${ordnanceVerdict.error}`;
    const loadedVerdict = checkLoaded({ state, attacker: combatantId, weapon: held.weapon });
    if (!loadedVerdict.ok) return `prepare: ${loadedVerdict.error}`;
    // Preparable must equal releasable: the release fires a `skirmish` request_attack, which
    // refuses a Superheavy weapon (Core p.70), so a hold on one would spend the Quick action on a
    // Skirmish that can never fire.
    if (held.readiedActionId === "skirmish") {
      const superheavyVerdict = checkSuperheavySkirmish({ state, attacker: combatantId, weapon: held.weapon, verb: "skirmish" });
      if (!superheavyVerdict.ok) return `prepare: ${superheavyVerdict.error}`;
    }
  }
  if (isGrantedActionHeld(heldAffordance)) {
    const grantedVerdict = checkGrantedActionLegality({ state, actor: combatantId, action: held.readiedActionId, overlay });
    if (!grantedVerdict.ok) return `prepare: ${grantedVerdict.error}`;
    // Carrier-ownership wall. `checkGrantedActionLegality` above is Protocol-timing + frequency
    // ONLY, never possession, and `resolveRelease` (`encounterRoom.ts`) only re-checks that the
    // release's `intent.action` matches `held.readiedActionId`, never that the preparer actually
    // carries it — so **THIS is the only place a held granted action's possession is ever
    // checked** (release trusts the binding, by design). Role-blind, no bypass: the GM's escape
    // for a non-carried id is the force tier, not a flag threaded through this command chain.
    if (!isActivateActionLegal({ state, actorId: combatantId, queriedId: held.readiedActionId, overlay })) {
      return `prepare: ${combatantId} does not carry "${held.readiedActionId}"`;
    }
  }
  return null;
}


/**
 * The **reserved-name gate** for `grant_ruling`. A GM ruling may not take a name the engine reads
 * outside the overlay: the engine applies and reads those names
 * itself, directly, on paths no authored entry can reach, so a ruling wearing one would either
 * be silently clobbered by the engine or silently change a rule.
 *
 * The reserved set is consumed, never extended here — it is the union of two already-exported,
 * hand-maintained halves, plus the authored corpus the GM's own world has loaded:
 *   - `INTRINSIC_STATUS_NAMES` (`effects/sidecar.ts`) — the RAW conditions/statuses.
 *   - `HARDCODED_ENGINE_STATUS_NAMES` (`effects/lint.ts`) — names some engine path applies or
 *     reads directly (Destroyed, Open, Cascading, Unpiloted, Riding/Ridden, …).
 *   - every id in the loaded overlay — i.e. every authored status entry. A ruling shadowing one
 *     would silently replace its authored mechanics for that one instance (see the gather site
 *     in `loader.ts`, where a `ruling` wins over the overlay lookup).
 *
 * **Matched BOTH exactly and normalized**, and that is load-bearing rather than belt-and-braces:
 * the overlay lookup (`statusOverlayEntry`) normalizes case and whitespace, but `hasStatus` and
 * every `s.name === "Destroyed"` site in the engine compares exactly. So `"destroyed "` is
 * intrinsic to one matcher and free to the other — a name that would slip past a single-mode
 * check and then behave inconsistently depending on which matcher read it.
 */
function reservedStatusNameError(command: GrantRulingCommand, overlay: LoadedOverlay): string | null {
  const normalize = (n: string) => n.trim().toLowerCase();
  const wanted = command.status;
  if (wanted.trim() === "") return "grant_ruling: a ruling needs a status name";
  const reserved = [...INTRINSIC_STATUS_NAMES, ...HARDCODED_ENGINE_STATUS_NAMES, ...Object.keys(overlay)];
  const normWanted = normalize(wanted);
  for (const r of reserved) {
    if (r === wanted || normalize(r) === normWanted) {
      return `grant_ruling: "${wanted}" is a reserved status name (the engine reads it outside the overlay) — pick another name for this ruling`;
    }
  }
  return null;
}

/**
 * The **reachability gate** for `grant_ruling` — reject a spec carrying a facet `compileRuling`
 * cannot turn into a clause that actually fires, rather than compiling one that
 * schema-validates and then silently never runs. See `effects/rulingCompile.ts`'s
 * `unreachableRulingFacets` for the per-facet engine reasons and which phase owns each.
 *
 * A GM who grants "+1d6 on your next attack" and watches it do nothing has been lied to by the
 * UI about the rules — worse than the button being unavailable, because they will build a turn
 * around it.
 */
function unreachableRulingError(command: GrantRulingCommand): string | null {
  const found = unreachableRulingFacets(command.ruling);
  if (found.length === 0) return null;
  return `grant_ruling: ${found.join("; ")}`;
}


/**
 * The **acting-unit gate** for a GM-sent `grant_action_allowance`.
 *
 * The reducer branch writes `activation.turn.budget.actions + 1` — the **acting** unit's budget —
 * and **ignores `cmd.combatantId` entirely**. That is correct for its original caller (the room
 * folding Initiative alongside an accepted `request_activate`, where the named unit IS the one
 * activating), and it makes two silent-wrong outcomes reachable the moment a GM can send the
 * command by hand:
 *
 *   - **Nobody is acting** → the branch returns the activation unchanged. The GM gets a
 *     successful command that did nothing.
 *   - **Someone ELSE is acting** → the extra Quick action lands on the acting unit, not the one
 *     the GM clicked. A grant that helps the wrong unit is worse than one that no-ops, because
 *     the GM has no reason to look.
 *
 * Neither is fixable in the reducer without breaking the Initiative fold, so the wall goes here,
 * on the path only client-sent commands take. Rejecting is the point — loud refusal over silent
 * no-op.
 */
function grantActionAllowanceGate(state: EncounterState, command: GrantActionAllowanceCommand): string | null {
  const turn = state.activation.turn;
  if (turn.phase !== "acting") {
    return `grant_action_allowance: nobody is taking a turn — an extra Quick action only means something during an activation`;
  }
  if (turn.actor !== command.combatantId) {
    return `grant_action_allowance: ${command.combatantId} is not the acting unit (${turn.actor} is) — the extra Quick action would land on ${turn.actor}`;
  }
  return null;
}

/**
 * `set_door_state`'s OPEN-only post-command hook — chains the SAME cover-destroyed Hide sweep the
 * post-attack chain uses ({@link coverDestroyedObserver}). Closing chains nothing; the caller only
 * invokes this for `command.open === true` (see the switch below).
 */
function driveDoorState(exec: ScratchExecutor, ctx: RefereeCommandCtx, unit: string): void {
  const steps = coverDestroyedObserver.observe({ state: exec.state, attacker: unit });
  if (steps.length === 0) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind: coverDestroyedObserver.kind }, ctx.actorId, undefined));
}

/** {@link adjudicateCommand} with the track observer's `track_damage`/`heat` fires after it (`trackObserver.ts`). */
export function refereeCommand(state: EncounterState, command: RefereeHookedCommand, ctx: RefereeCommandCtx): RefereePlan {
  const loop = ctx.loop ?? createEventLoop({ dice: ctx.dice });
  return observeTrackChanges({ before: state, plan: adjudicateCommand(state, command, { ...ctx, loop }), ctx: { ...ctx, loop } });
}

/**
 * The referee for the room's raw hooked-command path — see this file's header for the boundary and
 * the chains. Drives a scratch history over a copy of `state`: applies the primary command first (a
 * reducer reject short-circuits to a plain `rejection`, `entries: []`, EXCEPT where a PRE-apply gate
 * rejects even earlier, before the scratch executor exists at all), then the command's own hook
 * chain, and returns the accumulated {@link RefereePlan}.
 */
export function adjudicateCommand(state: EncounterState, command: RefereeHookedCommand, callCtx: RefereeCommandCtx): RefereePlan {
  // One event loop per call (`event-engine-lifecycle` D2), over the call's dice, threaded to every hook.
  const ctx: LoopedCtx = { ...callCtx, loop: callCtx.loop ?? createEventLoop({ dice: callCtx.dice }) };
  const { actorId } = ctx;
  // The `prepare` PRE-apply GATE — see this file's header. Unlike every capture below, this can
  // reject BEFORE the scratch executor is ever created.
  if (command.type === "prepare") {
    const gateError = preparePreApplyGate(state, command, ctx.overlay);
    if (gateError !== null) return rejected(state, gateError, "illegal");
  }
  // The `grant_ruling` PRE-apply gates — same shape as `prepare`'s above: they reject before the
  // scratch executor exists. This is the one function both
  // `encounterRoom.handle` and `packages/ai`'s `directRefereeHandle` route through, which is
  // why the gate lives here rather than in the room or the reducer (the reducer is in
  // `@lancer-vtt/domain` and cannot import either reserved-name list from `@lancer-vtt/rules`).
  if (command.type === "grant_ruling") {
    const nameError = reservedStatusNameError(command, ctx.overlay);
    if (nameError !== null) return rejected(state, nameError, "illegal");
    const reachError = unreachableRulingError(command);
    if (reachError !== null) return rejected(state, reachError, "illegal");
  }
  // The `grant_action_allowance` PRE-apply gate — see {@link grantActionAllowanceGate} for why
  // the reducer cannot carry this itself.
  if (command.type === "grant_action_allowance") {
    const gateError = grantActionAllowanceGate(state, command);
    if (gateError !== null) return rejected(state, gateError, "illegal");
  }
  // The `move_token` PRE-apply `from` capture — see this file's header. Reads off the referee's
  // OWN input `state`, before the scratch executor (let alone the primary `move_token` apply)
  // exists — only `dragRecomputer` reads it, every other recomputer ignores it (harmless to
  // pass unconditionally, mirroring `refereeMove.ts`'s own identical capture).
  const from: Cell | undefined = command.type === "move_token" ? (state.combatants[command.combatantId]?.pos ?? undefined) : undefined;
  // The `move_token` PRE-apply committed-path capture, the twin of the `from` capture just above
  // and for the same reason: `movePathAnchors` must read the
  // mover at its ORIGIN, which only the referee's own input `state` still shows. It rides the same
  // `anchorPathTo`/`movementContext`/`moveBudgetFor` derivation the `move_token` reducer computes
  // for its own engagement-stop check — one path algorithm, never a second that could disagree.
  // A command that carries its own `path` (`landing-zone-full-automation` Q1) walks that one.
  const movePath: readonly Cell[] | undefined =
    command.type === "move_token" && from !== undefined
      ? (command.path ?? movePathAnchors(state, state.combatants[command.combatantId]!, command.to) ?? undefined)
      : undefined;

  const exec = createScratchExecutor(state);
  const applied = exec.apply(command, actorId, undefined);
  if (!applied.ok) return rejected(state, applied.error.message, "illegal");

  switch (command.type) {
    case "activate_unit":
      driveActivation(exec, ctx, command.combatantId);
      break;
    case "end_turn":
      driveEndTurn(exec, ctx, { ended: command.combatantId, turnOrdinal: state.activation.turnOrdinal });
      break;
    case "end_round":
      driveEndRound(exec, ctx, state.activation.round);
      break;
    case "move_token":
      driveMoveToken(exec, ctx, { moved: command.combatantId, from, path: movePath, before: state });
      break;
    case "teleport_token":
      driveNoFromMove(exec, ctx, { moved: command.combatantId, by: "teleport" });
      snapKraulLineInto(exec, ctx, command.combatantId);
      break;
    case "place_token":
      driveNoFromMove(exec, ctx, { moved: command.combatantId, by: "place" });
      break;
    case "grant_action_allowance":
      // No followup chain — hooked purely for the PRE-apply gate above.
      break;
    case "grant_ruling":
      // No followup chain. `grant_ruling` is hooked purely so its PRE-apply gates above sit on
      // the one path the room and the AI funnel share — the apply itself is a plain reducer
      // write, and nothing observes a ruling landing.
      break;
    case "boost":
      driveBoost(exec, ctx, { boosted: command.combatantId, choices: command.choices });
      break;
    case "prepare":
      fireActionTakenInto(exec, ctx, { carrierId: command.combatantId, actionId: command.held.readiedActionId });
      break;
    case "stand_up":
      // Clearing Prone is an action-family moment content keys on (Sea Legs' free move).
      fireActionTakenInto(exec, ctx, { carrierId: command.combatantId, actionId: "stand_up" });
      break;
    case "set_door_state":
      if (command.open) driveDoorState(exec, ctx, command.unit);
      break;
    case "remove_combatant":
      // A removed source never takes its next turn: `source_gone` ends its `who:"source"` turn-keyed statuses and areas now.
      sourceGoneInto(exec, { actorId, ctx });
      resyncEngagementInto(exec, actorId);
      break;
    case "apply_status":
      // A GM marking a unit Destroyed by hand: it is gone as a source, as if destroyed in play.
      if (command.status === "Destroyed") sourceGoneInto(exec, { actorId, ctx });
      break;
    case "remove_status":
      // No followup of its own: hooked so `observeTrackChanges`' status-tie sweep ends what was
      // tied to the removed status (a GM clearing a Lock On clears Markerlit).
      break;
    case "add_combatant": {
      // A deploy that fields a roster Bondmate pair plants Bonded's `Bondmate` status.
      const steps = bondmatePlantSteps(exec.state);
      if (steps.length > 0) unwrap(exec.apply({ type: "apply_resolved", actorId, steps, kind: "bondmate" }, actorId, undefined));
      break;
    }
  }
  return exec.finish();
}
