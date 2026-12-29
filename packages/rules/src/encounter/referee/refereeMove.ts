/**
 * **`refereeMove`** — the referee entry point for the room's **`request_move` PLAY-mode
 * voluntary-movement path**: `move_declared` and its interrupts (the movement checkpoint,
 * `./moveDeclared.ts`), the `move_token` command, then `moved` and `movement_ended` with their
 * rules (the recompute, the hazards, the mover's `move` family, the movement's end; `./movement.ts`) —
 * composed as an ordered {@link RefereePlan} against a scratch history, mirroring
 * `refereeIntent`/`refereeSelfAction`/etc.'s own "compose off-history, the room walks the plan
 * through its REAL history" contract.
 *
 * **Why this is its own entry point, not a `refereeIntent` branch.** `request_move` is routed off
 * `backend/src/encounterRoom.ts`'s `handle` BEFORE the generic `resolveIntent`/`resolveIntentAfterReveal`
 * ladder even starts (Move never runs the dice-resolution pipeline) — same posture as every other
 * bespoke intent's own referee entry point. What sets this one apart from its siblings: it is the
 * ONE entry point that can return **applied entries AND a rejection together** (shape 3 below).
 * A checkpoint offer (Overwatch) halts the WHOLE gather before anything applies, so the halted
 * mode is "zero entries + needsDecision," matching every other halt.
 *
 * **The three plan shapes this function returns:**
 *   1. **Halted** (`NeedsDecisionSignal`): `{entries: [], needsDecision, finalState: state}` — the
 *      one exception being a re-submit that carries recorded "decline" answers, whose
 *      `record_move_reaction_decline` entries commit even on a halt (see `haltedMovePlan`) — the
 *      SAME echo/re-submit contract every other decision round-trip uses. Nothing has applied, and
 *      the whole call re-runs from scratch on the answered re-submit, replaying its draws out of
 *      the echoed `recordedDice`. **TWO sites raise it**, not one: `gatherMoveCheckpoint`'s
 *      Overwatch offer, and — since `silent-equipment-autopick` Phase 2 — the post-move hazard
 *      chain's System Trauma / structure-interception picks (dangerous terrain, a mine detonation,
 *      a bulldoze run-over), whose `who` is the DAMAGED combatant rather than the mover.
 *   2. **Cleared, move commits**: `{entries: [...], finalState}` — in order, the folded Boost and
 *      its hook chain (when only a Boost reaches `to` and the intent does not opt out with `autoBoost: false`, `move-auto-boost`), a settled
 *      interrupt's own commands, the `move_token` entry, then `moved`'s and `movement_ended`'s
 *      entries.
 *   3. **Entries AND a rejection** (the one genuinely mixed mode): something committed before the
 *      `move_token` failed (recorded declines, an interrupt's settlement, a Covering Fire split's
 *      dropped rest with its record clear), so the plan is `{entries: <committed so far>,
 *      rejection, finalState}`. **The room MUST apply `entries` for real before surfacing the
 *      rejection** (see this function's own call-site doc in `encounterRoom.ts`). The common case
 *      (a plain out-of-turn/over-budget/footprint-blocked move) is `{entries: [], rejection}`. Since
 *      `event-engine-lifecycle` 5.2 the move family fires only after the move lands (D9, BC-060),
 *      so a `move` clause can no longer cause the rejection of the move it triggers on.
 *
 * **What stays room-side, in front of this call** (mirrors `refereeIntent`'s own list): the
 * ownership gate (`canResolveIntent`, already run in `handle`'s `encounter_intent` case for EVERY
 * intent including `request_move`) and `resolutionAttribution`; `broadcastMovePaused` (the
 * table-wide ephemeral "X's move awaits a reaction" notice — transport, not adjudication);
 * `sendDecisionPrompt`'s socket + GM-backstop ROUTING; flush/persistence, `broadcastChange`,
 * per-socket projection.
 *
 * **Deliberately NOT chained**: unlike {@link "./refereeIntent".spawnDestructionConsequences}'s
 * OTHER call sites (`fireActionTaken`'s `chainDestroyAndMoveFollowups`), a fired `on_move`'s own
 * `stepsMovePosition` (a clause that itself displaces something) does NOT re-trigger
 * `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` here — only its `stepsLandDestroy` half is chained.
 *
 * **The post-move rules live in `./movement.ts`** (built from `./moveFollowups.ts`'s links), shared
 * with `refereeCommand.ts`'s raw `move_token` and `refereeIntent.ts`'s walk.
 */
