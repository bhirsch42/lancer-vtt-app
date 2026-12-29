import { onEndTurn, onStartTurn, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Gravity Grenade: not a RAW status. `ms_grounding_charges`' Gravity Grenade plants it beside
 * Slowed on a failed Agility save: "be Slowed until they make no voluntary movements for a full
 * turn on their own turn."
 *
 * The carrier's own turn start plants a `Gravity Grenade Still` marker, and its own move (the
 * `move` family, which a forced move does not fire) clears it. A turn that ends with the marker
 * still on was a full turn without a voluntary move, so it lifts Slowed, this status and the marker.
 * The turn the grenade lands in never counts: it has no marker.
 */
const gravity = status("Gravity Grenade");
const still = status("Gravity Grenade Still");

export default {
  id: "Gravity Grenade",
  effects: [
    onStartTurn([still.add("self")]),
    { kind: "triggered", on: "move", effect: [still.remove("self")] },
    onEndTurn([status("Slowed").remove("self"), still.remove("self"), gravity.remove("self")], { when: still.isOn("self") }),
  ],
} satisfies OverlayEntry;
