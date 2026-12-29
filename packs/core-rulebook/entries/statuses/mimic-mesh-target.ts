import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Mimic Mesh Target: not a RAW status. `ms_mimic_mesh`'s quick action plants it on the chosen ally,
 * sourced by the carrier, until the end of the carrier's next turn: "Choose an allied character
 * within Sensors. Until the end of your next turn, you may use the Battlefield Awareness reaction."
 *
 * A pure marker: Battlefield Awareness gates on the instance its own carrier sourced.
 */
export default {
  id: "Mimic Mesh Target",
  effects: [],
} satisfies OverlayEntry;