import { observeTrackChanges } from "./trackObserver";
import {
  applyEncounter,
  hasStatus,
  hasSweptTrampleThisTurn,
  moveBudgetFor,
  movePathThrough,
  moveReaches,
  moveBoostFold,
  tagCell,
  encounterGridMode,
  moveBoostRefusal,
  movePathAnchors,
  worldFor,
  type Cell,
  type EncounterState,
  type MoveTokenCommand,
  type WalkTokenCommand,
  type ResolvedStep,
  type RecordMoveReactionDeclineCommand,
  type SplitMove,
} from "@lancer-vtt/domain";
import type { RequestMove } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { NeedsDecisionSignal, moveSpacesPromptId } from "../effects";
import { heldReactionMove, reactionMoveLandings } from "../observedMove";
import { settleInterrupts, settlementCommands } from "../moveInterrupts";
import {
  COVERING_FIRE_SPLIT_ID,
  MOVE_REACTION_DECLINE_OPTION,
  MOVE_REACTION_TAKE_OPTION,
  declineCommandsFor,
  moveCheckpointPromptId,
  splitMoveAnswer,
  type MoveCheckpointContext,
} from "../checkpointRegistry";
import { trampledCharacterIds } from "../trample";
import type { EventLoop } from "../events/loop";
import { fireMoveTriggerInto, type MoveFollowupCtx } from "./moveFollowups";
import { adjudicateCommand } from "./refereeCommand";
import { raiseMoveDeclared } from "./moveDeclared";
import { runMovement } from "./movement";
import { askPendingReactionMove, landingPick } from "./reactionMoves";
import { createIntentLoop, headlessAbout, type IntentLoop } from "./refereeIntent";
import { createScratchExecutor } from "./scratchExecutor";
import type { RefereeCtx, RefereePlan, RefereePlanEntry, RefereeRejection } from "./types";

/** `refereeMove`'s bounded call context — `RefereeCtx` (`dice`/`overlay`/`checkpointConsumers`, ALL used by this entry point, unlike `refereeIntent`'s ctx which leaves `checkpointConsumers` idle) plus `actorId` (command-log attribution). No `releaseCtx` — a held action can't hold a move. */
export type RefereeMoveCtx = RefereeCtx & {
  actorId: string;
  /** The move's one recording source and the loop over it, from {@link refereeMove}; absent, each path builds its own pair over `intent.recordedDice`. */
  intentLoop?: IntentLoop;
};

/** The move's recording source and loop: the entry point's, else a fresh pair (`decisions/0164` Decision 1: one per chain). */
function moveLoop(intent: RequestMove, ctx: RefereeMoveCtx): IntentLoop {
  return ctx.intentLoop ?? createIntentLoop(intent, ctx.dice);
}

/**
 * Drive the shared tail every `refereeMove` branch ends on: the `move_token` command itself, then
 * (only if it applied) `moved` and `movement_ended`. See this file's header, mode 3, for the
 * entries-and-rejection shape.
 *
 * **`loop.dice` is the chain's ONE recording source, not `ctx.dice`** (`decisions/0164` Decision 1);
 * the loop is the call's one event loop over it (`event-engine-lifecycle` D2).
 * Every draw on this tail — the `on_move` fire, dangerous terrain, each mine detonation, the
 * bulldoze sweep — has to be in the same replayable log as whatever the checkpoint gather drew
 * ahead of it, because this chain CAN halt (the hazards' System Trauma picks) and a halt only reproduces if the
 * whole prefix was recorded. The caller supplies the instance; this function never builds one, so
 * there is exactly one wrapper per chain and no way to nest a second over the same recorded log
 * (which would replay the checkpoint's draws AGAIN into the hazards — silent corruption, the
 * project's R2). The ctx is rebound rather than mutated so every helper below, and everything they
 * reach through `MoveFollowupCtx`, sees the recording source with no signature edits
 * (`RecordingDiceSource` is a structural subtype of `DiceSource`).
 *
 * **`choices`/`interactive` ride the followup ctx, and they are what make the hazards ASK.** The
 * post-move chain's three destroy-capable links — dangerous terrain, each mine detonation, the
 * bulldoze sweep — reach `resolveDamageCascade`, whose System Trauma row hands the "of your
 * choice" pick to the mech's owner (Core p.80) when it is interactive and has no recorded answer.
 * `refereeMove` passes `intent.choices` + `interactive: true`; `refereeCommand`'s raw `move_token`
 * COMMAND path passes neither and keeps the deterministic first-valid auto-pick that
 * `../tables.ts` names the permanent fallback leg. Two tiers, one interactive and one
 * deterministic — the shipped shape, not a scope cut.
 */
