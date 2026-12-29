import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

const extended = status("Siege Stabilizers");

/**
 * Siege Stabilizers (`ms_siege_stabilizers`, Quick action): "Your mech's stabilizers extend (or
 * retract). While they are extended, your ranged attacks gain +5 range, but you become Immobilized,
 * can't make melee attacks, and can't make ranged attacks against or centered on characters,
 * objects, or spaces within range 5."
 *
 * One quick action toggles: extending plants the `Siege Stabilizers` marker and an Immobilized the
 * mech sources itself; retracting takes both off. The marker's entry
 * (`entries/statuses/siege-stabilizers.ts`) carries the attack stance the room's attack gates read.
 */
export default {
  id: "ms_siege_stabilizers",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: extended.isOn("self"),
          then: [extended.remove("self"), { op: "remove_status_from_source", status: "Immobilized" }],
          else: [extended.add("self", UNTIL_REMOVED), status("Immobilized").add("self", UNTIL_REMOVED)],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
