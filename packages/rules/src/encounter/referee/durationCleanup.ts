/**
 * **Running the cleanup listeners** (`event-engine-lifecycle` D5, D11): at a lifecycle event, the
 * statuses whose listeners match it come off as one `status_expiry` entry, and each carrier's
 * `on_status_lost` clauses fire right after, depth-first, with `reason: "expired"`. The lifecycle
 * rule lists (`refereeCommand.ts`) and the move chains' movement end (`moveFollowups.ts`) call it.
 */
import type { EncounterCommand, ResolvedStep, StatusRemoveStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { DiceSource } from "../../dice";
import type { LoadedOverlay } from "../effects";
import { areaCleanupSteps, eventEndSteps, goneSources, saveEndsCleanups, statusCleanupSteps } from "../effects/cleanupListeners";
import type { LifecycleEvent } from "../effects/durationBus";
import type { EventLoop } from "../events/loop";
import { diceInputSource, resolveStatusLostHandlers, type LostStatus } from "../resolve";
import { resolveSaveEnds } from "../saves";
import { tieCleanupSteps } from "../statusTies";
import { chainDestroyAndMoveFollowups, type ResolutionBroadcastRider } from "./refereeIntent";
import type { ScratchExecutor } from "./scratchExecutor";

/** What a cleanup needs: the log attribution, and the dice, overlay and loop its lost clauses fire with. */
export type CleanupCtx = { actorId: string; dice: DiceSource; overlay: LoadedOverlay; loop?: EventLoop };

/** End every status whose cleanup listener matches `event`, then fire what each carrier lost. */
export function cleanupStatusesInto(exec: ScratchExecutor, ctx: CleanupCtx, event: LifecycleEvent): void {
  const steps = statusCleanupSteps(exec.state, event);
  if (steps.length === 0) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind: "status_expiry" }, ctx.actorId, undefined));
  fireLostInto(exec, ctx, steps);
}

/**
 * The `save_ends` listeners at `unit`'s turn start (D6): one re-save per matching instance, from the
 * loop's dice, landing as one `save_ends` entry with `rider` (its COMMS card). A pass removes the
 * status, and the carrier's lost clauses fire as for any expiry. Start of turn stays the engine's
 * existing ruling (`saves.ts`).
 */
export function resaveInto(exec: ScratchExecutor, ctx: CleanupCtx, args: { unit: string; turnOrdinal: number; rider: (steps: ResolvedStep[]) => ResolutionBroadcastRider }): void {
  const { unit, turnOrdinal, rider } = args;
  const instances = saveEndsCleanups(exec.state, { kind: "turn_start", combatant: unit, turnOrdinal });
  if (instances.length === 0) return;
  // The room's overlay, so pilot/system save boons (`t_ace:1`, Power Up, Bondmate) reach the re-save.
  const result = resolveSaveEnds({ state: exec.state, combatantId: unit, dice: ctx.dice, actorId: ctx.actorId, overlay: ctx.overlay, instances });
  if (result === null) return;
  unwrap(exec.apply(result.command, ctx.actorId, rider(result.steps)));
  fireLostInto(exec, ctx, result.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove"));
}

/**
 * **`source_gone`** (3.4): for each source a source-turn expiry keys to that is now Destroyed or
 * out of the encounter ({@link goneSources}), raise `source_gone` and end what its listeners match,
 * statuses then areas. With `ctx` (a referee call that holds dice and a loop) the event is raised
 * into the loop and the carriers' lost clauses fire; without it (the destruction chain, which holds
 * neither) the removals just land. `event-engine-cascades` moves this onto its destruction event.
 */
export function sourceGoneInto(exec: ScratchExecutor, args: { actorId: string; ctx?: CleanupCtx }): void {
  const { actorId, ctx } = args;
  for (const combatant of goneSources(exec.state)) {
    const event: LifecycleEvent = { kind: "source_gone", combatant };
    const end = () => {
      const steps = statusCleanupSteps(exec.state, event);
      if (steps.length > 0) {
        unwrap(exec.apply({ type: "apply_resolved", actorId, steps, kind: "status_expiry" }, actorId, undefined));
        if (ctx !== undefined) fireLostInto(exec, ctx, steps);
      }
      const areas = areaCleanupSteps(exec.state, event);
      if (areas.length > 0) unwrap(exec.apply({ type: "apply_resolved", actorId, steps: areas, kind: "area_expiry" }, actorId, undefined));
    };
    if (ctx?.loop !== undefined) ctx.loop.raise({ kind: "source_gone", combatant }, { trigger: end });
    else end();
  }
}

/**
 * **Damage ends it** (`endsOn: [{ on: "damage" }]`, D8): for each combatant `reports` says took
 * damage (`final > 0`), end the statuses it holds that its taking damage ends, as one
 * `status_expiry` entry each, and fire its lost clauses. Called wherever the referee learns of
 * damage: the non-attack notification fire (`fireDamageTakenInto`) and an attack's own
 * resolution (its `damage` witness steps).
 */
export function endOnDamageInto(exec: ScratchExecutor, ctx: CleanupCtx, reports: readonly { id: string; final: number }[]): void {
  for (const id of new Set(reports.filter((r) => r.final > 0).map((r) => r.id))) endOnEventInto(exec, ctx, { carrier: id, on: "damage" });
}

/** End the statuses `carrier` holds that `on` ends early, then fire its lost clauses. */
export function endOnEventInto(exec: ScratchExecutor, ctx: CleanupCtx, args: { carrier: string; on: "damage" | "move" }): void {
  const steps = eventEndSteps(exec.state, args);
  if (steps.length === 0) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind: "status_expiry" }, ctx.actorId, undefined));
  fireLostInto(exec, ctx, steps);
}