function driveMoveAndFollowups(args: {
  state: EncounterState;
  ctx: RefereeMoveCtx;
  /** The call's one event loop, over its one recording dice source. */
  loop: EventLoop;
  actorId: string;
  moved: string;
  to: Cell;
  from: Cell | undefined;
  fireOnMove: boolean;
  /** The intent's chosen route (Q1), carried onto the `move_token`; absent, the engine's route. */
  path?: readonly Cell[];
  /**
   * The route this move walks (`path`, or the engine's), read by `on_move`, the bulldoze sweep
   * and the Trample sweep. {@link movePathAnchors} when absent.
   */
  route?: readonly Cell[];
  /**
   * The whole movement `on_move` reports, when this move is the rest of a Covering Fire split
   * (Q5, Q6): its start cell and whole path. Absent, the move reports itself.
   */
  movement?: { from: Cell; path: readonly Cell[] };
  /** The first half's trampled characters, when this move is the rest of a split that spent the sweep (`trampleInto`'s `sweptBy`). */
  sweptBy?: readonly string[];
  /** Recorded prompt answers off the intent — threaded to every hazard cascade this tail runs. */
  choices?: Record<string, string>;
  /** Interactive mode — an unrecorded System Trauma pick on this tail halts the whole move. */
  interactive?: boolean;
  /** False for a Covering Fire split's first half: the movement ends with its rest (`movement_ended`). */
  endsMovement?: boolean;
  /** The GM override's forced move (`decisions/0209`): the move is a `walk_token` over `route`, not a `move_token`. */
  forced?: true;
}): RefereePlan {
  const { state, actorId, moved, to, from, fireOnMove, path, movement, sweptBy, choices, interactive, endsMovement = true, forced } = args;
  const { loop } = args;
  const ctx: RefereeMoveCtx = { ...args.ctx, dice: loop.dice };
  const followupCtx: MoveFollowupCtx = { actorId: ctx.actorId, dice: loop.dice, overlay: ctx.overlay, choices, interactive, loop };
  const exec = createScratchExecutor(state);
  // The committed anchor path: the caller's `route` (the intent's chosen `path` when it carries
  // one, which the reducer checks), else derived ONCE off the PRE-move state and reused by the
  // consumers below.
  // `movePathAnchors` reads over the SAME `anchorPathTo` + `movementContext` +
  // `moveBudgetFor` the `move_token` reducer itself computes for its engagement-stop check — so
  // there is exactly one path algorithm in the engine and the trigger event, the sweep, and the
  // reducer's own stop test can never disagree.
  // `undefined` for a placement (no `from`) or a destination the mover can't legally reach, which
  // is exactly when neither consumer wants a path.
  const mover = state.combatants[moved];
  const declaredPath = args.route ?? path ?? (from !== undefined && mover !== undefined ? (movePathAnchors(state, mover, to) ?? undefined) : undefined);
  const command: MoveTokenCommand | WalkTokenCommand =
    forced === true && declaredPath !== undefined
      ? { type: "walk_token", actorId, combatantId: moved, path: [...declaredPath] }
      : { type: "move_token", actorId, combatantId: moved, to, ...(path !== undefined ? { path: [...path] } : {}) };
  const before = exec.state;
  const result = exec.apply(command, actorId, undefined);
  if (!result.ok) {
    const { entries, finalState } = exec.finish();
    return { entries, rejection: { message: result.error.message, category: "illegal" }, finalState };
  }
  // Q6: the move family's distance is the whole route's step count, never the straight from-to
  // line, and a split move's rest reports the whole movement.
  const walked = movement?.path ?? declaredPath;
  const start = movement?.from ?? from;
  const family = fireOnMove && start !== undefined ? { from: start, to, ...(walked !== undefined ? { path: walked, spaces: walked.length - 1 } : {}) } : undefined;
  runMovement({
    moved: { exec, ctx: { ...followupCtx, loop }, mover: moved, from, path: declaredPath, by: "move", ...(family !== undefined ? { family } : {}), hazards: true, ...(sweptBy !== undefined ? { sweptBy } : {}) },
    endsMovement: endsMovement && from !== undefined,
    // The watchers react to the whole movement (a Covering Fire split's rest reports it all).
    ...(from !== undefined ? { observed: { before, move: { moverId: moved, from: start ?? from, to, ...(walked !== undefined ? { path: walked } : {}) } } } : {}),
  });
  return exec.finish();
}

/**
 * Build the halted plan a `NeedsDecisionSignal` anywhere in this entry point turns into — the
 * checkpoint gather's Overwatch offer AND, since `silent-equipment-autopick` Phase 2, any System
 * Trauma / structure-interception pick raised by the post-move hazard chain.
 *
 * **Zero entries, `finalState: state`, and that is not a simplification.** Both halt sites are
 * `decisions/0094` mode 2 (whole-resolution re-run): the scratch pass is discarded and the whole
 * move — gather, `move_token`, then `moved`'s rules (recompute, terrain, mines, bulldoze, `on_move`) — re-runs
 * from the pre-move state on the answered re-submit. It reproduces because `recordedDice` echoes
 * the ONE recording source this chain drew through (`decisions/0164` Decision 1), so every draw
 * ahead of the halt point replays out of the log rather than being re-rolled.
 *
 * **The one exception is `declineEntries`** (`overwatch-mid-move` Q2 = (ii)): the
 * `record_move_reaction_decline` commands this re-submit's recorded "decline" answers owe. They
 * commit even though the move halts, because a watcher's decline must survive a halt on a LATER
 * watcher and the mover re-dragging from there — that re-drag is a fresh intent with no
 * `choices`, so a decline carried only in the echoed intent would be asked again. `state` is
 * then the post-decline state; the re-submit re-runs against it and draws nothing new (the
 * gather never rolls).
 *
 * `who` falls back to the mover, but a hazard halt supplies its own: `resolveStructureDamage`
 * throws with `who: target.id`, which on the bulldoze/mine paths is a RUN-OVER victim, not the
 * mover. Never substitute the mover for it.
 */
function haltedMovePlan(args: { state: EncounterState; intent: RequestMove; err: NeedsDecisionSignal; recordedDice: number[]; declineEntries?: RefereePlanEntry[] }): RefereePlan {
  const { state, intent, err, recordedDice, declineEntries = [] } = args;
  const echoedIntent: RequestMove = { ...intent, recordedDice };
  return {
    entries: declineEntries,
    needsDecision: {
      who: err.who ?? intent.combatantId,
      promptId: err.promptId,
      prompt: err.prompt,
      options: err.options,
      answerKind: err.answerKind,
      ...(err.title !== undefined ? { title: err.title } : {}),
      intent: echoedIntent,
    },
    finalState: state,
  };
}

/**
 * Apply `declines` to a scratch copy of `state` — the plan's leading entries and the state the
 * gather and the move then run against. No declines ⇒ `state` itself, no entries.
 */
