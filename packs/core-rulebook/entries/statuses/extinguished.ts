import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Extinguished: Black Thumb's BT: Extinguish (`t_black_thumb:2`, Long Rim) — "it gains Resistance
 * to Burn until the start of your next turn". The action plants it on the mech with that expiry.
 */
export default {
  id: "Extinguished",
  effects: [modifier({ resistance: ["burn"] })],
} satisfies OverlayEntry;
