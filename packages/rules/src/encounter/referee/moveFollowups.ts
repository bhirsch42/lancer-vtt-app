/**
 * **The move chain's rule bodies** — the `from`-threaded recompute
 * (`MOVE_LISTENER_RECOMPUTERS` then `SETTLE_RECOMPUTERS`), `dangerous-terrain`'s post-move entry
 * check, the mine ARM-then-TRIGGER sweep, the bulldoze sweep, the trample sweep, the mover's `move`
 * family, the `movement` duration's end and the watchers' observed-move window. `./movement.ts`'s
 * `MOVED_RULES`/`MOVEMENT_ENDED_RULES` decide the order and which moves run them; every entry point
 * reaches them through its `runMovement` (`event-engine-lifecycle` D10), so no chain can drift.
 * `turn_ended`'s dangerous-terrain rule (`refereeCommand.ts`) reuses {@link tickDangerousTerrainInto}.
 *
 * **Ctx need is narrow and shared** (`{actorId, dice, overlay}` plus the optional
 * `choices`/`interactive` pair, `MoveFollowupCtx` below) — no `checkpointConsumers` (the checkpoint
 * is `move_declared`'s, `./moveDeclared.ts`). Both `RefereeMoveCtx` and `RefereeCommandCtx` satisfy
 * it structurally.
 *
 * **Three of the hazard links can HALT, and only on the intent path.** Dangerous terrain, each
 * mine detonation and the bulldoze run-over reach `resolveDamageCascade`, which raises System
 * Trauma's "of your choice" pick (Core p.80) when `interactive` is set and the row has no recorded
 * answer — a `NeedsDecisionSignal` that unwinds out through `refereeMove`'s catch into a
 * `needsDecision` plan. `refereeCommand.ts`'s raw `move_token` path passes neither field, so it
 * keeps the deterministic first-valid pick and cannot throw a signal it has no catch for. Do not
 * hand this ctx `interactive: true` from a caller that is not inside such a catch. Those three and
 * the trample sweep also fire the damaged combatant's `on:"damage"` family
 * ({@link fireDamageTakenInto}), whose forced attack (Aggression's swing) halts the same way on an
 * unanswered Brace offer when `interactive` is set.
 *
 * Dangerous terrain and mine detonation are destroy-capable via
 * {@link "./refereeIntent".spawnDestructionConsequences}; the recompute is pure geometry and never
 * destroy-capable. The bulldoze sweep no-ops for any mover not carrying `TERRAFORMING_STATUS`, and is
 * the one link that is `forced_move`-capable, so it chains
 * {@link "./refereeIntent".chainDestroyAndMoveFollowups} (both halves) rather than
 * `spawnDestructionConsequences` alone.
 */