function applyDeclines(state: EncounterState, declines: readonly RecordMoveReactionDeclineCommand[], actorId: string): { entries: RefereePlanEntry[]; state: EncounterState } {
  if (declines.length === 0) return { entries: [], state };
  const exec = createScratchExecutor(state);
  for (const d of declines) unwrap(exec.apply(d, actorId, undefined));
  const { entries, finalState } = exec.finish();
  return { entries, state: finalState };
}

/**
 * The Boost a destination needs ({@link moveBoostFold}, `move-auto-boost`), folded ahead of the move:
 * the `boost` command through {@link refereeCommand}, so its own hook chain (the reveal-on-Boost
 * sweep, then `on_action_taken` for `"boost"`) runs exactly as a pressed Boost's does. Never a
 * `batch`: the room skips a batch's hook chains (`pre-activation-affordances` D6). Every intent folds
 * (the browser drag, CLI `move`, the AI) unless it opts out with `autoBoost: false` (`move --no-boost`). The entries join
 * the move's plan, so the room commits Boost and move as one undo step. A destination only a Boost
 * reaches, when the Boost is refused, is a rejection naming why.
 *
 * A destination past the bare Boost's reach (`short`) folds a Boost only when the intent opts in to
 * a Boost rider and the riders reach it (`auto-boost-bonus-move-reach`): Afterburners' rolled move,
 * or a rider's flight over an obstacle. When a rider granted move but its roll falls short,
 * `boostOnly` says the Boost and its roll stand without the move, so a re-sent drop can't re-roll
 * them.
 */
function foldBoost(args: {
  state: EncounterState;
  intent: RequestMove;
  ctx: RefereeMoveCtx;
  loop: EventLoop;
}): { entries: RefereePlanEntry[]; state: EncounterState; boostOnly?: true } | { rejection: RefereeRejection } {
  const { state, intent, ctx, loop } = args;
  if (intent.autoBoost === false) return { entries: [], state };
  const move = { moverId: intent.combatantId, to: intent.to as Cell, ...(intent.path !== undefined ? { path: intent.path as Cell[] } : {}) };
  const fold = moveBoostFold(state, { ...move, actorId: ctx.actorId });
  if (fold.kind === "none") return { entries: [], state };
  if (fold.kind === "refused") return { rejection: { message: moveBoostRefusal(fold.blocker), category: "illegal" } };
  if (fold.kind === "short" && !Object.keys(intent.choices ?? {}).some((k) => k.startsWith("optIn:"))) return { entries: [], state };
  // The intent's answers ride the Boost command too: its `on_action_taken` opt-ins (Rapid Burst
  // Jump Jets' flight) read `command.choices`, so a fold that dropped them would always decline.
  const plan = adjudicateCommand(state, { type: "boost", actorId: ctx.actorId, combatantId: intent.combatantId, ...(intent.choices !== undefined ? { choices: intent.choices } : {}) }, {
    actorId: ctx.actorId,
    dice: loop.dice,
    overlay: ctx.overlay,
    choices: intent.choices,
    interactive: true,
    loop,
  });
  if (plan.rejection !== undefined) return { rejection: plan.rejection };
  if (fold.kind === "boost") return { entries: plan.entries, state: plan.finalState };
  const after = plan.finalState.combatants[move.moverId]!;
  if (moveReaches(plan.finalState, after, move)) return { entries: plan.entries, state: plan.finalState };
  const bare = applyEncounter(state, { type: "boost", actorId: ctx.actorId, combatantId: move.moverId });
  const riderGrantedMove = bare.ok && moveBudgetFor(plan.finalState, after) > moveBudgetFor(bare.value.state, bare.value.state.combatants[move.moverId]!);
  return riderGrantedMove ? { entries: plan.entries, state: plan.finalState, boostOnly: true } : { entries: [], state };
}

/** The route a move to `to` walks: the intent's chosen `path`, else the engine's ({@link movePathAnchors}); `undefined` when the engine can't route it. */
function routeOf(state: EncounterState, args: { moverId: string; to: Cell; path: readonly Cell[] | undefined }): Cell[] | undefined {
  if (args.path !== undefined) return [...args.path];
  const mover = state.combatants[args.moverId];
  return mover === undefined ? undefined : (movePathAnchors(state, mover, args.to) ?? undefined);
}

/** The checkpoint's declared move over `route` (Q6: its step count is the distance). */
function declaredMoveOver(args: { moverId: string; from: Cell; to: Cell; route: readonly Cell[] | undefined }): MoveCheckpointContext["declaredMove"] {
  const { moverId, from, to, route } = args;
  return { moverId, from, to, ...(route !== undefined ? { path: route, spaces: route.length - 1 } : {}) };
}

/**
 * The first half of a move Covering Fire splits (`landing-zone-full-automation` Q5): the shooter
 * picked `route[at]`, so the move commits up to that cell and holds. The plan is the prefix and
 * its followups (no `on_move`: the rest fires it for the whole movement), then `set_split_move`,
 * plus a "take the shot now" prompt to the shooter that echoes the rest of the move. The shooter
 * fires their reaction attack at the held mover, then re-sends the echo, and
 * {@link refereeHeldRemainder} commits the rest.
 *
 * The record keeps who the first half trampled when it spent the Trample sweep (Q4), so the rest
 * hits everyone else the movement crosses.
 */
