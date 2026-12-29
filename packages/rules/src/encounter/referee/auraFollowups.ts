/**
 * **The drone-aura fire sites** (`ll1-drones` D4, `decisions/0201`): who a field acts on, and when.
 * Each fire is `resolveAuraTrigger` (`../resolve/triggers.ts`) for one drone and one character.
 *
 * - **Turn start / turn end** ({@link turnEdgeHoldersInto}): the unit whose turn it is, against every
 *   field (and, at turn start, every area) holding it: `turn_started`'s and `turn_ended`'s rules in
 *   `refereeCommand.ts`, others' before its own, each by its source's initiative.
 * - **Before an attack** ({@link auraOnHolderInto}): the attacker, from `refereeIntent`'s
 *   before-attack pre-pass (`auraBeforeAttackPrePass`).
 * - **Enter** ({@link auraEntryInto}): a character's move, walked along its path when it has one,
 *   else from/to. A `moveFollowups.ts` link after the mine triggers, on `request_move`, `move_token`
 *   and an activation's own move; a resolution's other moves, forced ones included, are endpoint
 *   checks ({@link auraAfterResolutionInto}).
 * - **Arrive** ({@link auraArrivalInto}): the field lands on everyone in it when the drone is
 *   deployed, redeployed or moved. A redeploy is a `move` step, not a movement, so the resolution
 *   hook reads it off the steps.
 *
 * **"Does not stack"**: at a moment, the fields holding a character are grouped by deploying entry
 * id and each group fires its drones in id order until one fires. A friendly Hive whose clause
 * skips its own side does not shadow a hostile one off the same entry.
 *
 * The trigger-bus chains (`chainDestroyAndMoveFollowups`) run no aura check for the moves they
 * cause, as they run no mine or terrain check.
 */
import { areaHolds, hasStatus, isCharacter, worldFor, type AreaEffect, type Cell, type Combatant, type EncounterCommand, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { footprintCells } from "../effects/spatialAnswerer";
import { displaySourceName } from "../narrate/narrate";
import { auraSubject, aurasEntered, aurasHolding, fireAuraGroups, groupAurasByEntry, inAura, liveAuraOf, moveWalk, walkEnters, type LiveAura } from "../aura";
import type { AuraMoment } from "../effects";
import { reactionSpendCommands } from "../events/gameEvents";
import { diceInputSource, resolveAreaTrigger, resolveAuraTrigger } from "../resolve";
import { damageWitnessReports, type MoveFollowupCtx } from "./moveFollowups";
import { chainDestroyAndMoveFollowups, fireDamageTakenInto, headlessAbout, type ResolutionBroadcastRider } from "./refereeIntent";
import { createScratchExecutor, type ScratchExecutor, type ScratchExecutorResult } from "./scratchExecutor";

/** Fire `moment` on `targetId` for each entry group of `auras` ({@link fireAuraGroups}). */
function fireAuraGroupsInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moment: AuraMoment; targetId: string; auras: readonly LiveAura[] }): void {
  const { moment, targetId, auras } = args;
  fireAuraGroups(auras, (droneId) => exec.state.combatants[targetId] !== undefined && fireAuraInto(exec, ctx, { moment, droneId, targetId }));
}

/** One drone's field on one character: applied as its own entry, then the damage notification and the destroy/move chain. True when something fired. */
function fireAuraInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moment: AuraMoment; droneId: string; targetId: string }): boolean {
  const { moment, droneId, targetId } = args;
  const fired = resolveAuraTrigger({
    state: exec.state,
    droneId,
    targetId,
    moment,
    input: diceInputSource(ctx.dice, ctx.loop),
    overlay: ctx.overlay,
    actorId: ctx.actorId,
    ...(ctx.choices !== undefined ? { choices: ctx.choices } : {}),
    ...(ctx.interactive ? { interactive: true } : {}),
  });
  if (fired === null) return false;
  const steps = fired.resourceCapConsumeSteps !== undefined ? [...fired.command.steps, ...fired.resourceCapConsumeSteps] : fired.command.steps;
  const spends = reactionSpendCommands(ctx.actorId, fired.reactionSpentBy);
  const command: EncounterCommand = spends.length > 0 ? { type: "batch", commands: [{ ...fired.command, steps }, ...spends] } : { ...fired.command, steps };
  unwrap(exec.apply(command, ctx.actorId, auraRider({ actorId: ctx.actorId, drone: exec.state.combatants[droneId]!, steps: fired.command.steps, warnings: fired.warnings })));
  fireDamageTakenInto(exec, ctx, damageWitnessReports(fired.command.steps));
  chainDestroyAndMoveFollowups(exec, ctx.actorId, fired.command.steps);
  return true;
}

/** A field's fire reaches the feed as a resolution card, the deployer acting with the drone as the item. */
function auraRider(args: { actorId: string; drone: Combatant; steps: ResolvedStep[]; warnings: readonly string[] }): ResolutionBroadcastRider {
  const { actorId, drone, steps, warnings } = args;
  const about = headlessAbout(drone.deployedFrom?.combatantId ?? drone.id, "aura_trigger", { name: drone.name });
  return { kind: "resolution", resolution: { steps, kind: "aura_trigger", actorId, about, ...(warnings.length > 0 ? { warnings: [...warnings] } : {}) }, revealedIds: [] };
}