import { hasSweptTrampleThisTurn, TRAMPLE_SWEEP_RESOURCE, type Cell, type Combatant, type EncounterCommand, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { diceInputSource, resolveDangerousTerrainCheck, resolveMoveTrigger, resolveTrampleTrigger, type DamageReport } from "../resolve";
import { bulldozeSweep } from "../bulldoze";
import { isTrampling, trampledCharacterIds } from "../trample";
import { resolveMineDetonation, resolveMineTriggers } from "../mine";
import { nextObservedMoveReaction, type ObservedMove } from "../observedMove";
import { reactionSpendCommands } from "../events/gameEvents";
import { stepsLandDestroy } from "../resolutionSteps";
import type { DiceSource } from "../../dice";
import type { LoadedOverlay } from "../effects";
import { cleanupStatusesInto, endOnEventInto } from "./durationCleanup";
import { chainDestroyAndMoveFollowups, fireDamageTakenInto, headlessAbout, recomputeAfterMoveInto, spawnDestructionConsequences, warningRider, type ResolutionBroadcastRider } from "./refereeIntent";
import type { ScratchExecutor } from "./scratchExecutor";
import type { EventLoop } from "../events/loop";

/**
 * The bounded ctx every helper in this file needs — a narrow subset both `RefereeMoveCtx` and
 * `RefereeCommandCtx` satisfy structurally.
 *
 * **`choices`/`interactive` are what decide whether this chain's hazards ASK.** All three
 * destroy-capable links below reach `resolveDamageCascade`, whose System Trauma row hands the "of
 * your choice" destruction pick to the mech's owner (Core p.80) rather than auto-picking — but
 * only when it is interactive and holds no recorded answer for that row. `refereeMove.ts`'s
 * `request_move` intent path supplies both (`intent.choices`, `interactive: true`) and a hazard
 * halt round-trips a prompt; `refereeCommand.ts`'s raw `move_token` COMMAND path supplies neither
 * and keeps the deterministic first-valid pick `../tables.ts` names the permanent fallback leg for
 * replay / CLI / non-interactive. Both are optional, so the command path needs no edit and cannot
 * throw a `NeedsDecisionSignal` it has no catch for.
 */
export type MoveFollowupCtx = {
  actorId: string;
  dice: DiceSource;
  overlay: LoadedOverlay;
  /** Recorded prompt answers, keyed by prompt id — threaded to every hazard cascade on this chain. */
  choices?: Record<string, string>;
  /** Interactive mode — an unrecorded System Trauma pick throws `NeedsDecisionSignal` to round-trip a prompt. */
  interactive?: boolean;
  /** The call's event loop; `./movement.ts`'s rules always carry it (D2). A caller without one gets a per-fire loop. */
  loop?: EventLoop;
};

/**
 * Fire `on_move` for `args.moved` against the scratch pass (if anything's authored): apply the fired
 * command, then chain destruction consequences ONLY (no move-recompute chaining). `moved`'s last
 * rule, after the move has landed (D9); the `voluntary` the declared move carries reaches the event.
 */
export function fireMoveTriggerInto(
  exec: ScratchExecutor,
  ctx: MoveFollowupCtx,
  args: { actorId: string; moved: string; declaredMove: { from: Cell; to: Cell; path?: readonly Cell[]; spaces?: number; voluntary?: false } | undefined },
): void {
  const { actorId, moved, declaredMove } = args;
  const resolved = resolveMoveTrigger({
    state: exec.state,
    carrierId: moved,
    input: diceInputSource(ctx.dice, ctx.loop),
    overlay: ctx.overlay,
    actorId,
    declaredMove,
  });
  if (resolved === null) return;
  const command =
    resolved.resourceCapConsumeSteps !== undefined && resolved.resourceCapConsumeSteps.length > 0
      ? { ...resolved.command, steps: [...resolved.command.steps, ...resolved.resourceCapConsumeSteps] }
      : resolved.command;
  unwrap(exec.apply(command, actorId, undefined));
  if (stepsLandDestroy(resolved.command.steps)) spawnDestructionConsequences(exec, actorId);
}

/** What a move sets off, with its `from` (only the drag reads it): `refereeIntent.ts`'s {@link recomputeAfterMoveInto}. */
export function runPostMoveRecomputeWithFrom(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moved: string; from: Cell | undefined }): void {
  recomputeAfterMoveInto(exec, ctx.actorId, { moved: args.moved, ...(args.from !== undefined ? { from: args.from } : {}) });
}

/**
 * The end of `moved`'s movement: the cleanup listeners at `movement_end`, so a status that lasts
 * one movement (Rapid Burst Jump Jets' Flying, `{kind:"movement"}`) comes off. Runs after every
 * other link, since the movement and its hazards happened in flight. A Covering Fire split's first
 * half is not a movement's end; its rest is.
 */
export function endMovementInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, moved: string): void {
  cleanupStatusesInto(exec, ctx, { kind: "movement_end", combatant: moved });
  endOnEventInto(exec, ctx, { carrier: moved, on: "move" });
}

/**
 * **The observed-move window** (`../observedMove.ts`): every watcher's reaction to a finished
 * movement (Rapid Response's "an enemy character in line of sight moves"). Each accepted reaction
 * applies as its own entry, its effect's steps and its reaction spends in one batch, with a
 * resolution rider so the COMMS card names it and the board walks a reaction move. An unanswered
 * offer, or a pick inside an accepted one, throws the watcher's `NeedsDecisionSignal` when the ctx
 * is interactive, which only `refereeMove` catches; raw `move_token` runs it non-interactively, so an
 * unanswered offer declines (D10). `before` is the state ahead of
 * the movement, where a clause's condition is tested along the route.
 */