function driveSplitPrefix(args: {
  state: EncounterState;
  ctx: RefereeMoveCtx;
  loop: EventLoop;
  intent: RequestMove;
  from: Cell;
  route: readonly Cell[];
  split: { shooterId: string; at: number };
}): RefereePlan {
  const { state, ctx, loop, intent, from, split } = args;
  const { actorId } = ctx;
  const moverId = intent.combatantId;
  // The engine's route cells come back untagged (`Cell`'s doc); the held cell becomes the mover's
  // `pos` and the record outlives this call, so every cell is tagged here.
  const route = args.route.map((c) => tagCell(encounterGridMode(state), c));
  const prefix = route.slice(0, split.at + 1);
  const held = prefix[prefix.length - 1]!;
  const sweptBefore = hasSweptTrampleThisTurn(state.combatants[moverId]?.current.resources);
  const plan = driveMoveAndFollowups({ state, ctx, loop, actorId, moved: moverId, to: held, from, fireOnMove: false, path: prefix, choices: intent.choices, interactive: true, endsMovement: false });
  if (plan.rejection !== undefined) return plan;
  const sweptAfter = hasSweptTrampleThisTurn(plan.finalState.combatants[moverId]?.current.resources);
  const trampled = !sweptBefore && sweptAfter ? trampledCharacterIds({ state, moverId, path: prefix }) : undefined;
  const exec = createScratchExecutor(plan.finalState);
  const record: SplitMove = { moverId, shooterId: split.shooterId, path: [...route], at: split.at, ...(trampled !== undefined ? { trampled } : {}) };
  unwrap(exec.apply({ type: "set_split_move", actorId, split: record }, actorId, undefined));
  const tail = exec.finish();
  const world = worldFor(state);
  const moverName = state.combatants[moverId]?.name ?? moverId;
  const shooterName = state.combatants[split.shooterId]?.name ?? split.shooterId;
  const to = route[route.length - 1]!;
  return {
    entries: [...plan.entries, ...tail.entries],
    needsDecision: {
      who: split.shooterId,
      promptId: moveCheckpointPromptId(COVERING_FIRE_SPLIT_ID, split.shooterId),
      prompt: `${moverName} holds at ${world.key(held)} for ${shooterName}'s Covering Fire — take the shot, then the move finishes to ${world.key(to)}.`,
      title: "Covering Fire",
      options: [
        { id: MOVE_REACTION_TAKE_OPTION, label: "Shot taken — finish the move" },
        { id: MOVE_REACTION_DECLINE_OPTION, label: "Hold fire — finish the move" },
      ],
      intent: { type: "request_move", combatantId: moverId, to, path: route.slice(split.at) },
    },
    finalState: tail.finalState,
  };
}

/**
 * The rest of a move held for Covering Fire ({@link driveSplitPrefix}): any `request_move` for the
 * held mover finishes it, and must name the declared end. It walks the record's remaining path,
 * never the intent's, and counts as the same movement (the Gotcha in the tracker): no checkpoint
 * gather (Overwatch triggers at the start of a movement, which was the prefix's), `on_move` fired
 * once for the whole path, and the Trample sweep shared. Then `set_split_move` clears the record.
 *
 * If the shot left the mover unable to move (destroyed, Immobilized by Hammerbeat), the rest is
 * dropped: the plan carries the mover's `move` clauses for the whole movement and the record's clear, plus a rejection naming why the move stops
 * (`refereeMove`'s mode 3, so the room commits the entries before reporting it). The unspent move
 * stays in the budget. A hazard on the way halts and re-runs like any move (its own dice chain).
 */
function refereeHeldRemainder(state: EncounterState, intent: RequestMove, ctx: RefereeMoveCtx & { held: SplitMove }): RefereePlan {
  const { actorId, held } = ctx;
  const world = worldFor(state);
  const moverName = state.combatants[held.moverId]?.name ?? held.moverId;
  const splitCell = held.path[held.at]!;
  const end = held.path[held.path.length - 1]!;
  if (!world.equals(intent.to as Cell, end)) {
    return {
      entries: [],
      rejection: { message: `${moverName}'s move is held at ${world.key(splitCell)} for Covering Fire; finish it to ${world.key(end)} first`, category: "illegal" },
      finalState: state,
    };
  }
  const remainder = held.path.slice(held.at);
  const { recordingDice: dice, loop } = moveLoop(intent, ctx);
  try {
    const plan = driveMoveAndFollowups({
      state,
      ctx,
      loop,
      actorId,
      moved: held.moverId,
      to: end,
      from: splitCell,
      fireOnMove: true,
      path: remainder,
      movement: { from: held.path[0]!, path: held.path },
      ...(held.trampled !== undefined ? { sweptBy: held.trampled } : {}),
      choices: intent.choices,
      interactive: true,
    });
    const exec = createScratchExecutor(plan.finalState);
    // A dropped rest lands no `moved`, but the movement's first half happened: the mover's `move`
    // clauses still fire for the movement (Covering Fire Mark's auto-clear), reporting it whole.
    if (plan.rejection !== undefined) {
      const first = held.path[0]!;
      fireMoveTriggerInto(exec, { actorId, dice, overlay: ctx.overlay, choices: intent.choices, interactive: true, loop }, { actorId, moved: held.moverId, declaredMove: { from: first, to: end, path: held.path, spaces: held.path.length - 1 } });
    }
    unwrap(exec.apply({ type: "set_split_move", actorId }, actorId, undefined));
    const tail = exec.finish();
    const rejection = plan.rejection !== undefined ? { ...plan.rejection, message: `${moverName}'s move stops at ${world.key(splitCell)}: ${plan.rejection.message}` } : undefined;
    return { entries: [...plan.entries, ...tail.entries], ...(rejection !== undefined ? { rejection } : {}), finalState: tail.finalState };
  } catch (err) {
    if (err instanceof NeedsDecisionSignal) return haltedMovePlan({ state, intent, err, recordedDice: dice.log() });
    throw err;
  }
}

