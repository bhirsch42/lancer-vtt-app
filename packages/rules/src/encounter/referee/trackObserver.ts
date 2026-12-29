/**
 * **The track observer** — the one fire site for the `track_damage` and `heat` trigger families
 * (`ll1-features` 8.3). A referee entry point's finished plan is compared with the state it started
 * from, and each combatant that lost Stress or Structure, or whose heat went to 0 from above it,
 * fires its own clauses for that fact: `track_damage` with `{ track, amount }`, `heat` with
 * `{ cleared: true }` (Explosive Vents, External Batteries).
 *
 * **Why after the plan, not at each cascade.** Stress, Structure and heat change in a dozen places
 * (an attack's own heat, Overcharge, the burn tick, a mine, the GM's damage, the meltdown blast);
 * reading the plan's net result at the referee's entry points catches every one of them without a
 * hook at each caller. The cost: a fact that comes and goes inside one plan is missed. Heat that an
 * overheat clears and then partly re-takes reads as stress taken, not as heat cleared.
 *
 * What the fired clauses do can change tracks again (Explosive Vents' heat overheating a
 * neighbour), so the observer runs again over its own result, a bounded number of times. A plan
 * that halted or was refused is returned untouched: nothing has happened yet. The fires are not
 * interactive; a prompt a fired clause would raise takes its non-interactive default.
 */
import type { CombatantId, EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { DiceSource } from "../../dice";
import { capUseSteps } from "../events/gameEvents";
import type { EventLoop } from "../events/loop";
import { fireTrigger, gatherHandlersAt, staticHandlers, type LoadedOverlay, type TriggerEvent } from "../effects";
import { chainDestroyAndMoveFollowups, warningRider } from "./refereeIntent";
import { createScratchExecutor } from "./scratchExecutor";
import { fireLostInto, unraisedRemovals } from "./durationCleanup";
import type { RefereePlan } from "./types";

/** How many times the observer re-reads its own fires' results before it stops. */
const MAX_PASSES = 4;

/** One combatant's track fact this plan produced. */
type TrackFact = { carrier: CombatantId; family: "heat" | "track_damage"; event: TriggerEvent };

/** The facts `after` holds that `before` did not, per combatant present in both. */
export function trackFacts(before: EncounterState, after: EncounterState): TrackFact[] {
  const facts: TrackFact[] = [];
  for (const id of Object.keys(after.combatants).sort()) {
    const was = before.combatants[id];
    const now = after.combatants[id]!;
    if (was === undefined) continue;
    const stressLost = (was.current.stress ?? was.base.maxStress ?? 0) - (now.current.stress ?? now.base.maxStress ?? 0);
    if (stressLost > 0) facts.push({ carrier: id, family: "track_damage", event: { family: "track_damage", track: "stress", amount: stressLost } });
    const structureLost = (was.current.structure ?? was.base.maxStructure ?? 0) - (now.current.structure ?? now.base.maxStructure ?? 0);
    if (structureLost > 0) facts.push({ carrier: id, family: "track_damage", event: { family: "track_damage", track: "structure", amount: structureLost } });
    if (now.base.maxHeat !== undefined && (was.current.heat ?? 0) > 0 && (now.current.heat ?? 0) === 0) facts.push({ carrier: id, family: "heat", event: { family: "heat", cleared: true } });
  }
  return facts;
}

/** `plan` with its carriers' `track_damage`/`heat` clauses fired and applied after its own entries. */
export function observeTrackChanges(args: { before: EncounterState; plan: RefereePlan; ctx: { actorId: string; dice: DiceSource; overlay: LoadedOverlay; loop?: EventLoop } }): RefereePlan {
  const { before, plan, ctx } = args;
  if (plan.rejection !== undefined || plan.needsDecision !== undefined) return plan;
  let facts = trackFacts(before, plan.finalState);
  const removals = unraisedRemovals(plan.entries.map((e) => e.command));
  if (facts.length === 0 && removals.expired.length === 0 && removals.removed.length === 0) return plan;
  const exec = createScratchExecutor(plan.finalState);
  for (let pass = 0; pass < MAX_PASSES && facts.length > 0; pass++) {
    const from = exec.state;
    for (const fact of facts) {
      const handlers = gatherHandlersAt({ state: exec.state, carrierId: fact.carrier, overlay: ctx.overlay, family: fact.family });
      if (handlers.length === 0) continue;
      const fire = { state: exec.state, primaryTarget: fact.carrier, dice: ctx.dice, overlay: ctx.overlay, event: fact.event, ...(ctx.loop !== undefined ? { loop: ctx.loop } : {}) };
      // One literal call per family, so `firedTriggerPoints.pin.test.ts` reads both fire sites.
      const fired = fact.family === "heat" ? fireTrigger("heat", staticHandlers(handlers), fire) : fireTrigger("track_damage", staticHandlers(handlers), fire);
      const steps = [...fired.steps, ...capUseSteps(fired.consumedCaps, ctx.loop)];
      if (steps.length === 0) continue;
      unwrap(exec.apply({ type: "apply_resolved", actorId: ctx.actorId, steps, kind: `${fact.family}_trigger` }, ctx.actorId, warningRider({ kind: `${fact.family}_trigger`, steps, actorId: ctx.actorId, actor: fact.carrier, warnings: fired.warnings })));
      chainDestroyAndMoveFollowups(exec, ctx.actorId, steps);
    }
    facts = trackFacts(from, exec.state);
  }
  // Status-lost for the removals no cleanup listener raised (D7): lost clauses matching `removed`,
  // and the ties they end (`while_status`: Markerlit goes with the Lock On).
  if (removals.expired.length > 0) fireLostInto(exec, ctx, removals.expired);
  if (removals.removed.length > 0) fireLostInto(exec, { ...ctx, reason: "removed" }, removals.removed);
  const observed = exec.finish();
  return { ...plan, entries: [...plan.entries, ...observed.entries], finalState: observed.finalState };
}
