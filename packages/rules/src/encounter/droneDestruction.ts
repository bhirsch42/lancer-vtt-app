/**
 * **A destroyed drone destroys its system** (`tg_drone`: "If a Drone reaches 0 HP, it is destroyed
 * and must be repaired before it can be used again – like any system"; `ll1-drones` D1,
 * `decisions/0201`).
 *
 * A re-scan sweep like `./assetRemains.ts`, run from `spawnDestructionConsequences`
 * (`referee/refereeIntent.ts`) so every destroy-capable path is covered without a site of its own.
 * For each placed, Destroyed drone whose {@link import("@lancer-vtt/domain").DeployedFrom} names a
 * system instance, it stamps that system destroyed on the deployer (the System Trauma `destroy_item`
 * step, so a Repair restores it and the carried-affordance walls drop its row meanwhile) and unplaces
 * the drone.
 *
 * **Unplacing is the idempotency marker**, as in the asset sweep: an unplaced drone drops off the
 * scan, so a later sweep after the system is repaired never destroys it again. The wreck stays in
 * the encounter until a recall or the next deploy clears it.
 */
import { hasStatus, isActor, isCharacter, isItemDestroyed, type CombatantId, type DestroyItemStep, type EncounterState, type MoveStep } from "@lancer-vtt/domain";

/** The steps owed for every destroyed, system-deployed drone in `state`, in combatant-id order; empty when none is owed. */
export function resolveDroneSystemLosses(state: EncounterState): (MoveStep | DestroyItemStep)[] {
  const steps: (MoveStep | DestroyItemStep)[] = [];
  const stamped = new Set<string>();
  for (const id of Object.keys(state.combatants).sort()) {
    const c = state.combatants[id]!;
    const from = c.deployedFrom;
    // A drone is the non-actor character (`isCharacter && !isActor`); deployed cover is neither.
    if (!isCharacter(c) || isActor(c) || c.pos == null || from?.itemKey === undefined || !hasStatus(c.statuses, "Destroyed")) continue;
    steps.push({ op: "move", target: id as CombatantId, from: c.pos, to: null });
    const deployer = state.combatants[from.combatantId];
    const key = `${from.combatantId}\u0000${from.itemKey}`;
    if (!deployer || isItemDestroyed(deployer.current.resources, from.itemKey) || stamped.has(key)) continue;
    stamped.add(key);
    steps.push({ op: "destroy_item", target: from.combatantId, key: from.itemKey, destroyed: true });
  }
  return steps;
}