/**
 * The referee for the room's `request_move` checkpoint pre-apply pass — see this file's header for
 * the three plan shapes. **Deploy/no-op exemption**: a placement (`from` undefined — the mover
 * isn't on the map yet) or a declared move to the SAME cell (world-geometry `equals`) skips the
 * checkpoint gather AND the `on_move` fire entirely, going straight to the move + its post-move
 * hook chain.
 *
 * **The halt window is the WHOLE call, not just the gather.** All THREE paths into
 * {@link driveMoveAndFollowups} — the `skipCheckpoint` early return and the two post-gather
 * shapes — sit inside a catch that turns a `NeedsDecisionSignal` into {@link haltedMovePlan},
 * because the post-move hazard chain can now raise one (`silent-equipment-autopick` Phase 2). Each
 * path echoes ITS OWN wrapper's log: the early return has no gather ahead of it, so echoing the
 * gather's instance there would be echoing a log that was never drawn into.
 *
 * **A Covering Fire split** (Q5) is the one halt that commits a move: when a re-submit's answers
 * pick a cell on the path ({@link splitMoveAnswer}), {@link driveSplitPrefix} commits up to it and
 * halts on the shooter's "take the shot now" prompt. While the record stands, a move by that mover
 * is the rest of the same movement ({@link refereeHeldRemainder}).
 */
/** {@link adjudicateMove} with the track observer's `track_damage`/`heat` fires after it (`trackObserver.ts`). */
export function refereeMove(state: EncounterState, intent: RequestMove, callCtx: RefereeMoveCtx): RefereePlan {
  const ctx = { ...callCtx, intentLoop: moveLoop(intent, callCtx) };
  return askPendingReactionMove(observeTrackChanges({ before: state, plan: adjudicateMove(state, intent, ctx), ctx: { ...ctx, loop: ctx.intentLoop.loop } }));
}

/**
 * **A reaction move** (`REACTION_MOVES`): the marked unit's off-turn Boost or grapple as a real move.
 * The landing is the answer under `move_spaces:<id>` (asked by {@link landingPick}); the intent's
 * own `to` is ignored. Then, as an ordinary move does: the movement checkpoint (an Overwatch offer
 * names this unit as the mover), the unit's own `move` family, the move itself (an `apply_resolved`
 * `move` step, since `move_token` is the acting unit's and spends its budget), and the post-move
 * chain (dangerous terrain, mines, auras). The marker comes off with the move; staying spends it
 * too. A halt anywhere re-runs the whole Boost on the answer.
 */
function refereeReactionMove(state: EncounterState, intent: RequestMove, ctx: RefereeMoveCtx): RefereePlan {
  const { actorId } = ctx;
  const moverId = intent.combatantId;
  const mover = state.combatants[moverId]!;
  const from = mover.pos;
  const world = worldFor(state);
  const { recordingDice: dice, loop } = moveLoop(intent, ctx);
  const answer = intent.choices?.[moveSpacesPromptId(moverId)];
  const to = answer === undefined ? undefined : reactionMoveLandings(state, moverId).find((c) => world.key(c) === answer);
  if (from == null || to === undefined) {
    const ask = landingPick(state, moverId);
    if (ask === undefined) return { entries: [], rejection: { message: `${mover.name} has no space to Boost from`, category: "illegal" }, finalState: state };
    return { entries: [], needsDecision: ask, finalState: state };
  }
  const clear: ResolvedStep = { op: "status_remove", target: moverId, status: heldReactionMove(mover)!.status };
  if (world.equals(from, to)) {
    const exec = createScratchExecutor(state);
    unwrap(exec.apply({ type: "apply_resolved", actorId, steps: [clear], kind: "move_reaction" }, actorId, undefined));
    return exec.finish();
  }
  const path = movePathThrough(state, mover, { via: [], to }) ?? undefined;
  const followupCtx: MoveFollowupCtx = { actorId, dice, overlay: ctx.overlay, choices: intent.choices, interactive: true, loop };
  try {
    raiseMoveDeclared(loop, {
      checkpoint: { state, declaredMove: declaredMoveOver({ moverId, from, to, route: path }), choices: intent.choices, interactive: true, dice, overlay: ctx.overlay },
      consumers: ctx.checkpointConsumers,
    });
    const exec = createScratchExecutor(state);
    const steps: ResolvedStep[] = [{ op: "move", target: moverId, from, to }, clear];
    unwrap(exec.apply({ type: "apply_resolved", actorId, steps, kind: "move_reaction" }, actorId, { kind: "resolution", resolution: { steps, kind: "move_reaction", actorId, about: headlessAbout(moverId, "boost") }, revealedIds: [] }));
    // One chain (D10): a reaction Boost is movement, so it bulldozes, tramples and is seen by the watchers.
    runMovement({
      moved: { exec, ctx: { ...followupCtx, loop }, mover: moverId, from, path, by: "reaction", family: { from, to, ...(path !== undefined ? { path, spaces: path.length - 1 } : {}) }, hazards: true },
      endsMovement: true,
      observed: { before: state, move: { moverId, from, to, ...(path !== undefined ? { path } : {}) } },
    });
    return exec.finish();
  } catch (err) {
    if (err instanceof NeedsDecisionSignal) return haltedMovePlan({ state, intent, err, recordedDice: dice.log() });
    throw err;
  }
}

