import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stasis Bolt Charged: not a RAW status. `ms_stasis_bolt`'s quick action plants it on the carrier
 * for the scene: "While it is charged, you gain the Interdiction Point reaction. It can only hold
 * one charge at a time, but charges last for the rest of the scene or until used."
 *
 * A pure marker: Interdiction Point gates on it and removes it, win or lose.
 */
export default {
  id: "Stasis Bolt Charged",
  effects: [],
} satisfies OverlayEntry;
