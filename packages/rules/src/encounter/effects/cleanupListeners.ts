/**
 * **Cleanup listeners** (`event-engine-lifecycle` D5, `decisions/0211` §6 as amended): every
 * status instance carries the listener that ends it, derived from its `expiry` descriptor. There is
 * no subscription store and no timer queue. {@link statusCleanupListeners} re-derives the listeners
 * from the state it is handed at every lifecycle event, so undo restores a status together with the
 * listener that will end it.
 *
 * A cleanup listener's match is the descriptor predicate ({@link expiresAt}, `durationBus.ts`): the
 * named party's turn edge with the applied-turn skip, the round's end, the carrier's movement end,
 * and nothing while the instance is `suspended`. It ranks as a core rule: the lifecycle event's rule
 * list runs it at the position the expiry sweep held (`referee/refereeCommand.ts`), and the referee
 * raises status-lost with `reason: "expired"` for what it ended (`referee/durationCleanup.ts`).
 *
 * **Not an authored `Handler`.** Its match reads the descriptor (whose turn, which edge, the stamped
 * ordinal), which the clause DSL cannot say, so it is a native listener beside the authored ones,
 * gathered from the same instances.
 *
 * `save_ends` re-saves through its own listener at the carrier's turn start (it rolls, `saves.ts`);
 * `while_status` ends through the tie (`statusTies`); `until_removed` has no cleanup.
 */
import { hasStatus, statusFacetsFromInstance, type AreaEffect, type EventEnd, type AreaRemoveStep, type EncounterState, type StatusInstance, type StatusRemoveStep } from "@lancer-vtt/domain";
import { expiresAt, type LifecycleEvent } from "./durationBus";

/** The listener one status instance carries: who carries it, the instance, and whether `event` ends it. */
export type StatusCleanupListener = {
  readonly carrier: string;
  readonly status: StatusInstance;
  matches(event: LifecycleEvent): boolean;
};

/** Every status instance's cleanup listener, in board order (combatants, then each one's statuses). */
export function statusCleanupListeners(state: EncounterState): StatusCleanupListener[] {
  return Object.values(state.combatants).flatMap((c) =>
    c.statuses.map(
      (status): StatusCleanupListener => ({
        carrier: c.id,
        status,
        matches: (event) => expiresAt({ carrierId: c.id, expiry: status.expiry, source: status.source, partner: status.partner, appliedTurn: status.appliedTurn, suspended: status.suspended, event }),
      }),
    ),
  );
}

/**
 * The removals `event` makes: one `status_remove` per matching listener, in board order, each
 * carrying every facet of the instance so undo restores it exactly.
 */
export function statusCleanupSteps(state: EncounterState, event: LifecycleEvent): StatusRemoveStep[] {
  return statusCleanupListeners(state)
    .filter((l) => l.matches(event))
    .map((l) => ({ op: "status_remove", target: l.carrier, status: l.status.name, ...statusFacetsFromInstance(l.status) }));
}

/**
 * The `save_ends` listeners `event` matches: the carrier's own turn start re-saves each `save_ends`
 * instance it holds (`saves.ts`), except a `suspended` one, which is frozen in time (BC-038, Long
 * Rim's Stay of Execution).
 */
export function saveEndsCleanups(state: EncounterState, event: LifecycleEvent): StatusInstance[] {
  if (event.kind !== "turn_start") return [];
  return (state.combatants[event.combatant]?.statuses ?? []).filter((s) => s.expiry.kind === "save_ends" && s.suspended !== true);
}

/**
 * The listener an area carries: the same descriptor match, keyed off its `source` (an area has no
 * carrier, so a `who: "target"` or `"partner"` expiry never matches one). Areas expire at every
 * event the descriptor names, as statuses do (D13): a source's turn start and the round's end too.
 */
export type AreaCleanupListener = { readonly area: AreaEffect; matches(event: LifecycleEvent): boolean };

/** Every live area's cleanup listener, in the state's area order. */
export function areaCleanupListeners(state: EncounterState): AreaCleanupListener[] {
  return Object.values(state.areaEffects ?? {}).map((area) => ({
    area,
    matches: (event) => expiresAt({ carrierId: undefined, expiry: area.expiry, source: area.source, partner: undefined, appliedTurn: area.appliedTurn, suspended: undefined, event }),
  }));
}

/** The `area_remove` steps `event` makes, one per matching area. */
export function areaCleanupSteps(state: EncounterState, event: LifecycleEvent): AreaRemoveStep[] {
  return areaCleanupListeners(state)
    .filter((l) => l.matches(event))
    .map((l) => ({ op: "area_remove", area: l.area }));
}

/**
 * The sources a `source_gone` is owed for: every `source` a source-turn expiry (a status or an
 * area) keys to, that is Destroyed or no longer in the encounter. Re-derived each time, so once the
 * listeners have ended what keyed to a source it is owed nothing more.
 */
export function goneSources(state: EncounterState): string[] {
  const gone = (id: string) => {
    const c = state.combatants[id];
    return c === undefined || hasStatus(c.statuses, "Destroyed");
  };
  const keyed = [
    ...Object.values(state.combatants).flatMap((c) => c.statuses.filter((s) => s.source !== undefined && s.source !== c.id).map((s) => ({ expiry: s.expiry, source: s.source! }))),
    ...Object.values(state.areaEffects ?? {}).map((a) => ({ expiry: a.expiry, source: a.source })),
  ];
  const ids = keyed.filter(({ expiry, source }) => expiry.kind === "turn" && expiry.who === "source" && gone(source)).map(({ source }) => source);
  return [...new Set(ids)];
}

/**
 * The removals an event that ends statuses early makes (`StatusInstance.endsOn`, D8): every
 * instance `carrier` holds whose `endsOn` names `on`, except a `suspended` one (frozen in time).
 */
export function eventEndSteps(state: EncounterState, args: { carrier: string; on: EventEnd["on"] }): StatusRemoveStep[] {
  const c = state.combatants[args.carrier];
  if (c === undefined) return [];
  return c.statuses
    .filter((s) => s.suspended !== true && s.endsOn?.some((e) => e.on === args.on) === true)
    .map((s) => ({ op: "status_remove", target: c.id, status: s.name, ...statusFacetsFromInstance(s) }));
}