export function observedMoveInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { before: EncounterState; move: ObservedMove }): void {
  const answered = new Set<string>();
  for (;;) {
    const reaction = nextObservedMoveReaction({
      state: exec.state,
      before: args.before,
      move: args.move,
      overlay: ctx.overlay,
      dice: ctx.dice,
      choices: ctx.choices,
      interactive: ctx.interactive === true,
      answered,
    });
    if (reaction === undefined) return;
    answered.add(reaction.promptId);
    const commands: EncounterCommand[] = [
      { type: "apply_resolved", actorId: ctx.actorId, steps: reaction.steps, kind: "move_reaction" },
      ...reactionSpendCommands(ctx.actorId, reaction.spends.map((name) => ({ combatantId: reaction.watcherId, name }))),
    ];
    const rider: ResolutionBroadcastRider = {
      kind: "resolution",
      resolution: {
        steps: reaction.steps,
        kind: "move_reaction",
        actorId: ctx.actorId,
        promptIds: [reaction.promptId],
        about: headlessAbout(reaction.watcherId, undefined, { name: reaction.title, id: reaction.entityId }),
        ...(reaction.warnings.length > 0 ? { warnings: [...reaction.warnings] } : {}),
      },
      revealedIds: [],
    };
    unwrap(exec.apply({ type: "batch", commands }, ctx.actorId, rider));
    chainDestroyAndMoveFollowups(exec, ctx.actorId, reaction.steps);
  }
}

/** `dangerous-terrain`'s post-move entry check against the scratch pass, including its destruction-consequence chain. Also the `end_turn` trigger point's own check (`refereeCommand.ts`'s `driveEndTurn`), which shares this SAME once-per-round cap. */
export function tickDangerousTerrainInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, combatantId: string): void {
  if (exec.state.combatants[combatantId] === undefined) return;
  const tick = resolveDangerousTerrainCheck({
    state: exec.state,
    combatantId,
    input: diceInputSource(ctx.dice, ctx.loop),
    actorId: ctx.actorId,
    overlay: ctx.overlay,
    choices: ctx.choices,
    interactive: ctx.interactive,
  });
  if (tick === null) return;
  const spends = reactionSpendCommands(ctx.actorId, tick.reactionSpentBy);
  unwrap(exec.apply(spends.length > 0 ? { type: "batch", commands: [tick.command, ...spends] } : tick.command, ctx.actorId, undefined));
  fireDamageTakenInto(exec, ctx, tick.damaged);
  if (stepsLandDestroy(tick.command.steps)) spawnDestructionConsequences(exec, ctx.actorId);
}

/** The mine ARM-then-TRIGGER sweep against the scratch pass, including per-detonation destruction-consequence chaining. */
export function triggerMinesInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moved: string; from: Cell | undefined; path?: readonly Cell[] | undefined }): void {
  const { moved, from, path } = args;
  const triggered = resolveMineTriggers(exec.state, moved, { from, path });
  for (const mineId of triggered) {
    const mine = exec.state.combatants[mineId];
    if (mine === undefined) continue; // already detonated/removed earlier in this sweep.
    // The mover who walked into the mine IS the detonating character (RAW's canonical
    // proximity-trigger case) — the area's `source` binds to `moved`, never the mine's
    // (possibly different) deployer.
    const detonation = resolveMineDetonation({
      state: exec.state,
      mineId,
      dice: ctx.dice,
      detonatorId: moved,
      choices: ctx.choices,
      interactive: ctx.interactive,
      overlay: ctx.overlay,
      loop: ctx.loop,
    });
    unwrap(
      exec.apply(
        {
          type: "batch",
          commands: [
            { type: "apply_resolved", actorId: ctx.actorId, steps: detonation.steps, kind: "mine_detonation" },
            { type: "remove_combatant", actorId: ctx.actorId, combatantId: mineId },
            ...reactionSpendCommands(ctx.actorId, detonation.reactionSpentBy),
          ],
        },
        ctx.actorId,
        mineDetonationRider({ actorId: ctx.actorId, mine, detonation }),
      ),
    );
    fireDamageTakenInto(exec, ctx, detonation.damaged);
    if (stepsLandDestroy(detonation.steps)) spawnDestructionConsequences(exec, ctx.actorId);
  }
}

/**
 * A proximity detonation's broadcast rider: always a resolution, never a plain change, so the
 * client sees `kind: "mine_detonation"` and floats the burst's damage on the board and labels its
 * COMMS card — the same delivery Detonate Mine and a botched Disarm get from
 * `refereeDeployAction.ts`. Walking into a mine is the commonest way one goes off at the table.
 */
function mineDetonationRider(args: { actorId: string; mine: Combatant; detonation: { steps: ResolvedStep[]; warnings: string[] } }): ResolutionBroadcastRider {
  const { actorId, mine, detonation } = args;
  // `about` (`narration-ledger-retirement` 2.1): the mine's deployer is who acted; a GM-placed mine
  // with no deployer is its own actor. The mine itself is the item.
  const about = headlessAbout(mine.mineProfile?.deployedBy ?? mine.id, "mine_detonation", { name: mine.name });
  return {
    kind: "resolution",
    resolution: { steps: detonation.steps, kind: "mine_detonation", actorId, about, ...(detonation.warnings.length > 0 ? { warnings: [...detonation.warnings] } : {}) },
    revealedIds: [],
  };
}

