/**
 * The **slot-removal orphan sweep** — the pure half.
 *
 * Deleting a slot and nothing else would leave every combatant it controlled pointing at
 * a dead id — and because slot ids are a deterministic slugify of the slot name, a
 * same-named new slot would then silently inherit those units. That re-inheritance is
 * forbidden, so a removal has to sweep the departed slot out of **all three** control
 * fields: `controllerSlotId` (the owner of record), `coControllerSlotIds` (the co-drivers /
 * control grants) and `visibilityGrantSlotIds` (the visibility grants, `decisions/0179` —
 * a departed slot's view grant dies with it, exactly like its control grant).
 *
 * **This module is only the pure transform.** The sweep itself cannot live in the pure
 * game reducer: `GameState` holds slots/password/table scene and no combatants at
 * all, so the reducer has nothing to read. The established pattern for that is the
 * driver-captured payload (`CapturedRoom`'s docstring says it in as many words), which
 * is what {@link CapturedControlAssignment} is — the driver walks its encounter rooms,
 * calls {@link captureControlAssignments} per room, threads the result through
 * `remove_slot` → `restore_slot`, and calls {@link sweptControlAssignments} to get the
 * values to write. Both directions of the write are the same operation ("set these
 * combatants' control fields to these values"), which is what keeps the inverse honest.
 */

import type { EncounterState } from "../encounter/types";

/**
 * One combatant's control assignment, as it stood at the moment a slot removal captured
 * it. Both fields are **canonicalized** so the payload is a total description rather
 * than a patch: a never-set `controllerSlotId` reads `null` (the documented GM-owned
 * sentinel — see the field's own doc on `Combatant`) and a never-set
 * `coControllerSlotIds`/`visibilityGrantSlotIds` reads `[]`.
 *
 * That `undefined → []` canonicalization is lossy in exactly one direction, and
 * deliberately so: a combatant that never had a co-list comes back from a restore
 * carrying an explicit empty one. It is the same approximation `set_controller`'s own
 * inverse already makes and pins (see the co-list branch of the reducer's
 * `set_controller` case) — "there were no co-drivers" is the honest value, and the two
 * are indistinguishable everywhere control is actually read (`controlsCombatant`).
 */
export type CapturedControlAssignment = {
  /** Which encounter room this combatant lives in — the payload spans every room. */
  encounterId: string;
  combatantId: string;
  /** The owner of record; `null` means GM-owned. */
  controllerSlotId: string | null;
  /** The co-drivers (control grants); `[]` when there were none. */
  coControllerSlotIds: string[];
  /**
   * The visibility grants (`decisions/0179`); `[]` when there were none. Carried for the
   * same reason as the co-list: a removed slot must not keep seeing a unit, and a same-name
   * re-mint must inherit neither half (`decisions/0146`).
   */
  visibilityGrantSlotIds: string[];
}

/**
 * Every control assignment in one encounter room that names `slotId` in **any of the
 * three** fields — the differing shapes are why a scalar-only sweep is not enough: a
 * departed player left in a co-list keeps co-driving every unit they were ever added to,
 * and one left in a view list keeps seeing every unit they were ever shown, neither of
 * which a sweep that only nulls the owner of record ever notices.
 *
 * Pure and synchronous (a plain read over `EncounterState`), so the driver can call it
 * BEFORE applying `remove_slot` and stamp the result onto the command — the reducer may
 * still reject (an unknown slot, the last GM slot), and a capture that mutated nothing
 * leaves that rejection a clean no-op.
 */
export function captureControlAssignments(
  encounterId: string,
  state: EncounterState,
  slotId: string,
): CapturedControlAssignment[] {
  const captured: CapturedControlAssignment[] = [];
  for (const c of Object.values(state.combatants)) {
    const co = c.coControllerSlotIds ?? [];
    const view = c.visibilityGrantSlotIds ?? [];
    if (c.controllerSlotId !== slotId && !co.includes(slotId) && !view.includes(slotId)) continue;
    captured.push({
      encounterId,
      combatantId: c.id,
      controllerSlotId: c.controllerSlotId ?? null,
      coControllerSlotIds: [...co],
      visibilityGrantSlotIds: [...view],
    });
  }
  return captured;
}

/**
 * The captured assignments with `slotId` removed from all three fields — what a removal
 * WRITES, against the same shape it captured. **Two different shapes:** the scalar owner of
 * record is nulled back to GM-owned (a removed slot is the absence of a controlling slot,
 * not a slot named after the dead id), while both lists are *filtered*, keeping every other
 * co-driver and every other view grantee in place.
 *
 * Nulling rather than reassigning is the deliberate call: there is no other slot the
 * unit obviously belongs to, and GM-owned is the state every unit is born in
 * (`spawn.ts`'s NPC adapter) and the one a GM re-hands out with `set_controller`.
 */
export function sweptControlAssignments(
  captured: readonly CapturedControlAssignment[],
  slotId: string,
): CapturedControlAssignment[] {
  return captured.map((a) => ({
    encounterId: a.encounterId,
    combatantId: a.combatantId,
    controllerSlotId: a.controllerSlotId === slotId ? null : a.controllerSlotId,
    coControllerSlotIds: a.coControllerSlotIds.filter((s) => s !== slotId),
    visibilityGrantSlotIds: a.visibilityGrantSlotIds.filter((s) => s !== slotId),
  }));
}

/** Group assignments by their encounter id — the driver applies them one room at a time. */
export function assignmentsByEncounter(
  assignments: readonly CapturedControlAssignment[],
): Map<string, CapturedControlAssignment[]> {
  const byRoom = new Map<string, CapturedControlAssignment[]>();
  for (const a of assignments) {
    const list = byRoom.get(a.encounterId);
    if (list === undefined) byRoom.set(a.encounterId, [a]);
    else list.push(a);
  }
  return byRoom;
}
