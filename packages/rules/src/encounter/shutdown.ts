/**
 * **Shut Down / Boot Up — the reactor self-maintenance pair's rules core**
 * (Core Book pp. 71–72). Pure rules (no I/O, no
 * dice — both actions are fully deterministic): the grounded step lists the room folds into
 * one `apply_resolved` each. Mirrors {@link "./disengage".disengageSteps}/{@link
 * "./hide".hideSteps} — a thin step-builder the room composes with the action-economy spend,
 * not a `resolveX` wrapper (there is no dice/decision round-trip here, so there's nothing a
 * wrapper would add).
 *
 * **Shut Down** (quick action): clear all heat + Exposed (reuses {@link
 * "./stabilize".stabilizeSteps}'s Cool branch verbatim — the SAME primitive, not a fork), end
 * every **tech-caused** status (the `cause: "tech"` stamp — NOT a name-list: Impaired arrives
 * both from FRAGMENT SIGNAL, which IS tech-caused, and the structure table's Glancing Blow,
 * which is NOT, and only the former clears), then land the composite **Shut Down** status
 * (`until_removed` — ONE status, not a `Stunned` + `Shut Down` pair, because
 * `status_add`/`status_remove` are idempotent BY NAME and a second `Stunned` would silently
 * no-op onto an existing one). The `SHUT_DOWN` overlay entry (`effects/seedEntries.ts`) supplies
 * both the Stunned math (spread by reference) and the hard-enforced tech-immunity facet — this
 * module only lands the status name.
 *
 * **Cascading-NHP note (RAW p.71):** "the pilot may SHUT DOWN to stabilize" is the cascade
 * recovery ("this is the only action a pilot in a cascading mech can take"). Shut Down clears the
 * `Cascading` marker status when the actor currently carries it — a `status_remove` step
 * alongside the composite `Shut Down` status it always lands, guarded on `hasStatus` so a
 * non-cascading Shut Down is unchanged (idempotent, no spurious step). The `Cascading` marker is
 * how RAW's "temporarily disabling the NHP" is modeled: cascade lands it, Shut Down clears it.
 * The mech still ENDS Shut Down (Stunned) — that's the stabilized state; Boot Up is the way back.
 * This module only lands the status transition; the "can only Shut Down while Cascading" control
 * wall is a SEPARATE layer, the ownership gate's own Cascading branch
 * (`canResolveIntent`/`canIssueEncounter`, `packages/domain/src/permissions.ts`) — don't conflate
 * the two: the gate is the ownership/control-reroute tier, this file (and `economy.ts`'s Stunned
 * can't-act wall) is the rules/action-economy tier.
 *
 * **Boot Up** (full action): removes the Shut Down status — that's the whole action (Core
 * p.72). Rejected by the room's own legality wall (`checkBootUpLegality`, `economy.ts`) when
 * the actor isn't Shut Down; Boot Up is deliberately the ONE action a shut-down mech may still
 * take — any future "can't act" hard gate must except it, keyed off `isStunned`/the overlay
 * fold, never the raw name.
 */

import { CASCADING_STATUS, type Combatant, type EncounterState, type ResolvedStep, hasStatus, SHUT_DOWN_STATUS } from "@lancer-vtt/domain";
import { stabilizeSteps } from "./stabilize";

/**
 * Compute the recorded {@link ResolvedStep} list for a **Shut Down** off the actor's tracked
 * state. Always returns at least the Cool steps + the composite status add (repeatable, like
 * Stabilize's Cool — re-Shutting-Down an already-shut-down mech simply re-clears heat/Exposed
 * and idempotently re-adds a status it already carries).
 */
export function shutDownSteps(state: EncounterState, actor: string): ResolvedStep[] {
  const c = state.combatants[actor];
  if (!c) return [];
  const steps: ResolvedStep[] = [];

  // Cool: clear all heat + remove Exposed — the SAME Stabilize primitive, not reinvented.
  steps.push(...stabilizeSteps(c, { primary: "cool" }).steps);

  // End every TECH-CAUSED status (the `cause` stamp) — carrying the removed
  // instance's own facets onto the step so undo/redo rebuilds it byte-exact (a directly-emitted
  // multi-instance removal, not a generic inverse-of-add, but the live instance is right here).
  for (const inst of c.statuses) {
    if (inst.cause === "tech") {
      const step: Extract<ResolvedStep, { op: "status_remove" }> = {
        op: "status_remove",
        target: c.id,
        status: inst.name,
        ...(inst.expiry !== undefined ? { expiry: inst.expiry } : {}),
        ...(inst.appliedTurn !== undefined ? { appliedTurn: inst.appliedTurn } : {}),
        ...(inst.source !== undefined ? { source: inst.source } : {}),
        ...(inst.partner !== undefined ? { partner: inst.partner } : {}),
        ...(inst.cause !== undefined ? { cause: inst.cause } : {}),
      };
      steps.push(step);
    }
  }

  // Cascade recovery (RAW p.71 "the pilot may SHUT DOWN to
  // stabilize"): clear the Cascading marker if the actor currently carries it. Guarded on
  // `hasStatus` so an ordinary (non-cascading) Shut Down emits no spurious step — idempotent,
  // same shape as the tech-caused clear above.
  if (hasStatus(c.statuses, CASCADING_STATUS)) {
    steps.push({ op: "status_remove", target: c.id, status: CASCADING_STATUS });
  }

  // Land the composite Shut Down status — until Boot Up removes it.
  steps.push({ op: "status_add", target: c.id, status: SHUT_DOWN_STATUS, expiry: { kind: "until_removed" } });

  return steps;
}

/**
 * Compute the recorded {@link ResolvedStep} list for a **Boot Up** off the actor's tracked
 * state — just `status_remove "Shut Down"`. Idempotent: an actor that isn't Shut Down yields
 * NO steps (the room's `checkBootUpLegality` rejects this case before it ever reaches here;
 * this mirrors {@link "./disengage".disengageSteps}'s zero-steps-if-nothing-to-do shape as a
 * belt-and-braces, not the primary gate).
 */
export function bootUpSteps(state: EncounterState, actor: string): ResolvedStep[] {
  const c = state.combatants[actor];
  if (!c || !hasStatus(c.statuses, SHUT_DOWN_STATUS)) return [];
  return [{ op: "status_remove", target: c.id, status: SHUT_DOWN_STATUS }];
}

/** Whether `combatant` currently carries the Shut Down status — a thin, named readability wrapper. */
export function isShutDown(combatant: Pick<Combatant, "statuses">): boolean {
  return hasStatus(combatant.statuses, SHUT_DOWN_STATUS);
}