/**
 * **The bulldoze sweep** — the FOURTH link on this chain, applied against the scratch pass after
 * the recomputers/dangerous-terrain/mine sweep. A rig carrying `TERRAFORMING_STATUS` smooths
 * every cell its footprint swept along `path` and runs over everything spawned that the band
 * touched; see `../bulldoze.ts` for the rulings and the derivation. `bulldozeSweep` is the sole
 * authority on whether anything happens — a mover without the status, or a placement/no-op with
 * no real path, returns `null` and this is a no-op, so every ordinary move in the game is
 * untouched.
 *
 * **Last on the chain, deliberately.** Running the most state-churning followup after the other
 * three means each of those still observes exactly the state it otherwise would — the rig pays
 * for the lava it drove through before the blade flattens it, and a mine it rolled over still
 * gets its detonation. The emergent ordering is also the physical one.
 *
 * **Applied as ONE `batch`.** `apply_terrain_map`'s inverse captures the prior whole map and the
 * run-over `apply_resolved`'s inverses restore HP/position/destruction, so the terrain replace and
 * the run-over can never come apart — one `exec.apply` is one plan entry is one
 * `history.applyCommand`. The rig's own `move_token` deliberately stays its own preceding entry:
 * folding it in would change the rejection contract and the broadcast cadence for every move in
 * the game, bulldozing or not. When the sweep has warnings, that entry carries a resolution rider
 * ({@link bulldozeWarningRider}) so they reach the table; otherwise it carries none.
 *
 * **What the TABLE sees is one undo for the whole thing, including the move** — and that is the
 * room's doing, not this file's. `backend/src/encounterRoom.ts`'s `commitCompositeUndo` collapses
 * an entire referee plan's inverses into a single batched undo entry, so `lvtt encounter undo`
 * after a bulldozing move walks back the smoothed cells, the erased walls, the run-over damage,
 * the knockback, the destruction AND the rig's own position together; `cli/proofs/terraformer.test.ts`
 * asserts exactly that against a live server. Two plan entries, one undo — **don't read the entry
 * count as an undo count**.
 */
export function bulldozeInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moved: string; path: readonly Cell[] | undefined }): void {
  const { moved, path } = args;
  if (path === undefined) return;
  const sweep = bulldozeSweep({ state: exec.state, moverId: moved, path, dice: ctx.dice, choices: ctx.choices, interactive: ctx.interactive, overlay: ctx.overlay, loop: ctx.loop });
  if (sweep === null) return;
  const commands: EncounterCommand[] = [];
  if (sweep.terrainCommand !== undefined) commands.push({ ...sweep.terrainCommand, actorId: ctx.actorId });
  if (sweep.steps.length > 0) {
    commands.push({ type: "apply_resolved", actorId: ctx.actorId, steps: sweep.steps, kind: "bulldoze_sweep" });
  }
  // `remove_combatant`, not a `despawn_object` step: it also drops the id from `order`, and its
  // inverse restores the asset at its order index.
  for (const asset of sweep.flattened) commands.push({ type: "remove_combatant", actorId: ctx.actorId, combatantId: asset.id });
  commands.push(...reactionSpendCommands(ctx.actorId, sweep.reactionSpentBy));
  if (commands.length === 0) return; // the rig swept bare ground with nothing standing on it.
  unwrap(exec.apply({ type: "batch", commands }, ctx.actorId, bulldozeWarningRider({ actorId: ctx.actorId, rig: moved, sweep })));
  fireDamageTakenInto(exec, ctx, sweep.damaged);
  // BOTH audited followups, not just the destroy half: a run-over kills (wreck conversion,
  // dependent despawns) AND displaces (knockback 2), making this a `forced_move`-capable
  // hand-built step producer — see `stepsMovePosition`'s site-audit in `../resolutionSteps.ts`.
  // `chainDestroyAndMoveFollowups` is exactly that pair, reused rather than re-derived.
  chainDestroyAndMoveFollowups(exec, ctx.actorId, sweep.steps);
}