/** The fields holding `unit` as it is about to attack. (Its turn edges go through {@link turnEdgeHoldersInto}.) */
export function auraOnHolderInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moment: "before_attack"; unit: string }): void {
  const { moment, unit } = args;
  const c = exec.state.combatants[unit];
  if (c === undefined) return;
  fireAuraGroupsInto(exec, ctx, { moment, targetId: unit, auras: aurasHolding(exec.state, c) });
}

/**
 * **The fields and areas holding `unit` at its own turn edge**, one tier at a time (Core p.68,
 * `event-engine-lifecycle` D4 and 3.8): `others` are the ones another character made, `own` the
 * ones `unit` made itself. Within a tier each source acts in initiative order (`state.order`,
 * `decisions/0212` item 2): a field group by the earliest deployer among its drones, an area by its
 * source; at equal initiative fields come before areas. Inside a field group the drones still fire
 * in id order until one fires ("does not stack", `decisions/0201`). Areas act at turn start only
 * (Wandering Nightmare's save, Accelerate's push); the source is not excluded from its own area
 * here, a clause that spares it says so.
 */
export function turnEdgeHoldersInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moment: "turn_start" | "turn_end"; unit: string; tier: "others" | "own" }): void {
  const { moment, unit, tier } = args;
  const c = exec.state.combatants[unit];
  if (c === undefined) return;
  const state = exec.state;
  const inTier = (source: string | undefined) => (source === unit) === (tier === "own");
  const at = (source: string | undefined) => {
    const i = source === undefined ? -1 : state.order.indexOf(source);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  type Source = { at: number; fire: () => void };
  const fields: Source[] = groupAurasByEntry(aurasHolding(state, c).filter((a) => inTier(a.drone.deployedFrom?.combatantId))).map((group) => ({
    at: Math.min(...group.map((a) => at(a.drone.deployedFrom?.combatantId))),
    fire: () => fireAuraGroupsInto(exec, ctx, { moment, targetId: unit, auras: group }),
  }));
  const areas: Source[] =
    moment === "turn_start" && isCharacter(c) && !hasStatus(c.statuses, "Destroyed")
      ? entryAreas(state)
          .filter((area) => inTier(area.source) && areaHolds(worldFor(state), area, footprintCells(worldFor(state), c)))
          .map((area) => ({ at: at(area.source), fire: () => fireAreasInto(exec, ctx, { moment, unit, areas: [area] }) }))
      : [];
  // A stable sort: equal initiative keeps fields before areas, and each list's own order.
  for (const source of [...fields, ...areas].sort((a, b) => a.at - b.at)) {
    if (exec.state.combatants[unit] === undefined) return;
    source.fire();
  }
}

/** The live areas an entry made, in id order: the ones whose clauses act ({@link resolveAreaTrigger}). */
function entryAreas(state: EncounterState): AreaEffect[] {
  return Object.values(state.areaEffects ?? {})
    .filter((area) => area.entry !== undefined)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The areas `moved`'s move stepped into (Accelerate's "enter one for the first time in a round"),
 * walked like a field's entry ({@link moveWalk}): one {@link resolveAreaTrigger} at `enter` each,
 * capped once per round by the area's entry and source.
 */
function areaEntryInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moved: string; from: Cell | undefined; path: readonly Cell[] | undefined }): void {
  const { moved, from, path } = args;
  const c = exec.state.combatants[moved];
  if (c === undefined || !isCharacter(c) || hasStatus(c.statuses, "Destroyed")) return;
  const walk = moveWalk(c, { from, path });
  if (walk.length < 2) return;
  const world = worldFor(exec.state);
  const entered = entryAreas(exec.state).filter((area) => walkEnters(walk, (at) => areaHolds(world, area, footprintCells(world, { ...c, pos: at }))));
  fireAreasInto(exec, ctx, { moment: "enter", unit: moved, areas: entered });
}

