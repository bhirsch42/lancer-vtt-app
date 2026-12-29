/**
 * **Status ties** — the end of a `{ kind: "while_status" }` expiry (`StatusExpiry`). An instance so
 * tied lasts while its carrier holds the named status: Markerlit and the Marker Rifle Mark last
 * "until the Lock On is cleared". The tie is a cleanup listener on status-lost
 * (`event-engine-lifecycle` D7): when its carrier loses the named status, for any reason, the tied
 * instance ends too. `referee/durationCleanup.ts` raises status-lost for every removal it lands and,
 * at the end of each plan, for the removals that landed some other way (a GM's `remove_status`, a
 * resolution's `remove_status` or a consumed Lock On), so the tied marks go in the same plan.
 *
 * A tie only ends on a loss: a tied status put on a carrier that never held the named status (a GM
 * applying Markerlit by hand alone) stays until it is removed.
 */
import { statusFacetsFromInstance, type EncounterState, type StatusRemoveStep } from "@lancer-vtt/domain";

/**
 * The tie listeners `lost` sets off: a `status_remove` for every instance tied to a status its
 * carrier lost and no longer holds (another instance of the same name keeps the tie), in board
 * order.
 */
export function tieCleanupSteps(state: EncounterState, lost: readonly { target: string; status: string }[]): StatusRemoveStep[] {
  const steps: StatusRemoveStep[] = [];
  for (const id of [...new Set(lost.map((l) => l.target))].sort()) {
    const c = state.combatants[id];
    if (c === undefined) continue;
    const held = new Set(c.statuses.map((s) => s.name));
    const gone = new Set(lost.filter((l) => l.target === id && !held.has(l.status)).map((l) => l.status));
    for (const inst of c.statuses) {
      if (inst.expiry.kind === "while_status" && gone.has(inst.expiry.status)) steps.push({ op: "status_remove", target: id, status: inst.name, ...statusFacetsFromInstance(inst) });
    }
  }
  return steps;
}