/**
 * **The GM override's move** (`decisions/0209`, `gm-override-mode` 2.4): `intent` walked past every
 * move rule — the turn, the budget, the status bars, engagement — over its own `path` or the
 * engine's cheapest route regardless of budget, as a `walk_token`. Everything around the move runs
 * as for a legal one: the checkpoint gather (an Overwatch offer halts it), the `on_move` triggers,
 * and the post-move chain (dangerous terrain, mines, auras, bulldoze, Trample, the watchers). No
 * auto-Boost and no split: a forced move needs no budget. Structure stays: the mover is on the map
 * and the route exists. A halt echoes the plain `request_move`; `refereeForce` re-wraps it.
 */
export function refereeForcedMove(state: EncounterState, intent: RequestMove, callCtx: RefereeMoveCtx): RefereePlan {
  const ctx = { ...callCtx, intentLoop: moveLoop(intent, callCtx) };
  return observeTrackChanges({ before: state, plan: forcedMovePlan(state, intent, ctx), ctx: { ...ctx, loop: ctx.intentLoop.loop } });
}

function forcedMovePlan(state: EncounterState, intent: RequestMove, ctx: RefereeMoveCtx): RefereePlan {
  const { actorId } = ctx;
  const moverId = intent.combatantId;
  const mover = state.combatants[moverId];
  const refuse = (message: string): RefereePlan => ({ entries: [], rejection: { message: `gm_force: ${message}`, category: "unresolvable" }, finalState: state });
  if (mover === undefined) return refuse(`no combatant "${moverId}"`);
  const from = mover.pos ?? undefined;
  if (from === undefined) return refuse(`${mover.name} is not on the map — place it`);
  const to = intent.to as Cell;
  const route = (intent.path as Cell[] | undefined) ?? movePathThrough(state, mover, { via: [], to }) ?? undefined;
  if (route === undefined) return refuse(`${mover.name} has no route to ${worldFor(state).key(to)}`);
  if (route.length < 2) return { entries: [], finalState: state };
  const { recordingDice, loop } = moveLoop(intent, ctx);
  const checkpointCtx: MoveCheckpointContext = {
    state,
    declaredMove: declaredMoveOver({ moverId, from, to, route }),
    choices: intent.choices,
    interactive: true,
    dice: recordingDice,
    overlay: ctx.overlay,
  };
  const declined = applyDeclines(state, declineCommandsFor(checkpointCtx, ctx.checkpointConsumers, actorId), actorId);
  try {
    raiseMoveDeclared(loop, { checkpoint: { ...checkpointCtx, state: declined.state }, consumers: ctx.checkpointConsumers });
    const plan = driveMoveAndFollowups({
      state: declined.state,
      ctx,
      loop,
      actorId,
      moved: moverId,
      to,
      from,
      fireOnMove: true,
      route,
      choices: intent.choices,
      interactive: true,
      forced: true,
    });
    return declined.entries.length === 0 ? plan : { ...plan, entries: [...declined.entries, ...plan.entries] };
  } catch (err) {
    if (err instanceof NeedsDecisionSignal) return haltedMovePlan({ state: declined.state, intent, err, recordedDice: recordingDice.log(), declineEntries: declined.entries });
    throw err;
  }
}