/** Fire each of `areas` on `unit` at `moment`, applied as its own entry, then the damage notification and the destroy/move chain. */
function fireAreasInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moment: "turn_start" | "enter"; unit: string; areas: readonly AreaEffect[] }): void {
  const { moment, unit, areas } = args;
  for (const area of areas) {
    if (exec.state.combatants[unit] === undefined) return;
    const fired = resolveAreaTrigger({
      state: exec.state,
      areaId: area.id,
      targetId: unit,
      moment,
      input: diceInputSource(ctx.dice, ctx.loop),
      overlay: ctx.overlay,
      actorId: ctx.actorId,
      ...(ctx.choices !== undefined ? { choices: ctx.choices } : {}),
      ...(ctx.interactive ? { interactive: true } : {}),
    });
    if (fired === null) continue;
    const steps = fired.resourceCapConsumeSteps !== undefined ? [...fired.command.steps, ...fired.resourceCapConsumeSteps] : fired.command.steps;
    const spends = reactionSpendCommands(ctx.actorId, fired.reactionSpentBy);
    const command: EncounterCommand = spends.length > 0 ? { type: "batch", commands: [{ ...fired.command, steps }, ...spends] } : { ...fired.command, steps };
    const about = headlessAbout(area.source, "aura_trigger", { name: displaySourceName(area.entry!), id: area.entry! });
    const rider: ResolutionBroadcastRider = { kind: "resolution", resolution: { steps: fired.command.steps, kind: "aura_trigger", actorId: ctx.actorId, about, ...(fired.warnings.length > 0 ? { warnings: [...fired.warnings] } : {}) }, revealedIds: [] };
    unwrap(exec.apply(command, ctx.actorId, rider));
    fireDamageTakenInto(exec, ctx, damageWitnessReports(fired.command.steps));
    chainDestroyAndMoveFollowups(exec, ctx.actorId, fired.command.steps);
  }
}

/** Every character `droneId`'s field now holds, at `arrive`. A no-op for anything but a live aura drone. */
export function auraArrivalInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, droneId: string): void {
  const aura = liveAuraOf(exec.state.combatants[droneId]);
  if (aura === undefined) return;
  const held = Object.keys(exec.state.combatants)
    .sort()
    .filter((id) => {
      const c = exec.state.combatants[id]!;
      return auraSubject(aura, c) && inAura(exec.state, aura, c);
    });
  for (const targetId of held) {
    if (liveAuraOf(exec.state.combatants[droneId]) === undefined) return;
    fireAuraInto(exec, ctx, { moment: "arrive", droneId, targetId });
  }
}

/** `moved`'s move, at `enter` for each field it moved into ({@link aurasEntered}); a moved aura drone also lands its own field ({@link auraArrivalInto}). */
export function auraEntryInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { moved: string; from: Cell | undefined; path: readonly Cell[] | undefined }): void {
  const { moved, from, path } = args;
  const c = exec.state.combatants[moved];
  if (c === undefined) return;
  auraArrivalInto(exec, ctx, moved);
  fireAuraGroupsInto(exec, ctx, { moment: "enter", targetId: moved, auras: aurasEntered(exec.state, c, { from, path }) });
  areaEntryInto(exec, ctx, { moved, from, path });
}

/**
 * A resolution's committed steps: each drone it spawned or moved lands its field, and each other
 * combatant it moved is checked for entry between the step's endpoints. `walked` is the
 * activation's own mover, whose path the caller walks with {@link auraEntryInto} instead.
 */
export function auraAfterResolutionInto(exec: ScratchExecutor, ctx: MoveFollowupCtx, args: { steps: readonly ResolvedStep[]; walked?: string }): void {
  const { steps, walked } = args;
  const from = new Map<string, Cell | undefined>();
  for (const s of steps) {
    if (s.op === "spawn_object") from.set(s.combatant.id, undefined);
    else if ((s.op === "move" || s.op === "forced_move") && s.target !== walked && !from.has(s.target)) from.set(s.target, s.from ?? undefined);
  }
  for (const [moved, start] of from) auraEntryInto(exec, ctx, { moved, from: start, path: undefined });
}

/** What the before-attack fires did: their plan, their steps (for the attack's card), and whether the attacker survived to attack. */
export type BeforeAttackPrePass = { plan: ScratchExecutorResult; steps: ResolvedStep[]; attackPrevented: boolean };

/**
 * The before-attack pre-pass (`decisions/0201` D5): every field holding `attackerId` fires its
 * `before_attack` clauses (Sentinel's 3 kinetic) on a scratch pass over `state`, once per attack.
 * `refereeIntent` resolves the attack against `plan.finalState` and folds the plan's commands into
 * the head of its primary entry, so the room still reads entry 0 as the attack and one undo takes
 * back both. If the attacker is gone or Destroyed, `attackPrevented` is set and the attack is not
 * made. `undefined` when no field fired. Non-interactive: an unanswered pick takes its default.
 */
export function auraBeforeAttackPrePass(state: EncounterState, args: MoveFollowupCtx & { attackerId: string | undefined }): BeforeAttackPrePass | undefined {
  const { attackerId, ...ctx } = args;
  const attacker = attackerId !== undefined ? state.combatants[attackerId] : undefined;
  if (attacker === undefined || aurasHolding(state, attacker).length === 0) return undefined;
  const exec = createScratchExecutor(state);
  auraOnHolderInto(exec, ctx, { moment: "before_attack", unit: attacker.id });
  const plan = exec.finish();
  if (plan.entries.length === 0) return undefined;
  const after = plan.finalState.combatants[attacker.id];
  const flat = (c: EncounterCommand): ResolvedStep[] => (c.type === "batch" ? c.commands.flatMap(flat) : c.type === "apply_resolved" ? c.steps : []);
  return { plan, steps: plan.entries.flatMap((e) => flat(e.command)), attackPrevented: after === undefined || hasStatus(after.statuses, "Destroyed") };
}
