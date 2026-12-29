/**
 * **Engage COMP/CON and take control back — the two protocols' rules core** (RAW Core p.71,
 * p.106). Pure rules (no I/O, no dice): the single grounded step the room folds into one
 * `apply_resolved`. Thin step-builders mirroring {@link "./disengage".disengageSteps}, with no
 * legality gate here (`checkEngageCompConLegality`/`checkTakeBackCompConLegality`, `economy.ts`,
 * own the preconditions).
 *
 * The landed {@link COMPCON_ENGAGED_STATUS} carries no clause of its own; while it stands,
 * `combatantEffectIds` (`effects/loader.ts`) drops the carrier's talents and core bonuses (Core
 * p.106: "AIs don't benefit from the pilot's talents or other features").
 */

import { type EncounterState, type ResolvedStep, COMPCON_ENGAGED_STATUS, hasStatus, statusFacetsFromInstance } from "@lancer-vtt/domain";

/**
 * Compute the recorded {@link ResolvedStep} list for an **Engage COMP/CON** resolution off
 * the actor's tracked state: land {@link COMPCON_ENGAGED_STATUS} (`until_removed`: only the
 * take-back protocol ends it), stamped with the turn it landed on so the take-back can refuse
 * that same turn. Idempotent: an actor already Engaged yields no step — belt-and-braces, since
 * the room's `checkEngageCompConLegality` already rejects a re-fire before this is ever reached.
 */
export function engageCompConSteps(state: EncounterState, actor: string): ResolvedStep[] {
  const c = state.combatants[actor];
  if (!c || hasStatus(c.statuses, COMPCON_ENGAGED_STATUS)) return [];
  return [{ op: "status_add", target: actor, status: COMPCON_ENGAGED_STATUS, expiry: { kind: "until_removed" }, appliedTurn: state.activation.turnOrdinal }];
}

/** The **take control back** resolution: remove {@link COMPCON_ENGAGED_STATUS}, every facet recorded so undo restores it exactly. No step when the actor isn't Engaged. */
export function takeBackCompConSteps(state: EncounterState, actor: string): ResolvedStep[] {
  const engaged = state.combatants[actor]?.statuses.find((s) => s.name === COMPCON_ENGAGED_STATUS);
  if (engaged === undefined) return [];
  return [{ op: "status_remove", target: actor, status: COMPCON_ENGAGED_STATUS, ...statusFacetsFromInstance(engaged) }];
}