function adjudicateMove(state: EncounterState, intent: RequestMove, ctx: RefereeMoveCtx): RefereePlan {
  const reactor = state.combatants[intent.combatantId];
  const turn = state.activation.turn;
  if (reactor !== undefined && heldReactionMove(reactor) !== undefined && !(turn.phase === "acting" && turn.actor === reactor.id)) return refereeReactionMove(state, intent, ctx);
  const held = state.activation.splitMove;
  if (held !== undefined && held.moverId === intent.combatantId) return refereeHeldRemainder(state, intent, { ...ctx, held });
  const { actorId } = ctx;
  const mover = state.combatants[intent.combatantId];
  const from = mover?.pos ?? undefined;
  const to = intent.to as Cell;
  const path = intent.path as Cell[] | undefined;
  // A chosen path that loops back to its start is a real move, so only a pathless same-cell move skips.
  const skipCheckpoint = from === undefined || (worldFor(state).equals(from, to) && path === undefined);

  const { recordingDice, loop } = moveLoop(intent, ctx);

  if (skipCheckpoint) {
    // A placement or a zero-distance move skips the gather but still runs the FULL post-move
    // hazard chain below, which draws and can halt, so it records on the move's one source too.
    // It is easy to read this path as "nothing to record"; it is not. See `decisions/0164`
    // Decision 1.
    try {
      return driveMoveAndFollowups({
        state,
        ctx,
        loop,
        actorId,
        moved: intent.combatantId,
        to,
        from,
        fireOnMove: false,
        path,
        choices: intent.choices,
        interactive: true,
        // A placement or a pathless same-cell move is no movement.
        endsMovement: false,
      });
    } catch (err) {
      if (err instanceof NeedsDecisionSignal) return haltedMovePlan({ state, intent, err, recordedDice: recordingDice.log() });
      throw err;
    }
  }

  const moverId = intent.combatantId;
  const checkpointCtx: MoveCheckpointContext = {
    state,
    declaredMove: declaredMoveOver({ moverId, from, to, route: routeOf(state, { moverId, to, path }) }),
    choices: intent.choices,
    interactive: true,
    dice: recordingDice,
    overlay: ctx.overlay,
  };
  // Record this re-submit's "decline" answers FIRST (see `haltedMovePlan`'s `declineEntries`):
  // the gather and the move both run against the post-decline state, and the declines commit
  // whether the move clears or halts on a later watcher.
  const declined = applyDeclines(state, declineCommandsFor(checkpointCtx, ctx.checkpointConsumers, actorId), actorId);
  try {
    // The folded Boost comes first: Overwatch triggers on "any movement (including BOOST)"
    // (Core p.61), and the gather and the move both read the budget the Boost leaves. It runs
    // inside the try on the same recording source, so a halt later in the move re-runs it on the
    // re-submit rather than committing it.
    const boost = foldBoost({ state: declined.state, intent, ctx, loop });
    if ("rejection" in boost) return { entries: declined.entries, rejection: boost.rejection, finalState: declined.state };
    if (boost.boostOnly) return { entries: [...declined.entries, ...boost.entries], finalState: boost.state };
    // The route is taken after the Boost: the engine's route to a cell only a Boost reaches exists only once the Boost is in the budget.
    const route = routeOf(boost.state, { moverId, to, path });
    const gatherCtx: MoveCheckpointContext = { ...checkpointCtx, state: boost.state, declaredMove: declaredMoveOver({ moverId, from, to, route }) };
    raiseMoveDeclared(loop, { checkpoint: gatherCtx, consumers: ctx.checkpointConsumers });
    // An accepted interrupt (Impending Threat, Moving Target) asks the mover, then the watcher's
    // shot, before the move goes on (`moveInterrupts.ts`).
    const settled = settleInterrupts({ state: boost.state, moverId, choices: intent.choices, overlay: ctx.overlay });
    if (settled.kind === "give_up") {
      const exec = createScratchExecutor(declined.state);
      for (const c of settlementCommands(actorId, settled)) unwrap(exec.apply(c, actorId, undefined));
      const done = exec.finish();
      return { entries: [...declined.entries, ...done.entries], rejection: { message: settled.message, category: "illegal" }, finalState: done.finalState };
    }
    if (settled.kind === "shoot") {
      const exec = createScratchExecutor(declined.state);
      for (const c of settlementCommands(actorId, settled)) unwrap(exec.apply(c, actorId, undefined));
      const done = exec.finish();
      const halted = haltedMovePlan({ state: done.finalState, intent, err: settled.ask, recordedDice: recordingDice.log() });
      return { ...halted, entries: [...declined.entries, ...done.entries] };
    }
    const interruptCommands = settlementCommands(actorId, settled);
    // The gather cleared (every offer answered/declined): the move, then the one move chain, whose
    // `moved` fires `on_move` after the move lands (D9). `recordingDice` is threaded, NOT
    // rebuilt: the followups continue the SAME log the gather was drawing into, so a halt further
    // down the chain echoes one continuous prefix. A second wrapper over `recordedDice` here would
    // replay the gather's draws into the hazards instead (`decisions/0164` Decision 1, R2).
    //
    // **Inside the try on purpose.** The tail is now halt-capable too, and one catch serving both
    // the gather and the tail is what makes the two halts echo the identical prefix — the gather's
    // own draws plus whatever the hazards drew before they asked.
    // A settled interrupt's own commands (the shot marker cleared, Moving Target's reload) commit with the move, ahead of it.
    const interrupts = (() => {
      if (interruptCommands.length === 0) return { entries: [] as RefereePlanEntry[], state: boost.state };
      const exec = createScratchExecutor(boost.state);
      for (const c of interruptCommands) unwrap(exec.apply(c, actorId, undefined));
      const done = exec.finish();
      return { entries: done.entries, state: done.finalState };
    })();
    const split = route !== undefined ? splitMoveAnswer(gatherCtx, ctx.checkpointConsumers) : undefined;
    const moved =
      split !== undefined && route !== undefined
        ? driveSplitPrefix({ state: interrupts.state, ctx, loop, intent, from, route, split })
        : driveMoveAndFollowups({
            state: interrupts.state,
            ctx,
            loop,
            actorId,
            moved: moverId,
            to,
            from,
            fireOnMove: true,
            path,
            ...(route !== undefined ? { route } : {}),
            choices: intent.choices,
            interactive: true,
          });
    const plan = interrupts.entries.length === 0 ? moved : { ...moved, entries: [...interrupts.entries, ...moved.entries] };
    // A move that fails with nothing fired takes its folded Boost back with it: the player asked to move, not to Boost.
    if (plan.rejection !== undefined && plan.entries.length === 0) return { entries: declined.entries, rejection: plan.rejection, finalState: declined.state };
    const leading = [...declined.entries, ...boost.entries];
    return leading.length === 0 ? plan : { ...plan, entries: [...leading, ...plan.entries] };
  } catch (err) {
    if (err instanceof NeedsDecisionSignal) {
      return haltedMovePlan({ state: declined.state, intent, err, recordedDice: recordingDice.log(), declineEntries: declined.entries });
    }
    throw err;
  }
}