/**
 * The sweep entry's broadcast rider: a resolution card carrying the sweep's steps and its
 * `warnings`, or `undefined` when there are no warnings and nothing was flattened. Each flattened
 * asset rides as a `despawn_object` record (narrated "REMOVED <name> is removed from the field.")
 * so the log names it; the removal itself is the batch's `remove_combatant`. The warnings are the ones the table has to
 * see (developer ruling 3, rig-stop-in-occupied: an endpoint occupant with no free space is left in
 * place "with a visible warning"; also a knockback with no map answer and any damage-cascade note).
 * The room honours a resolution rider on a non-primary plan entry (`applyRefereePlanEntry`,
 * `backend/src/encounterRoomCore.ts`), which is what puts these on the CLI's `! …` lines and the
 * COMMS card. An ordinary sweep keeps its plain change broadcast, so nothing new appears for it.
 */
function bulldozeWarningRider(args: { actorId: string; rig: string; sweep: { steps: ResolvedStep[]; warnings: string[]; flattened: Combatant[] } }): ResolutionBroadcastRider | undefined {
  const { actorId, rig, sweep } = args;
  const removals = sweep.flattened.map((combatant): ResolvedStep => ({ op: "despawn_object", combatant }));
  if (removals.length === 0) return warningRider({ kind: "bulldoze_sweep", steps: sweep.steps, actorId, actor: rig, warnings: sweep.warnings });
  return { kind: "resolution", resolution: { steps: [...sweep.steps, ...removals], kind: "bulldoze_sweep", actorId, warnings: [...sweep.warnings], about: headlessAbout(rig, "bulldoze_sweep") }, revealedIds: [] };
}

/**
 * The damage report of a fired clause whose damage is an authored `damage` atom — a Trample hit,
 * a drone aura's tick (`./auraFollowups.ts`) — `decisions/0175`, read off the clause's `damage`
 * witness steps: one per witness with a `target`, `final: 0` when the target was Immune (still a
 * hit, as every other emitter reports it).
 *
 * **Why witness-derived here, when every other emitter reports from its own code.** Trample's
 * damage is dealt by an authored `damage` atom inside the fired clause, and the interpreter does
 * not yet report what its atoms damaged — that accumulator is
 * `projects/damage-family-inside-interpret-effect.md`. The `damage` witness is the atom's own
 * record and is emitted on every hit, including an Immune or fully-absorbed one, so it is not the
 * `hp_delta` scan `decisions/0175` rules out. When that project lands `Resolved.damaged` on
 * `resolveTrampleTrigger`, read it instead and delete this helper, or the hit reports twice.
 */
export function damageWitnessReports(steps: readonly ResolvedStep[]): DamageReport[] {
  return steps.flatMap((s) => (s.op === "damage" && s.target !== undefined ? [{ id: s.target, final: s.immune === true ? 0 : s.final, dtype: s.dtype }] : []));
}

/**
 * **The trample sweep** — the FIFTH link on this chain, a SECOND, narrower sweep profile beside
 * {@link bulldozeInto} for a mover carrying {@link import("@lancer-vtt/domain").TRAMPLING_STATUS}
 * instead of `TERRAFORMING_STATUS`. It no-ops entirely for any mover not carrying that status —
 * which is every mover in the game but the Cataphract — so **the rig's own bulldoze profile is
 * byte-identical**; this function never reads or writes anything `bulldozeInto` touches.
 *
 * **What it does, in order:**
 *  1. Early-out if the mover isn't Trampling, has no path, crossed no character, or has already
 *     spent this turn's ONE sweep (RAW "1/turn" — {@link
 *     import("@lancer-vtt/domain").hasSweptTrampleThisTurn}, reset at the mover's own
 *     `turn_start` by `resolveTrampleSweepReset`, never per-crossed-character — see that
 *     function's own doc for why a round-scoped or per-fire cap is the wrong shape here).
 *  2. Fires `resolveTrampleTrigger` ONCE PER crossed character (`trampledCharacterIds`,
 *     `../trample.ts` — CHARACTERS ONLY, objects/terrain untouched), applying each fired
 *     result's steps as its own `apply_resolved`, firing the damaged character's `on:"damage"`
 *     family off the hit ({@link fireDamageTakenInto} — Aggression's swing, a Stealth Hardsuit's
 *     dispersal; see {@link damageWitnessReports}), and chaining destroy-consequences for it (a
 *     Trample hit CAN blow a structure point, unlike the rig's uniform run-over, since the
 *     magnitude is authored per Phase 3.4's `{TIER}` binding, not a fixed 2d6).
 *  3. Only if at least one crossed character actually fired (i.e. the mover carries a real
 *     `trample` clause — Phase 5.1 ships none; Phase 5.2 authors `npcf_trample_cataphract`),
 *     marks the WHOLE sweep spent with a single `resource_delta +1` on {@link
 *     import("@lancer-vtt/domain").TRAMPLE_SWEEP_RESOURCE} for the mover — spent once for the
 *     batch, never once per crossed character, so every character in ONE qualifying sweep is
 *     still hit even though the SWEEP itself may not repeat this turn.
 *
 * **`crossedIn`** is the state whose positions say who stood on the path — the post-move state by
 * default, which is right for a `move_token` (nothing else moved). An activation's move (Charge,
 * Impale — `refereeIntent`, off `Resolved.movePath`) passes the PRE-resolution state instead:
 * the same resolution may have dragged a crossed character off the path (Impale's pull).
 *
 * **No damage/terrain/knockback of its own lives here** — that's the fired clause's job
 * (`resolveDamageCascade` runs inside whatever atom the clause authors, e.g. `damage`), unlike
 * `bulldozeSweep`, which rolls its own fixed 2d6 + knockback 2 inline. This function is pure
 * plumbing: gate, enumerate, fire, notify the damaged, mark spent.
 *
 * **`sweptBy`** is the rest of a movement Covering Fire split in two (`landing-zone-full-automation`
 * Q4): the characters its first half already trampled when it spent the sweep. Both halves are one
 * movement, so the rest damages everyone else it crosses, skips those, and marks nothing.
 */