/** End every area whose cleanup listener matches `event`, as one `area_expiry` entry. */
export function cleanupAreasInto(exec: ScratchExecutor, ctx: CleanupCtx, event: LifecycleEvent): void {
  const steps = areaCleanupSteps(exec.state, event);
  if (steps.length === 0) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind: "area_expiry" }, ctx.actorId, undefined));
}

/** The removals status-lost has been raised for, so the plan-end scan doesn't raise one twice. */
const raised = new WeakSet<object>();

/**
 * Raise status-lost for `steps`: each carrier's `on_status_lost` clauses, carrier by carrier in
 * first-removal order, then the `while_status` ties they end (D7), whose own removals raise
 * status-lost in turn, depth-first. `ctx.reason` is `expired` (the default) for a cleanup
 * listener's removal (ties included) and `removed` for anything else.
 */
export function fireLostInto(exec: ScratchExecutor, ctx: CleanupCtx & { reason?: "expired" | "removed" }, steps: readonly StatusRemoveStep[]): void {
  const reason = ctx.reason ?? "expired";
  for (const s of steps) raised.add(s);
  for (const [combatantId, lost] of lostByCarrier(steps)) fireStatusLostHandlersInto(exec, ctx, { combatantId, lost, reason });
  const ties = tieCleanupSteps(exec.state, steps);
  if (ties.length === 0) return;
  unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps: ties, kind: "status_tie" }, ctx.actorId, undefined));
  fireLostInto(exec, { ...ctx, reason: "expired" }, ties);
}

/**
 * **The plan-end scan** (D7): the removals a plan's entries made that status-lost was not raised
 * for, a GM's `remove_status` and a resolution's `status_remove` steps alike, each with its reason:
 * `expired` from a `status_expiry` or `status_tie` entry (the destruction chain's `source_gone`,
 * which holds no dice to fire them itself), `removed` from anything else. Stays until
 * `event-engine-chains` puts every removal in the loop.
 */
export function unraisedRemovals(commands: readonly EncounterCommand[]): { expired: StatusRemoveStep[]; removed: StatusRemoveStep[] } {
  const out = { expired: [] as StatusRemoveStep[], removed: [] as StatusRemoveStep[] };
  const walk = (c: EncounterCommand): void => {
    if (c.type === "batch") return c.commands.forEach(walk);
    if (c.type === "remove_status") return void out.removed.push({ op: "status_remove", target: c.combatantId, status: c.status });
    if (c.type !== "apply_resolved") return;
    const steps = c.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove" && !raised.has(s));
    (c.kind === "status_expiry" || c.kind === "status_tie" ? out.expired : out.removed).push(...steps);
  };
  commands.forEach(walk);
  return out;
}

/** Group removals by the combatant that carried each status: a lost clause fires against its own carrier. */
function lostByCarrier(steps: readonly StatusRemoveStep[]): Map<string, LostStatus[]> {
  const byCarrier = new Map<string, LostStatus[]>();
  for (const s of steps) {
    const lost = byCarrier.get(s.target) ?? [];
    lost.push({ name: s.status, ...(s.source !== undefined ? { source: s.source } : {}) });
    byCarrier.set(s.target, lost);
  }
  return byCarrier;
}

/** `on_status_lost` clauses for `lost`, against the post-removal state (so the lost status's own immunity can't block its follow-up) — destroy/move-capable. */
function fireStatusLostHandlersInto(exec: ScratchExecutor, ctx: CleanupCtx, args: { combatantId: string; lost: readonly LostStatus[]; reason: "expired" | "removed" }): void {
  const { combatantId, lost, reason } = args;
  if (exec.state.combatants[combatantId] === undefined) return;
  const resolved = resolveStatusLostHandlers({ state: exec.state, combatantId, lost, reason, input: diceInputSource(ctx.dice, ctx.loop), overlay: ctx.overlay, actorId: ctx.actorId });
  if (resolved === null) return;
  const steps: ResolvedStep[] = resolved.resourceCapConsumeSteps !== undefined && resolved.resourceCapConsumeSteps.length > 0 ? [...resolved.command.steps, ...resolved.resourceCapConsumeSteps] : resolved.command.steps;
  unwrap(exec.apply({ ...resolved.command, steps }, ctx.actorId, undefined));
  chainDestroyAndMoveFollowups(exec, ctx.actorId, resolved.command.steps);
}
