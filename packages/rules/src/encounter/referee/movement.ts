/**
 * **`moved` and `movement_ended`** (`event-engine-lifecycle` 5.2, D1, D9): a move that has landed
 * is raised into the call's loop as `moved`, and the post-move followups are its rules, in order:
 * the `from`-threaded recompute, dangerous terrain, the mine sweep, drone-field entry, the bulldoze
 * sweep, Trample, then the mover's own `move` family. The end of a whole movement is
 * `movement_ended`: the `movement` duration and the `endsOn: move` statuses come off, then the
 * watchers' observed-move window.
 *
 * **The move family fires after the move lands** (D9). Until 5.2, `refereeMove` fired it before the
 * `move_token` and the walk fired it between the recompute and terrain; a trigger runs after its
 * event lands, and "before" is `move_declared`'s (the interrupts).
 *
 * **One chain** (5.4, D10): every entry point runs {@link runMovement}, and the rules no longer
 * gate on which one moved the token; only a teleport and a placement skip the hazards. Each row the
 * move-chain pin (`moveChains.characterization.test.ts`) changed is a ledger entry.
 */
import type { Cell, EncounterState } from "@lancer-vtt/domain";
import type { ObservedMove } from "../observedMove";
import type { MovedEvent } from "../events/loop";
import { auraEntryInto } from "./auraFollowups";
import { bulldozeInto, endMovementInto, fireMoveTriggerInto, observedMoveInto, runPostMoveRecomputeWithFrom, tickDangerousTerrainInto, trampleInto, triggerMinesInto, type MoveFollowupCtx } from "./moveFollowups";
import type { CoreRule } from "./refereeCommand";
import type { ScratchExecutor } from "./scratchExecutor";
import type { EventLoop } from "../events/loop";

/**
 * Which entry point moved the token, for the log: `move` a `request_move` (or the GM's forced move),
 * `reaction` an off-turn reaction move, `move_token` the raw command, `walk` a resolution's own
 * walk, `teleport`/`place` a teleport or a GM placement.
 */
export type MoveSource = "move" | "reaction" | "move_token" | "walk" | "teleport" | "place";

/** What `moved`'s rules share. */
export type MovedEdge = {
  exec: ScratchExecutor;
  ctx: MoveFollowupCtx & { loop: EventLoop };
  mover: string;
  /** Where the move started; the drag reads it. `undefined` for a placement or a teleport. */
  from: Cell | undefined;
  path: readonly Cell[] | undefined;
  by: MoveSource;
  /** The move the `move` family reports (a Covering Fire split's rest reports the whole movement), or `undefined` when the family does not fire (the split's first half, a placement). */
  family?: { from: Cell; to: Cell; path?: readonly Cell[]; spaces?: number; voluntary?: false };
  /**
   * Whether the move runs the hazards (terrain, mines, field entry, bulldoze, Trample): a movement
   * that went somewhere does. A teleport and a placement don't, the accepted gap that involuntary
   * displacement skips terrain and mines (D10).
   */
  hazards: boolean;
  /** Who stood on the path, for Trample: the pre-resolution state for a walk (Impale's pull may have moved them since). */
  crossedIn?: EncounterState;
  /** The rest of a Covering Fire split: who its first half trampled. */
  sweptBy?: readonly string[];
};

/** `moved`'s rules, in order. The family is the mover's own listener, so it runs after the core rules (D9, `decisions/0212` item 2). */
export const MOVED_RULES: readonly CoreRule<MovedEdge>[] = [
  { id: "recompute", run: (e) => runPostMoveRecomputeWithFrom(e.exec, e.ctx, { moved: e.mover, from: e.from }) },
  { id: "dangerous_terrain", run: (e) => void (e.hazards && tickDangerousTerrainInto(e.exec, e.ctx, e.mover)) },
  { id: "mines", run: (e) => void (e.hazards && triggerMinesInto(e.exec, e.ctx, { moved: e.mover, from: e.from, path: e.path })) },
  { id: "aura_entry", run: (e) => void (e.hazards && auraEntryInto(e.exec, e.ctx, { moved: e.mover, from: e.from, path: e.path })) },
  { id: "bulldoze", run: (e) => void (e.hazards && bulldozeInto(e.exec, e.ctx, { moved: e.mover, path: e.path })) },
  {
    id: "trample",
    run: (e) =>
      void (e.hazards && trampleInto(e.exec, e.ctx, { moved: e.mover, path: e.path, ...(e.crossedIn !== undefined ? { crossedIn: e.crossedIn } : {}), ...(e.sweptBy !== undefined ? { sweptBy: e.sweptBy } : {}) })),
  },
  { id: "move_family", run: (e) => void (e.family !== undefined && fireMoveTriggerInto(e.exec, e.ctx, { actorId: e.ctx.actorId, moved: e.mover, declaredMove: e.family })) },
];

/** Raise `moved` for a move that has landed, running {@link MOVED_RULES}. */
export function raiseMoved(edge: MovedEdge): void {
  const to = edge.exec.state.combatants[edge.mover]?.pos ?? edge.from;
  const event: MovedEvent = {
    kind: "moved",
    mover: edge.mover,
    ...(edge.from !== undefined ? { from: edge.from } : {}),
    ...(to != null ? { to } : {}),
    ...(edge.path !== undefined ? { path: edge.path } : {}),
    voluntary: edge.family?.voluntary !== false,
    by: edge.by,
  };
  edge.ctx.loop.raise(event, { trigger: () => MOVED_RULES.forEach((r) => r.run(edge)) });
}

/** What `movement_ended`'s rules share: the mover and, for a movement the watchers see, the move they react to and the state before it. */
export type MovementEndedEdge = { exec: ScratchExecutor; ctx: MoveFollowupCtx & { loop: EventLoop }; mover: string; observed?: { before: EncounterState; move: ObservedMove } };

/** `movement_ended`'s rules: the movement's own durations come off, then the watchers react to the whole movement. */
export const MOVEMENT_ENDED_RULES: readonly CoreRule<MovementEndedEdge>[] = [
  { id: "movement_expiry", run: (e) => endMovementInto(e.exec, e.ctx, e.mover) },
  { id: "observed_move", run: (e) => void (e.observed !== undefined && observedMoveInto(e.exec, e.ctx, e.observed)) },
];

/** Raise `movement_ended` for `edge.mover`, running {@link MOVEMENT_ENDED_RULES}. */
export function raiseMovementEnded(edge: MovementEndedEdge): void {
  edge.ctx.loop.raise({ kind: "movement_ended", mover: edge.mover }, { trigger: () => MOVEMENT_ENDED_RULES.forEach((r) => r.run(edge)) });
}

/**
 * **The one move chain** (`event-engine-lifecycle` 5.4, D10): every entry point that moves a token
 * runs this once the move has landed: `moved`, then, when the move ends a movement, `movement_ended`
 * with the watchers' window when `observed` is given. `move_declared` and its interrupts come first,
 * at the entry points that hold a checkpoint (`./moveDeclared.ts`).
 */
export function runMovement(args: { moved: MovedEdge; endsMovement: boolean; observed?: { before: EncounterState; move: ObservedMove } }): void {
  const { moved, endsMovement, observed } = args;
  raiseMoved(moved);
  if (endsMovement) raiseMovementEnded({ exec: moved.exec, ctx: moved.ctx, mover: moved.mover, ...(observed !== undefined ? { observed } : {}) });
}