export function trampleInto(
  exec: ScratchExecutor,
  ctx: MoveFollowupCtx,
  args: { moved: string; path: readonly Cell[] | undefined; crossedIn?: EncounterState; sweptBy?: readonly string[] },
): void {
  const { moved, path, crossedIn = exec.state, sweptBy } = args;
  if (path === undefined) return;
  if (!isTrampling(exec.state, moved)) return;
  const crossed = trampledCharacterIds({ state: crossedIn, moverId: moved, path }).filter((id) => sweptBy?.includes(id) !== true);
  if (crossed.length === 0) return;
  const mover = exec.state.combatants[moved];
  // Already dealt this turn's ONE sweep (RAW "1/turn") — unless this is the rest of the movement
  // that dealt it (`sweptBy`, a Covering Fire split, Q4), which still hits whoever else it crosses.
  if (mover === undefined || (sweptBy === undefined && hasSweptTrampleThisTurn(mover.current.resources))) return;
  let anyFired = false;
  for (const crossedId of crossed) {
    if (exec.state.combatants[crossedId] === undefined) continue; // destroyed by an earlier crossed character's own step this same sweep (defensive).
    const fired = resolveTrampleTrigger({
      state: exec.state,
      moverId: moved,
      crossedId,
      input: diceInputSource(ctx.dice, ctx.loop),
      overlay: ctx.overlay,
      actorId: ctx.actorId,
      ...(ctx.choices !== undefined ? { intercedeAnswers: ctx.choices } : {}),
      ...(ctx.interactive !== undefined ? { interactive: ctx.interactive } : {}),
    });
    if (fired === null) continue; // the mover carries no `trample` clause at all (Phase 5.1) — every crossedId will read the same, so this loop is cheap even when nothing is authored yet.
    anyFired = true;
    const command =
      fired.resourceCapConsumeSteps !== undefined && fired.resourceCapConsumeSteps.length > 0
        ? { ...fired.command, steps: [...fired.command.steps, ...fired.resourceCapConsumeSteps] }
        : fired.command;
    const spends = reactionSpendCommands(ctx.actorId, fired.reactionSpentBy);
    unwrap(exec.apply(spends.length > 0 ? { type: "batch", commands: [command, ...spends] } : command, ctx.actorId, undefined));
    fireDamageTakenInto(exec, ctx, damageWitnessReports(fired.steps));
    if (stepsLandDestroy(fired.steps)) spawnDestructionConsequences(exec, ctx.actorId);
  }
  if (!anyFired || sweptBy !== undefined) return; // no authored trample clause exists yet — the once-per-turn resource is spent only when something actually fired, and a split movement's first half already spent it.
  unwrap(
    exec.apply(
      {
        type: "apply_resolved",
        actorId: ctx.actorId,
        steps: [{ op: "resource_delta", target: moved, key: TRAMPLE_SWEEP_RESOURCE, delta: 1 }],
        kind: "trample_sweep_mark",
      },
      ctx.actorId,
      undefined,
    ),
  );
}
