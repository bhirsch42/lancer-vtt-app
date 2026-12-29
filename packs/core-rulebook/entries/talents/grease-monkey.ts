import { or, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Grease Monkey rank 1 (Unsanctioned Capacity Upgrade):** "While resting, you can spend 2 Repairs
 * to replenish 1 use of all Limited weapons and systems."
 *
 * No clauses: it happens at Rest, on the printed mech, outside combat. The roster reducer carries
 * it: `spend_repairs` with `track: "limited"` (`lvtt roster repair --limited`) costs 2 Repairs and
 * restores one charge to every consumed entry in both `PrintedMechState.limitedUsed` (weapons) and
 * `limitedSystemUsed` (systems) at once. Only a record's `limited` pool persists into
 * `limitedSystemUsed` (`decisions/0202`), so an ordinary 1/scene rate is untouched. Tested in
 * `packages/domain/src/printedMech.test.ts` and
 * `packages/rules/src/encounter/limitedSystemChargeNamespace.test.ts`.
 *
 * **Grease Monkey rank 2 (Machine Bond):** "When you STABILIZE, you clear all IMPAIRED, JAMMED,
 * IMMOBILIZED, SLOWED, and LOCK ON conditions that weren't caused by your own systems, talents,
 * etc."
 *
 * An action-family trigger on `actionId: "stabilize"` (`actionIdForIntent`), gathered off
 * `pilotEffectIds` by `resolveActionTakenTrigger`. It fires after the Stabilize's own steps commit,
 * so a condition the Stabilize's clear-one-condition secondary already ended isn't removed twice.
 * The clause is gated on the carrier holding at least one of the five, so it stays silent when it
 * would clear nothing. Each removal carries `exceptSource: "self"`: an instance whose `source` is
 * the mech itself (one its own systems or talents applied) stays, RAW's "that weren't caused by
 * your own systems, talents, etc." An instance with no recorded source (a GM's hand-applied
 * condition) clears.
 */
const rank1 = {
  id: "t_grease_monkey:1",
  effects: [],
} satisfies OverlayEntry;

/** Machine Bond's five conditions, in RAW's order. */
const machineBond = ["Impaired", "Jammed", "Immobilized", "Slowed", "Lock On"].map((name) => status(name));

const rank2 = {
  id: "t_grease_monkey:2",
  effects: [
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "stabilize" },
      condition: or(...machineBond.map((c) => c.isOn("self"))),
      effect: machineBond.map((c) => ({ ...c.remove("self"), exceptSource: "self" })),
    },
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
