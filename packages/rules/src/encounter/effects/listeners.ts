/**
 * **Listeners, re-derived per event** (`decisions/0212` item 5). There is no subscription store:
 * {@link listenersFor} walks the existing gatherers against the state it is handed, every event,
 * so undo restores a status and its listeners together.
 *
 * The canonical order is the one item 2 names for one carrier: weapon/tag → pilot → status →
 * system. Today every fire site still passes its own gather to `fireTrigger` (its `HandlerSource`),
 * an explicit override that keeps each site's order identical; the lifecycle points, for one,
 * gather status before pilot (`gatherHandlersAt`). Kernel Phase 6 turns the subject-first rule on
 * and removes the overrides.
 */
import type { EncounterState } from "@lancer-vtt/domain";
import type { FamilyEvent } from "../events/loop";
import { combatantEffectIds, gatherHandlers, gatherPilotHandlers, gatherStatusHandlers, gatherSystemHandlers, type LoadedOverlay } from "./loader";
import type { Handler } from "./triggerBus";

export type ListenersForArgs = {
  event: FamilyEvent;
  state: EncounterState;
  overlay: LoadedOverlay;
  /** The weapon the event's actor attacks with, for the weapon/tag vector (attack events only). */
  weapon?: { id: string; tags?: { id: string; val?: number }[] };
};

/**
 * Every listener the event's carriers hold for its family, in the canonical order: the subject's,
 * then the actor's when it is someone else. Each carrier's in weapon/tag → pilot → status → system
 * order; the weapon vector belongs to the actor alone.
 */
export function listenersFor(args: ListenersForArgs): Handler[] {
  const { event, state, overlay, weapon } = args;
  const { family } = event;
  const carriers = [event.subject, event.actor].filter((id, i, all): id is string => id !== undefined && all.indexOf(id) === i);
  return carriers.flatMap((carrierId) => {
    const c = state.combatants[carrierId];
    if (c === undefined) return [];
    return [
      ...(weapon !== undefined && carrierId === event.actor ? gatherHandlers({ state, attackerId: carrierId, weapon, overlay, family }) : []),
      ...gatherPilotHandlers({ carrierId, pilotEffectIds: combatantEffectIds(c), overlay, family }),
      ...gatherStatusHandlers(state, carrierId, overlay).filter((h) => h.effect.on === family),
      ...gatherSystemHandlers({ state, carrierId, overlay, family }),
    ];
  });
}
